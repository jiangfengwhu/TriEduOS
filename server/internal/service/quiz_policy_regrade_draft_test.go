package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestMultiSelectPartialCreditScoring(t *testing.T) {
	q := AssignmentQuestion{
		ID:            "q_multi",
		Prompt:        "Select all prime numbers",
		Points:        10,
		Type:          "multiple-choice",
		Options:       []string{"A. 2", "B. 3", "C. 4", "D. 5"},
		AllowMultiple: true,
		AnswerKey:     "A,B,D",
	}

	// Exact match -> 1.0 under all modes
	for _, mode := range []string{MultiSelectScoringAllOrNothing, MultiSelectScoringHalfForPartial, MultiSelectScoringProportional} {
		if got := GradeObjectiveAssignmentQuestionRatio("D,A,B", q, mode); math.Abs(got-1.0) > 1e-6 {
			t.Fatalf("mode=%s exact match: want 1.0, got %v", mode, got)
		}
	}

	// Contains wrong option (C) -> 0.0 under all modes
	for _, mode := range []string{MultiSelectScoringAllOrNothing, MultiSelectScoringHalfForPartial, MultiSelectScoringProportional} {
		if got := GradeObjectiveAssignmentQuestionRatio("A,B,C", q, mode); got != 0 {
			t.Fatalf("mode=%s wrong option: want 0, got %v", mode, got)
		}
		if got := GradeObjectiveAssignmentQuestionRatio("A,B,C,D", q, mode); got != 0 {
			t.Fatalf("mode=%s extra wrong option: want 0, got %v", mode, got)
		}
	}

	// Missing one correct option (A,B out of A,B,D)
	if got := GradeObjectiveAssignmentQuestionRatio("A,B", q, MultiSelectScoringAllOrNothing); got != 0 {
		t.Fatalf("all_or_nothing subset: want 0, got %v", got)
	}
	if got := GradeObjectiveAssignmentQuestionRatio("A,B", q, MultiSelectScoringHalfForPartial); math.Abs(got-0.5) > 1e-6 {
		t.Fatalf("half_for_partial subset: want 0.5, got %v", got)
	}
	if got := GradeObjectiveAssignmentQuestionRatio("A,B", q, MultiSelectScoringProportional); math.Abs(got-(2.0/3.0)) > 1e-6 {
		t.Fatalf("proportional subset (2/3): want 0.6667, got %v", got)
	}

	// EvaluateObjectiveQuestionsWithPolicy scales partial credit accurately
	evalHalf := EvaluateObjectiveQuestionsWithPolicy([]AssignmentQuestion{q}, map[string]string{"q_multi": "A,B"}, 100, MultiSelectScoringHalfForPartial)
	if !evalHalf.ShouldAutoFinalize || evalHalf.FinalAutoScore == nil || math.Abs(*evalHalf.FinalAutoScore-50.0) > 1e-6 {
		t.Fatalf("half_for_partial scaled score: want 50, got %+v", evalHalf.FinalAutoScore)
	}
	evalProp := EvaluateObjectiveQuestionsWithPolicy([]AssignmentQuestion{q}, map[string]string{"q_multi": "A,B"}, 30, MultiSelectScoringProportional)
	if !evalProp.ShouldAutoFinalize || evalProp.FinalAutoScore == nil || math.Abs(*evalProp.FinalAutoScore-20.0) > 0.05 {
		t.Fatalf("proportional scaled score: want ~20, got %+v", evalProp.FinalAutoScore)
	}
}

func TestServerSideTimeLimitPolicyEnforcement(t *testing.T) {
	limitMin := 30
	startedAt := time.Date(2026, 5, 1, 8, 0, 0, 0, time.UTC)

	// Unstarted timed quiz (startedAt == nil) -> rejected 400 QUIZ_NOT_STARTED
	recBlock := repository.AssignmentRecord{
		TimeLimitMinutes:      &limitMin,
		TimeLimitGraceSeconds: 30,
		LatePolicy:            "block",
	}
	if _, err := EvaluateTimeLimitPolicy(recBlock, nil, startedAt); err == nil {
		t.Fatalf("expected QUIZ_NOT_STARTED error when timed quiz has nil startedAt")
	} else if !isAPIErrorCode(err, http.StatusBadRequest, "QUIZ_NOT_STARTED", nil) {
		t.Fatalf("expected 400 QUIZ_NOT_STARTED, got %v", err)
	}

	// Non-timed assignment (TimeLimitMinutes == nil or <= 0) with nil startedAt -> allowed
	zeroLimit := 0
	for _, recNonTimed := range []repository.AssignmentRecord{
		{TimeLimitMinutes: nil, LatePolicy: "block"},
		{TimeLimitMinutes: &zeroLimit, LatePolicy: "block"},
	} {
		evalNonTimed, err := EvaluateTimeLimitPolicy(recNonTimed, nil, startedAt)
		if err != nil || evalNonTimed.TimedOut {
			t.Fatalf("non-timed assignment with nil startedAt should pass: eval=%+v err=%v", evalNonTimed, err)
		}
	}

	// Within time limit + grace (30m + 30s) -> allowed, not timed out
	evalOK, err := EvaluateTimeLimitPolicy(recBlock, &startedAt, startedAt.Add(30*time.Minute+25*time.Second))
	if err != nil || evalOK.TimedOut {
		t.Fatalf("within grace window should pass without timeout: eval=%+v err=%v", evalOK, err)
	}

	// Past grace window with late_policy='block' -> rejected 400 TIME_LIMIT_EXCEEDED
	_, err = EvaluateTimeLimitPolicy(recBlock, &startedAt, startedAt.Add(30*time.Minute+45*time.Second))
	if err == nil {
		t.Fatalf("expected TIME_LIMIT_EXCEEDED error when late_policy=block")
	}
	var apiErr *apierror.AppError
	if !isAPIErrorCode(err, http.StatusBadRequest, "TIME_LIMIT_EXCEEDED", &apiErr) {
		t.Fatalf("expected 400 TIME_LIMIT_EXCEEDED, got %v", err)
	}

	// Past grace window with late_policy='allow' -> accepted, marked timed_out with exceeded seconds
	recAllow := repository.AssignmentRecord{
		TimeLimitMinutes:      &limitMin,
		TimeLimitGraceSeconds: 30,
		LatePolicy:            "allow",
	}
	evalLate, err := EvaluateTimeLimitPolicy(recAllow, &startedAt, startedAt.Add(32*time.Minute))
	if err != nil {
		t.Fatalf("late_policy=allow should accept with timeout marker, got err=%v", err)
	}
	if !evalLate.TimedOut || evalLate.ExceededSeconds != 90 || evalLate.TimeoutReason == "" {
		t.Fatalf("expected timedOut=true exceededSeconds=90 non-empty reason, got %+v", evalLate)
	}

	// Past grace window with late_policy='window' (5 min window): 2 min over -> allowed; 6 min over -> blocked
	recWindow := repository.AssignmentRecord{
		TimeLimitMinutes:      &limitMin,
		TimeLimitGraceSeconds: 30,
		LatePolicy:            "window",
		LateWindowMinutes:     5,
	}
	evalWinOK, err := EvaluateTimeLimitPolicy(recWindow, &startedAt, startedAt.Add(32*time.Minute+30*time.Second))
	if err != nil || !evalWinOK.TimedOut {
		t.Fatalf("within late window should be accepted with timedOut=true: eval=%+v err=%v", evalWinOK, err)
	}
	if _, err := EvaluateTimeLimitPolicy(recWindow, &startedAt, startedAt.Add(36*time.Minute)); err == nil {
		t.Fatalf("past late window should be rejected with TIME_LIMIT_EXCEEDED")
	}
}

func isAPIErrorCode(err error, status int, code string, target **apierror.AppError) bool {
	if ae, ok := err.(*apierror.AppError); ok {
		if target != nil {
			*target = ae
		}
		return ae.Status == status && ae.Code == code
	}
	return false
}

func TestDelayedAnswerReleaseAndStudentPayload(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student"}
	dueAt := time.Date(2026, 5, 10, 12, 0, 0, 0, time.UTC)
	beforeDue := dueAt.Add(-2 * time.Hour)
	afterDue := dueAt.Add(1 * time.Hour)

	qsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "1+1=?", Points: 10, Type: "multiple-choice", Options: []string{"1", "2"}, AnswerKey: "B"},
	})
	subStatus := "graded"
	ansJSON := `[{"questionId":"q1","answer":"B"}]`

	// 1. after_due: graded before due_at -> answerKey & questionGrades must be hidden
	recAfterDue := repository.AssignmentRecord{
		ID:                  "asg_delay",
		DueAt:               dueAt,
		MaxScore:            10,
		QuestionsJSON:       string(qsJSON),
		AnswerReleasePolicy: AnswerReleaseAfterDue,
	}
	itemBefore := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       recAfterDue,
		Student:          student,
		SubmissionStatus: &subStatus,
		AnswersJSON:      &ansJSON,
		Now:              beforeDue,
	})
	if released, _ := itemBefore["answersReleased"].(bool); released {
		t.Fatalf("expected answersReleased=false before due_at")
	}
	qsBefore := itemBefore["questions"].([]AssignmentQuestion)
	if qsBefore[0].AnswerKey != "" {
		t.Fatalf("expected answerKey stripped before due_at, got %q", qsBefore[0].AnswerKey)
	}
	if _, hasGrades := itemBefore["questionGrades"]; hasGrades {
		t.Fatalf("expected questionGrades omitted before due_at")
	}

	// after_due: after due_at -> answerKey & questionGrades revealed
	itemAfter := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       recAfterDue,
		Student:          student,
		SubmissionStatus: &subStatus,
		AnswersJSON:      &ansJSON,
		Now:              afterDue,
	})
	if released, _ := itemAfter["answersReleased"].(bool); !released {
		t.Fatalf("expected answersReleased=true after due_at")
	}
	qsAfter := itemAfter["questions"].([]AssignmentQuestion)
	if qsAfter[0].AnswerKey != "B" {
		t.Fatalf("expected answerKey='B' after due_at, got %q", qsAfter[0].AnswerKey)
	}
	if _, hasGrades := itemAfter["questionGrades"]; !hasGrades {
		t.Fatalf("expected questionGrades present after due_at")
	}

	// 2. manual: hidden until AnswersReleasedAt is non-nil
	recManual := repository.AssignmentRecord{
		ID:                  "asg_manual",
		DueAt:               dueAt,
		MaxScore:            10,
		QuestionsJSON:       string(qsJSON),
		AnswerReleasePolicy: AnswerReleaseManual,
	}
	if CanRevealAnswersForStudent(recManual, "graded", afterDue) {
		t.Fatalf("manual release policy should remain hidden when answers_released_at is nil")
	}
	releasedAt := afterDue
	recManual.AnswersReleasedAt = &releasedAt
	if !CanRevealAnswersForStudent(recManual, "graded", beforeDue) {
		t.Fatalf("manual release policy should reveal once answers_released_at is set")
	}
}

func TestTimedQuizUnstartedQuestionMaskingAndExemptions(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_mask_1", Role: "student"}
	teacher := &auth.AuthUser{ID: "tch_mask_1", Role: "teacher"}
	parent := &auth.AuthUser{ID: "par_mask_1", Role: "parent"}
	admin := &auth.AuthUser{ID: "adm_mask_1", Role: "admin"}

	limitMin := 30
	zeroMin := 0
	dueAt := time.Date(2026, 5, 10, 12, 0, 0, 0, time.UTC)
	now := dueAt.Add(-1 * time.Hour)
	afterDue := dueAt.Add(1 * time.Hour)

	qsJSON, _ := json.Marshal([]AssignmentQuestion{
		{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"3", "4"}, AnswerKey: "B"},
		{ID: "q2", Prompt: "3+3=?", Points: 10, Type: "multiple-choice", Options: []string{"5", "6"}, AnswerKey: "B"},
	})

	timedRec := repository.AssignmentRecord{
		ID:                  "asg_timed_mask",
		DueAt:               dueAt,
		MaxScore:            20,
		QuestionsJSON:       string(qsJSON),
		TimeLimitMinutes:    &limitMin,
		AnswerReleasePolicy: AnswerReleaseAfterDue,
	}

	// 1. Student with nil startedAt & pending status -> questions strictly masked, metadata preserved
	pendingStatus := "pending"
	maskedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       timedRec,
		Student:          student,
		SubmissionStatus: &pendingStatus,
		StartedAt:        nil,
		Now:              afterDue, // Even after dueAt, unstarted quiz must not leak questions or answers
	})
	if locked, _ := maskedItem["questionsLocked"].(bool); !locked {
		t.Fatalf("expected questionsLocked=true for unstarted timed quiz")
	}
	if qCount, _ := maskedItem["questionCount"].(int); qCount != 2 {
		t.Fatalf("expected questionCount=2, got %v", maskedItem["questionCount"])
	}
	if qs, ok := maskedItem["questions"].([]AssignmentQuestion); !ok || len(qs) != 0 {
		t.Fatalf("expected empty questions slice for unstarted timed quiz, got %#v", maskedItem["questions"])
	}
	if released, _ := maskedItem["answersReleased"].(bool); released {
		t.Fatalf("expected answersReleased=false when questions are locked")
	}
	if tl, _ := maskedItem["timeLimitMinutes"].(*int); tl == nil || *tl != 30 {
		t.Fatalf("expected timeLimitMinutes=30 preserved, got %#v", maskedItem["timeLimitMinutes"])
	}

	// 2. Student with startedAt != nil -> questions unlocked, answerKey stripped before due
	startedAt := now
	unlockedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment:       timedRec,
		Student:          student,
		SubmissionStatus: &pendingStatus,
		StartedAt:        &startedAt,
		Now:              now,
	})
	if locked, _ := unlockedItem["questionsLocked"].(bool); locked {
		t.Fatalf("expected questionsLocked=false once started")
	}
	if qCount, _ := unlockedItem["questionCount"].(int); qCount != 2 {
		t.Fatalf("expected questionCount=2, got %v", unlockedItem["questionCount"])
	}
	if qs, ok := unlockedItem["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
		t.Fatalf("expected 2 unlocked questions, got %#v", unlockedItem["questions"])
	} else if qs[0].AnswerKey != "" {
		t.Fatalf("expected answerKey stripped while in progress, got %q", qs[0].AnswerKey)
	}

	// 3. Historical submitted / late / graded records with nil startedAt -> exempt from masking
	for _, histStatus := range []string{"submitted", "late", "graded"} {
		st := histStatus
		histItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
			Assignment:       timedRec,
			Student:          student,
			SubmissionStatus: &st,
			StartedAt:        nil,
			Now:              now,
		})
		if locked, _ := histItem["questionsLocked"].(bool); locked {
			t.Fatalf("historical %s record should not be masked", histStatus)
		}
		if qs, ok := histItem["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
			t.Fatalf("historical %s record should keep all 2 questions, got %#v", histStatus, histItem["questions"])
		}
	}

	// 4. Teacher, parent, admin -> never masked
	for _, nonStudent := range []*auth.AuthUser{teacher, parent, admin} {
		payload := svc.formatAssignmentForUserAt(timedRec, nonStudent, "", nil, now)
		if locked, _ := payload["questionsLocked"].(bool); locked {
			t.Fatalf("role %s should not be masked", nonStudent.Role)
		}
		if qs, ok := payload["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
			t.Fatalf("role %s should see 2 questions, got %#v", nonStudent.Role, payload["questions"])
		}
	}

	// 5. Non-timed assignment (nil or 0 timeLimitMinutes) -> never masked
	for _, tl := range []*int{nil, &zeroMin} {
		nonTimed := timedRec
		nonTimed.TimeLimitMinutes = tl
		payload := svc.formatAssignmentForUserAt(nonTimed, student, "pending", nil, now)
		if locked, _ := payload["questionsLocked"].(bool); locked {
			t.Fatalf("non-timed assignment should not be masked")
		}
		if qs, ok := payload["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
			t.Fatalf("non-timed assignment should return 2 questions, got %#v", payload["questions"])
		}
	}
}

func TestDeterministicQuestionAndOptionShuffling(t *testing.T) {
	questions := []AssignmentQuestion{
		{ID: "q1", Prompt: "Q1", Points: 5, Type: "multiple-choice", Options: []string{"A. Alpha", "B. Beta", "C. Gamma", "D. Delta"}, AnswerKey: "B"},
		{ID: "q2", Prompt: "Q2", Points: 5, Type: "multiple-choice", Options: []string{"A. 10", "B. 20", "C. 30", "D. 40"}, AnswerKey: "C"},
		{ID: "q3", Prompt: "Q3", Points: 5, Type: "multiple-choice", Options: []string{"A. Red", "B. Blue", "C. Green", "D. Yellow"}, AnswerKey: "A"},
		{ID: "q4", Prompt: "Q4", Points: 5, Type: "multiple-choice", Options: []string{"A. X", "B. Y", "C. Z", "D. W"}, AnswerKey: "D"},
		{ID: "q5", Prompt: "Q5", Points: 5, Type: "multiple-choice", Options: []string{"A. East", "B. West", "C. North", "D. South"}, AnswerKey: "A"},
	}

	// Deterministic for same student
	s1a := ShuffleQuestionsForStudent(questions, "asg_shuffle", "stu_alpha", true, true)
	s1b := ShuffleQuestionsForStudent(questions, "asg_shuffle", "stu_alpha", true, true)
	if len(s1a) != len(questions) {
		t.Fatalf("expected %d questions, got %d", len(questions), len(s1a))
	}
	for i := range s1a {
		if s1a[i].ID != s1b[i].ID {
			t.Fatalf("question order not deterministic at index %d: %s vs %s", i, s1a[i].ID, s1b[i].ID)
		}
		if len(s1a[i].OptionKeys) != len(s1a[i].Options) {
			t.Fatalf("expected optionKeys length %d, got %d", len(s1a[i].Options), len(s1a[i].OptionKeys))
		}
		for j := range s1a[i].Options {
			if s1a[i].Options[j] != s1b[i].Options[j] || s1a[i].OptionKeys[j] != s1b[i].OptionKeys[j] {
				t.Fatalf("option order not deterministic for %s", s1a[i].ID)
			}
		}
	}

	// Different students see different orderings
	s2 := ShuffleQuestionsForStudent(questions, "asg_shuffle", "stu_beta", true, true)
	sameOrder := true
	for i := range s1a {
		if s1a[i].ID != s2[i].ID {
			sameOrder = false
			break
		}
	}
	if sameOrder {
		t.Fatalf("expected different students to receive different shuffled question orders")
	}

	// Submitting canonical optionKey from shuffled display grades identically to canonical question
	var shuffledQ1 AssignmentQuestion
	for _, q := range s1a {
		if q.ID == "q1" {
			shuffledQ1 = q
			break
		}
	}
	betaKey := ""
	for i, opt := range shuffledQ1.Options {
		if opt == "Beta" {
			betaKey = shuffledQ1.OptionKeys[i]
			break
		}
	}
	if betaKey != "B" {
		t.Fatalf("expected canonical optionKey 'B' for 'Beta', got %q", betaKey)
	}
	if !GradeObjectiveAssignmentQuestion(betaKey, questions[0]) {
		t.Fatalf("expected canonical optionKey %q to grade correct against original question", betaKey)
	}
}

func TestComputeRegradePlanPreservesSubjectiveScoresAndComments(t *testing.T) {
	questions := []AssignmentQuestion{
		{ID: "q_obj_1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"3", "4"}, AnswerKey: "B"},
		{ID: "q_obj_2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"2", "3", "4"}, AllowMultiple: true, AnswerKey: "A,B"},
		{ID: "q_subj_1", Prompt: "Explain proof", Points: 20, Type: "short-answer"},
	}

	// Previously q_obj_1 had wrong answerKey "A" so student got 0 on q_obj_1, 0 on q_obj_2 (all_or_nothing),
	// and teacher manually graded q_subj_1 = 18/20 with comment "思路清晰".
	oldScore := 18.0
	oldObjScore := 0.0
	oldQScoresBytes, _ := json.Marshal([]QuestionScoreItem{
		{QuestionID: "q_obj_1", Score: 0, MaxPoints: 10, AutoGraded: true},
		{QuestionID: "q_obj_2", Score: 0, MaxPoints: 10, AutoGraded: true},
		{QuestionID: "q_subj_1", Score: 18, MaxPoints: 20, AutoGraded: false, Comment: "思路清晰，步骤完整"},
	})
	oldQScoresStr := string(oldQScoresBytes)

	rec := repository.AssignmentRecord{
		ID:                 "asg_mixed",
		MaxScore:           40,
		MultiSelectScoring: MultiSelectScoringHalfForPartial,
		LatePolicy:         "allow",
	}
	rows := []RegradeSubmissionRow{
		{
			SubmissionID:      "sub_1",
			StudentID:         "stu_1",
			StudentName:       "张三",
			Status:            "graded",
			AnswersJSON:       `[{"questionId":"q_obj_1","answer":"B"},{"questionId":"q_obj_2","answer":"A"}]`,
			OldScore:          &oldScore,
			OldAutoObjScore:   &oldObjScore,
			OldQuestionScores: &oldQScoresStr,
		},
	}

	plan, summary := ComputeRegradePlan(rec, questions, rows)
	if summary.AffectedCount != 1 || len(plan) != 1 {
		t.Fatalf("expected 1 affected submission, got summary=%+v", summary)
	}
	// New objective: q_obj_1 = 10 + q_obj_2 = 5 (half_for_partial) = 15; preserved subjective = 18 -> total = 33
	if plan[0].NextScore == nil || math.Abs(*plan[0].NextScore-33.0) > 1e-6 {
		t.Fatalf("expected new total score 33, got %v", plan[0].NextScore)
	}
	if math.Abs(plan[0].Preview.Delta-15.0) > 1e-6 {
		t.Fatalf("expected delta +15, got %v", plan[0].Preview.Delta)
	}

	var merged []QuestionScoreItem
	if err := json.Unmarshal([]byte(*plan[0].NextQuestionScores), &merged); err != nil {
		t.Fatalf("unmarshal merged question scores failed: %v", err)
	}
	foundSubj := false
	for _, item := range merged {
		if item.QuestionID == "q_subj_1" {
			foundSubj = true
			if item.Score != 18 || item.Comment != "思路清晰，步骤完整" || item.AutoGraded {
				t.Fatalf("subjective score/comment was altered during regrade: %+v", item)
			}
		}
	}
	if !foundSubj {
		t.Fatalf("subjective question score missing after regrade")
	}
}

func TestQuizPolicyRegradeDraftPostgresIntegration(t *testing.T) {
	testDSN := os.Getenv("TEST_DATABASE_URL")
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin): %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_quiz_pol_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 4, MinConns: 1, SearchPath: schemaName})
	if err != nil {
		t.Fatalf("OpenPostgres(schema): %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	svc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	svc.SetAuditService(auditSvc)

	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}
	student := &auth.AuthUser{ID: "usr_student_01", SchoolID: "sch_triedu_01", Role: "student"}

	timeLimit := 10
	graceSec := 15
	shuffleTrue := true
	dueFuture := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)

	// 1. Create quiz with manual release, shuffle, time limit, and all_or_nothing initially
	created, _, err := svc.CreateClassAssignment(ctx, teacher, "cls_mid_8a", CreateAssignmentInput{
		TitleZh:               "防作弊随堂测验",
		AssignmentType:        "quiz",
		DueAt:                 dueFuture,
		MaxScore:              20,
		Status:                "published",
		TimeLimitMinutes:      &timeLimit,
		TimeLimitGraceSeconds: &graceSec,
		LatePolicy:            "allow",
		AnswerReleasePolicy:   AnswerReleaseManual,
		ShuffleQuestions:      &shuffleTrue,
		ShuffleOptions:        &shuffleTrue,
		MultiSelectScoring:    MultiSelectScoringAllOrNothing,
		Questions: []AssignmentQuestion{
			{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "A"}, // Intentionally wrong key A first
			{ID: "q2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"A. 2", "B. 3", "C. 4"}, AllowMultiple: true, AnswerKey: "A,B"},
		},
	})
	if err != nil {
		t.Fatalf("CreateClassAssignment failed: %v", err)
	}
	asgID := created["id"].(string)

	// 2. Before StartAssignmentAttempt:
	//    - Student ListClassAssignments & GetAssignmentDetail must mask questions
	//    - Student SubmitAssignment & SaveSubmissionDraft must return 400 QUIZ_NOT_STARTED
	//    - Teacher GetAssignmentDetail remains unmasked
	classListBefore, err := svc.ListClassAssignments(ctx, student, "cls_mid_8a")
	if err != nil {
		t.Fatalf("ListClassAssignments before start failed: %v", err)
	}
	foundBefore := false
	for _, item := range classListBefore {
		if item["id"] == asgID {
			foundBefore = true
			if locked, _ := item["questionsLocked"].(bool); !locked {
				t.Fatalf("ListClassAssignments before start: expected questionsLocked=true")
			}
			if qCount, _ := item["questionCount"].(int); qCount != 2 {
				t.Fatalf("ListClassAssignments before start: expected questionCount=2, got %v", item["questionCount"])
			}
			if qs, ok := item["questions"].([]AssignmentQuestion); !ok || len(qs) != 0 {
				t.Fatalf("ListClassAssignments before start: expected empty questions, got %#v", item["questions"])
			}
		}
	}
	if !foundBefore {
		t.Fatalf("expected created assignment %s in ListClassAssignments", asgID)
	}

	detailBefore, err := svc.GetAssignmentDetail(ctx, student, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail before start failed: %v", err)
	}
	if locked, _ := detailBefore["questionsLocked"].(bool); !locked {
		t.Fatalf("GetAssignmentDetail before start: expected questionsLocked=true")
	}
	if qs, ok := detailBefore["questions"].([]AssignmentQuestion); !ok || len(qs) != 0 {
		t.Fatalf("GetAssignmentDetail before start: expected empty questions, got %#v", detailBefore["questions"])
	}
	if detailBefore["startedAt"] != (*string)(nil) && detailBefore["startedAt"] != nil {
		t.Fatalf("GetAssignmentDetail before start: expected nil startedAt, got %#v", detailBefore["startedAt"])
	}

	teacherDetail, err := svc.GetAssignmentDetail(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("teacher GetAssignmentDetail failed: %v", err)
	}
	if qs, ok := teacherDetail["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
		t.Fatalf("teacher should always see 2 questions, got %#v", teacherDetail["questions"])
	}

	if _, err := svc.SubmitAssignment(ctx, student, asgID, SubmitAssignmentInput{
		QuizAnswers: []map[string]any{{"questionId": "q1", "answer": "B"}},
	}); !isAPIErrorCode(err, http.StatusBadRequest, "QUIZ_NOT_STARTED", nil) {
		t.Fatalf("SubmitAssignment before start: expected 400 QUIZ_NOT_STARTED, got %v", err)
	}
	if _, err := svc.SaveSubmissionDraft(ctx, student, asgID, CloudDraftInput{
		AnswerText:  "未开考草稿",
		QuizAnswers: map[string]string{"q1": "B"},
	}); !isAPIErrorCode(err, http.StatusBadRequest, "QUIZ_NOT_STARTED", nil) {
		t.Fatalf("SaveSubmissionDraft before start: expected 400 QUIZ_NOT_STARTED, got %v", err)
	}

	// 3. Start attempt -> returns unlocked questions, activates exam AI lock, and unlocks detail/list
	startRes, err := svc.StartAssignmentAttempt(ctx, student, asgID)
	if err != nil {
		t.Fatalf("StartAssignmentAttempt failed: %v", err)
	}
	if locked, _ := startRes["questionsLocked"].(bool); locked {
		t.Fatalf("StartAssignmentAttempt: expected questionsLocked=false")
	}
	if qs, ok := startRes["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
		t.Fatalf("StartAssignmentAttempt: expected 2 unlocked questions, got %#v", startRes["questions"])
	}
	if lockErr := CheckStudentActiveTimedQuizLock(ctx, pool, student); !isAPIErrorCode(lockErr, http.StatusForbidden, ErrCodeExamInProgressAILocked, nil) {
		t.Fatalf("expected active exam lock 403 after start, got %v", lockErr)
	}

	// 3b. SaveSubmissionDraft rejects foreign/wrong-category attachment keys and accepts student's own homework key
	foreignKey := "schools/sch_triedu_01/homework/usr_student_other/stolen.pdf"
	if _, err := svc.SaveSubmissionDraft(ctx, student, asgID, CloudDraftInput{
		AnswerText:    "非法附件草稿",
		AttachmentKey: &foreignKey,
	}); err == nil {
		t.Fatalf("expected SaveSubmissionDraft to reject foreign student's attachment key")
	}
	wrongCatKey := "schools/sch_triedu_01/messages/usr_student_01/msg.pdf"
	if _, err := svc.SaveSubmissionDraft(ctx, student, asgID, CloudDraftInput{
		AnswerText:    "错误分类附件草稿",
		AttachmentKey: &wrongCatKey,
	}); err == nil {
		t.Fatalf("expected SaveSubmissionDraft to reject non-homework category attachment key")
	}

	ownValidKey := "schools/sch_triedu_01/homework/usr_student_01/draft_note.pdf"
	if _, err := svc.SaveSubmissionDraft(ctx, student, asgID, CloudDraftInput{
		AnswerText:         "草稿备注",
		QuizAnswers:        map[string]string{"q1": "B", "q2": "A"},
		AttachmentKey:      &ownValidKey,
		FlaggedQuestionIDs: []string{"q2"},
	}); err != nil {
		t.Fatalf("SaveSubmissionDraft failed: %v", err)
	}
	detail, err := svc.GetAssignmentDetail(ctx, student, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail failed: %v", err)
	}
	if locked, _ := detail["questionsLocked"].(bool); locked {
		t.Fatalf("GetAssignmentDetail after start: expected questionsLocked=false")
	}
	if qs, ok := detail["questions"].([]AssignmentQuestion); !ok || len(qs) != 2 {
		t.Fatalf("GetAssignmentDetail after start: expected 2 questions, got %#v", detail["questions"])
	}
	if detail["startedAt"] == nil {
		t.Fatalf("GetAssignmentDetail after start: expected non-nil startedAt")
	}
	draft, ok := detail["cloudDraft"].(*CloudDraftPayload)
	if !ok || draft == nil || draft.QuizAnswers["q1"] != "B" || draft.AttachmentKey == nil || *draft.AttachmentKey != ownValidKey {
		t.Fatalf("expected cloudDraft with q1=B and validated attachmentKey, got %#v", detail["cloudDraft"])
	}

	// 3c. Draft save on expired timed quiz with latePolicy='block' -> rejected 400 TIME_LIMIT_EXCEEDED
	createdBlock, _, err := svc.CreateClassAssignment(ctx, teacher, "cls_mid_8a", CreateAssignmentInput{
		TitleZh:               "严格限时测验",
		AssignmentType:        "quiz",
		DueAt:                 dueFuture,
		MaxScore:              10,
		Status:                "published",
		TimeLimitMinutes:      &timeLimit,
		TimeLimitGraceSeconds: &graceSec,
		LatePolicy:            "block",
		Questions: []AssignmentQuestion{
			{ID: "qb1", Prompt: "1+1=?", Points: 10, Type: "multiple-choice", Options: []string{"1", "2"}, AnswerKey: "B"},
		},
	})
	if err != nil {
		t.Fatalf("CreateClassAssignment(block) failed: %v", err)
	}
	blockAsgID := createdBlock["id"].(string)
	if _, err := svc.StartAssignmentAttempt(ctx, student, blockAsgID); err != nil {
		t.Fatalf("StartAssignmentAttempt(block) failed: %v", err)
	}
	if _, err := pool.Exec(
		ctx,
		`UPDATE submissions SET started_at = NOW() - INTERVAL '12 minutes' WHERE assignment_id = $1 AND student_user_id = $2`,
		blockAsgID, student.ID,
	); err != nil {
		t.Fatalf("backdate block started_at: %v", err)
	}
	if _, err := svc.SaveSubmissionDraft(ctx, student, blockAsgID, CloudDraftInput{
		AnswerText: "超时草稿",
	}); !isAPIErrorCode(err, http.StatusBadRequest, "TIME_LIMIT_EXCEEDED", nil) {
		t.Fatalf("SaveSubmissionDraft past block time limit: expected 400 TIME_LIMIT_EXCEEDED, got %v", err)
	}

	// 4. Backdate started_at by 12 minutes to simulate local clock tampering beyond 10m + 15s grace
	if _, err := pool.Exec(
		ctx,
		`UPDATE submissions SET started_at = NOW() - INTERVAL '12 minutes' WHERE assignment_id = $1 AND student_user_id = $2`,
		asgID, student.ID,
	); err != nil {
		t.Fatalf("backdate started_at: %v", err)
	}

	subRes, err := svc.SubmitAssignment(ctx, student, asgID, SubmitAssignmentInput{
		QuizAnswers: []map[string]any{
			{"questionId": "q1", "answer": "B"},
			{"questionId": "q2", "answer": "A"},
		},
	})
	if err != nil {
		t.Fatalf("SubmitAssignment failed: %v", err)
	}
	if timedOut, _ := subRes["timedOut"].(bool); !timedOut {
		t.Fatalf("expected timedOut=true on overdue timed submission, got %+v", subRes)
	}
	if released, _ := subRes["answersReleased"].(bool); released {
		t.Fatalf("expected answersReleased=false before manual release")
	}

	// 4. Teacher fixes answer key (q1 -> B) and switches to half_for_partial, then previews & executes regrade
	if _, err := svc.UpdateAssignment(ctx, teacher, asgID, CreateAssignmentInput{
		MultiSelectScoring: MultiSelectScoringHalfForPartial,
		Questions: []AssignmentQuestion{
			{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "B"},
			{ID: "q2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"A. 2", "B. 3", "C. 4"}, AllowMultiple: true, AnswerKey: "A,B"},
		},
	}); err != nil {
		t.Fatalf("UpdateAssignment failed: %v", err)
	}

	preview, err := svc.PreviewRegradeAssignment(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("PreviewRegradeAssignment failed: %v", err)
	}
	if preview.AffectedCount != 1 || preview.Items[0].NewScore == nil || math.Abs(*preview.Items[0].NewScore-15.0) > 1e-6 {
		t.Fatalf("expected preview newScore=15 (10 + 5 partial), got %+v", preview)
	}

	execRes, err := svc.ExecuteRegradeAssignment(ctx, teacher, asgID)
	if err != nil {
		t.Fatalf("ExecuteRegradeAssignment failed: %v", err)
	}
	if !execRes.Executed || execRes.AffectedCount != 1 {
		t.Fatalf("expected executed=true affected=1, got %+v", execRes)
	}
	var persistedScore, persistedObjScore *float64
	if err := pool.QueryRow(
		ctx,
		`SELECT score, auto_objective_score FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		asgID, student.ID,
	).Scan(&persistedScore, &persistedObjScore); err != nil {
		t.Fatalf("query persisted regrade score failed: %v", err)
	}
	if persistedScore == nil || math.Abs(*persistedScore-15.0) > 1e-6 || persistedObjScore == nil || math.Abs(*persistedObjScore-15.0) > 1e-6 {
		t.Fatalf("expected persisted score=15 and auto_objective_score=15, got score=%v obj=%v", persistedScore, persistedObjScore)
	}

	// 5. Teacher manually releases answers -> student now sees answerKey
	if _, err := svc.ReleaseAssignmentAnswers(ctx, teacher, asgID); err != nil {
		t.Fatalf("ReleaseAssignmentAnswers failed: %v", err)
	}
	detailAfterRelease, err := svc.GetAssignmentDetail(ctx, student, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail after release failed: %v", err)
	}
	if released, _ := detailAfterRelease["answersReleased"].(bool); !released {
		t.Fatalf("expected answersReleased=true after teacher release")
	}
}

type recordedRegradeExec struct {
	sql  string
	args []any
}

type recordingRegradeTx struct {
	pgx.Tx
	calls   []recordedRegradeExec
	failAt  int
	failErr error
}

func (f *recordingRegradeTx) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	if f.failAt > 0 && len(f.calls)+1 == f.failAt {
		return pgconn.CommandTag{}, f.failErr
	}
	argsCopy := make([]any, len(arguments))
	copy(argsCopy, arguments)
	f.calls = append(f.calls, recordedRegradeExec{sql: sql, args: argsCopy})
	return pgconn.NewCommandTag("UPDATE"), nil
}

type noopRegradeTx struct {
	pgx.Tx
}

func (n *noopRegradeTx) Exec(_ context.Context, _ string, _ ...any) (pgconn.CommandTag, error) {
	return pgconn.NewCommandTag("UPDATE"), nil
}

func TestExecRegradeSubmissionBatchUpdates(t *testing.T) {
	t.Run("EmptyPlanSkipsExec", func(t *testing.T) {
		tx := &recordingRegradeTx{}
		if err := execRegradeSubmissionBatchUpdates(context.Background(), tx, nil); err != nil {
			t.Fatalf("expected nil error for empty plan, got %v", err)
		}
		if len(tx.calls) != 0 {
			t.Fatalf("expected 0 SQL executions for empty plan, got %d", len(tx.calls))
		}
	})

	t.Run("SortsBySubmissionIDAndPreservesNilSemantics", func(t *testing.T) {
		s15 := 15.0
		s20 := 20.0
		obj10 := 10.0
		obj15 := 15.0
		fb := "自动评分完成"
		summaryJSON := `{"totalObjective":1}`
		qScoresJSON := `[{"questionId":"q1","score":15}]`

		plan := []computedRegradePlanItem{
			{
				Preview:            RegradePreviewItem{SubmissionID: "sub_03", Changed: true},
				NextScore:          &s15,
				NextFeedback:       &fb,
				NextLatePenalty:    2.5,
				NextAutoObjScore:   &obj15,
				NextAutoSummary:    &summaryJSON,
				NextQuestionScores: &qScoresJSON,
			},
			{
				Preview:            RegradePreviewItem{SubmissionID: "sub_01", Changed: true},
				NextScore:          nil,
				NextFeedback:       nil,
				NextLatePenalty:    5.0,
				NextAutoObjScore:   &obj10,
				NextAutoSummary:    &summaryJSON,
				NextQuestionScores: nil,
			},
			{
				Preview:            RegradePreviewItem{SubmissionID: "sub_02", Changed: false},
				NextScore:          &s20,
				NextFeedback:       nil,
				NextLatePenalty:    0.0,
				NextAutoObjScore:   nil,
				NextAutoSummary:    nil,
				NextQuestionScores: nil,
			},
		}

		tx := &recordingRegradeTx{}
		if err := execRegradeSubmissionBatchUpdates(context.Background(), tx, plan); err != nil {
			t.Fatalf("execRegradeSubmissionBatchUpdates failed: %v", err)
		}
		if len(tx.calls) != 1 {
			t.Fatalf("expected 1 batch UPDATE call, got %d", len(tx.calls))
		}

		// Verify caller's plan order was not mutated
		if plan[0].Preview.SubmissionID != "sub_03" || plan[1].Preview.SubmissionID != "sub_01" || plan[2].Preview.SubmissionID != "sub_02" {
			t.Fatalf("caller plan slice order was mutated: %v, %v, %v", plan[0].Preview.SubmissionID, plan[1].Preview.SubmissionID, plan[2].Preview.SubmissionID)
		}

		call := tx.calls[0]
		for _, wantFragment := range []string{
			"FROM UNNEST(",
			"COALESCE(v.feedback, s.feedback)",
			"COALESCE(v.question_scores_json, s.question_scores_json)",
			"CASE WHEN v.score IS NOT NULL THEN v.late_penalty_applied ELSE s.late_penalty_applied END",
		} {
			if !strings.Contains(call.sql, wantFragment) {
				t.Fatalf("expected SQL to contain %q, got:\n%s", wantFragment, call.sql)
			}
		}

		if len(call.args) != 7 {
			t.Fatalf("expected 7 UNNEST slice arguments, got %d", len(call.args))
		}
		ids := call.args[0].([]string)
		scores := call.args[1].([]*float64)
		feedbacks := call.args[2].([]*string)
		autoObjScores := call.args[3].([]*float64)
		autoSummaries := call.args[4].([]*string)
		questionScores := call.args[5].([]*string)
		latePenalties := call.args[6].([]float64)

		if len(ids) != 3 || ids[0] != "sub_01" || ids[1] != "sub_02" || ids[2] != "sub_03" {
			t.Fatalf("expected IDs sorted ascending [sub_01 sub_02 sub_03], got %v", ids)
		}
		if scores[0] != nil || scores[1] == nil || *scores[1] != 20.0 || scores[2] == nil || *scores[2] != 15.0 {
			t.Fatalf("unexpected scores slice: %#v", scores)
		}
		if feedbacks[0] != nil || feedbacks[1] != nil || feedbacks[2] == nil || *feedbacks[2] != fb {
			t.Fatalf("unexpected feedbacks slice: %#v", feedbacks)
		}
		if autoObjScores[0] == nil || *autoObjScores[0] != 10.0 || autoObjScores[1] != nil || autoObjScores[2] == nil || *autoObjScores[2] != 15.0 {
			t.Fatalf("unexpected autoObjScores slice: %#v", autoObjScores)
		}
		if autoSummaries[0] == nil || *autoSummaries[0] != summaryJSON || autoSummaries[1] != nil || autoSummaries[2] == nil || *autoSummaries[2] != summaryJSON {
			t.Fatalf("unexpected autoSummaries slice: %#v", autoSummaries)
		}
		if questionScores[0] != nil || questionScores[1] != nil || questionScores[2] == nil || *questionScores[2] != qScoresJSON {
			t.Fatalf("unexpected questionScores slice: %#v", questionScores)
		}
		if latePenalties[0] != 5.0 || latePenalties[1] != 0.0 || latePenalties[2] != 2.5 {
			t.Fatalf("unexpected latePenalties slice: %v", latePenalties)
		}
	})

	t.Run("ChunkSplittingAboveBatchSize", func(t *testing.T) {
		total := regradeBulkBatchSize + 1
		plan := make([]computedRegradePlanItem, total)
		for i := range total {
			// Insert in reverse order to verify global sorting before chunking
			seq := total - i
			sc := float64(seq % 100)
			plan[i] = computedRegradePlanItem{
				Preview:   RegradePreviewItem{SubmissionID: fmt.Sprintf("sub_%04d", seq), Changed: true},
				NextScore: &sc,
			}
		}

		tx := &recordingRegradeTx{}
		if err := execRegradeSubmissionBatchUpdates(context.Background(), tx, plan); err != nil {
			t.Fatalf("execRegradeSubmissionBatchUpdates(1001) failed: %v", err)
		}

		wantChunks := (total + regradeBulkBatchSize - 1) / regradeBulkBatchSize
		if len(tx.calls) != wantChunks {
			t.Fatalf("expected %d chunked UPDATE calls for %d items, got %d", wantChunks, total, len(tx.calls))
		}
		firstIDs := tx.calls[0].args[0].([]string)
		secondIDs := tx.calls[1].args[0].([]string)
		if len(firstIDs) != regradeBulkBatchSize || len(secondIDs) != 1 {
			t.Fatalf("expected chunk sizes [%d, 1], got [%d, %d]", regradeBulkBatchSize, len(firstIDs), len(secondIDs))
		}
		if firstIDs[0] != "sub_0001" || firstIDs[len(firstIDs)-1] != fmt.Sprintf("sub_%04d", regradeBulkBatchSize) || secondIDs[0] != fmt.Sprintf("sub_%04d", total) {
			t.Fatalf("unexpected chunk boundary IDs: first=[%s..%s] second=[%s]", firstIDs[0], firstIDs[len(firstIDs)-1], secondIDs[0])
		}
	})

	t.Run("PropagatesChunkError", func(t *testing.T) {
		total := regradeBulkBatchSize + 1
		plan := make([]computedRegradePlanItem, total)
		for i := range total {
			plan[i] = computedRegradePlanItem{
				Preview: RegradePreviewItem{SubmissionID: fmt.Sprintf("sub_%04d", i+1)},
			}
		}
		wantErr := errors.New("simulated chunk failure")
		tx := &recordingRegradeTx{failAt: 2, failErr: wantErr}
		err := execRegradeSubmissionBatchUpdates(context.Background(), tx, plan)
		if !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
		if len(tx.calls) != 1 {
			t.Fatalf("expected execution to stop after first chunk on second chunk error, got %d recorded calls", len(tx.calls))
		}
	})
}

func countSubmissionUpdateSQLs(sqls []string) int {
	count := 0
	for _, q := range sqls {
		upper := strings.ToUpper(strings.TrimSpace(q))
		if strings.HasPrefix(upper, "UPDATE SUBMISSIONS") {
			count++
		}
	}
	return count
}

func TestExecuteRegradeAssignment_BatchUNNEST_PGIntegration(t *testing.T) {
	pool, tracer, ctx := setupTracedGradebookTestPool(t)
	cls := seedIsolatedGradebookClass(t, ctx, pool, 300)

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	svc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	svc.SetAuditService(auditSvc)

	dueFuture := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)

	// 1. Empty plan (0 submissions): skips UPDATE submissions, still writes assignment.regrade audit log.
	createdEmpty, _, err := svc.CreateClassAssignment(ctx, cls.teacher, cls.classID, CreateAssignmentInput{
		TitleZh:            "空提交重判测试",
		AssignmentType:     "quiz",
		DueAt:              dueFuture,
		MaxScore:           20,
		Status:             "published",
		MultiSelectScoring: MultiSelectScoringAllOrNothing,
		Questions: []AssignmentQuestion{
			{ID: "q1", Prompt: "1+1=?", Points: 20, Type: "multiple-choice", Options: []string{"A. 1", "B. 2"}, AnswerKey: "B"},
		},
	})
	if err != nil {
		t.Fatalf("CreateClassAssignment(empty) failed: %v", err)
	}
	emptyAsgID := createdEmpty["id"].(string)

	tracer.Reset()
	emptyRes, err := svc.ExecuteRegradeAssignment(ctx, cls.teacher, emptyAsgID)
	if err != nil {
		t.Fatalf("ExecuteRegradeAssignment(empty) failed: %v", err)
	}
	if !emptyRes.Executed || emptyRes.TotalSubmissions != 0 || emptyRes.AffectedCount != 0 {
		t.Fatalf("unexpected empty regrade result: %+v", emptyRes)
	}
	if gotUpdates := countSubmissionUpdateSQLs(tracer.TxCoreSQLs()); gotUpdates != 0 {
		t.Fatalf("expected 0 UPDATE submissions SQL statements for empty plan, got %d", gotUpdates)
	}
	var auditCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM security_audit_logs WHERE action = 'assignment.regrade' AND resource_id = $1`, emptyAsgID).Scan(&auditCount); err != nil || auditCount != 1 {
		t.Fatalf("expected 1 assignment.regrade audit log for empty plan, got count=%d err=%v", auditCount, err)
	}

	// 2. Null preservation (COALESCE & CASE WHEN v.score IS NOT NULL) against real PostgreSQL 16.
	subKeepID := auth.NewID("sub", 10)
	subUpdateID := auth.NewID("sub", 10)
	existingFeedback := "教师原有评语"
	existingQScores := `[{"questionId":"q_subj","score":8,"maxPoints":10,"autoGraded":false,"comment":"保留评语"}]`
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, question_scores_json, late_penalty_applied)
		 VALUES
		   ($1, $2, $3, '', 'submitted', NULL, $4, $5, 3.5),
		   ($6, $2, $7, '', 'graded', 10, '旧自动评语', $5, 0)`,
		subKeepID, emptyAsgID, cls.studentIDs[0], existingFeedback, existingQScores,
		subUpdateID, cls.studentIDs[1],
	); err != nil {
		t.Fatalf("seed null-preservation submissions failed: %v", err)
	}

	newScore := 18.0
	newObjScore := 10.0
	newSummary := `{"totalObjective":1,"correctCount":1}`
	if err := repository.WithTxInternal(ctx, pool, "begin", "commit", func(tx pgx.Tx) error {
		return execRegradeSubmissionBatchUpdates(ctx, tx, []computedRegradePlanItem{
			{
				Preview:            RegradePreviewItem{SubmissionID: subKeepID},
				NextScore:          nil,
				NextFeedback:       nil,
				NextLatePenalty:    9.0,
				NextAutoObjScore:   &newObjScore,
				NextAutoSummary:    &newSummary,
				NextQuestionScores: nil,
			},
			{
				Preview:            RegradePreviewItem{SubmissionID: subUpdateID},
				NextScore:          &newScore,
				NextFeedback:       nil,
				NextLatePenalty:    2.0,
				NextAutoObjScore:   &newObjScore,
				NextAutoSummary:    &newSummary,
				NextQuestionScores: nil,
			},
		})
	}); err != nil {
		t.Fatalf("execRegradeSubmissionBatchUpdates(null-preservation) failed: %v", err)
	}

	var keepScore *float64
	var keepFeedback, keepQScores *string
	var keepPenalty float64
	if err := pool.QueryRow(
		ctx,
		`SELECT score, feedback, question_scores_json, late_penalty_applied FROM submissions WHERE id = $1`,
		subKeepID,
	).Scan(&keepScore, &keepFeedback, &keepQScores, &keepPenalty); err != nil {
		t.Fatalf("query subKeepID failed: %v", err)
	}
	if keepScore != nil || keepFeedback == nil || *keepFeedback != existingFeedback || keepQScores == nil || *keepQScores != existingQScores || math.Abs(keepPenalty-3.5) > 1e-6 {
		t.Fatalf("COALESCE / CASE semantics broken for nil score row: score=%v feedback=%v qScores=%v penalty=%v", keepScore, keepFeedback, keepQScores, keepPenalty)
	}

	var updScore *float64
	var updFeedback *string
	var updPenalty float64
	if err := pool.QueryRow(
		ctx,
		`SELECT score, feedback, late_penalty_applied FROM submissions WHERE id = $1`,
		subUpdateID,
	).Scan(&updScore, &updFeedback, &updPenalty); err != nil {
		t.Fatalf("query subUpdateID failed: %v", err)
	}
	if updScore == nil || math.Abs(*updScore-18.0) > 1e-6 || updFeedback == nil || *updFeedback != "旧自动评语" || math.Abs(updPenalty-2.0) > 1e-6 {
		t.Fatalf("unexpected updated row state: score=%v feedback=%v penalty=%v", updScore, updFeedback, updPenalty)
	}

	// 3. Regression tests for 100 and 300 submissions: verify exact SQL count = ceil(N / regradeBulkBatchSize)
	for _, n := range []int{100, 300} {
		t.Run(fmt.Sprintf("Submissions_%d", n), func(t *testing.T) {
			created, _, err := svc.CreateClassAssignment(ctx, cls.teacher, cls.classID, CreateAssignmentInput{
				TitleZh:            fmt.Sprintf("批量重判压测_%d", n),
				AssignmentType:     "quiz",
				DueAt:              dueFuture,
				MaxScore:           20,
				Status:             "published",
				LatePolicy:         "allow",
				MultiSelectScoring: MultiSelectScoringAllOrNothing,
				Questions: []AssignmentQuestion{
					{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "A"},
					{ID: "q2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"A. 2", "B. 3", "C. 4"}, AllowMultiple: true, AnswerKey: "A,B"},
				},
			})
			if err != nil {
				t.Fatalf("CreateClassAssignment(%d) failed: %v", n, err)
			}
			asgID := created["id"].(string)

			subIDs := make([]string, n)
			stuIDs := make([]string, n)
			for i := range n {
				// Reverse submission ID lexicographical order relative to student display_name
				// so we also verify summary.Items keeps display_name ASC order.
				subIDs[i] = fmt.Sprintf("sub_regrade_%d_%04d", n, n-i)
				stuIDs[i] = cls.studentIDs[i]
			}
			if _, err := pool.Exec(
				ctx,
				`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, auto_objective_score, answers_json)
				 SELECT id, $1::text, stu_id, '', 'graded', 0, 0, '[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"A"}]'
				 FROM UNNEST($2::text[], $3::text[]) AS t(id, stu_id)`,
				asgID, subIDs, stuIDs,
			); err != nil {
				t.Fatalf("seed %d submissions failed: %v", n, err)
			}

			if _, err := svc.UpdateAssignment(ctx, cls.teacher, asgID, CreateAssignmentInput{
				MultiSelectScoring: MultiSelectScoringHalfForPartial,
				Questions: []AssignmentQuestion{
					{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "B"},
					{ID: "q2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"A. 2", "B. 3", "C. 4"}, AllowMultiple: true, AnswerKey: "A,B"},
				},
			}); err != nil {
				t.Fatalf("UpdateAssignment(%d) failed: %v", n, err)
			}

			tracer.Reset()
			started := time.Now()
			res, err := svc.ExecuteRegradeAssignment(ctx, cls.teacher, asgID)
			elapsed := time.Since(started)
			if err != nil {
				t.Fatalf("ExecuteRegradeAssignment(%d) failed: %v", n, err)
			}

			wantBatches := (n + regradeBulkBatchSize - 1) / regradeBulkBatchSize
			gotUpdates := countSubmissionUpdateSQLs(tracer.TxCoreSQLs())
			t.Logf("ExecuteRegradeAssignment(%d): updateSQLs=%d (want=%d), totalTxCoreSQLs=%d, elapsed=%v",
				n, gotUpdates, wantBatches, tracer.TxCoreCount(), elapsed)
			if gotUpdates != wantBatches {
				t.Fatalf("expected exactly %d batch UPDATE submissions statements for %d submissions, got %d (regression to per-row updates?)", wantBatches, n, gotUpdates)
			}
			if !res.Executed || res.TotalSubmissions != n || res.AffectedCount != n || len(res.Items) != n {
				t.Fatalf("unexpected regrade summary for %d submissions: executed=%v total=%d affected=%d items=%d",
					n, res.Executed, res.TotalSubmissions, res.AffectedCount, len(res.Items))
			}
			// Verify summary.Items retains ORDER BY u.display_name ASC order (student 0 first, not sorted by reversed submission ID).
			if res.Items[0].StudentID != cls.studentIDs[0] || res.Items[n-1].StudentID != cls.studentIDs[n-1] {
				t.Fatalf("summary.Items order altered: first=%s want=%s, last=%s want=%s",
					res.Items[0].StudentID, cls.studentIDs[0], res.Items[n-1].StudentID, cls.studentIDs[n-1])
			}

			var updatedCount int
			if err := pool.QueryRow(
				ctx,
				`SELECT COUNT(*) FROM submissions WHERE assignment_id = $1 AND score = 15 AND auto_objective_score = 15`,
				asgID,
			).Scan(&updatedCount); err != nil || updatedCount != n {
				t.Fatalf("expected %d rows updated to score=15, got %d (err=%v)", n, updatedCount, err)
			}
		})
	}
}

func BenchmarkExecuteRegradeAssignment(b *testing.B) {
	for _, n := range []int{100, 300, 1001} {
		b.Run(fmt.Sprintf("BatchHelper/%d", n), func(b *testing.B) {
			score := 15.0
			objScore := 15.0
			fb := "自动评分完成"
			summaryJSON := `{"totalObjective":2,"correctCount":2}`
			qScoresJSON := `[{"questionId":"q1","score":10},{"questionId":"q2","score":5}]`

			plan := make([]computedRegradePlanItem, n)
			for i := range n {
				plan[i] = computedRegradePlanItem{
					Preview: RegradePreviewItem{
						SubmissionID: fmt.Sprintf("sub_bench_%04d", n-i),
						Changed:      true,
					},
					NextScore:          &score,
					NextFeedback:       &fb,
					NextLatePenalty:    0,
					NextAutoObjScore:   &objScore,
					NextAutoSummary:    &summaryJSON,
					NextQuestionScores: &qScoresJSON,
				}
			}

			tx := &noopRegradeTx{}
			ctx := context.Background()
			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				if err := execRegradeSubmissionBatchUpdates(ctx, tx, plan); err != nil {
					b.Fatalf("execRegradeSubmissionBatchUpdates failed: %v", err)
				}
			}
		})
	}

	b.Run("Postgres", func(b *testing.B) {
		testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
		if testDSN == "" {
			b.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 regrade benchmark")
		}

		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		defer cancel()

		adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
		if err != nil {
			b.Fatalf("OpenPostgres(admin): %v", err)
		}
		defer adminPool.Close()

		schemaName := fmt.Sprintf("bench_regrade_%d", time.Now().UTC().UnixNano())
		if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
			b.Fatalf("create schema: %v", err)
		}
		defer func() {
			cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cleanCancel()
			_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
		}()

		poolCfg, err := pgxpool.ParseConfig(testDSN)
		if err != nil {
			b.Fatalf("ParseConfig: %v", err)
		}
		poolCfg.MaxConns = 8
		poolCfg.MinConns = 2
		if poolCfg.ConnConfig.RuntimeParams == nil {
			poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
		}
		poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

		pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
		if err != nil {
			b.Fatalf("pgxpool.NewWithConfig: %v", err)
		}
		defer pool.Close()

		if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
			b.Fatalf("RunMigrations: %v", err)
		}

		var schoolID, teacherID string
		if err := pool.QueryRow(ctx, `SELECT school_id, homeroom_teacher_id FROM grades_classes WHERE id = 'cls_mid_8a' LIMIT 1`).Scan(&schoolID, &teacherID); err != nil {
			b.Fatalf("load seeded school/teacher: %v", err)
		}
		classID := auth.NewID("cls", 10)
		courseID := auth.NewID("crs", 10)
		if _, err := pool.Exec(ctx,
			`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
			 VALUES ($1, $2, 'middle', 8, '重判基准班', 'Regrade Bench Class', '2026-2027', $3)`,
			classID, schoolID, teacherID,
		); err != nil {
			b.Fatalf("insert bench class: %v", err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
			 VALUES ($1, $2, $3, $4, 'MATH-RG', '数学', 'Math', 'middle')`,
			courseID, schoolID, classID, teacherID,
		); err != nil {
			b.Fatalf("insert bench course: %v", err)
		}

		const maxStudents = 300
		stuIDs := make([]string, maxStudents)
		emails := make([]string, maxStudents)
		namesZh := make([]string, maxStudents)
		namesEn := make([]string, maxStudents)
		enrollIDs := make([]string, maxStudents)
		for i := range maxStudents {
			stuIDs[i] = fmt.Sprintf("usr_rg_%s_%03d", classID, i)
			emails[i] = fmt.Sprintf("%s@test.edu", stuIDs[i])
			namesZh[i] = fmt.Sprintf("基准学生%03d", i+1)
			namesEn[i] = fmt.Sprintf("Bench Student %03d", i+1)
			enrollIDs[i] = fmt.Sprintf("ce_%s", stuIDs[i])
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
			 SELECT id, $1::text, email, name_zh, name_en, 'student', 'active'
			 FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, email, name_zh, name_en)`,
			schoolID, stuIDs, emails, namesZh, namesEn,
		); err != nil {
			b.Fatalf("seed bench students: %v", err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id)
			 SELECT ce_id, $1::text, uid FROM UNNEST($2::text[], $3::text[]) AS t(ce_id, uid)`,
			classID, enrollIDs, stuIDs,
		); err != nil {
			b.Fatalf("seed bench enrollments: %v", err)
		}

		asgRepo := repository.NewAssignmentRepository(pool)
		classRepo := repository.NewClassRepository(pool)
		commRepo := repository.NewCommunicationRepository(pool)
		auditSvc := NewAuditService(repository.NewAuditRepository(pool))
		svc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
		svc.SetAuditService(auditSvc)
		teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
		dueFuture := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)

		for _, n := range []int{100, 300} {
			b.Run(fmt.Sprintf("%d", n), func(b *testing.B) {
				created, _, err := svc.CreateClassAssignment(ctx, teacher, classID, CreateAssignmentInput{
					TitleZh:            fmt.Sprintf("重判基准_%d", n),
					AssignmentType:     "quiz",
					DueAt:              dueFuture,
					MaxScore:           20,
					Status:             "published",
					MultiSelectScoring: MultiSelectScoringHalfForPartial,
					Questions: []AssignmentQuestion{
						{ID: "q1", Prompt: "2+2=?", Points: 10, Type: "multiple-choice", Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "B"},
						{ID: "q2", Prompt: "Primes", Points: 10, Type: "multiple-choice", Options: []string{"A. 2", "B. 3", "C. 4"}, AllowMultiple: true, AnswerKey: "A,B"},
					},
				})
				if err != nil {
					b.Fatalf("CreateClassAssignment(%d): %v", n, err)
				}
				asgID := created["id"].(string)

				subIDs := make([]string, n)
				for i := range n {
					subIDs[i] = fmt.Sprintf("sub_b_%d_%04d", n, i)
				}
				if _, err := pool.Exec(ctx,
					`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, auto_objective_score, answers_json)
					 SELECT id, $1::text, stu_id, '', 'graded', 0, 0, '[{"questionId":"q1","answer":"B"},{"questionId":"q2","answer":"A"}]'
					 FROM UNNEST($2::text[], $3::text[]) AS t(id, stu_id)`,
					asgID, subIDs, stuIDs[:n],
				); err != nil {
					b.Fatalf("seed bench submissions(%d): %v", n, err)
				}

				b.ReportAllocs()
				b.ResetTimer()
				for b.Loop() {
					if _, err := svc.ExecuteRegradeAssignment(ctx, teacher, asgID); err != nil {
						b.Fatalf("ExecuteRegradeAssignment(%d): %v", n, err)
					}
				}
			})
		}
	})
}

func TestIsTimedQuizLockActive_GraceAndLatePolicies(t *testing.T) {
	startedAt := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)

	t.Run("non-timed or zero started_at is inactive", func(t *testing.T) {
		if IsTimedQuizLockActive(TimedQuizLockPolicyInput{
			StartedAt:        startedAt,
			TimeLimitMinutes: 0,
			LatePolicy:       "allow",
			DueAt:            startedAt.Add(2 * time.Hour),
		}, startedAt.Add(1*time.Minute)) {
			t.Fatalf("expected TimeLimitMinutes=0 to be inactive")
		}
		if IsTimedQuizLockActive(TimedQuizLockPolicyInput{
			StartedAt:        time.Time{},
			TimeLimitMinutes: 30,
			LatePolicy:       "allow",
			DueAt:            startedAt.Add(2 * time.Hour),
		}, startedAt.Add(1*time.Minute)) {
			t.Fatalf("expected zero StartedAt to be inactive")
		}
	})

	t.Run("block policy stays locked during default/custom grace and unlocks immediately after", func(t *testing.T) {
		cases := []struct {
			name      string
			graceSec  int
			wantGrace time.Duration
		}{
			{"negative_defaults_to_30s", -1, 30 * time.Second},
			{"explicit_zero_grace", 0, 0},
			{"default_30s", 30, 30 * time.Second},
			{"max_600s", MaxTimeLimitGraceSeconds, 600 * time.Second},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				in := TimedQuizLockPolicyInput{
					StartedAt:             startedAt,
					TimeLimitMinutes:      20,
					TimeLimitGraceSeconds: tc.graceSec,
					LatePolicy:            "block",
					DueAt:                 startedAt.Add(24 * time.Hour),
				}
				graceDeadline := startedAt.Add(20*time.Minute + tc.wantGrace)
				if !IsTimedQuizLockActive(in, graceDeadline) {
					t.Fatalf("expected lock active at exact grace deadline %v", graceDeadline)
				}
				if IsTimedQuizLockActive(in, graceDeadline.Add(1*time.Second)) {
					t.Fatalf("expected lock released 1s after grace deadline under block policy")
				}

				// Verify exact alignment with EvaluateTimeLimitPolicy
				limitMin := 20
				rec := repository.AssignmentRecord{
					TimeLimitMinutes:      &limitMin,
					TimeLimitGraceSeconds: tc.graceSec,
					LatePolicy:            "block",
				}
				if _, err := EvaluateTimeLimitPolicy(rec, &startedAt, graceDeadline); err != nil {
					t.Fatalf("EvaluateTimeLimitPolicy should allow at exact grace deadline, got %v", err)
				}
				if _, err := EvaluateTimeLimitPolicy(rec, &startedAt, graceDeadline.Add(1*time.Second)); err == nil {
					t.Fatalf("EvaluateTimeLimitPolicy should reject 1s after grace deadline under block policy")
				}
			})
		}
	})

	t.Run("window policy extends lock through grace plus late_window_minutes", func(t *testing.T) {
		in := TimedQuizLockPolicyInput{
			StartedAt:             startedAt,
			TimeLimitMinutes:      20,
			TimeLimitGraceSeconds: 30,
			LatePolicy:            "window",
			LateWindowMinutes:     15,
			DueAt:                 startedAt.Add(24 * time.Hour),
		}
		graceDeadline := startedAt.Add(20*time.Minute + 30*time.Second)
		windowDeadline := graceDeadline.Add(15 * time.Minute)

		if !IsTimedQuizLockActive(in, graceDeadline.Add(10*time.Minute)) {
			t.Fatalf("expected lock active inside late window")
		}
		if !IsTimedQuizLockActive(in, windowDeadline) {
			t.Fatalf("expected lock active at exact window deadline")
		}
		if IsTimedQuizLockActive(in, windowDeadline.Add(1*time.Second)) {
			t.Fatalf("expected lock released 1s after window deadline")
		}

		// Consistency with EvaluateTimeLimitPolicy
		limitMin := 20
		rec := repository.AssignmentRecord{
			TimeLimitMinutes:      &limitMin,
			TimeLimitGraceSeconds: 30,
			LatePolicy:            "window",
			LateWindowMinutes:     15,
		}
		if _, err := EvaluateTimeLimitPolicy(rec, &startedAt, windowDeadline); err != nil {
			t.Fatalf("EvaluateTimeLimitPolicy should allow at exact window deadline, got %v", err)
		}
		if _, err := EvaluateTimeLimitPolicy(rec, &startedAt, windowDeadline.Add(1*time.Second)); err == nil {
			t.Fatalf("EvaluateTimeLimitPolicy should reject 1s after window deadline")
		}

		// window policy with LateWindowMinutes <= 0 unlocks right after grace
		inZeroWin := in
		inZeroWin.LateWindowMinutes = 0
		if IsTimedQuizLockActive(inZeroWin, graceDeadline.Add(1*time.Second)) {
			t.Fatalf("expected window policy with 0 late_window_minutes to unlock after grace")
		}
	})

	t.Run("allow and deduct policies extend to max(due_at, grace_deadline) without permanent lock", func(t *testing.T) {
		for _, policy := range []string{"allow", "deduct", ""} {
			t.Run("policy_"+policy, func(t *testing.T) {
				// due_at later than grace deadline -> locks through due_at, unlocks after due_at
				dueLater := startedAt.Add(90 * time.Minute)
				inLater := TimedQuizLockPolicyInput{
					StartedAt:             startedAt,
					TimeLimitMinutes:      20,
					TimeLimitGraceSeconds: 60,
					LatePolicy:            policy,
					DueAt:                 dueLater,
				}
				if !IsTimedQuizLockActive(inLater, startedAt.Add(45*time.Minute)) {
					t.Fatalf("policy=%q: expected lock active past grace before due_at", policy)
				}
				if !IsTimedQuizLockActive(inLater, dueLater) {
					t.Fatalf("policy=%q: expected lock active at exact due_at", policy)
				}
				if IsTimedQuizLockActive(inLater, dueLater.Add(1*time.Second)) {
					t.Fatalf("policy=%q: expected lock released after due_at to prevent permanent lock", policy)
				}

				// due_at earlier than grace deadline -> still locks through grace deadline, unlocks after
				dueEarlier := startedAt.Add(10 * time.Minute)
				inEarlier := TimedQuizLockPolicyInput{
					StartedAt:             startedAt,
					TimeLimitMinutes:      20,
					TimeLimitGraceSeconds: 60,
					LatePolicy:            policy,
					DueAt:                 dueEarlier,
				}
				graceDeadline := startedAt.Add(21 * time.Minute)
				if !IsTimedQuizLockActive(inEarlier, graceDeadline) {
					t.Fatalf("policy=%q: expected lock active through grace deadline even when due_at is earlier", policy)
				}
				if IsTimedQuizLockActive(inEarlier, graceDeadline.Add(1*time.Second)) {
					t.Fatalf("policy=%q: expected lock released after grace deadline when due_at is earlier", policy)
				}
			})
		}
	})
}

func TestCheckStudentActiveTimedQuizLock_GraceAndLatePolicies_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "quiz_lock")
	teacher := &auth.AuthUser{ID: "usr_teacher_lock_check", SchoolID: schoolID, Role: "teacher"}

	var courseID, classID, teacherID string
	if err := pool.QueryRow(
		ctx,
		`SELECT c.id, c.class_id, c.teacher_user_id
		 FROM subjects_courses c
		 JOIN grades_classes gc ON gc.id = c.class_id
		 WHERE gc.school_id = $1
		 LIMIT 1`,
		schoolID,
	).Scan(&courseID, &classID, &teacherID); err != nil {
		t.Fatalf("load seeded course/class: %v", err)
	}

	now := time.Now().UTC()

	seedTimedQuizSubmission := func(
		timeLimitMin int,
		graceSec int,
		latePolicy string,
		lateWindowMin int,
		dueAt time.Time,
		startedAt time.Time,
	) (string, string) {
		t.Helper()
		asgID := auth.NewID("asg", 10)
		subID := auth.NewID("sub", 10)
		if _, err := pool.Exec(ctx,
			`INSERT INTO assignments (
				id, course_id, class_id, teacher_user_id,
				title_zh, title_en, description_zh, description_en,
				due_at, max_score, status, assignment_type,
				time_limit_minutes, time_limit_grace_seconds, late_policy, late_window_minutes
			) VALUES ($1, $2, $3, $4, '限时锁测试', 'Timed Lock Test', '', '', $5, 100, 'published', 'quiz', $6, $7, $8, $9)`,
			asgID, courseID, classID, teacherID, dueAt, timeLimitMin, graceSec, latePolicy, lateWindowMin,
		); err != nil {
			t.Fatalf("insert timed assignment: %v", err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, started_at)
			 VALUES ($1, $2, $3, '', 'pending', $4)`,
			subID, asgID, student.ID, startedAt,
		); err != nil {
			t.Fatalf("insert in-progress submission: %v", err)
		}
		t.Cleanup(func() {
			_, _ = pool.Exec(context.Background(), `DELETE FROM submissions WHERE id = $1`, subID)
			_, _ = pool.Exec(context.Background(), `DELETE FROM assignments WHERE id = $1`, asgID)
		})
		return asgID, subID
	}

	markSubmitted := func(subID string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`UPDATE submissions SET status = 'submitted', submitted_at = NOW() WHERE id = $1`,
			subID,
		); err != nil {
			t.Fatalf("mark submission submitted: %v", err)
		}
	}

	// 1. Custom 600s grace period (past base 10m countdown, still within 600s grace) -> locked, unlocks on submit
	_, subGrace := seedTimedQuizSubmission(10, 600, "block", 0, now.Add(2*time.Hour), now.Add(-12*time.Minute))
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); !isAPIErrorCode(err, http.StatusForbidden, ErrCodeExamInProgressAILocked, nil) {
		t.Fatalf("expected 403 EXAM_IN_PROGRESS_AI_LOCKED during 600s grace period, got %v", err)
	}
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, teacher); err != nil {
		t.Fatalf("expected teacher to remain unaffected by timed quiz lock, got %v", err)
	}
	markSubmitted(subGrace)
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); err != nil {
		t.Fatalf("expected immediate unlock after submitting quiz, got %v", err)
	}

	// 2. block policy past grace -> unlocked
	_, subBlockExpired := seedTimedQuizSubmission(10, 30, "block", 0, now.Add(2*time.Hour), now.Add(-12*time.Minute))
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); err != nil {
		t.Fatalf("expected block policy past grace to unlock, got %v", err)
	}

	// 3. window policy inside late_window_minutes -> locked (even alongside expired block quiz above!)
	_, subWindow := seedTimedQuizSubmission(10, 30, "window", 15, now.Add(2*time.Hour), now.Add(-20*time.Minute))
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); !isAPIErrorCode(err, http.StatusForbidden, ErrCodeExamInProgressAILocked, nil) {
		t.Fatalf("expected 403 EXAM_IN_PROGRESS_AI_LOCKED inside window late period, got %v", err)
	}
	// Move started_at past grace + late_window_minutes -> unlocked
	if _, err := pool.Exec(ctx, `UPDATE submissions SET started_at = $1 WHERE id = $2`, now.Add(-30*time.Minute), subWindow); err != nil {
		t.Fatalf("update window started_at: %v", err)
	}
	if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); err != nil {
		t.Fatalf("expected window policy past late window to unlock, got %v", err)
	}
	_ = subBlockExpired

	// 4. allow and deduct policies: locked before due_at, unlocked after due_at & grace
	for _, policy := range []string{"allow", "deduct"} {
		asgID, subID := seedTimedQuizSubmission(10, 30, policy, 0, now.Add(1*time.Hour), now.Add(-20*time.Minute))
		if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); !isAPIErrorCode(err, http.StatusForbidden, ErrCodeExamInProgressAILocked, nil) {
			t.Fatalf("policy=%s: expected 403 before due_at, got %v", policy, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE assignments SET due_at = $1 WHERE id = $2`, now.Add(-5*time.Minute), asgID); err != nil {
			t.Fatalf("policy=%s: update due_at to past: %v", policy, err)
		}
		if err := CheckStudentActiveTimedQuizLock(ctx, pool, student); err != nil {
			t.Fatalf("policy=%s: expected unlock after both grace and due_at passed, got %v", policy, err)
		}
		markSubmitted(subID)
	}
}
