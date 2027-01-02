package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
)

type stubSteerQueueRuntime struct {
	steerResp     agent.SteerRunResponse
	steerErr      error
	lastSteerRun  string
	lastSteerMsg  string
	queueItems    []agent.SessionQueueItem
	enqueueErr    error
	lastSessionID string
}

func (s *stubSteerQueueRuntime) SteerRun(ctx context.Context, user *auth.AuthUser, runID string, in agent.SteerRunRequest) (agent.SteerRunResponse, error) {
	s.lastSteerRun = runID
	s.lastSteerMsg = in.Message
	return s.steerResp, s.steerErr
}

func (s *stubSteerQueueRuntime) ListSessionQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (agent.SessionQueueResponse, error) {
	s.lastSessionID = sessionID
	return agent.SessionQueueResponse{
		SessionID: sessionID,
		MaxSize:   agent.DefaultMaxSessionQueueItems,
		Items:     s.queueItems,
	}, nil
}

func (s *stubSteerQueueRuntime) EnqueueSessionMessage(ctx context.Context, user *auth.AuthUser, sessionID string, in agent.EnqueueSessionMessageRequest, execOpts agent.RunExecutionOptions) (agent.SessionQueueItem, agent.SessionQueueResponse, error) {
	s.lastSessionID = sessionID
	if s.enqueueErr != nil {
		return agent.SessionQueueItem{}, agent.SessionQueueResponse{}, s.enqueueErr
	}
	item := agent.SessionQueueItem{
		ID:        "agq_stub_1",
		SessionID: sessionID,
		Message:   in.Message,
	}
	s.queueItems = append(s.queueItems, item)
	return item, agent.SessionQueueResponse{
		SessionID: sessionID,
		MaxSize:   agent.DefaultMaxSessionQueueItems,
		Items:     s.queueItems,
	}, nil
}

func (s *stubSteerQueueRuntime) UpdateSessionQueueItem(ctx context.Context, user *auth.AuthUser, sessionID string, itemID string, in agent.UpdateSessionQueueItemRequest) (agent.SessionQueueItem, agent.SessionQueueResponse, error) {
	for i := range s.queueItems {
		if s.queueItems[i].ID == itemID {
			s.queueItems[i].Message = in.Message
			return s.queueItems[i], agent.SessionQueueResponse{
				SessionID: sessionID,
				MaxSize:   agent.DefaultMaxSessionQueueItems,
				Items:     s.queueItems,
			}, nil
		}
	}
	return agent.SessionQueueItem{}, agent.SessionQueueResponse{}, nil
}

func (s *stubSteerQueueRuntime) DeleteSessionQueueItem(ctx context.Context, user *auth.AuthUser, sessionID string, itemID string) (agent.SessionQueueResponse, error) {
	next := make([]agent.SessionQueueItem, 0, len(s.queueItems))
	for _, it := range s.queueItems {
		if it.ID != itemID {
			next = append(next, it)
		}
	}
	s.queueItems = next
	return agent.SessionQueueResponse{
		SessionID: sessionID,
		MaxSize:   agent.DefaultMaxSessionQueueItems,
		Items:     s.queueItems,
	}, nil
}

func (s *stubSteerQueueRuntime) ClearSessionQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (agent.SessionQueueResponse, error) {
	s.queueItems = []agent.SessionQueueItem{}
	return agent.SessionQueueResponse{
		SessionID: sessionID,
		MaxSize:   agent.DefaultMaxSessionQueueItems,
		Items:     s.queueItems,
	}, nil
}

func TestAgentHandler_SteerRun_BufferedAndTerminalStatusCodes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &stubSteerQueueRuntime{
		steerResp: agent.SteerRunResponse{
			RunID:         "agrun_1",
			SessionID:     "ags_1",
			SteerID:       "agst_1",
			Status:        "buffered",
			RunStatus:     "running",
			Message:       "排除请假学生",
			BufferedCount: 1,
		},
	}
	h := &AgentHandler{steerQueueRuntime: stub}
	router := gin.New()
	router.POST("/api/agent/runs/:runId/steer", h.steerRun)

	// 1. Active run -> 202 Accepted
	req := httptest.NewRequest(http.MethodPost, "/api/agent/runs/agrun_1/steer", bytes.NewBufferString(`{"message":"排除请假学生"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202 Accepted, got %d: %s", rec.Code, rec.Body.String())
	}
	if stub.lastSteerRun != "agrun_1" || stub.lastSteerMsg != "排除请假学生" {
		t.Fatalf("unexpected steer args: run=%q msg=%q", stub.lastSteerRun, stub.lastSteerMsg)
	}

	// 2. Terminal run -> 200 OK with status="terminal"
	stub.steerResp = agent.SteerRunResponse{
		RunID:     "agrun_done",
		Status:    "terminal",
		RunStatus: "completed",
	}
	req2 := httptest.NewRequest(http.MethodPost, "/api/agent/runs/agrun_done/steer", bytes.NewBufferString(`{"message":"补一句"}`))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for terminal steer, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var parsed agent.SteerRunResponse
	if err := json.Unmarshal(rec2.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("invalid json response: %v", err)
	}
	if parsed.Status != "terminal" || parsed.RunStatus != "completed" {
		t.Fatalf("expected terminal/completed, got %+v", parsed)
	}
}

func TestAgentHandler_SessionQueueEndpointsCRUD(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &stubSteerQueueRuntime{}
	h := &AgentHandler{steerQueueRuntime: stub}
	router := gin.New()
	router.GET("/api/agent/sessions/:sessionId/queue", h.listSessionQueue)
	router.POST("/api/agent/sessions/:sessionId/queue", h.enqueueSessionMessage)
	router.PATCH("/api/agent/sessions/:sessionId/queue/:itemId", h.updateSessionQueueItem)
	router.DELETE("/api/agent/sessions/:sessionId/queue/:itemId", h.deleteSessionQueueItem)
	router.DELETE("/api/agent/sessions/:sessionId/queue", h.clearSessionQueue)

	// POST enqueue -> 201 Created
	req := httptest.NewRequest(http.MethodPost, "/api/agent/sessions/ags_1/queue", bytes.NewBufferString(`{"message":"下一题怎么解"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", rec.Code, rec.Body.String())
	}

	// PATCH update -> 200 OK
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/agent/sessions/ags_1/queue/agq_stub_1", bytes.NewBufferString(`{"message":"下一题分步骤讲解"}`))
	reqPatch.Header.Set("Content-Type", "application/json")
	recPatch := httptest.NewRecorder()
	router.ServeHTTP(recPatch, reqPatch)
	if recPatch.Code != http.StatusOK || !strings.Contains(recPatch.Body.String(), "下一题分步骤讲解") {
		t.Fatalf("expected updated item, got %d: %s", recPatch.Code, recPatch.Body.String())
	}

	// GET list -> 200 OK
	reqList := httptest.NewRequest(http.MethodGet, "/api/agent/sessions/ags_1/queue", nil)
	recList := httptest.NewRecorder()
	router.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK || !strings.Contains(recList.Body.String(), "agq_stub_1") {
		t.Fatalf("expected queued item in list, got %d: %s", recList.Code, recList.Body.String())
	}

	// DELETE item -> 200 OK
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/agent/sessions/ags_1/queue/agq_stub_1", nil)
	recDel := httptest.NewRecorder()
	router.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on delete, got %d", recDel.Code)
	}
}

func TestStreamRunEvents_EmitsRunSteeredSSEFrame(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := newStubAgentStreamRuntime()

	h := &AgentHandler{
		streamRuntime:        stub,
		sseKeepAliveInterval: 5 * time.Second,
		sseReconcileInterval: 10 * time.Second,
	}
	router := gin.New()
	router.GET("/api/agent/runs/:runId/events", h.streamRunEvents)

	req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_sse_steer/events?afterSeq=0", nil).WithContext(t.Context())
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()

	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		router.ServeHTTP(rec, req)
	}()

	time.Sleep(25 * time.Millisecond)
	stub.deltaCh <- agent.RunDeltaStreamEvent{
		Seq:       3,
		RunID:     "agrun_sse_steer",
		EventType: agent.StreamEventTypeRunSteered,
		RunSteered: &agent.RunSteeredEvent{
			SteerID:    "agst_sse_1",
			RunID:      "agrun_sse_steer",
			Message:    "按薄弱知识点分组",
			Step:       2,
			InjectedAt: "2027-01-01T10:00:00Z",
		},
	}
	time.Sleep(25 * time.Millisecond)
	stub.pushStep(4, "assistant_message", "完成", "completed")

	select {
	case <-doneCh:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for SSE stream to complete")
	}

	body := rec.Body.String()
	if !strings.Contains(body, "event: run.steered") {
		t.Fatalf("expected SSE body to contain 'event: run.steered', got:\n%s", body)
	}
	if !strings.Contains(body, "按薄弱知识点分组") || !strings.Contains(body, "agst_sse_1") {
		t.Fatalf("expected SSE body to contain steered message and steerId, got:\n%s", body)
	}
}

func TestAgentHandler_EnqueueSessionMessage_LightweightGovernanceDoesNotConsumeRPMOrConcurrency(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &stubSteerQueueRuntime{}
	gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		DefaultUserRPM:      1,
		DefaultUserConcurr:  1,
		DefaultSchoolRPM:    1,
		DefaultSchoolConcur: 1,
	})
	h := &AgentHandler{
		steerQueueRuntime: stub,
		governor:          gov,
	}

	router := gin.New()
	router.POST("/api/agent/sessions/:sessionId/queue", func(c *gin.Context) {
		c.Set("auth_user", &auth.AuthUser{
			ID:       "u_enq_1",
			SchoolID: "sch_enq_1",
			Role:     "teacher",
		})
		c.Next()
	}, h.governEnqueueMiddleware("agent.run"), h.enqueueSessionMessage)

	// Even with RPM=1 and Concurrency=1, enqueueing 3 follow-up items must succeed without
	// prematurely consuming RPM/concurrency budgets (which are enforced at dispatch via AcquireBackgroundAdmission).
	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/agent/sessions/ags_1/queue", bytes.NewBufferString(`{"message":"排队追问"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("enqueue #%d expected 201 Created, got %d: %s", i, rec.Code, rec.Body.String())
		}
	}
}
