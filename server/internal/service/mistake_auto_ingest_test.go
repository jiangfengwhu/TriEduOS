package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestResolveSubmissionKnowledgePointPriority(t *testing.T) {
	if got := resolveSubmissionKnowledgePoint("显式知识点", `["一元二次方程"]`, "单元测试"); got != "显式知识点" {
		t.Fatalf("expected explicit knowledgePoint, got %q", got)
	}
	if got := resolveSubmissionKnowledgePoint("", `["", "一元二次方程", "因式分解"]`, "单元测试"); got != "一元二次方程" {
		t.Fatalf("expected first non-empty knowledge_points_json entry, got %q", got)
	}
	if got := resolveSubmissionKnowledgePoint("", `[]`, "单元测试"); got != "单元测试" {
		t.Fatalf("expected titleZh fallback, got %q", got)
	}
	if got := resolveSubmissionKnowledgePoint("", `invalid-json`, ""); got != "综合" {
		t.Fatalf("expected default fallback '综合', got %q", got)
	}
}

func TestResolveSubmissionMistakeErrorReasonPriority(t *testing.T) {
	aiFB := `{"weaknesses":["符号变号错误","漏根"],"knowledgeGaps":["配方法"],"feedback":"整体思路正确但计算失误"}`
	aiGapsOnly := `{"weaknesses":[],"knowledgeGaps":["配方法"],"feedback":"需要巩固"}`
	aiFeedbackOnly := `{"weaknesses":[],"knowledgeGaps":[],"feedback":"审题不够仔细"}`

	if got := resolveSubmissionMistakeErrorReason("手动原因", "单题评语", "总评语", &aiFB); got != "手动原因" {
		t.Fatalf("expected explicit reason, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "单题评语", "总评语", &aiFB); got != "单题评语" {
		t.Fatalf("expected question comment, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "", "总评语", &aiFB); got != "总评语" {
		t.Fatalf("expected teacher feedback, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "", "", &aiFB); got != "符号变号错误；漏根" {
		t.Fatalf("expected AI weaknesses summary, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "", "", &aiGapsOnly); got != "配方法" {
		t.Fatalf("expected AI knowledgeGaps summary, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "", "", &aiFeedbackOnly); got != "审题不够仔细" {
		t.Fatalf("expected AI feedback fallback, got %q", got)
	}
	if got := resolveSubmissionMistakeErrorReason("", "", "", nil); got != defaultSubmissionMistakeErrorReason {
		t.Fatalf("expected default error reason, got %q", got)
	}
}

func TestShouldEnrichExistingMistakeErrorReason(t *testing.T) {
	// Never enrich when student already has FSRS review progress (fsrs_reps > 0)
	if shouldEnrichExistingMistakeErrorReason("", "教师评语：步骤跳步", 1) {
		t.Fatalf("must not enrich mistake when fsrs_reps > 0")
	}
	// Enrich empty or generic default when fsrs_reps == 0
	if !shouldEnrichExistingMistakeErrorReason("", "教师评语：步骤跳步", 0) {
		t.Fatalf("expected enrichment when existing reason is empty and fsrs_reps == 0")
	}
	if !shouldEnrichExistingMistakeErrorReason(defaultSubmissionMistakeErrorReason, "教师评语：步骤跳步", 0) {
		t.Fatalf("expected enrichment when existing reason is generic default and fsrs_reps == 0")
	}
	// Do not overwrite an already specific error reason
	if shouldEnrichExistingMistakeErrorReason("客观题自动批改答错", "教师评语：步骤跳步", 0) {
		t.Fatalf("must not overwrite existing specific error_reason")
	}
}

type failingMistakeIngestor struct {
	called bool
}

func (f *failingMistakeIngestor) AutoIngestMistakes(ctx context.Context, in AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	f.called = true
	return AutoIngestMistakesResult{}, errors.New("simulated db timeout")
}

func TestAutoIngestMistakesBestEffort_NonBlockingOnError(t *testing.T) {
	f := &failingMistakeIngestor{}
	AutoIngestMistakesBestEffort(context.Background(), f, AutoIngestMistakesInput{
		StudentUserID: "stu_1",
		SchoolID:      "sch_1",
		Items: []AutoIngestMistakeItem{{
			SourceType:   "oer",
			QuestionText: "1 + 1 = ?",
		}},
	}, "test_best_effort")
	if !f.called {
		t.Fatalf("expected ingestor to be called")
	}
}

func TestMistakeAutoIngestPipeline_AllFourPathsAndIdempotency(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 mistake auto-ingest integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mistake_ingest_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   4,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	tbRepo := repository.NewTextbookRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)

	mistakeSvc := NewMistakeService(mistakeRepo)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	asgSvc.SetMistakeIngestor(mistakeSvc)
	tbSvc := NewTextbookService(tbRepo, classRepo, nil)
	tbSvc.SetMistakeIngestor(mistakeSvc)

	student := &auth.AuthUser{ID: "usr_student_01", SchoolID: "sch_triedu_01", Role: "student"}
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}

	// Seed an assignment with mixed objective + subjective questions and explicit knowledge_points_json
	asgID := "asg_auto_ingest_01"
	questions := []AssignmentQuestion{
		{
			ID:        "q_obj_ok",
			Prompt:    "3 + 5 = ?",
			Points:    20,
			Type:      "single_choice",
			Options:   []string{"A. 7", "B. 8", "C. 9"},
			AnswerKey: "B",
		},
		{
			ID:        "q_obj_wrong",
			Prompt:    "解方程 x^2 - 4 = 0 的正数解为？",
			Points:    30,
			Type:      "single_choice",
			Options:   []string{"A. 1", "B. 2", "C. 4"},
			AnswerKey: "B",
		},
		{
			ID:     "q_subj",
			Prompt: "用配方法推导一元二次方程求根公式",
			Points: 50,
			Type:   "short-answer",
		},
	}
	qsJSON, _ := json.Marshal(questions)
	if _, err := pool.Exec(ctx, `
		INSERT INTO assignments (
			id, course_id, class_id, teacher_user_id, title_zh, title_en,
			description_zh, description_en, questions_json, rubric_json,
			knowledge_points_json, due_at, max_score, status, assignment_type
		) VALUES (
			$1, 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '期中综合检测卷', 'Midterm Quiz',
			'测验说明', 'Quiz Desc', $2, '[]',
			'["一元二次方程求根公式","因式分解"]', NOW() + INTERVAL '2 days', 100, 'published', 'quiz'
		)
	`, asgID, string(qsJSON)); err != nil {
		t.Fatalf("seed assignment failed: %v", err)
	}

	// ---- Path 1: SubmitAssignment (auto-grade objective wrong question) ----
	subRes, err := asgSvc.SubmitAssignment(ctx, student, asgID, SubmitAssignmentInput{
		Content: "已完成作答",
		QuizAnswers: []map[string]any{
			{"questionId": "q_obj_ok", "answer": "B"},
			{"questionId": "q_obj_wrong", "answer": "C"},
			{"questionId": "q_subj", "answer": "忘记配方常数项"},
		},
	})
	if err != nil {
		t.Fatalf("SubmitAssignment failed: %v", err)
	}
	subID, _ := subRes["id"].(string)
	if subID == "" {
		t.Fatalf("expected non-empty submission id")
	}

	var countAfterSubmit int
	var kpObj, srcObj, statusObj string
	var dueAtObj *time.Time
	var fsrsRepsObj int
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes
		WHERE student_user_id = $1 AND submission_id = $2
	`, student.ID, subID).Scan(&countAfterSubmit); err != nil {
		t.Fatalf("query mistakes after SubmitAssignment failed: %v", err)
	}
	if countAfterSubmit != 1 {
		t.Fatalf("expected exactly 1 auto-ingested wrong objective mistake, got %d", countAfterSubmit)
	}
	if err := pool.QueryRow(ctx, `
		SELECT knowledge_point, source_type, mastery_status, due_at, fsrs_reps
		FROM student_mistakes
		WHERE student_user_id = $1 AND submission_id = $2 AND question_text = $3
	`, student.ID, subID, "解方程 x^2 - 4 = 0 的正数解为？").Scan(&kpObj, &srcObj, &statusObj, &dueAtObj, &fsrsRepsObj); err != nil {
		t.Fatalf("query auto-ingested objective mistake failed: %v", err)
	}
	if kpObj != "一元二次方程求根公式" {
		t.Fatalf("expected knowledge_point inherited from knowledge_points_json, got %q", kpObj)
	}
	if srcObj != "submission" || statusObj != "unmastered" || dueAtObj == nil || fsrsRepsObj != 0 {
		t.Fatalf("unexpected FSRS/source fields: src=%q status=%q dueAt=%v reps=%d", srcObj, statusObj, dueAtObj, fsrsRepsObj)
	}

	// ---- Path 2: GradeSubmission (teacher grades subjective question with comment) ----
	score := 60.0
	feedback := "注意配方法常数项移项符号"
	if _, err := asgSvc.GradeSubmission(ctx, teacher, subID, GradeSubmissionInput{
		Score:    &score,
		Feedback: &feedback,
		QuestionScores: []QuestionScoreItem{
			{QuestionID: "q_subj", Score: 30, MaxPoints: 50, Comment: "配方时漏加了 (b/2a)^2"},
		},
	}); err != nil {
		t.Fatalf("GradeSubmission failed: %v", err)
	}

	var countAfterGrade int
	var subjKP, subjErrReason, subjMistakeID string
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes
		WHERE student_user_id = $1 AND submission_id = $2
	`, student.ID, subID).Scan(&countAfterGrade); err != nil {
		t.Fatalf("count mistakes after GradeSubmission failed: %v", err)
	}
	if countAfterGrade != 2 {
		t.Fatalf("expected 2 mistakes (1 objective + 1 subjective) without duplicates, got %d", countAfterGrade)
	}
	if err := pool.QueryRow(ctx, `
		SELECT id, knowledge_point, error_reason
		FROM student_mistakes
		WHERE student_user_id = $1 AND submission_id = $2 AND question_text = $3
	`, student.ID, subID, "用配方法推导一元二次方程求根公式").Scan(&subjMistakeID, &subjKP, &subjErrReason); err != nil {
		t.Fatalf("query subjective mistake failed: %v", err)
	}
	if subjKP != "一元二次方程求根公式" {
		t.Fatalf("expected subjective mistake KP from knowledge_points_json, got %q", subjKP)
	}
	if subjErrReason != "配方时漏加了 (b/2a)^2" {
		t.Fatalf("expected error_reason from teacher question comment, got %q", subjErrReason)
	}

	// ---- Guardrail: notes & fsrs_reps > 0 must NEVER be overwritten on re-grade / re-ingest ----
	if _, err := pool.Exec(ctx, `
		UPDATE student_mistakes
		SET notes = '我的手写错题笔记', fsrs_reps = 2, error_reason = ''
		WHERE id = $1
	`, subjMistakeID); err != nil {
		t.Fatalf("update mistake notes/fsrs_reps failed: %v", err)
	}
	// Re-grade submission
	if _, err := asgSvc.GradeSubmission(ctx, teacher, subID, GradeSubmissionInput{
		Score:    &score,
		Feedback: &feedback,
		QuestionScores: []QuestionScoreItem{
			{QuestionID: "q_subj", Score: 30, MaxPoints: 50, Comment: "新的批改评语不应覆盖已复习错题"},
		},
	}); err != nil {
		t.Fatalf("second GradeSubmission failed: %v", err)
	}
	var notesAfter, reasonAfter string
	var repsAfter, countAfterRegrade int
	if err := pool.QueryRow(ctx, `
		SELECT notes, error_reason, fsrs_reps FROM student_mistakes WHERE id = $1
	`, subjMistakeID).Scan(&notesAfter, &reasonAfter, &repsAfter); err != nil {
		t.Fatalf("query mistake after regrade failed: %v", err)
	}
	if notesAfter != "我的手写错题笔记" || repsAfter != 2 || reasonAfter != "" {
		t.Fatalf("notes or fsrs_reps>0 record was mutated: notes=%q reason=%q reps=%d", notesAfter, reasonAfter, repsAfter)
	}
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes WHERE student_user_id = $1 AND submission_id = $2
	`, student.ID, subID).Scan(&countAfterRegrade); err != nil || countAfterRegrade != 2 {
		t.Fatalf("expected still 2 mistakes after regrade, got %d (err=%v)", countAfterRegrade, err)
	}

	// ---- Manual ImportFromSubmission idempotency against already auto-ingested submission ----
	impRes, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: subID,
	})
	if err != nil {
		t.Fatalf("ImportFromSubmission failed: %v", err)
	}
	if already, _ := impRes["alreadyImported"].(bool); !already {
		t.Fatalf("expected alreadyImported=true when all mistakes already auto-ingested, got %#v", impRes)
	}
	if created, _ := impRes["createdCount"].(int); created != 0 {
		t.Fatalf("expected createdCount=0, got %d", created)
	}

	// ---- ImportFromSubmission metadata inheritance (knowledge_points_json + AI feedback fallback) ----
	subManualID := "sub_manual_import_01"
	aiFB := `{"weaknesses":["因式分解漏项"],"knowledgeGaps":["十字相乘法"],"feedback":"需加强练习"}`
	if _, err := pool.Exec(ctx, `
		INSERT INTO submissions (
			id, assignment_id, student_user_id, content, answers_json, status, ai_feedback_json
		) VALUES (
			$1, $2, 'usr_student_02', '手工导入测试作答', '[{"questionId":"q_obj_wrong","answer":"A"}]', 'submitted', $3
		)
	`, subManualID, asgID, aiFB); err != nil {
		t.Fatalf("seed second student submission failed: %v", err)
	}
	student2 := &auth.AuthUser{ID: "usr_student_02", SchoolID: "sch_triedu_01", Role: "student"}
	imp2, err := mistakeSvc.ImportFromSubmission(ctx, student2, ImportMistakeFromSubmissionInput{
		SubmissionID: subManualID,
		QuestionID:   "q_obj_wrong",
	})
	if err != nil {
		t.Fatalf("ImportFromSubmission (student2) failed: %v", err)
	}
	primary, _ := imp2["mistake"].(map[string]any)
	if primary == nil {
		t.Fatalf("expected imported mistake payload, got %#v", imp2)
	}
	if primary["knowledgePoint"] != "一元二次方程求根公式" {
		t.Fatalf("expected ImportFromSubmission to inherit knowledge_points_json, got %v", primary["knowledgePoint"])
	}
	if primary["errorReason"] != "因式分解漏项" {
		t.Fatalf("expected ImportFromSubmission to inherit ai_feedback_json weaknesses, got %v", primary["errorReason"])
	}

	// ---- Path 3: AttemptOERQuestion (wrong answer -> source_type='oer') ----
	var oerQID, oerQText, oerAns string
	if err := pool.QueryRow(ctx, `
		SELECT id, question_text, answer_key FROM oer_questions LIMIT 1
	`).Scan(&oerQID, &oerQText, &oerAns); err != nil {
		t.Fatalf("query seeded oer_question failed: %v", err)
	}
	wrongOERAns := "WRONG_ANSWER_XYZ_999"
	if strings.EqualFold(strings.TrimSpace(oerAns), wrongOERAns) {
		wrongOERAns = "ANOTHER_WRONG_ANSWER"
	}
	if _, err := tbSvc.AttemptOERQuestion(ctx, student, oerQID, AttemptOERQuestionInput{Answer: wrongOERAns}); err != nil {
		t.Fatalf("AttemptOERQuestion (1st) failed: %v", err)
	}
	// Repeat wrong attempt to verify idempotency
	if _, err := tbSvc.AttemptOERQuestion(ctx, student, oerQID, AttemptOERQuestionInput{Answer: wrongOERAns}); err != nil {
		t.Fatalf("AttemptOERQuestion (2nd) failed: %v", err)
	}
	var oerMistakeCount int
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes
		WHERE student_user_id = $1 AND source_type = 'oer' AND question_text = $2
	`, student.ID, oerQText).Scan(&oerMistakeCount); err != nil {
		t.Fatalf("count oer mistakes failed: %v", err)
	}
	if oerMistakeCount != 1 {
		t.Fatalf("expected exactly 1 deduplicated oer mistake, got %d", oerMistakeCount)
	}

	// ---- Path 4: SubmitPracticeSession (mistakeId == nil -> source_type='practice') ----
	pracSessID := "prac_auto_ingest_01"
	pracQuestions := []PracticeQuestionItem{
		{
			ID:              "pq1",
			Prompt:          "同步练正确题：2 * 3 = ?",
			Type:            "single_choice",
			Options:         []string{"A. 5", "B. 6"},
			ReferenceAnswer: "B",
			Explanation:     "2乘3等于6",
			Points:          50,
		},
		{
			ID:              "pq2",
			Prompt:          "同步练错题：勾股定理中直角边为 3 和 4 时斜边为？",
			Type:            "single_choice",
			Options:         []string{"A. 5", "B. 6", "C. 7"},
			ReferenceAnswer: "A",
			Explanation:     "3^2 + 4^2 = 5^2",
			Points:          50,
		},
	}
	pracQJSON, _ := json.Marshal(pracQuestions)
	if _, err := pool.Exec(ctx, `
		INSERT INTO student_practice_sessions (
			id, school_id, student_user_id, mistake_id, subject, knowledge_point, title,
			questions_json, answers_json, max_score, status
		) VALUES (
			$1, 'sch_triedu_01', $2, NULL, '数学', '勾股定理', '勾股定理章节同步练',
			$3, '[]', 100, 'in_progress'
		)
	`, pracSessID, student.ID, string(pracQJSON)); err != nil {
		t.Fatalf("seed practice session failed: %v", err)
	}
	if _, err := mistakeSvc.SubmitPracticeSession(ctx, student, pracSessID, SubmitPracticeInput{
		Answers: []struct {
			QuestionID string `json:"questionId"`
			Answer     string `json:"answer"`
		}{
			{QuestionID: "pq1", Answer: "B"},
			{QuestionID: "pq2", Answer: "C"},
		},
	}); err != nil {
		t.Fatalf("SubmitPracticeSession failed: %v", err)
	}
	var pracMistakeCount int
	var pracKP, pracErrReason string
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes
		WHERE student_user_id = $1 AND source_type = 'practice'
	`, student.ID).Scan(&pracMistakeCount); err != nil {
		t.Fatalf("count practice mistakes failed: %v", err)
	}
	if pracMistakeCount != 1 {
		t.Fatalf("expected 1 auto-ingested practice mistake, got %d", pracMistakeCount)
	}
	if err := pool.QueryRow(ctx, `
		SELECT knowledge_point, error_reason FROM student_mistakes
		WHERE student_user_id = $1 AND source_type = 'practice' LIMIT 1
	`, student.ID).Scan(&pracKP, &pracErrReason); err != nil {
		t.Fatalf("query practice mistake failed: %v", err)
	}
	if pracKP != "勾股定理" || pracErrReason != "3^2 + 4^2 = 5^2" {
		t.Fatalf("unexpected practice mistake metadata: kp=%q reason=%q", pracKP, pracErrReason)
	}
}
