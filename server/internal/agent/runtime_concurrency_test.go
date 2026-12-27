package agent

import (
	"errors"
	"net/http"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

func TestRuntimeServiceConcurrencySlotLimits(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(3)
	rt.SetMaxUserConcurrentRuns(2)

	// User A reserves 2 slots -> OK
	relA1, err := rt.TryReserveRunSlot("user_a")
	if err != nil {
		t.Fatalf("expected user_a slot 1 to succeed, got %v", err)
	}
	relA2, err := rt.TryReserveRunSlot("user_a")
	if err != nil {
		t.Fatalf("expected user_a slot 2 to succeed, got %v", err)
	}

	// User A 3rd concurrent slot -> 429 AGENT_USER_CONCURRENCY_LIMITED
	if _, err := rt.TryReserveRunSlot("user_a"); err == nil {
		t.Fatalf("expected user_a slot 3 to fail with per-user concurrency limit")
	} else {
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_USER_CONCURRENCY_LIMITED" {
			t.Fatalf("unexpected error for user concurrency limit: %v", err)
		}
	}

	// User B reserves 1 slot -> reaches global limit (3/3)
	relB1, err := rt.TryReserveRunSlot("user_b")
	if err != nil {
		t.Fatalf("expected user_b slot 1 to succeed, got %v", err)
	}

	// User C reserves 1 slot -> 429 AGENT_CONCURRENCY_LIMITED (global full)
	if _, err := rt.TryReserveRunSlot("user_c"); err == nil {
		t.Fatalf("expected user_c slot 1 to fail with global concurrency limit")
	} else {
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_CONCURRENCY_LIMITED" {
			t.Fatalf("unexpected error for global concurrency limit: %v", err)
		}
	}

	// Release one slot from user_a -> user_c can now reserve
	relA1()
	relC1, err := rt.TryReserveRunSlot("user_c")
	if err != nil {
		t.Fatalf("expected user_c slot to succeed after user_a released one, got %v", err)
	}

	// Cleanup all slots
	relA2()
	relB1()
	relC1()

	// Calling release again should be idempotent
	relA1()
}

func TestRuntimeServiceBackgroundWorkflowSubBudgetProtectsInteractive(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	rt.SetMaxConcurrentRuns(8)
	rt.SetMaxBackgroundWorkflowRuns(2)
	rt.SetMaxUserConcurrentRuns(2)

	// Simulate a top-of-the-hour burst of 20 scheduled workflows from distinct users.
	var bgReleases []func()
	bgLimited := 0
	for i := range 20 {
		uid := "wf_user_" + string(rune('a'+i))
		rel, err := rt.TryReserveBackgroundWorkflowSlot(uid)
		if err != nil {
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AGENT_BACKGROUND_CONCURRENCY_LIMITED" {
				t.Fatalf("expected 429 AGENT_BACKGROUND_CONCURRENCY_LIMITED, got %v", err)
			}
			bgLimited++
			continue
		}
		bgReleases = append(bgReleases, rel)
	}
	if len(bgReleases) != 2 || bgLimited != 18 {
		t.Fatalf("expected exactly 2 background slots reserved and 18 rejected, got reserved=%d rejected=%d", len(bgReleases), bgLimited)
	}

	// Foreground interactive Agent conversations must still acquire all 6 remaining reserved slots
	// without hitting 429 AGENT_CONCURRENCY_LIMITED.
	var fgReleases []func()
	for i := range 6 {
		uid := "fg_user_" + string(rune('a'+i))
		rel, err := rt.TryReserveRunSlot(uid)
		if err != nil {
			t.Fatalf("expected foreground interactive slot %d to succeed while background pool is full, got %v", i+1, err)
		}
		fgReleases = append(fgReleases, rel)
	}

	// 9th global slot (7th foreground while 2 background are running) should now hit global limit.
	if _, err := rt.TryReserveRunSlot("fg_user_overflow"); err == nil {
		t.Fatalf("expected global concurrency limit when all 8 slots are occupied")
	}

	// Releasing 1 background slot allows another background workflow to be admitted, and is idempotent.
	bgReleases[0]()
	bgReleases[0]()
	relNext, err := rt.TryReserveBackgroundWorkflowSlot("wf_user_next")
	if err != nil {
		t.Fatalf("expected background slot to be available after release, got %v", err)
	}
	relNext()
	bgReleases[1]()
	for _, rel := range fgReleases {
		rel()
	}
}
