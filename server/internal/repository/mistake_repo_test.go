package repository

import (
	"strings"
	"testing"
	"time"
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

func TestNormalizeMistakePagination(t *testing.T) {
	if lim, off := NormalizeMistakePagination(0, 0); lim != DefaultMistakePageLimit || off != 0 {
		t.Fatalf("expected default (50, 0), got (%d, %d)", lim, off)
	}
	if lim, off := NormalizeMistakePagination(-10, -5); lim != DefaultMistakePageLimit || off != 0 {
		t.Fatalf("expected clamped (50, 0), got (%d, %d)", lim, off)
	}
	if lim, off := NormalizeMistakePagination(500, 120); lim != MaxMistakePageLimit || off != 120 {
		t.Fatalf("expected clamped (200, 120), got (%d, %d)", lim, off)
	}
	if lim, off := NormalizeMistakePagination(25, 10); lim != 25 || off != 10 {
		t.Fatalf("expected (25, 10), got (%d, %d)", lim, off)
	}
}

func TestEncodeDecodeMistakeCursor(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 30, 0, 123456000, time.UTC)
	due := now.Add(-2 * time.Hour)

	// 1. Default mode cursor round-trip
	row := MistakeRow{ID: "mst_001", UpdatedAt: now, CreatedAt: now.Add(-time.Hour)}
	cur := EncodeMistakeCursor(row, false)
	payload, upd, dueOut, createdOut, err := decodeMistakeCursor(cur, false)
	if err != nil || payload == nil || payload.ID != "mst_001" || upd == nil || !upd.Equal(now) || dueOut != nil || createdOut != nil {
		t.Fatalf("unexpected default cursor decode: payload=%+v upd=%v err=%v", payload, upd, err)
	}

	// 2. Mode mismatch must fail
	if _, _, _, _, err := decodeMistakeCursor(cur, true); err == nil {
		t.Fatalf("expected mode mismatch error when decoding default cursor in due mode")
	}

	// 3. Due mode with NULL due_at
	rowDueNull := MistakeRow{ID: "mst_002", CreatedAt: now, DueAt: nil}
	curDueNull := EncodeMistakeCursor(rowDueNull, true)
	payload, _, dueOut, createdOut, err = decodeMistakeCursor(curDueNull, true)
	if err != nil || payload == nil || !payload.DueNull || dueOut != nil || createdOut == nil || !createdOut.Equal(now) {
		t.Fatalf("unexpected due-null cursor decode: payload=%+v due=%v created=%v err=%v", payload, dueOut, createdOut, err)
	}

	// 4. Due mode with non-NULL due_at
	rowDue := MistakeRow{ID: "mst_003", CreatedAt: now, DueAt: &due}
	curDue := EncodeMistakeCursor(rowDue, true)
	payload, _, dueOut, createdOut, err = decodeMistakeCursor(curDue, true)
	if err != nil || payload == nil || payload.DueNull || dueOut == nil || !dueOut.Equal(due) || createdOut == nil || !createdOut.Equal(now) {
		t.Fatalf("unexpected due cursor decode: payload=%+v due=%v created=%v err=%v", payload, dueOut, createdOut, err)
	}

	// 5. Malformed cursor must fail
	if _, _, _, _, err := decodeMistakeCursor("!!!not-base64!!!", false); err == nil {
		t.Fatalf("expected error for malformed cursor")
	}
}
