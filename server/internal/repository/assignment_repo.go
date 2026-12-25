package repository

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type AssignmentRepository struct {
	pool *pgxpool.Pool
}

func NewAssignmentRepository(pool *pgxpool.Pool) *AssignmentRepository {
	return &AssignmentRepository{pool: pool}
}

func (r *AssignmentRepository) Pool() *pgxpool.Pool {
	return r.pool
}

// ==================== Lesson Plans ====================

type LessonPlanLayerContent struct {
	Objectives        []string `json:"objectives"`
	TeachingFlowNotes string   `json:"teachingFlowNotes"`
}

type LessonPlanLayeredData struct {
	Basic     *LessonPlanLayerContent `json:"basic,omitempty"`
	Standard  *LessonPlanLayerContent `json:"standard,omitempty"`
	Challenge *LessonPlanLayerContent `json:"challenge,omitempty"`
}

type LessonPlanItem struct {
	ID                      string                 `json:"id"`
	SchoolID                string                 `json:"schoolId"`
	ClassID                 *string                `json:"classId"`
	TeacherUserID           string                 `json:"teacherUserId"`
	Stage                   string                 `json:"stage"`
	GradeLevel              int                    `json:"gradeLevel"`
	Subject                 string                 `json:"subject"`
	Topic                   string                 `json:"topic"`
	DurationMinutes         int                    `json:"durationMinutes"`
	Objectives              []string               `json:"objectives"`
	KeyPoints               []string               `json:"keyPoints"`
	DifficultPoints         []string               `json:"difficultPoints"`
	TeachingFlow            []map[string]any       `json:"teachingFlow"`
	DifferentiatedExercises []map[string]any       `json:"differentiatedExercises"`
	LayeredPlan             *LessonPlanLayeredData `json:"layeredPlan,omitempty"`
	AttachmentKeys          []string               `json:"attachmentKeys"`
	Notes                   string                 `json:"notes"`
	TextbookID              *string                `json:"textbookId"`
	ChapterID               *string                `json:"chapterId"`
	AIProvider              *string                `json:"aiProvider"`
	AIModel                 *string                `json:"aiModel"`
	CreatedAt               string                 `json:"createdAt"`
	UpdatedAt               string                 `json:"updatedAt"`
}

func scanLessonPlan(row pgx.Row) (*LessonPlanItem, error) {
	var (
		lp                                               LessonPlanItem
		objJSON, kpJSON, dpJSON, tfJSON, deJSON, attJSON string
		layeredJSON                                      *string
		ca, ua                                           time.Time
	)
	if err := row.Scan(
		&lp.ID, &lp.SchoolID, &lp.ClassID, &lp.TeacherUserID, &lp.Stage, &lp.GradeLevel,
		&lp.Subject, &lp.Topic, &lp.DurationMinutes,
		&objJSON, &kpJSON, &dpJSON, &tfJSON, &deJSON, &layeredJSON, &attJSON,
		&lp.Notes, &lp.TextbookID, &lp.ChapterID, &lp.AIProvider, &lp.AIModel, &ca, &ua,
	); err != nil {
		return nil, err
	}
	lp.Objectives = make([]string, 0)
	_ = json.Unmarshal([]byte(objJSON), &lp.Objectives)
	lp.KeyPoints = make([]string, 0)
	_ = json.Unmarshal([]byte(kpJSON), &lp.KeyPoints)
	lp.DifficultPoints = make([]string, 0)
	_ = json.Unmarshal([]byte(dpJSON), &lp.DifficultPoints)
	lp.TeachingFlow = make([]map[string]any, 0)
	_ = json.Unmarshal([]byte(tfJSON), &lp.TeachingFlow)
	lp.DifferentiatedExercises = make([]map[string]any, 0)
	_ = json.Unmarshal([]byte(deJSON), &lp.DifferentiatedExercises)
	if layeredJSON != nil && *layeredJSON != "" {
		var parsed LessonPlanLayeredData
		if err := json.Unmarshal([]byte(*layeredJSON), &parsed); err == nil {
			lp.LayeredPlan = &parsed
		}
	}
	lp.AttachmentKeys = make([]string, 0)
	_ = json.Unmarshal([]byte(attJSON), &lp.AttachmentKeys)
	lp.CreatedAt = FormatISO(ca)
	lp.UpdatedAt = FormatISO(ua)
	return &lp, nil
}

func (r *AssignmentRepository) ListLessonPlans(ctx context.Context, user *auth.AuthUser, classID string) ([]LessonPlanItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rows pgx.Rows
		err  error
	)
	base := `
		SELECT id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic,
		       duration_minutes, objectives_json, key_points_json, difficult_points_json,
		       teaching_flow_json, differentiated_exercises_json, layered_plan_json, attachment_keys_json,
		       notes, textbook_id, chapter_id, ai_provider, ai_model, created_at, updated_at
		FROM lesson_plans
	`
	if user.Role == "admin" {
		if classID != "" {
			rows, err = r.pool.Query(ctx, base+` WHERE school_id = $1 AND class_id = $2 ORDER BY updated_at DESC LIMIT 80`, user.SchoolID, classID)
		} else {
			rows, err = r.pool.Query(ctx, base+` WHERE school_id = $1 ORDER BY updated_at DESC LIMIT 80`, user.SchoolID)
		}
	} else {
		if classID != "" {
			rows, err = r.pool.Query(ctx, base+` WHERE teacher_user_id = $1 AND class_id = $2 ORDER BY updated_at DESC LIMIT 80`, user.ID, classID)
		} else {
			rows, err = r.pool.Query(ctx, base+` WHERE teacher_user_id = $1 ORDER BY updated_at DESC LIMIT 80`, user.ID)
		}
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list lesson plans")
	}
	defer rows.Close()
	items := make([]LessonPlanItem, 0)
	for rows.Next() {
		lp, err := scanLessonPlan(rows)
		if err == nil {
			items = append(items, *lp)
		}
	}
	return items, nil
}

func (r *AssignmentRepository) GetLessonPlanByID(ctx context.Context, id string) (*LessonPlanItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	lp, err := scanLessonPlan(r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic,
		        duration_minutes, objectives_json, key_points_json, difficult_points_json,
		        teaching_flow_json, differentiated_exercises_json, layered_plan_json, attachment_keys_json,
		        notes, textbook_id, chapter_id, ai_provider, ai_model, created_at, updated_at
		 FROM lesson_plans WHERE id = $1 LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Lesson plan not found")
		}
		return nil, apierror.Internal("Failed to load lesson plan")
	}
	return lp, nil
}

// ==================== Assignments & Submissions ====================

type AssignmentRecord struct {
	ID                      string
	CourseID                string
	ClassID                 string
	TeacherUserID           string
	TitleZh                 string
	TitleEn                 string
	DescriptionZh           string
	DescriptionEn           string
	AttachmentKey           *string
	DueAt                   time.Time
	PublishAt               *time.Time
	MaxScore                int
	Status                  string
	AssignmentType          string
	QuestionsJSON           string
	RubricJSON              string
	TextbookID              *string
	ChapterID               *string
	KnowledgePtsJSON        string
	TimeLimitMinutes        *int
	TargetStudentIDsJSON    string
	TargetGroupIDsJSON      string
	LatePolicy              string
	LateWindowMinutes       int
	LateDeductPercent       int
	AutoRemindBeforeMinutes *int
	AutoRemindedAt          *time.Time
	CreatedAt               time.Time
}

func (r *AssignmentRepository) GetAssignmentByID(ctx context.Context, id string) (*AssignmentRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var a AssignmentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en,
		        attachment_key, due_at, publish_at, max_score, status, assignment_type,
		        questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json,
		        time_limit_minutes,
		        target_student_ids_json, target_group_ids_json, late_policy,
		        late_window_minutes, late_deduct_percent, auto_remind_before_minutes, auto_reminded_at,
		        created_at
		 FROM assignments WHERE id = $1 LIMIT 1`,
		id,
	).Scan(
		&a.ID, &a.CourseID, &a.ClassID, &a.TeacherUserID, &a.TitleZh, &a.TitleEn,
		&a.DescriptionZh, &a.DescriptionEn, &a.AttachmentKey, &a.DueAt, &a.PublishAt,
		&a.MaxScore, &a.Status, &a.AssignmentType, &a.QuestionsJSON, &a.RubricJSON,
		&a.TextbookID, &a.ChapterID, &a.KnowledgePtsJSON, &a.TimeLimitMinutes,
		&a.TargetStudentIDsJSON, &a.TargetGroupIDsJSON, &a.LatePolicy,
		&a.LateWindowMinutes, &a.LateDeductPercent, &a.AutoRemindBeforeMinutes, &a.AutoRemindedAt,
		&a.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Assignment not found")
		}
		return nil, apierror.Internal("Failed to load assignment")
	}
	return &a, nil
}

func (r *AssignmentRepository) EnsureCourseForClass(ctx context.Context, classID, teacherID, schoolID string) (string, error) {
	var courseID string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id FROM subjects_courses WHERE class_id = $1 ORDER BY created_at ASC LIMIT 1`,
		classID,
	).Scan(&courseID)
	if err == nil && courseID != "" {
		return courseID, nil
	}
	var subj, stage string
	_ = r.pool.QueryRow(ctx, `SELECT subject, stage FROM grades_classes WHERE id = $1 LIMIT 1`, classID).Scan(&subj, &stage)
	if subj == "" {
		subj = "综合课程"
	}
	if stage != "elementary" && stage != "middle" && stage != "high" {
		stage = "middle"
	}
	courseID = auth.NewID("crs", 10)
	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $6, $7, NOW())`,
		courseID, schoolID, classID, teacherID, "AUTO-"+courseID[4:8], subj, stage,
	)
	if err != nil {
		return "", apierror.Internal("Failed to ensure default course for class")
	}
	return courseID, nil
}
