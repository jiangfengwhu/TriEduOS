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
