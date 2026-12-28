package repository

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	// DefaultSearchLimit 每类实体默认返回条数。
	DefaultSearchLimit = 5
	// MinSearchLimit 每类实体最小返回条数。
	MinSearchLimit = 1
	// MaxSearchLimit 每类实体最大返回条数。
	MaxSearchLimit = 20
	// MaxSearchQueryLength 关键词最大字符数上限，防止异常长查询拖垮数据库。
	MaxSearchQueryLength = 100
	// DefaultSearchTimeout 单次聚合搜索查询超时上限。
	DefaultSearchTimeout = 3 * time.Second
)

// SearchEntityType 定义全局搜索支持的实体类型枚举。
type SearchEntityType string

const (
	SearchEntityClass        SearchEntityType = "class"
	SearchEntityAssignment   SearchEntityType = "assignment"
	SearchEntityAnnouncement SearchEntityType = "announcement"
	SearchEntityStudent      SearchEntityType = "student"
	SearchEntityTextbook     SearchEntityType = "textbook"
	SearchEntityLessonPlan   SearchEntityType = "lesson_plan"
	SearchEntityMistake      SearchEntityType = "mistake"
	SearchEntityCourse       SearchEntityType = "course"
	SearchEntityClassQA      SearchEntityType = "class_qa"
)

// ValidSearchEntityTypes 所有合法实体类型集合，用于白名单校验。
var ValidSearchEntityTypes = map[SearchEntityType]struct{}{
	SearchEntityClass:        {},
	SearchEntityAssignment:   {},
	SearchEntityAnnouncement: {},
	SearchEntityStudent:      {},
	SearchEntityTextbook:     {},
	SearchEntityLessonPlan:   {},
	SearchEntityMistake:      {},
	SearchEntityCourse:       {},
	SearchEntityClassQA:      {},
}

// SearchParams 封装全局搜索请求参数。
type SearchParams struct {
	Query     string
	Limit     int
	Types     []SearchEntityType
	StudentID string
}

// SearchResultItem 表示单条跨实体搜索命中项及前端跳转元数据。
type SearchResultItem struct {
	EntityType     SearchEntityType  `json:"entityType"`
	ID             string            `json:"id"`
	Title          string            `json:"title"`
	TitleEn        string            `json:"titleEn,omitempty"`
	Subtitle       string            `json:"subtitle,omitempty"`
	SubtitleEn     string            `json:"subtitleEn,omitempty"`
	Snippet        string            `json:"snippet,omitempty"`
	TargetTab      string            `json:"targetTab"`
	ClassID        string            `json:"classId,omitempty"`
	ChildStudentID string            `json:"childStudentId,omitempty"`
	Meta           map[string]string `json:"meta,omitempty"`
}

// SearchResultGroup 表示按实体类型分组的搜索结果。
type SearchResultGroup struct {
	EntityType SearchEntityType   `json:"entityType"`
	Items      []SearchResultItem `json:"items"`
}

// SearchResponse 为 GET /api/search 的标准返回结构。
type SearchResponse struct {
	Query      string              `json:"query"`
	Limit      int                 `json:"limit"`
	Total      int                 `json:"total"`
	Groups     []SearchResultGroup `json:"groups"`
	Items      []SearchResultItem  `json:"items"`
	DurationMs int64               `json:"durationMs"`
}

// SearchStore 抽象全局搜索仓储接口，便于单元测试注入替身实现。
type SearchStore interface {
	Search(ctx context.Context, user *auth.AuthUser, params SearchParams) (*SearchResponse, error)
}

// SearchRepository 基于 PostgreSQL 现有业务表实现角色与租户隔离的跨实体聚合搜索。
type SearchRepository struct {
	pool *pgxpool.Pool
}

// NewSearchRepository 构造全局搜索仓储实例。
func NewSearchRepository(pool *pgxpool.Pool) *SearchRepository {
	return &SearchRepository{pool: pool}
}

// NormalizeSearchLimit 将每组结果上限规范化到 [MinSearchLimit, MaxSearchLimit] 区间。
func NormalizeSearchLimit(limit int) int {
	if limit <= 0 {
		return DefaultSearchLimit
	}
	if limit < MinSearchLimit {
		return MinSearchLimit
	}
	if limit > MaxSearchLimit {
		return MaxSearchLimit
	}
	return limit
}

// EscapeLikePattern 转义 LIKE/ILIKE 通配符，配合参数化查询与 ESCAPE '\' 杜绝通配符注入。
func EscapeLikePattern(raw string) string {
	replacer := strings.NewReplacer(
		`\`, `\\`,
		`%`, `\%`,
		`_`, `\_`,
	)
	return "%" + replacer.Replace(raw) + "%"
}

// AllowedEntityTypesForRole 返回指定角色有权检索的实体类型有序列表。
func AllowedEntityTypesForRole(role string) []SearchEntityType {
	switch role {
	case "teacher", "admin":
		return []SearchEntityType{
			SearchEntityClass,
			SearchEntityAssignment,
			SearchEntityAnnouncement,
			SearchEntityStudent,
			SearchEntityTextbook,
			SearchEntityLessonPlan,
			SearchEntityClassQA,
		}
	case "student":
		return []SearchEntityType{
			SearchEntityAssignment,
			SearchEntityMistake,
			SearchEntityAnnouncement,
			SearchEntityTextbook,
			SearchEntityCourse,
			SearchEntityClass,
			SearchEntityClassQA,
		}
	case "parent":
		return []SearchEntityType{
			SearchEntityStudent,
			SearchEntityAssignment,
			SearchEntityAnnouncement,
			SearchEntityTextbook,
			SearchEntityClassQA,
		}
	default:
		return nil
	}
}

// ResolveTargetEntityTypes 按角色权限过滤请求指定的实体类型列表。
func ResolveTargetEntityTypes(role string, requested []SearchEntityType) []SearchEntityType {
	allowed := AllowedEntityTypesForRole(role)
	if len(allowed) == 0 {
		return nil
	}
	if len(requested) == 0 {
		return allowed
	}
	reqSet := make(map[SearchEntityType]struct{}, len(requested))
	for _, t := range requested {
		reqSet[t] = struct{}{}
	}
	filtered := make([]SearchEntityType, 0, len(allowed))
	for _, t := range allowed {
		if _, ok := reqSet[t]; ok {
			filtered = append(filtered, t)
		}
	}
	return filtered
}

// Search 按当前登录用户的角色与 school_id 租户边界并发检索跨实体结果。
func (r *SearchRepository) Search(
	ctx context.Context,
	user *auth.AuthUser,
	params SearchParams,
) (*SearchResponse, error) {
	started := time.Now()
	query := strings.TrimSpace(params.Query)
	limit := NormalizeSearchLimit(params.Limit)

	emptyResp := &SearchResponse{
		Query:      query,
		Limit:      limit,
		Total:      0,
		Groups:     []SearchResultGroup{},
		Items:      []SearchResultItem{},
		DurationMs: time.Since(started).Milliseconds(),
	}
	if user == nil || query == "" || strings.TrimSpace(user.SchoolID) == "" {
		return emptyResp, nil
	}

	targetTypes := ResolveTargetEntityTypes(user.Role, params.Types)
	if len(targetTypes) == 0 {
		return emptyResp, nil
	}

	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	queryCtx, cancel := context.WithTimeout(ctx, DefaultSearchTimeout)
	defer cancel()

	// 家长传入非空 studentId 时，先校验 parent_student_links 同校绑定关系；未绑定或跨校静默返回空集
	scopedStudentID := ""
	if user.Role == "parent" {
		if candidate := strings.TrimSpace(params.StudentID); candidate != "" {
			var linked bool
			err := r.pool.QueryRow(queryCtx, `
				SELECT EXISTS(
					SELECT 1
					FROM parent_student_links psl
					JOIN users stu ON stu.id = psl.student_user_id
					WHERE psl.parent_user_id = $1
					  AND psl.student_user_id = $2
					  AND stu.school_id = $3
					  AND stu.role = 'student'
				)`, user.ID, candidate, user.SchoolID).Scan(&linked)
			if err != nil {
				return nil, fmt.Errorf("verify parent child scope: %w", err)
			}
			if !linked {
				emptyResp.DurationMs = time.Since(started).Milliseconds()
				return emptyResp, nil
			}
			scopedStudentID = candidate
		}
	}

	pattern := EscapeLikePattern(query)
	resultsByType := make(map[SearchEntityType][]SearchResultItem, len(targetTypes))
	var mu sync.Mutex

	g, gCtx := observability.SafeGroupWithContext(queryCtx, "global_search")
	for _, entityType := range targetTypes {
		et := entityType
		g.Go(func() error {
			items, err := r.searchByType(gCtx, user, et, pattern, limit, scopedStudentID)
			if err != nil {
				return err
			}
			if len(items) > 0 {
				mu.Lock()
				resultsByType[et] = items
				mu.Unlock()
			}
			return nil
		})
	}

	if err := g.Wait(); err != nil {
		return nil, err
	}

	groups := make([]SearchResultGroup, 0, len(targetTypes))
	flatItems := make([]SearchResultItem, 0)
	for _, et := range targetTypes {
		items := resultsByType[et]
		if len(items) == 0 {
			continue
		}
		groups = append(groups, SearchResultGroup{
			EntityType: et,
			Items:      items,
		})
		flatItems = append(flatItems, items...)
	}

	return &SearchResponse{
		Query:      query,
		Limit:      limit,
		Total:      len(flatItems),
		Groups:     groups,
		Items:      flatItems,
		DurationMs: time.Since(started).Milliseconds(),
	}, nil
}

func (r *SearchRepository) searchByType(
	ctx context.Context,
	user *auth.AuthUser,
	entityType SearchEntityType,
	pattern string,
	limit int,
	studentID string,
) ([]SearchResultItem, error) {
	switch entityType {
	case SearchEntityClass:
		return r.searchClasses(ctx, user, pattern, limit)
	case SearchEntityAssignment:
		return r.searchAssignments(ctx, user, pattern, limit, studentID)
	case SearchEntityAnnouncement:
		return r.searchAnnouncements(ctx, user, pattern, limit, studentID)
	case SearchEntityStudent:
		return r.searchStudents(ctx, user, pattern, limit, studentID)
	case SearchEntityTextbook:
		return r.searchTextbooks(ctx, user, pattern, limit, studentID)
	case SearchEntityLessonPlan:
		return r.searchLessonPlans(ctx, user, pattern, limit)
	case SearchEntityMistake:
		return r.searchMistakes(ctx, user, pattern, limit)
	case SearchEntityCourse:
		return r.searchCourses(ctx, user, pattern, limit)
	case SearchEntityClassQA:
		return r.searchClassQA(ctx, user, pattern, limit, studentID)
	default:
		return nil, nil
	}
}

func (r *SearchRepository) searchClasses(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
) ([]SearchResultItem, error) {
	var (
		sqlQuery string
		args     []any
	)
	switch user.Role {
	case "admin":
		sqlQuery = `
			SELECT gc.id, gc.class_name, gc.class_name_en, COALESCE(gc.subject, ''), gc.academic_year
			FROM grades_classes gc
			WHERE gc.school_id = $1
			  AND (
			    gc.class_name ILIKE $2 ESCAPE '\'
			    OR gc.class_name_en ILIKE $2 ESCAPE '\'
			    OR gc.subject ILIKE $2 ESCAPE '\'
			  )
			ORDER BY gc.created_at DESC
			LIMIT $3`
		args = []any{user.SchoolID, pattern, limit}
	case "teacher":
		sqlQuery = `
			SELECT DISTINCT gc.id, gc.class_name, gc.class_name_en, COALESCE(gc.subject, ''), gc.academic_year
			FROM grades_classes gc
			WHERE ` + TeacherClassAccessPredicate("gc", "$2", "$1", false) + `
			  AND (
			    gc.class_name ILIKE $3 ESCAPE '\'
			    OR gc.class_name_en ILIKE $3 ESCAPE '\'
			    OR gc.subject ILIKE $3 ESCAPE '\'
			  )
			ORDER BY gc.class_name ASC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "student":
		sqlQuery = `
			SELECT DISTINCT gc.id, gc.class_name, gc.class_name_en, COALESCE(gc.subject, ''), gc.academic_year
			FROM class_enrollments ce
			JOIN grades_classes gc ON gc.id = ce.class_id
			WHERE gc.school_id = $1
			  AND ce.student_user_id = $2
			  AND (
			    gc.class_name ILIKE $3 ESCAPE '\'
			    OR gc.class_name_en ILIKE $3 ESCAPE '\'
			    OR gc.subject ILIKE $3 ESCAPE '\'
			  )
			ORDER BY gc.class_name ASC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	default:
		return nil, nil
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search classes: %w", err)
	}
	defer rows.Close()

	targetTab := "classes"
	if user.Role == "student" {
		targetTab = "overview"
	}

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, nameZh, nameEn, subject, academicYear string
		if err := rows.Scan(&id, &nameZh, &nameEn, &subject, &academicYear); err != nil {
			return nil, fmt.Errorf("scan class search row: %w", err)
		}
		subtitle := academicYear
		if subject != "" {
			subtitle = subject + " · " + academicYear
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityClass,
			ID:         id,
			Title:      nameZh,
			TitleEn:    nameEn,
			Subtitle:   subtitle,
			SubtitleEn: subtitle,
			TargetTab:  targetTab,
			ClassID:    id,
		})
	}
	return items, rows.Err()
}

// publishedAssignmentVisibilityFilterSQL 统一学生端与家长端作业检索可见性口径：
// 过滤软删、草稿以及尚未到达定时发布时间（publish_at > NOW()）的作业，与 GetChildHub / GetUnifiedParentFeed / parentVisibleAssignmentFilterSQL 保持一致。
const publishedAssignmentVisibilityFilterSQL = `AND a.deleted_at IS NULL
			  AND a.status != 'draft'
			  AND (a.publish_at IS NULL OR a.publish_at <= NOW())`

func buildSearchAssignmentsSQL(role string, studentID string) string {
	switch role {
	case "admin":
		return `
			SELECT a.id, a.class_id, a.title_zh, a.title_en, a.description_zh,
			       gc.class_name, gc.class_name_en, '' AS child_student_id
			FROM assignments a
			JOIN grades_classes gc ON gc.id = a.class_id
			WHERE gc.school_id = $1
			  AND a.deleted_at IS NULL
			  AND (
			    a.title_zh ILIKE $2 ESCAPE '\'
			    OR a.title_en ILIKE $2 ESCAPE '\'
			    OR a.description_zh ILIKE $2 ESCAPE '\'
			    OR a.description_en ILIKE $2 ESCAPE '\'
			  )
			ORDER BY a.due_at DESC
			LIMIT $3`
	case "teacher":
		return `
			SELECT DISTINCT a.id, a.class_id, a.title_zh, a.title_en, a.description_zh,
			       gc.class_name, gc.class_name_en, '' AS child_student_id
			FROM assignments a
			JOIN grades_classes gc ON gc.id = a.class_id
			WHERE gc.school_id = $1
			  AND a.deleted_at IS NULL
			  AND (
			    a.teacher_user_id = $2
			    OR ` + TeacherClassAccessPredicate("gc", "$2", "$1", false) + `
			  )
			  AND (
			    a.title_zh ILIKE $3 ESCAPE '\'
			    OR a.title_en ILIKE $3 ESCAPE '\'
			    OR a.description_zh ILIKE $3 ESCAPE '\'
			    OR a.description_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY a.title_zh ASC
			LIMIT $4`
	case "student":
		return `
			SELECT DISTINCT a.id, a.class_id, a.title_zh, a.title_en, a.description_zh,
			       gc.class_name, gc.class_name_en, '' AS child_student_id
			FROM assignments a
			JOIN class_enrollments ce ON ce.class_id = a.class_id
			JOIN grades_classes gc ON gc.id = a.class_id
			WHERE gc.school_id = $1
			  AND ce.student_user_id = $2
			  ` + publishedAssignmentVisibilityFilterSQL + `
			  AND (a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? $2)
			  AND (
			    a.title_zh ILIKE $3 ESCAPE '\'
			    OR a.title_en ILIKE $3 ESCAPE '\'
			    OR a.description_zh ILIKE $3 ESCAPE '\'
			    OR a.description_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY a.title_zh ASC
			LIMIT $4`
	case "parent":
		childScopeClause := ""
		if strings.TrimSpace(studentID) != "" {
			childScopeClause = "\n\t\t\t  AND psl.student_user_id = $5"
		}
		return `
			SELECT DISTINCT ON (a.id) a.id, a.class_id, a.title_zh, a.title_en, a.description_zh,
			       gc.class_name, gc.class_name_en, psl.student_user_id
			FROM parent_student_links psl
			JOIN users stu ON stu.id = psl.student_user_id AND stu.school_id = $1
			JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			JOIN grades_classes gc ON gc.id = ce.class_id AND gc.school_id = $1
			JOIN assignments a ON a.class_id = gc.id
			WHERE psl.parent_user_id = $2` + childScopeClause + `
			  ` + publishedAssignmentVisibilityFilterSQL + `
			  AND (a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? psl.student_user_id)
			  AND (
			    a.title_zh ILIKE $3 ESCAPE '\'
			    OR a.title_en ILIKE $3 ESCAPE '\'
			    OR a.description_zh ILIKE $3 ESCAPE '\'
			    OR a.description_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY a.id, a.due_at DESC
			LIMIT $4`
	default:
		return ""
	}
}

func resolveAnnouncementSearchTargetTab(role string) string {
	switch role {
	case "student":
		return "overview"
	case "parent":
		return "timetable"
	default:
		return "admin"
	}
}

func (r *SearchRepository) searchAssignments(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
	studentID string,
) ([]SearchResultItem, error) {
	sqlQuery := buildSearchAssignmentsSQL(user.Role, studentID)
	if sqlQuery == "" {
		return nil, nil
	}
	var args []any
	switch user.Role {
	case "admin":
		args = []any{user.SchoolID, pattern, limit}
	case "teacher", "student":
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "parent":
		args = []any{user.SchoolID, user.ID, pattern, limit}
		if strings.TrimSpace(studentID) != "" {
			args = append(args, studentID)
		}
	default:
		return nil, nil
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search assignments: %w", err)
	}
	defer rows.Close()

	targetTab := "grading"
	if user.Role == "student" {
		targetTab = "homework"
	} else if user.Role == "parent" {
		targetTab = "overview"
	}

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, classID, titleZh, titleEn, descZh, className, classNameEn, childStudentID string
		if err := rows.Scan(&id, &classID, &titleZh, &titleEn, &descZh, &className, &classNameEn, &childStudentID); err != nil {
			return nil, fmt.Errorf("scan assignment search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType:     SearchEntityAssignment,
			ID:             id,
			Title:          titleZh,
			TitleEn:        titleEn,
			Subtitle:       className,
			SubtitleEn:     classNameEn,
			Snippet:        textutil.TruncateRunesAppendEllipsis(strings.Join(strings.Fields(descZh), " "), 80),
			TargetTab:      targetTab,
			ClassID:        classID,
			ChildStudentID: childStudentID,
		})
	}
	return items, rows.Err()
}

func (r *SearchRepository) searchAnnouncements(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
	studentID string,
) ([]SearchResultItem, error) {
	var (
		sqlQuery string
		args     []any
	)
	switch user.Role {
	case "admin":
		sqlQuery = `
			SELECT an.id, COALESCE(an.class_id, ''), an.title_zh, an.title_en, an.body_zh, an.priority
			FROM announcements an
			WHERE an.school_id = $1
			  AND an.deleted_at IS NULL
			  AND (
			    an.title_zh ILIKE $2 ESCAPE '\'
			    OR an.title_en ILIKE $2 ESCAPE '\'
			    OR an.body_zh ILIKE $2 ESCAPE '\'
			    OR an.body_en ILIKE $2 ESCAPE '\'
			  )
			ORDER BY an.published_at DESC
			LIMIT $3`
		args = []any{user.SchoolID, pattern, limit}
	case "teacher":
		sqlQuery = `
			SELECT an.id, COALESCE(an.class_id, ''), an.title_zh, an.title_en, an.body_zh, an.priority
			FROM announcements an
			WHERE an.school_id = $1
			  AND an.deleted_at IS NULL
			  AND (
			    an.author_user_id = $2
			    OR an.class_id IS NULL
			    OR ` + TeacherClassIDExistsPredicate("an.class_id", "$2", "$1", false) + `
			  )
			  AND (
			    an.title_zh ILIKE $3 ESCAPE '\'
			    OR an.title_en ILIKE $3 ESCAPE '\'
			    OR an.body_zh ILIKE $3 ESCAPE '\'
			    OR an.body_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY an.published_at DESC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "student":
		sqlQuery = `
			SELECT an.id, COALESCE(an.class_id, ''), an.title_zh, an.title_en, an.body_zh, an.priority
			FROM announcements an
			WHERE an.school_id = $1
			  AND an.deleted_at IS NULL
			  AND (an.scheduled_publish_at IS NULL OR an.scheduled_publish_at <= NOW())
			  AND an.audience IN ('all', 'students')
			  AND (
			    an.class_id IS NULL
			    OR EXISTS (
			      SELECT 1 FROM class_enrollments ce
			      JOIN grades_classes gc ON gc.id = ce.class_id
			      WHERE ce.class_id = an.class_id AND ce.student_user_id = $2 AND gc.school_id = $1
			    )
			  )
			  AND (
			    an.title_zh ILIKE $3 ESCAPE '\'
			    OR an.title_en ILIKE $3 ESCAPE '\'
			    OR an.body_zh ILIKE $3 ESCAPE '\'
			    OR an.body_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY an.published_at DESC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "parent":
		childScopeClause := ""
		args = []any{user.SchoolID, user.ID, pattern, limit}
		if studentID != "" {
			childScopeClause = " AND psl.student_user_id = $5"
			args = append(args, studentID)
		}
		sqlQuery = `
			SELECT an.id, COALESCE(an.class_id, ''), an.title_zh, an.title_en, an.body_zh, an.priority
			FROM announcements an
			WHERE an.school_id = $1
			  AND an.deleted_at IS NULL
			  AND (an.scheduled_publish_at IS NULL OR an.scheduled_publish_at <= NOW())
			  AND an.audience IN ('all', 'parents')
			  AND (
			    an.class_id IS NULL
			    OR EXISTS (
			      SELECT 1 FROM parent_student_links psl
			      JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			      JOIN grades_classes gc ON gc.id = ce.class_id
			      WHERE psl.parent_user_id = $2` + childScopeClause + ` AND ce.class_id = an.class_id AND gc.school_id = $1
			    )
			  )
			  AND (
			    an.title_zh ILIKE $3 ESCAPE '\'
			    OR an.title_en ILIKE $3 ESCAPE '\'
			    OR an.body_zh ILIKE $3 ESCAPE '\'
			    OR an.body_en ILIKE $3 ESCAPE '\'
			  )
			ORDER BY an.published_at DESC
			LIMIT $4`
	default:
		return nil, nil
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search announcements: %w", err)
	}
	defer rows.Close()

	targetTab := resolveAnnouncementSearchTargetTab(user.Role)

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, classID, titleZh, titleEn, bodyZh, priority string
		if err := rows.Scan(&id, &classID, &titleZh, &titleEn, &bodyZh, &priority); err != nil {
			return nil, fmt.Errorf("scan announcement search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityAnnouncement,
			ID:         id,
			Title:      titleZh,
			TitleEn:    titleEn,
			Subtitle:   priority,
			SubtitleEn: priority,
			Snippet:    textutil.TruncateRunesAppendEllipsis(strings.Join(strings.Fields(bodyZh), " "), 80),
			TargetTab:  targetTab,
			ClassID:    classID,
		})
	}
	return items, rows.Err()
}

func (r *SearchRepository) searchStudents(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
	studentID string,
) ([]SearchResultItem, error) {
	var (
		sqlQuery string
		args     []any
	)
	switch user.Role {
	case "admin":
		sqlQuery = `
			SELECT u.id, u.display_name, u.display_name_en, u.email,
			       COALESCE(gc.id, ''), COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, '')
			FROM users u
			LEFT JOIN class_enrollments ce ON ce.student_user_id = u.id
			LEFT JOIN grades_classes gc ON gc.id = ce.class_id AND gc.school_id = $1
			WHERE u.school_id = $1
			  AND u.role = 'student'
			  AND u.status = 'active'
			  AND (
			    u.display_name ILIKE $2 ESCAPE '\'
			    OR u.display_name_en ILIKE $2 ESCAPE '\'
			    OR u.email ILIKE $2 ESCAPE '\'
			  )
			ORDER BY u.display_name ASC
			LIMIT $3`
		args = []any{user.SchoolID, pattern, limit}
	case "teacher":
		sqlQuery = `
			SELECT DISTINCT ON (u.id) u.id, u.display_name, u.display_name_en, u.email,
			       gc.id, gc.class_name, gc.class_name_en
			FROM users u
			JOIN class_enrollments ce ON ce.student_user_id = u.id
			JOIN grades_classes gc ON gc.id = ce.class_id
			WHERE u.school_id = $1
			  AND u.role = 'student'
			  AND u.status = 'active'
			  AND ` + TeacherClassAccessPredicate("gc", "$2", "$1", false) + `
			  AND (
			    u.display_name ILIKE $3 ESCAPE '\'
			    OR u.display_name_en ILIKE $3 ESCAPE '\'
			    OR u.email ILIKE $3 ESCAPE '\'
			  )
			ORDER BY u.id, u.display_name ASC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "parent":
		childScopeClause := ""
		args = []any{user.SchoolID, user.ID, pattern, limit}
		if studentID != "" {
			childScopeClause = "\n\t\t\t  AND psl.student_user_id = $5"
			args = append(args, studentID)
		}
		sqlQuery = `
			SELECT DISTINCT ON (u.id) u.id, u.display_name, u.display_name_en, u.email,
			       COALESCE(gc.id, ''), COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, '')
			FROM parent_student_links psl
			JOIN users u ON u.id = psl.student_user_id AND u.school_id = $1 AND u.role = 'student'
			LEFT JOIN class_enrollments ce ON ce.student_user_id = u.id
			LEFT JOIN grades_classes gc ON gc.id = ce.class_id AND gc.school_id = $1
			WHERE psl.parent_user_id = $2` + childScopeClause + `
			  AND (
			    u.display_name ILIKE $3 ESCAPE '\'
			    OR u.display_name_en ILIKE $3 ESCAPE '\'
			    OR u.email ILIKE $3 ESCAPE '\'
			    OR gc.class_name ILIKE $3 ESCAPE '\'
			  )
			ORDER BY u.id, u.display_name ASC
			LIMIT $4`
	default:
		return nil, nil
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search students: %w", err)
	}
	defer rows.Close()

	targetTab := "classes"
	if user.Role == "parent" {
		targetTab = "overview"
	}

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, nameZh, nameEn, email, classID, className, classNameEn string
		if err := rows.Scan(&id, &nameZh, &nameEn, &email, &classID, &className, &classNameEn); err != nil {
			return nil, fmt.Errorf("scan student search row: %w", err)
		}
		subtitle := className
		subtitleEn := classNameEn
		if subtitle == "" {
			subtitle = email
			subtitleEn = email
		}
		childID := ""
		if user.Role == "parent" {
			childID = id
		}
		items = append(items, SearchResultItem{
			EntityType:     SearchEntityStudent,
			ID:             id,
			Title:          nameZh,
			TitleEn:        nameEn,
			Subtitle:       subtitle,
			SubtitleEn:     subtitleEn,
			TargetTab:      targetTab,
			ClassID:        classID,
			ChildStudentID: childID,
		})
	}
	return items, rows.Err()
}

func buildSearchTextbooksSQL(role string, scopedStudentID ...string) string {
	var (
		accessClause string
		patternParam string
		limitParam   string
	)
	hasChildScope := len(scopedStudentID) > 0 && strings.TrimSpace(scopedStudentID[0]) != ""
	switch role {
	case "admin":
		patternParam = "$2"
		limitParam = "$3"
	case "teacher":
		accessClause = `
		     AND (
		       td.uploader_user_id = $2
		       OR NULLIF(BTRIM(td.class_id), '') IS NULL
		       OR ` + TeacherClassIDExistsPredicate("td.class_id", "$2", "$1", false) + `
		     )`
		patternParam = "$3"
		limitParam = "$4"
	case "student":
		accessClause = `
		     AND (
		       td.uploader_user_id = $2
		       OR (NULLIF(BTRIM(td.class_id), '') IS NULL AND td.source_type <> 'courseware')
		       OR EXISTS (
		         SELECT 1 FROM class_enrollments ce
		         JOIN grades_classes gc ON gc.id = ce.class_id
		         WHERE ce.class_id = td.class_id AND ce.student_user_id = $2 AND gc.school_id = $1
		       )
		     )`
		patternParam = "$3"
		limitParam = "$4"
	case "parent":
		childScopePredicate := ""
		if hasChildScope {
			childScopePredicate = " AND psl.student_user_id = $5"
		}
		accessClause = `
		     AND (
		       td.uploader_user_id = $2
		       OR (NULLIF(BTRIM(td.class_id), '') IS NULL AND td.source_type <> 'courseware')
		       OR EXISTS (
		         SELECT 1 FROM parent_student_links psl
		         JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
		         JOIN grades_classes gc ON gc.id = ce.class_id
		         WHERE psl.parent_user_id = $2` + childScopePredicate + ` AND ce.class_id = td.class_id AND gc.school_id = $1
		       )
		     )`
		patternParam = "$3"
		limitParam = "$4"
	default:
		return ""
	}

	return fmt.Sprintf(`SELECT id, title_zh, title_en, subtitle_zh, subtitle_en, snippet
		 FROM (
		   SELECT tb.id,
		          tb.title_zh,
		          tb.title_en,
		          tb.subject_zh || ' · ' || tb.edition_name AS subtitle_zh,
		          tb.subject_en || ' · ' || tb.edition_name AS subtitle_en,
		          tb.curriculum_standard_zh AS snippet,
		          0 AS sort_bucket
		   FROM textbooks tb
		   WHERE (tb.school_id IS NULL OR tb.school_id = $1)
		     AND (
		       tb.title_zh ILIKE %[1]s ESCAPE '\'
		       OR tb.title_en ILIKE %[1]s ESCAPE '\'
		       OR tb.subject_zh ILIKE %[1]s ESCAPE '\'
		       OR tb.subject_en ILIKE %[1]s ESCAPE '\'
		       OR tb.edition_name ILIKE %[1]s ESCAPE '\'
		       OR tb.curriculum_standard_zh ILIKE %[1]s ESCAPE '\'
		     )
		   UNION ALL
		   SELECT td.id,
		          td.filename AS title_zh,
		          td.filename AS title_en,
		          CASE WHEN td.source_type = 'textbook' THEN '电子教材' ELSE '教学讲义' END AS subtitle_zh,
		          CASE WHEN td.source_type = 'textbook' THEN 'Textbook PDF' ELSE 'Courseware' END AS subtitle_en,
		          td.summary_text AS snippet,
		          1 AS sort_bucket
		   FROM textbook_documents td
		   WHERE td.school_id = $1
		     AND td.deleted_at IS NULL
		     AND COALESCE(td.r2_key, '') NOT LIKE 'builtin-textbooks/%%'%[3]s
		     AND (
		       td.filename ILIKE %[1]s ESCAPE '\'
		       OR td.summary_text ILIKE %[1]s ESCAPE '\'
		     )
		 ) combined
		 ORDER BY sort_bucket ASC, title_zh ASC
		 LIMIT %[2]s`, patternParam, limitParam, accessClause)
}

func (r *SearchRepository) searchTextbooks(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
	scopedStudentID ...string,
) ([]SearchResultItem, error) {
	if user == nil {
		return []SearchResultItem{}, nil
	}
	studentID := ""
	if len(scopedStudentID) > 0 {
		studentID = strings.TrimSpace(scopedStudentID[0])
	}
	sqlQuery := buildSearchTextbooksSQL(user.Role, studentID)
	if sqlQuery == "" {
		return []SearchResultItem{}, nil
	}
	args := []any{user.SchoolID, user.ID, pattern, limit}
	if user.Role == "admin" {
		args = []any{user.SchoolID, pattern, limit}
	} else if user.Role == "parent" && studentID != "" {
		args = []any{user.SchoolID, user.ID, pattern, limit, studentID}
	}

	// 同时支持内置教材目录（公共课标目录）与本校上传的讲义文档（按角色、课件类型与班级归属严格隔离，排除内置教材自动建档记录）。
	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search textbooks: %w", err)
	}
	defer rows.Close()

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, titleZh, titleEn, subZh, subEn, snippet string
		if err := rows.Scan(&id, &titleZh, &titleEn, &subZh, &subEn, &snippet); err != nil {
			return nil, fmt.Errorf("scan textbook search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityTextbook,
			ID:         id,
			Title:      titleZh,
			TitleEn:    titleEn,
			Subtitle:   subZh,
			SubtitleEn: subEn,
			Snippet:    textutil.TruncateRunesAppendEllipsis(strings.Join(strings.Fields(snippet), " "), 80),
			TargetTab:  "textbooks",
		})
	}
	return items, rows.Err()
}

func (r *SearchRepository) searchLessonPlans(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
) ([]SearchResultItem, error) {
	var (
		sqlQuery string
		args     []any
	)
	if user.Role == "admin" {
		sqlQuery = `
			SELECT lp.id, COALESCE(lp.class_id, ''), lp.topic, lp.subject, lp.notes
			FROM lesson_plans lp
			WHERE lp.school_id = $1
			  AND lp.deleted_at IS NULL
			  AND (
			    lp.topic ILIKE $2 ESCAPE '\'
			    OR lp.subject ILIKE $2 ESCAPE '\'
			    OR lp.notes ILIKE $2 ESCAPE '\'
			  )
			ORDER BY lp.updated_at DESC
			LIMIT $3`
		args = []any{user.SchoolID, pattern, limit}
	} else {
		sqlQuery = `
			SELECT lp.id, COALESCE(lp.class_id, ''), lp.topic, lp.subject, lp.notes
			FROM lesson_plans lp
			WHERE lp.school_id = $1
			  AND lp.deleted_at IS NULL
			  AND (
			    lp.teacher_user_id = $2
			    OR lp.visibility = 'school'
			    OR (
			      lp.visibility = 'class'
			      AND lp.class_id IS NOT NULL
			      AND EXISTS (
			        SELECT 1 FROM grades_classes gc
			        WHERE gc.id = lp.class_id
			          AND gc.school_id = $1
			          AND (
			            gc.homeroom_teacher_id = $2
			            OR EXISTS (
			              SELECT 1 FROM class_teachers ct
			              WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2
			            )
			          )
			      )
			    )
			  )
			  AND (
			    lp.topic ILIKE $3 ESCAPE '\'
			    OR lp.subject ILIKE $3 ESCAPE '\'
			    OR lp.notes ILIKE $3 ESCAPE '\'
			  )
			ORDER BY lp.updated_at DESC
			LIMIT $4`
		args = []any{user.SchoolID, user.ID, pattern, limit}
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search lesson_plans: %w", err)
	}
	defer rows.Close()

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, classID, topic, subject, notes string
		if err := rows.Scan(&id, &classID, &topic, &subject, &notes); err != nil {
			return nil, fmt.Errorf("scan lesson_plan search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityLessonPlan,
			ID:         id,
			Title:      topic,
			TitleEn:    topic,
			Subtitle:   subject,
			SubtitleEn: subject,
			Snippet:    textutil.TruncateRunesAppendEllipsis(strings.Join(strings.Fields(notes), " "), 80),
			TargetTab:  "lesson-prep",
			ClassID:    classID,
		})
	}
	return items, rows.Err()
}

func (r *SearchRepository) searchMistakes(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
) ([]SearchResultItem, error) {
	if user.Role != "student" {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT sm.id, COALESCE(sm.class_id, ''), sm.knowledge_point, sm.subject, sm.question_text
		 FROM student_mistakes sm
		 WHERE sm.school_id = $1
		   AND sm.student_user_id = $2
		   AND (
		     sm.knowledge_point ILIKE $3 ESCAPE '\'
		     OR sm.subject ILIKE $3 ESCAPE '\'
		     OR sm.question_text ILIKE $3 ESCAPE '\'
		     OR sm.notes ILIKE $3 ESCAPE '\'
		   )
		 ORDER BY sm.updated_at DESC
		 LIMIT $4`,
		user.SchoolID, user.ID, pattern, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("search student_mistakes: %w", err)
	}
	defer rows.Close()

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, classID, kp, subject, questionText string
		if err := rows.Scan(&id, &classID, &kp, &subject, &questionText); err != nil {
			return nil, fmt.Errorf("scan mistake search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityMistake,
			ID:         id,
			Title:      kp,
			TitleEn:    kp,
			Subtitle:   subject,
			SubtitleEn: subject,
			Snippet:    textutil.TruncateRunesAppendEllipsis(strings.Join(strings.Fields(questionText), " "), 80),
			TargetTab:  "mistakes",
			ClassID:    classID,
		})
	}
	return items, rows.Err()
}

func (r *SearchRepository) searchCourses(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
) ([]SearchResultItem, error) {
	if user.Role != "student" {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT sc.id, sc.class_id, sc.name_zh, sc.name_en, sc.code, gc.class_name, gc.class_name_en
		 FROM subjects_courses sc
		 JOIN class_enrollments ce ON ce.class_id = sc.class_id
		 JOIN grades_classes gc ON gc.id = sc.class_id AND gc.school_id = $1
		 WHERE sc.school_id = $1
		   AND ce.student_user_id = $2
		   AND (
		     sc.name_zh ILIKE $3 ESCAPE '\'
		     OR sc.name_en ILIKE $3 ESCAPE '\'
		     OR sc.code ILIKE $3 ESCAPE '\'
		   )
		 ORDER BY sc.name_zh ASC
		 LIMIT $4`,
		user.SchoolID, user.ID, pattern, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("search courses: %w", err)
	}
	defer rows.Close()

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var id, classID, nameZh, nameEn, code, className, classNameEn string
		if err := rows.Scan(&id, &classID, &nameZh, &nameEn, &code, &className, &classNameEn); err != nil {
			return nil, fmt.Errorf("scan course search row: %w", err)
		}
		items = append(items, SearchResultItem{
			EntityType: SearchEntityCourse,
			ID:         id,
			Title:      nameZh,
			TitleEn:    nameEn,
			Subtitle:   className + " · " + code,
			SubtitleEn: classNameEn + " · " + code,
			TargetTab:  "overview",
			ClassID:    classID,
		})
	}
	return items, rows.Err()
}

func buildSearchClassQASQL(role string, scopedStudentID string) string {
	switch role {
	case "admin":
		return `
			SELECT c.id, COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE '' END),
			       c.target_type, c.body, c.is_pinned, c.is_resolved, c.author_role,
			       COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, '')
			FROM class_comments c
			LEFT JOIN grades_classes gc ON gc.id = COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE NULL END)
			WHERE c.school_id = $1
			  AND c.deleted_at IS NULL
			  AND c.visibility = 'public'
			  AND c.target_type IN ('class_qa', 'assignment')
			  AND c.body ILIKE $2 ESCAPE '\'
			ORDER BY c.is_pinned DESC, c.is_resolved DESC, c.created_at DESC
			LIMIT $3`
	case "teacher":
		return `
			SELECT DISTINCT c.id, gc.id,
			       c.target_type, c.body, c.is_pinned, c.is_resolved, c.author_role,
			       gc.class_name, gc.class_name_en, c.created_at
			FROM class_comments c
			JOIN grades_classes gc ON gc.id = COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE NULL END)
			WHERE c.school_id = $1
			  AND c.deleted_at IS NULL
			  AND c.visibility = 'public'
			  AND c.target_type IN ('class_qa', 'assignment')
			  AND ` + TeacherClassAccessPredicate("gc", "$2", "$1", false) + `
			  AND c.body ILIKE $3 ESCAPE '\'
			ORDER BY c.is_pinned DESC, c.is_resolved DESC, c.created_at DESC
			LIMIT $4`
	case "student":
		return `
			SELECT DISTINCT c.id, gc.id,
			       c.target_type, c.body, c.is_pinned, c.is_resolved, c.author_role,
			       gc.class_name, gc.class_name_en, c.created_at
			FROM class_comments c
			JOIN grades_classes gc ON gc.id = COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE NULL END)
			JOIN class_enrollments ce ON ce.class_id = gc.id AND ce.student_user_id = $2
			LEFT JOIN assignments a ON c.target_type = 'assignment' AND a.id = c.target_id
			WHERE c.school_id = $1
			  AND gc.school_id = $1
			  AND c.deleted_at IS NULL
			  AND c.visibility = 'public'
			  AND c.target_type IN ('class_qa', 'assignment')
			  AND (
			    c.target_type = 'class_qa'
			    OR (
			      c.target_type = 'assignment'
			      AND a.id IS NOT NULL
			      ` + publishedAssignmentVisibilityFilterSQL + `
			      AND (a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? $2)
			    )
			  )
			  AND c.body ILIKE $3 ESCAPE '\'
			ORDER BY c.is_pinned DESC, c.is_resolved DESC, c.created_at DESC
			LIMIT $4`
	case "parent":
		if strings.TrimSpace(scopedStudentID) != "" {
			return `
				SELECT DISTINCT c.id, gc.id,
				       c.target_type, c.body, c.is_pinned, c.is_resolved, c.author_role,
				       gc.class_name, gc.class_name_en, c.created_at
				FROM class_comments c
				JOIN grades_classes gc ON gc.id = COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE NULL END)
				JOIN class_enrollments ce ON ce.class_id = gc.id AND ce.student_user_id = $3
				JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id AND psl.parent_user_id = $2
				LEFT JOIN assignments a ON c.target_type = 'assignment' AND a.id = c.target_id
				WHERE c.school_id = $1
				  AND gc.school_id = $1
				  AND c.deleted_at IS NULL
				  AND c.visibility = 'public'
				  AND c.target_type IN ('class_qa', 'assignment')
				  AND (
				    c.target_type = 'class_qa'
				    OR (
				      c.target_type = 'assignment'
				      AND a.id IS NOT NULL
				      ` + publishedAssignmentVisibilityFilterSQL + `
				      AND (a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? psl.student_user_id)
				    )
				  )
				  AND c.body ILIKE $4 ESCAPE '\'
				ORDER BY c.is_pinned DESC, c.is_resolved DESC, c.created_at DESC
				LIMIT $5`
		}
		return `
				SELECT DISTINCT c.id, gc.id,
				       c.target_type, c.body, c.is_pinned, c.is_resolved, c.author_role,
				       gc.class_name, gc.class_name_en, c.created_at
				FROM class_comments c
				JOIN grades_classes gc ON gc.id = COALESCE(c.class_id, CASE WHEN c.target_type = 'class_qa' THEN c.target_id ELSE NULL END)
				JOIN class_enrollments ce ON ce.class_id = gc.id
				JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id AND psl.parent_user_id = $2
				LEFT JOIN assignments a ON c.target_type = 'assignment' AND a.id = c.target_id
				WHERE c.school_id = $1
				  AND gc.school_id = $1
				  AND c.deleted_at IS NULL
				  AND c.visibility = 'public'
				  AND c.target_type IN ('class_qa', 'assignment')
				  AND (
				    c.target_type = 'class_qa'
				    OR (
				      c.target_type = 'assignment'
				      AND a.id IS NOT NULL
				      ` + publishedAssignmentVisibilityFilterSQL + `
				      AND (a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? psl.student_user_id)
				    )
				  )
				  AND c.body ILIKE $3 ESCAPE '\'
				ORDER BY c.is_pinned DESC, c.is_resolved DESC, c.created_at DESC
				LIMIT $4`
	default:
		return ""
	}
}

func (r *SearchRepository) searchClassQA(
	ctx context.Context,
	user *auth.AuthUser,
	pattern string,
	limit int,
	scopedStudentID string,
) ([]SearchResultItem, error) {
	sqlQuery := buildSearchClassQASQL(user.Role, scopedStudentID)
	if sqlQuery == "" {
		return nil, nil
	}
	var (
		args      []any
		targetTab = "overview"
	)
	switch user.Role {
	case "admin":
		targetTab = "classes"
		args = []any{user.SchoolID, pattern, limit}
	case "teacher":
		targetTab = "classes"
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "student":
		targetTab = "overview"
		args = []any{user.SchoolID, user.ID, pattern, limit}
	case "parent":
		targetTab = "overview"
		if strings.TrimSpace(scopedStudentID) != "" {
			args = []any{user.SchoolID, user.ID, scopedStudentID, pattern, limit}
		} else {
			args = []any{user.SchoolID, user.ID, pattern, limit}
		}
	default:
		return nil, nil
	}

	rows, err := r.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search class_qa: %w", err)
	}
	defer rows.Close()

	items := make([]SearchResultItem, 0)
	for rows.Next() {
		var (
			id, classID, targetType, body, authorRole, className, classNameEn string
			isPinned, isResolved                                              bool
			createdAt                                                         time.Time
		)
		if user.Role == "admin" {
			if err := rows.Scan(&id, &classID, &targetType, &body, &isPinned, &isResolved, &authorRole, &className, &classNameEn); err != nil {
				return nil, fmt.Errorf("scan class_qa search row: %w", err)
			}
		} else {
			if err := rows.Scan(&id, &classID, &targetType, &body, &isPinned, &isResolved, &authorRole, &className, &classNameEn, &createdAt); err != nil {
				return nil, fmt.Errorf("scan class_qa search row: %w", err)
			}
		}
		cleanBody := strings.Join(strings.Fields(strings.TrimSpace(body)), " ")
		title := textutil.TruncateRunesAppendEllipsis(cleanBody, 48)
		subZh := className
		subEn := classNameEn
		if isPinned {
			subZh = strings.TrimSpace(subZh + " · 置顶精华")
			subEn = strings.TrimSpace(subEn + " · Pinned Essence")
		} else if isResolved {
			subZh = strings.TrimSpace(subZh + " · 已解答")
			subEn = strings.TrimSpace(subEn + " · Resolved")
		} else {
			subZh = strings.TrimSpace(subZh + " · 班级答疑")
			subEn = strings.TrimSpace(subEn + " · Class Q&A")
		}
		meta := map[string]string{
			"targetType": targetType,
			"authorRole": authorRole,
		}
		if isPinned {
			meta["isPinned"] = "true"
		}
		if isResolved {
			meta["isResolved"] = "true"
		}
		items = append(items, SearchResultItem{
			EntityType:     SearchEntityClassQA,
			ID:             id,
			Title:          title,
			TitleEn:        title,
			Subtitle:       subZh,
			SubtitleEn:     subEn,
			Snippet:        textutil.TruncateRunesAppendEllipsis(cleanBody, 80),
			TargetTab:      targetTab,
			ClassID:        classID,
			ChildStudentID: scopedStudentID,
			Meta:           meta,
		})
	}
	return items, rows.Err()
}
