package repository

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// 评论目标类型与可见性常量。
const (
	CommentTargetAssignment   = "assignment"
	CommentTargetSubmission   = "submission"
	CommentTargetAnnouncement = "announcement"
	CommentTargetClassQA      = "class_qa"

	CommentVisibilityPublic  = "public"
	CommentVisibilityPrivate = "private"
)

// ClassCommentItem 是返回给前端的评论流视图模型。
type ClassCommentItem struct {
	ID              string  `json:"id"`
	SchoolID        string  `json:"schoolId"`
	ClassID         *string `json:"classId,omitempty"`
	TargetType      string  `json:"targetType"`
	TargetID        string  `json:"targetId"`
	Visibility      string  `json:"visibility"`
	ParentCommentID *string `json:"parentCommentId,omitempty"`
	AuthorUserID    string  `json:"authorUserId"`
	AuthorRole      string  `json:"authorRole"`
	AuthorName      string  `json:"authorName"`
	AuthorNameEn    string  `json:"authorNameEn"`
	Body            string  `json:"body"`
	IsPinned        bool    `json:"isPinned"`
	IsResolved      bool    `json:"isResolved"`
	ResolvedAt      *string `json:"resolvedAt,omitempty"`
	ResolvedBy      *string `json:"resolvedBy,omitempty"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
	CanDelete       bool    `json:"canDelete"`
	CanManage       bool    `json:"canManage"`
}

// ClassCommentRecord 是数据库 class_comments 表的原始记录。
type ClassCommentRecord struct {
	ID              string
	SchoolID        string
	ClassID         *string
	TargetType      string
	TargetID        string
	Visibility      string
	ParentCommentID *string
	AuthorUserID    string
	AuthorRole      string
	Body            string
	IsPinned        bool
	IsResolved      bool
	ResolvedAt      *time.Time
	ResolvedBy      *string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// AssignmentCommentContext 聚合评论权限校验所需的作业上下文。
type AssignmentCommentContext struct {
	AssignmentID         string
	ClassID              string
	SchoolID             string
	TeacherUserID        string
	TitleZh              string
	TitleEn              string
	Status               string
	PublishAt            *time.Time
	AllowComments        bool
	TargetStudentIDsJSON string
}

// SubmissionCommentContext 聚合私密评论权限校验所需的提交上下文。
type SubmissionCommentContext struct {
	SubmissionID  string
	AssignmentID  string
	ClassID       string
	SchoolID      string
	StudentUserID string
	TitleZh       string
	TitleEn       string
	AllowComments bool
}

// AnnouncementCommentContext 聚合公告评论权限校验所需的公告上下文。
type AnnouncementCommentContext struct {
	AnnouncementID string
	SchoolID       string
	ClassID        *string
	AuthorUserID   string
	Audience       string
	TitleZh        string
	TitleEn        string
	AllowComments  bool
}

// ClassQAContext 聚合班级答疑区权限校验所需的班级上下文。
type ClassQAContext struct {
	ClassID     string
	SchoolID    string
	ClassName   string
	ClassNameEn string
}

// CreateClassCommentRow 封装写入 class_comments 表所需的字段。
type CreateClassCommentRow struct {
	SchoolID        string
	ClassID         *string
	TargetType      string
	TargetID        string
	Visibility      string
	ParentCommentID *string
	AuthorUserID    string
	AuthorRole      string
	Body            string
}

// ClassCommentRepository 负责班级答疑讨论区与作业/公告评论流的 PostgreSQL 持久化。
type ClassCommentRepository struct {
	pool  *pgxpool.Pool
	scope *ClassAccessScope
}

func NewClassCommentRepository(pool *pgxpool.Pool) *ClassCommentRepository {
	return &ClassCommentRepository{
		pool:  pool,
		scope: NewClassAccessScope(pool),
	}
}

func (r *ClassCommentRepository) Pool() *pgxpool.Pool {
	return r.pool
}

func (r *ClassCommentRepository) Scope() *ClassAccessScope {
	return r.scope
}

// GetAssignmentCommentContext 查询作业所属学校、班级与评论开关状态。
func (r *ClassCommentRepository) GetAssignmentCommentContext(ctx context.Context, assignmentID string) (*AssignmentCommentContext, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var out AssignmentCommentContext
	err := r.pool.QueryRow(
		ctx,
		`SELECT a.id, a.class_id, gc.school_id, a.teacher_user_id,
		        a.title_zh, a.title_en, a.status, a.publish_at, COALESCE(a.allow_comments, TRUE),
		        COALESCE(a.target_student_ids_json, '[]')
		 FROM assignments a
		 JOIN grades_classes gc ON gc.id = a.class_id
		 WHERE a.id = $1 AND a.deleted_at IS NULL
		 LIMIT 1`,
		assignmentID,
	).Scan(
		&out.AssignmentID, &out.ClassID, &out.SchoolID, &out.TeacherUserID,
		&out.TitleZh, &out.TitleEn, &out.Status, &out.PublishAt, &out.AllowComments,
		&out.TargetStudentIDsJSON,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "作业不存在或已删除")
		}
		return nil, apierror.Internal("查询作业信息失败")
	}
	return &out, nil
}

// GetSubmissionCommentContext 查询作业提交所属学校、班级与提交人信息。
func (r *ClassCommentRepository) GetSubmissionCommentContext(ctx context.Context, submissionID string) (*SubmissionCommentContext, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var out SubmissionCommentContext
	err := r.pool.QueryRow(
		ctx,
		`SELECT s.id, s.assignment_id, a.class_id, gc.school_id, s.student_user_id,
		        a.title_zh, a.title_en, COALESCE(a.allow_comments, TRUE)
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 JOIN grades_classes gc ON gc.id = a.class_id
		 WHERE s.id = $1 AND a.deleted_at IS NULL
		 LIMIT 1`,
		submissionID,
	).Scan(
		&out.SubmissionID, &out.AssignmentID, &out.ClassID, &out.SchoolID, &out.StudentUserID,
		&out.TitleZh, &out.TitleEn, &out.AllowComments,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "作业提交记录不存在")
		}
		return nil, apierror.Internal("查询作业提交信息失败")
	}
	return &out, nil
}

// GetAnnouncementCommentContext 查询公告所属学校、班级、受众与评论开关状态。
func (r *ClassCommentRepository) GetAnnouncementCommentContext(ctx context.Context, announcementID string) (*AnnouncementCommentContext, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var out AnnouncementCommentContext
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, author_user_id, audience,
		        title_zh, title_en, COALESCE(allow_comments, TRUE)
		 FROM announcements
		 WHERE id = $1 AND deleted_at IS NULL
		 LIMIT 1`,
		announcementID,
	).Scan(
		&out.AnnouncementID, &out.SchoolID, &out.ClassID, &out.AuthorUserID,
		&out.Audience, &out.TitleZh, &out.TitleEn, &out.AllowComments,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "公告不存在或已删除")
		}
		return nil, apierror.Internal("查询公告信息失败")
	}
	return &out, nil
}

// GetClassQAContext 查询班级答疑区对应的班级与学校信息。
func (r *ClassCommentRepository) GetClassQAContext(ctx context.Context, classID string) (*ClassQAContext, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var out ClassQAContext
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_name, class_name_en
		 FROM grades_classes
		 WHERE id = $1
		 LIMIT 1`,
		classID,
	).Scan(&out.ClassID, &out.SchoolID, &out.ClassName, &out.ClassNameEn)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "班级不存在")
		}
		return nil, apierror.Internal("查询班级信息失败")
	}
	return &out, nil
}

// IsStudentEnrolledInClass 校验学生是否在同校指定班级就读。
func (r *ClassCommentRepository) IsStudentEnrolledInClass(ctx context.Context, schoolID, studentID, classID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var ok bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
		   SELECT 1
		   FROM class_enrollments ce
		   JOIN grades_classes gc ON gc.id = ce.class_id
		   WHERE ce.class_id = $1 AND ce.student_user_id = $2 AND gc.school_id = $3
		 )`,
		classID, studentID, schoolID,
	).Scan(&ok)
	if err != nil {
		return false, apierror.Internal("校验学生班级归属失败")
	}
	return ok, nil
}

// IsParentLinkedToClass 校验家长是否关联了同校指定班级的学生。
func (r *ClassCommentRepository) IsParentLinkedToClass(ctx context.Context, schoolID, parentID, classID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var ok bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
		   SELECT 1
		   FROM parent_student_links psl
		   JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
		   JOIN grades_classes gc ON gc.id = ce.class_id
		   WHERE psl.parent_user_id = $1 AND ce.class_id = $2 AND gc.school_id = $3
		 )`,
		parentID, classID, schoolID,
	).Scan(&ok)
	if err != nil {
		return false, apierror.Internal("校验家长班级关联失败")
	}
	return ok, nil
}

// ListParentLinkedStudentsInClass 查询家长在同校指定班级内关联的全部学生 ID 列表。
func (r *ClassCommentRepository) ListParentLinkedStudentsInClass(ctx context.Context, schoolID, parentID, classID string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT psl.student_user_id
		 FROM parent_student_links psl
		 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE psl.parent_user_id = $1 AND ce.class_id = $2 AND gc.school_id = $3
		 ORDER BY psl.student_user_id ASC`,
		parentID, classID, schoolID,
	)
	if err != nil {
		return nil, apierror.Internal("查询家长班级关联学生失败")
	}
	defer rows.Close()

	out := make([]string, 0)
	for rows.Next() {
		var sid string
		if err := rows.Scan(&sid); err != nil {
			return nil, apierror.Internal("读取家长班级关联学生失败")
		}
		out = append(out, sid)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("遍历家长班级关联学生失败")
	}
	return out, nil
}

// IsParentLinkedToStudent 校验家长是否与同校指定学生存在绑定关系。
func (r *ClassCommentRepository) IsParentLinkedToStudent(ctx context.Context, schoolID, parentID, studentID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var ok bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
		   SELECT 1
		   FROM parent_student_links psl
		   JOIN users u ON u.id = psl.student_user_id
		   WHERE psl.parent_user_id = $1 AND psl.student_user_id = $2 AND u.school_id = $3
		 )`,
		parentID, studentID, schoolID,
	).Scan(&ok)
	if err != nil {
		return false, apierror.Internal("校验亲子绑定关系失败")
	}
	return ok, nil
}

const (
	// DefaultClassCommentPageSize 为评论流默认每页条数。
	DefaultClassCommentPageSize = 50
	// MaxClassCommentPageSize 为单页允许查询的最大评论条数。
	MaxClassCommentPageSize = 200
)

// ListCommentsOptions 定义评论列表向后兼容分页查询参数。
type ListCommentsOptions struct {
	Limit  int
	Offset int
	Before string // 可选游标：RFC3339Nano 时间戳，或 "<RFC3339Nano>|<commentId>"
}

// ListCommentsPageResult 封装分页后的评论集合与翻页元数据。
type ListCommentsPageResult struct {
	Comments   []ClassCommentItem
	HasMore    bool
	Total      int
	NextBefore *string
}

// NormalizeListCommentsOptions 规范化分页参数，确保 limit/offset 在安全范围内。
func NormalizeListCommentsOptions(opts ListCommentsOptions) ListCommentsOptions {
	if opts.Limit <= 0 {
		opts.Limit = DefaultClassCommentPageSize
	}
	if opts.Limit > MaxClassCommentPageSize {
		opts.Limit = MaxClassCommentPageSize
	}
	if opts.Offset < 0 {
		opts.Offset = 0
	}
	opts.Before = strings.TrimSpace(opts.Before)
	return opts
}

// ParseCommentBeforeCursor 解析 before 游标（支持 "<RFC3339>|<id>" 或纯 RFC3339 时间戳）。
func ParseCommentBeforeCursor(raw string) (time.Time, string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}, "", false
	}
	if parts := strings.SplitN(trimmed, "|", 2); len(parts) == 2 {
		t, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(parts[0]))
		if err == nil {
			return t, strings.TrimSpace(parts[1]), true
		}
	}
	t, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return time.Time{}, "", false
	}
	return t, "", true
}

// FormatCommentBeforeCursor 构造稳定的向前翻页游标。
func FormatCommentBeforeCursor(createdAtISO, commentID string) string {
	if strings.TrimSpace(createdAtISO) == "" {
		return ""
	}
	if strings.TrimSpace(commentID) == "" {
		return createdAtISO
	}
	return createdAtISO + "|" + commentID
}

func scanClassCommentRows(rows pgx.Rows) ([]ClassCommentItem, error) {
	items := make([]ClassCommentItem, 0)
	for rows.Next() {
		var (
			it         ClassCommentItem
			resolvedAt *time.Time
			createdAt  time.Time
			updatedAt  time.Time
		)
		if err := rows.Scan(
			&it.ID, &it.SchoolID, &it.ClassID, &it.TargetType, &it.TargetID, &it.Visibility,
			&it.ParentCommentID, &it.AuthorUserID, &it.AuthorRole,
			&it.AuthorName, &it.AuthorNameEn,
			&it.Body, &it.IsPinned, &it.IsResolved, &resolvedAt, &it.ResolvedBy,
			&createdAt, &updatedAt,
		); err != nil {
			return nil, apierror.Internal("解析评论数据失败")
		}
		it.ResolvedAt = FormatISOPtr(resolvedAt)
		it.CreatedAt = FormatISO(createdAt)
		it.UpdatedAt = FormatISO(updatedAt)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("遍历评论列表失败")
	}
	return items, nil
}

// ListCommentsPage 按置顶优先 + 最新评论优先分页查询目标下的有效评论，解除 200 条正序硬截断。
// 首页返回全部置顶评论（按时间正序）与最新 N 条非置顶评论（按时间正序展示），并通过 HasMore/NextBefore 支持加载更早历史评论。
func (r *ClassCommentRepository) ListCommentsPage(
	ctx context.Context,
	schoolID, targetType, targetID, visibility string,
	rawOpts ListCommentsOptions,
) (ListCommentsPageResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return ListCommentsPageResult{}, err
	}
	opts := NormalizeListCommentsOptions(rawOpts)

	var total int
	if err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*)
		 FROM class_comments
		 WHERE school_id = $1
		   AND target_type = $2
		   AND target_id = $3
		   AND visibility = $4
		   AND deleted_at IS NULL`,
		schoolID, targetType, targetID, visibility,
	).Scan(&total); err != nil {
		return ListCommentsPageResult{}, apierror.Internal("统计评论数量失败")
	}

	pinnedItems := make([]ClassCommentItem, 0)
	isFirstPage := opts.Offset == 0 && opts.Before == ""
	if isFirstPage {
		pinnedRows, err := r.pool.Query(
			ctx,
			`SELECT c.id, c.school_id, c.class_id, c.target_type, c.target_id, c.visibility,
			        c.parent_comment_id, c.author_user_id, c.author_role,
			        u.display_name, u.display_name_en,
			        c.body, c.is_pinned, c.is_resolved, c.resolved_at, c.resolved_by,
			        c.created_at, c.updated_at
			 FROM class_comments c
			 JOIN users u ON u.id = c.author_user_id
			 WHERE c.school_id = $1
			   AND c.target_type = $2
			   AND c.target_id = $3
			   AND c.visibility = $4
			   AND c.deleted_at IS NULL
			   AND c.is_pinned = TRUE
			 ORDER BY c.created_at ASC, c.id ASC`,
			schoolID, targetType, targetID, visibility,
		)
		if err != nil {
			return ListCommentsPageResult{}, apierror.Internal("加载置顶评论失败")
		}
		pinnedItems, err = scanClassCommentRows(pinnedRows)
		pinnedRows.Close()
		if err != nil {
			return ListCommentsPageResult{}, err
		}
	}

	var (
		regularRows pgx.Rows
		err         error
	)
	fetchLimit := opts.Limit + 1
	if beforeTime, beforeID, ok := ParseCommentBeforeCursor(opts.Before); ok {
		if beforeID != "" {
			regularRows, err = r.pool.Query(
				ctx,
				`SELECT c.id, c.school_id, c.class_id, c.target_type, c.target_id, c.visibility,
				        c.parent_comment_id, c.author_user_id, c.author_role,
				        u.display_name, u.display_name_en,
				        c.body, c.is_pinned, c.is_resolved, c.resolved_at, c.resolved_by,
				        c.created_at, c.updated_at
				 FROM class_comments c
				 JOIN users u ON u.id = c.author_user_id
				 WHERE c.school_id = $1
				   AND c.target_type = $2
				   AND c.target_id = $3
				   AND c.visibility = $4
				   AND c.deleted_at IS NULL
				   AND c.is_pinned = FALSE
				   AND (c.created_at < $5 OR (c.created_at = $5 AND c.id < $6))
				 ORDER BY c.created_at DESC, c.id DESC
				 LIMIT $7`,
				schoolID, targetType, targetID, visibility, beforeTime, beforeID, fetchLimit,
			)
		} else {
			regularRows, err = r.pool.Query(
				ctx,
				`SELECT c.id, c.school_id, c.class_id, c.target_type, c.target_id, c.visibility,
				        c.parent_comment_id, c.author_user_id, c.author_role,
				        u.display_name, u.display_name_en,
				        c.body, c.is_pinned, c.is_resolved, c.resolved_at, c.resolved_by,
				        c.created_at, c.updated_at
				 FROM class_comments c
				 JOIN users u ON u.id = c.author_user_id
				 WHERE c.school_id = $1
				   AND c.target_type = $2
				   AND c.target_id = $3
				   AND c.visibility = $4
				   AND c.deleted_at IS NULL
				   AND c.is_pinned = FALSE
				   AND c.created_at < $5
				 ORDER BY c.created_at DESC, c.id DESC
				 LIMIT $6`,
				schoolID, targetType, targetID, visibility, beforeTime, fetchLimit,
			)
		}
	} else {
		regularRows, err = r.pool.Query(
			ctx,
			`SELECT c.id, c.school_id, c.class_id, c.target_type, c.target_id, c.visibility,
			        c.parent_comment_id, c.author_user_id, c.author_role,
			        u.display_name, u.display_name_en,
			        c.body, c.is_pinned, c.is_resolved, c.resolved_at, c.resolved_by,
			        c.created_at, c.updated_at
			 FROM class_comments c
			 JOIN users u ON u.id = c.author_user_id
			 WHERE c.school_id = $1
			   AND c.target_type = $2
			   AND c.target_id = $3
			   AND c.visibility = $4
			   AND c.deleted_at IS NULL
			   AND c.is_pinned = FALSE
			 ORDER BY c.created_at DESC, c.id DESC
			 LIMIT $5 OFFSET $6`,
			schoolID, targetType, targetID, visibility, fetchLimit, opts.Offset,
		)
	}
	if err != nil {
		return ListCommentsPageResult{}, apierror.Internal("加载评论列表失败")
	}
	regularDesc, err := scanClassCommentRows(regularRows)
	regularRows.Close()
	if err != nil {
		return ListCommentsPageResult{}, err
	}

	hasMore := len(regularDesc) > opts.Limit
	if hasMore {
		regularDesc = regularDesc[:opts.Limit]
	}

	// 反转为时间正序（旧 -> 新）以匹配讨论流阅读顺序
	for i, j := 0, len(regularDesc)-1; i < j; i, j = i+1, j-1 {
		regularDesc[i], regularDesc[j] = regularDesc[j], regularDesc[i]
	}

	var nextBefore *string
	if hasMore && len(regularDesc) > 0 {
		cursor := FormatCommentBeforeCursor(regularDesc[0].CreatedAt, regularDesc[0].ID)
		if cursor != "" {
			nextBefore = &cursor
		}
	}

	combined := make([]ClassCommentItem, 0, len(pinnedItems)+len(regularDesc))
	combined = append(combined, pinnedItems...)
	combined = append(combined, regularDesc...)

	return ListCommentsPageResult{
		Comments:   combined,
		HasMore:    hasMore,
		Total:      total,
		NextBefore: nextBefore,
	}, nil
}

// ListComments 按置顶优先 + 最新评论优先查询目标下的有效评论列表（向后兼容接口）。
func (r *ClassCommentRepository) ListComments(
	ctx context.Context,
	schoolID, targetType, targetID, visibility string,
) ([]ClassCommentItem, error) {
	page, err := r.ListCommentsPage(ctx, schoolID, targetType, targetID, visibility, ListCommentsOptions{
		Limit: MaxClassCommentPageSize,
	})
	if err != nil {
		return nil, err
	}
	return page.Comments, nil
}

// GetCommentByID 查询单条未删除评论的原始记录。
func (r *ClassCommentRepository) GetCommentByID(ctx context.Context, id string) (*ClassCommentRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var rec ClassCommentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, target_type, target_id, visibility,
		        parent_comment_id, author_user_id, author_role, body,
		        is_pinned, is_resolved, resolved_at, resolved_by, created_at, updated_at
		 FROM class_comments
		 WHERE id = $1 AND deleted_at IS NULL
		 LIMIT 1`,
		id,
	).Scan(
		&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.TargetType, &rec.TargetID, &rec.Visibility,
		&rec.ParentCommentID, &rec.AuthorUserID, &rec.AuthorRole, &rec.Body,
		&rec.IsPinned, &rec.IsResolved, &rec.ResolvedAt, &rec.ResolvedBy, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "评论不存在或已删除")
		}
		return nil, apierror.Internal("查询评论失败")
	}
	return &rec, nil
}

// CreateComment 写入一条新评论并返回完整视图对象。
func (r *ClassCommentRepository) CreateComment(ctx context.Context, author *auth.AuthUser, row CreateClassCommentRow) (ClassCommentItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return ClassCommentItem{}, err
	}
	id := auth.NewID("cmt", 10)
	now := time.Now().UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO class_comments (
		   id, school_id, class_id, target_type, target_id, visibility,
		   parent_comment_id, author_user_id, author_role, body, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
		id, row.SchoolID, row.ClassID, row.TargetType, row.TargetID, row.Visibility,
		row.ParentCommentID, row.AuthorUserID, row.AuthorRole, row.Body, now,
	)
	if err != nil {
		return ClassCommentItem{}, apierror.Internal("发布评论失败")
	}
	return ClassCommentItem{
		ID:              id,
		SchoolID:        row.SchoolID,
		ClassID:         row.ClassID,
		TargetType:      row.TargetType,
		TargetID:        row.TargetID,
		Visibility:      row.Visibility,
		ParentCommentID: row.ParentCommentID,
		AuthorUserID:    row.AuthorUserID,
		AuthorRole:      row.AuthorRole,
		AuthorName:      author.DisplayName,
		AuthorNameEn:    author.DisplayNameEn,
		Body:            row.Body,
		IsPinned:        false,
		IsResolved:      false,
		CreatedAt:       FormatISO(now),
		UpdatedAt:       FormatISO(now),
		CanDelete:       true,
	}, nil
}

// UpdateCommentModeration 更新评论置顶与已解决状态。
func (r *ClassCommentRepository) UpdateCommentModeration(
	ctx context.Context,
	id string,
	isPinned bool,
	isResolved bool,
	resolvedBy *string,
) (*ClassCommentItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var resolvedAt *time.Time
	var resolvedByVal *string
	if isResolved {
		resolvedAt = &now
		resolvedByVal = resolvedBy
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE class_comments
		 SET is_pinned = $1, is_resolved = $2, resolved_at = $3, resolved_by = $4, updated_at = $5
		 WHERE id = $6 AND deleted_at IS NULL`,
		isPinned, isResolved, resolvedAt, resolvedByVal, now, id,
	)
	if err != nil {
		return nil, apierror.Internal("更新评论状态失败")
	}
	if tag.RowsAffected() == 0 {
		return nil, apierror.NotFound("NOT_FOUND", "评论不存在或已删除")
	}

	var (
		it         ClassCommentItem
		resAt      *time.Time
		createdAt  time.Time
		updatedAt  time.Time
	)
	err = r.pool.QueryRow(
		ctx,
		`SELECT c.id, c.school_id, c.class_id, c.target_type, c.target_id, c.visibility,
		        c.parent_comment_id, c.author_user_id, c.author_role,
		        u.display_name, u.display_name_en,
		        c.body, c.is_pinned, c.is_resolved, c.resolved_at, c.resolved_by,
		        c.created_at, c.updated_at
		 FROM class_comments c
		 JOIN users u ON u.id = c.author_user_id
		 WHERE c.id = $1 AND c.deleted_at IS NULL
		 LIMIT 1`,
		id,
	).Scan(
		&it.ID, &it.SchoolID, &it.ClassID, &it.TargetType, &it.TargetID, &it.Visibility,
		&it.ParentCommentID, &it.AuthorUserID, &it.AuthorRole,
		&it.AuthorName, &it.AuthorNameEn,
		&it.Body, &it.IsPinned, &it.IsResolved, &resAt, &it.ResolvedBy,
		&createdAt, &updatedAt,
	)
	if err != nil {
		return nil, apierror.Internal("查询更新后的评论失败")
	}
	it.ResolvedAt = FormatISOPtr(resAt)
	it.CreatedAt = FormatISO(createdAt)
	it.UpdatedAt = FormatISO(updatedAt)
	return &it, nil
}

// SoftDeleteComment 执行评论软删除，保留 deleted_at 与 deleted_by 审计记录。
func (r *ClassCommentRepository) SoftDeleteComment(ctx context.Context, id, deletedBy string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE class_comments
		 SET deleted_at = NOW(), deleted_by = $2, updated_at = NOW()
		 WHERE id = $1 AND deleted_at IS NULL`,
		id, strings.TrimSpace(deletedBy),
	)
	if err != nil {
		return apierror.Internal("删除评论失败")
	}
	if tag.RowsAffected() == 0 {
		return apierror.NotFound("NOT_FOUND", "评论不存在或已删除")
	}
	return nil
}

// SetAssignmentAllowComments 快捷切换单条作业的公开评论开关。
func (r *ClassCommentRepository) SetAssignmentAllowComments(ctx context.Context, assignmentID string, allow bool) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE assignments SET allow_comments = $1 WHERE id = $2 AND deleted_at IS NULL`,
		allow, assignmentID,
	)
	if err != nil {
		return apierror.Internal("更新作业评论开关失败")
	}
	if tag.RowsAffected() == 0 {
		return apierror.NotFound("NOT_FOUND", "作业不存在或已删除")
	}
	return nil
}

// ListRecentParticipantCommenters 返回目标下最近参与提问的非教师用户（用于教师回复通知）。
func (r *ClassCommentRepository) ListRecentParticipantCommenters(
	ctx context.Context,
	schoolID, targetType, targetID string,
	limit int,
) ([]struct{ UserID, Role string }, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 10
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT author_user_id, author_role
		 FROM class_comments
		 WHERE school_id = $1
		   AND target_type = $2
		   AND target_id = $3
		   AND author_role IN ('student', 'parent')
		   AND deleted_at IS NULL
		 LIMIT $4`,
		schoolID, targetType, targetID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]struct{ UserID, Role string }, 0)
	for rows.Next() {
		var row struct{ UserID, Role string }
		if err := rows.Scan(&row.UserID, &row.Role); err == nil {
			out = append(out, row)
		}
	}
	return out, nil
}

// ClassQAHotspotItem 表示班级答疑区或作业公开答疑中的单条热点提问或教师置顶解答。
type ClassQAHotspotItem struct {
	ID              string  `json:"id"`
	ClassID         string  `json:"classId"`
	TargetType      string  `json:"targetType"`
	TargetID        string  `json:"targetId"`
	ParentCommentID *string `json:"parentCommentId,omitempty"`
	AuthorRole      string  `json:"authorRole"`
	Body            string  `json:"body"`
	IsPinned        bool    `json:"isPinned"`
	IsResolved      bool    `json:"isResolved"`
	ReplyCount      int     `json:"replyCount"`
	CreatedAt       string  `json:"createdAt"`
}

// ClassQAHotspotsSummary 汇总班级近期高频答疑提问与教师置顶精华解答。
type ClassQAHotspotsSummary struct {
	TotalComments     int                  `json:"totalComments"`
	PinnedCount       int                  `json:"pinnedCount"`
	UnresolvedCount   int                  `json:"unresolvedCount"`
	PinnedAnswers     []ClassQAHotspotItem `json:"pinnedAnswers"`
	FrequentQuestions []ClassQAHotspotItem `json:"frequentQuestions"`
}

// AggregateClassQAHotspots 将原始公开答疑评论记录聚合为置顶精华解答与高频提问列表（纯函数便于单测）。
func AggregateClassQAHotspots(records []ClassCommentRecord, limit int) ClassQAHotspotsSummary {
	if limit <= 0 {
		limit = 6
	}
	if limit > 20 {
		limit = 20
	}

	replyCounts := make(map[string]int, len(records))
	for _, rec := range records {
		if rec.ParentCommentID != nil && strings.TrimSpace(*rec.ParentCommentID) != "" {
			replyCounts[strings.TrimSpace(*rec.ParentCommentID)]++
		}
	}

	pinned := make([]ClassQAHotspotItem, 0)
	questions := make([]ClassQAHotspotItem, 0)
	unresolvedCount := 0

	for _, rec := range records {
		body := strings.TrimSpace(rec.Body)
		if body == "" {
			continue
		}
		cid := ""
		if rec.ClassID != nil {
			cid = strings.TrimSpace(*rec.ClassID)
		}
		if cid == "" && rec.TargetType == CommentTargetClassQA {
			cid = strings.TrimSpace(rec.TargetID)
		}
		item := ClassQAHotspotItem{
			ID:              rec.ID,
			ClassID:         cid,
			TargetType:      rec.TargetType,
			TargetID:        rec.TargetID,
			ParentCommentID: rec.ParentCommentID,
			AuthorRole:      rec.AuthorRole,
			Body:            body,
			IsPinned:        rec.IsPinned,
			IsResolved:      rec.IsResolved,
			ReplyCount:      replyCounts[rec.ID],
			CreatedAt:       FormatISO(rec.CreatedAt),
		}
		if rec.IsPinned {
			pinned = append(pinned, item)
		}
		isTopLevel := rec.ParentCommentID == nil || strings.TrimSpace(*rec.ParentCommentID) == ""
		if isTopLevel && (rec.AuthorRole == "student" || rec.AuthorRole == "parent" || !rec.IsPinned) {
			if !rec.IsResolved && (rec.AuthorRole == "student" || rec.AuthorRole == "parent") {
				unresolvedCount++
			}
			if !rec.IsPinned {
				questions = append(questions, item)
			}
		}
	}

	slices.SortFunc(pinned, func(a, b ClassQAHotspotItem) int {
		aTeacher := a.AuthorRole == "teacher" || a.AuthorRole == "admin"
		bTeacher := b.AuthorRole == "teacher" || b.AuthorRole == "admin"
		if aTeacher != bTeacher {
			if aTeacher {
				return -1
			}
			return 1
		}
		if c := cmp.Compare(b.ReplyCount, a.ReplyCount); c != 0 {
			return c
		}
		return cmp.Compare(b.CreatedAt, a.CreatedAt)
	})
	if len(pinned) > limit {
		pinned = pinned[:limit]
	}

	slices.SortFunc(questions, func(a, b ClassQAHotspotItem) int {
		if c := cmp.Compare(b.ReplyCount, a.ReplyCount); c != 0 {
			return c
		}
		if a.IsResolved != b.IsResolved {
			if !a.IsResolved {
				return -1
			}
			return 1
		}
		return cmp.Compare(b.CreatedAt, a.CreatedAt)
	})
	if len(questions) > limit {
		questions = questions[:limit]
	}

	return ClassQAHotspotsSummary{
		TotalComments:     len(records),
		PinnedCount:       len(pinned),
		UnresolvedCount:   unresolvedCount,
		PinnedAnswers:     pinned,
		FrequentQuestions: questions,
	}
}

// ListClassQAHotspots 查询同校指定班级近期公开的班级答疑（class_qa）与作业答疑（assignment）记录，
// 并聚合为高频提问与教师置顶精华解答。
func (r *ClassCommentRepository) ListClassQAHotspots(
	ctx context.Context,
	schoolID, classID string,
	since *time.Time,
	limit int,
) (ClassQAHotspotsSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return ClassQAHotspotsSummary{}, err
	}
	schoolID = strings.TrimSpace(schoolID)
	classID = strings.TrimSpace(classID)
	if schoolID == "" || classID == "" {
		return ClassQAHotspotsSummary{}, nil
	}

	var (
		rows pgx.Rows
		err  error
	)
	if since != nil && !since.IsZero() {
		rows, err = r.pool.Query(
			ctx,
			`SELECT id, school_id, class_id, target_type, target_id, visibility,
			        parent_comment_id, author_user_id, author_role, body,
			        is_pinned, is_resolved, resolved_at, resolved_by, created_at, updated_at
			 FROM class_comments
			 WHERE school_id = $1
			   AND deleted_at IS NULL
			   AND visibility = 'public'
			   AND target_type IN ('class_qa', 'assignment')
			   AND (class_id = $2 OR (target_type = 'class_qa' AND target_id = $2))
			   AND (is_pinned = TRUE OR created_at >= $3)
			 ORDER BY is_pinned DESC, created_at DESC
			 LIMIT 200`,
			schoolID, classID, since.UTC(),
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			`SELECT id, school_id, class_id, target_type, target_id, visibility,
			        parent_comment_id, author_user_id, author_role, body,
			        is_pinned, is_resolved, resolved_at, resolved_by, created_at, updated_at
			 FROM class_comments
			 WHERE school_id = $1
			   AND deleted_at IS NULL
			   AND visibility = 'public'
			   AND target_type IN ('class_qa', 'assignment')
			   AND (class_id = $2 OR (target_type = 'class_qa' AND target_id = $2))
			 ORDER BY is_pinned DESC, created_at DESC
			 LIMIT 200`,
			schoolID, classID,
		)
	}
	if err != nil {
		return ClassQAHotspotsSummary{}, apierror.Internal("查询班级答疑热点失败")
	}
	defer rows.Close()

	records := make([]ClassCommentRecord, 0)
	for rows.Next() {
		var rec ClassCommentRecord
		if scanErr := rows.Scan(
			&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.TargetType, &rec.TargetID, &rec.Visibility,
			&rec.ParentCommentID, &rec.AuthorUserID, &rec.AuthorRole, &rec.Body,
			&rec.IsPinned, &rec.IsResolved, &rec.ResolvedAt, &rec.ResolvedBy, &rec.CreatedAt, &rec.UpdatedAt,
		); scanErr == nil {
			records = append(records, rec)
		}
	}
	if err := rows.Err(); err != nil {
		return ClassQAHotspotsSummary{}, apierror.Internal("遍历班级答疑热点失败")
	}
	return AggregateClassQAHotspots(records, limit), nil
}

// ListCommentThreadReplies 查询指定公开评论下的未删除回复列表（按时间正序，最多返回 limit 条）。
func (r *ClassCommentRepository) ListCommentThreadReplies(
	ctx context.Context,
	schoolID, parentCommentID string,
	limit int,
) ([]ClassCommentRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, target_type, target_id, visibility,
		        parent_comment_id, author_user_id, author_role, body,
		        is_pinned, is_resolved, resolved_at, resolved_by, created_at, updated_at
		 FROM class_comments
		 WHERE school_id = $1
		   AND parent_comment_id = $2
		   AND visibility = 'public'
		   AND deleted_at IS NULL
		 ORDER BY created_at ASC, id ASC
		 LIMIT $3`,
		strings.TrimSpace(schoolID), strings.TrimSpace(parentCommentID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询评论回复失败")
	}
	defer rows.Close()

	out := make([]ClassCommentRecord, 0)
	for rows.Next() {
		var rec ClassCommentRecord
		if scanErr := rows.Scan(
			&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.TargetType, &rec.TargetID, &rec.Visibility,
			&rec.ParentCommentID, &rec.AuthorUserID, &rec.AuthorRole, &rec.Body,
			&rec.IsPinned, &rec.IsResolved, &rec.ResolvedAt, &rec.ResolvedBy, &rec.CreatedAt, &rec.UpdatedAt,
		); scanErr == nil {
			out = append(out, rec)
		}
	}
	return out, rows.Err()
}
