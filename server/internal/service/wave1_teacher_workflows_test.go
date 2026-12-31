package service

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestWave1_SchoolQuestionBankPermissionsAndIsolation(t *testing.T) {
	tA := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	tA2 := &auth.AuthUser{ID: "usr_t2", SchoolID: "sch_01", Role: "teacher"}
	tB := &auth.AuthUser{ID: "usr_t3", SchoolID: "sch_02", Role: "teacher"}
	adminA := &auth.AuthUser{ID: "usr_adm1", SchoolID: "sch_01", Role: "admin"}
	studentA := &auth.AuthUser{ID: "usr_s1", SchoolID: "sch_01", Role: "student"}

	// Same-school teachers and admins can read; cross-school or student/parent cannot
	if !CanReadSchoolQuestion(tA, "sch_01") {
		t.Fatalf("expected same-school teacher to read school question")
	}
	if !CanReadSchoolQuestion(tA2, "sch_01") {
		t.Fatalf("expected peer teacher in same school to read school question")
	}
	if !CanReadSchoolQuestion(adminA, "sch_01") {
		t.Fatalf("expected same-school admin to read school question")
	}
	if CanReadSchoolQuestion(tB, "sch_01") {
		t.Fatalf("expected cross-school teacher to be denied reading school question")
	}
	if CanReadSchoolQuestion(studentA, "sch_01") {
		t.Fatalf("expected student to be denied reading school question")
	}

	// Creator or same-school admin can modify; other teachers or cross-school users cannot
	if !CanModifySchoolQuestion(tA, "sch_01", "usr_t1") {
		t.Fatalf("expected creator to modify own school question")
	}
	if !CanModifySchoolQuestion(adminA, "sch_01", "usr_t1") {
		t.Fatalf("expected same-school admin to modify school question")
	}
	if CanModifySchoolQuestion(tA2, "sch_01", "usr_t1") {
		t.Fatalf("expected non-creator peer teacher to be denied modifying school question")
	}
	if CanModifySchoolQuestion(tB, "sch_01", "usr_t1") {
		t.Fatalf("expected cross-school teacher to be denied modifying school question")
	}
}

func TestWave1_LayeredLessonPlanBackwardCompatibilityAndAI(t *testing.T) {
	// Historical lesson plan without layeredPlan serializes cleanly
	legacy := repository.LessonPlanItem{
		ID:          "lp_legacy_1",
		Topic:       "一元二次方程",
		LayeredPlan: nil,
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatalf("marshal legacy lesson plan: %v", err)
	}
	var decoded repository.LessonPlanItem
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal legacy lesson plan: %v", err)
	}
	if decoded.LayeredPlan != nil {
		t.Fatalf("expected nil LayeredPlan for historical plan, got %+v", decoded.LayeredPlan)
	}

	// Layered plan with all 3 tiers round-trips cleanly
	layered := repository.LessonPlanItem{
		ID:    "lp_layered_1",
		Topic: "勾股定理分层教案",
		LayeredPlan: &repository.LessonPlanLayeredData{
			Basic: &repository.LessonPlanLayerContent{
				Objectives:        []string{"识记勾股定理公式"},
				TeachingFlowNotes: "结合直观拼图理解公式",
			},
			Standard: &repository.LessonPlanLayerContent{
				Objectives:        []string{"应用勾股定理解决直角三角形问题"},
				TeachingFlowNotes: "例题讲解与变式训练",
			},
			Challenge: &repository.LessonPlanLayerContent{
				Objectives:        []string{"综合几何证明与最值探究"},
				TeachingFlowNotes: "引导学生尝试多种证明方法",
			},
		},
	}
	rawLayered, err := json.Marshal(layered)
	if err != nil {
		t.Fatalf("marshal layered lesson plan: %v", err)
	}
	var decodedLayered repository.LessonPlanItem
	if err := json.Unmarshal(rawLayered, &decodedLayered); err != nil {
		t.Fatalf("unmarshal layered lesson plan: %v", err)
	}
	if decodedLayered.LayeredPlan == nil || decodedLayered.LayeredPlan.Challenge == nil || len(decodedLayered.LayeredPlan.Challenge.Objectives) != 1 {
		t.Fatalf("expected layered plan challenge objectives to round-trip, got %+v", decodedLayered.LayeredPlan)
	}

	// Fallback AI generator produces layeredPlan
	mockReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	resp, err := ai.GenerateStructuredLessonPlan(context.Background(), mockReg, ai.GenerateLessonPlanInput{
		Subject: "数学",
		Topic:   "二次函数",
	})
	if err != nil {
		t.Fatalf("GenerateStructuredLessonPlan failed: %v", err)
	}
	if resp.Draft.LayeredPlan == nil || resp.Draft.LayeredPlan.Basic == nil || resp.Draft.LayeredPlan.Standard == nil || resp.Draft.LayeredPlan.Challenge == nil {
		t.Fatalf("expected fallback lesson plan draft to populate layeredPlan, got %+v", resp.Draft.LayeredPlan)
	}
}

func TestWave1_MixedQuizAutoGradingRetentionAndAllObjectiveRegression(t *testing.T) {
	// 1. Mixed quiz (2 objective + 1 subjective): retains objective auto-scores, does NOT auto-finalize
	mixedQuestions := []AssignmentQuestion{
		{
			ID: "q1", Type: "multiple-choice", Prompt: "2+2=?",
			Options: []string{"A. 3", "B. 4", "C. 5"}, AnswerKey: "B", Points: 20,
		},
		{
			ID: "q2", Type: "true_false", Prompt: "地球是圆的", AnswerKey: "正确", Points: 20,
		},
		{
			ID: "q3", Type: "short_answer", Prompt: "简述光合作用的意义", AnswerKey: "产生氧气与有机物", Points: 60,
		},
	}
	mixedRes := EvaluateObjectiveQuestionsWithPolicy(mixedQuestions, map[string]string{
		"q1": "B",
		"q2": "错误",
		"q3": "植物制造氧气",
	}, 100, MultiSelectScoringAllOrNothing)

	if !mixedRes.HasObjective || mixedRes.AllObjective {
		t.Fatalf("expected HasObjective=true and AllObjective=false, got %+v", mixedRes)
	}
	if mixedRes.ShouldAutoFinalize {
		t.Fatalf("mixed quiz must NOT auto-finalize to graded")
	}
	if mixedRes.AutoObjectiveScore == nil || *mixedRes.AutoObjectiveScore != 20 {
		t.Fatalf("expected AutoObjectiveScore=20, got %v", mixedRes.AutoObjectiveScore)
	}
	if mixedRes.AutoSummary == nil || mixedRes.AutoSummary.TotalObjective != 2 || mixedRes.AutoSummary.CorrectCount != 1 || mixedRes.AutoSummary.TotalQuestions != 3 {
		t.Fatalf("unexpected AutoSummary: %+v", mixedRes.AutoSummary)
	}
	if len(mixedRes.QuestionScores) != 2 {
		t.Fatalf("expected 2 auto-graded objective question scores, got %d", len(mixedRes.QuestionScores))
	}

	// 2. All-objective quiz: preserves existing auto-finalize behavior and scales to maxScore
	allObjQuestions := []AssignmentQuestion{
		{ID: "q1", Type: "multiple_choice", Prompt: "1+1=?", Options: []string{"A. 2", "B. 3"}, AnswerKey: "A", Points: 5},
		{ID: "q2", Type: "true_false", Prompt: "1>0", AnswerKey: "true", Points: 5},
	}
	allObjRes := EvaluateObjectiveQuestionsWithPolicy(allObjQuestions, map[string]string{
		"q1": "A",
		"q2": "true",
	}, 100, MultiSelectScoringAllOrNothing)

	if !allObjRes.ShouldAutoFinalize {
		t.Fatalf("all-objective quiz must auto-finalize")
	}
	if allObjRes.FinalAutoScore == nil || *allObjRes.FinalAutoScore != 100 {
		t.Fatalf("expected FinalAutoScore=100, got %v", allObjRes.FinalAutoScore)
	}
}

func TestWave1_ValidateAndSummarizeQuestionScores(t *testing.T) {
	questions := []AssignmentQuestion{
		{ID: "q1", Points: 40},
		{ID: "q2", Points: 60},
	}

	// Auto-sum when explicit score is omitted
	total, norm, err := ValidateAndSummarizeQuestionScores([]QuestionScoreItem{
		{QuestionID: "q1", Score: 35, MaxPoints: 40, AutoGraded: true},
		{QuestionID: "q2", Score: 52.5, MaxPoints: 60, Comment: "步骤清晰"},
	}, questions, nil, 100)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(norm) != 2 || total != 87.5 {
		t.Fatalf("expected 2 items and total=87.5, got len=%d total=%v", len(norm), total)
	}

	// Reject out-of-range per-question score
	_, _, err = ValidateAndSummarizeQuestionScores([]QuestionScoreItem{
		{QuestionID: "q1", Score: 45, MaxPoints: 40},
	}, questions, nil, 100)
	if err == nil {
		t.Fatalf("expected validation error when per-question score exceeds maxScore")
	}

	// Legacy submission without questionScores uses explicit score
	explicit := 90.0
	totalLegacy, normLegacy, err := ValidateAndSummarizeQuestionScores(nil, questions, &explicit, 100)
	if err != nil || len(normLegacy) != 0 || totalLegacy != 90 {
		t.Fatalf("expected legacy compatibility with total=90, got len=%d total=%v err=%v", len(normLegacy), totalLegacy, err)
	}
}

func TestWave1_AIGradeSuggestionRubricAndGracefulDegradation(t *testing.T) {
	mockReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	// With rubric criteria -> returns rubricScores
	withRubric, err := ai.GenerateSubmissionAIGrade(context.Background(), mockReg, ai.SubmissionGradeInput{
		AssignmentTitle:   "作文批改",
		SubmissionContent: "这是一篇结构清晰、论证充分的议论文，包含多个论据与总结段落。",
		MaxScore:          100,
		Rubric: []ai.GeneratedAssignmentRubricItem{
			{Criterion: "立意与结构", MaxPoints: 40},
			{Criterion: "语言表达", MaxPoints: 60},
		},
	})
	if err != nil {
		t.Fatalf("GenerateSubmissionAIGrade with rubric failed: %v", err)
	}
	if len(withRubric.RubricScores) != 2 {
		t.Fatalf("expected 2 rubricScores, got %d", len(withRubric.RubricScores))
	}

	// Without rubric -> gracefully returns empty rubricScores and valid overall score
	noRubric, err := ai.GenerateSubmissionAIGrade(context.Background(), mockReg, ai.SubmissionGradeInput{
		AssignmentTitle:   "常规作业",
		SubmissionContent: "完成了全部习题。",
		MaxScore:          100,
	})
	if err != nil {
		t.Fatalf("GenerateSubmissionAIGrade without rubric failed: %v", err)
	}
	if len(noRubric.RubricScores) != 0 {
		t.Fatalf("expected empty rubricScores when no rubric configured, got %d", len(noRubric.RubricScores))
	}
	if noRubric.SuggestedScore <= 0 {
		t.Fatalf("expected positive suggested score without rubric, got %v", noRubric.SuggestedScore)
	}
}

func TestWave1_CommentTemplateIsolation(t *testing.T) {
	t1 := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	t2 := &auth.AuthUser{ID: "usr_t2", SchoolID: "sch_01", Role: "teacher"}
	admin := &auth.AuthUser{ID: "usr_adm", SchoolID: "sch_01", Role: "admin"}

	if !CanManageCommentTemplate(t1, "usr_t1") {
		t.Fatalf("expected owner teacher to manage own comment template")
	}
	if CanManageCommentTemplate(t2, "usr_t1") {
		t.Fatalf("expected other teacher to be denied managing another teacher's comment template")
	}
	if CanManageCommentTemplate(admin, "usr_t1") {
		t.Fatalf("expected personal comment template to be isolated by teacher_user_id")
	}
}

func TestWave1_GradebookWeightsValidationAndCalculation(t *testing.T) {
	// Sum != 100 rejected
	if err := ValidateGradebookWeights(map[string]float64{
		"homework": 30, "quiz": 20, "midterm": 20, "final": 20, "participation": 5,
	}, "normalize"); err == nil {
		t.Fatalf("expected error when weights sum to 95")
	}

	// Negative weight rejected
	if err := ValidateGradebookWeights(map[string]float64{
		"homework": -10, "quiz": 30, "midterm": 30, "final": 40, "participation": 10,
	}, "normalize"); err == nil {
		t.Fatalf("expected error for negative weight")
	}

	// Invalid policy rejected
	if err := ValidateGradebookWeights(map[string]float64{
		"homework": 25, "quiz": 20, "midterm": 20, "final": 25, "participation": 10,
	}, "drop_lowest"); err == nil {
		t.Fatalf("expected error for invalid missing policy")
	}

	// Valid weights sum == 100
	weights := map[string]float64{
		"homework": 40, "quiz": 20, "midterm": 0, "final": 40, "participation": 0,
	}
	if err := ValidateGradebookWeights(weights, "normalize"); err != nil {
		t.Fatalf("expected valid weights to pass, got %v", err)
	}

	// Missing "final" category:
	// - normalize policy re-normalizes homework(40) + quiz(20) = 60 -> homework=66.67%, quiz=33.33%
	//   scores: homework=90, quiz=60 => (90*40 + 60*20)/60 = 4800/60 = 80.0
	catScores := map[string]float64{
		"homework": 90,
		"quiz":     60,
	}
	wNorm, effNorm := ComputeWeightedGrade(catScores, weights, "normalize")
	if wNorm == nil || *wNorm != 80.0 {
		t.Fatalf("expected normalize weighted score=80.0, got %v (eff=%+v)", wNorm, effNorm)
	}

	// - zero policy counts missing final(40) as 0 => (90*40 + 60*20 + 0*40)/100 = 48.0
	wZero, _ := ComputeWeightedGrade(catScores, weights, "zero")
	if wZero == nil || *wZero != 48.0 {
		t.Fatalf("expected zero-policy weighted score=48.0, got %v", wZero)
	}
}

func TestWave1_AnalyzeAssignmentQuestionsFaultToleranceAndDistractor(t *testing.T) {
	questionsJSON := `[
		{"id":"q1","type":"multiple-choice","prompt":"方程 x^2=4 的解","options":["A. 2","B. -2","C. ±2","D. 4"],"answerKey":"C","points":10},
		{"id":"q2","type":"short_answer","prompt":"写出推导过程","answerKey":"开平方","points":20}
	]`
	subs := []SubmissionAnalyticsInput{
		{
			StudentName:        "张三",
			Status:             "graded",
			AnswersJSON:        `{"q1":"A","q2":"直接写答案"}`,
			QuestionScoresJSON: `[{"questionId":"q1","score":0,"maxPoints":10},{"questionId":"q2","score":18,"maxPoints":20}]`,
		},
		{
			StudentName:        "李四",
			Status:             "graded",
			AnswersJSON:        `{"q1":"A","q2":"漏掉负根"}`,
			QuestionScoresJSON: `[{"questionId":"q1","score":0,"maxPoints":10},{"questionId":"q2","score":10,"maxPoints":20,"comment":"漏掉了负根"}]`,
		},
		{
			StudentName:        "王五",
			Status:             "submitted",
			AnswersJSON:        `{bad json`, // fault-tolerant: must not panic
			QuestionScoresJSON: `not json`,
		},
		{
			StudentName:        "赵六",
			Status:             "graded",
			AnswersJSON:        `{"q1":"C","q2":"完整推导"}`,
			QuestionScoresJSON: `[{"questionId":"q1","score":10,"maxPoints":10},{"questionId":"q2","score":20,"maxPoints":20}]`,
		},
	}

	items := AnalyzeAssignmentQuestions(questionsJSON, subs)
	if len(items) != 2 {
		t.Fatalf("expected 2 analytics items, got %d", len(items))
	}
	// Sorted ascending by ScoreRate: q1 (33.33%) should come before q2 (80%)
	if items[0].QuestionID != "q1" {
		t.Fatalf("expected lowest scoreRate question q1 first, got %s", items[0].QuestionID)
	}
	if items[0].MostConfusingDistractor == nil || *items[0].MostConfusingDistractor != "A" {
		t.Fatalf("expected MostConfusingDistractor='A', got %v", items[0].MostConfusingDistractor)
	}
	if items[0].AnsweredCount != 3 || items[0].TotalSubmissions != 4 {
		t.Fatalf("expected AnsweredCount=3, TotalSubmissions=4, got %d/%d", items[0].AnsweredCount, items[0].TotalSubmissions)
	}
	if len(items[1].SubjectiveErrorSummary) == 0 {
		t.Fatalf("expected subjective error summary for low-scoring q2 answer")
	}
}

func TestWave1_AnalyzeAssignmentQuestionsBidirectionalOptionTextNormalization(t *testing.T) {
	questionsJSON := `[
		{"id":"q1","type":"single_choice","prompt":"抛物线 y=-(x-3)^2+5 的顶点与开口方向为","options":["A. (3, 5)，开口向下","B. (3, 5)，开口向上","C. (-3, 5)，开口向下","D. (-3, 5)，开口向上"],"answerKey":"A","points":10},
		{"id":"q2","type":"single_choice","prompt":"对称轴为直线 x=3 且开口向下的是","options":["(3, 5)，开口向下","(3, 5)，开口向上","(-3, 5)，开口向下","(-3, 5)，开口向上"],"answerKey":"(3, 5)，开口向下","points":10}
	]`
	subs := []SubmissionAnalyticsInput{
		{
			StudentName: "学生甲",
			Status:      "graded",
			// 学生答案存选项正文，标准答案为字母 A
			AnswersJSON: `{"q1":"(3, 5)，开口向下","q2":"A"}`,
		},
		{
			StudentName: "学生乙",
			Status:      "graded",
			AnswersJSON: `{"q1":"（3, 5），开口向下","q2":"B"}`,
		},
		{
			StudentName: "学生丙",
			Status:      "graded",
			AnswersJSON: `{"q1":"(3, 5)，开口向上","q2":"(3, 5)，开口向下"}`,
		},
	}

	items := AnalyzeAssignmentQuestions(questionsJSON, subs)
	byID := make(map[string]QuestionAnalyticsItem, len(items))
	for _, it := range items {
		byID[it.QuestionID] = it
	}

	q1 := byID["q1"]
	if q1.MostConfusingDistractor == nil || *q1.MostConfusingDistractor != "B" {
		t.Fatalf("q1 expected MostConfusingDistractor='B', got %v (dist=%+v)", q1.MostConfusingDistractor, q1.OptionDistribution)
	}
	for _, opt := range q1.OptionDistribution {
		if opt.Option == "A" {
			if !opt.IsCorrect || opt.Count != 2 || opt.IsDistractor {
				t.Fatalf("q1 option A expected IsCorrect=true Count=2 IsDistractor=false, got %+v", opt)
			}
		}
		if opt.Option == "B" {
			if opt.IsCorrect || opt.Count != 1 || !opt.IsDistractor {
				t.Fatalf("q1 option B expected IsCorrect=false Count=1 IsDistractor=true, got %+v", opt)
			}
		}
	}

	q2 := byID["q2"]
	if q2.MostConfusingDistractor == nil || *q2.MostConfusingDistractor != "B" {
		t.Fatalf("q2 expected MostConfusingDistractor='B', got %v (dist=%+v)", q2.MostConfusingDistractor, q2.OptionDistribution)
	}
	for _, opt := range q2.OptionDistribution {
		if opt.Option == "A" {
			if !opt.IsCorrect || opt.Count != 2 || opt.IsDistractor {
				t.Fatalf("q2 option A expected IsCorrect=true Count=2 IsDistractor=false, got %+v", opt)
			}
		}
	}
}

func TestWave1_StudentProfile360UnauthorizedRoleRejected(t *testing.T) {
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	student := &auth.AuthUser{ID: "usr_stu_01", SchoolID: "sch_01", Role: "student"}
	parent := &auth.AuthUser{ID: "usr_par_01", SchoolID: "sch_01", Role: "parent"}

	for _, u := range []*auth.AuthUser{student, parent} {
		_, err := svc.GetStudentProfile360(context.Background(), u, "cls_01", "usr_stu_01")
		if err == nil {
			t.Fatalf("expected 403 error for role %s", u.Role)
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != 403 {
			t.Fatalf("expected 403 AppError for role %s, got %v", u.Role, err)
		}
	}
}
