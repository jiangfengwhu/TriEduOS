package agent

import (
	"context"
	"net/http"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestEnsureParentPendingActionStudentContext_BackfillAndGuard(t *testing.T) {
	t.Parallel()

	parentUser := &auth.AuthUser{
		ID:       "usr_parent_1",
		Role:     "parent",
		SchoolID: "sch_01",
	}
	teacherUser := &auth.AuthUser{
		ID:       "usr_teacher_1",
		Role:     "teacher",
		SchoolID: "sch_01",
	}
	annTool := acknowledgeParentAnnouncementTool()
	execCtx := &ToolExecutionContext{User: parentUser}

	linkedCheck := func(_ context.Context, _ *ToolExecutionContext, studentID string) error {
		if studentID == "stu_child_a" {
			return nil
		}
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not linked to this student")
	}

	t.Run("parent missing studentId backfills from sessionStudentID and validates link", func(t *testing.T) {
		sessStudent := "stu_child_a"
		rawParams := map[string]any{"announcementId": "ann_01"}
		got, err := ensureParentPendingActionStudentContextWith(
			context.Background(), parentUser, &sessStudent, annTool, rawParams, execCtx, linkedCheck,
		)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if got["studentId"] != "stu_child_a" {
			t.Fatalf("expected backfilled studentId=stu_child_a, got %v", got["studentId"])
		}
		if _, mutated := rawParams["studentId"]; mutated {
			t.Fatalf("original params map must not be mutated")
		}
	})

	t.Run("parent cross-child studentId is blocked by AssertParentLinkedToChild", func(t *testing.T) {
		sessStudent := "stu_child_a"
		rawParams := map[string]any{
			"announcementId": "ann_01",
			"studentId":      "stu_other_child",
		}
		_, err := ensureParentPendingActionStudentContextWith(
			context.Background(), parentUser, &sessStudent, annTool, rawParams, execCtx, linkedCheck,
		)
		if err == nil {
			t.Fatalf("expected FORBIDDEN error for unlinked sibling studentId")
		}
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got %d %s", status, code)
		}
	})

	t.Run("parent session studentId pointing to unlinked child is also blocked", func(t *testing.T) {
		unlinkedSessionChild := "stu_unlinked"
		rawParams := map[string]any{"announcementId": "ann_01"}
		_, err := ensureParentPendingActionStudentContextWith(
			context.Background(), parentUser, &unlinkedSessionChild, annTool, rawParams, execCtx, linkedCheck,
		)
		if err == nil {
			t.Fatalf("expected FORBIDDEN error when sessionStudentID is not linked to parent")
		}
	})

	t.Run("non-parent role bypasses parent studentId backfill", func(t *testing.T) {
		sessStudent := "stu_child_a"
		rawParams := map[string]any{"announcementId": "ann_01"}
		called := false
		got, err := ensureParentPendingActionStudentContextWith(
			context.Background(), teacherUser, &sessStudent, annTool, rawParams, &ToolExecutionContext{User: teacherUser},
			func(_ context.Context, _ *ToolExecutionContext, _ string) error {
				called = true
				return nil
			},
		)
		if err != nil {
			t.Fatalf("expected nil error for teacher, got %v", err)
		}
		if called {
			t.Fatalf("checkLinked should not be invoked for non-parent role")
		}
		if _, has := got["studentId"]; has {
			t.Fatalf("non-parent params should not receive studentId backfill")
		}
	})

	t.Run("tool schema with AdditionalProperties=false and no studentId property skips injecting studentId", func(t *testing.T) {
		strictTool := &ToolDefinition{
			Name: "strict_parent_tool",
			InputSchema: JSONSchema{
				Type:                 "object",
				AdditionalProperties: new(false),
				Properties: map[string]*JSONSchema{
					"announcementId": {Type: "string"},
				},
			},
		}
		sessStudent := "stu_child_a"
		got, err := ensureParentPendingActionStudentContextWith(
			context.Background(), parentUser, &sessStudent, strictTool, map[string]any{"announcementId": "ann_01"}, execCtx, linkedCheck,
		)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if _, has := got["studentId"]; has {
			t.Fatalf("strict tool without studentId property should not get unknown property injected")
		}
	})
}

func TestAcknowledgeParentAnnouncementTool_GuardContextStudentID(t *testing.T) {
	t.Parallel()

	tool := acknowledgeParentAnnouncementTool()
	if !tool.RequiresConfirmation {
		t.Fatalf("expected acknowledge_parent_announcement to require HITL confirmation")
	}
	if tool.InputSchema.Properties["studentId"] == nil {
		t.Fatalf("expected studentId property on acknowledge_parent_announcement")
	}

	parentUser := &auth.AuthUser{
		ID:       "usr_parent_1",
		Role:     "parent",
		SchoolID: "sch_01",
	}
	// When AgentContext carries studentId without args.studentId, Guard must still invoke AssertParentLinkedToChild
	// (which returns DB_UNAVAILABLE when Pool is nil, proving the check executed).
	err := tool.Guard(context.Background(), map[string]any{"announcementId": "ann_01"}, &ToolExecutionContext{
		User:         parentUser,
		AgentContext: &ai.AgentContextPayload{StudentID: "stu_child_a"},
	})
	if err == nil {
		t.Fatalf("expected Guard to invoke AssertParentLinkedToChild using AgentContext.StudentID fallback")
	}
	_, code, _ := ExtractErrorInfo(err)
	if code != "DB_UNAVAILABLE" {
		t.Fatalf("expected DB_UNAVAILABLE from AssertParentLinkedToChild with nil pool, got %s (%v)", code, err)
	}
}
