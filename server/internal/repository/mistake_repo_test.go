package repository

import (
	"strings"
	"testing"
)

func TestBuildStudentMistakeQuery_DueOnlyAndOrdering(t *testing.T) {
	// 1. 默认全部错题：按 updated_at 倒序，不过滤 mastered
	whereAll, argsAll, orderAll := buildStudentMistakeQuery("stu_1", MistakeFilter{})
	if whereAll != "m.student_user_id = $1" {
		t.Fatalf("unexpected default where: %s", whereAll)
	}
	if len(argsAll) != 1 || argsAll[0] != "stu_1" {
		t.Fatalf("unexpected default args: %+v", argsAll)
	}
	if orderAll != "ORDER BY m.updated_at DESC" {
		t.Fatalf("expected default order by updated_at DESC, got %s", orderAll)
	}

	// 2. DueOnly 且未指定 MasteryStatus：自动排除 mastered，并按 due_at ASC NULLS FIRST, created_at ASC 排序
	whereDue, argsDue, orderDue := buildStudentMistakeQuery("stu_1", MistakeFilter{DueOnly: true})
	if !strings.Contains(whereDue, "(m.due_at IS NULL OR m.due_at <= NOW())") {
		t.Fatalf("expected due_at filter in where: %s", whereDue)
	}
	if !strings.Contains(whereDue, "m.mastery_status != 'mastered'") {
		t.Fatalf("expected mastered exclusion when MasteryStatus is empty: %s", whereDue)
	}
	if len(argsDue) != 1 || argsDue[0] != "stu_1" {
		t.Fatalf("unexpected due args: %+v", argsDue)
	}
	if orderDue != "ORDER BY m.due_at ASC NULLS FIRST, m.created_at ASC" {
		t.Fatalf("expected due order by due_at ASC NULLS FIRST, created_at ASC, got %s", orderDue)
	}

	// 3. DueOnly 同时显式传入 MasteryStatus：保留显式状态条件，不追加冲突的 != 'mastered'
	whereExplicit, argsExplicit, orderExplicit := buildStudentMistakeQuery("stu_1", MistakeFilter{
		DueOnly:       true,
		MasteryStatus: "mastered",
		Subject:       "数学",
	})
	if !strings.Contains(whereExplicit, "m.mastery_status = $3") {
		t.Fatalf("expected explicit mastery_status param in where: %s", whereExplicit)
	}
	if strings.Contains(whereExplicit, "m.mastery_status != 'mastered'") {
		t.Fatalf("should not append != 'mastered' when explicit MasteryStatus is provided: %s", whereExplicit)
	}
	if len(argsExplicit) != 3 || argsExplicit[1] != "数学" || argsExplicit[2] != "mastered" {
		t.Fatalf("unexpected explicit args: %+v", argsExplicit)
	}
	if orderExplicit != "ORDER BY m.due_at ASC NULLS FIRST, m.created_at ASC" {
		t.Fatalf("expected due order even with explicit MasteryStatus, got %s", orderExplicit)
	}
}
