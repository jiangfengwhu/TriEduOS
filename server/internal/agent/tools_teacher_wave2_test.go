package agent

import (
	"context"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestTeacherWave2Tools_RBACVisibilityAndHITLPolicies(t *testing.T) {
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1", DisplayName: "张老师"}
	admin := &auth.AuthUser{ID: "a-1", Role: "admin", SchoolID: "sch-1", DisplayName: "管理员"}
	student := &auth.AuthUser{ID: "s-1", Role: "student", SchoolID: "sch-1", DisplayName: "小明"}
	parent := &auth.AuthUser{ID: "p-1", Role: "parent", SchoolID: "sch-1", DisplayName: "张家长"}

	wave2Tools := []string{
		"list_timetable_overrides",
		"create_timetable_date_override",
		"get_class_behavior_summary",
		"award_class_behavior",
		"send_batch_parent_messages",
	}

	for _, u := range []*auth.AuthUser{teacher, admin} {
		visible := map[string]bool{}
		for _, tool := range reg.ListToolsForUser(u) {
			visible[tool.Name] = true
		}
		for _, name := range wave2Tools {
			if !visible[name] {
				t.Fatalf("expected %s to see tool %q", u.Role, name)
			}
		}
	}

	for _, u := range []*auth.AuthUser{student, parent} {
		for _, tool := range reg.ListToolsForUser(u) {
			for _, name := range wave2Tools {
				if tool.Name == name {
					t.Fatalf("role %s must not see teacher/admin tool %q", u.Role, name)
				}
			}
		}
	}

	// Read-only tools must auto-execute
	for _, readTool := range []string{"list_timetable_overrides", "get_class_behavior_summary"} {
		p := EvaluateHitlPolicy(reg.Get(readTool), map[string]any{"classId": "cls-1"})
		if p.RequiresConfirmation || p.EffectiveRiskLevel != RiskRead {
			t.Fatalf("expected %s to be read-only auto-execute, got %+v", readTool, p)
		}
	}

	// Write tool: award_class_behavior
	awardPolicy := EvaluateHitlPolicy(reg.Get("award_class_behavior"), map[string]any{
		"classId":        "cls-1",
		"studentUserIds": []any{"stu-1", "stu-2"},
		"delta":          2,
		"category":       "positive",
	})
	if !awardPolicy.RequiresConfirmation || awardPolicy.EffectiveRiskLevel != RiskWrite {
		t.Fatalf("expected award_class_behavior to require write confirmation, got %+v", awardPolicy)
	}
	if len(awardPolicy.EditableFields) == 0 || !strings.Contains(awardPolicy.ImpactSummary, "2") {
		t.Fatalf("expected award_class_behavior to expose editable fields and impact summary, got %+v", awardPolicy)
	}

	// High-risk HITL tools: create_timetable_date_override & send_batch_parent_messages
	overridePolicy := EvaluateHitlPolicy(reg.Get("create_timetable_date_override"), map[string]any{
		"classId":      "cls-1",
		"overrideDate": "2026-05-12",
		"overrideType": "substitute",
	})
	if !overridePolicy.RequiresConfirmation || overridePolicy.EffectiveRiskLevel != RiskHighRisk {
		t.Fatalf("expected create_timetable_date_override to be high_risk+confirm, got %+v", overridePolicy)
	}
	if len(overridePolicy.EditableFields) == 0 || !strings.Contains(overridePolicy.ImpactSummary, "2026-05-12") {
		t.Fatalf("expected create_timetable_date_override impact summary to include date, got %+v", overridePolicy)
	}

	batchPolicy := EvaluateHitlPolicy(reg.Get("send_batch_parent_messages"), map[string]any{
		"classId":      "cls-1",
		"bodyTemplate": "各位家长好，{{parentName}}，请关注 {{studentName}} 本周作业。",
	})
	if !batchPolicy.RequiresConfirmation || batchPolicy.EffectiveRiskLevel != RiskHighRisk {
		t.Fatalf("expected send_batch_parent_messages to be high_risk+confirm, got %+v", batchPolicy)
	}
	if len(batchPolicy.EditableFields) == 0 || !strings.Contains(batchPolicy.ImpactSummary, "批量发送") {
		t.Fatalf("expected send_batch_parent_messages editable fields and impact summary, got %+v", batchPolicy)
	}
}

func TestExtendedSchemas_AssignmentTargetingAndPerPeriodAttendance(t *testing.T) {
	reg := NewDefaultToolRegistry()

	// 1. create_class_assignment extended fields
	assignTool := reg.Get("create_class_assignment")
	if assignTool == nil {
		t.Fatalf("create_class_assignment not registered")
	}
	validAssign := ValidateJSONSchema(assignTool.InputSchema, map[string]any{
		"classId":                 "cls-8a",
		"titleZh":                 "分层巩固练习",
		"dueAt":                   "2026-05-20T18:00:00Z",
		"targetStudentIds":        []any{"stu-1", "stu-2"},
		"targetGroupIds":          []any{"grp-a"},
		"latePolicy":              "deduct",
		"lateWindowMinutes":       120,
		"lateDeductPercent":       15,
		"autoRemindBeforeMinutes": 60,
	})
	if !validAssign.OK {
		t.Fatalf("expected valid extended create_class_assignment args to pass, got %+v", validAssign.Errors)
	}

	invalidLatePolicy := ValidateJSONSchema(assignTool.InputSchema, map[string]any{
		"classId":    "cls-8a",
		"titleZh":    "非法迟交策略测试",
		"dueAt":      "2026-05-20T18:00:00Z",
		"latePolicy": "invalid_policy",
	})
	if invalidLatePolicy.OK {
		t.Fatalf("expected invalid latePolicy enum to fail schema validation")
	}

	// 2. record_class_attendance per-period fields
	attTool := reg.Get("record_class_attendance")
	if attTool == nil {
		t.Fatalf("record_class_attendance not registered")
	}
	validSlotAtt := ValidateJSONSchema(attTool.InputSchema, map[string]any{
		"classId":         "cls-8a",
		"recordDate":      "2026-05-12",
		"timetableSlotId": "slot-1",
		"periodLabel":     "第 2 节 数学",
		"records": []any{
			map[string]any{"studentUserId": "stu-1", "status": "present"},
			map[string]any{"studentUserId": "stu-2", "status": "late"},
		},
	})
	if !validSlotAtt.OK {
		t.Fatalf("expected valid per-period record_class_attendance args to pass, got %+v", validSlotAtt.Errors)
	}

	// 3. get_timetable date range fields
	ttTool := reg.Get("get_timetable")
	if ttTool == nil {
		t.Fatalf("get_timetable not registered")
	}
	validTT := ValidateJSONSchema(ttTool.InputSchema, map[string]any{
		"classId":  "cls-8a",
		"fromDate": "2026-05-11",
		"toDate":   "2026-05-17",
	})
	if !validTT.OK {
		t.Fatalf("expected get_timetable with fromDate/toDate to pass, got %+v", validTT.Errors)
	}
}

func TestBatchMessageIdempotencyKey_StableAndConfirmationTokenBound(t *testing.T) {
	recipients := []service.BatchTeacherMessageRecipient{
		{ParentID: "par-1", StudentID: "stu-1"},
		{ParentID: "par-2", StudentID: "stu-2"},
	}
	subject := "期中家长会通知"
	body := "尊敬的{{parentName}}，请准时参加{{className}}家长会。"

	k1 := buildBatchMessageIdempotencyKey("tok_confirm_001", "tch-1", "cls-8a", recipients, subject, body)
	k2 := buildBatchMessageIdempotencyKey("tok_confirm_001", "tch-1", "cls-8a", recipients, subject, body)
	if k1 == "" || k1 != k2 {
		t.Fatalf("expected deterministic idempotency key for same confirmation token, got k1=%q k2=%q", k1, k2)
	}
	if !strings.HasPrefix(k1, "agent_batch_") {
		t.Fatalf("expected agent_batch_ prefix, got %q", k1)
	}

	k3 := buildBatchMessageIdempotencyKey("tok_confirm_002", "tch-1", "cls-8a", recipients, subject, body)
	if k3 == k1 {
		t.Fatalf("expected different confirmation tokens to produce distinct idempotency keys, got %q", k3)
	}
}

func TestWave2HighRiskTools_FailClosedGuardAndPreview(t *testing.T) {
	reg := NewDefaultToolRegistry()
	admin := &auth.AuthUser{ID: "a-1", Role: "admin", SchoolID: "sch-1", DisplayName: "管理员"}
	execCtx := &ToolExecutionContext{User: admin}

	// 1. Both high-risk tools fail closed in Guard when DB is unavailable (never bypass ownership check)
	resOverride := reg.Execute(context.Background(), "create_timetable_date_override", map[string]any{
		"classId":      "cls-8a",
		"overrideDate": "2026-05-12",
		"overrideType": "substitute",
		"subject":      "物理",
		"reason":       "数学老师外出教研",
	}, ToolExecuteOptions{
		User:      admin,
		Confirmed: false,
	})
	if resOverride.OK || resOverride.Audit.ErrorCode != "DB_UNAVAILABLE" {
		t.Fatalf("expected fail-closed DB_UNAVAILABLE guard on create_timetable_date_override without DB, got %+v", resOverride)
	}

	// 2. BuildConfirmationPreview for create_timetable_date_override builds structured confirmation preview with target date
	overrideTool := reg.Get("create_timetable_date_override")
	if overrideTool == nil || overrideTool.BuildConfirmationPreview == nil {
		t.Fatalf("expected create_timetable_date_override to define BuildConfirmationPreview")
	}
	overridePreview, err := overrideTool.BuildConfirmationPreview(context.Background(), map[string]any{
		"classId":      "cls-8a",
		"overrideDate": "2026-05-12",
		"overrideType": "substitute",
		"subject":      "物理",
		"reason":       "数学老师外出教研",
	}, execCtx)
	if err != nil {
		t.Fatalf("expected create_timetable_date_override BuildConfirmationPreview to succeed, got %v", err)
	}
	if overridePreview.Title == "" || !strings.Contains(overridePreview.Summary, "2026-05-12") {
		t.Fatalf("expected confirmation preview with overrideDate, got %+v", overridePreview)
	}

	// 3. send_batch_parent_messages also fails closed without DB
	resBatch := reg.Execute(context.Background(), "send_batch_parent_messages", map[string]any{
		"classId":         "cls-8a",
		"subjectTemplate": "本周学习反馈",
		"bodyTemplate":    "尊敬的{{parentName}}，{{studentName}}本周表现良好。",
	}, ToolExecuteOptions{
		User:      admin,
		Confirmed: false,
	})
	if resBatch.OK || resBatch.Audit.ErrorCode != "DB_UNAVAILABLE" {
		t.Fatalf("expected fail-closed DB_UNAVAILABLE guard on send_batch_parent_messages without DB, got %+v", resBatch)
	}

	// 4. send_batch_parent_messages BuildConfirmationPreview gracefully returns template preview
	batchTool := reg.Get("send_batch_parent_messages")
	if batchTool == nil || batchTool.BuildConfirmationPreview == nil {
		t.Fatalf("expected send_batch_parent_messages to define BuildConfirmationPreview")
	}
	batchPreview, err := batchTool.BuildConfirmationPreview(context.Background(), map[string]any{
		"classId":         "cls-8a",
		"subjectTemplate": "本周学习反馈",
		"bodyTemplate":    "尊敬的{{parentName}}，{{studentName}}本周表现良好。",
	}, execCtx)
	if err != nil {
		t.Fatalf("expected send_batch_parent_messages BuildConfirmationPreview to succeed, got %v", err)
	}
	if batchPreview.Title == "" || batchPreview.Summary == "" {
		t.Fatalf("expected non-empty batch confirmation preview, got %+v", batchPreview)
	}
}
