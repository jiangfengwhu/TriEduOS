package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestAggregateClassMistakes_IncludesLegacyNullClassIDAndRanks(t *testing.T) {
	now := time.Now().UTC()
	tbID := "tb_math_g8"
	chID := "ch_math_g8_01"
	classID := "cls_0801"

	rows := []ClassMistakeRawRow{
		{
			ID:             "m1",
			StudentUserID:  "stu_1",
			ClassID:        &classID,
			Subject:        "数学",
			KnowledgePoint: "一次函数图像与性质",
			QuestionText:   "已知一次函数 y = -2x + 3，判断其经过的象限。",
			CorrectAnswer:  "第一、二、四象限",
			ErrorReason:    "斜率正负号与象限判断混淆",
			Difficulty:     "medium",
			MasteryStatus:  "unmastered",
			TextbookID:     &tbID,
			ChapterID:      &chID,
			UpdatedAt:      now.Add(-2 * time.Hour),
		},
		{
			// 历史无 class_id 错题，通过班级在册学生集合关联兜底进入聚合
			ID:             "m2",
			StudentUserID:  "stu_2",
			ClassID:        nil,
			Subject:        "数学",
			KnowledgePoint: "一次函数图像与性质",
			QuestionText:   "  已知一次函数 y = -2x + 3，判断其经过的象限。 ",
			CorrectAnswer:  "第一、二、四象限",
			ErrorReason:    "斜率正负号与象限判断混淆",
			Difficulty:     "medium",
			MasteryStatus:  "reviewing",
			UpdatedAt:      now.Add(-1 * time.Hour),
		},
		{
			ID:             "m3",
			StudentUserID:  "stu_3",
			ClassID:        nil,
			Subject:        "数学",
			KnowledgePoint: "分式方程增根检验",
			QuestionText:   "解分式方程 1/(x-2) = 2/(x^2-4)。",
			CorrectAnswer:  "无解（x=2为增根）",
			ErrorReason:    "未验根导致保留增根",
			Difficulty:     "hard",
			MasteryStatus:  "unmastered",
			UpdatedAt:      now,
		},
	}

	agg := AggregateClassMistakes(rows, 10, 10)
	if agg.TotalUnmasteredMistakes != 3 {
		t.Fatalf("expected 3 total mistakes, got %d", agg.TotalUnmasteredMistakes)
	}
	if agg.AffectedStudents != 3 {
		t.Fatalf("expected 3 affected students, got %d", agg.AffectedStudents)
	}
	if len(agg.KnowledgeGroups) != 2 {
		t.Fatalf("expected 2 knowledge groups, got %d", len(agg.KnowledgeGroups))
	}
	if agg.KnowledgeGroups[0].KnowledgePoint != "一次函数图像与性质" || agg.KnowledgeGroups[0].StudentCount != 2 {
		t.Fatalf("expected top group 一次函数图像与性质 with 2 students, got %+v", agg.KnowledgeGroups[0])
	}
	if agg.KnowledgeGroups[0].StudentRatio != 20.0 {
		t.Fatalf("expected 20%% ratio for 2/10 students, got %.2f", agg.KnowledgeGroups[0].StudentRatio)
	}
	if agg.KnowledgeGroups[0].TextbookID == nil || *agg.KnowledgeGroups[0].TextbookID != tbID {
		t.Fatalf("expected textbookId %q to be preserved on group, got %v", tbID, agg.KnowledgeGroups[0].TextbookID)
	}
	if len(agg.FrequentMistakes) != 2 {
		t.Fatalf("expected 2 deduplicated frequent mistakes, got %d", len(agg.FrequentMistakes))
	}
	if agg.FrequentMistakes[0].MistakeCount != 2 || agg.FrequentMistakes[0].StudentCount != 2 {
		t.Fatalf("expected top frequent mistake count=2 studentCount=2 (including nil class_id legacy row), got %+v", agg.FrequentMistakes[0])
	}
}

func TestBuildSanitizedLessonPrepClassContext_PrivacyAndBudget(t *testing.T) {
	// 构造包含 8 个薄弱点、8 道超长且含 PII（邮箱/手机号/学号/姓名标签）的聚合结果
	weakNodes := make([]ClassWeakKnowledgeNode, 0, 8)
	for i := 0; i < 8; i++ {
		weakNodes = append(weakNodes, ClassWeakKnowledgeNode{
			NodeID:       "kn_" + string(rune('a'+i)),
			NameZh:       "知识点_" + string(rune('A'+i)) + " 联系学生姓名：张三 zhangsan@school.edu.cn",
			AvgPKnow:     float64(30 + i*5),
			StudentCount: 12,
		})
	}
	longStem := strings.Repeat("已知抛物线与直线相交于两点，求参数取值范围并说明理由。", 15)
	mistakes := make([]ClassFrequentMistakeItem, 0, 8)
	for i := 0; i < 8; i++ {
		mistakes = append(mistakes, ClassFrequentMistakeItem{
			ID:             "m_" + string(rune('a'+i)),
			KnowledgePoint: "二次函数综合应用",
			QuestionText:   longStem + " 联系 13800138000 学号:20260001 student@example.com",
			ErrorReasons:   []string{"忽略判别式条件，同学：李四 多次遗漏"},
			MistakeCount:   10 - i,
			StudentCount:   8 - i,
			StudentIDs:     []string{"usr_stu_01", "usr_stu_02"},
		})
	}

	analytics := &ClassMistakesAnalyticsResult{
		ClassID:                 "cls_01",
		TotalStudents:           40,
		TotalUnmasteredMistakes: 52,
		AffectedStudents:        26,
		WeakNodes:               weakNodes,
		FrequentMistakes:        mistakes,
	}

	ctxObj, summary := BuildSanitizedLessonPrepClassContext(analytics, 5, 5, 1800)
	if ctxObj == nil || summary == nil {
		t.Fatalf("expected non-nil sanitized context and summary")
	}
	if len(ctxObj.WeakPoints) > 5 {
		t.Fatalf("expected at most 5 weak points, got %d", len(ctxObj.WeakPoints))
	}
	if len(ctxObj.FrequentMistakes) > 5 {
		t.Fatalf("expected at most 5 frequent mistakes, got %d", len(ctxObj.FrequentMistakes))
	}
	runeLen := utf8.RuneCountInString(ctxObj.PromptText)
	if runeLen == 0 || runeLen > 1800 {
		t.Fatalf("expected prompt text rune count in (0, 1800], got %d", runeLen)
	}

	// 严格脱敏校验：不得出现邮箱、手机号、学号、学生姓名或学生 ID
	forbidden := []string{"zhangsan@school.edu.cn", "student@example.com", "13800138000", "20260001", "张三", "李四", "usr_stu_01"}
	for _, token := range forbidden {
		if strings.Contains(ctxObj.PromptText, token) {
			t.Fatalf("sanitized prompt text leaked PII token %q:\n%s", token, ctxObj.PromptText)
		}
	}

	// 空数据时平滑返回 nil
	emptyCtx, emptySummary := BuildSanitizedLessonPrepClassContext(&ClassMistakesAnalyticsResult{ClassID: "cls_empty"}, 5, 5, 1800)
	if emptyCtx != nil || emptySummary != nil {
		t.Fatalf("expected nil context & summary for empty analytics")
	}
}

func TestGetClassMistakesAnalytics_AuthGuard(t *testing.T) {
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	ctx := context.Background()

	// 空 classId 返回 400
	if _, err := svc.GetClassMistakesAnalytics(ctx, &auth.AuthUser{ID: "t1", Role: "teacher", SchoolID: "sch1"}, "  ", ClassMistakesAnalyticsFilter{}); err == nil {
		t.Fatalf("expected 400 for empty classId")
	} else {
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 BadRequest, got %v", err)
		}
	}

	// 学生或家长角色返回 403
	for _, role := range []string{"student", "parent"} {
		_, err := svc.GetClassMistakesAnalytics(ctx, &auth.AuthUser{ID: "u1", Role: role, SchoolID: "sch1"}, "cls_01", ClassMistakesAnalyticsFilter{})
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for role %q, got %v", role, err)
		}
	}
}

type stubClassMistakesProvider struct {
	res       *ClassMistakesAnalyticsResult
	err       error
	callCount int
	lastClass string
}

func (p *stubClassMistakesProvider) GetClassMistakesAnalytics(
	_ context.Context,
	_ *auth.AuthUser,
	classID string,
	_ ClassMistakesAnalyticsFilter,
) (*ClassMistakesAnalyticsResult, error) {
	p.callCount++
	p.lastClass = classID
	return p.res, p.err
}

func TestGenerateLessonPlan_InjectsClassContextAndDegradesGracefully(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var capturedSystem, capturedUser string
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, m := range body.Messages {
			if m.Role == "system" {
				capturedSystem = m.Content
			}
			if m.Role == "user" {
				capturedUser = m.Content
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-test",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"role":    "assistant",
						"content": `{"objectives":["掌握一次函数斜率与象限判断"],"keyPoints":["一次函数图像特征"],"difficultPoints":["斜率正负号与象限对应关系"],"teachingFlow":[{"phase":"错题讲评","durationMinutes":15,"activity":"班级高频错题精讲","teacherAction":"针对一次函数象限易错点辨析","studentAction":"订正并完成变式练习"}],"differentiatedExercises":[{"level":"basic","prompt":"判断 y=-x+2 经过的象限","hint":"先看斜率与截距","type":"short-answer"}],"notes":"已融入班级学情"}`,
					},
				},
			},
		})
	}))
	defer mockLLM.Close()

	reg := ai.NewRegistry(config.AIConfig{}, mockLLM.Client())
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.classOwnershipChecker = func(_ context.Context, _ *auth.AuthUser, classID string) (bool, error) {
		return classID == "cls_0801", nil
	}

	provider := &stubClassMistakesProvider{
		res: &ClassMistakesAnalyticsResult{
			ClassID:                 "cls_0801",
			TotalStudents:           36,
			TotalUnmasteredMistakes: 14,
			AffectedStudents:        9,
			WeakNodes: []ClassWeakKnowledgeNode{
				{NodeID: "kn_1", NameZh: "一次函数图像与性质", AvgPKnow: 42.5, StudentCount: 20},
			},
			FrequentMistakes: []ClassFrequentMistakeItem{
				{
					ID:             "m1",
					KnowledgePoint: "一次函数图像与性质",
					QuestionText:   "已知 y=-2x+3，求图像经过的象限（张三 zhangsan@test.com 错题）",
					ErrorReasons:   []string{"斜率正负号混淆"},
					MistakeCount:   6,
					StudentCount:   5,
				},
			},
		},
	}
	svc.SetClassMistakesAnalyticsProvider(provider)

	teacher := &auth.AuthUser{ID: "t_1", Role: "teacher", SchoolID: "sch_01"}
	baseCfg := ai.RequestProviderConfig{
		Provider: string(ai.ProviderOpenAI),
		Model:    "gpt-4o-mini",
		APIKey:   "sk-test-key",
		BaseURL:  mockLLM.URL + "/v1",
		Locale:   "zh-CN",
	}

	// 1. 授课教师生成教案：应自动拉取并注入脱敏班级学情上下文
	res, err := svc.GenerateLessonPlan(context.Background(), teacher, ai.GenerateLessonPlanInput{
		RequestProviderConfig: baseCfg,
		ClassID:               "cls_0801",
		Subject:               "数学",
		Topic:                 "一次函数专题复习",
		GradeLevel:            8,
		TextbookID:            strPtr("tb_math_g8"),
		ChapterID:             strPtr("ch_01"),
	})
	if err != nil {
		t.Fatalf("GenerateLessonPlan failed: %v", err)
	}
	if provider.callCount != 1 || provider.lastClass != "cls_0801" {
		t.Fatalf("expected class mistakes provider called once for cls_0801, got count=%d class=%q", provider.callCount, provider.lastClass)
	}
	if !strings.Contains(capturedSystem, "班级高频错题") {
		t.Fatalf("expected system prompt to guide error-review lesson design, got: %s", capturedSystem)
	}
	if !strings.Contains(capturedUser, "一次函数图像与性质") || !strings.Contains(capturedUser, "斜率正负号混淆") {
		t.Fatalf("expected user prompt to include class weak point and error reason, got: %s", capturedUser)
	}
	if strings.Contains(capturedUser, "zhangsan@test.com") {
		t.Fatalf("expected user prompt to scrub student email PII, got: %s", capturedUser)
	}
	if res.ClassContextSummary == nil || res.ClassContextSummary.FrequentMistakeCount != 1 || len(res.ClassContextSummary.WeakPointNames) != 1 {
		t.Fatalf("expected populated ClassContextSummary, got %+v", res.ClassContextSummary)
	}

	// 2. 聚合查询失败时平滑降级，不阻断备课
	capturedUser = ""
	provider.res = nil
	provider.err = errors.New("db temporarily unavailable")
	resDegraded, err := svc.GenerateLessonPlan(context.Background(), teacher, ai.GenerateLessonPlanInput{
		RequestProviderConfig: baseCfg,
		ClassID:               "cls_0801",
		Subject:               "数学",
		Topic:                 "一次函数专题复习",
		GradeLevel:            8,
	})
	if err != nil {
		t.Fatalf("expected GenerateLessonPlan to degrade gracefully when analytics provider fails, got err: %v", err)
	}
	if resDegraded.ClassContextSummary != nil {
		t.Fatalf("expected nil ClassContextSummary when provider fails, got %+v", resDegraded.ClassContextSummary)
	}

	// 3. 非授课教师访问其他班级应返回 403
	_, err = svc.GenerateLessonPlan(context.Background(), teacher, ai.GenerateLessonPlanInput{
		RequestProviderConfig: baseCfg,
		ClassID:               "cls_other_school",
		Subject:               "数学",
		Topic:                 "越权测试",
	})
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for unauthorized classId, got %v", err)
	}
}
