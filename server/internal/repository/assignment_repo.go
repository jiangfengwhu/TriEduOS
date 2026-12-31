package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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
	TeacherName             string                 `json:"teacherName,omitempty"`
	TeacherNameEn           string                 `json:"teacherNameEn,omitempty"`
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
	Visibility              string                 `json:"visibility"`
	SourcePlanID            *string                `json:"sourcePlanId,omitempty"`
	ScheduledDate           *string                `json:"scheduledDate,omitempty"`
	PacingWeek              *int                   `json:"pacingWeek,omitempty"`
	PacingStatus            string                 `json:"pacingStatus"`
	CreatedAt               string                 `json:"createdAt"`
	UpdatedAt               string                 `json:"updatedAt"`
}

const lessonPlanSelectBase = `
	SELECT lp.id, lp.school_id, lp.class_id, lp.teacher_user_id,
	       COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
	       lp.stage, lp.grade_level, lp.subject, lp.topic,
	       lp.duration_minutes, lp.objectives_json, lp.key_points_json, lp.difficult_points_json,
	       lp.teaching_flow_json, lp.differentiated_exercises_json, lp.layered_plan_json, lp.attachment_keys_json,
	       lp.notes, lp.textbook_id, lp.chapter_id, lp.ai_provider, lp.ai_model,
	       COALESCE(lp.visibility, 'private'), lp.source_plan_id, lp.scheduled_date, lp.pacing_week, COALESCE(lp.pacing_status, 'planned'),
	       lp.created_at, lp.updated_at
	FROM lesson_plans lp
	LEFT JOIN users u ON u.id = lp.teacher_user_id
`

func scanLessonPlan(row pgx.Row) (*LessonPlanItem, error) {
	var (
		lp                                               LessonPlanItem
		objJSON, kpJSON, dpJSON, tfJSON, deJSON, attJSON string
		layeredJSON                                      *string
		scheduledDate                                    *time.Time
		ca, ua                                           time.Time
	)
	if err := row.Scan(
		&lp.ID, &lp.SchoolID, &lp.ClassID, &lp.TeacherUserID,
		&lp.TeacherName, &lp.TeacherNameEn,
		&lp.Stage, &lp.GradeLevel,
		&lp.Subject, &lp.Topic, &lp.DurationMinutes,
		&objJSON, &kpJSON, &dpJSON, &tfJSON, &deJSON, &layeredJSON, &attJSON,
		&lp.Notes, &lp.TextbookID, &lp.ChapterID, &lp.AIProvider, &lp.AIModel,
		&lp.Visibility, &lp.SourcePlanID, &scheduledDate, &lp.PacingWeek, &lp.PacingStatus,
		&ca, &ua,
	); err != nil {
		return nil, err
	}
	if lp.Visibility == "" {
		lp.Visibility = "private"
	}
	if lp.PacingStatus == "" {
		lp.PacingStatus = "planned"
	}
	if scheduledDate != nil {
		formatted := scheduledDate.Format("2006-01-02")
		lp.ScheduledDate = &formatted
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

func (r *AssignmentRepository) ListLessonPlans(ctx context.Context, user *auth.AuthUser, classID string, scope string) ([]LessonPlanItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	normalizedScope := strings.ToLower(strings.TrimSpace(scope))
	if normalizedScope == "" {
		normalizedScope = "mine"
	}
	classID = strings.TrimSpace(classID)

	var (
		rows pgx.Rows
		err  error
	)

	const classCollaboratorCond = `
		EXISTS (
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
	`

	switch normalizedScope {
	case "school":
		rows, err = r.pool.Query(
			ctx,
			lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.visibility = 'school' AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
			user.SchoolID,
		)
	case "class":
		if user.Role == "admin" {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id = $2 AND lp.visibility IN ('class', 'school') AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id IS NOT NULL AND lp.visibility IN ('class', 'school') AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID,
				)
			}
		} else {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id = $3 AND lp.visibility IN ('class', 'school') AND lp.deleted_at IS NULL AND `+classCollaboratorCond+` ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id IS NOT NULL AND lp.visibility IN ('class', 'school') AND lp.deleted_at IS NULL AND `+classCollaboratorCond+` ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID,
				)
			}
		}
	case "all":
		if user.Role == "admin" {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id = $2 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID,
				)
			}
		} else {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id = $3 AND lp.deleted_at IS NULL AND (lp.teacher_user_id = $2 OR lp.visibility = 'school' OR (lp.visibility = 'class' AND lp.class_id IS NOT NULL AND `+classCollaboratorCond+`)) ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.deleted_at IS NULL AND (lp.teacher_user_id = $2 OR lp.visibility = 'school' OR (lp.visibility = 'class' AND lp.class_id IS NOT NULL AND `+classCollaboratorCond+`)) ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID,
				)
			}
		}
	default: // "mine"
		if user.Role == "admin" {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.class_id = $2 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID,
				)
			}
		} else {
			if classID != "" {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.teacher_user_id = $2 AND lp.class_id = $3 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID, classID,
				)
			} else {
				rows, err = r.pool.Query(
					ctx,
					lessonPlanSelectBase+` WHERE lp.school_id = $1 AND lp.teacher_user_id = $2 AND lp.deleted_at IS NULL ORDER BY lp.updated_at DESC LIMIT 80`,
					user.SchoolID, user.ID,
				)
			}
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
		lessonPlanSelectBase+` WHERE lp.id = $1 AND lp.deleted_at IS NULL LIMIT 1`,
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

type LessonPlanPacingPlanSummary struct {
	ID            string  `json:"id"`
	Topic         string  `json:"topic"`
	TeacherUserID string  `json:"teacherUserId"`
	TeacherName   string  `json:"teacherName"`
	Visibility    string  `json:"visibility"`
	ScheduledDate *string `json:"scheduledDate,omitempty"`
	PacingWeek    *int    `json:"pacingWeek,omitempty"`
	PacingStatus  string  `json:"pacingStatus"`
	UpdatedAt     string  `json:"updatedAt"`
}

type LessonPlanPacingChapterItem struct {
	ChapterID       string                        `json:"chapterId"`
	ParentID        *string                       `json:"parentId"`
	NodeType        string                        `json:"nodeType"`
	SortOrder       int                           `json:"sortOrder"`
	Code            string                        `json:"code"`
	TitleZh         string                        `json:"titleZh"`
	TitleEn         string                        `json:"titleEn"`
	LessonPlanCount int                           `json:"lessonPlanCount"`
	AssignmentCount int                           `json:"assignmentCount"`
	PrimaryPlanID   *string                       `json:"primaryPlanId,omitempty"`
	ScheduledDate   *string                       `json:"scheduledDate,omitempty"`
	PacingWeek      *int                          `json:"pacingWeek,omitempty"`
	PacingStatus    string                        `json:"pacingStatus"`
	LessonPlans     []LessonPlanPacingPlanSummary `json:"lessonPlans"`
}

type LessonPlanPacingSummary struct {
	TotalChapters    int `json:"totalChapters"`
	PlannedCount     int `json:"plannedCount"`
	ReadyCount       int `json:"readyCount"`
	TaughtCount      int `json:"taughtCount"`
	TotalLessonPlans int `json:"totalLessonPlans"`
	TotalAssignments int `json:"totalAssignments"`
}

type LessonPlanPacingResult struct {
	TextbookID string                        `json:"textbookId"`
	ClassID    string                        `json:"classId"`
	Summary    LessonPlanPacingSummary       `json:"summary"`
	Chapters   []LessonPlanPacingChapterItem `json:"chapters"`
}

func (r *AssignmentRepository) GetLessonPlanPacing(
	ctx context.Context,
	schoolID string,
	classID string,
	textbookID string,
) (*LessonPlanPacingResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	chapterRows, err := r.pool.Query(
		ctx,
		`SELECT id, parent_id, node_type, sort_order, code, title_zh, title_en
		 FROM textbook_chapters
		 WHERE textbook_id = $1
		 ORDER BY sort_order ASC, id ASC`,
		textbookID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load textbook chapters for pacing")
	}
	defer chapterRows.Close()

	chapters := make([]LessonPlanPacingChapterItem, 0)
	chapterIdx := make(map[string]int)
	for chapterRows.Next() {
		var item LessonPlanPacingChapterItem
		if err := chapterRows.Scan(
			&item.ChapterID, &item.ParentID, &item.NodeType, &item.SortOrder,
			&item.Code, &item.TitleZh, &item.TitleEn,
		); err != nil {
			continue
		}
		item.PacingStatus = "planned"
		item.LessonPlans = make([]LessonPlanPacingPlanSummary, 0)
		chapterIdx[item.ChapterID] = len(chapters)
		chapters = append(chapters, item)
	}

	var (
		lpRows pgx.Rows
	)
	if classID != "" {
		lpRows, err = r.pool.Query(
			ctx,
			`SELECT lp.id, lp.chapter_id, lp.topic, lp.teacher_user_id, COALESCE(u.display_name, ''),
			        COALESCE(lp.visibility, 'private'), lp.scheduled_date, lp.pacing_week,
			        COALESCE(lp.pacing_status, 'planned'), lp.updated_at
			 FROM lesson_plans lp
			 LEFT JOIN users u ON u.id = lp.teacher_user_id
			 WHERE lp.school_id = $1
			   AND lp.textbook_id = $2
			   AND lp.class_id = $3
			   AND lp.chapter_id IS NOT NULL
			   AND lp.deleted_at IS NULL
			 ORDER BY lp.updated_at DESC`,
			schoolID, textbookID, classID,
		)
	} else {
		lpRows, err = r.pool.Query(
			ctx,
			`SELECT lp.id, lp.chapter_id, lp.topic, lp.teacher_user_id, COALESCE(u.display_name, ''),
			        COALESCE(lp.visibility, 'private'), lp.scheduled_date, lp.pacing_week,
			        COALESCE(lp.pacing_status, 'planned'), lp.updated_at
			 FROM lesson_plans lp
			 LEFT JOIN users u ON u.id = lp.teacher_user_id
			 WHERE lp.school_id = $1
			   AND lp.textbook_id = $2
			   AND lp.chapter_id IS NOT NULL
			   AND lp.deleted_at IS NULL
			 ORDER BY lp.updated_at DESC`,
			schoolID, textbookID,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load lesson plans for pacing")
	}
	defer lpRows.Close()

	totalLessonPlans := 0
	for lpRows.Next() {
		var (
			id, chID, topic, teacherID, teacherName, vis, status string
			sched                                                *time.Time
			week                                                 *int
			ua                                                   time.Time
		)
		if err := lpRows.Scan(&id, &chID, &topic, &teacherID, &teacherName, &vis, &sched, &week, &status, &ua); err != nil {
			continue
		}
		idx, ok := chapterIdx[chID]
		if !ok {
			continue
		}
		var schedStr *string
		if sched != nil {
			s := sched.Format("2006-01-02")
			schedStr = &s
		}
		if status == "" {
			status = "planned"
		}
		summary := LessonPlanPacingPlanSummary{
			ID:            id,
			Topic:         topic,
			TeacherUserID: teacherID,
			TeacherName:   teacherName,
			Visibility:    vis,
			ScheduledDate: schedStr,
			PacingWeek:    week,
			PacingStatus:  status,
			UpdatedAt:     FormatISO(ua),
		}
		chapters[idx].LessonPlans = append(chapters[idx].LessonPlans, summary)
		chapters[idx].LessonPlanCount++
		totalLessonPlans++
		if chapters[idx].PrimaryPlanID == nil {
			planID := id
			chapters[idx].PrimaryPlanID = &planID
			chapters[idx].ScheduledDate = schedStr
			chapters[idx].PacingWeek = week
			chapters[idx].PacingStatus = status
		}
	}

	var asgRows pgx.Rows
	if classID != "" {
		asgRows, err = r.pool.Query(
			ctx,
			`SELECT a.chapter_id, COUNT(*)
			 FROM assignments a
			 JOIN grades_classes gc ON gc.id = a.class_id
			 WHERE gc.school_id = $1
			   AND a.textbook_id = $2
			   AND a.class_id = $3
			   AND a.chapter_id IS NOT NULL
			   AND a.deleted_at IS NULL
			 GROUP BY a.chapter_id`,
			schoolID, textbookID, classID,
		)
	} else {
		asgRows, err = r.pool.Query(
			ctx,
			`SELECT a.chapter_id, COUNT(*)
			 FROM assignments a
			 JOIN grades_classes gc ON gc.id = a.class_id
			 WHERE gc.school_id = $1
			   AND a.textbook_id = $2
			   AND a.chapter_id IS NOT NULL
			   AND a.deleted_at IS NULL
			 GROUP BY a.chapter_id`,
			schoolID, textbookID,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to aggregate assignments for pacing")
	}
	defer asgRows.Close()

	totalAssignments := 0
	for asgRows.Next() {
		var (
			chID  string
			count int
		)
		if err := asgRows.Scan(&chID, &count); err != nil {
			continue
		}
		if idx, ok := chapterIdx[chID]; ok {
			chapters[idx].AssignmentCount = count
			totalAssignments += count
		}
	}

	hasChildren := make(map[string]bool)
	for _, ch := range chapters {
		if ch.ParentID != nil && *ch.ParentID != "" {
			hasChildren[*ch.ParentID] = true
		}
	}

	summary := LessonPlanPacingSummary{
		TotalLessonPlans: totalLessonPlans,
		TotalAssignments: totalAssignments,
	}
	for _, ch := range chapters {
		if ch.NodeType == "unit" && hasChildren[ch.ChapterID] {
			continue
		}
		summary.TotalChapters++
		switch ch.PacingStatus {
		case "taught":
			summary.TaughtCount++
		case "ready":
			summary.ReadyCount++
		default:
			summary.PlannedCount++
		}
	}

	return &LessonPlanPacingResult{
		TextbookID: textbookID,
		ClassID:    classID,
		Summary:    summary,
		Chapters:   chapters,
	}, nil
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
	AnswerReleasePolicy     string
	AnswersReleasedAt       *time.Time
	ShuffleQuestions        bool
	ShuffleOptions          bool
	TimeLimitGraceSeconds   int
	MultiSelectScoring      string
	GradeReleasePolicy      string
	GradesReleasedAt        *time.Time
	AllowComments           bool
	CreatedAt               time.Time
}

const assignmentSelectColumns = `id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en,
	attachment_key, due_at, publish_at, max_score, status, assignment_type,
	questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json,
	time_limit_minutes,
	target_student_ids_json, target_group_ids_json, late_policy,
	late_window_minutes, late_deduct_percent, auto_remind_before_minutes, auto_reminded_at,
	answer_release_policy, answers_released_at, shuffle_questions, shuffle_options,
	time_limit_grace_seconds, multi_select_scoring,
	COALESCE(grade_release_policy, 'immediate'), grades_released_at,
	COALESCE(allow_comments, TRUE),
	created_at`

func scanAssignmentRecord(row pgx.Row) (AssignmentRecord, error) {
	var a AssignmentRecord
	err := row.Scan(
		&a.ID, &a.CourseID, &a.ClassID, &a.TeacherUserID, &a.TitleZh, &a.TitleEn,
		&a.DescriptionZh, &a.DescriptionEn, &a.AttachmentKey, &a.DueAt, &a.PublishAt,
		&a.MaxScore, &a.Status, &a.AssignmentType, &a.QuestionsJSON, &a.RubricJSON,
		&a.TextbookID, &a.ChapterID, &a.KnowledgePtsJSON, &a.TimeLimitMinutes,
		&a.TargetStudentIDsJSON, &a.TargetGroupIDsJSON, &a.LatePolicy,
		&a.LateWindowMinutes, &a.LateDeductPercent, &a.AutoRemindBeforeMinutes, &a.AutoRemindedAt,
		&a.AnswerReleasePolicy, &a.AnswersReleasedAt, &a.ShuffleQuestions, &a.ShuffleOptions,
		&a.TimeLimitGraceSeconds, &a.MultiSelectScoring,
		&a.GradeReleasePolicy, &a.GradesReleasedAt,
		&a.AllowComments,
		&a.CreatedAt,
	)
	return a, err
}

func (r *AssignmentRepository) GetAssignmentByID(ctx context.Context, id string) (*AssignmentRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	a, err := scanAssignmentRecord(r.pool.QueryRow(
		ctx,
		`SELECT `+assignmentSelectColumns+`
		 FROM assignments WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
		id,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Assignment not found")
		}
		return nil, apierror.Internal("Failed to load assignment")
	}
	return &a, nil
}

// CreateAssignmentRow holds the column values for a single row in a batch assignment insert.
type CreateAssignmentRow struct {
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
	AnswerReleasePolicy     string
	ShuffleQuestions        bool
	ShuffleOptions          bool
	TimeLimitGraceSeconds   int
	MultiSelectScoring      string
	GradeReleasePolicy      string
	AllowComments           bool
	CreatedAt               time.Time
}

// BatchInsertAssignmentsTx inserts all rows within a single multi-row INSERT ... RETURNING
// statement on tx and returns the created AssignmentRecord slice in the exact input order.
func (r *AssignmentRepository) BatchInsertAssignmentsTx(ctx context.Context, tx pgx.Tx, rows []CreateAssignmentRow) ([]AssignmentRecord, error) {
	if len(rows) == 0 {
		return []AssignmentRecord{}, nil
	}
	if tx == nil {
		return nil, apierror.Internal("Failed to create assignment")
	}

	const colsPerRow = 34
	var sb strings.Builder
	sb.WriteString(`INSERT INTO assignments (
		id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en,
		attachment_key, due_at, publish_at, max_score, status, assignment_type,
		questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json,
		time_limit_minutes,
		target_student_ids_json, target_group_ids_json, late_policy,
		late_window_minutes, late_deduct_percent, auto_remind_before_minutes,
		answer_release_policy, shuffle_questions, shuffle_options,
		time_limit_grace_seconds, multi_select_scoring, grade_release_policy,
		allow_comments, created_at
	) VALUES `)

	args := make([]any, 0, len(rows)*colsPerRow)
	for i, row := range rows {
		if i > 0 {
			sb.WriteString(", ")
		}
		base := i * colsPerRow
		sb.WriteByte('(')
		for j := 1; j <= colsPerRow; j++ {
			if j > 1 {
				sb.WriteString(", ")
			}
			sb.WriteByte('$')
			sb.WriteString(strconv.Itoa(base + j))
		}
		sb.WriteByte(')')
		args = append(args,
			row.ID, row.CourseID, row.ClassID, row.TeacherUserID, row.TitleZh, row.TitleEn, row.DescriptionZh, row.DescriptionEn,
			row.AttachmentKey, row.DueAt, row.PublishAt, row.MaxScore, row.Status, row.AssignmentType,
			row.QuestionsJSON, row.RubricJSON, row.TextbookID, row.ChapterID, row.KnowledgePtsJSON,
			row.TimeLimitMinutes,
			row.TargetStudentIDsJSON, row.TargetGroupIDsJSON, row.LatePolicy,
			row.LateWindowMinutes, row.LateDeductPercent, row.AutoRemindBeforeMinutes,
			row.AnswerReleasePolicy, row.ShuffleQuestions, row.ShuffleOptions,
			row.TimeLimitGraceSeconds, row.MultiSelectScoring, row.GradeReleasePolicy,
			row.AllowComments, row.CreatedAt,
		)
	}
	sb.WriteString(" RETURNING ")
	sb.WriteString(assignmentSelectColumns)

	pgRows, err := tx.Query(ctx, sb.String(), args...)
	if err != nil {
		return nil, apierror.Internal("Failed to create assignment")
	}
	defer pgRows.Close()

	recByID := make(map[string]AssignmentRecord, len(rows))
	for pgRows.Next() {
		rec, scanErr := scanAssignmentRecord(pgRows)
		if scanErr != nil {
			return nil, apierror.Internal("Failed to create assignment")
		}
		recByID[rec.ID] = rec
	}
	if err := pgRows.Err(); err != nil {
		return nil, apierror.Internal("Failed to create assignment")
	}

	result := make([]AssignmentRecord, 0, len(rows))
	for _, row := range rows {
		rec, ok := recByID[row.ID]
		if !ok {
			return nil, apierror.Internal("Failed to create assignment")
		}
		result = append(result, rec)
	}
	return result, nil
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

// EnsureCoursesForClasses batch-fetches existing courses for all given classIDs and
// batch-inserts default courses only for classes that do not yet have one.
// When tx is non-nil all queries run inside tx; otherwise they run on r.pool.
func (r *AssignmentRepository) EnsureCoursesForClasses(ctx context.Context, tx pgx.Tx, classIDs []string, teacherID, schoolID string) (map[string]string, error) {
	uniqueIDs := make([]string, 0, len(classIDs))
	seen := make(map[string]struct{}, len(classIDs))
	for _, cid := range classIDs {
		cid = strings.TrimSpace(cid)
		if cid == "" {
			continue
		}
		if _, ok := seen[cid]; !ok {
			seen[cid] = struct{}{}
			uniqueIDs = append(uniqueIDs, cid)
		}
	}
	courseByClass := make(map[string]string, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return courseByClass, nil
	}

	type queryExecer interface {
		Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
		Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	}
	var db queryExecer
	if tx != nil {
		db = tx
	} else {
		if err := RequirePool(r.pool); err != nil {
			return nil, err
		}
		db = r.pool
	}

	rows, err := db.Query(
		ctx,
		`SELECT DISTINCT ON (class_id) class_id, id
		 FROM subjects_courses
		 WHERE class_id = ANY($1::text[])
		 ORDER BY class_id, created_at ASC`,
		uniqueIDs,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to ensure default course for class")
	}
	for rows.Next() {
		var cid, courseID string
		if scanErr := rows.Scan(&cid, &courseID); scanErr != nil {
			rows.Close()
			return nil, apierror.Internal("Failed to ensure default course for class")
		}
		if courseID != "" {
			courseByClass[cid] = courseID
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, apierror.Internal("Failed to ensure default course for class")
	}
	rows.Close()

	missingIDs := make([]string, 0)
	for _, cid := range uniqueIDs {
		if courseByClass[cid] == "" {
			missingIDs = append(missingIDs, cid)
		}
	}
	if len(missingIDs) == 0 {
		return courseByClass, nil
	}

	subjByClass := make(map[string]string, len(missingIDs))
	stageByClass := make(map[string]string, len(missingIDs))
	clsRows, err := db.Query(
		ctx,
		`SELECT id, COALESCE(subject, ''), COALESCE(stage, '')
		 FROM grades_classes
		 WHERE id = ANY($1::text[])`,
		missingIDs,
	)
	if err == nil {
		for clsRows.Next() {
			var cid, subj, stage string
			if clsRows.Scan(&cid, &subj, &stage) == nil {
				subjByClass[cid] = subj
				stageByClass[cid] = stage
			}
		}
		clsRows.Close()
	}

	ids := make([]string, 0, len(missingIDs))
	classIDArr := make([]string, 0, len(missingIDs))
	codes := make([]string, 0, len(missingIDs))
	names := make([]string, 0, len(missingIDs))
	stages := make([]string, 0, len(missingIDs))
	for _, cid := range missingIDs {
		subj := subjByClass[cid]
		if subj == "" {
			subj = "综合课程"
		}
		stage := stageByClass[cid]
		if stage != "elementary" && stage != "middle" && stage != "high" {
			stage = "middle"
		}
		courseID := auth.NewID("crs", 10)
		courseByClass[cid] = courseID
		ids = append(ids, courseID)
		classIDArr = append(classIDArr, cid)
		codes = append(codes, "AUTO-"+courseID[4:8])
		names = append(names, subj)
		stages = append(stages, stage)
	}

	_, err = db.Exec(
		ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage, created_at)
		 SELECT t.id, $1, t.class_id, $2, t.code, t.name, t.name, t.stage, NOW()
		 FROM UNNEST($3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
		      AS t(id, class_id, code, name, stage)`,
		schoolID, teacherID, ids, classIDArr, codes, names, stages,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to ensure default course for class")
	}
	return courseByClass, nil
}

// ==================== Auto-Remind Transactional Batch Operations ====================

// AutoRemindCandidate represents a published assignment eligible for upcoming deadline auto-reminder.
type AutoRemindCandidate struct {
	ID                   string
	ClassID              string
	SchoolID             string
	TitleZh              string
	TitleEn              string
	TargetStudentIDsJSON string
}

// StudentDisplayName stores bilingual display names for a student user.
type StudentDisplayName struct {
	Zh string
	En string
}

// AutoRemindTx defines the transactional batch operations used by AssignmentService.RunAutoRemindOnce.
type AutoRemindTx interface {
	LockAutoRemindCandidates(ctx context.Context, limit int) ([]AutoRemindCandidate, error)
	ListEnrolledStudentsByClassIDs(ctx context.Context, classIDs []string) (map[string][]string, error)
	ListSubmittedStudentsByAssignmentIDs(ctx context.Context, assignmentIDs []string) (map[string]map[string]struct{}, error)
	ListStudentDisplayNames(ctx context.Context, studentIDs []string) (map[string]StudentDisplayName, error)
	ListParentLinksByStudentIDs(ctx context.Context, studentIDs []string) (map[string][]string, error)
	DispatchNotifications(ctx context.Context, items []NotificationInput) error
	MarkAssignmentsAutoReminded(ctx context.Context, assignmentIDs []string) (int64, error)
}

type pgAutoRemindTx struct {
	tx pgx.Tx
}

// RunAutoRemindTx executes fn inside a PostgreSQL transaction. If fn returns an error or panics,
// the transaction is rolled back so row locks are released and auto_reminded_at remains unset.
func (r *AssignmentRepository) RunAutoRemindTx(ctx context.Context, fn func(tx AutoRemindTx) error) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			rbCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = tx.Rollback(rbCtx)
		}
	}()

	if err := fn(&pgAutoRemindTx{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	committed = true
	return nil
}

func (t *pgAutoRemindTx) LockAutoRemindCandidates(ctx context.Context, limit int) ([]AutoRemindCandidate, error) {
	if limit <= 0 {
		limit = 25
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT a.id, a.class_id, gc.school_id, a.title_zh, a.title_en, a.target_student_ids_json
		 FROM assignments a
		 JOIN grades_classes gc ON gc.id = a.class_id
		 WHERE a.deleted_at IS NULL
		   AND a.status = 'published'
		   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
		   AND a.auto_remind_before_minutes IS NOT NULL
		   AND a.auto_remind_before_minutes > 0
		   AND a.auto_reminded_at IS NULL
		   AND a.due_at > NOW()
		   AND a.due_at <= NOW() + (a.auto_remind_before_minutes * INTERVAL '1 minute')
		 ORDER BY a.due_at ASC
		 LIMIT $1
		 FOR UPDATE OF a SKIP LOCKED`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	candidates := make([]AutoRemindCandidate, 0)
	for rows.Next() {
		var c AutoRemindCandidate
		if err := rows.Scan(&c.ID, &c.ClassID, &c.SchoolID, &c.TitleZh, &c.TitleEn, &c.TargetStudentIDsJSON); err != nil {
			return nil, err
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return candidates, nil
}

func (t *pgAutoRemindTx) ListEnrolledStudentsByClassIDs(ctx context.Context, classIDs []string) (map[string][]string, error) {
	out := make(map[string][]string, len(classIDs))
	if len(classIDs) == 0 {
		return out, nil
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT class_id, student_user_id
		 FROM class_enrollments
		 WHERE class_id = ANY($1)`,
		classIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var cid, sid string
		if err := rows.Scan(&cid, &sid); err != nil {
			return nil, err
		}
		out[cid] = append(out[cid], sid)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (t *pgAutoRemindTx) ListSubmittedStudentsByAssignmentIDs(ctx context.Context, assignmentIDs []string) (map[string]map[string]struct{}, error) {
	out := make(map[string]map[string]struct{}, len(assignmentIDs))
	if len(assignmentIDs) == 0 {
		return out, nil
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT assignment_id, student_user_id
		 FROM submissions
		 WHERE assignment_id = ANY($1)
		   AND status NOT IN ('pending', 'returned')`,
		assignmentIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var aid, sid string
		if err := rows.Scan(&aid, &sid); err != nil {
			return nil, err
		}
		set := out[aid]
		if set == nil {
			set = make(map[string]struct{})
			out[aid] = set
		}
		set[sid] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (t *pgAutoRemindTx) ListStudentDisplayNames(ctx context.Context, studentIDs []string) (map[string]StudentDisplayName, error) {
	out := make(map[string]StudentDisplayName, len(studentIDs))
	if len(studentIDs) == 0 {
		return out, nil
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT id, display_name, display_name_en
		 FROM users
		 WHERE id = ANY($1)`,
		studentIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var uid, nzh, nen string
		if err := rows.Scan(&uid, &nzh, &nen); err != nil {
			return nil, err
		}
		if strings.TrimSpace(nen) == "" {
			nen = nzh
		}
		out[uid] = StudentDisplayName{Zh: nzh, En: nen}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (t *pgAutoRemindTx) ListParentLinksByStudentIDs(ctx context.Context, studentIDs []string) (map[string][]string, error) {
	out := make(map[string][]string, len(studentIDs))
	if len(studentIDs) == 0 {
		return out, nil
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT student_user_id, parent_user_id
		 FROM parent_student_links
		 WHERE student_user_id = ANY($1)`,
		studentIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var sid, pid string
		if err := rows.Scan(&sid, &pid); err != nil {
			return nil, err
		}
		out[sid] = append(out[sid], pid)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (t *pgAutoRemindTx) DispatchNotifications(ctx context.Context, items []NotificationInput) error {
	if t == nil || t.tx == nil || len(items) == 0 {
		return nil
	}
	return dispatchNotificationsWithDB(ctx, t.tx, items, txNotificationDispatchOptions())
}

func (t *pgAutoRemindTx) MarkAssignmentsAutoReminded(ctx context.Context, assignmentIDs []string) (int64, error) {
	if len(assignmentIDs) == 0 {
		return 0, nil
	}
	tag, err := t.tx.Exec(
		ctx,
		`UPDATE assignments
		 SET auto_reminded_at = NOW()
		 WHERE id = ANY($1) AND auto_reminded_at IS NULL`,
		assignmentIDs,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
