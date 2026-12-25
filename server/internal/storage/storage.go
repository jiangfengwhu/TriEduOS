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
	DefaultMaxUploadBytes     int64 = 10 * 1024 * 1024 // 10 MB default
	MaxTextbookDocUploadBytes int64 = 25 * 1024 * 1024 // 25 MB for BYOD textbook PDFs/slides
	metaFileSuffix                  = ".meta.json"
)

var (
	ErrInvalidKey     = errors.New("invalid storage key")
	ErrPathTraversal  = errors.New("path traversal detected")
	ErrNotFound       = errors.New("storage object not found")
	ErrEmptyFile      = errors.New("cannot upload an empty file")
	ErrFileTooLarge   = errors.New("file exceeds maximum allowed size")
	nonSafeFileChars  = regexp.MustCompile(`[^a-zA-Z0-9._-]`)
	multipleUnder     = regexp.MustCompile(`_+`)
	nonSafeScopeChars = regexp.MustCompile(`[^a-zA-Z0-9_-]`)
)

// Category matches the attachment categories used in src/worker/storage/r2.ts.
type Category string

const (
	CategoryHomework         Category = "homework"
	CategoryLessonMaterials  Category = "lesson-materials"
	CategoryTextbookDocs     Category = "textbook-docs"
	CategoryAvatars          Category = "avatars"
	CategoryAnnouncements    Category = "announcements"
	CategoryMistakePhotos    Category = "mistake-photos"
	CategoryLeaveAttachments Category = "leave-attachments"
	CategoryMessages         Category = "messages"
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
	Open(ctx context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error)
	Delete(ctx context.Context, key string) error
	List(ctx context.Context, prefix string) ([]ObjectSummary, error)
	CheckWritable(ctx context.Context) error
}

// LocalStorage implements Store backed by a local filesystem directory.
type LocalStorage struct {
	baseDir     string
	indexMu     sync.RWMutex
	indexLoaded bool
	index       map[string]ObjectSummary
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

// ParseCategoryFromKey infers the storage category from an object key.
func ParseCategoryFromKey(key string) Category {
	switch {
	case strings.Contains(key, "/homework/"):
		return CategoryHomework
	case strings.Contains(key, "/textbook-docs/"):
		return CategoryTextbookDocs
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
// It serves queries from an in-memory summary index (cold-loaded once on first List)
// and supports prefix-pruned directory walking.
func (s *LocalStorage) List(_ context.Context, prefix string) ([]ObjectSummary, error) {
	cleanPrefix := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(prefix)), "/")
	if strings.Contains(cleanPrefix, "..") || strings.ContainsRune(cleanPrefix, 0) {
		return nil, ErrPathTraversal
	}

	if err := s.ensureIndexLoaded(); err != nil {
		return nil, err
	}

	s.indexMu.RLock()
	results := make([]ObjectSummary, 0, len(s.index))
	for k, summary := range s.index {
		if cleanPrefix == "" || strings.HasPrefix(k, cleanPrefix) {
			results = append(results, summary)
		}
	}
	s.indexMu.RUnlock()

	slices.SortFunc(results, func(a, b ObjectSummary) int {
		return cmp.Compare(a.Key, b.Key)
	})
	return results, nil
}

func (s *LocalStorage) ensureIndexLoaded() error {
	s.indexMu.RLock()
	loaded := s.indexLoaded
	s.indexMu.RUnlock()
	if loaded {
		return nil
	}

	s.indexMu.Lock()
	defer s.indexMu.Unlock()
	if s.indexLoaded {
		return nil
	}

	items, err := s.listFromDisk("")
	if err != nil {
		return err
	}
	idx := make(map[string]ObjectSummary, len(items))
	for _, item := range items {
		idx[item.Key] = item
	}
	s.index = idx
	s.indexLoaded = true
	return nil
}

func (s *LocalStorage) setIndexEntry(cleanKey string, summary ObjectSummary) {
	s.indexMu.Lock()
	if s.indexLoaded {
		s.index[cleanKey] = summary
	}
	s.indexMu.Unlock()
}

func (s *LocalStorage) deleteIndexEntry(cleanKey string) {
	s.indexMu.Lock()
	if s.indexLoaded {
		delete(s.index, cleanKey)
	}
	s.indexMu.Unlock()
}

func (s *LocalStorage) getIndexEntry(cleanKey string) (ObjectSummary, bool) {
	s.indexMu.RLock()
	defer s.indexMu.RUnlock()
	if !s.indexLoaded {
		return ObjectSummary{}, false
	}
	summary, ok := s.index[cleanKey]
	return summary, ok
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
