package storage

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	DefaultMaxUploadBytes      int64 = 10 * 1024 * 1024 // 10 MB default
	MaxTextbookDocUploadBytes  int64 = 40 * 1024 * 1024 // 40 MB for BYOD textbook PDFs/slides
	MaxFeedbackAttachmentBytes int64 = 5 * 1024 * 1024  // 5 MiB for feedback screenshots
	BuiltinTextbookPrefix            = "builtin-textbooks/"
	metaFileSuffix                   = ".meta.json"
)

var (
	ErrInvalidKey     = errors.New("invalid storage key")
	ErrPathTraversal  = errors.New("path traversal detected")
	ErrNotFound       = errors.New("storage object not found")
	ErrEmptyFile      = errors.New("cannot upload an empty file")
	ErrFileTooLarge   = errors.New("file exceeds maximum allowed size")
	nonSafeFileChars    = regexp.MustCompile(`[^a-zA-Z0-9._-]`)
	multipleUnder       = regexp.MustCompile(`_+`)
	nonSafeScopeChars   = regexp.MustCompile(`[^a-zA-Z0-9_-]`)
	validBuiltinBookKey = regexp.MustCompile(`^builtin-textbooks/[a-zA-Z0-9_-]{3,80}\.pdf$`)
	validBuiltinBookID  = regexp.MustCompile(`^[a-zA-Z0-9_-]{3,80}$`)
)

// Category matches the attachment categories used in src/worker/storage/r2.ts.
type Category string

const (
	CategoryHomework         Category = "homework"
	CategoryLessonMaterials  Category = "lesson-materials"
	CategoryTextbookDocs     Category = "textbook-docs"
	CategoryAvatars          Category = "avatars"
	CategoryAnnouncements    Category = "announcements"
	CategoryMistakePhotos       Category = "mistake-photos"
	CategoryLeaveAttachments    Category = "leave-attachments"
	CategoryMessages            Category = "messages"
	CategoryFeedbackAttachments Category = "feedback-attachments"
)

// ObjectSummary represents metadata about a stored file object.
type ObjectSummary struct {
	Key         string   `json:"key"`
	Category    Category `json:"category"`
	Filename    string   `json:"filename"`
	Size        int64    `json:"size"`
	ContentType string   `json:"contentType"`
	UploadedAt  string   `json:"uploadedAt"`
}

// ObjectData contains raw file bytes and metadata returned by Get.
type ObjectData struct {
	Body        []byte
	ContentType string
	Filename    string
	Size        int64
	UploadedAt  string
}

// UploadInput specifies parameters for structured category-based uploads.
type UploadInput struct {
	SchoolID    string
	Category    Category
	ScopeID     string
	Filename    string
	ContentType string
	Body        []byte
}

// UploadStreamInput specifies parameters for streaming category-based uploads.
type UploadStreamInput struct {
	SchoolID    string
	Category    Category
	ScopeID     string
	Filename    string
	ContentType string
	Body        io.Reader
}

// Store abstracts object storage operations (replacing Cloudflare R2 on bare-metal).
type Store interface {
	Put(ctx context.Context, key string, data []byte, contentType string, filename string) (*ObjectSummary, error)
	Upload(ctx context.Context, input UploadInput) (*ObjectSummary, error)
	UploadStream(ctx context.Context, input UploadStreamInput) (*ObjectSummary, error)
	Get(ctx context.Context, key string) (*ObjectData, error)
	Head(ctx context.Context, key string) (*ObjectSummary, error)
	Open(ctx context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error)
	Delete(ctx context.Context, key string) error
	List(ctx context.Context, prefix string) ([]ObjectSummary, error)
	ListPrefixes(ctx context.Context, prefixes []string) ([]ObjectSummary, error)
	CheckWritable(ctx context.Context) error
}

type indexDelta struct {
	deleted bool
	summary ObjectSummary
}

type indexLoadState struct {
	done chan struct{}
	err  error
}

// LocalStorage implements Store backed by a local filesystem directory.
type LocalStorage struct {
	baseDir            string
	indexMu            sync.RWMutex
	indexLoaded        bool
	loadState          *indexLoadState
	pendingDeltas      map[string]indexDelta
	index              map[string]ObjectSummary
	sortedEntries      []ObjectSummary
	testBeforeDiskScan func()
}

// NewLocalStorage initializes a LocalStorage rooted at baseDir, creating the directory if needed.
func NewLocalStorage(baseDir string) (*LocalStorage, error) {
	trimmed := strings.TrimSpace(baseDir)
	if trimmed == "" {
		return nil, fmt.Errorf("storage base directory must not be empty")
	}

	absBase, err := filepath.Abs(trimmed)
	if err != nil {
		return nil, fmt.Errorf("resolve storage directory %q: %w", trimmed, err)
	}
	if err := os.MkdirAll(absBase, 0o750); err != nil {
		return nil, fmt.Errorf("initialize storage directory %q: %w", absBase, err)
	}

	resolvedBase, err := filepath.EvalSymlinks(absBase)
	if err != nil {
		resolvedBase = absBase
	}

	return &LocalStorage{baseDir: resolvedBase}, nil
}

// BaseDir returns the resolved absolute root directory of this storage instance.
func (s *LocalStorage) BaseDir() string {
	return s.baseDir
}

// MaxUploadBytesForCategory returns the maximum allowed file size for a category.
func MaxUploadBytesForCategory(category Category) int64 {
	if category == CategoryTextbookDocs {
		return MaxTextbookDocUploadBytes
	}
	if category == CategoryFeedbackAttachments {
		return MaxFeedbackAttachmentBytes
	}
	return DefaultMaxUploadBytes
}

// SanitizeFilename produces a safe filename consistent with src/worker/storage/r2.ts.
func SanitizeFilename(filename string) string {
	normalized := strings.ReplaceAll(filename, "\\", "/")
	parts := strings.Split(normalized, "/")
	base := parts[len(parts)-1]
	if base == "" {
		base = "file"
	}
	cleaned := nonSafeFileChars.ReplaceAllString(base, "_")
	cleaned = multipleUnder.ReplaceAllString(cleaned, "_")
	if len(cleaned) > 120 {
		cleaned = cleaned[:120]
	}
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "file"
	}
	return cleaned
}

// BuildSchoolPrefix returns the sanitized school-scoped storage prefix (e.g. "schools/sch_triedu_01/").
func BuildSchoolPrefix(schoolID string) string {
	safeSchool := nonSafeScopeChars.ReplaceAllString(schoolID, "")
	if safeSchool == "" {
		safeSchool = "sch_triedu_01"
	}
	return fmt.Sprintf("schools/%s/", safeSchool)
}

// BuildStorageKey generates the hierarchical object key compatible with R2StorageService.
func BuildStorageKey(schoolID string, category Category, scopeID, filename string, timestampMs int64) string {
	safeSchool := nonSafeScopeChars.ReplaceAllString(schoolID, "")
	if safeSchool == "" {
		safeSchool = "sch_triedu_01"
	}
	safeScope := nonSafeScopeChars.ReplaceAllString(scopeID, "")
	if safeScope == "" {
		safeScope = "general"
	}
	if timestampMs <= 0 {
		timestampMs = time.Now().UTC().UnixMilli()
	}
	safeName := SanitizeFilename(filename)
	return fmt.Sprintf("schools/%s/%s/%s/%d-%s", safeSchool, category, safeScope, timestampMs, safeName)
}

// IsBuiltinTextbookKey strictly validates system-managed built-in textbook keys
// matching "builtin-textbooks/<textbookId>.pdf" without traversal or extra segments.
func IsBuiltinTextbookKey(key string) bool {
	return validBuiltinBookKey.MatchString(key)
}

// BuildBuiltinTextbookKey builds the canonical storage key for a built-in textbook PDF.
func BuildBuiltinTextbookKey(textbookID string) (string, error) {
	id := strings.TrimSpace(textbookID)
	if !validBuiltinBookID.MatchString(id) {
		return "", ErrInvalidKey
	}
	return BuiltinTextbookPrefix + id + ".pdf", nil
}

// ParseCategoryFromKey infers the storage category from an object key.
func ParseCategoryFromKey(key string) Category {
	switch {
	case IsBuiltinTextbookKey(key) || strings.Contains(key, "/textbook-docs/"):
		return CategoryTextbookDocs
	case strings.Contains(key, "/homework/"):
		return CategoryHomework
	case strings.Contains(key, "/avatars/"):
		return CategoryAvatars
	case strings.Contains(key, "/announcements/"):
		return CategoryAnnouncements
	case strings.Contains(key, "/mistake-photos/"):
		return CategoryMistakePhotos
	case strings.Contains(key, "/leave-attachments/"):
		return CategoryLeaveAttachments
	case strings.Contains(key, "/messages/"):
		return CategoryMessages
	case strings.Contains(key, "/feedback-attachments/"):
		return CategoryFeedbackAttachments
	default:
		return CategoryLessonMaterials
	}
}

// Upload validates size, generates a structured key, and writes the object to disk.
func (s *LocalStorage) Upload(ctx context.Context, input UploadInput) (*ObjectSummary, error) {
	if len(input.Body) == 0 {
		return nil, ErrEmptyFile
	}
	maxBytes := MaxUploadBytesForCategory(input.Category)
	if int64(len(input.Body)) > maxBytes {
		return nil, fmt.Errorf("%w: max %d bytes", ErrFileTooLarge, maxBytes)
	}

	key := BuildStorageKey(input.SchoolID, input.Category, input.ScopeID, input.Filename, time.Now().UTC().UnixMilli())
	return s.Put(ctx, key, input.Body, input.ContentType, SanitizeFilename(input.Filename))
}

// UploadStream streams input.Body directly to a temporary file while enforcing size limits
// and sniffing only the first 512 bytes for Content-Type detection, then commits atomically.
func (s *LocalStorage) UploadStream(_ context.Context, input UploadStreamInput) (*ObjectSummary, error) {
	if input.Body == nil {
		return nil, ErrEmptyFile
	}
	maxBytes := MaxUploadBytesForCategory(input.Category)
	key := BuildStorageKey(input.SchoolID, input.Category, input.ScopeID, input.Filename, time.Now().UTC().UnixMilli())

	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, ErrInvalidKey
	}

	parentDir := filepath.Dir(targetPath)
	if err := os.MkdirAll(parentDir, 0o750); err != nil {
		return nil, fmt.Errorf("create object parent directory: %w", err)
	}
	if err := s.verifyPathInsideBase(parentDir); err != nil {
		return nil, err
	}

	tmpFile, err := os.CreateTemp(parentDir, ".upload-*")
	if err != nil {
		return nil, fmt.Errorf("create temp upload file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	limited := io.LimitReader(input.Body, maxBytes+1)
	buf := make([]byte, 32*1024)
	var (
		sniffBuf     [512]byte
		sniffLen     int
		totalWritten int64
	)

	for {
		n, readErr := limited.Read(buf)
		if n > 0 {
			if sniffLen < len(sniffBuf) {
				copied := copy(sniffBuf[sniffLen:], buf[:n])
				sniffLen += copied
			}
			totalWritten += int64(n)
			if totalWritten > maxBytes {
				_ = tmpFile.Close()
				return nil, fmt.Errorf("%w: max %d bytes", ErrFileTooLarge, maxBytes)
			}
			if _, writeErr := tmpFile.Write(buf[:n]); writeErr != nil {
				_ = tmpFile.Close()
				return nil, fmt.Errorf("write object data: %w", writeErr)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = tmpFile.Close()
			return nil, fmt.Errorf("read upload stream: %w", readErr)
		}
	}

	if totalWritten == 0 {
		_ = tmpFile.Close()
		return nil, ErrEmptyFile
	}
	if err := tmpFile.Close(); err != nil {
		return nil, fmt.Errorf("close temp upload file: %w", err)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return nil, fmt.Errorf("commit object file: %w", err)
	}
	cleanupTmp = false

	resolvedContentType := strings.TrimSpace(input.ContentType)
	if resolvedContentType == "" {
		if sniffLen > 0 {
			resolvedContentType = http.DetectContentType(sniffBuf[:sniffLen])
		} else {
			resolvedContentType = "application/octet-stream"
		}
	}

	resolvedFilename := strings.TrimSpace(SanitizeFilename(input.Filename))
	if resolvedFilename == "" {
		resolvedFilename = filepath.Base(cleanKey)
	}

	summary := &ObjectSummary{
		Key:         cleanKey,
		Category:    ParseCategoryFromKey(cleanKey),
		Filename:    resolvedFilename,
		Size:        totalWritten,
		ContentType: resolvedContentType,
		UploadedAt:  time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}

	metaBytes, err := json.Marshal(summary)
	if err == nil {
		_ = os.WriteFile(targetPath+metaFileSuffix, metaBytes, 0o640)
	}
	s.setIndexEntry(cleanKey, *summary)

	return summary, nil
}

// Put writes raw bytes at the validated relative object key and persists a metadata sidecar.
func (s *LocalStorage) Put(_ context.Context, key string, data []byte, contentType string, filename string) (*ObjectSummary, error) {
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, ErrInvalidKey
	}

	parentDir := filepath.Dir(targetPath)
	if err := os.MkdirAll(parentDir, 0o750); err != nil {
		return nil, fmt.Errorf("create object parent directory: %w", err)
	}
	if err := s.verifyPathInsideBase(parentDir); err != nil {
		return nil, err
	}

	// Write atomically via a temporary file in the same directory.
	tmpFile, err := os.CreateTemp(parentDir, ".upload-*")
	if err != nil {
		return nil, fmt.Errorf("create temp upload file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return nil, fmt.Errorf("write object data: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return nil, fmt.Errorf("close temp upload file: %w", err)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return nil, fmt.Errorf("commit object file: %w", err)
	}
	cleanupTmp = false

	resolvedContentType := strings.TrimSpace(contentType)
	if resolvedContentType == "" {
		if len(data) > 0 {
			resolvedContentType = http.DetectContentType(data)
		} else {
			resolvedContentType = "application/octet-stream"
		}
	}

	resolvedFilename := strings.TrimSpace(filename)
	if resolvedFilename == "" {
		resolvedFilename = filepath.Base(cleanKey)
	}

	summary := &ObjectSummary{
		Key:         cleanKey,
		Category:    ParseCategoryFromKey(cleanKey),
		Filename:    resolvedFilename,
		Size:        int64(len(data)),
		ContentType: resolvedContentType,
		UploadedAt:  time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}

	metaBytes, err := json.Marshal(summary)
	if err == nil {
		_ = os.WriteFile(targetPath+metaFileSuffix, metaBytes, 0o640)
	}
	s.setIndexEntry(cleanKey, *summary)

	return summary, nil
}

// PutStream atomically streams r into the validated relative object key up to maxBytes,
// optionally verifying leading magic bytes via prefixCheck before committing.
func (s *LocalStorage) PutStream(
	_ context.Context,
	key string,
	r io.Reader,
	maxBytes int64,
	contentType string,
	filename string,
	prefixCheck func(sample []byte) error,
) (*ObjectSummary, error) {
	if r == nil {
		return nil, ErrEmptyFile
	}
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, ErrInvalidKey
	}

	parentDir := filepath.Dir(targetPath)
	if err := os.MkdirAll(parentDir, 0o750); err != nil {
		return nil, fmt.Errorf("create object parent directory: %w", err)
	}
	if err := s.verifyPathInsideBase(parentDir); err != nil {
		return nil, err
	}

	tmpFile, err := os.CreateTemp(parentDir, ".upload-*")
	if err != nil {
		return nil, fmt.Errorf("create temp upload file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	src := r
	if maxBytes > 0 {
		src = io.LimitReader(r, maxBytes+1)
	}
	buf := make([]byte, 32*1024)
	var (
		sniffBuf     [512]byte
		sniffLen     int
		totalWritten int64
		checked      bool
	)

	for {
		n, readErr := src.Read(buf)
		if n > 0 {
			if sniffLen < len(sniffBuf) {
				copied := copy(sniffBuf[sniffLen:], buf[:n])
				sniffLen += copied
			}
			if !checked && prefixCheck != nil && sniffLen >= 5 {
				checked = true
				if checkErr := prefixCheck(sniffBuf[:sniffLen]); checkErr != nil {
					_ = tmpFile.Close()
					return nil, checkErr
				}
			}
			totalWritten += int64(n)
			if maxBytes > 0 && totalWritten > maxBytes {
				_ = tmpFile.Close()
				return nil, fmt.Errorf("%w: max %d bytes", ErrFileTooLarge, maxBytes)
			}
			if _, writeErr := tmpFile.Write(buf[:n]); writeErr != nil {
				_ = tmpFile.Close()
				return nil, fmt.Errorf("write object data: %w", writeErr)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = tmpFile.Close()
			return nil, fmt.Errorf("read stream: %w", readErr)
		}
	}

	if totalWritten == 0 {
		_ = tmpFile.Close()
		return nil, ErrEmptyFile
	}
	if !checked && prefixCheck != nil {
		if checkErr := prefixCheck(sniffBuf[:sniffLen]); checkErr != nil {
			_ = tmpFile.Close()
			return nil, checkErr
		}
	}
	if err := tmpFile.Close(); err != nil {
		return nil, fmt.Errorf("close temp upload file: %w", err)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return nil, fmt.Errorf("commit object file: %w", err)
	}
	cleanupTmp = false

	resolvedContentType := strings.TrimSpace(contentType)
	if resolvedContentType == "" {
		if sniffLen > 0 {
			resolvedContentType = http.DetectContentType(sniffBuf[:sniffLen])
		} else {
			resolvedContentType = "application/octet-stream"
		}
	}
	resolvedFilename := strings.TrimSpace(filename)
	if resolvedFilename == "" {
		resolvedFilename = filepath.Base(cleanKey)
	}

	summary := &ObjectSummary{
		Key:         cleanKey,
		Category:    ParseCategoryFromKey(cleanKey),
		Filename:    resolvedFilename,
		Size:        totalWritten,
		ContentType: resolvedContentType,
		UploadedAt:  time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}
	metaBytes, err := json.Marshal(summary)
	if err == nil {
		_ = os.WriteFile(targetPath+metaFileSuffix, metaBytes, 0o640)
	}
	s.setIndexEntry(cleanKey, *summary)

	return summary, nil
}

// Head returns object metadata without opening the underlying file handle.
// If the file has disappeared externally, Head evicts the stale entry from the
// in-memory index and returns ErrNotFound.
func (s *LocalStorage) Head(_ context.Context, key string) (*ObjectSummary, error) {
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, ErrInvalidKey
	}

	info, err := os.Lstat(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.deleteIndexEntry(cleanKey)
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("stat storage object: %w", err)
	}
	if info.IsDir() {
		return nil, ErrNotFound
	}
	if err := s.verifyPathInsideBase(targetPath); err != nil {
		return nil, err
	}

	if cached, ok := s.getIndexEntry(cleanKey); ok {
		cached.Size = info.Size()
		return &cached, nil
	}

	summary := s.readSummary(cleanKey, targetPath, info, nil)
	return &summary, nil
}

// Open opens a stored object as an io.ReadSeekCloser along with its ObjectSummary without
// buffering the entire file in heap memory. If the file has disappeared externally, Open
// evicts the stale entry from the in-memory index and returns ErrNotFound.
func (s *LocalStorage) Open(_ context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error) {
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, nil, ErrInvalidKey
	}

	info, err := os.Lstat(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.deleteIndexEntry(cleanKey)
			return nil, nil, ErrNotFound
		}
		return nil, nil, fmt.Errorf("stat storage object: %w", err)
	}
	if info.IsDir() {
		return nil, nil, ErrNotFound
	}
	if err := s.verifyPathInsideBase(targetPath); err != nil {
		return nil, nil, err
	}

	f, err := os.Open(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.deleteIndexEntry(cleanKey)
			return nil, nil, ErrNotFound
		}
		return nil, nil, fmt.Errorf("open storage object: %w", err)
	}

	var summary ObjectSummary
	if cached, ok := s.getIndexEntry(cleanKey); ok {
		summary = cached
		summary.Size = info.Size()
	} else {
		var sniff []byte
		if _, metaErr := os.Stat(targetPath + metaFileSuffix); metaErr != nil {
			buf := make([]byte, 512)
			n, _ := f.Read(buf)
			if n > 0 {
				sniff = buf[:n]
			}
			if _, seekErr := f.Seek(0, io.SeekStart); seekErr != nil {
				_ = f.Close()
				return nil, nil, fmt.Errorf("rewind storage object: %w", seekErr)
			}
		}
		summary = s.readSummary(cleanKey, targetPath, info, sniff)
	}

	return f, &summary, nil
}

// Get reads the stored object and its metadata for key.
func (s *LocalStorage) Get(_ context.Context, key string) (*ObjectData, error) {
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return nil, ErrInvalidKey
	}

	info, err := os.Lstat(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.deleteIndexEntry(cleanKey)
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("stat storage object: %w", err)
	}
	if info.IsDir() {
		return nil, ErrNotFound
	}
	if err := s.verifyPathInsideBase(targetPath); err != nil {
		return nil, err
	}

	body, err := os.ReadFile(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("read storage object: %w", err)
	}

	summary := s.readSummary(cleanKey, targetPath, info, body)
	return &ObjectData{
		Body:        body,
		ContentType: summary.ContentType,
		Filename:    summary.Filename,
		Size:        int64(len(body)),
		UploadedAt:  summary.UploadedAt,
	}, nil
}

// Delete removes the stored object and its metadata sidecar. Deleting a missing object is a no-op.
func (s *LocalStorage) Delete(_ context.Context, key string) error {
	cleanKey, targetPath, err := s.resolveSafePath(key)
	if err != nil {
		return err
	}
	if strings.HasSuffix(cleanKey, metaFileSuffix) {
		return ErrInvalidKey
	}

	if _, err := os.Lstat(targetPath); err == nil {
		if err := s.verifyPathInsideBase(targetPath); err != nil {
			return err
		}
	}

	if err := os.Remove(targetPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("delete storage object: %w", err)
	}
	_ = os.Remove(targetPath + metaFileSuffix)
	s.deleteIndexEntry(cleanKey)
	return nil
}

// List returns stored objects whose key starts with prefix.
// It serves queries from an in-memory sorted prefix index (cold-loaded once on first List)
// using binary search without scanning unrelated keys or over-allocating slices.
func (s *LocalStorage) List(_ context.Context, prefix string) ([]ObjectSummary, error) {
	cleanPrefix, err := normalizeListPrefix(prefix)
	if err != nil {
		return nil, err
	}

	if err := s.ensureIndexLoaded(); err != nil {
		return nil, err
	}

	s.indexMu.RLock()
	start, end := s.findPrefixRangeLocked(cleanPrefix)
	matchCount := end - start
	results := make([]ObjectSummary, matchCount)
	if matchCount > 0 {
		copy(results, s.sortedEntries[start:end])
	}
	s.indexMu.RUnlock()

	return results, nil
}

// ListPrefixes returns stored objects matching any of the given prefixes in sorted,
// deduplicated key order under a single read lock acquisition.
func (s *LocalStorage) ListPrefixes(_ context.Context, prefixes []string) ([]ObjectSummary, error) {
	if len(prefixes) == 0 {
		return make([]ObjectSummary, 0), nil
	}

	cleaned := make([]string, 0, len(prefixes))
	for _, p := range prefixes {
		cleanPrefix, err := normalizeListPrefix(p)
		if err != nil {
			return nil, err
		}
		cleaned = append(cleaned, cleanPrefix)
	}

	slices.Sort(cleaned)
	// Deduplicate and prune prefixes already covered by a shorter prefix.
	effective := cleaned[:0]
	for _, p := range cleaned {
		if len(effective) > 0 && strings.HasPrefix(p, effective[len(effective)-1]) {
			continue
		}
		effective = append(effective, p)
	}

	if err := s.ensureIndexLoaded(); err != nil {
		return nil, err
	}

	type indexRange struct {
		start int
		end   int
	}

	s.indexMu.RLock()
	ranges := make([]indexRange, 0, len(effective))
	totalCount := 0
	for _, p := range effective {
		start, end := s.findPrefixRangeLocked(p)
		if end > start {
			ranges = append(ranges, indexRange{start: start, end: end})
			totalCount += end - start
		}
	}
	results := make([]ObjectSummary, 0, totalCount)
	for _, r := range ranges {
		results = append(results, s.sortedEntries[r.start:r.end]...)
	}
	s.indexMu.RUnlock()

	return results, nil
}

func normalizeListPrefix(prefix string) (string, error) {
	cleanPrefix := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(prefix)), "/")
	if strings.Contains(cleanPrefix, "..") || strings.ContainsRune(cleanPrefix, 0) {
		return "", ErrPathTraversal
	}
	return cleanPrefix, nil
}

// prefixUpperBound returns the smallest string strictly greater than all strings
// starting with prefix. Returns ("", false) when no such bound exists.
func prefixUpperBound(prefix string) (string, bool) {
	for i := len(prefix) - 1; i >= 0; i-- {
		if prefix[i] < 0xff {
			b := make([]byte, i+1)
			copy(b, prefix[:i])
			b[i] = prefix[i] + 1
			return string(b), true
		}
	}
	return "", false
}

func compareEntryKey(entry ObjectSummary, key string) int {
	return cmp.Compare(entry.Key, key)
}

func (s *LocalStorage) findPrefixRangeLocked(cleanPrefix string) (int, int) {
	n := len(s.sortedEntries)
	if n == 0 {
		return 0, 0
	}
	if cleanPrefix == "" {
		return 0, n
	}

	start, _ := slices.BinarySearchFunc(s.sortedEntries, cleanPrefix, compareEntryKey)
	if start >= n {
		return n, n
	}

	if upper, ok := prefixUpperBound(cleanPrefix); ok {
		relEnd, _ := slices.BinarySearchFunc(s.sortedEntries[start:], upper, compareEntryKey)
		return start, start + relEnd
	}
	return start, n
}

func (s *LocalStorage) ensureIndexLoaded() error {
	s.indexMu.RLock()
	loaded := s.indexLoaded
	s.indexMu.RUnlock()
	if loaded {
		return nil
	}

	s.indexMu.Lock()
	if s.indexLoaded {
		s.indexMu.Unlock()
		return nil
	}
	if s.loadState != nil {
		ls := s.loadState
		s.indexMu.Unlock()
		<-ls.done
		return ls.err
	}

	ls := &indexLoadState{done: make(chan struct{})}
	s.loadState = ls
	s.pendingDeltas = make(map[string]indexDelta)
	beforeScan := s.testBeforeDiskScan
	s.indexMu.Unlock()

	finished := false
	defer func() {
		if !finished {
			s.indexMu.Lock()
			s.pendingDeltas = nil
			ls.err = errors.New("storage index load aborted")
			s.loadState = nil
			close(ls.done)
			s.indexMu.Unlock()
		}
	}()

	if beforeScan != nil {
		beforeScan()
	}

	items, err := s.listFromDisk("")
	var idx map[string]ObjectSummary
	if err == nil {
		idx = make(map[string]ObjectSummary, len(items))
		for _, item := range items {
			idx[item.Key] = item
		}
	}

	s.indexMu.Lock()
	if err == nil {
		for k, delta := range s.pendingDeltas {
			if delta.deleted {
				delete(idx, k)
			} else {
				idx[k] = delta.summary
			}
		}
		sorted := make([]ObjectSummary, 0, len(idx))
		for _, item := range idx {
			sorted = append(sorted, item)
		}
		slices.SortFunc(sorted, func(a, b ObjectSummary) int {
			return cmp.Compare(a.Key, b.Key)
		})
		s.index = idx
		s.sortedEntries = sorted
		s.indexLoaded = true
	}
	s.pendingDeltas = nil
	ls.err = err
	s.loadState = nil
	finished = true
	close(ls.done)
	s.indexMu.Unlock()
	return err
}

func (s *LocalStorage) setIndexEntry(cleanKey string, summary ObjectSummary) {
	s.indexMu.Lock()
	if s.indexLoaded {
		s.index[cleanKey] = summary
		pos, found := slices.BinarySearchFunc(s.sortedEntries, cleanKey, compareEntryKey)
		if found {
			s.sortedEntries[pos] = summary
		} else {
			s.sortedEntries = slices.Insert(s.sortedEntries, pos, summary)
		}
	} else if s.loadState != nil {
		s.pendingDeltas[cleanKey] = indexDelta{summary: summary}
	}
	s.indexMu.Unlock()
}

func (s *LocalStorage) deleteIndexEntry(cleanKey string) {
	s.indexMu.Lock()
	if s.indexLoaded {
		if _, exists := s.index[cleanKey]; exists {
			delete(s.index, cleanKey)
			if pos, found := slices.BinarySearchFunc(s.sortedEntries, cleanKey, compareEntryKey); found {
				s.sortedEntries = slices.Delete(s.sortedEntries, pos, pos+1)
			}
		}
	} else if s.loadState != nil {
		s.pendingDeltas[cleanKey] = indexDelta{deleted: true}
	}
	s.indexMu.Unlock()
}

func (s *LocalStorage) getIndexEntry(cleanKey string) (ObjectSummary, bool) {
	s.indexMu.RLock()
	defer s.indexMu.RUnlock()
	if s.indexLoaded {
		summary, ok := s.index[cleanKey]
		return summary, ok
	}
	if s.loadState != nil {
		if delta, ok := s.pendingDeltas[cleanKey]; ok && !delta.deleted {
			return delta.summary, true
		}
	}
	return ObjectSummary{}, false
}

// computeWalkStartDir computes the deepest directory under baseDir that contains all keys matching cleanPrefix.
func (s *LocalStorage) computeWalkStartDir(cleanPrefix string) string {
	if cleanPrefix == "" {
		return s.baseDir
	}
	var dirPrefix string
	if before, ok := strings.CutSuffix(cleanPrefix, "/"); ok {
		dirPrefix = before
	} else if idx := strings.LastIndex(cleanPrefix, "/"); idx >= 0 {
		dirPrefix = cleanPrefix[:idx]
	}
	if dirPrefix == "" {
		return s.baseDir
	}
	return filepath.Join(s.baseDir, filepath.FromSlash(dirPrefix))
}

// listFromDisk walks only the pruned directory subtree matching cleanPrefix.
func (s *LocalStorage) listFromDisk(cleanPrefix string) ([]ObjectSummary, error) {
	startDir := s.computeWalkStartDir(cleanPrefix)
	if _, err := os.Stat(startDir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return make([]ObjectSummary, 0), nil
		}
		return nil, fmt.Errorf("list storage objects: %w", err)
	}

	results := make([]ObjectSummary, 0)
	err := filepath.WalkDir(startDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if d.IsDir() {
			if path == s.baseDir || cleanPrefix == "" {
				return nil
			}
			rel, err := filepath.Rel(s.baseDir, path)
			if err != nil {
				return filepath.SkipDir
			}
			relDir := filepath.ToSlash(rel) + "/"
			if !strings.HasPrefix(relDir, cleanPrefix) && !strings.HasPrefix(cleanPrefix, relDir) {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, metaFileSuffix) || strings.HasPrefix(name, ".healthcheck-") || strings.HasPrefix(name, ".upload-") {
			return nil
		}
		rel, err := filepath.Rel(s.baseDir, path)
		if err != nil {
			return nil
		}
		key := filepath.ToSlash(rel)
		if cleanPrefix != "" && !strings.HasPrefix(key, cleanPrefix) {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		results = append(results, s.readSummary(key, path, info, nil))
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list storage objects: %w", err)
	}

	slices.SortFunc(results, func(a, b ObjectSummary) int {
		return cmp.Compare(a.Key, b.Key)
	})
	return results, nil
}

// CheckWritable verifies that the local storage root exists and is writable.
func (s *LocalStorage) CheckWritable(_ context.Context) error {
	info, err := os.Stat(s.baseDir)
	if err != nil {
		return fmt.Errorf("stat storage directory: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("storage path %q is not a directory", s.baseDir)
	}

	probe, err := os.CreateTemp(s.baseDir, ".healthcheck-*")
	if err != nil {
		return fmt.Errorf("storage directory not writable: %w", err)
	}
	probeName := probe.Name()
	if _, err := probe.WriteString("ok"); err != nil {
		_ = probe.Close()
		_ = os.Remove(probeName)
		return fmt.Errorf("write storage health probe: %w", err)
	}
	if err := probe.Close(); err != nil {
		_ = os.Remove(probeName)
		return fmt.Errorf("close storage health probe: %w", err)
	}
	if err := os.Remove(probeName); err != nil {
		return fmt.Errorf("remove storage health probe: %w", err)
	}
	return nil
}

func (s *LocalStorage) resolveSafePath(rawKey string) (string, string, error) {
	if strings.TrimSpace(rawKey) == "" {
		return "", "", ErrInvalidKey
	}
	if strings.ContainsRune(rawKey, 0) {
		return "", "", ErrPathTraversal
	}
	if strings.Contains(rawKey, "\\") {
		return "", "", ErrPathTraversal
	}
	if strings.HasPrefix(rawKey, "/") || filepath.IsAbs(rawKey) {
		return "", "", ErrPathTraversal
	}

	segments := strings.Split(rawKey, "/")
	for _, seg := range segments {
		if seg == ".." || seg == "." || seg == "" {
			return "", "", ErrPathTraversal
		}
		if strings.Contains(seg, ":") {
			return "", "", ErrPathTraversal
		}
	}

	cleanKey := strings.Join(segments, "/")
	targetPath := filepath.Clean(filepath.Join(s.baseDir, filepath.FromSlash(cleanKey)))
	rel, err := filepath.Rel(s.baseDir, targetPath)
	if err != nil {
		return "", "", ErrPathTraversal
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", "", ErrPathTraversal
	}

	return cleanKey, targetPath, nil
}

func (s *LocalStorage) verifyPathInsideBase(path string) error {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return fmt.Errorf("resolve storage path: %w", err)
	}
	rel, err := filepath.Rel(s.baseDir, resolved)
	if err != nil {
		return ErrPathTraversal
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return ErrPathTraversal
	}
	return nil
}

func (s *LocalStorage) readSummary(key, targetPath string, info fs.FileInfo, body []byte) ObjectSummary {
	if rawMeta, err := os.ReadFile(targetPath + metaFileSuffix); err == nil {
		var meta ObjectSummary
		if json.Unmarshal(rawMeta, &meta) == nil && meta.Key != "" {
			meta.Size = info.Size()
			return meta
		}
	}

	contentType := "application/octet-stream"
	if len(body) > 0 {
		contentType = http.DetectContentType(body)
	}
	return ObjectSummary{
		Key:         key,
		Category:    ParseCategoryFromKey(key),
		Filename:    filepath.Base(key),
		Size:        info.Size(),
		ContentType: contentType,
		UploadedAt:  info.ModTime().UTC().Format("2006-01-02T15:04:05.000Z"),
	}
}
