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
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok {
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

	now := time.Now().UTC()
	createAsg := func(title, status, latePolicy string, dueAt time.Time, windowMin, deductPct int, timeLimit *int) string {
		t.Helper()
		asg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
			TitleZh:           title,
			DueAt:             dueAt.Format(time.RFC3339),
			MaxScore:          100,
			Status:            status,
			AssignmentType:    "quiz",
			LatePolicy:        latePolicy,
			LateWindowMinutes: windowMin,
			LateDeductPercent: deductPct,
			TimeLimitMinutes:  timeLimit,
		})
		if err != nil {
			t.Fatalf("CreateClassAssignment %s: %v", title, err)
		}
		return asg["id"].(string)
	}
	assertNoSubmissionRow := func(asgID string) {
		t.Helper()
		var cnt int
		if err := pool.QueryRow(ctx,
			`SELECT COUNT(*) FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
			asgID, student.ID,
		).Scan(&cnt); err != nil {
			t.Fatalf("count submissions for %s: %v", asgID, err)
		}
		if cnt != 0 {
			t.Fatalf("expected 0 submission rows for %s, got %d", asgID, cnt)
		}
	}

	limit15 := 15
	// 1. Closed assignment blocks StartAssignmentAttempt without creating a submission row
	closedAsgID := createAsg("Wave25 Closed", "closed", "allow", now.Add(time.Hour), 0, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, closedAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "ASSIGNMENT_CLOSED")
	assertNoSubmissionRow(closedAsgID)

	// 2. Overdue block assignment blocks StartAssignmentAttempt without creating a submission row
	blockAsgID := createAsg("Wave25 Block", "published", "block", now.Add(-10*time.Minute), 0, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, blockAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")
	assertNoSubmissionRow(blockAsgID)

	// 3. Overdue expired window blocks StartAssignmentAttempt without creating a submission row
	winExpAsgID := createAsg("Wave25 Window Expired", "published", "window", now.Add(-40*time.Minute), 15, 0, &limit15)
	_, err = asgSvc.StartAssignmentAttempt(ctx, student, winExpAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_WINDOW_EXPIRED")
	assertNoSubmissionRow(winExpAsgID)

	// 4. Overdue active window allows StartAssignmentAttempt and creates a pending submission
	winActiveAsgID := createAsg("Wave25 Window Active", "published", "window", now.Add(-10*time.Minute), 30, 0, &limit15)
	winStartRes, err := asgSvc.StartAssignmentAttempt(ctx, student, winActiveAsgID)
	if err != nil {
		t.Fatalf("active window assignment should allow StartAssignmentAttempt, got %v", err)
	}
	if winStartRes["status"] != "pending" {
		t.Fatalf("expected active window attempt status 'pending', got %v", winStartRes["status"])
	}

	// 5. Deduct assignment allows StartAssignmentAttempt even past due
	deductAsgID := createAsg("Wave25 Deduct", "published", "deduct", now.Add(-10*time.Minute), 0, 15, &limit15)
	if _, err := asgSvc.StartAssignmentAttempt(ctx, student, deductAsgID); err != nil {
		t.Fatalf("deduct assignment should allow StartAssignmentAttempt, got %v", err)
	}

	// 6. Overdue block assignment rejects UnsubmitAssignment and preserves submitted record
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at)
		 VALUES ($1, $2, $3, 'my work', 'submitted', $4)`,
		auth.NewID("sub", 8), blockAsgID, student.ID, now.Add(-20*time.Minute),
	); err != nil {
		t.Fatalf("insert submission for block test: %v", err)
	}
	_, err = asgSvc.UnsubmitAssignment(ctx, student, blockAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_SUBMISSION_BLOCKED")
	var blockStatus string
	var blockSubmittedAt *time.Time
	if err := pool.QueryRow(ctx,
		`SELECT status, submitted_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		blockAsgID, student.ID,
	).Scan(&blockStatus, &blockSubmittedAt); err != nil {
		t.Fatalf("query block submission: %v", err)
	}
	if blockStatus != "submitted" || blockSubmittedAt == nil {
		t.Fatalf("expected block submission to remain 'submitted' with submitted_at set, got status=%q submitted_at=%v", blockStatus, blockSubmittedAt)
	}

	// 7. Overdue expired window rejects UnsubmitAssignment and preserves late record
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at)
		 VALUES ($1, $2, $3, 'late work', 'late', $4)`,
		auth.NewID("sub", 8), winExpAsgID, student.ID, now.Add(-30*time.Minute),
	); err != nil {
		t.Fatalf("insert submission for expired window test: %v", err)
	}
	_, err = asgSvc.UnsubmitAssignment(ctx, student, winExpAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "LATE_WINDOW_EXPIRED")
	var winExpStatus string
	var winExpSubmittedAt *time.Time
	if err := pool.QueryRow(ctx,
		`SELECT status, submitted_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		winExpAsgID, student.ID,
	).Scan(&winExpStatus, &winExpSubmittedAt); err != nil {
		t.Fatalf("query expired window submission: %v", err)
	}
	if winExpStatus != "late" || winExpSubmittedAt == nil {
		t.Fatalf("expected expired window submission to remain 'late' with submitted_at set, got status=%q submitted_at=%v", winExpStatus, winExpSubmittedAt)
	}

	// 8. Overdue active window allows UnsubmitAssignment and resets submission to pending
	if _, err := pool.Exec(ctx,
		`UPDATE submissions SET content = 'within grace', status = 'late', submitted_at = $1
		 WHERE assignment_id = $2 AND student_user_id = $3`,
		now.Add(-5*time.Minute), winActiveAsgID, student.ID,
	); err != nil {
		t.Fatalf("update submission for active window unsubmit test: %v", err)
	}
	unsubRes, err := asgSvc.UnsubmitAssignment(ctx, student, winActiveAsgID)
	if err != nil {
		t.Fatalf("active window assignment should allow UnsubmitAssignment, got %v", err)
	}
	if unsubRes["status"] != "pending" {
		t.Fatalf("expected unsubmit response status 'pending', got %v", unsubRes["status"])
	}
	var winActiveStatus string
	var winActiveSubmittedAt *time.Time
	if err := pool.QueryRow(ctx,
		`SELECT status, submitted_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		winActiveAsgID, student.ID,
	).Scan(&winActiveStatus, &winActiveSubmittedAt); err != nil {
		t.Fatalf("query active window submission: %v", err)
	}
	if winActiveStatus != "pending" || winActiveSubmittedAt != nil {
		t.Fatalf("expected active window submission reset to 'pending' with NULL submitted_at, got status=%q submitted_at=%v", winActiveStatus, winActiveSubmittedAt)
	}

	// 9. Expired timed quiz rejects UnsubmitAssignment and preserves submitted record
	timedAsgID := createAsg("Wave25 Timed", "published", "allow", now.Add(2*time.Hour), 0, 0, &limit15)
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, started_at, submitted_at)
		 VALUES ($1, $2, $3, 'timed work', 'submitted', $4, $5)`,
		auth.NewID("sub", 8), timedAsgID, student.ID, now.Add(-20*time.Minute), now.Add(-6*time.Minute),
	); err != nil {
		t.Fatalf("insert timed submission: %v", err)
	}
	_, err = asgSvc.UnsubmitAssignment(ctx, student, timedAsgID)
	assertAPIErrorCode(t, err, http.StatusBadRequest, "TIMED_QUIZ_EXPIRED")
	var timedStatus string
	var timedSubmittedAt *time.Time
	if err := pool.QueryRow(ctx,
		`SELECT status, submitted_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		timedAsgID, student.ID,
	).Scan(&timedStatus, &timedSubmittedAt); err != nil {
		t.Fatalf("query timed submission: %v", err)
	}
	if timedStatus != "submitted" || timedSubmittedAt == nil {
		t.Fatalf("expected timed submission status to remain 'submitted' with submitted_at set, got status=%q submitted_at=%v", timedStatus, timedSubmittedAt)
	}
}
