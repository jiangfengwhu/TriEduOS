package agent

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestReadBackStrict_HandlesErrorsAndNilWithoutPanic(t *testing.T) {
	t.Parallel()

	dbErr := errors.New("connection reset by peer")

	t.Run("readBackActionStrict returns DB error", func(t *testing.T) {
		_, err := readBackActionStrict(context.Background(), func(context.Context, string) (*pendingActionRow, error) {
			return nil, dbErr
		}, "agact_1")
		if !errors.Is(err, dbErr) {
			t.Fatalf("expected dbErr, got %v", err)
		}
	})

	t.Run("readBackActionStrict returns 404 on nil row", func(t *testing.T) {
		_, err := readBackActionStrict(context.Background(), func(context.Context, string) (*pendingActionRow, error) {
			return nil, nil
		}, "agact_missing")
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusNotFound || apiErr.Code != "ACTION_NOT_FOUND" {
			t.Fatalf("expected 404 ACTION_NOT_FOUND, got %v", err)
		}
	})

	t.Run("readBackRunStrict returns DB error", func(t *testing.T) {
		_, err := readBackRunStrict(context.Background(), func(context.Context, string) (*runRow, error) {
			return nil, dbErr
		}, "agrun_1")
		if !errors.Is(err, dbErr) {
			t.Fatalf("expected dbErr, got %v", err)
		}
	})

	t.Run("readBackRunStrict returns 404 on nil row", func(t *testing.T) {
		_, err := readBackRunStrict(context.Background(), func(context.Context, string) (*runRow, error) {
			return nil, nil
		}, "agrun_missing")
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusNotFound || apiErr.Code != "RUN_NOT_FOUND" {
			t.Fatalf("expected 404 RUN_NOT_FOUND, got %v", err)
		}
	})
}

func TestHandleCommitCompletedRunFailure_CleansEphemeralOptsAndNotifies(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

	runID := "agrun_commit_fail_1"
	rt.mu.Lock()
	rt.ephemeralOpts[runID] = RunExecutionOptions{
		APIKey: "sk-ephemeral-byok-secret",
		AgentContext: &ai.AgentContextPayload{
			Role:      "teacher",
			ActiveTab: "assignments",
		},
	}
	rt.mu.Unlock()

	notifyCh, unsub := rt.SubscribeRun(runID)
	defer unsub()

	user := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"}
	rt.handleCommitCompletedRunFailure(context.Background(), runID, user, nil, errors.New("tx commit deadlock"))

	rt.mu.Lock()
	_, stillExists := rt.ephemeralOpts[runID]
	rt.mu.Unlock()
	if stillExists {
		t.Fatalf("expected ephemeralOpts for %s to be cleaned up after commit failure", runID)
	}

	select {
	case <-notifyCh:
	case <-time.After(time.Second):
		t.Fatalf("expected SSE subscriber channel to be notified after commit failure")
	}
}

func TestRestoreSanitizedAgentContext_RestoresStudentIDAndOverridesSpoofedRole(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

	runID := "agrun_ctx_restore_1"
	parentUser := &auth.AuthUser{
		ID:       "usr_parent_1",
		Role:     "parent",
		SchoolID: "sch_1",
	}

	rt.mu.Lock()
	rt.ephemeralOpts[runID] = RunExecutionOptions{
		AgentContext: &ai.AgentContextPayload{
			Role:      "admin", // spoofed client role must be overridden to parent
			ActiveTab: "announcements",
			StudentID: "stu_child_42",
		},
	}
	rt.mu.Unlock()

	safeCtx := rt.restoreSanitizedAgentContext(context.Background(), parentUser, runID)
	if safeCtx == nil {
		t.Fatalf("expected restored sanitized AgentContext, got nil")
	}
	if safeCtx.Role != "parent" {
		t.Fatalf("expected authoritative role=parent, got %q", safeCtx.Role)
	}
	if safeCtx.ActiveTab != "announcements" {
		t.Fatalf("expected preserved ActiveTab=announcements, got %q", safeCtx.ActiveTab)
	}
	// Without a live DB pool to verify parent_student_links, fail-closed sanitizer strips unverified StudentID.
	if safeCtx.StudentID != "" {
		t.Fatalf("expected fail-closed sanitizer to strip unverified parent StudentID when pool is nil, got %q", safeCtx.StudentID)
	}

	// Verify RequestID propagation from context into ToolExecutionContext alongside restored AgentContext.
	reqCtx := observability.WithRequestID(context.Background(), "req_hitl_confirm_01")
	execCtx := &ToolExecutionContext{
		User:         parentUser,
		Confirmed:    true,
		RequestID:    observability.RequestIDFromContext(reqCtx),
		AgentContext: safeCtx,
	}
	if execCtx.RequestID != "req_hitl_confirm_01" {
		t.Fatalf("expected RequestID=req_hitl_confirm_01, got %q", execCtx.RequestID)
	}
	if execCtx.AgentContext == nil || execCtx.AgentContext.ActiveTab != "announcements" {
		t.Fatalf("expected execCtx.AgentContext to be populated with restored context")
	}
}

func TestCheckRemindUnreadParentsPermission_Matrix(t *testing.T) {
	t.Parallel()

	schoolID := "sch_alpha"
	classID := "cls_math_1"
	authorID := "tch_author"

	adminUser := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: schoolID}
	authorTeacher := &auth.AuthUser{ID: authorID, Role: "teacher", SchoolID: schoolID}
	otherTeacher := &auth.AuthUser{ID: "tch_other", Role: "teacher", SchoolID: schoolID}
	otherSchoolAdmin := &auth.AuthUser{ID: "adm_beta", Role: "admin", SchoolID: "sch_beta"}

	noRoleLookup := func(context.Context, *auth.AuthUser, string) (string, error) {
		return "", nil
	}

	t.Run("cross-school announcement is forbidden", func(t *testing.T) {
		err := checkRemindUnreadParentsPermission(context.Background(), otherSchoolAdmin, "ann_1", schoolID, nil, authorID, noRoleLookup)
		if status, code, _ := ExtractErrorInfo(err); status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got %d %s (%v)", status, code, err)
		}
	})

	t.Run("school-wide announcement allows admin and author, blocks other teacher", func(t *testing.T) {
		if err := checkRemindUnreadParentsPermission(context.Background(), adminUser, "ann_sw", schoolID, nil, authorID, noRoleLookup); err != nil {
			t.Fatalf("expected admin allowed for school-wide announcement, got %v", err)
		}
		if err := checkRemindUnreadParentsPermission(context.Background(), authorTeacher, "ann_sw", schoolID, nil, authorID, noRoleLookup); err != nil {
			t.Fatalf("expected author allowed for school-wide announcement, got %v", err)
		}
		err := checkRemindUnreadParentsPermission(context.Background(), otherTeacher, "ann_sw", schoolID, nil, authorID, noRoleLookup)
		if status, code, _ := ExtractErrorInfo(err); status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for non-author teacher on school-wide announcement, got %d %s (%v)", status, code, err)
		}
	})

	t.Run("class announcement allows homeroom/subject teacher, blocks teaching assistant and unrelated teacher", func(t *testing.T) {
		homeroomLookup := func(context.Context, *auth.AuthUser, string) (string, error) {
			return repository.ClassRoleHomeroom, nil
		}
		subjectLookup := func(context.Context, *auth.AuthUser, string) (string, error) {
			return repository.ClassRoleSubjectTeacher, nil
		}
		taLookup := func(context.Context, *auth.AuthUser, string) (string, error) {
			return repository.ClassRoleAssistant, nil
		}

		if err := checkRemindUnreadParentsPermission(context.Background(), otherTeacher, "ann_cls", schoolID, &classID, authorID, homeroomLookup); err != nil {
			t.Fatalf("expected homeroom teacher allowed, got %v", err)
		}
		if err := checkRemindUnreadParentsPermission(context.Background(), otherTeacher, "ann_cls", schoolID, &classID, authorID, subjectLookup); err != nil {
			t.Fatalf("expected subject teacher allowed, got %v", err)
		}
		if err := checkRemindUnreadParentsPermission(context.Background(), otherTeacher, "ann_cls", schoolID, &classID, authorID, taLookup); err == nil {
			t.Fatalf("expected teaching assistant blocked from managing non-authored class announcement")
		} else if status, _, _ := ExtractErrorInfo(err); status != http.StatusForbidden {
			t.Fatalf("expected 403 for teaching assistant, got %d (%v)", status, err)
		}
		if err := checkRemindUnreadParentsPermission(context.Background(), otherTeacher, "ann_cls", schoolID, &classID, authorID, noRoleLookup); err == nil {
			t.Fatalf("expected unrelated teacher blocked")
		}
	})
}

func TestSendHomeSchoolMessageGuardHelpers_Matrix(t *testing.T) {
	t.Parallel()

	t.Run("parent can only message eligible teachers of bound student", func(t *testing.T) {
		eligibleFn := func(context.Context, string) ([]repository.HomeSchoolContactTeacher, error) {
			return []repository.HomeSchoolContactTeacher{
				{TeacherID: "tch_math", ClassID: "cls_1"},
			}, nil
		}
		if err := checkParentCanMessageTeacher(context.Background(), "stu_1", "tch_math", eligibleFn); err != nil {
			t.Fatalf("expected eligible teacher allowed, got %v", err)
		}
		err := checkParentCanMessageTeacher(context.Background(), "stu_1", "tch_stranger", eligibleFn)
		if status, code, _ := ExtractErrorInfo(err); status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for ineligible teacher, got %d %s (%v)", status, code, err)
		}
	})

	t.Run("teacher requires both parent-student link and teaching relationship", func(t *testing.T) {
		teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"}

		if err := checkTeacherCanMessageParent(
			context.Background(),
			teacher,
			"stu_1",
			"par_1",
			func(context.Context, string, string) (bool, error) { return true, nil },
			func(context.Context, string) (bool, error) { return true, nil },
		); err != nil {
			t.Fatalf("expected valid teacher->parent message allowed, got %v", err)
		}

		// Unlinked parent -> 403
		err := checkTeacherCanMessageParent(
			context.Background(),
			teacher,
			"stu_1",
			"par_unlinked",
			func(context.Context, string, string) (bool, error) { return false, nil },
			func(context.Context, string) (bool, error) { return true, nil },
		)
		if status, code, _ := ExtractErrorInfo(err); status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for unlinked parent, got %d %s (%v)", status, code, err)
		}

		// Teacher does not teach student -> 403
		err = checkTeacherCanMessageParent(
			context.Background(),
			teacher,
			"stu_other",
			"par_1",
			func(context.Context, string, string) (bool, error) { return true, nil },
			func(context.Context, string) (bool, error) { return false, nil },
		)
		if status, code, _ := ExtractErrorInfo(err); status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for untaught student, got %d %s (%v)", status, code, err)
		}
	})
}
