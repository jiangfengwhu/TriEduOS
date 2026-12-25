package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type stubAgentStreamRuntime struct {
	mu            sync.Mutex
	detailCalls   atomic.Int32
	updateCalls   atomic.Int32
	notifyCh      chan struct{}
	deltaCh       chan agent.RunDeltaStreamEvent
	unsubCount    atomic.Int32
	unsubDeltaCnt atomic.Int32
	status        string
	steps         []agent.RunStepItem
	lastSeq       int
}

func newStubAgentStreamRuntime() *stubAgentStreamRuntime {
	return &stubAgentStreamRuntime{
		notifyCh: make(chan struct{}, 8),
		deltaCh:  make(chan agent.RunDeltaStreamEvent, 64),
		status:   "running",
		lastSeq:  1,
	}
}

func (s *stubAgentStreamRuntime) SubscribeRun(runID string) (<-chan struct{}, func()) {
	var once sync.Once
	return s.notifyCh, func() {
		once.Do(func() { s.unsubCount.Add(1) })
	}
}

func (s *stubAgentStreamRuntime) SubscribeRunDeltaStream(runID string) (<-chan agent.RunDeltaStreamEvent, func()) {
	var once sync.Once
	return s.deltaCh, func() {
		once.Do(func() { s.unsubDeltaCnt.Add(1) })
	}
}

func (s *stubAgentStreamRuntime) snapshotLocked(runID string, afterSeq int) agent.RunDetailResponse {
	filtered := make([]agent.RunStepItem, 0)
	for _, st := range s.steps {
		if st.Seq > afterSeq {
			filtered = append(filtered, st)
		}
	}
	return agent.RunDetailResponse{
		Run: agent.RunItem{
			ID:      runID,
			Status:  s.status,
			LastSeq: s.lastSeq,
		},
		Steps:          filtered,
		PendingActions: []agent.PendingActionItem{},
		LastSeq:        s.lastSeq,
	}
}

func (s *stubAgentStreamRuntime) GetRunDetail(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	s.detailCalls.Add(1)
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked(runID, afterSeq), nil
}

func (s *stubAgentStreamRuntime) GetRunStreamUpdate(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	s.updateCalls.Add(1)
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked(runID, afterSeq), nil
}

func (s *stubAgentStreamRuntime) pushStep(seq int, stepType, title string, terminalStatus string) {
	s.mu.Lock()
	s.steps = append(s.steps, agent.RunStepItem{
		ID:       "ags_stub",
		RunID:    "agrun_sse_1",
		Seq:      seq,
		StepType: stepType,
		Title:    title,
		Payload:  map[string]any{"seq": seq},
	})
	s.lastSeq = seq
	if terminalStatus != "" {
		s.status = terminalStatus
	}
	s.mu.Unlock()
	select {
	case s.notifyCh <- struct{}{}:
	default:
	}
}

func TestStreamRunEvents_EventDrivenNoPollingAndKeepAlive(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := newStubAgentStreamRuntime()

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 25 * time.Millisecond,
		sseReconcileInterval: 10 * time.Second,
	}

	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

	reqCtx, cancel := context.WithCancel(context.Background())
	defer cancel()

	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_1/events?afterSeq=0", nil).WithContext(reqCtx)
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()

	goroutinesBefore := runtime.NumGoroutine()
	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		router.ServeHTTP(rec, req)
	}()

	// Wait 120ms while idle: keep-alive comments should fire, but ZERO poll updates should happen.
	time.Sleep(120 * time.Millisecond)

	if got := stub.updateCalls.Load(); got != 0 {
		t.Fatalf("expected 0 GetRunStreamUpdate calls during idle wait (no 400ms polling), got %d", got)
	}
	if got := stub.detailCalls.Load(); got != 1 {
		t.Fatalf("expected only 1 initial GetRunDetail call, got %d", got)
	}

	// Push an incremental delta and an event-driven step.
	stub.deltaCh <- agent.RunDeltaStreamEvent{
		Seq:      1,
		RunID:    "agrun_sse_1",
		Delta:    "Hello ",
		Provider: "mock",
	}
	stub.pushStep(2, "tool_call", "调用工具", "")
	time.Sleep(30 * time.Millisecond)

	// Push a delta with RequiresSync=true to verify sync pull fallback.
	stub.deltaCh <- agent.RunDeltaStreamEvent{
		Seq:          2,
		RunID:        "agrun_sse_1",
		Delta:        "World",
		Provider:     "mock",
		RequiresSync: true,
	}
	time.Sleep(30 * time.Millisecond)

	// Complete the run to close the stream cleanly.
	stub.pushStep(3, "status_change", "任务已完成", "completed")

	select {
	case <-doneCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SSE stream to complete")
	}

	body := rec.Body.String()
	for _, want := range []string{
		"event: snapshot",
		": keep-alive\n\n",
		"event: delta",
		`"seq":1`,
		`"delta":"Hello "`,
		"event: step",
		"event: sync",
		"event: done",
		`"status":"completed"`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("expected SSE body to contain %q, got:\n%s", want, body)
		}
	}

	if stub.unsubCount.Load() != 1 || stub.unsubDeltaCnt.Load() != 1 {
		t.Fatalf("expected clean unsubscriptions, got run=%d delta=%d", stub.unsubCount.Load(), stub.unsubDeltaCnt.Load())
	}
	if stub.detailCalls.Load() < 2 {
		t.Fatalf("expected RequiresSync to trigger GetRunDetail sync pull, got detailCalls=%d", stub.detailCalls.Load())
	}

	time.Sleep(20 * time.Millisecond)
	if goroutinesAfter := runtime.NumGoroutine(); goroutinesAfter > goroutinesBefore+2 {
		t.Fatalf("potential goroutine leak after SSE close: before=%d after=%d", goroutinesBefore, goroutinesAfter)
	}
}

func TestStreamRunEvents_ClientCancelClosesCleanlyWithoutCutoff(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := newStubAgentStreamRuntime()

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 20 * time.Millisecond,
		sseReconcileInterval: 10 * time.Second,
	}

	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

	reqCtx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_2/events?afterSeq=0", nil).WithContext(reqCtx)
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()

	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		router.ServeHTTP(rec, req)
	}()

	// Stream stays open across multiple keep-alive cycles until client cancels.
	time.Sleep(90 * time.Millisecond)
	select {
	case <-doneCh:
		t.Fatal("stream closed prematurely before client cancel or terminal run state")
	default:
	}

	cancel()

	select {
	case <-doneCh:
	case <-time.After(1 * time.Second):
		t.Fatal("timed out waiting for SSE handler to exit on client cancel")
	}

	body := rec.Body.String()
	if strings.Count(body, ": keep-alive\n\n") < 2 {
		t.Fatalf("expected multiple keep-alive heartbeats, got:\n%s", body)
	}
	if strings.Contains(body, "event: done") {
		t.Fatalf("expected no synthetic done event on client cancel, got:\n%s", body)
	}
	if stub.unsubCount.Load() != 1 || stub.unsubDeltaCnt.Load() != 1 {
		t.Fatalf("expected unsub on client cancel, got run=%d delta=%d", stub.unsubCount.Load(), stub.unsubDeltaCnt.Load())
	}
}

func TestStreamRunEvents_NoRaceOnGinContextReuse(t *testing.T) {
	gin.SetMode(gin.TestMode)

	stub := newStubAgentStreamRuntime()
	stub.status = "completed"

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 10 * time.Millisecond,
		sseReconcileInterval: 10 * time.Second,
	}

	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)
	router.GET("/api/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	goroutinesBefore := runtime.NumGoroutine()
	for i := 0; i < 10; i++ {
		sseReq := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_reuse/events?afterSeq=0", nil)
		sseReq.Header.Set("Accept", "text/event-stream")
		sseRec := httptest.NewRecorder()
		router.ServeHTTP(sseRec, sseReq)
		if sseRec.Code != http.StatusOK {
			t.Fatalf("expected 200 for SSE request, got %d", sseRec.Code)
		}

		// Immediately reuse the Gin engine so sync.Pool hands back the same *gin.Context.
		pingReq := httptest.NewRequest(http.MethodGet, "/api/ping", nil)
		pingRec := httptest.NewRecorder()
		router.ServeHTTP(pingRec, pingReq)
		if pingRec.Code != http.StatusOK {
			t.Fatalf("expected 200 for ping request, got %d", pingRec.Code)
		}
	}

	time.Sleep(20 * time.Millisecond)
	if goroutinesAfter := runtime.NumGoroutine(); goroutinesAfter > goroutinesBefore+1 {
		t.Fatalf("goroutine leak after repeated SSE streams: before=%d after=%d", goroutinesBefore, goroutinesAfter)
	}
}
