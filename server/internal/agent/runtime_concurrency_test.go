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
