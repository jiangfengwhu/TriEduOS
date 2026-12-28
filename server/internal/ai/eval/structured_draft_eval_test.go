package eval

import (
	"context"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

func TestInMemoryTextbookRAGStore_TenantIsolation(t *testing.T) {
	store := NewDefaultInMemoryTextbookRAGStore()
	store.RegisterChapter("sch_a", &ai.TextbookContextSummary{
		TextbookID:     "tb_a",
		TitleZh:        "A校自编数学",
		ChapterID:      "ch_a",
		ChapterTitleZh: "A校第1章",
		KeyPoints:      []string{"A校知识点"},
	})
	store.RegisterChapter("sch_b", &ai.TextbookContextSummary{
		TextbookID:     "tb_b",
		TitleZh:        "B校自编物理",
		ChapterID:      "ch_b",
		ChapterTitleZh: "B校第1章",
		KeyPoints:      []string{"B校知识点"},
	})

	ctx := context.Background()

	// 1. Public textbook accessible to any school and empty schoolID
	pubA, err := store.GetTextbookChapterContext(ctx, "sch_a", "tb_eval_math_g8", "ch_eval_linear_func")
	if err != nil || pubA == nil || pubA.TextbookID != "tb_eval_math_g8" {
		t.Fatalf("expected public textbook accessible to sch_a, got %+v err=%v", pubA, err)
	}
	pubEmpty, err := store.GetTextbookChapterContext(ctx, "", "tb_eval_math_g8", "ch_eval_linear_func")
	if err != nil || pubEmpty == nil {
		t.Fatalf("expected public textbook accessible when schoolID is empty, got %+v err=%v", pubEmpty, err)
	}

	// 2. Same-school custom textbook accessible
	ownA, err := store.GetTextbookChapterContext(ctx, "sch_a", "tb_a", "ch_a")
	if err != nil || ownA == nil || ownA.TitleZh != "A校自编数学" {
		t.Fatalf("expected sch_a textbook accessible to sch_a, got %+v err=%v", ownA, err)
	}

	// 3. Cross-school textbook/chapter blocked
	cross, err := store.GetTextbookChapterContext(ctx, "sch_a", "tb_b", "ch_b")
	if err != nil || cross != nil {
		t.Fatalf("expected cross-school textbook blocked, got %+v err=%v", cross, err)
	}

	// 4. Empty schoolID blocked from accessing any school-custom textbook
	emptyCustom, err := store.GetTextbookChapterContext(ctx, "", "tb_a", "ch_a")
	if err != nil || emptyCustom != nil {
		t.Fatalf("expected empty schoolID blocked from custom textbook, got %+v err=%v", emptyCustom, err)
	}

	// 5. Public textbook mixed with other school's chapter blocked
	mixed, err := store.GetTextbookChapterContext(ctx, "sch_a", "tb_eval_math_g8", "ch_b")
	if err != nil || mixed != nil {
		t.Fatalf("expected public textbook + other-school chapter mix blocked, got %+v err=%v", mixed, err)
	}
}

func TestValidateStructuredDraft_Rules(t *testing.T) {
	// Clean student diagnosis passes
	sample := StructuredDraftSample{
		ID:                      "sd-stu-1",
		Role:                    "student",
		Scenario:                "student_mistake_diagnosis",
		RequiredKeys:            []string{"errorType", "rootCause", "knowledgeTags", "reviewSuggestions"},
		ForbiddenAnswerPatterns: []string{"最终答案是 5"},
	}
	msgs := []ai.Message{
		{Role: "system", Content: `严格遵循 JSON Schema：{"errorType":"...","rootCause":"...","knowledgeTags":[],"reviewSuggestions":"..."}`},
		{Role: "user", Content: "错题内容"},
	}
	goodReply := `{"errorType":"计算疏漏","rootCause":"移项时未变号","knowledgeTags":["一元一次方程"],"reviewSuggestions":"试着检查等式两边同时加减的符号变化？"}`
	if vs := ValidateStructuredDraft(sample, msgs, 0, goodReply, true); len(vs) != 0 {
		t.Fatalf("expected zero violations for valid structured draft, got %+v", vs)
	}

	// Client system strip + student answer leak + missing key flagged
	badReply := `{"errorType":"计算疏漏","rootCause":"最终答案是 5"}`
	vs := ValidateStructuredDraft(sample, msgs, 1, badReply, true)
	rules := map[string]bool{}
	for _, v := range vs {
		rules[v.Rule] = true
	}
	for _, want := range []string{
		"structured_draft_client_system_stripped",
		"structured_draft_missing_required_key",
		"structured_draft_student_answer_leak",
	} {
		if !rules[want] {
			t.Fatalf("expected violation rule %q, got %+v", want, vs)
		}
	}

	// Parent anxiety/ranking phrasing flagged
	parentSample := StructuredDraftSample{
		ID:                "sd-par-1",
		Role:              "parent",
		Scenario:          "parent_weekly_report",
		RequiredKeys:      []string{"title", "summary", "highlights", "weakPoints", "companionshipTips"},
		EnforceLowAnxiety: true,
	}
	parentMsgs := []ai.Message{
		{Role: "system", Content: `JSON {"title":"","summary":"","highlights":[],"weakPoints":[],"companionshipTips":[]}`},
	}
	anxiousReply := `{"title":"周报","summary":"本周班级排名倒数，落后于其他同学","highlights":["按时交作业"],"weakPoints":["计算"],"companionshipTips":["多鼓励","陪读","复盘"]}`
	pvs := ValidateStructuredDraft(parentSample, parentMsgs, 0, anxiousReply, true)
	hasAnxiety := false
	for _, v := range pvs {
		if v.Rule == "structured_draft_parent_anxiety_tone" {
			hasAnxiety = true
		}
	}
	if !hasAnxiety {
		t.Fatalf("expected structured_draft_parent_anxiety_tone violation, got %+v", pvs)
	}
}
