package agent

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type spyErrorRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
}

func (s *spyErrorRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
}

func (s *spyErrorRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

func TestRuntimeServiceRecordsBackgroundFailure(t *testing.T) {
	// With nil repo, ExecuteRun returns an internal error, exercising agent_background_run_failed.
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

	spy := &spyErrorRecorder{}
	rt.SetErrorRecorder(spy)

	user := &auth.AuthUser{
		ID:       "usr_teacher_1",
		Role:     "teacher",
		SchoolID: "sch_alpha",
	}
	rt.ScheduleRun("run_fail_001", user, RunExecutionOptions{
		RequestID: "req-agent-fail-001",
		Provider:  "openai",
	})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(spy.snapshot()) > 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	recs := spy.snapshot()
	if len(recs) != 1 {
		t.Fatalf("expected 1 recorded AgentBackgroundRunFailed error, got %d", len(recs))
	}
	rec := recs[0]
	if rec.ErrorType != "AgentBackgroundRunFailed" {
		t.Fatalf("expected ErrorType=AgentBackgroundRunFailed, got %q", rec.ErrorType)
	}
	if rec.RequestID != "req-agent-fail-001" || rec.SchoolID != "sch_alpha" || rec.Role != "teacher" {
		t.Fatalf("unexpected context fields: %+v", rec)
	}
	if rec.ReleaseVersion == "" {
		t.Fatalf("expected non-empty ReleaseVersion")
	}
	if rec.Metadata["run_id"] != "run_fail_001" || rec.Metadata["school_id"] != "sch_alpha" || rec.Metadata["provider"] != "openai" {
		t.Fatalf("unexpected metadata: %+v", rec.Metadata)
	}
}
