package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	DefaultShareExpiryDays = 7
	MaxShareExpiryDays     = 30
	MinShareExpiryDays     = 1
)

type publicShareStore interface {
	CreateShareLink(ctx context.Context, link repository.PublicShareLink) (*repository.PublicShareLink, error)
	FindByToken(ctx context.Context, token string) (*repository.PublicShareLink, error)
	FindByID(ctx context.Context, id string) (*repository.PublicShareLink, error)
	ListShareLinks(ctx context.Context, schoolID, resourceType, resourceID, creatorID string, includeRevoked bool) ([]repository.PublicShareLink, error)
	RevokeShareLink(ctx context.Context, id string, now time.Time) error
	LoadResourceMeta(ctx context.Context, resourceType, resourceID string) (*repository.PublicShareResourceMeta, error)
	LoadSchoolAndClassNames(ctx context.Context, schoolID string, classID *string) (string, string, error)
	LoadPublicAnnouncement(ctx context.Context, announcementID string) (*repository.PublicShareAnnouncementPayload, int, error)
	LoadPublicAssignment(ctx context.Context, assignmentID string) (*repository.PublicShareAssignmentPayload, error)
	LoadPublicWeeklyReport(ctx context.Context, reportID string) (*repository.PublicShareWeeklyReportPayload, error)
	UpsertPublicAnnouncementReceipt(ctx context.Context, id, shareLinkID, announcementID, schoolID, studentName, signerNote, ipHash string, now time.Time) (string, bool, error)
}

type publicShareClassChecker interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	IsTeacherOfStudent(ctx context.Context, user *auth.AuthUser, studentID string) (bool, error)
}

type publicShareParentChecker interface {
	IsParentLinkedToStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error)
}

type CreateShareLinkInput struct {
	ResourceType  string `json:"resourceType"`
	ResourceID    string `json:"resourceId"`
	ExpiresInDays int    `json:"expiresInDays"`
	Passcode      string `json:"passcode"`
}

type ShareLinkDTO struct {
	ID           string  `json:"id"`
	Token        string  `json:"token"`
	SharePath    string  `json:"sharePath"`
	ResourceType string  `json:"resourceType"`
	ResourceID   string  `json:"resourceId"`
	ClassID      *string `json:"classId,omitempty"`
	HasPasscode  bool    `json:"hasPasscode"`
	ExpiresAt    string  `json:"expiresAt"`
	RevokedAt    *string `json:"revokedAt,omitempty"`
	CreatedAt    string  `json:"createdAt"`
	IsActive     bool    `json:"isActive"`
}

// PublicShareViewResponse is the strictly minimized, privacy-safe payload returned
// by GET /api/public/share/:token. It never includes emails, phones, addresses,
// class grade distributions, other students' names, or raw internal DB keys.
type PublicShareViewResponse struct {
	ResourceType   string                                     `json:"resourceType"`
	SchoolName     string                                     `json:"schoolName"`
	ClassName      string                                     `json:"className,omitempty"`
	ExpiresAt      string                                     `json:"expiresAt"`
	ConfirmedCount int                                        `json:"confirmedCount,omitempty"`
	Announcement   *repository.PublicShareAnnouncementPayload `json:"announcement,omitempty"`
	Assignment     *repository.PublicShareAssignmentPayload   `json:"assignment,omitempty"`
	WeeklyReport   *repository.PublicShareWeeklyReportPayload `json:"weeklyReport,omitempty"`
}

type SubmitPublicReceiptInput struct {
	StudentName string `json:"studentName"`
	SignerNote  string `json:"signerNote"`
	Passcode    string `json:"passcode"`
}

type SubmitPublicReceiptResponse struct {
	Confirmed        bool   `json:"confirmed"`
	StudentName      string `json:"studentName"`
	ConfirmedAt      string `json:"confirmedAt"`
	AlreadyConfirmed bool   `json:"alreadyConfirmed"`
}

// PublicShareService manages creation, revocation, public read-only resolution,
// and anonymous announcement receipt confirmation for /s/:token links.
type PublicShareService struct {
	store         publicShareStore
	classChecker  publicShareClassChecker
	parentChecker publicShareParentChecker
	auditSvc      *AuditService
	now           func() time.Time
}

func NewPublicShareService(
	store publicShareStore,
	classChecker publicShareClassChecker,
	parentChecker publicShareParentChecker,
) *PublicShareService {
	return &PublicShareService{
		store:         store,
		classChecker:  classChecker,
		parentChecker: parentChecker,
		now:           func() time.Time { return time.Now().UTC() },
	}
}

func (s *PublicShareService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

// GeneratePublicShareToken generates a 192-bit cryptographically random URL-safe token (32 chars).
func GeneratePublicShareToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", apierror.Internal("Failed to generate share token")
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func hashSharePasscode(passcode string) (string, error) {
	res, err := auth.HashPassword(passcode)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("pbkdf2:%d:%s:%s", res.Iterations, res.Salt, res.Hash), nil
}

func verifySharePasscode(passcode, encoded string) bool {
	parts := strings.Split(encoded, ":")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	iters, err := strconv.Atoi(parts[1])
	if err != nil || iters <= 0 {
		return false
	}
	return auth.VerifyPassword(passcode, parts[3], parts[2], iters)
}

func hashClientIP(ip string) string {
	trimmed := strings.TrimSpace(ip)
	if trimmed == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("trieduos-share-ip:" + trimmed))
	return hex.EncodeToString(sum[:16])
}

func (s *PublicShareService) toDTO(l repository.PublicShareLink, now time.Time) ShareLinkDTO {
	var revokedStr *string
	if l.RevokedAt != nil {
		v := repository.FormatISO(*l.RevokedAt)
		revokedStr = &v
	}
	isActive := l.RevokedAt == nil && l.ExpiresAt.After(now)
	return ShareLinkDTO{
		ID:           l.ID,
		Token:        l.Token,
		SharePath:    "/s/" + l.Token,
		ResourceType: l.ResourceType,
		ResourceID:   l.ResourceID,
		ClassID:      l.ClassID,
		HasPasscode:  l.HasPasscode,
		ExpiresAt:    repository.FormatISO(l.ExpiresAt),
		RevokedAt:    revokedStr,
		CreatedAt:    repository.FormatISO(l.CreatedAt),
		IsActive:     isActive,
	}
}

func (s *PublicShareService) authorizeResourceAccess(
	ctx context.Context,
	user *auth.AuthUser,
	meta *repository.PublicShareResourceMeta,
) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if meta == nil {
		return apierror.NotFound("RESOURCE_NOT_FOUND", "Target resource not found")
	}
	if meta.SchoolID != user.SchoolID {
		return apierror.Forbidden("FORBIDDEN", "Cannot share resources outside your school")
	}

	switch meta.ResourceType {
	case repository.ShareResourceAnnouncement:
		if user.Role != "teacher" && user.Role != "admin" {
			return apierror.Forbidden("FORBIDDEN", "Only teachers and administrators can share announcements")
		}
		if user.Role == "teacher" && meta.ClassID != nil && strings.TrimSpace(*meta.ClassID) != "" && s.classChecker != nil {
			owns, err := s.classChecker.IsTeacherOfClass(ctx, user, *meta.ClassID)
			if err != nil {
				return err
			}
			if !owns {
				return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
			}
		}
		return nil

	case repository.ShareResourceAssignment:
		if user.Role != "teacher" && user.Role != "admin" {
			return apierror.Forbidden("FORBIDDEN", "Only teachers and administrators can share assignments")
		}
		if user.Role == "teacher" && meta.ClassID != nil && strings.TrimSpace(*meta.ClassID) != "" && s.classChecker != nil {
			owns, err := s.classChecker.IsTeacherOfClass(ctx, user, *meta.ClassID)
			if err != nil {
				return err
			}
			if !owns {
				return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
			}
		}
		return nil

	case repository.ShareResourceWeeklyReport:
		if user.Role == "admin" {
			return nil
		}
		if user.Role == "teacher" {
			if strings.TrimSpace(meta.StudentUserID) == "" || s.classChecker == nil {
				return apierror.Forbidden("FORBIDDEN", "You do not teach this student")
			}
			teaches, err := s.classChecker.IsTeacherOfStudent(ctx, user, meta.StudentUserID)
			if err != nil {
				return err
			}
			if !teaches {
				return apierror.Forbidden("FORBIDDEN", "You do not teach this student")
			}
			return nil
		}
		if user.Role == "parent" {
			if meta.ParentUserID == user.ID {
				return nil
			}
			if s.parentChecker != nil && meta.StudentUserID != "" {
				linked, err := s.parentChecker.IsParentLinkedToStudent(ctx, user.ID, meta.StudentUserID)
				if err != nil {
					return err
				}
				if linked {
					return nil
				}
			}
			return apierror.Forbidden("FORBIDDEN", "You can only share weekly reports for your linked child")
		}
		return apierror.Forbidden("FORBIDDEN", "Permission denied")

	default:
		return apierror.BadRequest("INVALID_RESOURCE_TYPE", "Unsupported share resource type")
	}
}

// IsValidShareResourceType reports whether resType is one of the supported
// public share resource types.
func IsValidShareResourceType(resType string) bool {
	switch strings.TrimSpace(resType) {
	case repository.ShareResourceAnnouncement,
		repository.ShareResourceAssignment,
		repository.ShareResourceWeeklyReport:
		return true
	default:
		return false
	}
}

func (s *PublicShareService) CreateShareLink(ctx context.Context, user *auth.AuthUser, input CreateShareLinkInput) (*ShareLinkDTO, error) {
	if s.store == nil {
		return nil, apierror.Internal("Public share store unavailable")
	}
	resType := strings.TrimSpace(input.ResourceType)
	resID := strings.TrimSpace(input.ResourceID)
	if !IsValidShareResourceType(resType) {
		return nil, apierror.BadRequest("INVALID_RESOURCE_TYPE", "resourceType must be announcement, assignment, or weekly_report")
	}
	if resID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "resourceId is required")
	}

	days := input.ExpiresInDays
	if days == 0 {
		days = DefaultShareExpiryDays
	}
	if days < MinShareExpiryDays || days > MaxShareExpiryDays {
		return nil, apierror.BadRequest("INVALID_EXPIRY", fmt.Sprintf("expiresInDays must be between %d and %d", MinShareExpiryDays, MaxShareExpiryDays))
	}

	meta, err := s.store.LoadResourceMeta(ctx, resType, resID)
	if err != nil {
		return nil, err
	}
	if err := s.authorizeResourceAccess(ctx, user, meta); err != nil {
		return nil, err
	}

	var passcodeHash *string
	passcode := strings.TrimSpace(input.Passcode)
	if passcode != "" {
		if utf8.RuneCountInString(passcode) < 4 || utf8.RuneCountInString(passcode) > 16 {
			return nil, apierror.BadRequest("INVALID_PASSCODE", "Passcode must be 4 to 16 characters")
		}
		hashed, hashErr := hashSharePasscode(passcode)
		if hashErr != nil {
			return nil, apierror.Internal("Failed to protect share passcode")
		}
		passcodeHash = &hashed
	}

	token, err := GeneratePublicShareToken()
	if err != nil {
		return nil, err
	}

	now := s.now()
	link := repository.PublicShareLink{
		ID:           auth.NewID("shl", 10),
		Token:        token,
		ResourceType: resType,
		ResourceID:   resID,
		SchoolID:     user.SchoolID,
		ClassID:      meta.ClassID,
		CreatedBy:    user.ID,
		PasscodeHash: passcodeHash,
		ExpiresAt:    now.Add(time.Duration(days) * 24 * time.Hour),
	}

	created, err := s.store.CreateShareLink(ctx, link)
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "public_share_link.created",
			ResourceType: resType,
			ResourceID:   resID,
			AfterSnapshot: map[string]any{
				"shareLinkId":   created.ID,
				"expiresInDays": days,
				"hasPasscode":   created.HasPasscode,
			},
		})
	}

	dto := s.toDTO(*created, now)
	return &dto, nil
}

func (s *PublicShareService) ListShareLinks(
	ctx context.Context,
	user *auth.AuthUser,
	resourceType, resourceID string,
	includeRevoked bool,
) ([]ShareLinkDTO, error) {
	if s.store == nil {
		return nil, apierror.Internal("Public share store unavailable")
	}
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if user.Role != "admin" && user.Role != "teacher" && user.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Permission denied")
	}
	resType := strings.TrimSpace(resourceType)
	resID := strings.TrimSpace(resourceID)
	if resType != "" && !IsValidShareResourceType(resType) {
		return nil, apierror.BadRequest("INVALID_RESOURCE_TYPE", "resourceType must be announcement, assignment, or weekly_report")
	}
	if resID != "" && resType == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "resourceType is required when resourceId is provided")
	}

	creatorFilter := ""
	if user.Role != "admin" {
		creatorFilter = user.ID
	}

	if resType != "" && resID != "" {
		meta, err := s.store.LoadResourceMeta(ctx, resType, resID)
		if err != nil {
			return nil, err
		}
		if err := s.authorizeResourceAccess(ctx, user, meta); err != nil {
			return nil, err
		}
		creatorFilter = ""
	}

	links, err := s.store.ListShareLinks(ctx, user.SchoolID, resType, resID, creatorFilter, includeRevoked)
	if err != nil {
		return nil, err
	}
	now := s.now()
	out := make([]ShareLinkDTO, 0, len(links))
	for _, l := range links {
		out = append(out, s.toDTO(l, now))
	}
	return out, nil
}

func (s *PublicShareService) RevokeShareLink(ctx context.Context, user *auth.AuthUser, linkID string) error {
	if s.store == nil {
		return apierror.Internal("Public share store unavailable")
	}
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	linkID = strings.TrimSpace(linkID)
	if linkID == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "share link id is required")
	}

	link, err := s.store.FindByID(ctx, linkID)
	if err != nil {
		return err
	}
	if link == nil || link.SchoolID != user.SchoolID {
		return apierror.NotFound("SHARE_LINK_NOT_FOUND", "Share link not found")
	}
	if user.Role != "admin" && link.CreatedBy != user.ID {
		// Allow another teacher managing the same class to revoke a class announcement/assignment link.
		allowed := false
		if user.Role == "teacher" && link.ClassID != nil && *link.ClassID != "" && s.classChecker != nil {
			owns, ownErr := s.classChecker.IsTeacherOfClass(ctx, user, *link.ClassID)
			if ownErr == nil && owns {
				allowed = true
			}
		}
		if !allowed {
			return apierror.Forbidden("FORBIDDEN", "You do not have permission to revoke this share link")
		}
	}

	now := s.now()
	if err := s.store.RevokeShareLink(ctx, link.ID, now); err != nil {
		return err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "public_share_link.revoked",
			ResourceType: link.ResourceType,
			ResourceID:   link.ResourceID,
			AfterSnapshot: map[string]any{
				"shareLinkId": link.ID,
				"revokedAt":   repository.FormatISO(now),
			},
		})
	}
	return nil
}

func (s *PublicShareService) validatePublicToken(
	ctx context.Context,
	token, passcode string,
) (*repository.PublicShareLink, error) {
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 128 {
		return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "分享链接不存在或已失效")
	}
	link, err := s.store.FindByToken(ctx, token)
	if err != nil {
		return nil, err
	}
	if link == nil {
		return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "分享链接不存在或已失效")
	}
	now := s.now()
	if link.RevokedAt != nil {
		return nil, apierror.New(410, "SHARE_LINK_REVOKED", "该分享链接已被发布者撤销")
	}
	if !link.ExpiresAt.After(now) {
		return nil, apierror.New(410, "SHARE_LINK_EXPIRED", "该分享链接已超过有效期")
	}
	if link.PasscodeHash != nil && strings.TrimSpace(*link.PasscodeHash) != "" {
		provided := strings.TrimSpace(passcode)
		if provided == "" {
			return nil, apierror.Forbidden("SHARE_PASSCODE_REQUIRED", "该分享内容需要输入访问口令")
		}
		if !verifySharePasscode(provided, *link.PasscodeHash) {
			return nil, apierror.Forbidden("SHARE_PASSCODE_INVALID", "访问口令不正确，请向老师或家长确认")
		}
	}
	return link, nil
}

func (s *PublicShareService) GetPublicShare(ctx context.Context, token, passcode string) (*PublicShareViewResponse, error) {
	if s.store == nil {
		return nil, apierror.Internal("Public share store unavailable")
	}
	link, err := s.validatePublicToken(ctx, token, passcode)
	if err != nil {
		return nil, err
	}

	schoolName, className, _ := s.store.LoadSchoolAndClassNames(ctx, link.SchoolID, link.ClassID)
	resp := &PublicShareViewResponse{
		ResourceType: link.ResourceType,
		SchoolName:   schoolName,
		ClassName:    className,
		ExpiresAt:    repository.FormatISO(link.ExpiresAt),
	}

	switch link.ResourceType {
	case repository.ShareResourceAnnouncement:
		payload, confirmedCount, loadErr := s.store.LoadPublicAnnouncement(ctx, link.ResourceID)
		if loadErr != nil {
			return nil, loadErr
		}
		if payload == nil {
			return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "公告已被删除或不可访问")
		}
		resp.Announcement = payload
		resp.ConfirmedCount = confirmedCount
		return resp, nil

	case repository.ShareResourceAssignment:
		payload, loadErr := s.store.LoadPublicAssignment(ctx, link.ResourceID)
		if loadErr != nil {
			return nil, loadErr
		}
		if payload == nil {
			return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "作业单已被删除或不可访问")
		}
		resp.Assignment = payload
		return resp, nil

	case repository.ShareResourceWeeklyReport:
		payload, loadErr := s.store.LoadPublicWeeklyReport(ctx, link.ResourceID)
		if loadErr != nil {
			return nil, loadErr
		}
		if payload == nil {
			return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "成长周报不存在或不可访问")
		}
		resp.WeeklyReport = payload
		return resp, nil

	default:
		return nil, apierror.NotFound("SHARE_LINK_NOT_FOUND", "分享链接不可用")
	}
}

func (s *PublicShareService) SubmitPublicAnnouncementReceipt(
	ctx context.Context,
	token string,
	input SubmitPublicReceiptInput,
	clientIP string,
) (*SubmitPublicReceiptResponse, error) {
	if s.store == nil {
		return nil, apierror.Internal("Public share store unavailable")
	}
	link, err := s.validatePublicToken(ctx, token, input.Passcode)
	if err != nil {
		return nil, err
	}
	if link.ResourceType != repository.ShareResourceAnnouncement {
		return nil, apierror.BadRequest("RECEIPT_NOT_SUPPORTED", "仅公告类型的分享链接支持免登录确认回执")
	}

	studentName := strings.TrimSpace(input.StudentName)
	if studentName == "" {
		return nil, apierror.BadRequest("STUDENT_NAME_REQUIRED", "请填写学生姓名后再确认收到")
	}
	if utf8.RuneCountInString(studentName) > 40 {
		return nil, apierror.BadRequest("STUDENT_NAME_TOO_LONG", "学生姓名不能超过 40 个字符")
	}

	signerNote := strings.TrimSpace(input.SignerNote)
	if utf8.RuneCountInString(signerNote) > 120 {
		return nil, apierror.BadRequest("SIGNER_NOTE_TOO_LONG", "备注内容不能超过 120 个字符")
	}

	now := s.now()
	confirmedAt, alreadyConfirmed, err := s.store.UpsertPublicAnnouncementReceipt(
		ctx,
		auth.NewID("prc", 10),
		link.ID,
		link.ResourceID,
		link.SchoolID,
		studentName,
		signerNote,
		hashClientIP(clientIP),
		now,
	)
	if err != nil {
		return nil, err
	}

	return &SubmitPublicReceiptResponse{
		Confirmed:        true,
		StudentName:      studentName,
		ConfirmedAt:      confirmedAt,
		AlreadyConfirmed: alreadyConfirmed,
	}, nil
}
