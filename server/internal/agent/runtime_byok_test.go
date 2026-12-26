package agent

import (
	"context"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestScheduleRunWithSlot_PropagatesRequireBYOKAndRetainsOnHITLResume(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(ctx)
	})

	type runObservation struct {
		runID       string
		requireBYOK bool
		apiKey      string
		requestID   string
	}
	observedCh := make(chan runObservation, 4)

	rt.executeRunHook = func(ctx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error) {
		observedCh <- runObservation{
			runID:       runID,
			requireBYOK: ai.IsRequireBYOK(ctx),
			apiKey:      opts.APIKey,
			requestID:   opts.RequestID,
		}
		return RunItem{}, nil
	}

	user := &auth.AuthUser{
		ID:       "usr_teacher_byok",
		Role:     "teacher",
		SchoolID: "sch_byok_test",
	}

	// 1. Initial run with RequireBYOK=true and personal APIKey propagates both to runCtx & opts.
	rt.ScheduleRunWithSlot("run_byok_hitl_1", user, RunExecutionOptions{
		Provider:    ai.ProviderOpenAI,
		APIKey:      "sk-personal-byok",
		RequestID:   "req-init-1",
		RequireBYOK: true,
	}, nil)

	select {
	case obs := <-observedCh:
		if !obs.requireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK(runCtx) == true on initial run")
		}
		if obs.apiKey != "sk-personal-byok" {
			t.Fatalf("expected APIKey preserved on initial run, got %q", obs.apiKey)
		}
		if obs.requestID != "req-init-1" {
			t.Fatalf("expected RequestID req-init-1, got %q", obs.requestID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for initial run execution")
	}

	// 2. HITL confirmation resume passes RequireBYOK=false (since agent.action.confirm does not
	// allow request-level BYOK exemption), but merging ephemeralOpts MUST preserve RequireBYOK=true.
	rt.ScheduleRunWithSlot("run_byok_hitl_1", user, RunExecutionOptions{
		RequestID:   "req-confirm-2",
		RequireBYOK: false,
	}, nil)

	select {
	case obs := <-observedCh:
		if !obs.requireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK(runCtx) == true to be retained on HITL resume")
		}
		if obs.apiKey != "sk-personal-byok" {
			t.Fatalf("expected saved APIKey retained on HITL resume, got %q", obs.apiKey)
		}
		if obs.requestID != "req-confirm-2" {
			t.Fatalf("expected new RequestID req-confirm-2 on HITL resume, got %q", obs.requestID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for HITL resumed run execution")
	}

	// 3. Spoofed BYOK header (RequireBYOK=true, empty APIKey) must also persist in ephemeralOpts
	// and propagate RequireBYOK=true into runCtx both initially and on resume.
	rt.ScheduleRunWithSlot("run_byok_empty_key", user, RunExecutionOptions{
		RequireBYOK: true,
	}, nil)

	select {
	case obs := <-observedCh:
		if !obs.requireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK(runCtx) == true even when APIKey is empty")
		}
		if obs.apiKey != "" {
			t.Fatalf("expected empty APIKey, got %q", obs.apiKey)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for empty-key BYOK run execution")
	}

	rt.ScheduleRunWithSlot("run_byok_empty_key", user, RunExecutionOptions{
		RequestID: "req-confirm-empty-key",
	}, nil)

	select {
	case obs := <-observedCh:
		if !obs.requireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK(runCtx) == true retained on resume for empty-key BYOK run")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for empty-key BYOK resumed run execution")
	}

	// 4. Normal platform-key run (RequireBYOK=false) must NOT set RequireBYOK in runCtx.
	rt.ScheduleRunWithSlot("run_platform_normal", user, RunExecutionOptions{
		Provider:    ai.ProviderOpenAI,
		RequestID:   "req-platform-1",
		RequireBYOK: false,
	}, nil)

	select {
	case obs := <-observedCh:
		if obs.requireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK(runCtx) == false for normal platform run")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for normal platform run execution")
	}
}
