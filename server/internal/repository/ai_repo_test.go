package repository

import (
	"strings"
	"testing"
)

func TestAssembleTutorContextWithBudget_PriorityAndStrictTruncation(t *testing.T) {
	sections := []TutorContextSection{
		{Priority: 1, MaxRunes: 120, Content: "核心会话：学科数学｜知识点二次函数顶点式"},
		{Priority: 2, MaxRunes: 120, Content: "实时工作台：当前页面教材阅读器｜聚焦实体第3章二次函数"},
		{Priority: 3, MaxRunes: 120, Content: "BKT薄弱先修：配方法（掌握度 32%）、因式分解（掌握度 41%）"},
		{Priority: 4, MaxRunes: 300, Content: "课件摘录：" + strings.Repeat("这是很长的校本课件与教材摘录内容，用于测试严格字符预算截断。", 40)},
	}

	budget := 180
	out := AssembleTutorContextWithBudget(sections, budget)
	if len([]rune(out)) > budget {
		t.Fatalf("expected assembled context <= %d runes, got %d runes: %q", budget, len([]rune(out)), out)
	}
	if !strings.Contains(out, "二次函数顶点式") {
		t.Fatalf("expected highest priority core section to be preserved, got: %q", out)
	}
	if !strings.Contains(out, "实时工作台") {
		t.Fatalf("expected live workspace section to be preserved, got: %q", out)
	}
	if !strings.Contains(out, "BKT薄弱先修") {
		t.Fatalf("expected BKT weak prerequisites section to be preserved, got: %q", out)
	}
	if !strings.HasSuffix(out, "…") {
		t.Fatalf("expected overflow courseware section to be truncated with ellipsis, got: %q", out)
	}
}

func TestResolveLocalizedTitle_PrefersEnglishAndFallsBackToChinese(t *testing.T) {
	if got := ResolveLocalizedTitle("en", "一次函数练习", "Linear Function Practice"); got != "Linear Function Practice" {
		t.Fatalf("expected title_en in en locale, got %q", got)
	}
	if got := ResolveLocalizedTitle("en", "一次函数练习", "   "); got != "一次函数练习" {
		t.Fatalf("expected fallback to title_zh when title_en is blank, got %q", got)
	}
	if got := ResolveLocalizedTitle("zh-CN", "一次函数练习", "Linear Function Practice"); got != "一次函数练习" {
		t.Fatalf("expected title_zh in zh-CN locale, got %q", got)
	}
	if got := ResolveLocalizedTitle("zh-CN", "", "Linear Function Practice"); got != "Linear Function Practice" {
		t.Fatalf("expected fallback to title_en when title_zh is empty, got %q", got)
	}
}

func TestFinalizeSubjectBreakdown_ComputesAverageAndFallbacks(t *testing.T) {
	order := []string{"数学", "英语"}
	byKey := map[string]*subjectMetricAcc{
		"数学": {
			subjectZh:            "数学",
			subjectEn:            "Math",
			completedAssignments: 2,
			totalAssignments:     2,
			gradedAssignments:    2,
			pctSum:               185.0,
			totalMistakes:        3,
			masteredMistakes:     2,
		},
		"英语": {
			subjectZh:            "英语",
			subjectEn:            "",
			completedAssignments: 1,
			totalAssignments:     2,
			gradedAssignments:    0,
		},
	}

	got := finalizeSubjectBreakdown(order, byKey)
	if len(got) != 2 {
		t.Fatalf("expected 2 subject metrics, got %d", len(got))
	}
	if got[0].SubjectEn != "Math" || got[0].AverageScore == nil || *got[0].AverageScore != 92.5 {
		t.Fatalf("unexpected math subject breakdown: %+v", got[0])
	}
	if got[0].MasteredMistakes != 2 || got[0].TotalMistakes != 3 {
		t.Fatalf("unexpected math mistake counts: %+v", got[0])
	}
	if got[1].SubjectEn != "英语" || got[1].AverageScore != nil {
		t.Fatalf("expected English fallback to subjectZh and nil avg score when ungraded, got %+v", got[1])
	}
}
