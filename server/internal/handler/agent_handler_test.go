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
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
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

	reqCtx := t.Context()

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
	for range 10 {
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

type stubAgentConfirmRuntime struct {
	examLockErr       error
	maxSlots          int
	activeSlots       atomic.Int32
	reserveCalls      atomic.Int32
	confirmCalls      atomic.Int32
	scheduleCalls     atomic.Int32
	confirmOutcome    agent.ConfirmActionOutcome
	confirmErr        error
	capturedReleaseFn func()
	mu                sync.Mutex
}

func (s *stubAgentConfirmRuntime) CheckExamAILock(_ context.Context, _ *auth.AuthUser) error {
	return s.examLockErr
}

func (s *stubAgentConfirmRuntime) TryReserveRunSlot(_ string) (func(), error) {
	s.reserveCalls.Add(1)
	if s.maxSlots > 0 && int(s.activeSlots.Load()) >= s.maxSlots {
		return nil, apierror.TooManyRequests("AGENT_USER_CONCURRENCY_LIMITED", "您当前同时执行的 AI 助手任务过多，请等待完成后再试。")
	}
	s.activeSlots.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() {
			s.activeSlots.Add(-1)
		})
	}, nil
}

func (s *stubAgentConfirmRuntime) ConfirmAction(_ context.Context, _ *auth.AuthUser, _ string, _ agent.ConfirmActionRequest) (agent.ConfirmActionOutcome, error) {
	s.confirmCalls.Add(1)
	return s.confirmOutcome, s.confirmErr
}

func (s *stubAgentConfirmRuntime) ScheduleRunWithSlot(_ string, _ *auth.AuthUser, _ agent.RunExecutionOptions, releaseSlot func()) {
	s.scheduleCalls.Add(1)
	s.mu.Lock()
	s.capturedReleaseFn = releaseSlot
	s.mu.Unlock()
}

func newConfirmTestRouter(h *AgentHandler, user *auth.AuthUser) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/api/agent/actions/:actionId/confirm", func(c *gin.Context) {
		if user != nil {
			c.Set(auth.ContextUserKey, user)
		}
		h.confirmAction(c)
	})
	return r
}

func TestConfirmAction_ExamLockBlocksBeforeSlotAndConfirm(t *testing.T) {
	stub := &stubAgentConfirmRuntime{
		examLockErr: apierror.Forbidden(service.ErrCodeExamInProgressAILocked, "限时测验进行中，AI 助手已锁定。"),
		maxSlots:    1,
	}
	h := &AgentHandler{confirmRuntime: stub}
	router := newConfirmTestRouter(h, &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_1"})

	req := httptest.NewRequest(http.MethodPost, "/api/agent/actions/agact_1/confirm", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), service.ErrCodeExamInProgressAILocked) {
		t.Fatalf("expected %s in response body, got: %s", service.ErrCodeExamInProgressAILocked, rec.Body.String())
	}
	if stub.reserveCalls.Load() != 0 || stub.confirmCalls.Load() != 0 || stub.scheduleCalls.Load() != 0 {
		t.Fatalf("expected zero slot/confirm/schedule calls when exam locked, got reserve=%d confirm=%d schedule=%d",
			stub.reserveCalls.Load(), stub.confirmCalls.Load(), stub.scheduleCalls.Load())
	}
}

func TestConfirmAction_ConcurrencyLimitReturns429BeforeConfirm(t *testing.T) {
	stub := &stubAgentConfirmRuntime{maxSlots: 1}
	stub.activeSlots.Store(1) // Already full

	h := &AgentHandler{confirmRuntime: stub}
	router := newConfirmTestRouter(h, &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"})

	req := httptest.NewRequest(http.MethodPost, "/api/agent/actions/agact_2/confirm", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Retry-After") != "5" {
		t.Fatalf("expected Retry-After: 5 header, got %q", rec.Header().Get("Retry-After"))
	}
	if stub.confirmCalls.Load() != 0 {
		t.Fatalf("expected ConfirmAction NOT to be called when concurrency slot is full, got %d calls", stub.confirmCalls.Load())
	}
	if stub.scheduleCalls.Load() != 0 {
		t.Fatalf("expected ScheduleRunWithSlot NOT to be called, got %d calls", stub.scheduleCalls.Load())
	}
}

func TestConfirmAction_ReleasesSlotOnErrorIdempotentReplayAndCardAction(t *testing.T) {
	cases := []struct {
		name           string
		outcome        agent.ConfirmActionOutcome
		err            error
		expectedStatus int
	}{
		{
			name:           "confirm_error_releases_slot",
			err:            apierror.Conflict("ACTION_ALREADY_REJECTED", "已取消"),
			expectedStatus: http.StatusConflict,
		},
		{
			name: "idempotent_replay_releases_slot",
			outcome: agent.ConfirmActionOutcome{
				IdempotentReplay: true,
				Run:              agent.RunItem{ID: "agrun_replay", Status: "completed"},
				ShouldResumeRun:  false,
			},
			expectedStatus: http.StatusOK,
		},
		{
			name: "deterministic_card_path_a_releases_slot",
			outcome: agent.ConfirmActionOutcome{
				IdempotentReplay: false,
				Run:              agent.RunItem{ID: "agrun_card", Status: "completed"},
				ShouldResumeRun:  false,
			},
			expectedStatus: http.StatusOK,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := &stubAgentConfirmRuntime{
				maxSlots:       1,
				confirmOutcome: tc.outcome,
				confirmErr:     tc.err,
			}
			h := &AgentHandler{confirmRuntime: stub}
			router := newConfirmTestRouter(h, &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"})

			req := httptest.NewRequest(http.MethodPost, "/api/agent/actions/agact_3/confirm", strings.NewReader(`{}`))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected HTTP %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}
			if stub.activeSlots.Load() != 0 {
				t.Fatalf("expected reserved slot to be released immediately (activeSlots=0), got %d", stub.activeSlots.Load())
			}
			if stub.scheduleCalls.Load() != 0 {
				t.Fatalf("expected ScheduleRunWithSlot not called, got %d", stub.scheduleCalls.Load())
			}
		})
	}
}

func TestConfirmAction_HandsOffSlotToScheduleRunWhenResuming(t *testing.T) {
	stub := &stubAgentConfirmRuntime{
		maxSlots: 1,
		confirmOutcome: agent.ConfirmActionOutcome{
			Run:             agent.RunItem{ID: "agrun_resume_1", Status: "running"},
			ShouldResumeRun: true,
		},
	}
	h := &AgentHandler{confirmRuntime: stub}
	router := newConfirmTestRouter(h, &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"})

	req := httptest.NewRequest(http.MethodPost, "/api/agent/actions/agact_4/confirm", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if stub.scheduleCalls.Load() != 1 {
		t.Fatalf("expected ScheduleRunWithSlot called once, got %d", stub.scheduleCalls.Load())
	}
	if stub.activeSlots.Load() != 1 {
		t.Fatalf("expected slot to remain reserved until background run releases it, got activeSlots=%d", stub.activeSlots.Load())
	}
	stub.mu.Lock()
	rel := stub.capturedReleaseFn
	stub.mu.Unlock()
	if rel == nil {
		t.Fatalf("expected non-nil releaseSlot callback handed to ScheduleRunWithSlot")
	}
	rel()
	if stub.activeSlots.Load() != 0 {
		t.Fatalf("expected activeSlots=0 after background run invokes releaseSlot, got %d", stub.activeSlots.Load())
	}
	if !strings.Contains(rec.Body.String(), `"shouldResumeRun":true`) {
		t.Fatalf("expected JSON response to include shouldResumeRun:true, got %s", rec.Body.String())
	}
}

func TestStreamRunEvents_TerminalDrainsPendingDeltasBeforeStepsAndSync(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := newStubAgentStreamRuntime()

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 5 * time.Second,
		sseReconcileInterval: 10 * time.Second,
	}

	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_order/events?afterSeq=0", nil).WithContext(t.Context())
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()

	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		router.ServeHTTP(rec, req)
	}()

	// Wait until initial snapshot has been fetched.
	deadline := time.Now().Add(2 * time.Second)
	for stub.detailCalls.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}

	// Queue pending deltas in buffer and immediately signal terminal step + completed status.
	stub.deltaCh <- agent.RunDeltaStreamEvent{Seq: 1, RunID: "agrun_sse_order", Delta: "第一段"}
	stub.deltaCh <- agent.RunDeltaStreamEvent{Seq: 2, RunID: "agrun_sse_order", Delta: "第二段"}
	stub.pushStep(3, "assistant_message", "最终回复", "completed")

	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for SSE terminal stream to complete")
	}

	body := rec.Body.String()
	lastDeltaIdx := strings.LastIndex(body, "event: delta\n")
	stepIdx := strings.Index(body, "event: step\n")
	syncIdx := strings.Index(body, "event: sync\n")
	doneIdx := strings.Index(body, "event: done\n")

	if lastDeltaIdx < 0 || stepIdx < 0 || syncIdx < 0 || doneIdx < 0 {
		t.Fatalf("expected delta, step, sync, done events in SSE output, got:\n%s", body)
	}
	if !(lastDeltaIdx < stepIdx && stepIdx < syncIdx && syncIdx < doneIdx) {
		t.Fatalf("expected event order delta < step < sync < done, got indices delta=%d step=%d sync=%d done=%d\nbody:\n%s",
			lastDeltaIdx, stepIdx, syncIdx, doneIdx, body)
	}
}

type stubReplayAgentStreamRuntime struct {
	*stubAgentStreamRuntime
	replayed []agent.RunDeltaStreamEvent
}

func (s *stubReplayAgentStreamRuntime) ReplayRunStreamEvents(_ string, afterSeq uint64) []agent.RunDeltaStreamEvent {
	out := make([]agent.RunDeltaStreamEvent, 0, len(s.replayed))
	for _, ev := range s.replayed {
		if ev.Seq > afterSeq {
			out = append(out, ev)
		}
	}
	return out
}

func TestStreamRunEvents_AlignedStepIDsAndLastEventIDResume(t *testing.T) {
	gin.SetMode(gin.TestMode)

	makeStubWithSteps := func() *stubReplayAgentStreamRuntime {
		base := newStubAgentStreamRuntime()
		base.status = "completed"
		base.lastSeq = 5
		base.steps = []agent.RunStepItem{
			{ID: "ags_1", RunID: "agrun_resume", Seq: 1, StepType: "status_change", Title: "queued", Payload: map[string]any{"seq": 1}},
			{ID: "ags_2", RunID: "agrun_resume", Seq: 2, StepType: "tool_call", Title: "tool", Payload: map[string]any{"seq": 2}},
			{ID: "ags_3", RunID: "agrun_resume", Seq: 3, StepType: "tool_result", Title: "result", Payload: map[string]any{"seq": 3}},
			{ID: "ags_4", RunID: "agrun_resume", Seq: 4, StepType: "result_card", Title: "card", Payload: map[string]any{"seq": 4}},
			{ID: "ags_5", RunID: "agrun_resume", Seq: 5, StepType: "status_change", Title: "done", Payload: map[string]any{"seq": 5}},
		}
		return &stubReplayAgentStreamRuntime{stubAgentStreamRuntime: base}
	}

	t.Run("Last-Event-ID 仅补发 seq > N 且每个 step 的 id 严格等于 step.Seq", func(t *testing.T) {
		stub := makeStubWithSteps()
		h := &AgentHandler{streamRuntime: stub}
		router := gin.New()
		router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

		req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_resume/events", nil)
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("Last-Event-ID", "3")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d", rec.Code)
		}
		body := rec.Body.String()
		if strings.Contains(body, `"id":"ags_1"`) || strings.Contains(body, `"id":"ags_2"`) || strings.Contains(body, `"id":"ags_3"`) {
			t.Fatalf("expected steps <= 3 to be skipped, got:\n%s", body)
		}
		for _, want := range []string{
			"id: 4\nevent: step\n",
			"id: 5\nevent: step\n",
			"id: 5\nevent: sync\n",
			"id: 5\nevent: done\n",
		} {
			if !strings.Contains(body, want) {
				t.Fatalf("expected SSE body to contain %q, got:\n%s", want, body)
			}
		}
	})

	t.Run("Last-Event-ID 与 afterSeq 取较大值", func(t *testing.T) {
		stub := makeStubWithSteps()
		h := &AgentHandler{streamRuntime: stub}
		router := gin.New()
		router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

		// afterSeq=4 > Last-Event-ID=2 => start after 4 (only step 5)
		req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_resume/events?afterSeq=4", nil)
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("Last-Event-ID", "2")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		body := rec.Body.String()
		if strings.Contains(body, `"id":"ags_4"`) || !strings.Contains(body, "id: 5\nevent: step\n") {
			t.Fatalf("expected max(afterSeq=4, Last-Event-ID=2) to only return step 5, got:\n%s", body)
		}
	})

	t.Run("非法或临时前缀 Last-Event-ID 安全降级回退至 afterSeq 且不返回 400", func(t *testing.T) {
		for _, rawID := range []string{"invalid-id", "-5", "ephemeral:99"} {
			stub := makeStubWithSteps()
			h := &AgentHandler{streamRuntime: stub}
			router := gin.New()
			router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

			req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_resume/events?afterSeq=4", nil)
			req.Header.Set("Accept", "text/event-stream")
			req.Header.Set("Last-Event-ID", rawID)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("Last-Event-ID=%q should degrade gracefully to 200, got %d", rawID, rec.Code)
			}
			body := rec.Body.String()
			if !strings.Contains(body, "id: 5\nevent: step\n") || strings.Contains(body, `"id":"ags_4"`) {
				t.Fatalf("Last-Event-ID=%q should fall back to afterSeq=4, got:\n%s", rawID, body)
			}
		}
	})
}

func TestStreamRunEvents_TypedCardPreviewCitationDeltaAndEphemeralRingReplay(t *testing.T) {
	gin.SetMode(gin.TestMode)
	base := newStubAgentStreamRuntime()
	stub := &stubReplayAgentStreamRuntime{
		stubAgentStreamRuntime: base,
		replayed: []agent.RunDeltaStreamEvent{
			{
				Seq:        2,
				RunID:      "agrun_typed_sse",
				EventType:  agent.StreamEventTypeCitationDelta,
				ToolCallID: "tc_1",
				ToolName:   "get_timetable",
				Citations: []agent.CitationItem{
					{CitationID: "cit_1", EntityType: "timetable", EntityID: "tt_1", Label: "高一(2)班课表"},
				},
			},
		},
	}

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 5 * time.Second,
		sseReconcileInterval: 10 * time.Second,
	}

	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_typed_sse/events?afterSeq=0", nil).WithContext(t.Context())
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Last-Event-ID", "ephemeral:1")
	rec := httptest.NewRecorder()

	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		router.ServeHTTP(rec, req)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for stub.detailCalls.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}

	// Live card_preview emitted before DB persistence of tool_result & result_card.
	stub.deltaCh <- agent.RunDeltaStreamEvent{
		Seq:        3,
		RunID:      "agrun_typed_sse",
		EventType:  agent.StreamEventTypeCardPreview,
		ToolCallID: "tc_1",
		ToolName:   "get_timetable",
		CardPreview: &agent.CardPreviewEvent{
			PreviewID:  "preview_tc_1",
			ToolCallID: "tc_1",
			ToolName:   "get_timetable",
			Title:      "课表预览",
			Status:     "streaming",
		},
	}
	time.Sleep(25 * time.Millisecond)

	// Authoritative persisted step completes the run.
	stub.pushStep(2, "result_card", "课表卡片", "completed")

	select {
	case <-doneCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for typed SSE stream")
	}

	body := rec.Body.String()
	citIdx := strings.Index(body, "event: citation_delta\n")
	previewIdx := strings.Index(body, "event: card_preview\n")
	stepIdx := strings.Index(body, "id: 2\nevent: step\n")
	if citIdx < 0 || previewIdx < 0 || stepIdx < 0 {
		t.Fatalf("expected citation_delta, card_preview, and id:2 step events, got:\n%s", body)
	}
	if !(citIdx < previewIdx && previewIdx < stepIdx) {
		t.Fatalf("expected order citation_delta < card_preview < step, got %d, %d, %d", citIdx, previewIdx, stepIdx)
	}
	// Ephemeral events must emit id: ephemeral:<seq> and never bare numeric id:.
	for _, want := range []string{
		"id: ephemeral:2\nevent: citation_delta\n",
		"id: ephemeral:3\nevent: card_preview\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("expected SSE body to contain %q, got:\n%s", want, body)
		}
	}
	if strings.Contains(body, "id: 3\nevent: card_preview\n") {
		t.Fatalf("ephemeral card_preview must not emit numeric id:, got:\n%s", body)
	}
}

type stubReplayStatusAgentStreamRuntime struct {
	*stubAgentStreamRuntime
	replayResult agent.ReplayEventsResult
}

func (s *stubReplayStatusAgentStreamRuntime) ReplayRunStreamEventsWithStatus(_ string, _ uint64) agent.ReplayEventsResult {
	return s.replayResult
}

func TestStreamRunEvents_EphemeralIDsAndReplayMissSyncFallback(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("实时 delta 输出 id: ephemeral:<seq> 且无新事件回放不触发多余 sync", func(t *testing.T) {
		base := newStubAgentStreamRuntime()
		base.lastSeq = 1
		stub := &stubReplayStatusAgentStreamRuntime{
			stubAgentStreamRuntime: base,
			replayResult: agent.ReplayEventsResult{
				Events:        nil,
				Missed:        false,
				CurrentMaxSeq: 5,
			},
		}
		h := &AgentHandler{
			streamRuntime:        stub,
			sseKeepAliveInterval: 5 * time.Second,
			sseReconcileInterval: 10 * time.Second,
		}
		router := gin.New()
		router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

		req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_up_to_date/events?afterSeq=1", nil).WithContext(t.Context())
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("Last-Event-ID", "ephemeral:5")
		rec := httptest.NewRecorder()

		doneCh := make(chan struct{})
		go func() {
			defer close(doneCh)
			router.ServeHTTP(rec, req)
		}()

		deadline := time.Now().Add(2 * time.Second)
		for stub.detailCalls.Load() == 0 && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}

		stub.deltaCh <- agent.RunDeltaStreamEvent{
			Seq:       6,
			RunID:     "agrun_up_to_date",
			EventType: agent.StreamEventTypeDelta,
			Delta:     "续传后的增量文本",
		}
		time.Sleep(25 * time.Millisecond)
		stub.pushStep(2, "status_change", "done", "completed")

		select {
		case <-doneCh:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for SSE stream")
		}

		body := rec.Body.String()
		if !strings.Contains(body, "id: ephemeral:6\nevent: delta\n") {
			t.Fatalf("expected delta to emit id: ephemeral:6, got:\n%s", body)
		}
		// Only the terminal sync should be emitted (not an early replay-miss sync).
		if strings.Count(body, "event: sync\n") != 1 {
			t.Fatalf("expected exactly 1 terminal sync when replay is up-to-date, got %d:\n%s", strings.Count(body, "event: sync\n"), body)
		}
	})

	t.Run("游标已淘汰或超限截断时立即主动下发 sync 兜底", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			res  agent.ReplayEventsResult
		}{
			{
				name: "evicted cursor",
				res: agent.ReplayEventsResult{
					Missed:        true,
					EvictedMaxSeq: 4,
					CurrentMaxSeq: 8,
				},
			},
			{
				name: "oversize truncated preview",
				res: agent.ReplayEventsResult{
					Missed:          true,
					OversizeDropped: true,
					Events: []agent.RunDeltaStreamEvent{
						{
							Seq:          5,
							RunID:        "agrun_miss",
							EventType:    agent.StreamEventTypeCardPreview,
							RequiresSync: true,
							CardPreview: &agent.CardPreviewEvent{
								PreviewID: "preview_oversize",
								Title:     "降级预览",
								Status:    "streaming",
							},
						},
					},
				},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				base := newStubAgentStreamRuntime()
				base.lastSeq = 2
				stub := &stubReplayStatusAgentStreamRuntime{
					stubAgentStreamRuntime: base,
					replayResult:           tc.res,
				}
				h := &AgentHandler{
					streamRuntime:        stub,
					sseKeepAliveInterval: 5 * time.Second,
					sseReconcileInterval: 10 * time.Second,
				}
				router := gin.New()
				router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

				req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_miss/events?afterSeq=0", nil).WithContext(t.Context())
				req.Header.Set("Accept", "text/event-stream")
				req.Header.Set("Last-Event-ID", "ephemeral:1")
				rec := httptest.NewRecorder()

				doneCh := make(chan struct{})
				go func() {
					defer close(doneCh)
					router.ServeHTTP(rec, req)
				}()

				deadline := time.Now().Add(2 * time.Second)
				for stub.detailCalls.Load() == 0 && time.Now().Before(deadline) {
					time.Sleep(5 * time.Millisecond)
				}
				time.Sleep(25 * time.Millisecond)
				stub.pushStep(3, "status_change", "done", "completed")

				select {
				case <-doneCh:
				case <-time.After(2 * time.Second):
					t.Fatal("timed out waiting for SSE stream")
				}

				body := rec.Body.String()
				firstSyncIdx := strings.Index(body, "id: 2\nevent: sync\n")
				step3Idx := strings.Index(body, "id: 3\nevent: step\n")
				if firstSyncIdx < 0 || step3Idx < 0 || firstSyncIdx > step3Idx {
					t.Fatalf("expected immediate replay-miss sync (id: 2) before subsequent step (id: 3), got:\n%s", body)
				}
				if strings.Count(body, "event: sync\n") < 2 {
					t.Fatalf("expected both immediate fallback sync and terminal sync, got:\n%s", body)
				}
			})
		}
	})
}

type stubBusyRunCreator struct {
	activeSlots atomic.Int32
	createErr   error
}

func (s *stubBusyRunCreator) TryReserveRunSlot(_ string) (func(), error) {
	s.activeSlots.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() { s.activeSlots.Add(-1) })
	}, nil
}

func (s *stubBusyRunCreator) CreateRun(_ context.Context, _ *auth.AuthUser, _ agent.CreateRunRequest) (agent.CreateRunResponse, error) {
	return agent.CreateRunResponse{}, s.createErr
}

func (s *stubBusyRunCreator) ScheduleRunWithSlot(_ string, _ *auth.AuthUser, _ agent.RunExecutionOptions, _ func()) {}

func TestCreateSessionRun_BusySessionReturns409AndReleasesSlot(t *testing.T) {
	gin.SetMode(gin.TestMode)
	creator := &stubBusyRunCreator{
		createErr: apierror.WithDetails(
			http.StatusConflict,
			"AGENT_SESSION_BUSY",
			"当前会话已有正在执行或待确认的任务，请等待完成后再发送新消息。",
			map[string]any{
				"sessionId":    "agsess_busy_1",
				"activeRunId":  "agrun_active_99",
				"activeStatus": "running",
			},
		),
	}
	h := &AgentHandler{runCreator: creator}
	router := gin.New()
	router.POST("/api/agent/sessions/:sessionId/runs", func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "usr_t1", Role: "teacher", SchoolID: "sch_1"})
		h.createSessionRun(c)
	})

	req := httptest.NewRequest(http.MethodPost, "/api/agent/sessions/agsess_busy_1/runs", strings.NewReader(`{"message":"第二条并发消息"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict, got %d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{`"code":"AGENT_SESSION_BUSY"`, `"activeRunId":"agrun_active_99"`, `"activeStatus":"running"`} {
		if !strings.Contains(body, want) {
			t.Fatalf("expected 409 response to contain %s, got %s", want, body)
		}
	}
	if got := creator.activeSlots.Load(); got != 0 {
		t.Fatalf("expected reserved concurrency slot to be released on 409, got activeSlots=%d", got)
	}
}

type metaAwareStreamRuntime struct {
	*stubAgentStreamRuntime
	usedFallback   bool
	fallbackReason string
	citations      []agent.CitationItem
}

func (m *metaAwareStreamRuntime) snapshotWithMeta(runID string, afterSeq int, includeMeta bool) agent.RunDetailResponse {
	resp := m.stubAgentStreamRuntime.snapshotLocked(runID, afterSeq)
	resp.Run.Citations = []agent.CitationItem{}
	if includeMeta {
		resp.Run.UsedFallback = m.usedFallback
		resp.Run.FallbackReason = m.fallbackReason
		resp.Run.Citations = append([]agent.CitationItem{}, m.citations...)
	}
	return resp
}

func (m *metaAwareStreamRuntime) GetRunDetail(_ context.Context, _ *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	m.detailCalls.Add(1)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.snapshotWithMeta(runID, afterSeq, true), nil
}

func (m *metaAwareStreamRuntime) GetRunStreamUpdate(_ context.Context, _ *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	m.updateCalls.Add(1)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.snapshotWithMeta(runID, afterSeq, isAgentRunTerminalOrPaused(m.status)), nil
}

func TestStreamRunEvents_NonTerminalSkipsMetaAndTerminalSyncIncludesFullMeta(t *testing.T) {
	gin.SetMode(gin.TestMode)

	for _, terminalStatus := range []string{"completed", "awaiting_confirmation"} {
		t.Run(terminalStatus, func(t *testing.T) {
			stub := &metaAwareStreamRuntime{
				stubAgentStreamRuntime: newStubAgentStreamRuntime(),
				usedFallback:           true,
				fallbackReason:         "已切换本地回退模型",
				citations: []agent.CitationItem{
					{CitationID: "cit_sse_1", EntityType: "assignment", EntityID: "asg_sse_1", Label: "物理周测"},
				},
			}
			h := &AgentHandler{
				streamRuntime:        stub,
				sseKeepAliveInterval: 5 * time.Second,
				sseReconcileInterval: 30 * time.Millisecond,
			}

			router := gin.New()
			router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

			req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_meta/events?afterSeq=0", nil).WithContext(t.Context())
			req.Header.Set("Accept", "text/event-stream")
			rec := httptest.NewRecorder()

			doneCh := make(chan struct{})
			go func() {
				defer close(doneCh)
				router.ServeHTTP(rec, req)
			}()

			// Trigger a non-terminal step update and allow at least one reconcile tick.
			time.Sleep(20 * time.Millisecond)
			stub.pushStep(2, "tool_result", "工具执行完成", "")
			time.Sleep(50 * time.Millisecond)

			// Transition to terminal/paused state so SSE emits sync + done.
			stub.pushStep(3, "status_change", "状态收敛", terminalStatus)

			select {
			case <-doneCh:
			case <-time.After(2 * time.Second):
				t.Fatalf("timed out waiting for SSE stream (%s) to finish", terminalStatus)
			}

			body := rec.Body.String()
			if stub.updateCalls.Load() < 2 {
				t.Fatalf("expected >=2 GetRunStreamUpdate calls (non-terminal + terminal), got %d", stub.updateCalls.Load())
			}
			if stub.detailCalls.Load() != 1 {
				t.Fatalf("expected only 1 initial GetRunDetail call, got %d", stub.detailCalls.Load())
			}
			if strings.Count(body, "event: sync\n") != 1 {
				t.Fatalf("expected exactly 1 sync event (on terminal/paused state only), got body:\n%s", body)
			}
			for _, want := range []string{
				"event: step",
				"event: sync",
				`"usedFallback":true`,
				`"fallbackReason":"已切换本地回退模型"`,
				`"entityId":"asg_sse_1"`,
				"event: done",
				`"status":"` + terminalStatus + `"`,
			} {
				if !strings.Contains(body, want) {
					t.Fatalf("expected SSE body to contain %q, got:\n%s", want, body)
				}
			}
		})
	}
}

