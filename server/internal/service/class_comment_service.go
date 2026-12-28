package service

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// MaxClassCommentRunes 规定单条评论纯文本上限为 1000 字符。
const MaxClassCommentRunes = 1000

// ClassCommentListResponse 封装评论列表、分页元数据与当前用户的交互权限标志。
type ClassCommentListResponse struct {
	TargetType    string                        `json:"targetType"`
	TargetID      string                        `json:"targetId"`
	Visibility    string                        `json:"visibility"`
	AllowComments bool                          `json:"allowComments"`
	CanPost       bool                          `json:"canPost"`
	CanManage     bool                          `json:"canManage"`
	Comments      []repository.ClassCommentItem `json:"comments"`
	HasMore       bool                          `json:"hasMore"`
	Total         int                           `json:"total"`
	NextBefore    *string                       `json:"nextBefore,omitempty"`
}

func resolveListCommentsOptions(opts []repository.ListCommentsOptions) repository.ListCommentsOptions {
	if len(opts) > 0 {
		return repository.NormalizeListCommentsOptions(opts[0])
	}
	return repository.NormalizeListCommentsOptions(repository.ListCommentsOptions{
		Limit: repository.MaxClassCommentPageSize,
	})
}

// announcementCommentTargetView 返回公告评论回复通知在三端对应的合法视图标识。
func announcementCommentTargetView(role string) string {
	switch strings.TrimSpace(role) {
	case "parent":
		return "timetable"
	case "teacher", "admin":
		return "messages"
	default:
		return "schedule"
	}
}

// CreateClassCommentInput 封装发布评论请求体。
type CreateClassCommentInput struct {
	Body            string  `json:"body"`
	ParentCommentID *string `json:"parentCommentId"`
}

// UpdateClassCommentInput 封装评论置顶/已解决管理请求体。
type UpdateClassCommentInput struct {
	IsPinned   *bool `json:"isPinned"`
	IsResolved *bool `json:"isResolved"`
}

type classCommentAuditStore interface {
	GetCommentByID(ctx context.Context, id string) (*repository.ClassCommentRecord, error)
	UpdateCommentModeration(ctx context.Context, id string, isPinned bool, isResolved bool, resolvedBy *string) (*repository.ClassCommentItem, error)
	SoftDeleteComment(ctx context.Context, id, deletedBy string) error
	CanTeacherReadClass(ctx context.Context, user *auth.AuthUser, classID string, allowAdmin bool) (bool, error)
	GetAnnouncementCommentContext(ctx context.Context, annID string) (*repository.AnnouncementCommentContext, error)
}

// ClassCommentService 实现作业公开答疑、提交私密评论、公告追问与班级答疑讨论区业务逻辑。
type ClassCommentService struct {
	repo       *repository.ClassCommentRepository
	auditStore classCommentAuditStore
	auditSvc   *AuditService
}

func NewClassCommentService(repo *repository.ClassCommentRepository) *ClassCommentService {
	return &ClassCommentService{repo: repo}
}

// SetAuditService attaches the school-scoped security audit service.
func (s *ClassCommentService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

func classCommentAuditBeforeSnapshot(rec *repository.ClassCommentRecord) map[string]any {
	if rec == nil {
		return nil
	}
	trimmedBody := strings.TrimSpace(rec.Body)
	snap := map[string]any{
		"commentId":    rec.ID,
		"targetType":   rec.TargetType,
		"targetId":     rec.TargetID,
		"visibility":   rec.Visibility,
		"authorUserId": rec.AuthorUserID,
		"authorRole":   rec.AuthorRole,
		"isPinned":     rec.IsPinned,
		"isResolved":   rec.IsResolved,
		"bodyPreview":  textutil.TruncateRunesAppendEllipsis(trimmedBody, 60),
		"bodyLength":   utf8.RuneCountInString(trimmedBody),
	}
	if rec.ClassID != nil && strings.TrimSpace(*rec.ClassID) != "" {
		snap["classId"] = strings.TrimSpace(*rec.ClassID)
	}
	if rec.ParentCommentID != nil && strings.TrimSpace(*rec.ParentCommentID) != "" {
		snap["parentCommentId"] = strings.TrimSpace(*rec.ParentCommentID)
	}
	if rec.ResolvedBy != nil && strings.TrimSpace(*rec.ResolvedBy) != "" {
		snap["resolvedBy"] = strings.TrimSpace(*rec.ResolvedBy)
	}
	return snap
}

// ValidateCommentBody 执行评论正文空白与 1000 字符上限校验。
func ValidateCommentBody(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", apierror.BadRequest("VALIDATION_ERROR", "评论内容不能为空")
	}
	if utf8.RuneCountInString(trimmed) > MaxClassCommentRunes {
		return "", apierror.BadRequest("VALIDATION_ERROR", "单条评论内容不能超过 1000 个字符")
	}
	return trimmed, nil
}

// CanDeleteClassComment 判断用户是否有权软删除指定评论（教师/校管或评论作者本人）。
func CanDeleteClassComment(user *auth.AuthUser, commentAuthorID string, canManageClass bool) bool {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return false
	}
	if canManageClass {
		return true
	}
	return user.ID == commentAuthorID
}

func (s *ClassCommentService) decorateCommentPermissions(
	items []repository.ClassCommentItem,
	user *auth.AuthUser,
	canManage bool,
) []repository.ClassCommentItem {
	for i := range items {
		items[i].CanManage = canManage
		items[i].CanDelete = CanDeleteClassComment(user, items[i].AuthorUserID, canManage)
	}
	return items
}

func (s *ClassCommentService) validateParentComment(
	ctx context.Context,
	schoolID, targetType, targetID, visibility string,
	parentID *string,
) (*string, error) {
	if parentID == nil || strings.TrimSpace(*parentID) == "" {
		return nil, nil
	}
	pid := strings.TrimSpace(*parentID)
	parent, err := s.repo.GetCommentByID(ctx, pid)
	if err != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "回复的目标评论不存在或已删除")
	}
	if parent.SchoolID != schoolID || parent.TargetType != targetType || parent.TargetID != targetID || parent.Visibility != visibility {
		return nil, apierror.Forbidden("FORBIDDEN", "不允许跨主题回复评论")
	}
	return &pid, nil
}

func validateStudentAssignmentCommentVisibility(
	ac *repository.AssignmentCommentContext,
	studentID string,
	enrolled bool,
	now time.Time,
) error {
	if ac.Status == "draft" {
		return apierror.Forbidden("FORBIDDEN", "草稿作业暂未开放评论")
	}
	if ac.PublishAt != nil && ac.PublishAt.After(now) {
		return apierror.Forbidden("FORBIDDEN", "定时作业尚未发布，暂未开放评论")
	}
	if !enrolled || !isAssignmentVisibleToStudent(ac.TargetStudentIDsJSON, studentID) {
		return apierror.Forbidden("FORBIDDEN", "仅本班学生可访问该作业评论")
	}
	return nil
}

func validateParentAssignmentCommentVisibility(
	ac *repository.AssignmentCommentContext,
	childIDs []string,
	now time.Time,
) error {
	if ac.Status == "draft" {
		return apierror.Forbidden("FORBIDDEN", "草稿作业暂未开放查看")
	}
	if ac.PublishAt != nil && ac.PublishAt.After(now) {
		return apierror.Forbidden("FORBIDDEN", "定时作业尚未发布，暂未开放查看")
	}
	if len(childIDs) == 0 || !isAssignmentVisibleToAnyStudent(ac.TargetStudentIDsJSON, childIDs) {
		return apierror.Forbidden("FORBIDDEN", "仅本班关联家长可查看该作业公开答疑")
	}
	return nil
}

func (s *ClassCommentService) resolveAssignmentAccess(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
) (*repository.AssignmentCommentContext, bool, bool, error) {
	ac, err := s.repo.GetAssignmentCommentContext(ctx, assignmentID)
	if err != nil {
		return nil, false, false, err
	}
	if user == nil || user.SchoolID != ac.SchoolID {
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问外校作业评论")
	}

	switch user.Role {
	case "admin":
		return ac, true, true, nil
	case "teacher":
		ok, err := s.repo.Scope().CanTeacherReadClass(ctx, user, ac.ClassID, false)
		if err != nil {
			return nil, false, false, apierror.Internal("校验教师班级权限失败")
		}
		if !ok && ac.TeacherUserID != user.ID {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问该班级的作业评论")
		}
		return ac, true, true, nil
	case "student":
		now := time.Now()
		if ac.Status == "draft" {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "草稿作业暂未开放评论")
		}
		if ac.PublishAt != nil && ac.PublishAt.After(now) {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "定时作业尚未发布，暂未开放评论")
		}
		enrolled, err := s.repo.IsStudentEnrolledInClass(ctx, ac.SchoolID, user.ID, ac.ClassID)
		if err != nil {
			return nil, false, false, err
		}
		if err := validateStudentAssignmentCommentVisibility(ac, user.ID, enrolled, now); err != nil {
			return nil, false, false, err
		}
		return ac, ac.AllowComments, false, nil
	case "parent":
		now := time.Now()
		if ac.Status == "draft" {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "草稿作业暂未开放查看")
		}
		if ac.PublishAt != nil && ac.PublishAt.After(now) {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "定时作业尚未发布，暂未开放查看")
		}
		childIDs, err := s.repo.ListParentLinkedStudentsInClass(ctx, ac.SchoolID, user.ID, ac.ClassID)
		if err != nil {
			return nil, false, false, err
		}
		if err := validateParentAssignmentCommentVisibility(ac, childIDs, now); err != nil {
			return nil, false, false, err
		}
		// 家长对作业公开评论仅只读，避免代答
		return ac, false, false, nil
	default:
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问作业评论")
	}
}

// ListAssignmentComments 查询作业公开答疑评论流。
func (s *ClassCommentService) ListAssignmentComments(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	opts ...repository.ListCommentsOptions,
) (ClassCommentListResponse, error) {
	ac, canPost, canManage, err := s.resolveAssignmentAccess(ctx, user, assignmentID)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	page, err := s.repo.ListCommentsPage(
		ctx,
		ac.SchoolID,
		repository.CommentTargetAssignment,
		ac.AssignmentID,
		repository.CommentVisibilityPublic,
		resolveListCommentsOptions(opts),
	)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	return ClassCommentListResponse{
		TargetType:    repository.CommentTargetAssignment,
		TargetID:      ac.AssignmentID,
		Visibility:    repository.CommentVisibilityPublic,
		AllowComments: ac.AllowComments,
		CanPost:       canPost,
		CanManage:     canManage,
		Comments:      s.decorateCommentPermissions(page.Comments, user, canManage),
		HasMore:       page.HasMore,
		Total:         page.Total,
		NextBefore:    page.NextBefore,
	}, nil
}

// CreateAssignmentComment 在作业下发布公开答疑或教师回复。
func (s *ClassCommentService) CreateAssignmentComment(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	in CreateClassCommentInput,
) (repository.ClassCommentItem, error) {
	ac, canPost, canManage, err := s.resolveAssignmentAccess(ctx, user, assignmentID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	if !ac.AllowComments && !canManage {
		return repository.ClassCommentItem{}, apierror.Forbidden("COMMENTS_DISABLED", "教师已关闭该作业的公开评论")
	}
	if !canPost {
		return repository.ClassCommentItem{}, apierror.Forbidden("FORBIDDEN", "当前角色仅支持查看作业公开答疑")
	}

	body, err := ValidateCommentBody(in.Body)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	parentID, err := s.validateParentComment(ctx, ac.SchoolID, repository.CommentTargetAssignment, ac.AssignmentID, repository.CommentVisibilityPublic, in.ParentCommentID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}

	cid := ac.ClassID
	created, err := s.repo.CreateComment(ctx, user, repository.CreateClassCommentRow{
		SchoolID:        ac.SchoolID,
		ClassID:         &cid,
		TargetType:      repository.CommentTargetAssignment,
		TargetID:        ac.AssignmentID,
		Visibility:      repository.CommentVisibilityPublic,
		ParentCommentID: parentID,
		AuthorUserID:    user.ID,
		AuthorRole:      user.Role,
		Body:            body,
	})
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	created.CanManage = canManage
	created.CanDelete = true

	// 异步联动站内通知
	s.notifyOnAssignmentComment(ctx, user, ac, body, parentID)
	return created, nil
}

// SetAssignmentAllowComments 切换作业公开评论开关（仅班级任课/协作教师或校管）。
func (s *ClassCommentService) SetAssignmentAllowComments(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	allow bool,
) (map[string]any, error) {
	ac, _, canManage, err := s.resolveAssignmentAccess(ctx, user, assignmentID)
	if err != nil {
		return nil, err
	}
	if !canManage {
		return nil, apierror.Forbidden("FORBIDDEN", "仅班级教师或管理员可开关作业评论")
	}
	if err := s.repo.SetAssignmentAllowComments(ctx, ac.AssignmentID, allow); err != nil {
		return nil, err
	}
	return map[string]any{
		"assignmentId":  ac.AssignmentID,
		"allowComments": allow,
	}, nil
}

func (s *ClassCommentService) resolveSubmissionAccess(
	ctx context.Context,
	user *auth.AuthUser,
	submissionID string,
) (*repository.SubmissionCommentContext, bool, bool, error) {
	sc, err := s.repo.GetSubmissionCommentContext(ctx, submissionID)
	if err != nil {
		return nil, false, false, err
	}
	if user == nil || user.SchoolID != sc.SchoolID {
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问外校作业提交私密评论")
	}

	switch user.Role {
	case "admin":
		return sc, true, true, nil
	case "teacher":
		ok, err := s.repo.Scope().CanTeacherReadClass(ctx, user, sc.ClassID, false)
		if err != nil {
			return nil, false, false, apierror.Internal("校验教师班级权限失败")
		}
		if !ok {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "仅任课及协作教师可访问该提交私密评论")
		}
		return sc, true, true, nil
	case "student":
		if user.ID != sc.StudentUserID {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权查看其他同学的作业私密评论")
		}
		return sc, true, false, nil
	case "parent":
		linked, err := s.repo.IsParentLinkedToStudent(ctx, sc.SchoolID, user.ID, sc.StudentUserID)
		if err != nil {
			return nil, false, false, err
		}
		if !linked {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权查看非绑定学生的提交私密评论")
		}
		// 家长在提交私密评论中仅保持只读，不介入师生直接复核对话
		return sc, false, false, nil
	default:
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问作业提交私密评论")
	}
}

// ListSubmissionComments 查询单次作业提交的师生私密评论流。
func (s *ClassCommentService) ListSubmissionComments(
	ctx context.Context,
	user *auth.AuthUser,
	submissionID string,
	opts ...repository.ListCommentsOptions,
) (ClassCommentListResponse, error) {
	sc, canPost, canManage, err := s.resolveSubmissionAccess(ctx, user, submissionID)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	page, err := s.repo.ListCommentsPage(
		ctx,
		sc.SchoolID,
		repository.CommentTargetSubmission,
		sc.SubmissionID,
		repository.CommentVisibilityPrivate,
		resolveListCommentsOptions(opts),
	)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	return ClassCommentListResponse{
		TargetType:    repository.CommentTargetSubmission,
		TargetID:      sc.SubmissionID,
		Visibility:    repository.CommentVisibilityPrivate,
		AllowComments: true,
		CanPost:       canPost,
		CanManage:     canManage,
		Comments:      s.decorateCommentPermissions(page.Comments, user, canManage),
		HasMore:       page.HasMore,
		Total:         page.Total,
		NextBefore:    page.NextBefore,
	}, nil
}

// CreateSubmissionComment 在单次作业提交下发布师生私密评论。
func (s *ClassCommentService) CreateSubmissionComment(
	ctx context.Context,
	user *auth.AuthUser,
	submissionID string,
	in CreateClassCommentInput,
) (repository.ClassCommentItem, error) {
	sc, canPost, canManage, err := s.resolveSubmissionAccess(ctx, user, submissionID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	if !canPost {
		return repository.ClassCommentItem{}, apierror.Forbidden("FORBIDDEN", "家长对作业私密评论仅支持只读查看")
	}

	body, err := ValidateCommentBody(in.Body)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	parentID, err := s.validateParentComment(ctx, sc.SchoolID, repository.CommentTargetSubmission, sc.SubmissionID, repository.CommentVisibilityPrivate, in.ParentCommentID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}

	cid := sc.ClassID
	created, err := s.repo.CreateComment(ctx, user, repository.CreateClassCommentRow{
		SchoolID:        sc.SchoolID,
		ClassID:         &cid,
		TargetType:      repository.CommentTargetSubmission,
		TargetID:        sc.SubmissionID,
		Visibility:      repository.CommentVisibilityPrivate,
		ParentCommentID: parentID,
		AuthorUserID:    user.ID,
		AuthorRole:      user.Role,
		Body:            body,
	})
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	created.CanManage = canManage
	created.CanDelete = true

	// 联动站内通知
	s.notifyOnSubmissionComment(ctx, user, sc, body)
	return created, nil
}

func (s *ClassCommentService) resolveAnnouncementAccess(
	ctx context.Context,
	user *auth.AuthUser,
	announcementID string,
) (*repository.AnnouncementCommentContext, bool, bool, error) {
	ac, err := s.repo.GetAnnouncementCommentContext(ctx, announcementID)
	if err != nil {
		return nil, false, false, err
	}
	if user == nil || user.SchoolID != ac.SchoolID {
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问外校公告评论")
	}

	switch user.Role {
	case "admin":
		return ac, true, true, nil
	case "teacher":
		if ac.ClassID == nil || strings.TrimSpace(*ac.ClassID) == "" {
			canManage := ac.AuthorUserID == user.ID
			return ac, ac.AllowComments || canManage, canManage, nil
		}
		ok, err := s.repo.Scope().CanTeacherReadClass(ctx, user, *ac.ClassID, false)
		if err != nil {
			return nil, false, false, apierror.Internal("校验教师班级权限失败")
		}
		if !ok && ac.AuthorUserID != user.ID {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问该班级公告评论")
		}
		return ac, true, true, nil
	case "student":
		if ac.Audience != "all" && ac.Audience != "students" {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "该公告不面向学生可见")
		}
		if ac.ClassID != nil && strings.TrimSpace(*ac.ClassID) != "" {
			enrolled, err := s.repo.IsStudentEnrolledInClass(ctx, ac.SchoolID, user.ID, *ac.ClassID)
			if err != nil {
				return nil, false, false, err
			}
			if !enrolled {
				return nil, false, false, apierror.Forbidden("FORBIDDEN", "仅本班学生可访问该公告评论")
			}
		}
		return ac, ac.AllowComments, false, nil
	case "parent":
		if ac.Audience != "all" && ac.Audience != "parents" {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "该公告不面向家长可见")
		}
		if ac.ClassID != nil && strings.TrimSpace(*ac.ClassID) != "" {
			linked, err := s.repo.IsParentLinkedToClass(ctx, ac.SchoolID, user.ID, *ac.ClassID)
			if err != nil {
				return nil, false, false, err
			}
			if !linked {
				return nil, false, false, apierror.Forbidden("FORBIDDEN", "仅本班关联家长可访问该公告评论")
			}
		}
		return ac, ac.AllowComments, false, nil
	default:
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问公告评论")
	}
}

// ListAnnouncementComments 查询公告追问评论流。
func (s *ClassCommentService) ListAnnouncementComments(
	ctx context.Context,
	user *auth.AuthUser,
	announcementID string,
	opts ...repository.ListCommentsOptions,
) (ClassCommentListResponse, error) {
	ac, canPost, canManage, err := s.resolveAnnouncementAccess(ctx, user, announcementID)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	page, err := s.repo.ListCommentsPage(
		ctx,
		ac.SchoolID,
		repository.CommentTargetAnnouncement,
		ac.AnnouncementID,
		repository.CommentVisibilityPublic,
		resolveListCommentsOptions(opts),
	)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	return ClassCommentListResponse{
		TargetType:    repository.CommentTargetAnnouncement,
		TargetID:      ac.AnnouncementID,
		Visibility:    repository.CommentVisibilityPublic,
		AllowComments: ac.AllowComments,
		CanPost:       canPost,
		CanManage:     canManage,
		Comments:      s.decorateCommentPermissions(page.Comments, user, canManage),
		HasMore:       page.HasMore,
		Total:         page.Total,
		NextBefore:    page.NextBefore,
	}, nil
}

// CreateAnnouncementComment 在公告下发布追问或教师回复。
func (s *ClassCommentService) CreateAnnouncementComment(
	ctx context.Context,
	user *auth.AuthUser,
	announcementID string,
	in CreateClassCommentInput,
) (repository.ClassCommentItem, error) {
	ac, canPost, canManage, err := s.resolveAnnouncementAccess(ctx, user, announcementID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	if !ac.AllowComments && !canManage {
		return repository.ClassCommentItem{}, apierror.Forbidden("COMMENTS_DISABLED", "教师已关闭该公告的评论功能")
	}
	if !canPost {
		return repository.ClassCommentItem{}, apierror.Forbidden("FORBIDDEN", "无权在该公告下发表评论")
	}

	body, err := ValidateCommentBody(in.Body)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	parentID, err := s.validateParentComment(ctx, ac.SchoolID, repository.CommentTargetAnnouncement, ac.AnnouncementID, repository.CommentVisibilityPublic, in.ParentCommentID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}

	created, err := s.repo.CreateComment(ctx, user, repository.CreateClassCommentRow{
		SchoolID:        ac.SchoolID,
		ClassID:         ac.ClassID,
		TargetType:      repository.CommentTargetAnnouncement,
		TargetID:        ac.AnnouncementID,
		Visibility:      repository.CommentVisibilityPublic,
		ParentCommentID: parentID,
		AuthorUserID:    user.ID,
		AuthorRole:      user.Role,
		Body:            body,
	})
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	created.CanManage = canManage
	created.CanDelete = true

	s.notifyOnAnnouncementComment(ctx, user, ac, body, parentID)
	return created, nil
}

func (s *ClassCommentService) resolveClassQAAccess(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
) (*repository.ClassQAContext, bool, bool, error) {
	qc, err := s.repo.GetClassQAContext(ctx, classID)
	if err != nil {
		return nil, false, false, err
	}
	if user == nil || user.SchoolID != qc.SchoolID {
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问外校班级答疑区")
	}
	switch user.Role {
	case "admin":
		return qc, true, true, nil
	case "teacher":
		ok, err := s.repo.Scope().CanTeacherReadClass(ctx, user, qc.ClassID, false)
		if err != nil {
			return nil, false, false, apierror.Internal("校验教师班级权限失败")
		}
		if !ok {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问该班级答疑区")
		}
		return qc, true, true, nil
	case "student":
		enrolled, err := s.repo.IsStudentEnrolledInClass(ctx, qc.SchoolID, user.ID, qc.ClassID)
		if err != nil {
			return nil, false, false, err
		}
		if !enrolled {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "仅本班学生可参与班级答疑区")
		}
		return qc, true, false, nil
	case "parent":
		linked, err := s.repo.IsParentLinkedToClass(ctx, qc.SchoolID, user.ID, qc.ClassID)
		if err != nil {
			return nil, false, false, err
		}
		if !linked {
			return nil, false, false, apierror.Forbidden("FORBIDDEN", "仅本班关联家长可查看班级答疑区")
		}
		return qc, false, false, nil
	default:
		return nil, false, false, apierror.Forbidden("FORBIDDEN", "无权访问班级答疑区")
	}
}

// ListClassQAComments 查询班级答疑讨论区列表。
func (s *ClassCommentService) ListClassQAComments(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	opts ...repository.ListCommentsOptions,
) (ClassCommentListResponse, error) {
	qc, canPost, canManage, err := s.resolveClassQAAccess(ctx, user, classID)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	page, err := s.repo.ListCommentsPage(
		ctx,
		qc.SchoolID,
		repository.CommentTargetClassQA,
		qc.ClassID,
		repository.CommentVisibilityPublic,
		resolveListCommentsOptions(opts),
	)
	if err != nil {
		return ClassCommentListResponse{}, err
	}
	return ClassCommentListResponse{
		TargetType:    repository.CommentTargetClassQA,
		TargetID:      qc.ClassID,
		Visibility:    repository.CommentVisibilityPublic,
		AllowComments: true,
		CanPost:       canPost,
		CanManage:     canManage,
		Comments:      s.decorateCommentPermissions(page.Comments, user, canManage),
		HasMore:       page.HasMore,
		Total:         page.Total,
		NextBefore:    page.NextBefore,
	}, nil
}

// CreateClassQAComment 在班级答疑讨论区发起提问或回复。
func (s *ClassCommentService) CreateClassQAComment(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	in CreateClassCommentInput,
) (repository.ClassCommentItem, error) {
	qc, canPost, canManage, err := s.resolveClassQAAccess(ctx, user, classID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	if !canPost {
		return repository.ClassCommentItem{}, apierror.Forbidden("FORBIDDEN", "当前角色仅支持查看班级答疑讨论区")
	}
	body, err := ValidateCommentBody(in.Body)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	parentID, err := s.validateParentComment(ctx, qc.SchoolID, repository.CommentTargetClassQA, qc.ClassID, repository.CommentVisibilityPublic, in.ParentCommentID)
	if err != nil {
		return repository.ClassCommentItem{}, err
	}

	cid := qc.ClassID
	created, err := s.repo.CreateComment(ctx, user, repository.CreateClassCommentRow{
		SchoolID:        qc.SchoolID,
		ClassID:         &cid,
		TargetType:      repository.CommentTargetClassQA,
		TargetID:        qc.ClassID,
		Visibility:      repository.CommentVisibilityPublic,
		ParentCommentID: parentID,
		AuthorUserID:    user.ID,
		AuthorRole:      user.Role,
		Body:            body,
	})
	if err != nil {
		return repository.ClassCommentItem{}, err
	}
	created.CanManage = canManage
	created.CanDelete = true

	s.notifyOnClassQAComment(ctx, user, qc, body, parentID)
	return created, nil
}

func (s *ClassCommentService) canManageCommentRecord(ctx context.Context, user *auth.AuthUser, rec *repository.ClassCommentRecord) (bool, error) {
	if user == nil || rec == nil || user.SchoolID != rec.SchoolID {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	if user.Role != "teacher" {
		return false, nil
	}
	if rec.ClassID != nil && strings.TrimSpace(*rec.ClassID) != "" {
		if s.auditStore != nil {
			return s.auditStore.CanTeacherReadClass(ctx, user, *rec.ClassID, false)
		}
		return s.repo.Scope().CanTeacherReadClass(ctx, user, *rec.ClassID, false)
	}
	// 全校公告下的评论：公告作者或管理员可管理
	if rec.TargetType == repository.CommentTargetAnnouncement {
		var (
			ac  *repository.AnnouncementCommentContext
			err error
		)
		if s.auditStore != nil {
			ac, err = s.auditStore.GetAnnouncementCommentContext(ctx, rec.TargetID)
		} else {
			ac, err = s.repo.GetAnnouncementCommentContext(ctx, rec.TargetID)
		}
		if err == nil && ac != nil && ac.AuthorUserID == user.ID {
			return true, nil
		}
	}
	return false, nil
}

// UpdateCommentModeration 由班级教师或校管更新评论置顶与已解决状态。
func (s *ClassCommentService) UpdateCommentModeration(
	ctx context.Context,
	user *auth.AuthUser,
	commentID string,
	in UpdateClassCommentInput,
) (*repository.ClassCommentItem, error) {
	var (
		rec *repository.ClassCommentRecord
		err error
	)
	if s.auditStore != nil {
		rec, err = s.auditStore.GetCommentByID(ctx, commentID)
	} else {
		rec, err = s.repo.GetCommentByID(ctx, commentID)
	}
	if err != nil {
		return nil, err
	}
	canManage, err := s.canManageCommentRecord(ctx, user, rec)
	if err != nil {
		return nil, apierror.Internal("校验评论管理权限失败")
	}
	if !canManage {
		return nil, apierror.Forbidden("FORBIDDEN", "仅班级教师或管理员可置顶或标记已解决")
	}

	nextPinned := rec.IsPinned
	if in.IsPinned != nil {
		nextPinned = *in.IsPinned
	}
	nextResolved := rec.IsResolved
	if in.IsResolved != nil {
		nextResolved = *in.IsResolved
	}
	var resolvedBy *string
	if nextResolved {
		uid := user.ID
		resolvedBy = &uid
	}

	beforeSnap := classCommentAuditBeforeSnapshot(rec)
	var updated *repository.ClassCommentItem
	if s.auditStore != nil {
		updated, err = s.auditStore.UpdateCommentModeration(ctx, commentID, nextPinned, nextResolved, resolvedBy)
	} else {
		updated, err = s.repo.UpdateCommentModeration(ctx, commentID, nextPinned, nextResolved, resolvedBy)
	}
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		afterSnap := map[string]any{
			"commentId":       updated.ID,
			"isPinned":        updated.IsPinned,
			"isResolved":      updated.IsResolved,
			"pinnedChanged":   rec.IsPinned != updated.IsPinned,
			"resolvedChanged": rec.IsResolved != updated.IsResolved,
		}
		if updated.ResolvedBy != nil && strings.TrimSpace(*updated.ResolvedBy) != "" {
			afterSnap["resolvedBy"] = strings.TrimSpace(*updated.ResolvedBy)
		}
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       rec.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "class_comment.moderate",
			ResourceType:   "class_comment",
			ResourceID:     rec.ID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  afterSnap,
		}); auditErr != nil {
			return nil, auditErr
		}
	}
	updated.CanManage = true
	updated.CanDelete = true
	return updated, nil
}

// DeleteComment 软删除指定评论（教师/校管可删除本班不当评论，作者可撤回自己的评论）。
func (s *ClassCommentService) DeleteComment(ctx context.Context, user *auth.AuthUser, commentID string) error {
	var (
		rec *repository.ClassCommentRecord
		err error
	)
	if s.auditStore != nil {
		rec, err = s.auditStore.GetCommentByID(ctx, commentID)
	} else {
		rec, err = s.repo.GetCommentByID(ctx, commentID)
	}
	if err != nil {
		return err
	}
	if user == nil || user.SchoolID != rec.SchoolID {
		return apierror.Forbidden("FORBIDDEN", "无权删除外校评论")
	}
	canManage, err := s.canManageCommentRecord(ctx, user, rec)
	if err != nil {
		return apierror.Internal("校验评论删除权限失败")
	}
	if !CanDeleteClassComment(user, rec.AuthorUserID, canManage) {
		return apierror.Forbidden("FORBIDDEN", "无权删除他人的评论")
	}
	beforeSnap := classCommentAuditBeforeSnapshot(rec)
	if s.auditStore != nil {
		err = s.auditStore.SoftDeleteComment(ctx, commentID, user.ID)
	} else {
		err = s.repo.SoftDeleteComment(ctx, commentID, user.ID)
	}
	if err != nil {
		return err
	}
	if s.auditSvc != nil {
		isSelfDelete := user.ID == rec.AuthorUserID
		deleteMode := "moderator_delete"
		if isSelfDelete {
			deleteMode = "self_retract"
		}
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       rec.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "class_comment.delete",
			ResourceType:   "class_comment",
			ResourceID:     rec.ID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"commentId":     rec.ID,
				"deleted":       true,
				"deletedBy":     user.ID,
				"deletedByRole": user.Role,
				"isSelfDelete":  isSelfDelete,
				"deleteMode":    deleteMode,
			},
		}); auditErr != nil {
			return auditErr
		}
	}
	return nil
}

// ==================== 站内通知联动 ====================

func (s *ClassCommentService) notifyOnAssignmentComment(
	ctx context.Context,
	author *auth.AuthUser,
	ac *repository.AssignmentCommentContext,
	body string,
	parentID *string,
) {
	preview := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(body), 60)
	targetID := ac.AssignmentID
	notifs := make([]repository.NotificationInput, 0)

	if author.Role == "student" {
		teacherIDs, err := s.repo.Scope().ListClassCollaboratorTeacherIDs(ctx, ac.SchoolID, ac.ClassID)
		if err != nil {
			return
		}
		for _, tid := range teacherIDs {
			if tid == author.ID {
				continue
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       ac.SchoolID,
				UserID:         tid,
				Role:           "teacher",
				Category:       "assignment",
				Severity:       "info",
				Title:          "作业新公开提问：" + ac.TitleZh,
				TitleEn:        "New assignment question: " + ac.TitleEn,
				Body:           author.DisplayName + "：" + preview,
				BodyEn:         author.DisplayNameEn + ": " + preview,
				TargetView:     "assignments",
				TargetEntityID: &targetID,
			})
		}
	} else if author.Role == "teacher" || author.Role == "admin" {
		notified := make(map[string]struct{})
		if parentID != nil {
			if parent, err := s.repo.GetCommentByID(ctx, *parentID); err == nil && parent.AuthorRole == "student" && parent.AuthorUserID != author.ID {
				notified[parent.AuthorUserID] = struct{}{}
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       ac.SchoolID,
					UserID:         parent.AuthorUserID,
					Role:           "student",
					Category:       "assignment",
					Severity:       "info",
					Title:          "老师回复了你的作业提问：" + ac.TitleZh,
					TitleEn:        "Teacher replied to your question: " + ac.TitleEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     "assignments",
					TargetEntityID: &targetID,
				})
			}
		}
		if len(notifs) == 0 {
			participants, _ := s.repo.ListRecentParticipantCommenters(ctx, ac.SchoolID, repository.CommentTargetAssignment, ac.AssignmentID, 10)
			for _, p := range participants {
				if p.Role != "student" || p.UserID == author.ID {
					continue
				}
				if _, seen := notified[p.UserID]; seen {
					continue
				}
				notified[p.UserID] = struct{}{}
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       ac.SchoolID,
					UserID:         p.UserID,
					Role:           "student",
					Category:       "assignment",
					Severity:       "info",
					Title:          "老师在作业答疑中发布了回复：" + ac.TitleZh,
					TitleEn:        "Teacher posted a reply on: " + ac.TitleEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     "assignments",
					TargetEntityID: &targetID,
				})
			}
		}
	}

	if len(notifs) > 0 {
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}
}

func (s *ClassCommentService) notifyOnSubmissionComment(
	ctx context.Context,
	author *auth.AuthUser,
	sc *repository.SubmissionCommentContext,
	body string,
) {
	preview := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(body), 60)
	targetID := sc.AssignmentID
	notifs := make([]repository.NotificationInput, 0)

	if author.Role == "student" {
		teacherIDs, err := s.repo.Scope().ListClassCollaboratorTeacherIDs(ctx, sc.SchoolID, sc.ClassID)
		if err != nil {
			return
		}
		for _, tid := range teacherIDs {
			if tid == author.ID {
				continue
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       sc.SchoolID,
				UserID:         tid,
				Role:           "teacher",
				Category:       "assignment",
				Severity:       "info",
				Title:          "学生发起作业私密追问：" + sc.TitleZh,
				TitleEn:        "New private submission comment: " + sc.TitleEn,
				Body:           author.DisplayName + "：" + preview,
				BodyEn:         author.DisplayNameEn + ": " + preview,
				TargetView:     "assignments",
				TargetEntityID: &targetID,
			})
		}
	} else if (author.Role == "teacher" || author.Role == "admin") && sc.StudentUserID != author.ID {
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       sc.SchoolID,
			UserID:         sc.StudentUserID,
			Role:           "student",
			Category:       "assignment",
			Severity:       "info",
			Title:          "老师回复了你的作业私密留言：" + sc.TitleZh,
			TitleEn:        "Teacher replied to your private comment: " + sc.TitleEn,
			Body:           author.DisplayName + "：" + preview,
			BodyEn:         author.DisplayNameEn + ": " + preview,
			TargetView:     "assignments",
			TargetEntityID: &targetID,
		})
	}

	if len(notifs) > 0 {
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}
}

func (s *ClassCommentService) notifyOnAnnouncementComment(
	ctx context.Context,
	author *auth.AuthUser,
	ac *repository.AnnouncementCommentContext,
	body string,
	parentID *string,
) {
	preview := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(body), 60)
	targetID := ac.AnnouncementID
	notifs := make([]repository.NotificationInput, 0)

	if author.Role == "student" || author.Role == "parent" {
		notified := make(map[string]struct{})
		if ac.AuthorUserID != "" && ac.AuthorUserID != author.ID {
			notified[ac.AuthorUserID] = struct{}{}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       ac.SchoolID,
				UserID:         ac.AuthorUserID,
				Role:           "teacher",
				Category:       "announcement",
				Severity:       "info",
				Title:          "公告收到新追问：" + ac.TitleZh,
				TitleEn:        "New comment on announcement: " + ac.TitleEn,
				Body:           author.DisplayName + "：" + preview,
				BodyEn:         author.DisplayNameEn + ": " + preview,
				TargetView:     "messages",
				TargetEntityID: &targetID,
			})
		}
		if ac.ClassID != nil && strings.TrimSpace(*ac.ClassID) != "" {
			teacherIDs, _ := s.repo.Scope().ListClassCollaboratorTeacherIDs(ctx, ac.SchoolID, *ac.ClassID)
			for _, tid := range teacherIDs {
				if tid == author.ID {
					continue
				}
				if _, seen := notified[tid]; seen {
					continue
				}
				notified[tid] = struct{}{}
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       ac.SchoolID,
					UserID:         tid,
					Role:           "teacher",
					Category:       "announcement",
					Severity:       "info",
					Title:          "班级公告收到新追问：" + ac.TitleZh,
					TitleEn:        "New comment on class announcement: " + ac.TitleEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     "messages",
					TargetEntityID: &targetID,
				})
			}
		}
	} else if author.Role == "teacher" || author.Role == "admin" {
		notified := make(map[string]struct{})
		if parentID != nil {
			if parent, err := s.repo.GetCommentByID(ctx, *parentID); err == nil && parent.AuthorUserID != author.ID {
				targetView := announcementCommentTargetView(parent.AuthorRole)
				notified[parent.AuthorUserID] = struct{}{}
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       ac.SchoolID,
					UserID:         parent.AuthorUserID,
					Role:           parent.AuthorRole,
					Category:       "announcement",
					Severity:       "info",
					Title:          "老师回复了公告追问：" + ac.TitleZh,
					TitleEn:        "Teacher replied to announcement comment: " + ac.TitleEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     targetView,
					TargetEntityID: &targetID,
				})
			}
		}
		if len(notifs) == 0 {
			participants, _ := s.repo.ListRecentParticipantCommenters(ctx, ac.SchoolID, repository.CommentTargetAnnouncement, ac.AnnouncementID, 10)
			for _, p := range participants {
				if p.UserID == author.ID {
					continue
				}
				if _, seen := notified[p.UserID]; seen {
					continue
				}
				targetView := announcementCommentTargetView(p.Role)
				notified[p.UserID] = struct{}{}
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       ac.SchoolID,
					UserID:         p.UserID,
					Role:           p.Role,
					Category:       "announcement",
					Severity:       "info",
					Title:          "老师在公告下发布了回复：" + ac.TitleZh,
					TitleEn:        "Teacher replied under announcement: " + ac.TitleEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     targetView,
					TargetEntityID: &targetID,
				})
			}
		}
	}

	if len(notifs) > 0 {
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}
}

func (s *ClassCommentService) notifyOnClassQAComment(
	ctx context.Context,
	author *auth.AuthUser,
	qc *repository.ClassQAContext,
	body string,
	parentID *string,
) {
	preview := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(body), 60)
	targetID := qc.ClassID
	notifs := make([]repository.NotificationInput, 0)

	if author.Role == "student" {
		teacherIDs, err := s.repo.Scope().ListClassCollaboratorTeacherIDs(ctx, qc.SchoolID, qc.ClassID)
		if err != nil {
			return
		}
		for _, tid := range teacherIDs {
			if tid == author.ID {
				continue
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       qc.SchoolID,
				UserID:         tid,
				Role:           "teacher",
				Category:       "assignment",
				Severity:       "info",
				Title:          "班级答疑区新提问：" + qc.ClassName,
				TitleEn:        "New class Q&A question: " + qc.ClassNameEn,
				Body:           author.DisplayName + "：" + preview,
				BodyEn:         author.DisplayNameEn + ": " + preview,
				TargetView:     "messages",
				TargetEntityID: &targetID,
			})
		}
	} else if author.Role == "teacher" || author.Role == "admin" {
		if parentID != nil {
			if parent, err := s.repo.GetCommentByID(ctx, *parentID); err == nil && parent.AuthorRole == "student" && parent.AuthorUserID != author.ID {
				notifs = append(notifs, repository.NotificationInput{
					SchoolID:       qc.SchoolID,
					UserID:         parent.AuthorUserID,
					Role:           "student",
					Category:       "assignment",
					Severity:       "info",
					Title:          "老师回复了班级答疑：" + qc.ClassName,
					TitleEn:        "Teacher replied in class Q&A: " + qc.ClassNameEn,
					Body:           author.DisplayName + "：" + preview,
					BodyEn:         author.DisplayNameEn + ": " + preview,
					TargetView:     "schedule",
					TargetEntityID: &targetID,
				})
			}
		}
	}

	if len(notifs) > 0 {
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}
}
