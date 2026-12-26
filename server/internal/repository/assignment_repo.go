package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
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
			rows, err = r.pool.Query(ctx, base+` WHERE school_id = $1 AND class_id = $2 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80`, user.SchoolID, classID)
		} else {
			rows, err = r.pool.Query(ctx, base+` WHERE school_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80`, user.SchoolID)
		}
	} else {
		if classID != "" {
			rows, err = r.pool.Query(ctx, base+` WHERE teacher_user_id = $1 AND class_id = $2 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80`, user.ID, classID)
		} else {
			rows, err = r.pool.Query(ctx, base+` WHERE teacher_user_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80`, user.ID)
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
		 FROM lesson_plans WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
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
	AnswerReleasePolicy     string
	AnswersReleasedAt       *time.Time
	ShuffleQuestions        bool
	ShuffleOptions          bool
	TimeLimitGraceSeconds   int
	MultiSelectScoring      string
	GradeReleasePolicy      string
	GradesReleasedAt        *time.Time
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
		        answer_release_policy, answers_released_at, shuffle_questions, shuffle_options,
		        time_limit_grace_seconds, multi_select_scoring,
		        COALESCE(grade_release_policy, 'immediate'), grades_released_at,
		        created_at
		 FROM assignments WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
		id,
	).Scan(
		&a.ID, &a.CourseID, &a.ClassID, &a.TeacherUserID, &a.TitleZh, &a.TitleEn,
		&a.DescriptionZh, &a.DescriptionEn, &a.AttachmentKey, &a.DueAt, &a.PublishAt,
		&a.MaxScore, &a.Status, &a.AssignmentType, &a.QuestionsJSON, &a.RubricJSON,
		&a.TextbookID, &a.ChapterID, &a.KnowledgePtsJSON, &a.TimeLimitMinutes,
		&a.TargetStudentIDsJSON, &a.TargetGroupIDsJSON, &a.LatePolicy,
		&a.LateWindowMinutes, &a.LateDeductPercent, &a.AutoRemindBeforeMinutes, &a.AutoRemindedAt,
		&a.AnswerReleasePolicy, &a.AnswersReleasedAt, &a.ShuffleQuestions, &a.ShuffleOptions,
		&a.TimeLimitGraceSeconds, &a.MultiSelectScoring,
		&a.GradeReleasePolicy, &a.GradesReleasedAt,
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
	if len(items) == 0 {
		return nil
	}
	now := time.Now().UTC()
	normalized := make([]NotificationInput, 0, len(items))
	userIDSet := make(map[string]struct{}, len(items))
	for _, item := range items {
		if item.UserID == "" || item.Title == "" {
			continue
		}
		if item.Severity == "" {
			item.Severity = "info"
		}
		if item.TargetView == "" {
			item.TargetView = "overview"
		}
		userIDSet[item.UserID] = struct{}{}
		normalized = append(normalized, item)
	}
	if len(normalized) == 0 {
		return nil
	}

	prefsByUser := make(map[string]userNotifPrefRow, len(userIDSet))
	uniqueUserIDs := make([]string, 0, len(userIDSet))
	for uid := range userIDSet {
		uniqueUserIDs = append(uniqueUserIDs, uid)
	}
	rows, err := t.tx.Query(
		ctx,
		`SELECT user_id, enable_grade_alerts, enable_assignment_alerts, enable_announcement_alerts,
		        enable_attendance_alerts, enable_message_alerts, enable_agent_alerts,
		        quiet_hours_start, quiet_hours_end
		 FROM notification_preferences
		 WHERE user_id = ANY($1)`,
		uniqueUserIDs,
	)
	if err != nil {
		return err
	}
	for rows.Next() {
		var uid string
		var pref userNotifPrefRow
		if scanErr := rows.Scan(
			&uid,
			&pref.enableGrade, &pref.enableAssignment, &pref.enableAnnouncement,
			&pref.enableAttendance, &pref.enableMessage, &pref.enableAgent,
			&pref.quietStart, &pref.quietEnd,
		); scanErr != nil {
			rows.Close()
			return scanErr
		}
		prefsByUser[uid] = pref
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	type dispatchRow struct {
		item     NotificationInput
		isSilent int
	}
	filtered := make([]dispatchRow, 0, len(normalized))
	for _, item := range normalized {
		isSilent := 0
		if pref, ok := prefsByUser[item.UserID]; ok {
			if !isCategoryEnabled(pref, item.Category) {
				continue
			}
			if item.Severity != "urgent" && pref.quietStart != nil && pref.quietEnd != nil {
				if IsWithinQuietHours(now, *pref.quietStart, *pref.quietEnd, DefaultSchoolTimezone) {
					isSilent = 1
				}
			}
		}
		filtered = append(filtered, dispatchRow{item: item, isSilent: isSilent})
	}
	if len(filtered) == 0 {
		return nil
	}

	for start := 0; start < len(filtered); start += notificationBatchSize {
		end := min(start+notificationBatchSize, len(filtered))
		chunk := filtered[start:end]
		n := len(chunk)

		ids := make([]string, n)
		schoolIDs := make([]string, n)
		userIDs := make([]string, n)
		roles := make([]string, n)
		categories := make([]string, n)
		severities := make([]string, n)
		titles := make([]string, n)
		titleEns := make([]string, n)
		bodies := make([]string, n)
		bodyEns := make([]string, n)
		targetViews := make([]string, n)
		targetEntityIDs := make([]*string, n)
		childStudentIDs := make([]*string, n)
		isSilents := make([]int, n)

		for i, row := range chunk {
			item := row.item
			ids[i] = auth.NewID("ntf", 12)
			schoolIDs[i] = item.SchoolID
			userIDs[i] = item.UserID
			roles[i] = item.Role
			categories[i] = item.Category
			severities[i] = item.Severity
			titles[i] = item.Title
			titleEns[i] = item.TitleEn
			bodies[i] = item.Body
			bodyEns[i] = item.BodyEn
			targetViews[i] = item.TargetView
			targetEntityIDs[i] = item.TargetEntityID
			childStudentIDs[i] = item.ChildStudentID
			isSilents[i] = row.isSilent
		}

		if _, err := t.tx.Exec(
			ctx,
			`INSERT INTO notifications (
				id, school_id, user_id, role, category, severity,
				title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
				is_read, is_silent, created_at
			)
			SELECT id, school_id, user_id, role, category, severity,
			       title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
			       0, is_silent, NOW()
			FROM UNNEST(
				$1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
				$7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],
				$14::integer[]
			) AS t(
				id, school_id, user_id, role, category, severity,
				title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
				is_silent
			)`,
			ids, schoolIDs, userIDs, roles, categories, severities,
			titles, titleEns, bodies, bodyEns, targetViews, targetEntityIDs, childStudentIDs,
			isSilents,
		); err != nil {
			return err
		}
	}
	return nil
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
