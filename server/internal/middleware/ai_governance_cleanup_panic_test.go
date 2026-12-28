package middleware

import (
	"bytes"
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type spyGovernanceRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *spyGovernanceRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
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

func (s *spyGovernanceRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type syncGovLogBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncGovLogBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncGovLogBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestPostgresGovernanceStoreStartCleanupLoopRecoversTickPanicAndContinues(t *testing.T) {
	logBuf := &syncGovLogBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := &spyGovernanceRecorder{notify: make(chan struct{}, 4)}
	var calls atomic.Int32
	secondTickDone := make(chan struct{})

	store := &PostgresGovernanceStore{
		cleanupFn: func(_ context.Context, _ time.Time, _ int) (int64, int64, int64, error) {
			n := calls.Add(1)
			if n == 1 {
				panic("simulated cleanup panic with secret sk-live-gov-1234567890abcd")
			}
			if n == 2 {
				close(secondTickDone)
			}
			return 1, 0, 0, nil
		},
	}
	store.SetErrorRecorder(spy)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	store.StartCleanupLoop(ctx, 10*time.Millisecond, 100)
	t.Cleanup(func() {
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer shutCancel()
		_ = store.Shutdown(shutCtx)
	})

	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic record from cleanup tick")
	}

	// Verify the loop did NOT exit after tick 1 panicked and continued to tick 2.
	select {
	case <-secondTickDone:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for cleanup loop to continue to second tick after panic recovery")
	}

	recs := spy.snapshot()
	if len(recs) != 1 {
		t.Fatalf("expected 1 GoroutinePanic record, got %d: %+v", len(recs), recs)
	}
	if recs[0].ErrorType != "GoroutinePanic" {
		t.Fatalf("expected ErrorType=GoroutinePanic, got %q", recs[0].ErrorType)
	}
	if recs[0].Route != "goroutine/ai_governance_cleanup_tick" {
		t.Fatalf("expected Route=goroutine/ai_governance_cleanup_tick, got %q", recs[0].Route)
	}
	if strings.Contains(recs[0].Message, "sk-live-gov-1234567890abcd") || strings.Contains(logBuf.String(), "sk-live-gov-1234567890abcd") {
		t.Fatalf("expected secret to be redacted in panic record and logs")
	}
}
