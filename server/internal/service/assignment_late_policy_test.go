package service

import (
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func assertAPIErrorCode(t *testing.T, err error, wantStatus int, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %q, got nil", wantCode)
	}
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apierror.AppError, got %T (%v)", err, err)
	}
	if appErr.Status != wantStatus {
		t.Fatalf("expected HTTP status %d, got %d (code=%s, msg=%s)", wantStatus, appErr.Status, appErr.Code, appErr.Message)
	}
	if appErr.Code != wantCode {
		t.Fatalf("expected error code %q, got %q (msg=%s)", wantCode, appErr.Code, appErr.Message)
	}
}

func TestValidateStartAttemptPolicy_ClosedAndLatePolicies(t *testing.T) {
	due := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	futurePublish := due.Add(30 * time.Minute)

	// 1. Closed assignment must be blocked even before due date
	closedRec := repository.AssignmentRecord{
		Status:     "closed",
		DueAt:      due,
		LatePolicy: "allow",
	}
	assertAPIErrorCode(t, validateStartAttemptPolicy(closedRec, due.Add(-10*time.Minute)), http.StatusBadRequest, "ASSIGNMENT_CLOSED")

	// 2. Draft or future scheduled assignment must be forbidden
	draftRec := repository.AssignmentRecord{Status: "draft", DueAt: due, LatePolicy: "allow"}
	assertAPIErrorCode(t, validateStartAttemptPolicy(draftRec, due.Add(-10*time.Minute)), http.StatusForbidden, "FORBIDDEN")

	scheduledRec := repository.AssignmentRecord{Status: "published", PublishAt: &futurePublish, DueAt: due, LatePolicy: "allow"}
	assertAPIErrorCode(t, validateStartAttemptPolicy(scheduledRec, due.Add(-10*time.Minute)), http.StatusForbidden, "FORBIDDEN")

	// 3. block policy: allowed at/before due, blocked after due
	blockRec := repository.AssignmentRecord{Status: "published", DueAt: due, LatePolicy: "block"}
	if err := validateStartAttemptPolicy(blockRec, due); err != nil {
		t.Fatalf("block policy at exact dueAt should succeed, got %v", err)
	}
	assertAPIErrorCode(t, validateStartAttemptPolicy(blockRec, due.Add(time.Second)), http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")

	// 4. window policy: allowed within grace window, blocked past grace window
	windowRec := repository.AssignmentRecord{
		Status:            "published",
		DueAt:             due,
		LatePolicy:        "window",
		LateWindowMinutes: 30,
	}
	if err := validateStartAttemptPolicy(windowRec, due.Add(30*time.Minute)); err != nil {
		t.Fatalf("window policy at exact grace deadline should succeed, got %v", err)
	}
	assertAPIErrorCode(t, validateStartAttemptPolicy(windowRec, due.Add(30*time.Minute+time.Second)), http.StatusBadRequest, "LATE_WINDOW_EXPIRED")

	// 5. deduct policy: allowed after due
	deductRec := repository.AssignmentRecord{
		Status:            "published",
		DueAt:             due,
		LatePolicy:        "deduct",
		LateDeductPercent: 20,
	}
	if err := validateStartAttemptPolicy(deductRec, due.Add(2*time.Hour)); err != nil {
		t.Fatalf("deduct policy after dueAt should allow starting attempt, got %v", err)
	}

	// 6. allow policy: allowed after due
	allowRec := repository.AssignmentRecord{
		Status:     "published",
		DueAt:      due,
		LatePolicy: "allow",
	}
	if err := validateStartAttemptPolicy(allowRec, due.Add(24*time.Hour)); err != nil {
		t.Fatalf("allow policy after dueAt should allow starting attempt, got %v", err)
	}
}

func TestValidateUnsubmitPolicy_LatePoliciesAndTimedQuizExpiry(t *testing.T) {
	due := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	limit20 := 20

	// 1. Closed assignment rejected
	closedRec := repository.AssignmentRecord{Status: "closed", DueAt: due, LatePolicy: "allow"}
	assertAPIErrorCode(t, validateUnsubmitPolicy(closedRec, "submitted", nil, due.Add(-5*time.Minute)), http.StatusBadRequest, "ASSIGNMENT_CLOSED")

	// 2. Graded submission rejected with ALREADY_GRADED
	openRec := repository.AssignmentRecord{Status: "published", DueAt: due, LatePolicy: "allow"}
	assertAPIErrorCode(t, validateUnsubmitPolicy(openRec, "graded", nil, due.Add(-5*time.Minute)), http.StatusConflict, "ALREADY_GRADED")

	// 3. block policy: allowed before due, blocked after due
	blockRec := repository.AssignmentRecord{Status: "published", DueAt: due, LatePolicy: "block"}
	if err := validateUnsubmitPolicy(blockRec, "submitted", nil, due.Add(-time.Minute)); err != nil {
		t.Fatalf("block policy before dueAt should allow unsubmit, got %v", err)
	}
	assertAPIErrorCode(t, validateUnsubmitPolicy(blockRec, "submitted", nil, due.Add(time.Minute)), http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")

	// 4. window policy: allowed inside window, blocked after window
	windowRec := repository.AssignmentRecord{
		Status:            "published",
		DueAt:             due,
		LatePolicy:        "window",
		LateWindowMinutes: 45,
	}
	if err := validateUnsubmitPolicy(windowRec, "late", nil, due.Add(20*time.Minute)); err != nil {
		t.Fatalf("window policy within grace window should allow unsubmit, got %v", err)
	}
	assertAPIErrorCode(t, validateUnsubmitPolicy(windowRec, "late", nil, due.Add(46*time.Minute)), http.StatusBadRequest, "LATE_WINDOW_EXPIRED")

	// 5. deduct & allow policies: allowed after due when not timed-out
	deductRec := repository.AssignmentRecord{Status: "published", DueAt: due, LatePolicy: "deduct", LateDeductPercent: 10}
	if err := validateUnsubmitPolicy(deductRec, "late", nil, due.Add(3*time.Hour)); err != nil {
		t.Fatalf("deduct policy should allow unsubmit, got %v", err)
	}
	allowRec := repository.AssignmentRecord{Status: "published", DueAt: due, LatePolicy: "allow"}
	if err := validateUnsubmitPolicy(allowRec, "late", nil, due.Add(3*time.Hour)); err != nil {
		t.Fatalf("allow policy should allow unsubmit, got %v", err)
	}

	// 6. Timed quiz: allowed while started_at + time_limit_minutes > now
	timedRec := repository.AssignmentRecord{
		Status:           "published",
		DueAt:            due.Add(24 * time.Hour),
		LatePolicy:       "allow",
		TimeLimitMinutes: &limit20,
	}
	startedAt := due
	if err := validateUnsubmitPolicy(timedRec, "submitted", &startedAt, startedAt.Add(19*time.Minute+59*time.Second)); err != nil {
		t.Fatalf("timed quiz with time remaining should allow unsubmit, got %v", err)
	}
	// Exact boundary started_at + time_limit_minutes == now must reject
	assertAPIErrorCode(t, validateUnsubmitPolicy(timedRec, "submitted", &startedAt, startedAt.Add(20*time.Minute)), http.StatusBadRequest, "TIMED_QUIZ_EXPIRED")
	// Strictly past expiry must reject
	assertAPIErrorCode(t, validateUnsubmitPolicy(timedRec, "submitted", &startedAt, startedAt.Add(25*time.Minute)), http.StatusBadRequest, "TIMED_QUIZ_EXPIRED")
}

func TestWave25_StartAttemptAndUnsubmitLatePolicyIntegration(t *testing.T) {
	pool, ctx := setupTargetingTestPool(t)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	classSvc := NewClassService(classRepo)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)

	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher", DisplayName: "Lin Mei"}
	student := &auth.AuthUser{ID: "usr_w25_stu1", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "测试学生"}
	_, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
		 VALUES ($1, $2, $3, $4, $4, 'student')`,
		student.ID, student.SchoolID, "w25_stu1@test.trieduos.edu", student.DisplayName,
	)
	if err != nil {
		t.Fatalf("insert student: %v", err)
	}

	cls, _, err := classSvc.CreateClass(ctx, teacher, CreateClassInput{
		ClassName: "Wave25 补交契约班", GradeLevel: 8, Stage: "middle", Subject: "数学",
	})
	if err != nil {
		t.Fatalf("CreateClass: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
		auth.NewID("enr", 8), cls.ID, student.ID,
	); err != nil {
		t.Fatalf("enroll student: %v", err)
	}

	// Lookup a valid course ID for the class
	var courseID string
	if err := pool.QueryRow(ctx, `SELECT id FROM courses LIMIT 1`).Scan(&courseID); err != nil {
		t.Fatalf("load course id: %v", err)
	}

	now := time.Now().UTC()
	insertAsg := func(id, status, latePolicy string, dueAt time.Time, windowMin, deductPct int, timeLimit *int) {
		t.Helper()
		_, err := pool.Exec(ctx,
			`INSERT INTO assignments (
			   id, course_id, class_id, teacher_user_id, title_zh, title_en,
			   description_zh, description_en, due_at, max_score, status,
			   assignment_type, late_policy, late_window_minutes, late_deduct_percent, time_limit_minutes
			 ) VALUES ($1, $2, $3, $4, $5, $5, '', '', $6, 100, $7, 'quiz', $8, $9, $10, $11)`,
			id, courseID, cls.ID, teacher.ID, "Test "+id, dueAt, status, latePolicy, windowMin, deductPct, timeLimit,
		)
		if err != nil {
			t.Fatalf("insert assignment %s: %v", id, err)
		}
	}

	limit15 := 15
	// 1. Closed assignment blocks StartAssignmentAttempt
	insertAsg("asg_w25_closed", "closed", "allow", now.Add(time.Hour), 0, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, "asg_w25_closed")
	assertAPIErrorCode(t, err, http.StatusBadRequest, "ASSIGNMENT_CLOSED")

	// 2. Overdue block assignment blocks StartAssignmentAttempt
	insertAsg("asg_w25_block", "published", "block", now.Add(-10*time.Minute), 0, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, "asg_w25_block")
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")

	// 3. Overdue expired window blocks StartAssignmentAttempt
	insertAsg("asg_w25_win_exp", "published", "window", now.Add(-40*time.Minute), 15, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, "asg_w25_win_exp")
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_WINDOW_EXPIRED")

	// 4. Deduct assignment allows StartAssignmentAttempt even past due
	insertAsg("asg_w25_deduct", "published", "deduct", now.Add(-10*time.Minute), 0, 15, &limit15)
	if _, err := asgSvc.StartAssignmentAttempt(ctx, student, "asg_w25_deduct"); err != nil {
		t.Fatalf("deduct assignment should allow StartAssignmentAttempt, got %v", err)
	}

	// 5. Overdue block assignment rejects UnsubmitAssignment and preserves submitted record
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at)
		 VALUES ('sub_w25_block', 'asg_w25_block', $1, 'my work', 'submitted', $2)`,
		student.ID, now.Add(-20*time.Minute),
	); err != nil {
		t.Fatalf("insert submission for block test: %v", err)
	}
	_, err = asgSvc.UnsubmitAssignment(ctx, student, "asg_w25_block")
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")
	var blockStatus string
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE id = 'sub_w25_block'`).Scan(&blockStatus); err != nil {
		t.Fatalf("query block submission: %v", err)
	}
	if blockStatus != "submitted" {
		t.Fatalf("expected submission status to remain 'submitted', got %q", blockStatus)
	}

	// 6. Expired timed quiz rejects UnsubmitAssignment and preserves submitted record
	insertAsg("asg_w25_timed", "published", "allow", now.Add(2*time.Hour), 0, 0, &limit15)
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, started_at, submitted_at)
		 VALUES ('sub_w25_timed', 'asg_w25_timed', $1, 'timed work', 'submitted', $2, $3)`,
		student.ID, now.Add(-20*time.Minute), now.Add(-6*time.Minute),
	); err != nil {
		t.Fatalf("insert timed submission: %v", err)
	}
	_, err = asgSvc.UnsubmitAssignment(ctx, student, "asg_w25_timed")
	assertAPIErrorCode(t, err, http.StatusBadRequest, "TIMED_QUIZ_EXPIRED")
	var timedStatus string
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE id = 'sub_w25_timed'`).Scan(&timedStatus); err != nil {
		t.Fatalf("query timed submission: %v", err)
	}
	if timedStatus != "submitted" {
		t.Fatalf("expected timed submission status to remain 'submitted', got %q", timedStatus)
	}
}
