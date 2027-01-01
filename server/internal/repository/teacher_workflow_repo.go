package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type TeacherWorkflowRepository struct {
	pool *pgxpool.Pool
}

func NewTeacherWorkflowRepository(pool *pgxpool.Pool) *TeacherWorkflowRepository {
	return &TeacherWorkflowRepository{pool: pool}
}

func (r *TeacherWorkflowRepository) Pool() *pgxpool.Pool {
	return r.pool
}

// ==================== School Question Bank ====================

type SchoolQuestionItem struct {
	ID                 string   `json:"id"`
	SchoolID           string   `json:"schoolId"`
	CreatorUserID      string   `json:"creatorUserId"`
	CreatorName        string   `json:"creatorName,omitempty"`
	SubjectCode        string   `json:"subjectCode"`
	GradeLevel         *int     `json:"gradeLevel"`
	QuestionType       string   `json:"questionType"`
	Difficulty         string   `json:"difficulty"`
	Prompt             string   `json:"prompt"`
	Options            []string `json:"options"`
	AnswerKey          string   `json:"answerKey"`
	Explanation        string   `json:"explanation"`
	KnowledgePoints    []string `json:"knowledgePoints"`
	SourceAssignmentID *string  `json:"sourceAssignmentId,omitempty"`
	UsageCount         int      `json:"usageCount"`
	CreatedAt          string   `json:"createdAt"`
	UpdatedAt          string   `json:"updatedAt"`
}

type SchoolQuestionFilter struct {
	SubjectCode    string
	Difficulty     string
	QuestionType   string
	KnowledgePoint string
	Q              string
}

func scanSchoolQuestion(row pgx.Row) (*SchoolQuestionItem, error) {
	var (
		item             SchoolQuestionItem
		optJSON, kpJSON  string
		ca, ua           time.Time
		creatorName      *string
	)
	if err := row.Scan(
		&item.ID, &item.SchoolID, &item.CreatorUserID, &creatorName,
		&item.SubjectCode, &item.GradeLevel, &item.QuestionType, &item.Difficulty,
		&item.Prompt, &optJSON, &item.AnswerKey, &item.Explanation, &kpJSON,
		&item.SourceAssignmentID, &item.UsageCount, &ca, &ua,
	); err != nil {
		return nil, err
	}
	if creatorName != nil {
		item.CreatorName = *creatorName
	}
	item.Options = make([]string, 0)
	_ = json.Unmarshal([]byte(optJSON), &item.Options)
	item.KnowledgePoints = make([]string, 0)
	_ = json.Unmarshal([]byte(kpJSON), &item.KnowledgePoints)
	item.CreatedAt = FormatISO(ca)
	item.UpdatedAt = FormatISO(ua)
	return &item, nil
}

func (r *TeacherWorkflowRepository) ListSchoolQuestions(ctx context.Context, schoolID string, f SchoolQuestionFilter) ([]SchoolQuestionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conds := []string{"sq.school_id = $1"}
	args := []any{schoolID}
	argIdx := 2
	if s := strings.TrimSpace(f.SubjectCode); s != "" && s != "all" {
		conds = append(conds, fmt.Sprintf("sq.subject_code = $%d", argIdx))
		args = append(args, s)
		argIdx++
	}
	if d := strings.TrimSpace(f.Difficulty); d != "" && d != "all" {
		conds = append(conds, fmt.Sprintf("sq.difficulty = $%d", argIdx))
		args = append(args, d)
		argIdx++
	}
	if qt := strings.TrimSpace(f.QuestionType); qt != "" && qt != "all" {
		conds = append(conds, fmt.Sprintf("sq.question_type = $%d", argIdx))
		args = append(args, qt)
		argIdx++
	}
	if kp := strings.TrimSpace(f.KnowledgePoint); kp != "" {
		conds = append(conds, fmt.Sprintf("sq.knowledge_points_json ILIKE $%d", argIdx))
		args = append(args, "%"+kp+"%")
		argIdx++
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		conds = append(conds, fmt.Sprintf("(sq.prompt ILIKE $%d OR sq.explanation ILIKE $%d OR sq.knowledge_points_json ILIKE $%d)", argIdx, argIdx, argIdx))
		args = append(args, "%"+q+"%")
		argIdx++
	}
	query := fmt.Sprintf(`
		SELECT sq.id, sq.school_id, sq.creator_user_id, u.display_name,
		       sq.subject_code, sq.grade_level, sq.question_type, sq.difficulty,
		       sq.prompt, sq.options_json, sq.answer_key, sq.explanation, sq.knowledge_points_json,
		       sq.source_assignment_id, sq.usage_count, sq.created_at, sq.updated_at
		FROM school_questions sq
		LEFT JOIN users u ON u.id = sq.creator_user_id
		WHERE %s
		ORDER BY sq.updated_at DESC
		LIMIT 200`, strings.Join(conds, " AND "))

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list school questions")
	}
	defer rows.Close()

	out := make([]SchoolQuestionItem, 0)
	for rows.Next() {
		item, err := scanSchoolQuestion(rows)
		if err == nil {
			out = append(out, *item)
		}
	}
	return out, nil
}

func (r *TeacherWorkflowRepository) GetSchoolQuestionByID(ctx context.Context, id string) (*SchoolQuestionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	item, err := scanSchoolQuestion(r.pool.QueryRow(
		ctx,
		`SELECT sq.id, sq.school_id, sq.creator_user_id, u.display_name,
		        sq.subject_code, sq.grade_level, sq.question_type, sq.difficulty,
		        sq.prompt, sq.options_json, sq.answer_key, sq.explanation, sq.knowledge_points_json,
		        sq.source_assignment_id, sq.usage_count, sq.created_at, sq.updated_at
		 FROM school_questions sq
		 LEFT JOIN users u ON u.id = sq.creator_user_id
		 WHERE sq.id = $1 LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Question not found")
		}
		return nil, apierror.Internal("Failed to load school question")
	}
	return item, nil
}

// ==================== Teacher Comment Templates ====================

type TeacherCommentTemplateItem struct {
	ID            string `json:"id"`
	TeacherUserID string `json:"teacherUserId"`
	SchoolID      string `json:"schoolId"`
	Category      string `json:"category"`
	Content       string `json:"content"`
	IsPinned      bool   `json:"isPinned"`
	UsageCount    int    `json:"usageCount"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

func scanCommentTemplate(row pgx.Row) (*TeacherCommentTemplateItem, error) {
	var (
		item      TeacherCommentTemplateItem
		pinnedInt int
		ca, ua    time.Time
	)
	if err := row.Scan(
		&item.ID, &item.TeacherUserID, &item.SchoolID, &item.Category,
		&item.Content, &pinnedInt, &item.UsageCount, &ca, &ua,
	); err != nil {
		return nil, err
	}
	item.IsPinned = pinnedInt == 1
	item.CreatedAt = FormatISO(ca)
	item.UpdatedAt = FormatISO(ua)
	return &item, nil
}

func (r *TeacherWorkflowRepository) ListCommentTemplates(ctx context.Context, teacherID string) ([]TeacherCommentTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, teacher_user_id, school_id, category, content, is_pinned, usage_count, created_at, updated_at
		 FROM teacher_comment_templates
		 WHERE teacher_user_id = $1
		 ORDER BY is_pinned DESC, usage_count DESC, updated_at DESC
		 LIMIT 100`,
		teacherID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list comment templates")
	}
	defer rows.Close()

	out := make([]TeacherCommentTemplateItem, 0)
	for rows.Next() {
		item, err := scanCommentTemplate(rows)
		if err == nil {
			out = append(out, *item)
		}
	}
	return out, nil
}

func (r *TeacherWorkflowRepository) GetCommentTemplateByID(ctx context.Context, id string) (*TeacherCommentTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	item, err := scanCommentTemplate(r.pool.QueryRow(
		ctx,
		`SELECT id, teacher_user_id, school_id, category, content, is_pinned, usage_count, created_at, updated_at
		 FROM teacher_comment_templates WHERE id = $1 LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Comment template not found")
		}
		return nil, apierror.Internal("Failed to load comment template")
	}
	return item, nil
}

// ==================== Class Gradebook Weights ====================

type ClassGradebookWeightRecord struct {
	ClassID               string             `json:"classId"`
	Configured            bool               `json:"configured"`
	Weights               map[string]float64 `json:"weights"`
	MissingCategoryPolicy string             `json:"missingCategoryPolicy"`
	DropLowestRules       map[string]int     `json:"dropLowestRules"`
	UpdatedAt             *string            `json:"updatedAt,omitempty"`
}

func (r *TeacherWorkflowRepository) GetClassGradebookWeights(ctx context.Context, classID string) (*ClassGradebookWeightRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var weightsJSON, policy, dropLowestJSON string
	var updatedAt time.Time
	err := r.pool.QueryRow(
		ctx,
		`SELECT weights_json, missing_category_policy, COALESCE(drop_lowest_rules_json, '{}'), updated_at FROM class_gradebook_weights WHERE class_id = $1 LIMIT 1`,
		classID,
	).Scan(&weightsJSON, &policy, &dropLowestJSON, &updatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return &ClassGradebookWeightRecord{
				ClassID:               classID,
				Configured:            false,
				Weights:               map[string]float64{"homework": 40, "quiz": 20, "midterm": 20, "final": 20, "participation": 0},
				MissingCategoryPolicy: "normalize",
				DropLowestRules:       map[string]int{},
			}, nil
		}
		return nil, apierror.Internal("Failed to load class gradebook weights")
	}
	parsed := make(map[string]float64)
	_ = json.Unmarshal([]byte(weightsJSON), &parsed)
	parsedDrop := make(map[string]int)
	if strings.TrimSpace(dropLowestJSON) != "" {
		_ = json.Unmarshal([]byte(dropLowestJSON), &parsedDrop)
	}
	ts := FormatISO(updatedAt)
	return &ClassGradebookWeightRecord{
		ClassID:               classID,
		Configured:            true,
		Weights:               parsed,
		MissingCategoryPolicy: policy,
		DropLowestRules:       parsedDrop,
		UpdatedAt:             &ts,
	}, nil
}

func (r *TeacherWorkflowRepository) UpsertClassGradebookWeights(
	ctx context.Context,
	classID, schoolID, updatedBy string,
	weights map[string]float64,
	policy string,
	dropLowestRules map[string]int,
) (*ClassGradebookWeightRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if dropLowestRules == nil {
		dropLowestRules = map[string]int{}
	}
	b, _ := json.Marshal(weights)
	dropBytes, _ := json.Marshal(dropLowestRules)
	now := time.Now().UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO class_gradebook_weights (class_id, school_id, weights_json, missing_category_policy, drop_lowest_rules_json, updated_by, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
		 ON CONFLICT (class_id) DO UPDATE SET
		   weights_json = EXCLUDED.weights_json,
		   missing_category_policy = EXCLUDED.missing_category_policy,
		   drop_lowest_rules_json = EXCLUDED.drop_lowest_rules_json,
		   updated_by = EXCLUDED.updated_by,
		   updated_at = EXCLUDED.updated_at`,
		classID, schoolID, string(b), policy, string(dropBytes), updatedBy, now,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to save class gradebook weights")
	}
	ts := FormatISO(now)
	return &ClassGradebookWeightRecord{
		ClassID:               classID,
		Configured:            true,
		Weights:               weights,
		MissingCategoryPolicy: policy,
		DropLowestRules:       dropLowestRules,
		UpdatedAt:             &ts,
	}, nil
}

// ==================== Student 360 Profile Queries ====================

func (r *TeacherWorkflowRepository) IsStudentEnrolledInClass(ctx context.Context, classID, studentID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var id string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2 LIMIT 1`,
		classID, studentID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// ==================== 多档位量规模板库（个人 & 校本共享） ====================

type RubricLevel struct {
	Label       string  `json:"label"`
	Points      float64 `json:"points"`
	Description string  `json:"description"`
}

type RubricItem struct {
	Criterion   string        `json:"criterion"`
	MaxPoints   float64       `json:"maxPoints"`
	Description string        `json:"description"`
	Levels      []RubricLevel `json:"levels,omitempty"`
}

type RubricTemplateItem struct {
	ID                 string       `json:"id"`
	SchoolID           string       `json:"schoolId"`
	CreatorUserID      string       `json:"creatorUserId"`
	CreatorName        string       `json:"creatorName,omitempty"`
	Scope              string       `json:"scope"` // "personal" | "school"
	SubjectCode        string       `json:"subjectCode"`
	GradeLevel         *int         `json:"gradeLevel"`
	Title              string       `json:"title"`
	Description        string       `json:"description"`
	Items              []RubricItem `json:"items"`
	TotalPoints        int          `json:"totalPoints"`
	SourceAssignmentID *string      `json:"sourceAssignmentId,omitempty"`
	UsageCount         int          `json:"usageCount"`
	CreatedAt          string       `json:"createdAt"`
	UpdatedAt          string       `json:"updatedAt"`
}

type RubricTemplateFilter struct {
	Scope       string // "all" | "personal" | "school"
	SubjectCode string
	Q           string
}

func scanRubricTemplate(row pgx.Row) (*RubricTemplateItem, error) {
	var (
		item        RubricTemplateItem
		itemsJSON   string
		ca, ua      time.Time
		creatorName *string
	)
	if err := row.Scan(
		&item.ID, &item.SchoolID, &item.CreatorUserID, &creatorName,
		&item.Scope, &item.SubjectCode, &item.GradeLevel,
		&item.Title, &item.Description, &itemsJSON, &item.TotalPoints,
		&item.SourceAssignmentID, &item.UsageCount, &ca, &ua,
	); err != nil {
		return nil, err
	}
	if creatorName != nil {
		item.CreatorName = *creatorName
	}
	item.Items = make([]RubricItem, 0)
	_ = json.Unmarshal([]byte(itemsJSON), &item.Items)
	if item.Items == nil {
		item.Items = make([]RubricItem, 0)
	}
	item.CreatedAt = FormatISO(ca)
	item.UpdatedAt = FormatISO(ua)
	return &item, nil
}

func (r *TeacherWorkflowRepository) ListRubricTemplates(ctx context.Context, schoolID, userID string, f RubricTemplateFilter) ([]RubricTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conds := []string{"rt.school_id = $1"}
	args := []any{schoolID}
	argIdx := 2

	scope := strings.ToLower(strings.TrimSpace(f.Scope))
	switch scope {
	case "personal":
		conds = append(conds, fmt.Sprintf("(rt.scope = 'personal' AND rt.creator_user_id = $%d)", argIdx))
		args = append(args, userID)
		argIdx++
	case "school":
		conds = append(conds, "rt.scope = 'school'")
	default:
		conds = append(conds, fmt.Sprintf("(rt.scope = 'school' OR (rt.scope = 'personal' AND rt.creator_user_id = $%d))", argIdx))
		args = append(args, userID)
		argIdx++
	}

	if s := strings.TrimSpace(f.SubjectCode); s != "" && s != "all" {
		conds = append(conds, fmt.Sprintf("rt.subject_code = $%d", argIdx))
		args = append(args, s)
		argIdx++
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		conds = append(conds, fmt.Sprintf("(rt.title ILIKE $%d OR rt.description ILIKE $%d OR rt.items_json ILIKE $%d)", argIdx, argIdx, argIdx))
		args = append(args, "%"+q+"%")
		argIdx++
	}

	query := fmt.Sprintf(`
		SELECT rt.id, rt.school_id, rt.creator_user_id, u.display_name,
		       rt.scope, rt.subject_code, rt.grade_level,
		       rt.title, rt.description, rt.items_json, rt.total_points,
		       rt.source_assignment_id, rt.usage_count, rt.created_at, rt.updated_at
		FROM rubric_templates rt
		LEFT JOIN users u ON u.id = rt.creator_user_id
		WHERE %s
		ORDER BY rt.usage_count DESC, rt.updated_at DESC
		LIMIT 200`, strings.Join(conds, " AND "))

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("获取量规模板列表失败")
	}
	defer rows.Close()

	out := make([]RubricTemplateItem, 0)
	for rows.Next() {
		item, err := scanRubricTemplate(rows)
		if err == nil {
			out = append(out, *item)
		}
	}
	return out, nil
}

func (r *TeacherWorkflowRepository) GetRubricTemplateByID(ctx context.Context, id string) (*RubricTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	item, err := scanRubricTemplate(r.pool.QueryRow(
		ctx,
		`SELECT rt.id, rt.school_id, rt.creator_user_id, u.display_name,
		        rt.scope, rt.subject_code, rt.grade_level,
		        rt.title, rt.description, rt.items_json, rt.total_points,
		        rt.source_assignment_id, rt.usage_count, rt.created_at, rt.updated_at
		 FROM rubric_templates rt
		 LEFT JOIN users u ON u.id = rt.creator_user_id
		 WHERE rt.id = $1 LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "量规模板不存在")
		}
		return nil, apierror.Internal("获取量规模板失败")
	}
	return item, nil
}

// ==================== 家校沟通快捷回复模板库（个人 & 校本共享） ====================

type TeacherMessageTemplateItem struct {
	ID            string `json:"id"`
	SchoolID      string `json:"schoolId"`
	CreatorUserID string `json:"creatorUserId"`
	CreatorName   string `json:"creatorName,omitempty"`
	Scope         string `json:"scope"` // "personal" | "school"
	Category      string `json:"category"`
	Title         string `json:"title"`
	Content       string `json:"content"`
	IsPinned      bool   `json:"isPinned"`
	UsageCount    int    `json:"usageCount"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type TeacherMessageTemplateFilter struct {
	Scope    string // "all" | "personal" | "school"
	Category string
	Q        string
}

func scanMessageTemplate(row pgx.Row) (*TeacherMessageTemplateItem, error) {
	var (
		item        TeacherMessageTemplateItem
		pinnedInt   int
		ca, ua      time.Time
		creatorName *string
	)
	if err := row.Scan(
		&item.ID, &item.SchoolID, &item.CreatorUserID, &creatorName,
		&item.Scope, &item.Category, &item.Title, &item.Content,
		&pinnedInt, &item.UsageCount, &ca, &ua,
	); err != nil {
		return nil, err
	}
	if creatorName != nil {
		item.CreatorName = *creatorName
	}
	item.IsPinned = pinnedInt == 1
	item.CreatedAt = FormatISO(ca)
	item.UpdatedAt = FormatISO(ua)
	return &item, nil
}

func (r *TeacherWorkflowRepository) ListMessageTemplates(ctx context.Context, schoolID, userID string, f TeacherMessageTemplateFilter) ([]TeacherMessageTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conds := []string{"mt.school_id = $1"}
	args := []any{schoolID}
	argIdx := 2

	scope := strings.ToLower(strings.TrimSpace(f.Scope))
	switch scope {
	case "personal":
		conds = append(conds, fmt.Sprintf("(mt.scope = 'personal' AND mt.creator_user_id = $%d)", argIdx))
		args = append(args, userID)
		argIdx++
	case "school":
		conds = append(conds, "mt.scope = 'school'")
	default:
		conds = append(conds, fmt.Sprintf("(mt.scope = 'school' OR (mt.scope = 'personal' AND mt.creator_user_id = $%d))", argIdx))
		args = append(args, userID)
		argIdx++
	}

	if cat := strings.ToLower(strings.TrimSpace(f.Category)); cat != "" && cat != "all" {
		conds = append(conds, fmt.Sprintf("mt.category = $%d", argIdx))
		args = append(args, cat)
		argIdx++
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		conds = append(conds, fmt.Sprintf("(mt.title ILIKE $%d OR mt.content ILIKE $%d)", argIdx, argIdx))
		args = append(args, "%"+q+"%")
		argIdx++
	}

	query := fmt.Sprintf(`
		SELECT mt.id, mt.school_id, mt.creator_user_id, u.display_name,
		       mt.scope, mt.category, mt.title, mt.content,
		       mt.is_pinned, mt.usage_count, mt.created_at, mt.updated_at
		FROM teacher_message_templates mt
		LEFT JOIN users u ON u.id = mt.creator_user_id
		WHERE %s
		ORDER BY mt.is_pinned DESC, mt.usage_count DESC, mt.updated_at DESC
		LIMIT 200`, strings.Join(conds, " AND "))

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("获取家校沟通模板列表失败")
	}
	defer rows.Close()

	out := make([]TeacherMessageTemplateItem, 0)
	for rows.Next() {
		item, err := scanMessageTemplate(rows)
		if err == nil {
			out = append(out, *item)
		}
	}
	return out, nil
}

func (r *TeacherWorkflowRepository) GetMessageTemplateByID(ctx context.Context, id string) (*TeacherMessageTemplateItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	item, err := scanMessageTemplate(r.pool.QueryRow(
		ctx,
		`SELECT mt.id, mt.school_id, mt.creator_user_id, u.display_name,
		        mt.scope, mt.category, mt.title, mt.content,
		        mt.is_pinned, mt.usage_count, mt.created_at, mt.updated_at
		 FROM teacher_message_templates mt
		 LEFT JOIN users u ON u.id = mt.creator_user_id
		 WHERE mt.id = $1 LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "家校沟通模板不存在")
		}
		return nil, apierror.Internal("获取家校沟通模板失败")
	}
	return item, nil
}


