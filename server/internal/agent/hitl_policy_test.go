package agent

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestBuildEditableFields_StructuredWidgetsAndEnumLabelsForAll13WriteTools(t *testing.T) {
	reg := NewDefaultToolRegistry()

	expectedArrayWidgets := map[string]map[string]string{
		"create_and_save_lesson_plan": {
			"objectives":      "tag_list",
			"keyPoints":       "tag_list",
			"difficultPoints": "tag_list",
		},
		"create_class_assignment": {
			"targetClassIds": "tag_list",
		},
		"remind_unread_parents": {
			"parentIds": "tag_list",
		},
		"record_class_attendance": {
			"records": "attendance_records",
		},
	}

	for toolName, wantWidgets := range expectedArrayWidgets {
		tool := reg.Get(toolName)
		if tool == nil {
			t.Fatalf("tool %q not found", toolName)
		}
		fields := BuildEditableFields(tool)
		byName := make(map[string]EditableField, len(fields))
		for _, f := range fields {
			byName[f.Name] = f
		}
		for fieldName, wantWidget := range wantWidgets {
			ef, ok := byName[fieldName]
			if !ok {
				t.Fatalf("tool %q missing expected editable field %q", toolName, fieldName)
			}
			if ef.Widget != wantWidget {
				t.Fatalf("tool %q field %q: expected widget %q, got %q", toolName, fieldName, wantWidget, ef.Widget)
			}
			if ef.Label == "" || ef.LabelEn == "" {
				t.Fatalf("tool %q field %q: expected bilingual labels, got zh=%q en=%q", toolName, fieldName, ef.Label, ef.LabelEn)
			}
		}
	}

	// Verify all enum fields across all 13 whitelisted write tools expose complete bilingual EnumLabels
	// AND verify every whitelisted field exists in InputSchema.Properties and every tool generates >= 1 editable field.
	for toolName, whitelist := range toolEditableFieldWhitelist {
		tool := reg.Get(toolName)
		if tool == nil {
			t.Fatalf("whitelisted tool %q not found in registry", toolName)
		}
		for _, fieldName := range whitelist {
			if _, ok := tool.InputSchema.Properties[fieldName]; !ok {
				t.Fatalf("whitelisted field %q for tool %q does not exist in InputSchema.Properties", fieldName, toolName)
			}
		}
		fields := BuildEditableFields(tool)
		if len(fields) == 0 {
			t.Fatalf("whitelisted tool %q generated 0 editable fields", toolName)
		}
		for _, f := range fields {
			if len(f.Enum) == 0 {
				continue
			}
			if len(f.EnumLabels) < len(f.Enum) {
				t.Fatalf("tool %q enum field %q missing EnumLabels: enum=%v labels=%+v", toolName, f.Name, f.Enum, f.EnumLabels)
			}
			for _, opt := range f.Enum {
				key := fmt.Sprintf("%v", opt)
				lbl, ok := f.EnumLabels[key]
				if !ok || lbl.Zh == "" || lbl.En == "" {
					t.Fatalf("tool %q enum field %q option %q missing zh/en label: %+v", toolName, f.Name, key, lbl)
				}
			}
		}
	}

	// Verify grade_assignment_submission exposes reason with grading-specific label
	gradeFields := BuildEditableFields(reg.Get("grade_assignment_submission"))
	gradeByName := map[string]EditableField{}
	for _, f := range gradeFields {
		gradeByName[f.Name] = f
	}
	if reasonField, ok := gradeByName["reason"]; !ok {
		t.Fatalf("expected grade_assignment_submission to include editable field 'reason'")
	} else if reasonField.Label != "打回订正原因" {
		t.Fatalf("expected grade_assignment_submission reason label='打回订正原因', got %q", reasonField.Label)
	}

	// Verify remind_missing_submissions exposes studentIds (tag_list) instead of message
	remindFields := BuildEditableFields(reg.Get("remind_missing_submissions"))
	remindByName := map[string]EditableField{}
	for _, f := range remindFields {
		remindByName[f.Name] = f
	}
	if _, hasMsg := remindByName["message"]; hasMsg {
		t.Fatalf("remind_missing_submissions must not expose non-schema field 'message'")
	}
	if stuField, ok := remindByName["studentIds"]; !ok || stuField.Widget != "tag_list" {
		t.Fatalf("expected remind_missing_submissions to expose studentIds with widget=tag_list, got %+v", stuField)
	}

	// Verify date/datetime/segmented widgets on key tools
	leaveTool := reg.Get("create_parent_leave_request")
	leaveFields := BuildEditableFields(leaveTool)
	leaveByName := map[string]EditableField{}
	for _, f := range leaveFields {
		leaveByName[f.Name] = f
	}
	if leaveByName["leaveType"].Widget != "segmented" {
		t.Fatalf("expected leaveType widget=segmented, got %q", leaveByName["leaveType"].Widget)
	}
	if leaveByName["startDate"].Widget != "date" || leaveByName["endDate"].Widget != "date" {
		t.Fatalf("expected startDate/endDate widget=date, got %q/%q", leaveByName["startDate"].Widget, leaveByName["endDate"].Widget)
	}

	asgTool := reg.Get("create_class_assignment")
	asgFields := BuildEditableFields(asgTool)
	asgByName := map[string]EditableField{}
	for _, f := range asgFields {
		asgByName[f.Name] = f
	}
	if asgByName["dueAt"].Widget != "datetime" {
		t.Fatalf("expected dueAt widget=datetime, got %q", asgByName["dueAt"].Widget)
	}
	if asgByName["maxScore"].Min == nil || *asgByName["maxScore"].Min != 1 || asgByName["maxScore"].Max == nil || *asgByName["maxScore"].Max != 1000 {
		t.Fatalf("expected maxScore min=1 max=1000, got %+v", asgByName["maxScore"])
	}
}

func TestEvaluateHitlPolicy_WorkspacePrefillTargetAndSecurityGuardrails(t *testing.T) {
	reg := NewDefaultToolRegistry()

	lpDecision := EvaluateHitlPolicy(reg.Get("create_and_save_lesson_plan"), map[string]any{
		"subject": "数学",
		"topic":   "一次函数",
	})
	if !lpDecision.RequiresConfirmation {
		t.Fatalf("expected create_and_save_lesson_plan to require confirmation")
	}
	if lpDecision.WorkspaceTarget == nil || lpDecision.WorkspaceTarget.Tab != "lesson-prep" || !lpDecision.WorkspaceTarget.SupportsDraft {
		t.Fatalf("expected lesson-prep workspace target, got %+v", lpDecision.WorkspaceTarget)
	}

	// Security guardrail: non-whitelisted field injection must still be rejected with FIELD_NOT_EDITABLE
	res := ValidateAndMergeEditedParams(
		map[string]any{
			"subject":    "数学",
			"topic":      "一次函数",
			"textbookId": "tb_1",
		},
		map[string]any{
			"textbookId": "tb_hacked",
		},
		lpDecision.EditableFields,
	)
	if res.OK || res.Code != "FIELD_NOT_EDITABLE" {
		t.Fatalf("expected FIELD_NOT_EDITABLE for non-whitelisted textbookId, got %+v", res)
	}

	// Structured array edits must merge cleanly and pass tool JSONSchema validation
	merged := ValidateAndMergeEditedParams(
		map[string]any{
			"subject":    "数学",
			"topic":      "一次函数",
			"objectives": []any{"原目标"},
		},
		map[string]any{
			"objectives":      []any{"理解一次函数定义", "掌握斜率与截距意义"},
			"keyPoints":       []any{"一次函数图像特征"},
			"difficultPoints": []any{"数形结合应用"},
		},
		lpDecision.EditableFields,
	)
	if !merged.OK {
		t.Fatalf("expected structured array edit to succeed, got %+v", merged)
	}
	schemaRes := ValidateJSONSchema(reg.Get("create_and_save_lesson_plan").InputSchema, merged.MergedParams)
	if !schemaRes.OK {
		t.Fatalf("expected merged lesson plan params to pass JSONSchema validation, got %+v", schemaRes.Errors)
	}

	// Verify PendingActionItem JSON serialization preserves backward compatibility when WorkspaceTarget is nil
	raw, err := json.Marshal(PendingActionItem{
		ID:       "agact_1",
		ToolName: "publish_announcement",
	})
	if err != nil {
		t.Fatalf("marshal PendingActionItem failed: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if _, exists := decoded["workspaceTarget"]; exists {
		t.Fatalf("expected workspaceTarget to be omitted when nil")
	}
}
