package service

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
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

type legacyOnlyMistakeIngestor struct {
	calls []AutoIngestMistakesInput
	err   error
}

func (l *legacyOnlyMistakeIngestor) AutoIngestMistakes(_ context.Context, in AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	l.calls = append(l.calls, in)
	return AutoIngestMistakesResult{}, l.err
}

type mockBatchMistakeIngestor struct {
	singleCalls int
	batchCalls  int
	lastBatch   []AutoIngestMistakesInput
	err         error
}

func (m *mockBatchMistakeIngestor) AutoIngestMistakes(_ context.Context, _ AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	m.singleCalls++
	return AutoIngestMistakesResult{}, m.err
}

func (m *mockBatchMistakeIngestor) AutoIngestMistakesBatch(_ context.Context, inputs []AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	m.batchCalls++
	m.lastBatch = append([]AutoIngestMistakesInput(nil), inputs...)
	return AutoIngestMistakesResult{}, m.err
}

func TestAutoIngestMistakesBatchBestEffort_FallbackAndBatchDispatch(t *testing.T) {
	inputs := []AutoIngestMistakesInput{
		{
			StudentUserID: "stu_1",
			SchoolID:      "sch_1",
			Items:         []AutoIngestMistakeItem{{SourceType: "submission", QuestionText: "题目一"}},
		},
		{
			StudentUserID: "",
			SchoolID:      "sch_1",
			Items:         []AutoIngestMistakeItem{{SourceType: "submission", QuestionText: "无效学生应跳过"}},
		},
		{
			StudentUserID: "stu_2",
			SchoolID:      "sch_1",
			Items:         []AutoIngestMistakeItem{{SourceType: "submission", QuestionText: "题目二"}},
		},
	}

	// 1. 仅实现旧 MistakeIngestor 接口时应平滑回退并逐条调用，失败不阻断后续学生
	legacy := &legacyOnlyMistakeIngestor{err: errors.New("simulated legacy error")}
	AutoIngestMistakesBatchBestEffort(context.Background(), legacy, inputs, "test_fallback")
	if len(legacy.calls) != 2 {
		t.Fatalf("仅实现 MistakeIngestor 时应回退调用 2 次，实际 %d 次", len(legacy.calls))
	}

	// 2. 实现 BatchMistakeIngestor 时应一次性批量调用，不走单条路径
	batchMock := &mockBatchMistakeIngestor{err: errors.New("simulated batch error")}
	AutoIngestMistakesBatchBestEffort(context.Background(), batchMock, inputs, "test_batch")
	if batchMock.batchCalls != 1 || batchMock.singleCalls != 0 {
		t.Fatalf("实现 BatchMistakeIngestor 时应仅调用批量方法 1 次，实际 batch=%d single=%d", batchMock.batchCalls, batchMock.singleCalls)
	}
	if len(batchMock.lastBatch) != 2 {
		t.Fatalf("批量方法应过滤无效项后收到 2 名学生输入，实际 %d", len(batchMock.lastBatch))
	}
}

func TestAutoIngestMistakesBatch_CrossStudentDedupeEnrichAndGuardrails_PG16(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 batch mistake auto-ingest test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mistake_batch_%d", time.Now().UTC().UnixNano())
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

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	mistakeSvc := NewMistakeService(repository.NewMistakeRepository(pool))
	asgID := "asg_batch_mst_01"
	sub1 := "sub_batch_mst_01"
	sub2 := "sub_batch_mst_02"
	classID := "cls_mid_8a"
	courseID := "crs_math_8a"

	if _, err := pool.Exec(ctx, `
		INSERT INTO assignments (
			id, course_id, class_id, teacher_user_id, title_zh, title_en,
			description_zh, description_en, questions_json, rubric_json,
			knowledge_points_json, due_at, max_score, status, assignment_type
		) VALUES (
			$1, $2, $3, 'usr_teacher_01', '批量错题测试卷', 'Batch Mistake Quiz',
			'说明', 'Desc', '[]', '[]', '["勾股定理"]', NOW() + INTERVAL '2 days', 100, 'published', 'quiz'
		)
	`, asgID, courseID, classID); err != nil {
		t.Fatalf("seed assignment failed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO submissions (id, assignment_id, student_user_id, content, answers_json, status, score)
		VALUES
			($1, $3, 'usr_student_01', '作答1', '[]', 'graded', 60),
			($2, $3, 'usr_student_02', '作答2', '[]', 'graded', 70)
	`, sub1, sub2, asgID); err != nil {
		t.Fatalf("seed submissions failed: %v", err)
	}

	// 第一次批量入库：含批内重复题目与两名不同学生
	res1, err := mistakeSvc.AutoIngestMistakesBatch(ctx, []AutoIngestMistakesInput{
		{
			StudentUserID: "usr_student_01",
			SchoolID:      "sch_triedu_01",
			Items: []AutoIngestMistakeItem{
				{
					ClassID:        &classID,
					CourseID:       &courseID,
					AssignmentID:   &asgID,
					SubmissionID:   &sub1,
					SourceType:     "submission",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					QuestionText:   "批量题1：直角边为3和4求斜边",
					StudentAnswer:  "6",
					CorrectAnswer:  "",
					ErrorReason:    defaultSubmissionMistakeErrorReason,
				},
				{
					ClassID:        &classID,
					CourseID:       &courseID,
					AssignmentID:   &asgID,
					SubmissionID:   &sub1,
					SourceType:     "submission",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					QuestionText:   "批量题1：直角边为3和4求斜边",
					StudentAnswer:  "6",
					CorrectAnswer:  "",
					ErrorReason:    defaultSubmissionMistakeErrorReason,
				},
			},
		},
		{
			StudentUserID: "usr_student_02",
			SchoolID:      "sch_triedu_01",
			Items: []AutoIngestMistakeItem{
				{
					ClassID:        &classID,
					CourseID:       &courseID,
					AssignmentID:   &asgID,
					SubmissionID:   &sub2,
					SourceType:     "submission",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					QuestionText:   "批量题1：直角边为3和4求斜边",
					StudentAnswer:  "7",
					CorrectAnswer:  "5",
					ErrorReason:    defaultSubmissionMistakeErrorReason,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("AutoIngestMistakesBatch (1st) failed: %v", err)
	}
	if res1.CreatedCount != 2 || res1.SkippedCount != 1 {
		t.Fatalf("首次批量入库期望 created=2 skipped=1，实际 %+v", res1)
	}

	// 将学生2的错题标记为已复习（fsrs_reps=2）并写入学生手写笔记
	if _, err := pool.Exec(ctx, `
		UPDATE student_mistakes
		SET notes = '学生2手写错题笔记', fsrs_reps = 2, error_reason = ''
		WHERE student_user_id = 'usr_student_02' AND submission_id = $1
	`, sub2); err != nil {
		t.Fatalf("update student2 mistake failed: %v", err)
	}

	// 第二次批量入库：学生1（fsrs_reps=0）应补充 error_reason 与 correct_answer；学生2（fsrs_reps=2）应完全跳过保护
	res2, err := mistakeSvc.AutoIngestMistakesBatch(ctx, []AutoIngestMistakesInput{
		{
			StudentUserID: "usr_student_01",
			SchoolID:      "sch_triedu_01",
			Items: []AutoIngestMistakeItem{
				{
					ClassID:        &classID,
					CourseID:       &courseID,
					AssignmentID:   &asgID,
					SubmissionID:   &sub1,
					SourceType:     "submission",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					QuestionText:   "批量题1：直角边为3和4求斜边",
					StudentAnswer:  "6",
					CorrectAnswer:  "5",
					ErrorReason:    "忘记对平方和开方",
				},
			},
		},
		{
			StudentUserID: "usr_student_02",
			SchoolID:      "sch_triedu_01",
			Items: []AutoIngestMistakeItem{
				{
					ClassID:        &classID,
					CourseID:       &courseID,
					AssignmentID:   &asgID,
					SubmissionID:   &sub2,
					SourceType:     "submission",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					QuestionText:   "批量题1：直角边为3和4求斜边",
					StudentAnswer:  "7",
					CorrectAnswer:  "5",
					ErrorReason:    "不应覆盖已复习错题",
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("AutoIngestMistakesBatch (2nd) failed: %v", err)
	}
	if res2.CreatedCount != 0 || res2.UpdatedCount != 1 || res2.SkippedCount != 1 {
		t.Fatalf("二次批量入库期望 created=0 updated=1 skipped=1，实际 %+v", res2)
	}

	var stu1Reason, stu1Correct string
	if err := pool.QueryRow(ctx, `
		SELECT error_reason, correct_answer FROM student_mistakes
		WHERE student_user_id = 'usr_student_01' AND submission_id = $1
	`, sub1).Scan(&stu1Reason, &stu1Correct); err != nil {
		t.Fatalf("query student1 mistake failed: %v", err)
	}
	if stu1Reason != "忘记对平方和开方" || stu1Correct != "5" {
		t.Fatalf("学生1未复习错题应完成条件补全，实际 reason=%q correct=%q", stu1Reason, stu1Correct)
	}

	var stu2Notes, stu2Reason string
	var stu2Reps int
	if err := pool.QueryRow(ctx, `
		SELECT notes, error_reason, fsrs_reps FROM student_mistakes
		WHERE student_user_id = 'usr_student_02' AND submission_id = $1
	`, sub2).Scan(&stu2Notes, &stu2Reason, &stu2Reps); err != nil {
		t.Fatalf("query student2 mistake failed: %v", err)
	}
	if stu2Notes != "学生2手写错题笔记" || stu2Reason != "" || stu2Reps != 2 {
		t.Fatalf("学生2已复习错题不得被覆盖，实际 notes=%q reason=%q reps=%d", stu2Notes, stu2Reason, stu2Reps)
	}
}

func TestDedupeMistakeImportCandidates(t *testing.T) {
	unique, hashes, texts, batchSkipped := dedupeMistakeImportCandidates([]MistakeImportCandidate{
		{QuestionID: "q1", QuestionText: "已知 x + 1 = 3，求 x"},
		{QuestionID: "q2", QuestionText: "已知 2x = 8，求 x"},
		{QuestionID: "q3", QuestionText: "已知 x + 1 = 3，求 x"},
		{QuestionID: "q4", QuestionText: "已知 2x = 8，求 x"},
		{QuestionID: "q5", QuestionText: "已知 x^2 = 9，求正数解"},
	})
	if batchSkipped != 2 {
		t.Fatalf("期望批内跳过 2 道重复题，实际 %d", batchSkipped)
	}
	if len(unique) != 3 || len(hashes) != 3 || len(texts) != 3 {
		t.Fatalf("期望去重后保留 3 道题，实际 unique=%d hashes=%d texts=%d", len(unique), len(hashes), len(texts))
	}
	wantIDs := []string{"q1", "q2", "q5"}
	for i, wantID := range wantIDs {
		if unique[i].QuestionID != wantID {
			t.Fatalf("索引 %d 期望保留 %s，实际 %s", i, wantID, unique[i].QuestionID)
		}
		sum := md5.Sum([]byte(unique[i].QuestionText))
		wantHash := hex.EncodeToString(sum[:])
		if hashes[i] != wantHash {
			t.Fatalf("索引 %d MD5 不一致：期望 %s，实际 %s", i, wantHash, hashes[i])
		}
		if texts[i] != unique[i].QuestionText {
			t.Fatalf("索引 %d QuestionText 不一致：期望 %q，实际 %q", i, unique[i].QuestionText, texts[i])
		}
	}
}

type sqlCountingTracer struct {
	enabled      atomic.Bool
	sqlCount     atomic.Int64
	beginCount   atomic.Int64
	insertCount  atomic.Int64
	totalRoundTr atomic.Int64
}

func (tr *sqlCountingTracer) ResetAndStart() {
	tr.sqlCount.Store(0)
	tr.beginCount.Store(0)
	tr.insertCount.Store(0)
	tr.totalRoundTr.Store(0)
	tr.enabled.Store(true)
}

func (tr *sqlCountingTracer) Stop() (sqlCount, beginCount, insertCount, total int64) {
	tr.enabled.Store(false)
	return tr.sqlCount.Load(), tr.beginCount.Load(), tr.insertCount.Load(), tr.totalRoundTr.Load()
}

func (tr *sqlCountingTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if !tr.enabled.Load() {
		return ctx
	}
	tr.totalRoundTr.Add(1)
	sqlUpper := strings.ToUpper(strings.TrimSpace(data.SQL))
	switch {
	case strings.HasPrefix(sqlUpper, "BEGIN"):
		tr.beginCount.Add(1)
	case strings.HasPrefix(sqlUpper, "COMMIT"), strings.HasPrefix(sqlUpper, "ROLLBACK"):
		// 事务结束语句仅计入 totalRoundTr
	default:
		tr.sqlCount.Add(1)
		if strings.HasPrefix(sqlUpper, "INSERT") {
			tr.insertCount.Add(1)
		}
	}
	return ctx
}

func (tr *sqlCountingTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func openTracedPG16PoolForTest(t testing.TB, ctx context.Context, dsn, schemaName string, tracer pgx.QueryTracer) *pgxpool.Pool {
	t.Helper()
	poolCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 4
	poolCfg.MinConns = 1
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = schemaName
	poolCfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		t.Fatalf("pool.Ping failed: %v", err)
	}
	return pool
}

func TestImportFromSubmission_BatchDedupeUnnestAndRollback_PG16(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 ImportFromSubmission batch test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mistake_import_batch_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &sqlCountingTracer{}
	pool := openTracedPG16PoolForTest(t, ctx, testDSN, schemaName, tracer)
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)
	student := &auth.AuthUser{ID: "usr_student_01", SchoolID: "sch_triedu_01", Role: "student"}

	// 获取已初始化的教材与章节，用于校验 LEFT JOIN 元数据回填
	var tbID, tbTitleZh, tbTitleEn, chID, chTitleZh, chTitleEn string
	if err := pool.QueryRow(ctx, `
		SELECT tb.id, tb.title_zh, tb.title_en, tc.id, tc.title_zh, tc.title_en
		FROM textbook_chapters tc
		JOIN textbooks tb ON tb.id = tc.textbook_id
		LIMIT 1
	`).Scan(&tbID, &tbTitleZh, &tbTitleEn, &chID, &chTitleZh, &chTitleEn); err != nil {
		t.Fatalf("query seeded textbook/chapter failed: %v", err)
	}

	seedSubmission := func(asgID, subID string, textbookID, chapterID *string, questions []AssignmentQuestion, answers []map[string]any) {
		qsJSON, _ := json.Marshal(questions)
		ansJSON, _ := json.Marshal(answers)
		if _, err := pool.Exec(ctx, `
			INSERT INTO assignments (
				id, course_id, class_id, teacher_user_id, title_zh, title_en,
				description_zh, description_en, questions_json, rubric_json,
				knowledge_points_json, textbook_id, chapter_id, due_at, max_score, status, assignment_type
			) VALUES (
				$1, 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '批量错题导入测试卷', 'Batch Import Quiz',
				'说明', 'Desc', $2, '[]',
				'["勾股定理"]', $3, $4, NOW() + INTERVAL '2 days', 100, 'published', 'quiz'
			)
		`, asgID, string(qsJSON), textbookID, chapterID); err != nil {
			t.Fatalf("seed assignment %s failed: %v", asgID, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO submissions (id, assignment_id, student_user_id, content, answers_json, status)
			VALUES ($1, $2, $3, '学生提交内容', $4, 'submitted')
		`, subID, asgID, student.ID, string(ansJSON)); err != nil {
			t.Fatalf("seed submission %s failed: %v", subID, err)
		}
	}

	buildObjectiveQuestions := func(n int, prefix string, allCorrect bool) ([]AssignmentQuestion, []map[string]any) {
		qs := make([]AssignmentQuestion, n)
		ans := make([]map[string]any, n)
		for i := 0; i < n; i++ {
			qid := fmt.Sprintf("q_%02d", i+1)
			qs[i] = AssignmentQuestion{
				ID:        qid,
				Prompt:    fmt.Sprintf("%s 第 %02d 题：求 %d + %d 的值", prefix, i+1, i+1, i+2),
				Points:    10,
				Type:      "single_choice",
				Options:   []string{"A. 错误选项", "B. 正确选项"},
				AnswerKey: "B",
			}
			stuAns := "A"
			if allCorrect {
				stuAns = "B"
			}
			ans[i] = map[string]any{"questionId": qid, "answer": stuAns}
		}
		return qs, ans
	}

	// 1. 空候选集（全对）：直接返回且不开启事务
	emptyQs, emptyAns := buildObjectiveQuestions(3, "全对试卷", true)
	seedSubmission("asg_imp_empty", "sub_imp_empty", nil, nil, emptyQs, emptyAns)
	tracer.ResetAndStart()
	emptyRes, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_empty",
	})
	sqlCnt, beginCnt, insCnt, _ := tracer.Stop()
	if err != nil {
		t.Fatalf("空候选集导入失败: %v", err)
	}
	if emptyRes["createdCount"] != 0 || emptyRes["skippedCount"] != 0 || emptyRes["skippedCorrectCount"] != 3 || emptyRes["alreadyImported"] != false {
		t.Fatalf("空候选集返回字段不符合预期: %#v", emptyRes)
	}
	if primary, _ := emptyRes["mistake"].(map[string]any); primary != nil {
		t.Fatalf("空候选集 mistake 应为 nil，实际 %#v", emptyRes["mistake"])
	}
	if sqlCnt != 1 || beginCnt != 0 || insCnt != 0 {
		t.Fatalf("空候选集应仅执行 1 次提交查询且不开启事务，实际 sql=%d begin=%d insert=%d", sqlCnt, beginCnt, insCnt)
	}

	// 2. 10 题首次批量导入（绑定教材与章节）：验证顺序、教材章节元数据回填与常量查询次数
	qs10, ans10 := buildObjectiveQuestions(10, "十题测验", false)
	seedSubmission("asg_imp_10", "sub_imp_10", &tbID, &chID, qs10, ans10)
	tracer.ResetAndStart()
	res10, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_10",
	})
	sqlCnt10, beginCnt10, insCnt10, _ := tracer.Stop()
	if err != nil {
		t.Fatalf("10 题批量导入失败: %v", err)
	}
	if res10["createdCount"] != 10 || res10["importedCount"] != 10 || res10["skippedCount"] != 0 || res10["alreadyImported"] != false {
		t.Fatalf("10 题批量导入计数不符合预期: %#v", res10)
	}
	mistakes10, _ := res10["mistakes"].([]map[string]any)
	if len(mistakes10) != 10 {
		t.Fatalf("期望返回 10 条错题，实际 %d", len(mistakes10))
	}
	for i, item := range mistakes10 {
		if item["questionText"] != qs10[i].Prompt {
			t.Fatalf("第 %d 条错题顺序不一致：期望 %q，实际 %v", i, qs10[i].Prompt, item["questionText"])
		}
		tbTitlePtr, _ := item["textbookTitle"].(*string)
		tbTitleEnPtr, _ := item["textbookTitleEn"].(*string)
		chTitlePtr, _ := item["chapterTitle"].(*string)
		chTitleEnPtr, _ := item["chapterTitleEn"].(*string)
		if tbTitlePtr == nil || *tbTitlePtr != tbTitleZh || tbTitleEnPtr == nil || *tbTitleEnPtr != tbTitleEn {
			t.Fatalf("第 %d 条教材标题未正确回填: zh=%v en=%v", i, tbTitlePtr, tbTitleEnPtr)
		}
		if chTitlePtr == nil || *chTitlePtr != chTitleZh || chTitleEnPtr == nil || *chTitleEnPtr != chTitleEn {
			t.Fatalf("第 %d 条章节标题未正确回填: zh=%v en=%v", i, chTitlePtr, chTitleEnPtr)
		}
	}
	if sqlCnt10 != 3 || beginCnt10 != 1 || insCnt10 != 1 {
		t.Fatalf("10 题导入应保持常量 3 条 SQL 与 1 次事务，实际 sql=%d begin=%d insert=%d", sqlCnt10, beginCnt10, insCnt10)
	}

	// 3. 30 题首次批量导入（通过 AssignmentID 查询且未绑定教材章节）：验证查询次数与 10 题完全一致
	qs30, ans30 := buildObjectiveQuestions(30, "三十题大卷", false)
	seedSubmission("asg_imp_30", "sub_imp_30", nil, nil, qs30, ans30)
	tracer.ResetAndStart()
	res30, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		AssignmentID: "asg_imp_30",
	})
	sqlCnt30, beginCnt30, insCnt30, _ := tracer.Stop()
	if err != nil {
		t.Fatalf("30 题批量导入失败: %v", err)
	}
	if res30["createdCount"] != 30 || res30["importedCount"] != 30 || res30["skippedCount"] != 0 {
		t.Fatalf("30 题批量导入计数不符合预期: %#v", res30)
	}
	mistakes30, _ := res30["mistakes"].([]map[string]any)
	if len(mistakes30) != 30 || mistakes30[0]["questionText"] != qs30[0].Prompt || mistakes30[29]["questionText"] != qs30[29].Prompt {
		t.Fatalf("30 题批量导入顺序或数量异常: len=%d", len(mistakes30))
	}
	if tbPtr, _ := mistakes30[0]["textbookTitle"].(*string); tbPtr != nil {
		t.Fatalf("未绑定教材时 textbookTitle 应为 nil，实际 %q", *tbPtr)
	}
	if chPtr, _ := mistakes30[0]["chapterTitle"].(*string); chPtr != nil {
		t.Fatalf("未绑定章节时 chapterTitle 应为 nil，实际 %q", *chPtr)
	}
	if sqlCnt30 != 3 || beginCnt30 != 1 || insCnt30 != 1 {
		t.Fatalf("30 题导入应保持常量 3 条 SQL 与 1 次事务，实际 sql=%d begin=%d insert=%d", sqlCnt30, beginCnt30, insCnt30)
	}

	// 4. 部分重复与全部重复导入
	qsPartial, ansPartial := buildObjectiveQuestions(5, "部分重复卷", false)
	seedSubmission("asg_imp_partial", "sub_imp_partial", nil, nil, qsPartial, ansPartial)
	if _, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_partial",
		QuestionID:   "q_01",
	}); err != nil {
		t.Fatalf("预导入 q_01 失败: %v", err)
	}
	if _, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_partial",
		QuestionID:   "q_03",
	}); err != nil {
		t.Fatalf("预导入 q_03 失败: %v", err)
	}
	partialRes, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_partial",
	})
	if err != nil {
		t.Fatalf("部分重复导入失败: %v", err)
	}
	if partialRes["createdCount"] != 3 || partialRes["skippedCount"] != 2 || partialRes["alreadyImported"] != false {
		t.Fatalf("部分重复导入计数不符合预期: %#v", partialRes)
	}
	partialItems, _ := partialRes["mistakes"].([]map[string]any)
	if len(partialItems) != 3 ||
		partialItems[0]["questionText"] != qsPartial[1].Prompt ||
		partialItems[1]["questionText"] != qsPartial[3].Prompt ||
		partialItems[2]["questionText"] != qsPartial[4].Prompt {
		t.Fatalf("部分重复导入返回顺序不符合预期: %#v", partialItems)
	}

	// 全部重复导入：应跳过 INSERT 并返回 alreadyImported=true
	tracer.ResetAndStart()
	fullDupRes, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_partial",
	})
	sqlCntDup, beginCntDup, insCntDup, _ := tracer.Stop()
	if err != nil {
		t.Fatalf("全部重复导入失败: %v", err)
	}
	if fullDupPrimary, _ := fullDupRes["mistake"].(map[string]any); fullDupRes["createdCount"] != 0 || fullDupRes["skippedCount"] != 5 || fullDupRes["alreadyImported"] != true || fullDupPrimary != nil {
		t.Fatalf("全部重复导入结果不符合预期: %#v", fullDupRes)
	}
	if sqlCntDup != 2 || beginCntDup != 1 || insCntDup != 0 {
		t.Fatalf("全部重复导入不应执行 INSERT，实际 sql=%d begin=%d insert=%d", sqlCntDup, beginCntDup, insCntDup)
	}

	// 5. 批内重复题干：仅保留首次出现并递增 skippedCount
	dupBatchQs := []AssignmentQuestion{
		{ID: "dq1", Prompt: "同卷重复题干A", Points: 10, Type: "single_choice", AnswerKey: "B"},
		{ID: "dq2", Prompt: "同卷唯一题干B", Points: 10, Type: "single_choice", AnswerKey: "B"},
		{ID: "dq3", Prompt: "同卷重复题干A", Points: 10, Type: "single_choice", AnswerKey: "B"},
	}
	dupBatchAns := []map[string]any{
		{"questionId": "dq1", "answer": "A"},
		{"questionId": "dq2", "answer": "A"},
		{"questionId": "dq3", "answer": "A"},
	}
	seedSubmission("asg_imp_dupbatch", "sub_imp_dupbatch", nil, nil, dupBatchQs, dupBatchAns)
	dupBatchRes, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_dupbatch",
	})
	if err != nil {
		t.Fatalf("批内重复导入失败: %v", err)
	}
	if dupBatchRes["createdCount"] != 2 || dupBatchRes["skippedCount"] != 1 || dupBatchRes["alreadyImported"] != false {
		t.Fatalf("批内重复导入计数不符合预期: %#v", dupBatchRes)
	}
	dupBatchItems, _ := dupBatchRes["mistakes"].([]map[string]any)
	if len(dupBatchItems) != 2 || dupBatchItems[0]["questionText"] != "同卷重复题干A" || dupBatchItems[1]["questionText"] != "同卷唯一题干B" {
		t.Fatalf("批内重复导入顺序或内容异常: %#v", dupBatchItems)
	}

	// 6. 写入失败整体回滚：注入触发器在第 2 行抛出异常，验证返回 500 Internal 且第 1 行不会残留
	if _, err := pool.Exec(ctx, `
		CREATE OR REPLACE FUNCTION fail_on_rollback_sentinel_mistake()
		RETURNS trigger AS $$
		BEGIN
			IF NEW.question_text = '触发回滚的哨兵题目' THEN
				RAISE EXCEPTION 'simulated batch insert failure';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;

		CREATE TRIGGER trg_fail_on_rollback_sentinel_mistake
		BEFORE INSERT ON student_mistakes
		FOR EACH ROW
		EXECUTE FUNCTION fail_on_rollback_sentinel_mistake();
	`); err != nil {
		t.Fatalf("create rollback test trigger failed: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS trg_fail_on_rollback_sentinel_mistake ON student_mistakes`)
		_, _ = pool.Exec(ctx, `DROP FUNCTION IF EXISTS fail_on_rollback_sentinel_mistake()`)
	}()

	rollbackQs := []AssignmentQuestion{
		{ID: "rb1", Prompt: "回滚前正常题目1", Points: 10, Type: "single_choice", AnswerKey: "B"},
		{ID: "rb2", Prompt: "触发回滚的哨兵题目", Points: 10, Type: "single_choice", AnswerKey: "B"},
		{ID: "rb3", Prompt: "回滚前正常题目3", Points: 10, Type: "single_choice", AnswerKey: "B"},
	}
	rollbackAns := []map[string]any{
		{"questionId": "rb1", "answer": "A"},
		{"questionId": "rb2", "answer": "A"},
		{"questionId": "rb3", "answer": "A"},
	}
	seedSubmission("asg_imp_rollback", "sub_imp_rollback", nil, nil, rollbackQs, rollbackAns)
	_, rollbackErr := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
		SubmissionID: "sub_imp_rollback",
	})
	if rollbackErr == nil {
		t.Fatalf("批量写入触发异常时应返回错误而非静默跳过")
	}
	var apiErr *apierror.AppError
	if !errors.As(rollbackErr, &apiErr) || apiErr.Status != http.StatusInternalServerError {
		t.Fatalf("期望返回 500 apierror.Internal，实际 %v", rollbackErr)
	}
	var remainingRows int
	if err := pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM student_mistakes WHERE submission_id = 'sub_imp_rollback'
	`).Scan(&remainingRows); err != nil {
		t.Fatalf("query remaining rows after rollback failed: %v", err)
	}
	if remainingRows != 0 {
		t.Fatalf("事务回滚后不应残留任何记录，实际残留 %d 条", remainingRows)
	}
}

func BenchmarkImportFromSubmission_PG16(b *testing.B) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		b.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 ImportFromSubmission benchmark")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		b.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("bench_mistake_import_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		b.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	b.Cleanup(func() {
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
		b.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		b.Fatalf("RunMigrations failed: %v", err)
	}

	mistakeSvc := NewMistakeService(repository.NewMistakeRepository(pool))
	student := &auth.AuthUser{ID: "usr_student_01", SchoolID: "sch_triedu_01", Role: "student"}

	for _, size := range []int{10, 30} {
		asgID := fmt.Sprintf("asg_bench_imp_%d", size)
		subID := fmt.Sprintf("sub_bench_imp_%d", size)
		qs := make([]AssignmentQuestion, size)
		ans := make([]map[string]any, size)
		for i := 0; i < size; i++ {
			qid := fmt.Sprintf("bq_%02d", i+1)
			qs[i] = AssignmentQuestion{
				ID:        qid,
				Prompt:    fmt.Sprintf("基准测试 %d 题卷 - 第 %02d 题", size, i+1),
				Points:    5,
				Type:      "single_choice",
				Options:   []string{"A. 1", "B. 2"},
				AnswerKey: "B",
			}
			ans[i] = map[string]any{"questionId": qid, "answer": "A"}
		}
		qsJSON, _ := json.Marshal(qs)
		ansJSON, _ := json.Marshal(ans)
		if _, err := pool.Exec(ctx, `
			INSERT INTO assignments (
				id, course_id, class_id, teacher_user_id, title_zh, title_en,
				description_zh, description_en, questions_json, rubric_json,
				knowledge_points_json, due_at, max_score, status, assignment_type
			) VALUES (
				$1, 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '基准测试卷', 'Bench Quiz',
				'说明', 'Desc', $2, '[]',
				'["一元二次方程"]', NOW() + INTERVAL '2 days', 100, 'published', 'quiz'
			)
		`, asgID, string(qsJSON)); err != nil {
			b.Fatalf("seed bench assignment failed: %v", err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO submissions (id, assignment_id, student_user_id, content, answers_json, status)
			VALUES ($1, $2, $3, '基准测试提交', $4, 'submitted')
		`, subID, asgID, student.ID, string(ansJSON)); err != nil {
			b.Fatalf("seed bench submission failed: %v", err)
		}

		b.Run(fmt.Sprintf("%d_questions", size), func(b *testing.B) {
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				b.StopTimer()
				if _, err := pool.Exec(ctx, `DELETE FROM student_mistakes WHERE submission_id = $1`, subID); err != nil {
					b.Fatalf("cleanup bench mistakes failed: %v", err)
				}
				b.StartTimer()
				res, err := mistakeSvc.ImportFromSubmission(ctx, student, ImportMistakeFromSubmissionInput{
					SubmissionID: subID,
				})
				if err != nil {
					b.Fatalf("ImportFromSubmission failed: %v", err)
				}
				if res["createdCount"] != size {
					b.Fatalf("expected createdCount=%d, got %v", size, res["createdCount"])
				}
			}
		})
	}
}
