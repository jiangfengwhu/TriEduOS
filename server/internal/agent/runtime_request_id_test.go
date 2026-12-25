package agent

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

func TestScheduleRunPropagatesRequestIDAndRedactsLogs(t *testing.T) {
	var logBuf bytes.Buffer
	observability.InitLogger("production", "info", &logBuf)

	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt.Shutdown(ctx)
	})

	user := &auth.AuthUser{
		ID:       "usr_teacher_01",
		Role:     "teacher",
		SchoolID: "sch_01",
	}

	// Scheduling a run without DB repo causes ExecuteRun to return an error immediately,
	// exercising background goroutine RequestID propagation & BYOK redaction.
	rt.ScheduleRun("run_trace_test_01", user, RunExecutionOptions{
		Provider:  "openai",
		APIKey:    "sk-byok-secret-1234567890abcdef",
		RequestID: "req-agent-trace-99",
	})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := rt.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}

	out := logBuf.String()
	if !strings.Contains(out, "req-agent-trace-99") {
		t.Fatalf("expected request_id=req-agent-trace-99 in agent error log, got: %s", out)
	}
	if !strings.Contains(out, "run_trace_test_01") {
		t.Fatalf("expected run_id in agent error log, got: %s", out)
	}
	if strings.Contains(out, "sk-byok-secret-1234567890abcdef") {
		t.Fatalf("BYOK APIKey leaked into agent error log: %s", out)
	}
}
