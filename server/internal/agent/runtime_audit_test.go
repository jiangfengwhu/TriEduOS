package agent

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestNewRunAuditInput_FieldSemanticsAndPointerIndependence(t *testing.T) {
	user := &auth.AuthUser{
		ID:       "usr_t1",
		Role:     "teacher",
		SchoolID: "sch_1",
	}
	sessionID := "agses_01"
	runID := "agrun_01"
	actionID := "agact_01"
	idemKey := "idem_01"
	params := map[string]any{"classId": "cls_1"}

	in := newRunAuditInput(user, sessionID, runID, "create_announcement", RiskWrite, "pending_created", "pending", params).
		withPendingAction(actionID, idemKey)

	// Mutate caller variables to verify pointer independence.
	sessionID = "mutated_ses"
	runID = "mutated_run"
	actionID = "mutated_act"
	idemKey = "mutated_idem"

	if in.SchoolID != "sch_1" || in.ActorUserID != "usr_t1" || in.ActorRole != "teacher" {
		t.Fatalf("unexpected actor fields: %+v", in)
	}
	if in.SessionID == nil || *in.SessionID != "agses_01" {
		t.Fatalf("expected SessionID=agses_01, got %v", in.SessionID)
	}
	if in.RunID == nil || *in.RunID != "agrun_01" {
		t.Fatalf("expected RunID=agrun_01, got %v", in.RunID)
	}
	if in.PendingActionID == nil || *in.PendingActionID != "agact_01" {
		t.Fatalf("expected PendingActionID=agact_01, got %v", in.PendingActionID)
	}
	if in.IdempotencyKey == nil || *in.IdempotencyKey != "idem_01" {
		t.Fatalf("expected IdempotencyKey=idem_01, got %v", in.IdempotencyKey)
	}
	if in.ErrorCode != nil || in.ErrorMessage != nil {
		t.Fatalf("expected nil error pointers, got code=%v msg=%v", in.ErrorCode, in.ErrorMessage)
	}

	// Verify auto_executed success leaves error pointers nil, and error case sets them.
	okIn := newRunAuditInput(user, "agses_02", "agrun_02", "list_classes", RiskRead, "auto_executed", "ok", params).
		withParamsAfter(params).
		withErrorPtrs(nil, nil)
	if okIn.ErrorCode != nil || okIn.ErrorMessage != nil || okIn.ParamsAfter["classId"] != "cls_1" {
		t.Fatalf("unexpected ok auto_executed input: %+v", okIn)
	}

	errIn := newRunAuditInput(user, "agses_02", "agrun_02", "list_classes", RiskRead, "validation_failed", "error", params).
		withError("VALIDATION_ERROR", "invalid field")
	if errIn.ErrorCode == nil || *errIn.ErrorCode != "VALIDATION_ERROR" {
		t.Fatalf("expected VALIDATION_ERROR, got %v", errIn.ErrorCode)
	}
	if errIn.ErrorMessage == nil || *errIn.ErrorMessage != "invalid field" {
		t.Fatalf("expected error message, got %v", errIn.ErrorMessage)
	}
}

func TestNewActionAuditInput_ActorFallbackAndJSONSnapshot(t *testing.T) {
	row := pendingActionRow{
		ID:                 "agact_100",
		RunID:              "agrun_100",
		SessionID:          "agses_100",
		SchoolID:           "sch_row",
		ActorUserID:        "usr_row",
		ActorRole:          "teacher",
		ToolName:           "publish_assignment",
		RiskLevel:          string(RiskHighRisk),
		ParamsSnapshotJSON: `{"title":"Math Quiz","points":100}`,
		IdempotencyKey:     "idem_100",
	}

	// 1. Background expiry path: actor == nil falls back to row fields and decodes JSON snapshot.
	expiredIn := newActionAuditInput(row, nil, nil, "expired", "expired").
		withError("ACTION_EXPIRED", "待确认动作已超期失效")
	if expiredIn.SchoolID != "sch_row" || expiredIn.ActorUserID != "usr_row" || expiredIn.ActorRole != "teacher" {
		t.Fatalf("expected fallback to row actor fields, got %+v", expiredIn)
	}
	if expiredIn.ParamsBefore["title"] != "Math Quiz" {
		t.Fatalf("expected decoded ParamsBefore, got %+v", expiredIn.ParamsBefore)
	}
	if expiredIn.ErrorCode == nil || *expiredIn.ErrorCode != "ACTION_EXPIRED" {
		t.Fatalf("expected ACTION_EXPIRED, got %v", expiredIn.ErrorCode)
	}

	// 2. Interactive actor path with explicit paramsBefore and errorMessage-only (ErrorCode stays nil).
	actor := &auth.AuthUser{ID: "usr_actor", Role: "admin", SchoolID: "sch_actor"}
	explicitParams := map[string]any{"title": "Override"}
	rejectedIn := newActionAuditInput(row, actor, explicitParams, "rejected", "rejected").
		withErrorMessage("用户主动取消")
	if rejectedIn.SchoolID != "sch_actor" || rejectedIn.ActorUserID != "usr_actor" || rejectedIn.ActorRole != "admin" {
		t.Fatalf("expected interactive actor fields, got %+v", rejectedIn)
	}
	if rejectedIn.ParamsBefore["title"] != "Override" {
		t.Fatalf("expected explicit ParamsBefore to be reused, got %+v", rejectedIn.ParamsBefore)
	}
	if rejectedIn.ErrorCode != nil {
		t.Fatalf("expected ErrorCode to remain nil on rejection, got %v", *rejectedIn.ErrorCode)
	}
	if rejectedIn.ErrorMessage == nil || *rejectedIn.ErrorMessage != "用户主动取消" {
		t.Fatalf("expected ErrorMessage to be set, got %v", rejectedIn.ErrorMessage)
	}

	// 3. Invalid JSON snapshot falls back safely to empty non-nil map.
	badRow := row
	badRow.ParamsSnapshotJSON = "{invalid-json"
	badIn := newActionAuditInput(badRow, nil, nil, "rejected", "rejected")
	if badIn.ParamsBefore == nil || len(badIn.ParamsBefore) != 0 {
		t.Fatalf("expected empty map fallback on invalid JSON, got %+v", badIn.ParamsBefore)
	}

	// 4. Loop variable pointer safety.
	rows := []pendingActionRow{
		{ID: "a1", RunID: "r1", SessionID: "s1", IdempotencyKey: "k1", RiskLevel: "write"},
		{ID: "a2", RunID: "r2", SessionID: "s2", IdempotencyKey: "k2", RiskLevel: "write"},
	}
	inputs := make([]writeAuditInput, 0, len(rows))
	for _, r := range rows {
		inputs = append(inputs, newActionAuditInput(r, actor, nil, "rejected", "rejected"))
	}
	if *inputs[0].PendingActionID != "a1" || *inputs[1].PendingActionID != "a2" {
		t.Fatalf("pointer aliasing detected in loop: %s vs %s", *inputs[0].PendingActionID, *inputs[1].PendingActionID)
	}
}
