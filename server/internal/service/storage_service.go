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

type storageAuthReader interface {
	FindLeaveByAttachmentKey(ctx context.Context, key string) (*repository.LeaveAttachmentRecord, error)
	FindMessageByAttachmentKey(ctx context.Context, key string) (*repository.MessageAttachmentRecord, error)
	FindTextbookDocumentByKey(ctx context.Context, key string) (*repository.TextbookDocumentAuthRecord, error)
	FindHomeworkSubmissionByAttachmentKey(ctx context.Context, key string) (*repository.HomeworkSubmissionAuthRecord, error)
	FindAssignmentByAttachmentKey(ctx context.Context, key string) (*repository.AssignmentAttachmentAuthRecord, error)
	FindLessonPlanByAttachmentKey(ctx context.Context, key string) (*repository.LessonPlanAttachmentAuthRecord, error)
	FindAnnouncementByAttachmentKey(ctx context.Context, key string) (*repository.AnnouncementAttachmentAuthRecord, error)
	IsParentOfStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error)
	IsClassInSchool(ctx context.Context, classID, schoolID string) (bool, error)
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

// validateUploadPolicy enforces unified category RBAC and server-side scopeID owner binding
// across UploadMultipart, UploadMultipartStream, and UploadJSON.
func (s *StorageService) validateUploadPolicy(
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

	scopeID := strings.TrimSpace(rawScopeID)
	switch {
	case category == storage.CategoryMistakePhotos,
		category == storage.CategoryLeaveAttachments,
		category == storage.CategoryMessages,
		category == storage.CategoryAvatars,
		category == storage.CategoryHomework && user.Role == "student":
		scopeID = user.ID
	case scopeID == "":
		scopeID = "crs_math_8a"
	}

	return category, scopeID, nil
}

func (s *StorageService) validateUploadMultipart(
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType string,
) (storage.Category, string, string, string, error) {
	category, scopeID, err := s.validateUploadPolicy(user, rawCategory, rawScopeID)
	if err != nil {
		return "", "", "", "", err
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

// UploadJSON handles JSON-based text/markdown uploads using the unified upload policy.
func (s *StorageService) UploadJSON(
	ctx context.Context,
	user *auth.AuthUser,
	rawCategory, rawScopeID, filename, contentType, content string,
) (*storage.ObjectSummary, error) {
	category, scopeID, err := s.validateUploadPolicy(user, rawCategory, rawScopeID)
	if err != nil {
		return nil, err
	}

	trimmedName := strings.TrimSpace(filename)
	if trimmedName == "" || content == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "filename and content are required")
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

func (s *StorageService) canUserAccessHomework(ctx context.Context, user *auth.AuthUser, key string, parsed *parsedStorageKey) (bool, error) {
	if s.storageAuthRepo != nil {
		sub, err := s.storageAuthRepo.FindHomeworkSubmissionByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if sub != nil {
			if sub.SchoolID != user.SchoolID {
				return false, nil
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

		asg, err := s.storageAuthRepo.FindAssignmentByAttachmentKey(ctx, key)
		if err != nil {
			return false, err
		}
		if asg != nil {
			if asg.SchoolID != user.SchoolID {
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
			case "student", "parent":
				if asg.Status == "draft" || s.classRepo == nil {
					return false, nil
				}
				return s.classRepo.CanReadClass(ctx, user, asg.ClassID)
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
				return s.classRepo.CanReadClass(ctx, user, *lp.ClassID)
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
