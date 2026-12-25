package agent

import (
	"context"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestTeacherWorkflowTools_RBACAndHitlPolicy(t *testing.T) {
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1"}
	student := &auth.AuthUser{ID: "s-1", Role: "student", SchoolID: "sch-1"}
	parent := &auth.AuthUser{ID: "p-1", Role: "parent", SchoolID: "sch-1"}

	wave1ReadTools := []string{
		"get_student_profile_360",
		"get_assignment_question_analytics",
		"search_school_question_bank",
		"list_teacher_comment_templates",
		"get_class_gradebook_weights",
	}
	wave1WriteTools := []string{
		"collect_questions_to_bank",
		"create_teacher_comment_template",
		"update_class_gradebook_weights",
	}

	allWave1 := append(append([]string{}, wave1ReadTools...), wave1WriteTools...)

	// Student & parent must never see or execute any Teacher Wave 1 tool
	for _, u := range []*auth.AuthUser{student, parent} {
		visible := make(map[string]bool)
		for _, vt := range reg.ListToolsForUser(u) {
			visible[vt.Name] = true
		}
		for _, name := range allWave1 {
			if visible[name] {
				t.Fatalf("role %s must not see teacher wave 1 tool %q", u.Role, name)
			}
		}
	}

	// Teacher sees all 8 Wave 1 tools
	teacherVisible := make(map[string]bool)
	for _, vt := range reg.ListToolsForUser(teacher) {
		teacherVisible[vt.Name] = true
	}
	for _, name := range allWave1 {
		if !teacherVisible[name] {
			t.Fatalf("teacher should see wave 1 tool %q", name)
		}
	}

	// All 5 read tools do NOT require HITL confirmation
	for _, name := range wave1ReadTools {
		policy := EvaluateHitlPolicy(reg.Get(name), map[string]any{})
		if policy.RequiresConfirmation || policy.EffectiveRiskLevel != RiskRead {
			t.Fatalf("read tool %q should not require HITL confirmation, got %+v", name, policy)
		}
	}

	// All 3 write tools MUST require HITL confirmation and expose editable fields
	for _, name := range wave1WriteTools {
		tool := reg.Get(name)
		policy := EvaluateHitlPolicy(tool, map[string]any{
			"assignmentId": "asg_1",
			"classId":      "cls_1",
			"content":      "书写规范，思路清晰！",
		})
		if !policy.RequiresConfirmation || policy.EffectiveRiskLevel != RiskWrite {
			t.Fatalf("write tool %q must require HITL write confirmation, got %+v", name, policy)
		}
		if len(policy.EditableFields) == 0 {
			t.Fatalf("write tool %q must expose editable fields", name)
		}
		if policy.ImpactSummary == "" {
			t.Fatalf("write tool %q must provide an impact summary", name)
		}
	}

	// Executing a Wave 1 write tool without confirmation must pause at confirmation gate
	res := reg.Execute(context.Background(), "create_teacher_comment_template", map[string]any{
		"category": "praise",
		"content":  "解题步骤规范，值得表扬！",
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if res.Status != "pending_confirmation" {
		t.Fatalf("expected pending_confirmation for unconfirmed create_teacher_comment_template, got %s (%s)", res.Status, res.Card.Summary)
	}

	// Verify calibrated workspace targets for attendance & leave_review point to "classes"
	attTarget := BuildWorkspacePrefillTarget("record_class_attendance")
	if attTarget == nil || attTarget.Tab != "classes" || attTarget.FormKey != "attendance" {
		t.Fatalf("expected record_class_attendance target tab=classes formKey=attendance, got %+v", attTarget)
	}
	leaveTarget := BuildWorkspacePrefillTarget("review_leave_request")
	if leaveTarget == nil || leaveTarget.Tab != "classes" || leaveTarget.FormKey != "leave_review" {
		t.Fatalf("expected review_leave_request target tab=classes formKey=leave_review, got %+v", leaveTarget)
	}
}
