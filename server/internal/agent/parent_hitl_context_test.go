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

func TestResolveSessionStudentScopeWith_MultiChildConflictAndReverify(t *testing.T) {
	t.Parallel()

	parentUser := &auth.AuthUser{
		ID:       "usr_parent_multi",
		Role:     "parent",
		SchoolID: "sch_01",
	}
	teacherUser := &auth.AuthUser{
		ID:       "usr_teacher_1",
		Role:     "teacher",
		SchoolID: "sch_01",
	}

	childA := "stu_child_a"
	childB := "stu_child_b"
	revokedChild := "stu_revoked"

	linkedSet := map[string]bool{
		childA: true,
		childB: true,
	}
	verifyCalls := 0
	verifyMock := func(_ context.Context, user *auth.AuthUser, studentID *string) (*string, error) {
		verifyCalls++
		if studentID == nil || *studentID == "" {
			return nil, nil
		}
		if user != nil && user.Role == "parent" && !linkedSet[*studentID] {
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "无权访问未绑定的学生会话数据。")
		}
		sid := *studentID
		return &sid, nil
	}

	t.Run("child A session with child B studentId returns 409 SESSION_STUDENT_SCOPE_CONFLICT", func(t *testing.T) {
		_, err := resolveSessionStudentScopeWith(context.Background(), parentUser, &childA, &childB, verifyMock)
		if err == nil {
			t.Fatalf("expected 409 conflict error when switching child on existing session")
		}
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusConflict || code != "SESSION_STUDENT_SCOPE_CONFLICT" {
			t.Fatalf("expected 409 SESSION_STUDENT_SCOPE_CONFLICT, got %d %s (%v)", status, code, err)
		}
	})

	t.Run("same child continuation succeeds and re-verifies parent-child link", func(t *testing.T) {
		before := verifyCalls
		got, err := resolveSessionStudentScopeWith(context.Background(), parentUser, &childA, &childA, verifyMock)
		if err != nil {
			t.Fatalf("expected nil error for same child continuation, got %v", err)
		}
		if got == nil || *got != childA {
			t.Fatalf("expected verified studentId=%s, got %v", childA, got)
		}
		if verifyCalls <= before {
			t.Fatalf("expected verifyAccess to be re-invoked for parent bound session")
		}
	})

	t.Run("parent bound session with revoked child link is rejected with 403", func(t *testing.T) {
		_, err := resolveSessionStudentScopeWith(context.Background(), parentUser, &revokedChild, nil, verifyMock)
		if err == nil {
			t.Fatalf("expected 403 error for revoked parent-child binding")
		}
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got %d %s", status, code)
		}
	})

	t.Run("unbound session validates requested studentId normally", func(t *testing.T) {
		got, err := resolveSessionStudentScopeWith(context.Background(), parentUser, nil, &childB, verifyMock)
		if err != nil {
			t.Fatalf("expected nil error for unbound session with linked childB, got %v", err)
		}
		if got == nil || *got != childB {
			t.Fatalf("expected verified studentId=%s, got %v", childB, got)
		}
	})

	t.Run("non-parent role with empty studentId passes cleanly", func(t *testing.T) {
		got, err := resolveSessionStudentScopeWith(context.Background(), teacherUser, nil, nil, verifyMock)
		if err != nil {
			t.Fatalf("expected nil error for teacher without studentId, got %v", err)
		}
		if got != nil {
			t.Fatalf("expected nil studentId for teacher, got %v", *got)
		}
	})
}

func TestEnsureParentPendingActionStudentContext_MultiChildScopeConflict(t *testing.T) {
	t.Parallel()

	parentUser := &auth.AuthUser{
		ID:       "usr_parent_multi",
		Role:     "parent",
		SchoolID: "sch_01",
	}
	annTool := acknowledgeParentAnnouncementTool()
	execCtx := &ToolExecutionContext{User: parentUser}

	// Both child A and child B are legitimately linked to the same parent.
	multiChildLinkedCheck := func(_ context.Context, _ *ToolExecutionContext, studentID string) error {
		if studentID == "stu_child_a" || studentID == "stu_child_b" {
			return nil
		}
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not linked to this student")
	}

	sessStudent := "stu_child_a"
	_, err := ensureParentPendingActionStudentContextWith(
		context.Background(),
		parentUser,
		&sessStudent,
		annTool,
		map[string]any{
			"announcementId": "ann_01",
			"studentId":      "stu_child_b",
		},
		execCtx,
		multiChildLinkedCheck,
	)
	if err == nil {
		t.Fatalf("expected 409 SESSION_STUDENT_SCOPE_CONFLICT when linked child B conflicts with child A session")
	}
	status, code, _ := ExtractErrorInfo(err)
	if status != http.StatusConflict || code != "SESSION_STUDENT_SCOPE_CONFLICT" {
		t.Fatalf("expected 409 SESSION_STUDENT_SCOPE_CONFLICT, got %d %s (%v)", status, code, err)
	}
}

func TestEnsureParentToolStudentScopeWith_ReadOnlyTools(t *testing.T) {
	t.Parallel()

	parentUser := &auth.AuthUser{
		ID:       "usr_parent_multi_ro",
		Role:     "parent",
		SchoolID: "sch_01",
	}
	teacherUser := &auth.AuthUser{
		ID:       "usr_teacher_ro",
		Role:     "teacher",
		SchoolID: "sch_01",
	}
	readTool := &ToolDefinition{
		Name:                 "get_parent_child_overview",
		RiskLevel:            RiskRead,
		RequiresConfirmation: false,
		InputSchema: JSONSchema{
			Type: "object",
			Properties: map[string]*JSONSchema{
				"studentId": {Type: "string"},
				"window":    {Type: "string"},
			},
		},
	}
	execCtx := &ToolExecutionContext{User: parentUser}
	multiChildLinkedCheck := func(_ context.Context, _ *ToolExecutionContext, studentID string) error {
		if studentID == "stu_child_a" || studentID == "stu_child_b" {
			return nil
		}
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not linked to this student")
	}

	childA := "stu_child_a"

	t.Run("read-only tool blocks cross-child studentId with 409 SESSION_STUDENT_SCOPE_CONFLICT", func(t *testing.T) {
		_, err := ensureParentToolStudentScopeWith(
			context.Background(),
			parentUser,
			&childA,
			readTool,
			map[string]any{"studentId": "stu_child_b", "window": "7d"},
			execCtx,
			multiChildLinkedCheck,
		)
		if err == nil {
			t.Fatalf("expected 409 conflict when read-only tool requests child B in child A session")
		}
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusConflict || code != "SESSION_STUDENT_SCOPE_CONFLICT" {
			t.Fatalf("expected 409 SESSION_STUDENT_SCOPE_CONFLICT, got %d %s (%v)", status, code, err)
		}
	})

	t.Run("read-only tool backfills bound session studentId when omitted", func(t *testing.T) {
		raw := map[string]any{"window": "7d"}
		got, err := ensureParentToolStudentScopeWith(
			context.Background(),
			parentUser,
			&childA,
			readTool,
			raw,
			execCtx,
			multiChildLinkedCheck,
		)
		if err != nil {
			t.Fatalf("expected nil error on backfill, got %v", err)
		}
		if got["studentId"] != childA {
			t.Fatalf("expected backfilled studentId=%q, got %v", childA, got["studentId"])
		}
		if _, mutated := raw["studentId"]; mutated {
			t.Fatalf("caller params map must not be mutated")
		}
	})

	t.Run("read-only tool allows explicit matching childA in childA session", func(t *testing.T) {
		got, err := ensureParentToolStudentScopeWith(
			context.Background(),
			parentUser,
			&childA,
			readTool,
			map[string]any{"studentId": childA},
			execCtx,
			multiChildLinkedCheck,
		)
		if err != nil {
			t.Fatalf("expected nil error for matching childA, got %v", err)
		}
		if got["studentId"] != childA {
			t.Fatalf("expected studentId=%q, got %v", childA, got["studentId"])
		}
	})

	t.Run("unbound session allows linked childB", func(t *testing.T) {
		got, err := ensureParentToolStudentScopeWith(
			context.Background(),
			parentUser,
			nil,
			readTool,
			map[string]any{"studentId": "stu_child_b"},
			execCtx,
			multiChildLinkedCheck,
		)
		if err != nil {
			t.Fatalf("expected nil error for unbound session with linked childB, got %v", err)
		}
		if got["studentId"] != "stu_child_b" {
			t.Fatalf("expected studentId=stu_child_b, got %v", got["studentId"])
		}
	})

	t.Run("non-parent role bypasses parent read-only student scope check", func(t *testing.T) {
		called := false
		got, err := ensureParentToolStudentScopeWith(
			context.Background(),
			teacherUser,
			&childA,
			readTool,
			map[string]any{"studentId": "stu_child_b"},
			&ToolExecutionContext{User: teacherUser},
			func(_ context.Context, _ *ToolExecutionContext, _ string) error {
				called = true
				return nil
			},
		)
		if err != nil {
			t.Fatalf("expected nil error for teacher, got %v", err)
		}
		if called {
			t.Fatalf("parent link checker must not be called for teacher")
		}
		if got["studentId"] != "stu_child_b" {
			t.Fatalf("expected teacher studentId unchanged, got %v", got["studentId"])
		}
	})
}


