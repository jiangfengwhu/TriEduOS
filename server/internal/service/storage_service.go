package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

var (
	validStorageCategories = map[storage.Category]struct{}{
		storage.CategoryHomework:         {},
		storage.CategoryLessonMaterials:  {},
		storage.CategoryTextbookDocs:     {},
		storage.CategoryAvatars:          {},
		storage.CategoryAnnouncements:    {},
		storage.CategoryMistakePhotos:    {},
		storage.CategoryLeaveAttachments: {},
		storage.CategoryMessages:         {},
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

	safeInlineMIMETypes = map[string]struct{}{
		"image/png":       {},
		"image/jpeg":      {},
		"image/webp":      {},
		"application/pdf": {},
		"text/plain":      {},
	}
)

// StorageService enforces TriEduOS storage upload validation and download RBAC
// on top of server/internal/storage.Store.
type StorageService struct {
	store           storage.Store
	storageAuthRepo *repository.StorageAuthRepository
	classRepo       *repository.ClassRepository
}

func NewStorageService(
	store storage.Store,
	storageAuthRepo *repository.StorageAuthRepository,
	classRepo *repository.ClassRepository,
) *StorageService {
	return &StorageService{
		store:           store,
		storageAuthRepo: storageAuthRepo,
		classRepo:       classRepo,
	}
}

func normalizeCategory(raw string) storage.Category {
	cat := storage.Category(strings.TrimSpace(raw))
	if _, ok := validStorageCategories[cat]; ok {
		return cat
	}
	return storage.CategoryLessonMaterials
}

func hasAllowedExtension(lowerName string) bool {
	allowedExts := []string{".md", ".txt", ".pdf", ".ppt", ".pptx", ".doc", ".docx", ".png", ".jpg", ".jpeg", ".webp"}
	for _, ext := range allowedExts {
		if strings.HasSuffix(lowerName, ext) {
			return true
		}
	}
	return false
}

func baseMIME(contentType string) string {
	parts := strings.SplitN(contentType, ";", 2)
	return strings.ToLower(strings.TrimSpace(parts[0]))
}

func (s *StorageService) validateUploadMultipart(
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType string,
) (storage.Category, string, string, string, error) {
	if s.store == nil {
		return "", "", "", "", apierror.New(503, "STORAGE_UNAVAILABLE", "Storage backend is not configured")
	}

	category := normalizeCategory(rawCategory)

	if (category == storage.CategoryLessonMaterials || category == storage.CategoryTextbookDocs) &&
		user.Role != "teacher" && user.Role != "admin" {
		return "", "", "", "", apierror.Forbidden("FORBIDDEN", fmt.Sprintf("Only teachers can upload %s", category))
	}

	if (category == storage.CategoryLeaveAttachments || category == storage.CategoryMessages) &&
		user.Role != "parent" && user.Role != "teacher" && user.Role != "admin" {
		return "", "", "", "", apierror.Forbidden("FORBIDDEN", fmt.Sprintf("Not authorized to upload to %s", category))
	}

	mimeType := baseMIME(contentType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	lowerName := strings.ToLower(filename)

	if category == storage.CategoryMistakePhotos {
		if _, ok := imageOnlyMIMETypes[mimeType]; !ok {
			return "", "", "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("mistake-photos only allows PNG, JPEG, or WebP images (got %s)", mimeType))
		}
	}
	if category == storage.CategoryLeaveAttachments {
		if _, ok := leaveAttachmentMIMETypes[mimeType]; !ok {
			return "", "", "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("leave-attachments only allows JPEG, PNG, WebP, or PDF files (got %s)", mimeType))
		}
	}
	if _, ok := allowedMultipartMIMETypes[mimeType]; !ok && !(mimeType == "application/octet-stream" && hasAllowedExtension(lowerName)) {
		display := mimeType
		if display == "" {
			display = filename
		}
		return "", "", "", "", apierror.BadRequest("UNSUPPORTED_MEDIA_TYPE", fmt.Sprintf("Unsupported file type: %s", display))
	}

	scopeID := strings.TrimSpace(rawScopeID)
	if category == storage.CategoryMistakePhotos || category == storage.CategoryLeaveAttachments || category == storage.CategoryMessages {
		scopeID = user.ID
	} else if scopeID == "" {
		scopeID = "crs_math_8a"
	}

	resolvedContentType := mimeType
	if mimeType == "application/octet-stream" && strings.HasSuffix(lowerName, ".md") {
		resolvedContentType = "text/markdown; charset=utf-8"
	}
	if strings.TrimSpace(filename) == "" {
		filename = "upload"
	}

	return category, scopeID, filename, resolvedContentType, nil
}

// UploadMultipart validates category RBAC, MIME type, and delegates to local storage.
func (s *StorageService) UploadMultipart(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType string,
	body []byte,
) (*storage.ObjectSummary, error) {
	category, scopeID, resolvedFilename, resolvedContentType, err := s.validateUploadMultipart(
		user, rawCategory, rawScopeID, filename, contentType,
	)
	if err != nil {
		return nil, err
	}

	obj, err := s.store.Upload(ctx, storage.UploadInput{
		SchoolID:    user.SchoolID,
		Category:    category,
		ScopeID:     scopeID,
		Filename:    resolvedFilename,
		ContentType: resolvedContentType,
		Body:        body,
	})
	if err != nil {
		return nil, apierror.BadRequest("UPLOAD_ERROR", err.Error())
	}
	return obj, nil
}

// UploadMultipartStream validates category RBAC and MIME type, then streams body directly to storage.
func (s *StorageService) UploadMultipartStream(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType string,
	body io.Reader,
) (*storage.ObjectSummary, error) {
	category, scopeID, resolvedFilename, resolvedContentType, err := s.validateUploadMultipart(
		user, rawCategory, rawScopeID, filename, contentType,
	)
	if err != nil {
		return nil, err
	}

	obj, err := s.store.UploadStream(ctx, storage.UploadStreamInput{
		SchoolID:    user.SchoolID,
		Category:    category,
		ScopeID:     scopeID,
		Filename:    resolvedFilename,
		ContentType: resolvedContentType,
		Body:        body,
	})
	if err != nil {
		return nil, apierror.BadRequest("UPLOAD_ERROR", err.Error())
	}
	return obj, nil
}

// UploadJSON handles JSON-based text/markdown uploads matching src/worker/index.ts.
func (s *StorageService) UploadJSON(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, scopeID, filename, contentType, content string,
) (*storage.ObjectSummary, error) {
	if s.store == nil {
		return nil, apierror.New(503, "STORAGE_UNAVAILABLE", "Storage backend is not configured")
	}

	category := normalizeCategory(rawCategory)
	if (category == storage.CategoryLessonMaterials || category == storage.CategoryTextbookDocs) &&
		user.Role != "teacher" && user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", fmt.Sprintf("Only teachers can upload %s", category))
	}

	trimmedName := strings.TrimSpace(filename)
	if trimmedName == "" || content == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "filename and content are required")
	}

	if strings.TrimSpace(scopeID) == "" {
		scopeID = "crs_math_8a"
	}
	if strings.TrimSpace(contentType) == "" {
		contentType = "text/plain; charset=utf-8"
	}

	obj, err := s.store.Upload(ctx, storage.UploadInput{
		SchoolID:    user.SchoolID,
		Category:    category,
		ScopeID:     scopeID,
		Filename:    trimmedName,
		ContentType: contentType,
		Body:        []byte(content),
	})
	if err != nil {
		return nil, apierror.BadRequest("UPLOAD_ERROR", err.Error())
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

// Download enforces full RBAC isolation before reading the object from local storage.
func (s *StorageService) Download(ctx context.Context, user *auth.AuthUser, key, requestedDisposition string) (*DownloadResult, error) {
	if s.store == nil {
		return nil, apierror.New(503, "STORAGE_UNAVAILABLE", "Storage backend is not configured")
	}
	if strings.TrimSpace(key) == "" {
		return nil, apierror.BadRequest("MISSING_KEY", "Query parameter 'key' is required")
	}

	expectedPrefix := "schools/" + user.SchoolID + "/"
	if strings.HasPrefix(key, "schools/") && !strings.HasPrefix(key, expectedPrefix) && user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this object")
	}

	// 1. Strict per-student ownership isolation for mistake-photos
	if strings.Contains(key, "/mistake-photos/") && user.Role != "admin" {
		ownPrefix := "schools/" + user.SchoolID + "/mistake-photos/" + user.ID + "/"
		if !strings.HasPrefix(key, ownPrefix) {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access another student's mistake photo")
		}
	}

	// 2. Strict ownership & class-teacher isolation for leave-attachments
	if strings.Contains(key, "/leave-attachments/") && user.Role != "admin" {
		ownPrefix := "schools/" + user.SchoolID + "/leave-attachments/" + user.ID + "/"
		authorized := false

		leaveRow, err := s.storageAuthRepo.FindLeaveByAttachmentKey(ctx, key)
		if err != nil {
			return nil, err
		}
		if leaveRow != nil {
			if leaveRow.ParentID == user.ID {
				authorized = true
			} else if user.Role == "teacher" {
				owns, err := s.classRepo.IsTeacherOfClass(ctx, user, leaveRow.ClassID)
				if err != nil {
					return nil, err
				}
				authorized = owns
			}
		} else if strings.HasPrefix(key, ownPrefix) {
			authorized = true
		}

		if !authorized {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this leave attachment")
		}
	}

	// 3. Strict participant isolation & recalled-message block for message attachments
	if strings.Contains(key, "/messages/") {
		ownPrefix := "schools/" + user.SchoolID + "/messages/" + user.ID + "/"
		authorized := false

		msgRow, err := s.storageAuthRepo.FindMessageByAttachmentKey(ctx, key)
		if err != nil {
			return nil, err
		}
		if msgRow != nil {
			if msgRow.RecalledAt != nil {
				return nil, apierror.Gone("MESSAGE_RECALLED", "Attachment is unavailable because the message was recalled")
			}
			if user.Role == "admin" || msgRow.SenderUserID == user.ID || msgRow.RecipientUserID == user.ID {
				authorized = true
			}
		} else if user.Role == "admin" || strings.HasPrefix(key, ownPrefix) {
			authorized = true
		}

		if !authorized {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this message attachment")
		}
	}

	// 4. Strict school/class/role isolation for BYOD textbook-docs
	if strings.Contains(key, "/textbook-docs/") {
		allowed, err := s.canUserAccessTextbookDoc(ctx, user, key)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this textbook document")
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
	if parsed, parseErr := time.Parse("2006-01-02T15:04:05.000Z", summary.UploadedAt); parseErr == nil {
		modTime = parsed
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

func (s *StorageService) canUserAccessTextbookDoc(ctx context.Context, user *auth.AuthUser, key string) (bool, error) {
	if user.Role == "admin" {
		return true, nil
	}
	expectedPrefix := "schools/" + user.SchoolID + "/"
	if strings.HasPrefix(key, "schools/") && !strings.HasPrefix(key, expectedPrefix) {
		return false, nil
	}

	doc, err := s.storageAuthRepo.FindTextbookDocumentByKey(ctx, key)
	if err != nil {
		return false, err
	}
	if doc == nil {
		return user.Role == "teacher", nil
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
	return s.classRepo.CanReadClass(ctx, user, *doc.ClassID)
}
