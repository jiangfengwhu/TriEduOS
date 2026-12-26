package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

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

	// Within time limit + grace (30m + 30s) -> allowed, not timed out
	recBlock := repository.AssignmentRecord{
		TimeLimitMinutes:      &limitMin,
		TimeLimitGraceSeconds: 30,
		LatePolicy:            "block",
	}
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

	// 2. Start attempt & save cloud draft -> verify GetAssignmentDetail returns cloudDraft
	if _, err := svc.StartAssignmentAttempt(ctx, student, asgID); err != nil {
		t.Fatalf("StartAssignmentAttempt failed: %v", err)
	}
	if _, err := svc.SaveSubmissionDraft(ctx, student, asgID, CloudDraftInput{
		AnswerText:         "草稿备注",
		QuizAnswers:        map[string]string{"q1": "B", "q2": "A"},
		FlaggedQuestionIDs: []string{"q2"},
	}); err != nil {
		t.Fatalf("SaveSubmissionDraft failed: %v", err)
	}
	detail, err := svc.GetAssignmentDetail(ctx, student, asgID)
	if err != nil {
		t.Fatalf("GetAssignmentDetail failed: %v", err)
	}
	draft, ok := detail["cloudDraft"].(*CloudDraftPayload)
	if !ok || draft == nil || draft.QuizAnswers["q1"] != "B" {
		t.Fatalf("expected cloudDraft with q1=B, got %#v", detail["cloudDraft"])
	}

	// 3. Backdate started_at by 12 minutes to simulate local clock tampering beyond 10m + 15s grace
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
