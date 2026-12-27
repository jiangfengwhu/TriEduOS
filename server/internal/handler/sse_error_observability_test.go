package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type handlerSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *handlerSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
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

func (s *handlerSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type handlerSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *handlerSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *handlerSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func parseJSONLogLines(raw string) []map[string]any {
	var out []map[string]any
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err == nil {
			out = append(out, m)
		}
	}
	return out
}

func TestAIChatSSEError_LogsPersistsAndElevatesAccessLog(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Cleanup(ai.EnableLoopbackForTest())

	logBuf := &handlerSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	// Upstream mock LLM server returns 500 immediately on stream request.
	secretKey := "sk-live-supersecret-9876543210"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream failure using ` + secretKey + `"}}`))
	}))
	defer upstream.Close()

	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    secretKey,
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client(), ai.RegistryOptions{
		RetryPolicy: &ai.RetryPolicy{MaxRetries: 0},
	})
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	h := NewAIHandler(aiSvc, nil, true)
	spy := &handlerSpyRecorder{}
	h.SetErrorRecorder(spy)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
	r.POST("/api/ai/chat", func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{
			ID:       "usr_teacher_1",
			Role:     "teacher",
			SchoolID: "sch_test_1",
		})
		h.chat(c)
	})

	payload := `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","messages":[{"role":"user","content":"你好"}]}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Request-ID", "req-ai-sse-err-1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 for SSE stream, got %d body=%s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, "event: error\n") || !strings.Contains(body, `"code":"AI_ERROR"`) {
		t.Fatalf("expected SSE error event in response body, got:\n%s", body)
	}
	if !strings.Contains(body, `"requestId":"req-ai-sse-err-1"`) || w.Header().Get("X-Request-ID") != "req-ai-sse-err-1" {
		t.Fatalf("expected SSE error payload requestId to match X-Request-ID header, header=%q body:\n%s", w.Header().Get("X-Request-ID"), body)
	}
	if strings.Contains(body, secretKey) {
		t.Fatalf("SSE error payload leaked API key: %s", body)
	}

	records := spy.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 persisted backend error record, got %d", len(records))
	}
	if records[0].RequestID != "req-ai-sse-err-1" || records[0].ErrorType != "AI_ERROR" || records[0].SchoolID != "sch_test_1" {
		t.Fatalf("unexpected backend error record: %+v", records[0])
	}
	if strings.Contains(records[0].Message, secretKey) {
		t.Fatalf("persisted backend error leaked API key: %+v", records[0])
	}

	lines := parseJSONLogLines(logBuf.String())
	var sawStreamErr, sawAccessErr bool
	for _, entry := range lines {
		if entry["msg"] == "ai_chat_stream_error" && entry["level"] == "ERROR" {
			sawStreamErr = true
		}
		if entry["msg"] == "http_request" {
			if entry["level"] != "ERROR" {
				t.Fatalf("expected http_request access log elevated to ERROR, got level=%v entry=%+v", entry["level"], entry)
			}
			if entry["stream_error"] != true {
				t.Fatalf("expected stream_error=true on access log, got %+v", entry)
			}
			sawAccessErr = true
		}
	}
	if !sawStreamErr || !sawAccessErr {
		t.Fatalf("expected both ai_chat_stream_error and ERROR http_request logs, got:\n%s", logBuf.String())
	}
	if strings.Contains(logBuf.String(), secretKey) {
		t.Fatalf("logs leaked API key: %s", logBuf.String())
	}
}

type failingAgentStreamRuntime struct {
	stubAgentStreamRuntime
	failUpdateErr error
	failDetailErr error
}

func (f *failingAgentStreamRuntime) GetRunDetail(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	calls := f.detailCalls.Add(1)
	if calls > 1 && f.failDetailErr != nil {
		return agent.RunDetailResponse{}, f.failDetailErr
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snapshotLocked(runID, afterSeq), nil
}

func (f *failingAgentStreamRuntime) GetRunStreamUpdate(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error) {
	f.updateCalls.Add(1)
	if f.failUpdateErr != nil {
		return agent.RunDetailResponse{}, f.failUpdateErr
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snapshotLocked(runID, afterSeq), nil
}

func TestAgentSSEStreamError_LogsPersistsAndElevatesAccessLog(t *testing.T) {
	gin.SetMode(gin.TestMode)

	cases := []struct {
		name      string
		trigger   func(rt *failingAgentStreamRuntime)
		setupErr  func(rt *failingAgentStreamRuntime)
		wantSync  bool
		requestID string
	}{
		{
			name:      "GetRunStreamUpdate failure",
			requestID: "req-agent-sse-update-err",
			setupErr: func(rt *failingAgentStreamRuntime) {
				rt.failUpdateErr = errors.New("db connection lost for sk-1234567890abcdef")
			},
			trigger: func(rt *failingAgentStreamRuntime) {
				rt.notifyCh <- struct{}{}
			},
			wantSync: false,
		},
		{
			name:      "GetRunDetail forceSync failure",
			requestID: "req-agent-sse-detail-err",
			setupErr: func(rt *failingAgentStreamRuntime) {
				rt.failDetailErr = errors.New("detail fetch failed for sk-1234567890abcdef")
			},
			trigger: func(rt *failingAgentStreamRuntime) {
				rt.deltaCh <- agent.RunDeltaStreamEvent{
					Seq:          2,
					RunID:        "agrun_err_1",
					RequiresSync: true,
				}
			},
			wantSync: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			logBuf := &handlerSyncBuffer{}
			observability.InitLogger("production", "info", logBuf)

			rt := &failingAgentStreamRuntime{
				stubAgentStreamRuntime: *newStubAgentStreamRuntime(),
			}
			tc.setupErr(rt)

			spy := &handlerSpyRecorder{}
			h := &AgentHandler{
				streamRuntime:        rt,
				sseKeepAliveInterval: 10 * time.Second,
				sseReconcileInterval: 10 * time.Second,
			}
			h.SetErrorRecorder(spy)

			r := gin.New()
			r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
			r.GET("/api/agent/runs/:runId/events", func(c *gin.Context) {
				c.Set(auth.ContextUserKey, &auth.AuthUser{
					ID:       "usr_student_1",
					Role:     "student",
					SchoolID: "sch_agent_1",
				})
				h.streamRunEvents(c)
			})

			req := httptest.NewRequest(http.MethodGet, "/api/agent/runs/agrun_err_1/events?afterSeq=0", nil)
			req.Header.Set("Accept", "text/event-stream")
			req.Header.Set("X-Request-ID", tc.requestID)
			w := httptest.NewRecorder()

			done := make(chan struct{})
			go func() {
				defer close(done)
				r.ServeHTTP(w, req)
			}()

			time.Sleep(25 * time.Millisecond)
			tc.trigger(rt)

			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("timed out waiting for agent SSE stream to terminate on error")
			}

			body := w.Body.String()
			if !strings.Contains(body, "event: error\n") {
				t.Fatalf("expected SSE error event, got:\n%s", body)
			}
			if !strings.Contains(body, `"requestId":"`+tc.requestID+`"`) || w.Header().Get("X-Request-ID") != tc.requestID {
				t.Fatalf("expected Agent SSE error payload requestId=%q matching header=%q, body:\n%s", tc.requestID, w.Header().Get("X-Request-ID"), body)
			}
			if strings.Contains(body, "sk-1234567890abcdef") {
				t.Fatalf("Agent SSE error payload leaked raw secret: %s", body)
			}

			records := spy.snapshot()
			if len(records) != 1 || records[0].RequestID != tc.requestID || records[0].SchoolID != "sch_agent_1" {
				t.Fatalf("unexpected backend error records: %+v", records)
			}
			if strings.Contains(records[0].Message, "sk-1234567890abcdef") {
				t.Fatalf("persisted agent error leaked secret: %+v", records[0])
			}
			if records[0].Metadata["force_sync"] != tc.wantSync {
				t.Fatalf("expected force_sync=%v, got %+v", tc.wantSync, records[0].Metadata)
			}

			lines := parseJSONLogLines(logBuf.String())
			var sawAgentErr, sawAccessErr bool
			for _, entry := range lines {
				if entry["msg"] == "agent_stream_error" && entry["level"] == "ERROR" {
					sawAgentErr = true
				}
				if entry["msg"] == "http_request" {
					if entry["level"] != "ERROR" {
						t.Fatalf("expected http_request access log elevated to ERROR, got %+v", entry)
					}
					sawAccessErr = true
				}
			}
			if !sawAgentErr || !sawAccessErr {
				t.Fatalf("expected both agent_stream_error and ERROR http_request logs, got:\n%s", logBuf.String())
			}
		})
	}
}

type panicFlushWriter struct {
	gin.ResponseWriter
	panicOnWrite bool
}

func (p *panicFlushWriter) WriteString(s string) (int, error) {
	if p.panicOnWrite && strings.Contains(s, "keep-alive") {
		panic("simulated sse heartbeat writer panic")
	}
	return p.ResponseWriter.WriteString(s)
}

func (p *panicFlushWriter) Write(b []byte) (int, error) {
	if p.panicOnWrite && bytes.Contains(b, []byte("keep-alive")) {
		panic("simulated sse heartbeat writer panic")
	}
	return p.ResponseWriter.Write(b)
}

func TestAISSEHeartbeatSafeGoRecordsPanicViaErrorRecorder(t *testing.T) {
	gin.SetMode(gin.TestMode)
	spy := &handlerSpyRecorder{notify: make(chan struct{}, 1)}

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/ai/chat", nil).WithContext(
		observability.WithRequestID(context.Background(), "req-sse-hb-panic-1"),
	)
	c.Writer = &panicFlushWriter{ResponseWriter: c.Writer, panicOnWrite: true}

	sse := beginSSEWithHeartbeatAndRecorder(c, 10*time.Millisecond, spy)
	defer sse.Close()

	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("expected ai_sse_heartbeat panic to be persisted via ErrorRecorder")
	}

	records := spy.snapshot()
	if len(records) != 1 || records[0].Route != "goroutine/ai_sse_heartbeat" || records[0].RequestID != "req-sse-hb-panic-1" {
		t.Fatalf("unexpected heartbeat panic record: %+v", records)
	}
}

func TestAIInlinePolishSSEError_IncludesRequestIDAndRedactsSecret(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Cleanup(ai.EnableLoopbackForTest())

	logBuf := &handlerSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	secretKey := "sk-polish-supersecret-1234567890"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"polish failed for teacher@school.edu.cn key ` + secretKey + `"}}`))
	}))
	defer upstream.Close()

	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    secretKey,
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client(), ai.RegistryOptions{
		RetryPolicy: &ai.RetryPolicy{MaxRetries: 0},
	})
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	h := NewAIHandler(aiSvc, nil, true)
	spy := &handlerSpyRecorder{}
	h.SetErrorRecorder(spy)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
	r.POST("/api/ai/inline-polish", func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{
			ID:       "usr_teacher_2",
			Role:     "teacher",
			SchoolID: "sch_test_2",
		})
		h.inlinePolish(c)
	})

	payload := `{"stream":true,"provider":"openai","apiKey":"` + secretKey + `","action":"polish","scenario":"announcement","text":"明天上午九点召开家长会"}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/inline-polish", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Request-ID", "req-ai-polish-sse-1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 for SSE stream, got %d body=%s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, "event: error\n") || !strings.Contains(body, `"requestId":"req-ai-polish-sse-1"`) {
		t.Fatalf("expected inlinePolish SSE error event with requestId, got:\n%s", body)
	}
	if w.Header().Get("X-Request-ID") != "req-ai-polish-sse-1" {
		t.Fatalf("expected X-Request-ID header req-ai-polish-sse-1, got %q", w.Header().Get("X-Request-ID"))
	}
	if strings.Contains(body, secretKey) || strings.Contains(body, "teacher@school.edu.cn") {
		t.Fatalf("inlinePolish SSE error payload leaked sensitive info: %s", body)
	}
}
