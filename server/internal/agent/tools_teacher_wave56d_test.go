package agent

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestWave56DTeacherTools_RBACVisibilityAndExecutionDenial(t *testing.T) {
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t-56d", Role: "teacher", SchoolID: "sch-1", DisplayName: "陈老师"}
	admin := &auth.AuthUser{ID: "a-56d", Role: "admin", SchoolID: "sch-1", DisplayName: "教务管理员"}
	student := &auth.AuthUser{ID: "s-56d", Role: "student", SchoolID: "sch-1", DisplayName: "小宇"}
	parent := &auth.AuthUser{ID: "p-56d", Role: "parent", SchoolID: "sch-1", DisplayName: "宇家长"}

	readTools := []string{
		"get_class_mistakes_analytics",
		"list_recycle_bin_items",
	}
	confirmTools := []string{
		"release_assignment_grades",
		"set_submission_grade_release",
		"upsert_gradebook_cell_exempt",
		"restore_recycle_bin_item",
	}
	allTools := append(append([]string{}, readTools...), confirmTools...)

	// Teacher and admin must see all 6 Wave 56D tools
	for _, u := range []*auth.AuthUser{teacher, admin} {
		visible := make(map[string]bool)
		for _, vt := range reg.ListToolsForUser(u) {
			visible[vt.Name] = true
		}
		for _, name := range allTools {
			if !visible[name] {
				t.Fatalf("role %s must see Wave 56D tool %q", u.Role, name)
			}
		}
	}

	// Student and parent must never see or execute any Wave 56D tool
	for _, u := range []*auth.AuthUser{student, parent} {
		visible := make(map[string]bool)
		for _, vt := range reg.ListToolsForUser(u) {
			visible[vt.Name] = true
		}
		for _, name := range allTools {
			if visible[name] {
				t.Fatalf("role %s must NOT see teacher Wave 56D tool %q", u.Role, name)
			}
			res := reg.Execute(context.Background(), name, map[string]any{}, ToolExecuteOptions{
				User:      u,
				Confirmed: true,
			})
			if res.OK || res.Audit.ErrorCode != "FORBIDDEN" {
				t.Fatalf("role %s executing %q must be rejected with FORBIDDEN, got status=%s code=%s", u.Role, name, res.Status, res.Audit.ErrorCode)
			}
		}
	}
}

func TestWave56DTeacherTools_HitlPolicyRefreshDomainsAndPreviews(t *testing.T) {
	reg := NewDefaultToolRegistry()

	// Read tools auto-execute with RiskRead
	for _, name := range []string{"get_class_mistakes_analytics", "list_recycle_bin_items"} {
		tool := reg.Get(name)
		if tool == nil {
			t.Fatalf("tool %q not registered", name)
		}
		decision := EvaluateHitlPolicy(tool, map[string]any{"classId": "cls_8a"})
		if decision.RequiresConfirmation || decision.EffectiveRiskLevel != RiskRead {
			t.Fatalf("read tool %q must not require confirmation, got %+v", name, decision)
		}
	}

	// Confirmable write tools require HITL confirmation, expose editable fields, impact summary & refresh domains
	cases := []struct {
		name           string
		args           map[string]any
		wantDomain     string
		wantPreviewSub string
	}{
		{
			name:           "release_assignment_grades",
			args:           map[string]any{"assignmentId": "asg_8a_01", "releaseNote": "期中统一放分"},
			wantDomain:     "assignments",
			wantPreviewSub: "asg_8a_01",
		},
		{
			name:           "set_submission_grade_release",
			args:           map[string]any{"submissionId": "sub_8a_01", "release": false},
			wantDomain:     "gradebook",
			wantPreviewSub: "隐藏成绩",
		},
		{
			name:           "upsert_gradebook_cell_exempt",
			args:           map[string]any{"classId": "cls_8a", "assignmentId": "asg_8a_01", "studentId": "stu_01", "excused": true, "gradeNote": "病假免评"},
			wantDomain:     "gradebook",
			wantPreviewSub: "免评",
		},
		{
			name:           "restore_recycle_bin_item",
			args:           map[string]any{"entityType": "lesson_plan", "id": "lp_01"},
			wantDomain:     "recycle_bin",
			wantPreviewSub: "教案",
		},
	}

	for _, tc := range cases {
		tool := reg.Get(tc.name)
		if tool == nil {
			t.Fatalf("tool %q not registered", tc.name)
		}
		decision := EvaluateHitlPolicy(tool, tc.args)
		if !decision.RequiresConfirmation || decision.EffectiveRiskLevel != RiskWrite {
			t.Fatalf("tool %q must require HITL write confirmation, got %+v", tc.name, decision)
		}
		if len(decision.EditableFields) == 0 {
			t.Fatalf("tool %q must expose editable fields", tc.name)
		}
		if strings.TrimSpace(decision.ImpactSummary) == "" {
			t.Fatalf("tool %q must produce non-empty ImpactSummary", tc.name)
		}
		if !slices.Contains(decision.RefreshDomains, tc.wantDomain) {
			t.Fatalf("tool %q expected refresh domain %q, got %v", tc.name, tc.wantDomain, decision.RefreshDomains)
		}
		preview, err := tool.BuildConfirmationPreview(context.Background(), tc.args, &ToolExecutionContext{})
		if err != nil {
			t.Fatalf("tool %q BuildConfirmationPreview failed: %v", tc.name, err)
		}
		if !strings.Contains(preview.Title+preview.Summary, tc.wantPreviewSub) {
			t.Fatalf("tool %q preview %+v should contain %q", tc.name, preview, tc.wantPreviewSub)
		}
	}
}

func TestWave56DTeacherTools_ExecutionGatesAndFailClosedGuards(t *testing.T) {
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t-56d", Role: "teacher", SchoolID: "sch-1", DisplayName: "陈老师"}

	// 1. Unconfirmed confirmable tools pause at pending_confirmation
	resRelease := reg.Execute(context.Background(), "release_assignment_grades", map[string]any{
		"assignmentId": "asg_01",
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if resRelease.Status != "pending_confirmation" {
		t.Fatalf("expected pending_confirmation for release_assignment_grades, got %s (%s)", resRelease.Status, resRelease.Card.Summary)
	}

	resSubRelease := reg.Execute(context.Background(), "set_submission_grade_release", map[string]any{
		"submissionId": "sub_01",
		"release":      true,
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if resSubRelease.Status != "pending_confirmation" {
		t.Fatalf("expected pending_confirmation for set_submission_grade_release, got %s (%s)", resSubRelease.Status, resSubRelease.Card.Summary)
	}

	resRestore := reg.Execute(context.Background(), "restore_recycle_bin_item", map[string]any{
		"entityType": "assignment",
		"id":         "asg_deleted_01",
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if resRestore.Status != "pending_confirmation" {
		t.Fatalf("expected pending_confirmation for restore_recycle_bin_item, got %s (%s)", resRestore.Status, resRestore.Card.Summary)
	}

	// 2. Class-scoped tools fail closed in Guard when DB pool is unavailable
	resMistakes := reg.Execute(context.Background(), "get_class_mistakes_analytics", map[string]any{
		"classId": "cls_8a",
	}, ToolExecuteOptions{
		User: teacher,
	})
	if resMistakes.OK || resMistakes.Audit.ErrorCode != "DB_UNAVAILABLE" {
		t.Fatalf("expected fail-closed DB_UNAVAILABLE for get_class_mistakes_analytics without DB, got %+v", resMistakes)
	}

	resExempt := reg.Execute(context.Background(), "upsert_gradebook_cell_exempt", map[string]any{
		"classId":      "cls_8a",
		"assignmentId": "asg_01",
		"studentId":    "stu_01",
		"excused":      true,
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: false,
	})
	if resExempt.OK || resExempt.Audit.ErrorCode != "DB_UNAVAILABLE" {
		t.Fatalf("expected fail-closed DB_UNAVAILABLE for upsert_gradebook_cell_exempt without DB, got %+v", resExempt)
	}

	// 3. Confirmed recycle bin tools return SERVICE_UNAVAILABLE when ServiceBundle.RecycleBinSvc is nil
	resListRB := reg.Execute(context.Background(), "list_recycle_bin_items", map[string]any{
		"entityType": "all",
	}, ToolExecuteOptions{
		User:     teacher,
		Services: &ServiceBundle{},
	})
	if resListRB.OK || resListRB.Audit.ErrorCode != "SERVICE_UNAVAILABLE" {
		t.Fatalf("expected SERVICE_UNAVAILABLE for list_recycle_bin_items with nil RecycleBinSvc, got %+v", resListRB)
	}

	resRestoreRB := reg.Execute(context.Background(), "restore_recycle_bin_item", map[string]any{
		"entityType": "assignment",
		"id":         "asg_01",
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: true,
		Services:  &ServiceBundle{},
	})
	if resRestoreRB.OK || resRestoreRB.Audit.ErrorCode != "SERVICE_UNAVAILABLE" {
		t.Fatalf("expected SERVICE_UNAVAILABLE for restore_recycle_bin_item with nil RecycleBinSvc, got %+v", resRestoreRB)
	}

	// 4. Schema validation rejects invalid enum for restore_recycle_bin_item
	invalidRestore := reg.Execute(context.Background(), "restore_recycle_bin_item", map[string]any{
		"entityType": "unknown_type",
		"id":         "id_1",
	}, ToolExecuteOptions{
		User:      teacher,
		Confirmed: true,
	})
	if invalidRestore.OK || invalidRestore.Audit.ErrorCode != "VALIDATION_ERROR" {
		t.Fatalf("expected VALIDATION_ERROR for invalid entityType, got %+v", invalidRestore)
	}
}
