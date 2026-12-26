package agent

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type eventBusSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *eventBusSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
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

func TestEventBusDeltaPumpUsesInjectedAndDefaultErrorRecorder(t *testing.T) {
	spy := &eventBusSpyRecorder{notify: make(chan struct{}, 1)}
	bus := newRunEventBus()
	bus.setErrorRecorder(spy)

	// Verify explicit recorder is returned by getErrorRecorderLocked.
	bus.mu.Lock()
	gotRec := bus.getErrorRecorderLocked()
	bus.mu.Unlock()
	gotRec.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		ErrorType: "GoroutinePanic",
		Route:     "goroutine/agent_delta_pump",
		Message:   "explicit recorder test",
	})

	select {
	case <-spy.notify:
	case <-time.After(time.Second):
		t.Fatal("expected explicit eventBus recorder to receive error")
	}

	// Verify DefaultErrorRecorder fallback when bus.errorRecorder is nil.
	defaultSpy := &eventBusSpyRecorder{notify: make(chan struct{}, 1)}
	prev := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(defaultSpy)
	t.Cleanup(func() { observability.SetDefaultErrorRecorder(prev) })

	busDefault := newRunEventBus()
	busDefault.mu.Lock()
	fallbackRec := busDefault.getErrorRecorderLocked()
	busDefault.mu.Unlock()
	fallbackRec.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		ErrorType: "GoroutinePanic",
		Route:     "goroutine/agent_delta_pump",
		Message:   "default recorder fallback test",
	})

	select {
	case <-defaultSpy.notify:
	case <-time.After(time.Second):
		t.Fatal("expected default recorder fallback to receive error")
	}
}
