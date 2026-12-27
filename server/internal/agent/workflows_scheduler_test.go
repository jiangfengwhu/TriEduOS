package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type schedulerSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *schedulerSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
	if s.notify != nil {
		select {
		case s.notify <- struct{}{}:
		default:
		}
	}
}

func (s *schedulerSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type schedulerSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *schedulerSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *schedulerSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestStartWorkflowSchedulerLoop_RecoversPerTickPanicAndContinues(t *testing.T) {
	logBuf := &schedulerSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	spy := &schedulerSpyRecorder{notify: make(chan struct{}, 2)}
	prevRec := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(spy)
	t.Cleanup(func() {
		observability.SetDefaultErrorRecorder(prevRec)
	})

	secret := "sk-scheduler-secret-1234567890"
	var ticks atomic.Int32
	secondTickCh := make(chan struct{}, 1)

	hook := func(ctx context.Context, _ *RuntimeService, _ time.Time) {
		n := ticks.Add(1)
		if n == 1 {
			panic("workflow scan boom with " + secret)
		}
		if n == 2 {
			select {
			case secondTickCh <- struct{}{}:
			default:
			}
		}
	}
	workflowSchedulerScanHook.Store(&hook)
	t.Cleanup(func() {
		workflowSchedulerScanHook.Store(nil)
	})

	baseCtx, baseCancel := context.WithCancel(observability.WithRequestID(context.Background(), "req-wf-sched-1"))
	defer baseCancel()
	svc := &RuntimeService{
		baseCtx: baseCtx,
	}

	loopCtx, loopCancel := context.WithCancel(context.Background())
	svc.StartWorkflowSchedulerLoop(loopCtx, 10*time.Millisecond)

	// Wait for the panic on tick 1 to be recorded.
	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic record from StartWorkflowSchedulerLoop")
	}

	// Verify the resident loop survived tick 1's panic and executed tick 2.
	select {
	case <-secondTickCh:
	case <-time.After(2 * time.Second):
		t.Fatal("expected workflow scheduler loop to continue running after single-round panic")
	}

	// Graceful shutdown: WaitGroup finishes and running flag resets.
	loopCancel()
	done := make(chan struct{})
	go func() {
		svc.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for workflow scheduler loop graceful shutdown")
	}

	svc.mu.Lock()
	stillRunning := svc.workflowSchedulerRunning
	svc.mu.Unlock()
	if stillRunning {
		t.Fatalf("expected workflowSchedulerRunning=false after shutdown")
	}

	records := spy.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 GoroutinePanic record, got %d: %+v", len(records), records)
	}
	if records[0].ErrorType != "GoroutinePanic" || records[0].Route != "goroutine/agent_workflow_scheduler" {
		t.Fatalf("unexpected error record: %+v", records[0])
	}
	if strings.TrimSpace(records[0].Stack) == "" {
		t.Fatalf("expected non-empty stack trace in GoroutinePanic record")
	}
	if strings.Contains(records[0].Message, secret) || strings.Contains(records[0].Stack, secret) {
		t.Fatalf("GoroutinePanic record leaked secret: %+v", records[0])
	}

	rawLogs := logBuf.String()
	if strings.Contains(rawLogs, secret) {
		t.Fatalf("logs leaked secret: %s", rawLogs)
	}
	var sawPanicLog bool
	for line := range strings.SplitSeq(rawLogs, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var entry map[string]any
		if json.Unmarshal([]byte(line), &entry) != nil {
			continue
		}
		if entry["msg"] == "goroutine_panic_recovered" && entry["level"] == "ERROR" && entry["goroutine"] == "agent_workflow_scheduler" {
			if stack, _ := entry["stack"].(string); strings.TrimSpace(stack) != "" {
				sawPanicLog = true
			}
		}
	}
	if !sawPanicLog {
		t.Fatalf("expected ERROR goroutine_panic_recovered log with redacted stack, got:\n%s", rawLogs)
	}
}
