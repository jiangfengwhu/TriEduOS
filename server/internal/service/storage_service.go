package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

const (
	maxJSONUploadContentBytes = 2 << 20 // 2 MiB decoded content limit for JSON text/markdown uploads
	magicSniffBytes           = 512
)

var (
	validStorageCategories = map[storage.Category]struct{}{
		storage.CategoryHomework:         {},
		storage.CategoryLessonMaterials:  {},
		storage.CategoryTextbookDocs:     {},
		storage.CategoryAvatars:          {},
		storage.CategoryAnnouncements:    {},
		storage.CategoryMistakePhotos:       {},
		storage.CategoryLeaveAttachments:    {},
		storage.CategoryMessages:            {},
		storage.CategoryFeedbackAttachments: {},
	}

	allowedMultipartMIMETypes = map[string]struct{}{
		"application/pdf":               {},
		"application/vnd.ms-powerpoint": {},
		"application/vnd.openxmlformats-officedocument.presentationml.presentation": {},
		"application/msword": {},
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document": {},
		"text/markdown": {},
		"text/plain":    {},
		"image/png":     {},
		"image/jpeg":    {},
		"image/webp":    {},
		"audio/webm":    {},
		"audio/ogg":     {},
		"audio/mp4":     {},
		"audio/mpeg":    {},
		"audio/wav":     {},
	}

	audioMIMETypes = map[string]struct{}{
		"audio/webm": {},
		"audio/ogg":  {},
		"audio/mp4":  {},
		"audio/mpeg": {},
		"audio/wav":  {},
	}

	imageOnlyMIMETypes = map[string]struct{}{
		"image/png":  {},
		"image/jpeg": {},
		"image/webp": {},
	}

	leaveAttachmentMIMETypes = map[string]struct{}{
		"image/png":       {},
		"image/jpeg":      {},
		"image/webp":      {},
		"application/pdf": {},
	}

	allowedJSONMIMETypes = map[string]struct{}{
		"text/plain":    {},
		"text/markdown": {},
	}

	dangerousExtensions = map[string]struct{}{
		".svg":   {},
		".svgz":  {},
		".html":  {},
		".htm":   {},
		".xhtml": {},
		".xml":   {},
		".js":    {},
		".mjs":   {},
		".cjs":   {},
		".ts":    {},
		".jsx":   {},
		".tsx":   {},
		".php":   {},
		".sh":    {},
		".bash":  {},
		".bat":   {},
		".cmd":   {},
		".ps1":   {},
		".exe":   {},
		".dll":   {},
		".so":    {},
		".jsp":   {},
		".asp":   {},
		".aspx":  {},
	}

	mimeAllowedExtensions = map[string][]string{
		"image/png":       {".png"},
		"image/jpeg":      {".jpg", ".jpeg"},
		"image/webp":      {".webp"},
		"application/pdf": {".pdf"},
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document":   {".docx"},
		"application/vnd.openxmlformats-officedocument.presentationml.presentation": {".pptx"},
		"application/msword":            {".doc"},
		"application/vnd.ms-powerpoint": {".ppt"},
		"text/plain":                    {".txt"},
		"text/markdown":                 {".md", ".markdown"},
		"audio/webm":                    {".webm"},
		"audio/ogg":                     {".ogg"},
		"audio/mp4":                     {".m4a"},
		"audio/mpeg":                    {".mp3"},
		"audio/wav":                     {".wav"},
	}

	safeInlineMIMETypes = map[string]struct{}{
		"image/png":       {},
		"image/jpeg":      {},
		"image/webp":      {},
		"application/pdf": {},
		"text/plain":      {},
		"audio/webm":      {},
		"audio/ogg":       {},
		"audio/mp4":       {},
		"audio/mpeg":      {},
		"audio/wav":       {},
	}
)

type storageAuthReader interface {
	FindLeaveByAttachmentKey(ctx context.Context, key string) (*repository.LeaveAttachmentRecord, error)
	FindMessageByAttachmentKey(ctx context.Context, key string) (*repository.MessageAttachmentRecord, error)
	FindTextbookDocumentByKey(ctx context.Context, key string) (*repository.TextbookDocumentAuthRecord, error)
	FindHomeworkSubmissionByAttachmentKey(ctx context.Context, key string) (*repository.HomeworkSubmissionAuthRecord, error)
	FindAssignmentByAttachmentKey(ctx context.Context, key string) (*repository.AssignmentAttachmentAuthRecord, error)
	FindLessonPlanByAttachmentKey(ctx context.Context, key string) (*repository.LessonPlanAttachmentAuthRecord, error)
	FindAnnouncementByAttachmentKey(ctx context.Context, key string) (*repository.AnnouncementAttachmentAuthRecord, error)
	IsParentOfStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error)
	ListParentLinkedStudentsInClass(ctx context.Context, parentUserID, classID string) ([]string, error)
	IsClassInSchool(ctx context.Context, classID, schoolID string) (bool, error)
}

type multiAssignmentStorageAuthReader interface {
	FindAssignmentsByAttachmentKey(ctx context.Context, key string) ([]repository.AssignmentAttachmentAuthRecord, error)
}

type substituteLessonPlanStorageAuthReader interface {
	IsSubstituteTeacherForLessonPlanToday(ctx context.Context, schoolID, teacherID, lessonPlanID string) (bool, error)
}

type classAuthChecker interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	IsTeacherOfStudent(ctx context.Context, user *auth.AuthUser, studentID string) (bool, error)
	CanReadClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
}

// StorageService enforces TriEduOS storage upload validation and download RBAC
// on top of server/internal/storage.Store.
type StorageService struct {
	store           storage.Store
	storageAuthRepo storageAuthReader
	classRepo       classAuthChecker
}

func NewStorageService(
	store storage.Store,
	storageAuthRepo *repository.StorageAuthRepository,
	classRepo *repository.ClassRepository,
) *StorageService {
	svc := &StorageService{
		store: store,
	}
	if storageAuthRepo != nil {
		svc.storageAuthRepo = storageAuthRepo
	}
	if classRepo != nil {
		svc.classRepo = classRepo
	}
	return svc
}

type parsedStorageKey struct {
	SchoolID string
	Category storage.Category
	ScopeID  string
	Filename string
}

// parseCanonicalStorageKey strictly parses keys matching:
// schools/<schoolID>/<category>/<scopeID>/<filename>
func parseCanonicalStorageKey(rawKey string) (*parsedStorageKey, bool) {
	if rawKey == "" || strings.TrimSpace(rawKey) != rawKey {
		return nil, false
	}
	if strings.ContainsRune(rawKey, 0) || strings.Contains(rawKey, "\\") || strings.HasPrefix(rawKey, "/") {
		return nil, false
	}
	parts := strings.Split(rawKey, "/")
	if len(parts) < 5 || parts[0] != "schools" {
		return nil, false
	}
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, ":") {
			return nil, false
		}
	}
	category := storage.Category(parts[2])
	if _, ok := validStorageCategories[category]; !ok {
		return nil, false
	}
	return &parsedStorageKey{
		SchoolID: parts[1],
		Category: category,
		ScopeID:  parts[3],
		Filename: strings.Join(parts[4:], "/"),
	}, true
}

func normalizeCategory(raw string) storage.Category {
	cat := storage.Category(strings.TrimSpace(raw))
	if _, ok := validStorageCategories[cat]; ok {
		return cat
	}
	return storage.CategoryLessonMaterials
}

func baseMIME(contentType string) string {
	parts := strings.SplitN(contentType, ";", 2)
	return strings.ToLower(strings.TrimSpace(parts[0]))
}

func extensionMatchesMIME(ext, mime string) bool {
	if ext == "" {
		return true
	}
	allowed, ok := mimeAllowedExtensions[mime]
	if !ok {
		return false
	}
	return slices.Contains(allowed, ext)
}

// looksLikeMarkupOrScript detects HTML, SVG, XML, or script payloads even when
// http.DetectContentType classifies them as text/plain.
func looksLikeMarkupOrScript(sample []byte) bool {
	trimmed := bytes.TrimSpace(sample)
	// Strip UTF-8 BOM if present.
	trimmed = bytes.TrimPrefix(trimmed, []byte{0xEF, 0xBB, 0xBF})
	trimmed = bytes.TrimSpace(trimmed)
	lower := strings.ToLower(string(trimmed))
	dangerousPrefixes := []string{
		"<!doctype html",
		"<html",
		"<head",
		"<body",
		"<svg",
		"<script",
		"<?xml",
		"<iframe",
		"<object",
		"<embed",
	}
	for _, prefix := range dangerousPrefixes {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	if strings.Contains(lower, "<script") || strings.Contains(lower, "<svg") {
		return true
	}
	return false
}

func canonicalizeDeclaredAudioMIME(declaredBase string) string {
	switch declaredBase {
	case "audio/x-m4a", "audio/m4a":
		return "audio/mp4"
	case "audio/x-wav", "audio/wave", "audio/vnd.wave":
		return "audio/wav"
	case "audio/mp3":
		return "audio/mpeg"
	default:
		return declaredBase
	}
}

func isMPEGFrameSyncHeader(sample []byte) bool {
	if len(sample) < 2 {
		return false
	}
	if sample[0] != 0xFF || (sample[1]&0xE0) != 0xE0 {
		return false
	}
	// Reject reserved MPEG audio version (01) and reserved layer (00).
	versionBits := (sample[1] >> 3) & 0x03
	layerBits := (sample[1] >> 1) & 0x03
	return versionBits != 0x01 && layerBits != 0x00
}

// detectRealMIME inspects the leading magic bytes and validates against the filename extension.
func detectRealMIME(sample []byte, ext, declaredBase string) (string, error) {
	if len(sample) == 0 {
		return "", apierror.BadRequest("VALIDATION_ERROR", "Cannot upload an empty file")
	}

	if strings.HasPrefix(declaredBase, "video/") {
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Video content type is not allowed (%s)", declaredBase))
	}
	normalizedDeclared := canonicalizeDeclaredAudioMIME(declaredBase)

	// 1. Binary magic byte signatures
	switch {
	case len(sample) >= 8 && bytes.Equal(sample[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'}):
		return "image/png", nil
	case len(sample) >= 3 && sample[0] == 0xFF && sample[1] == 0xD8 && sample[2] == 0xFF:
		return "image/jpeg", nil
	case len(sample) >= 12 && bytes.Equal(sample[:4], []byte("RIFF")) && bytes.Equal(sample[8:12], []byte("WEBP")):
		return "image/webp", nil
	case len(sample) >= 12 && bytes.Equal(sample[:4], []byte("RIFF")) && bytes.Equal(sample[8:12], []byte("WAVE")):
		return "audio/wav", nil
	case len(sample) >= 4 && bytes.Equal(sample[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}):
		// EBML container: strictly allow WebM audio only (reject video/* or non-.webm extensions).
		if ext == ".webm" || (ext == "" && normalizedDeclared == "audio/webm") {
			return "audio/webm", nil
		}
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "EBML container uploads are only allowed for .webm audio files")
	case len(sample) >= 4 && bytes.Equal(sample[:4], []byte("OggS")):
		if ext == ".ogg" || (ext == "" && normalizedDeclared == "audio/ogg") {
			return "audio/ogg", nil
		}
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "Ogg container uploads are only allowed for .ogg audio files")
	case len(sample) >= 12 && bytes.Equal(sample[4:8], []byte("ftyp")):
		// ISO BMFF (ftyp): strictly allow .m4a audio only; never allow .mp4 video containers.
		if ext == ".m4a" || (ext == "" && normalizedDeclared == "audio/mp4") {
			return "audio/mp4", nil
		}
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "MP4 container uploads are only allowed for .m4a audio files")
	case len(sample) >= 3 && bytes.Equal(sample[:3], []byte("ID3")):
		if ext == ".mp3" || (ext == "" && normalizedDeclared == "audio/mpeg") {
			return "audio/mpeg", nil
		}
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "ID3 audio uploads are only allowed for .mp3 files")
	case isMPEGFrameSyncHeader(sample):
		if ext == ".mp3" || (ext == "" && normalizedDeclared == "audio/mpeg") {
			return "audio/mpeg", nil
		}
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "MPEG audio uploads are only allowed for .mp3 files")
	case len(sample) >= 5 && bytes.Equal(sample[:5], []byte("%PDF-")):
		return "application/pdf", nil
	case len(sample) >= 4 && bytes.Equal(sample[:4], []byte{0x50, 0x4B, 0x03, 0x04}):
		switch ext {
		case ".docx":
			return "application/vnd.openxmlformats-officedocument.wordprocessingml.document", nil
		case ".pptx":
			return "application/vnd.openxmlformats-officedocument.presentationml.presentation", nil
		default:
			return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "ZIP archive uploads are only allowed for .docx and .pptx documents")
		}
	case len(sample) >= 8 && bytes.Equal(sample[:8], []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}):
		switch ext {
		case ".doc":
			return "application/msword", nil
		case ".ppt":
			return "application/vnd.ms-powerpoint", nil
		default:
			return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "Compound binary uploads are only allowed for .doc and .ppt documents")
		}
	}

	// 2. Fallback to Go's standard content sniffing
	detected := baseMIME(http.DetectContentType(sample))
	switch detected {
	case "text/html", "text/xml", "application/xml", "image/svg+xml", "application/javascript", "text/javascript":
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Executable or markup content type is not allowed (%s)", detected))
	}

	if looksLikeMarkupOrScript(sample) {
		return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "HTML, SVG, XML, or script content is not allowed")
	}

	if detected == "text/plain" {
		if bytes.IndexByte(sample, 0) >= 0 || !utf8.Valid(sample) {
			return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", "Invalid binary content masquerading as text")
		}
		if ext == ".md" || ext == ".markdown" || (ext == "" && declaredBase == "text/markdown") {
			return "text/markdown", nil
		}
		return "text/plain", nil
	}

	return "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Unsupported or unrecognized file content type: %s", detected))
}

func validateMIMEAndExtension(
	sample []byte,
	filename, declaredCT string,
	category storage.Category,
	jsonOnly bool,
) (safeFilename string, verifiedContentType string, err error) {
	trimmedName := strings.TrimSpace(filename)
	if trimmedName == "" {
		trimmedName = "upload"
	}
	safeFilename = storage.SanitizeFilename(trimmedName)
	ext := strings.ToLower(filepath.Ext(safeFilename))
	if _, banned := dangerousExtensions[ext]; banned {
		return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("File extension %s is not allowed", ext))
	}

	declaredBase := baseMIME(declaredCT)
	if strings.HasPrefix(declaredBase, "video/") || declaredBase == "text/html" || declaredBase == "image/svg+xml" || declaredBase == "application/javascript" || declaredBase == "text/javascript" || declaredBase == "application/xml" || declaredBase == "text/xml" {
		return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Content type %s is not allowed", declaredBase))
	}
	if jsonOnly && declaredBase != "" {
		if _, ok := allowedJSONMIMETypes[declaredBase]; !ok {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("JSON uploads only allow text/plain or text/markdown (got %s)", declaredBase))
		}
	}

	detectedBase, err := detectRealMIME(sample, ext, declaredBase)
	if err != nil {
		return "", "", err
	}

	if jsonOnly {
		if _, ok := allowedJSONMIMETypes[detectedBase]; !ok {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("JSON uploads only allow text/plain or text/markdown content (detected %s)", detectedBase))
		}
	}

	// Enforce extension <-> detected MIME consistency
	if ext != "" && !extensionMatchesMIME(ext, detectedBase) {
		// Allow .txt with text/markdown or .md with text/plain? No, require strict match.
		return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("File extension %s does not match detected content type %s", ext, detectedBase))
	}

	// Enforce declared Content-Type <-> detected MIME consistency when client provides a specific type
	if declaredBase != "" && declaredBase != "application/octet-stream" {
		normalizedDeclared := canonicalizeDeclaredAudioMIME(declaredBase)
		compatible := normalizedDeclared == detectedBase ||
			(declaredBase == "text/plain" && detectedBase == "text/markdown") ||
			(declaredBase == "text/markdown" && detectedBase == "text/plain")
		if !compatible {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Declared Content-Type %s does not match detected content type %s", declaredBase, detectedBase))
		}
	}

	// Enforce category-level MIME whitelist
	if _, isAudio := audioMIMETypes[detectedBase]; isAudio {
		if category != storage.CategoryHomework && category != storage.CategoryMessages {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Audio uploads are only allowed for homework and messages categories (got %s)", category))
		}
	}
	if category == storage.CategoryMistakePhotos {
		if _, ok := imageOnlyMIMETypes[detectedBase]; !ok {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("mistake-photos only allows PNG, JPEG, or WebP images (detected %s)", detectedBase))
		}
	}
	if category == storage.CategoryFeedbackAttachments {
		if _, ok := imageOnlyMIMETypes[detectedBase]; !ok {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("feedback-attachments only allows PNG, JPEG, or WebP images (detected %s)", detectedBase))
		}
	}
	if category == storage.CategoryLeaveAttachments {
		if _, ok := leaveAttachmentMIMETypes[detectedBase]; !ok {
			return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("leave-attachments only allows JPEG, PNG, WebP, or PDF files (detected %s)", detectedBase))
		}
	}
	if _, ok := allowedMultipartMIMETypes[detectedBase]; !ok {
		return "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Unsupported file type: %s", detectedBase))
	}

	verifiedContentType = detectedBase
	if detectedBase == "text/plain" || detectedBase == "text/markdown" {
		verifiedContentType = detectedBase + "; charset=utf-8"
	}
	return safeFilename, verifiedContentType, nil
}

func mapStorageUploadError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, storage.ErrFileTooLarge) {
		return apierror.PayloadTooLarge("FILE_TOO_LARGE", err.Error())
	}
	if errors.Is(err, storage.ErrEmptyFile) ||
		errors.Is(err, storage.ErrInvalidKey) ||
		errors.Is(err, storage.ErrPathTraversal) {
		return apierror.BadRequest("UPLOAD_ERROR", err.Error())
	}
	return err
}

// validateUploadPolicy enforces unified category RBAC and server-side scopeID owner binding
// across UploadMultipartStream and UploadJSON.
func (s *StorageService) validateUploadPolicy(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID string,
) (storage.Category, string, error) {
	if s.store == nil {
		return "", "", apierror.New(503, "STORAGE_UNAVAILABLE", "Storage backend is not configured")
	}
	if user == nil {
		return "", "", apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}

	category := normalizeCategory(rawCategory)

	if (category == storage.CategoryLessonMaterials ||
		category == storage.CategoryTextbookDocs ||
		category == storage.CategoryAnnouncements) &&
		user.Role != "teacher" && user.Role != "admin" {
		return "", "", apierror.Forbidden("FORBIDDEN", fmt.Sprintf("Only teachers can upload %s", category))
	}

	if (category == storage.CategoryLeaveAttachments || category == storage.CategoryMessages) &&
		user.Role != "parent" && user.Role != "teacher" && user.Role != "admin" {
		return "", "", apierror.Forbidden("FORBIDDEN", fmt.Sprintf("Not authorized to upload to %s", category))
	}

	// Default all categories to the authenticated uploader's own directory prefix.
	// Only controlled class-scoped lesson-materials uploads are permitted when the caller
	// explicitly specifies a classID belonging to their school that they are authorized to teach.
	scopeID := user.ID
	requestedScope := strings.TrimSpace(rawScopeID)
	if category == storage.CategoryLessonMaterials &&
		requestedScope != "" &&
		requestedScope != user.ID &&
		s.storageAuthRepo != nil &&
		s.classRepo != nil {
		if inSchool, err := s.storageAuthRepo.IsClassInSchool(ctx, requestedScope, user.SchoolID); err == nil && inSchool {
			if isTeacher, err := s.classRepo.IsTeacherOfClass(ctx, user, requestedScope); err == nil && isTeacher {
				scopeID = requestedScope
			}
		}
	}

	return category, scopeID, nil
}

// UploadMultipartStream validates category RBAC, sniffs leading magic bytes, enforces MIME/extension
// consistency, and streams body directly to storage without trusting client Content-Type.
func (s *StorageService) UploadMultipartStream(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType string,
	body io.Reader,
) (*storage.ObjectSummary, error) {
	category, scopeID, err := s.validateUploadPolicy(ctx, user, rawCategory, rawScopeID)
	if err != nil {
		return nil, err
	}
	if body == nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot upload an empty file")
	}

	sniffBuf := make([]byte, magicSniffBytes)
	n, readErr := io.ReadFull(body, sniffBuf)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		if _, ok := errors.AsType[*http.MaxBytesError](readErr); ok {
			return nil, apierror.PayloadTooLarge("FILE_TOO_LARGE", "Upload payload exceeds maximum allowed size")
		}
		return nil, apierror.BadRequest("UPLOAD_ERROR", "Failed to read upload stream")
	}
	headerBytes := sniffBuf[:n]

	safeFilename, verifiedCT, err := validateMIMEAndExtension(headerBytes, filename, contentType, category, false)
	if err != nil {
		return nil, err
	}

	var uploadBody io.Reader = io.MultiReader(bytes.NewReader(headerBytes), body)
	if imageutil.IsAllowedImageMIME(verifiedCT) {
		maxBytes := storage.MaxUploadBytesForCategory(category)
		rawImage, imgReadErr := io.ReadAll(io.LimitReader(uploadBody, maxBytes+1))
		if imgReadErr != nil {
			if _, ok := errors.AsType[*http.MaxBytesError](imgReadErr); ok {
				return nil, apierror.PayloadTooLarge("FILE_TOO_LARGE", "Upload payload exceeds maximum allowed size")
			}
			return nil, apierror.BadRequest("UPLOAD_ERROR", "Failed to read upload stream")
		}
		if int64(len(rawImage)) > maxBytes {
			return nil, mapStorageUploadError(fmt.Errorf("%w: max %d bytes", storage.ErrFileTooLarge, maxBytes))
		}
		if len(rawImage) == 0 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot upload an empty file")
		}
		cleaned, cleanMIME, sanitizeErr := imageutil.SanitizeImageBytes(rawImage, verifiedCT)
		if sanitizeErr != nil {
			return nil, sanitizeErr
		}
		verifiedCT = cleanMIME
		uploadBody = bytes.NewReader(cleaned)
	}

	obj, err := s.store.UploadStream(ctx, storage.UploadStreamInput{
		SchoolID:    user.SchoolID,
		Category:    category,
		ScopeID:     scopeID,
		Filename:    safeFilename,
		ContentType: verifiedCT,
		Body:        uploadBody,
	})
	if err != nil {
		return nil, mapStorageUploadError(err)
	}
	return obj, nil
}

// UploadJSON handles JSON-based text/markdown uploads using the unified upload policy,
// strict text/plain & text/markdown whitelist, magic-byte inspection, and decoded size limit.
func (s *StorageService) UploadJSON(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType, content string,
) (*storage.ObjectSummary, error) {
	category, scopeID, err := s.validateUploadPolicy(ctx, user, rawCategory, rawScopeID)
	if err != nil {
		return nil, err
	}

	trimmedName := strings.TrimSpace(filename)
	if trimmedName == "" || content == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "filename and content are required")
	}

	rawBytes := []byte(content)
	if len(rawBytes) > maxJSONUploadContentBytes {
		return nil, apierror.PayloadTooLarge("PAYLOAD_TOO_LARGE", fmt.Sprintf("Uploaded content exceeds maximum allowed size of %d bytes", maxJSONUploadContentBytes))
	}

	if strings.TrimSpace(contentType) == "" {
		contentType = "text/plain; charset=utf-8"
	}

	sampleLen := min(len(rawBytes), magicSniffBytes)
	safeFilename, verifiedCT, err := validateMIMEAndExtension(rawBytes[:sampleLen], trimmedName, contentType, category, true)
	if err != nil {
		return nil, err
	}

	obj, err := s.store.Upload(ctx, storage.UploadInput{
		SchoolID:    user.SchoolID,
		Category:    category,
		ScopeID:     scopeID,
		Filename:    safeFilename,
		ContentType: verifiedCT,
		Body:        rawBytes,
	})
	if err != nil {
		return nil, mapStorageUploadError(err)
	}
	return obj, nil
}

type DownloadResult struct {
	Body        io.ReadSeekCloser
	ContentType string
	Filename    string
	Disposition string
	Size        int64
	ModTime     time.Time
}

// Download enforces canonical prefix parsing and full-category default-deny RBAC
// before reading the object from local storage.
func (s *StorageService) Download(ctx context.Context, user *auth.AuthUser, key, requestedDisposition string) (*DownloadResult, error) {
	if s.store == nil {
		return nil, apierror.New(503, "STORAGE_UNAVAILABLE", "Storage backend is not configured")
	}
	if strings.TrimSpace(key) == "" {
		return nil, apierror.BadRequest("MISSING_KEY", "Query parameter 'key' is required")
	}
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}

	if !storage.IsBuiltinTextbookKey(key) {
		parsed, ok := parseCanonicalStorageKey(key)
		if !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this object")
		}
		if parsed.SchoolID != user.SchoolID {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this object")
		}

		switch parsed.Category {
		case storage.CategoryMistakePhotos:
			if user.Role != "admin" && parsed.ScopeID != user.ID {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access another student's mistake photo")
			}

		case storage.CategoryFeedbackAttachments:
			if user.Role != "admin" && parsed.ScopeID != user.ID {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access another user's feedback attachment")
			}

		case storage.CategoryLeaveAttachments:
			if user.Role != "admin" {
				allowed, err := s.canUserAccessLeaveAttachment(ctx, user, key, parsed)
				if err != nil {
					return nil, err
				}
				if !allowed {
					return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this leave attachment")
				}
			}

		case storage.CategoryMessages:
			allowed, err := s.canUserAccessMessageAttachment(ctx, user, key, parsed)
			if err != nil {
				return nil, err
			}
			if !allowed {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this message attachment")
			}

		case storage.CategoryTextbookDocs:
			allowed, err := s.canUserAccessTextbookDoc(ctx, user, key, parsed)
			if err != nil {
				return nil, err
			}
			if !allowed {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this textbook document")
			}

		case storage.CategoryHomework:
			if user.Role != "admin" {
				allowed, err := s.canUserAccessHomework(ctx, user, key, parsed)
				if err != nil {
					return nil, err
				}
				if !allowed {
					return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this homework attachment")
				}
			}

		case storage.CategoryLessonMaterials:
			if user.Role != "admin" {
				allowed, err := s.canUserAccessLessonMaterial(ctx, user, key, parsed)
				if err != nil {
					return nil, err
				}
				if !allowed {
					return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this lesson material")
				}
			}

		case storage.CategoryAnnouncements:
			if user.Role != "admin" {
				allowed, err := s.canUserAccessAnnouncement(ctx, user, key, parsed)
				if err != nil {
					return nil, err
				}
				if !allowed {
					return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this announcement attachment")
				}
			}

		case storage.CategoryAvatars:
			// Authenticated users within the same school (verified above) may read avatars.

		default:
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this object")
		}
	}

	body, summary, err := s.store.Open(ctx, key)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return nil, apierror.NotFound("NOT_FOUND", "Object not found")
		}
		if errors.Is(err, storage.ErrInvalidKey) || errors.Is(err, storage.ErrPathTraversal) {
			return nil, apierror.BadRequest("INVALID_KEY", "Invalid object key")
		}
		return nil, err
	}

	disposition := "attachment"
	if requestedDisposition == "inline" {
		if _, safe := safeInlineMIMETypes[baseMIME(summary.ContentType)]; safe {
			disposition = "inline"
		}
	}

	var modTime time.Time
	if parsedTime, parseErr := time.Parse("2006-01-02T15:04:05.000Z", summary.UploadedAt); parseErr == nil {
		modTime = parsedTime
	}

	return &DownloadResult{
		Body:        body,
		ContentType: summary.ContentType,
		Filename:    summary.Filename,
		Disposition: disposition,
		Size:        summary.Size,
		ModTime:     modTime,
	}, nil
}

func (s *StorageService) canUserAccessLeaveAttachment(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	var leaveRow *repository.LeaveAttachmentRecord
	if s.storageAuthRepo != nil {
		var err error
		leaveRow, err = s.storageAuthRepo.FindLeaveByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
	}
	if leaveRow != nil {
		if leaveRow.ParentID == user.ID {
			return true, nil
		}
		if user.Role == "teacher" && s.classRepo != nil {
			return s.classRepo.IsTeacherOfClass(ctx, user, leaveRow.ClassID)
		}
		return false, nil
	}
	return parsed.ScopeID == user.ID, nil
}

func (s *StorageService) canUserAccessMessageAttachment(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	var msgRow *repository.MessageAttachmentRecord
	if s.storageAuthRepo != nil {
		var err error
		msgRow, err = s.storageAuthRepo.FindMessageByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
	}
	if msgRow != nil {
		if msgRow.SchoolID != "" && msgRow.SchoolID != user.SchoolID {
			return false, nil
		}
		if msgRow.RecalledAt != nil {
			return false, apierror.Gone("MESSAGE_RECALLED", "Attachment is unavailable because the message was recalled")
		}
		return (user.Role == "admin" && parsed.SchoolID == user.SchoolID) || msgRow.SenderUserID == user.ID || msgRow.RecipientUserID == user.ID, nil
	}
	return (user.Role == "admin" && parsed.SchoolID == user.SchoolID) || parsed.ScopeID == user.ID, nil
}

func (s *StorageService) canUserAccessTextbookDoc(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	if parsed.SchoolID != user.SchoolID {
		return false, nil
	}

	var doc *repository.TextbookDocumentAuthRecord
	if s.storageAuthRepo != nil {
		var err error
		doc, err = s.storageAuthRepo.FindTextbookDocumentByKey(ctx, key)
		if err != nil {
			return false, err
		}
	}
	if user.Role == "admin" {
		if doc != nil && doc.SchoolID != user.SchoolID {
			return false, nil
		}
		return true, nil
	}
	if doc == nil {
		return parsed.ScopeID == user.ID, nil
	}
	if doc.SchoolID != user.SchoolID {
		return false, nil
	}
	if doc.UploaderUserID == user.ID {
		return true, nil
	}
	if doc.SourceType == "courseware" && (doc.ClassID == nil || *doc.ClassID == "") {
		return user.Role == "teacher", nil
	}
	if doc.ClassID == nil || *doc.ClassID == "" {
		return true, nil
	}
	if s.classRepo == nil {
		return false, nil
	}
	return s.classRepo.CanReadClass(ctx, user, *doc.ClassID)
}

func (s *StorageService) findAssignmentsByAttachmentKey(ctx context.Context, key string) ([]repository.AssignmentAttachmentAuthRecord, error) {
	if s.storageAuthRepo == nil {
		return nil, nil
	}
	if multi, ok := s.storageAuthRepo.(multiAssignmentStorageAuthReader); ok {
		return multi.FindAssignmentsByAttachmentKey(ctx, key)
	}
	asg, err := s.storageAuthRepo.FindAssignmentByAttachmentKey(ctx, key)
	if err != nil || asg == nil {
		return nil, err
	}
	return []repository.AssignmentAttachmentAuthRecord{*asg}, nil
}

func (s *StorageService) canUserAccessAssignmentAttachment(ctx context.Context, user *auth.AuthUser, asg *repository.AssignmentAttachmentAuthRecord) (bool, error) {
	if asg == nil || asg.SchoolID != user.SchoolID {
		return false, nil
	}
	switch user.Role {
	case "teacher":
		if asg.TeacherUserID == user.ID {
			return true, nil
		}
		if s.classRepo == nil {
			return false, nil
		}
		return s.classRepo.IsTeacherOfClass(ctx, user, asg.ClassID)
	case "student":
		if asg.Status == "draft" || s.classRepo == nil {
			return false, nil
		}
		canRead, err := s.classRepo.CanReadClass(ctx, user, asg.ClassID)
		if err != nil || !canRead {
			return false, err
		}
		return isAssignmentVisibleToStudent(asg.TargetStudentIDsJSON, user.ID), nil
	case "parent":
		if asg.Status == "draft" || s.classRepo == nil {
			return false, nil
		}
		canRead, err := s.classRepo.CanReadClass(ctx, user, asg.ClassID)
		if err != nil || !canRead {
			return false, err
		}
		childIDs, err := s.storageAuthRepo.ListParentLinkedStudentsInClass(ctx, user.ID, asg.ClassID)
		if err != nil {
			return false, err
		}
		return isAssignmentVisibleToAnyStudent(asg.TargetStudentIDsJSON, childIDs), nil
	default:
		return false, nil
	}
}

func (s *StorageService) canUserAccessHomework(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	if s.storageAuthRepo != nil {
		// Prioritize assignment records over submission records so that a student submission
		// referencing an assignment's attachment_key can never bypass draft status or
		// differentiated targeting visibility rules.
		assignments, err := s.findAssignmentsByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if len(assignments) > 0 {
			for i := range assignments {
				allowed, err := s.canUserAccessAssignmentAttachment(ctx, user, &assignments[i])
				if err != nil {
					return false, err
				}
				if allowed {
					return true, nil
				}
			}
			return false, nil
		}

		sub, err := s.storageAuthRepo.FindHomeworkSubmissionByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if sub != nil {
			if sub.SchoolID != user.SchoolID {
				return false, nil
			}
			// Manual grade release isolation: voice feedback audio and teacher red-pen
			// annotated images must not be downloadable by students or parents while
			// the submission's grade_release_status is draft.
			if (sub.MatchedVoiceFeedback || sub.MatchedAnnotatedAttachment) && (user.Role == "student" || user.Role == "parent") {
				if !IsSubmissionGradeReleased(sub.GradeReleaseStatus) {
					return false, nil
				}
			}
			switch user.Role {
			case "student":
				return sub.StudentUserID == user.ID, nil
			case "parent":
				return s.storageAuthRepo.IsParentOfStudent(ctx, user.ID, sub.StudentUserID)
			case "teacher":
				if sub.TeacherUserID == user.ID {
					return true, nil
				}
				if s.classRepo == nil {
					return false, nil
				}
				inClass, err := s.classRepo.IsTeacherOfClass(ctx, user, sub.ClassID)
				if err != nil || inClass {
					return inClass, err
				}
				return s.classRepo.IsTeacherOfStudent(ctx, user, sub.StudentUserID)
			default:
				return false, nil
			}
		}
	}

	// Orphan historical homework file: non-admin allowed only under own userID prefix.
	return parsed.ScopeID == user.ID, nil
}

func (s *StorageService) canUserAccessLessonMaterial(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	if s.storageAuthRepo != nil {
		lp, err := s.storageAuthRepo.FindLessonPlanByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if lp != nil {
			if lp.SchoolID != user.SchoolID {
				return false, nil
			}
			if lp.TeacherUserID == user.ID {
				return true, nil
			}
			if lp.ClassID != nil && *lp.ClassID != "" && s.classRepo != nil {
				allowed, readErr := s.classRepo.CanReadClass(ctx, user, *lp.ClassID)
				if readErr != nil || allowed {
					return allowed, readErr
				}
			}
			if user.Role == "teacher" && lp.ID != "" {
				if subReader, ok := s.storageAuthRepo.(substituteLessonPlanStorageAuthReader); ok {
					return subReader.IsSubstituteTeacherForLessonPlanToday(ctx, user.SchoolID, user.ID, lp.ID)
				}
			}
			return false, nil
		}
	}

	// Own prefix allowed for orphan historical files.
	if parsed.ScopeID == user.ID {
		return true, nil
	}

	// Class-scoped lesson-materials prefix: allow only if scopeID is a valid class in this school
	// and the user passes ClassRepository.CanReadClass.
	if s.storageAuthRepo != nil && s.classRepo != nil {
		inSchool, err := s.storageAuthRepo.IsClassInSchool(ctx, parsed.ScopeID, user.SchoolID)
		if err != nil || !inSchool {
			return false, err
		}
		return s.classRepo.CanReadClass(ctx, user, parsed.ScopeID)
	}
	return false, nil
}

func (s *StorageService) canUserAccessAnnouncement(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	if s.storageAuthRepo != nil {
		ann, err := s.storageAuthRepo.FindAnnouncementByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if ann != nil {
			if ann.SchoolID != user.SchoolID {
				return false, nil
			}
			if ann.AuthorUserID == user.ID {
				return true, nil
			}
			if user.Role == "student" && ann.Audience != "all" && ann.Audience != "students" {
				return false, nil
			}
			if user.Role == "parent" && ann.Audience != "all" && ann.Audience != "parents" {
				return false, nil
			}
			if ann.ClassID == nil || *ann.ClassID == "" {
				return true, nil
			}
			if s.classRepo == nil {
				return false, nil
			}
			return s.classRepo.CanReadClass(ctx, user, *ann.ClassID)
		}
	}

	// Orphan historical announcement file: non-admin allowed only under own userID prefix.
	return parsed.ScopeID == user.ID, nil
}
