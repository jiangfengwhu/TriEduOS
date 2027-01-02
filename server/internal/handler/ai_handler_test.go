package handler

import (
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
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestSSEWriter_HeartbeatMonotonicIDsAndCleanClose(t *testing.T) {
	gin.SetMode(gin.TestMode)

	prevInterval := sseHeartbeatInterval
	sseHeartbeatInterval = 20 * time.Millisecond
	defer func() { sseHeartbeatInterval = prevInterval }()

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/ai/chat", nil)

	sse := beginSSE(c)

	// Concurrently emit events while heartbeats are ticking to verify race-safety
	var wg sync.WaitGroup
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			sse.send("delta", gin.H{"idx": idx})
		}(i)
	}
	time.Sleep(55 * time.Millisecond)
	wg.Wait()
	sse.Close()

	// Calling Close again must be idempotent and sending after Close must be a no-op
	sse.Close()
	sse.send("delta", gin.H{"afterClose": true})

	body := rec.Body.String()
	if !strings.Contains(body, ": keep-alive\n\n") {
		t.Fatalf("expected SSE keep-alive heartbeat comment, got:\n%s", body)
	}
	for _, idLine := range []string{"id: 1\n", "id: 2\n", "id: 3\n", "id: 4\n"} {
		if !strings.Contains(body, idLine) {
			t.Fatalf("expected monotonic event %q in SSE stream, got:\n%s", idLine, body)
		}
	}
	if strings.Contains(body, "afterClose") {
		t.Fatalf("expected writes after Close() to be ignored, got:\n%s", body)
	}
}

func TestResolveSSEStreamError_PreservesStandardCodesAndSanitizesSecrets(t *testing.T) {
	secret := "sk-live-secret-key-99999"

	cases := []struct {
		name     string
		err      error
		wantCode string
	}{
		{
			name:     "direct ErrBYOKRequired",
			err:      ai.ErrBYOKRequired,
			wantCode: "BYOK_REQUIRED",
		},
		{
			name:     "AppError BYOK_REQUIRED",
			err:      apierror.Forbidden("BYOK_REQUIRED", "请填写个人 API Key: "+secret),
			wantCode: "BYOK_REQUIRED",
		},
		{
			name:     "AppError EXAM_LOCKED",
			err:      apierror.Forbidden("EXAM_LOCKED", "测验进行中，AI 已锁定"),
			wantCode: "EXAM_LOCKED",
		},
		{
			name:     "AppError EXAM_IN_PROGRESS_AI_LOCKED",
			err:      apierror.Forbidden(service.ErrCodeExamInProgressAILocked, "限时测验进行中，AI 助手已锁定"),
			wantCode: service.ErrCodeExamInProgressAILocked,
		},
		{
			name:     "AppError QUOTA_EXCEEDED",
			err:      apierror.TooManyRequests("QUOTA_EXCEEDED", "今日平台配额已用尽"),
			wantCode: "QUOTA_EXCEEDED",
		},
		{
			name:     "AppError AI_DAILY_QUOTA_EXCEEDED",
			err:      apierror.TooManyRequests(ai.ErrCodeBYOKRequired, "今日学校 AI Token 配额已用尽"),
			wantCode: ai.ErrCodeBYOKRequired,
		},
		{
			name:     "plain error containing EXAM_LOCKED",
			err:      errors.New("EXAM_LOCKED: timed quiz active"),
			wantCode: "EXAM_LOCKED",
		},
		{
			name:     "plain error containing QUOTA_EXCEEDED",
			err:      errors.New("QUOTA_EXCEEDED: daily budget reached"),
			wantCode: "QUOTA_EXCEEDED",
		},
		{
			name:     "unknown upstream error defaults to AI_ERROR",
			err:      errors.New("upstream 502 with key " + secret),
			wantCode: "AI_ERROR",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotCode, gotMsg := resolveSSEStreamError(tc.err, secret)
			if gotCode != tc.wantCode {
				t.Fatalf("resolveSSEStreamError(%v) code = %q, want %q", tc.err, gotCode, tc.wantCode)
			}
			if strings.Contains(gotMsg, secret) {
				t.Fatalf("resolveSSEStreamError leaked secret in message: %q", gotMsg)
			}
			if strings.TrimSpace(gotMsg) == "" {
				t.Fatalf("expected non-empty error message for %s", tc.name)
			}
		})
	}
}

func TestAIChatSSEStream_RequireBYOKWithoutKeyEmitsStructuredQuotaError(t *testing.T) {
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-should-not-be-used",
		OpenAIBaseURL:   "https://api.openai.com/v1",
		OpenAIModel:     "gpt-4o-mini",
	}, nil, ai.RegistryOptions{
		RetryPolicy: &ai.RetryPolicy{MaxRetries: 0},
	})
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	h := NewAIHandler(aiSvc, nil, false)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware())
	r.POST("/api/ai/chat", func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{
			ID:       "usr_student_byok_sse",
			Role:     "student",
			SchoolID: "sch_test_1",
		})
		// Simulate AI governance middleware marking the request as requiring a caller BYOK key
		c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
		h.chat(c)
	})

	payload := `{"stream":true,"provider":"openai","role":"student","locale":"zh-CN","agentContext":{"role":"student","activeTab":"assignments","tabLabel":"作业本"},"messages":[{"role":"user","content":"帮我讲解二次函数"}]}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Request-ID", "req-byok-sse-01")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 SSE stream response, got %d body=%s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, "event: error\n") {
		t.Fatalf("expected SSE event: error frame, got:\n%s", body)
	}
	if !strings.Contains(body, `"code":"AI_DAILY_QUOTA_EXCEEDED"`) {
		t.Fatalf("expected structured error code AI_DAILY_QUOTA_EXCEEDED instead of AI_ERROR, got:\n%s", body)
	}
	if !strings.Contains(body, `"requestId":"req-byok-sse-01"`) {
		t.Fatalf("expected requestId in SSE error payload, got:\n%s", body)
	}
}

func extractSSEErrorRawMap(t *testing.T, body string) map[string]any {
	t.Helper()
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		if strings.TrimSpace(line) == "event: error" && i+1 < len(lines) {
			dataLine := strings.TrimSpace(lines[i+1])
			if payload, ok := strings.CutPrefix(dataLine, "data:"); ok {
				var envelope struct {
					Error map[string]any `json:"error"`
				}
				if err := json.Unmarshal([]byte(strings.TrimSpace(payload)), &envelope); err != nil {
					t.Fatalf("failed to unmarshal SSE error payload %q: %v", payload, err)
				}
				return envelope.Error
			}
		}
	}
	t.Fatalf("expected SSE event: error in body:\n%s", body)
	return nil
}

func TestSendTutorMessageSSE_InterruptedPartialSavedFlagAndMetadata(t *testing.T) {
	gin.SetMode(gin.TestMode)

	secretKey := "sk-tutor-partial-secret-12345"

	cases := []struct {
		name             string
		streamErr        error
		wantPartialSaved bool
	}{
		{
			name: "interrupted with partialSaved true",
			streamErr: &service.TutorStreamInterruptedError{
				Err:          errors.New("upstream stream interrupted using " + secretKey),
				PartialSaved: true,
			},
			wantPartialSaved: true,
		},
		{
			name: "interrupted with partialSaved false omits payload field",
			streamErr: &service.TutorStreamInterruptedError{
				Err:          errors.New("upstream stream interrupted before save"),
				PartialSaved: false,
			},
			wantPartialSaved: false,
		},
		{
			name:             "non-interrupted error records partial_saved false and omits payload field",
			streamErr:        errors.New("plain upstream timeout"),
			wantPartialSaved: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			logBuf := &handlerSyncBuffer{}
			observability.InitLogger("production", "info", logBuf)

			h := NewAIHandler(nil, nil, false)
			h.tutorStreamer = &stubTutorStreamer{streamErr: tc.streamErr}
			spy := &handlerSpyRecorder{}
			h.SetErrorRecorder(spy)

			r := gin.New()
			r.Use(observability.RequestIDMiddleware(), observability.AccessLogMiddleware())
			r.POST("/api/student/tutor/sessions/:id/messages", func(c *gin.Context) {
				c.Set(auth.ContextUserKey, &auth.AuthUser{
					ID:       "usr_student_partial",
					Role:     "student",
					SchoolID: "sch_tutor_1",
				})
				h.sendTutorMessage(c)
			})

			reqID := "req-tutor-partial-test"
			payload := `{"stream":true,"provider":"openai","model":"gpt-4o-mini","apiKey":"` + secretKey + `","content":"帮我推导这道题"}`
			req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/tut_1/messages", strings.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "text/event-stream")
			req.Header.Set("X-Request-ID", reqID)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			if w.Code != http.StatusOK {
				t.Fatalf("expected HTTP 200 SSE stream response, got %d body=%s", w.Code, w.Body.String())
			}
			body := w.Body.String()
			if strings.Contains(body, secretKey) {
				t.Fatalf("SSE error payload leaked secret key: %s", body)
			}

			errObj := extractSSEErrorRawMap(t, body)
			if errObj["code"] != "AI_ERROR" || errObj["requestId"] != reqID {
				t.Fatalf("unexpected SSE error envelope fields: %+v", errObj)
			}
			rawPartial, hasPartialKey := errObj["partialSaved"]
			if tc.wantPartialSaved {
				if !hasPartialKey || rawPartial != true {
					t.Fatalf("expected SSE error payload partialSaved=true, got %+v", errObj)
				}
			} else {
				if hasPartialKey {
					t.Fatalf("expected SSE error payload to omit partialSaved when false, got %+v", errObj)
				}
			}

			recs := spy.snapshot()
			if len(recs) != 1 {
				t.Fatalf("expected 1 persisted backend error record, got %d", len(recs))
			}
			if got, ok := recs[0].Metadata["partial_saved"].(bool); !ok || got != tc.wantPartialSaved {
				t.Fatalf("expected record metadata partial_saved=%v, got %+v", tc.wantPartialSaved, recs[0].Metadata)
			}
			if recs[0].Metadata["provider"] != "openai" || recs[0].Metadata["model"] != "gpt-4o-mini" {
				t.Fatalf("unexpected provider/model metadata: %+v", recs[0].Metadata)
			}

			logLines := parseJSONLogLines(logBuf.String())
			sawTutorLog := false
			for _, entry := range logLines {
				if entry["msg"] == "ai_tutor_stream_error" && entry["level"] == "ERROR" {
					sawTutorLog = true
				}
			}
			if !sawTutorLog {
				t.Fatalf("expected ai_tutor_stream_error ERROR log entry, got:\n%s", logBuf.String())
			}
		})
	}
}

func TestServeAIStreamOrJSON_NonStreamingStatusAndObservabilityHeaders(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("non-streaming 201 created with degraded observability headers", func(t *testing.T) {
		h := NewAIHandler(nil, nil, false)
		r := gin.New()
		r.POST("/api/student/tutor/sessions/:id/messages", func(c *gin.Context) {
			serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[service.SendTutorMessageResponse]{
				stream:        false,
				successStatus: http.StatusCreated,
				syncFn: func(_ context.Context) (service.SendTutorMessageResponse, error) {
					return service.SendTutorMessageResponse{
						ScaffoldStage: "hint",
						Provider:      ai.ProviderOpenAI,
						Model:         "gpt-4o-mini",
						UsedFallback:  true,
					}, nil
				},
				observabilityFn: func(resp service.SendTutorMessageResponse) (string, string, bool) {
					return string(resp.Provider), resp.Model, resp.UsedFallback
				},
			})
		})

		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/tut_201/messages", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusCreated {
			t.Fatalf("expected HTTP 201 Created, got %d body=%s", w.Code, w.Body.String())
		}
		if got := w.Header().Get("X-AI-Degraded"); got != "true" {
			t.Fatalf("expected X-AI-Degraded=true, got %q", got)
		}
		if got := w.Header().Get("X-AI-Provider"); got != "openai" {
			t.Fatalf("expected X-AI-Provider=openai, got %q", got)
		}
		if got := w.Header().Get("X-AI-Model"); got != "gpt-4o-mini" {
			t.Fatalf("expected X-AI-Model=gpt-4o-mini, got %q", got)
		}
		var resp service.SendTutorMessageResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to decode 201 JSON response: %v", err)
		}
		if resp.ScaffoldStage != "hint" || resp.Provider != ai.ProviderOpenAI || resp.Model != "gpt-4o-mini" || !resp.UsedFallback {
			t.Fatalf("unexpected 201 response payload: %+v", resp)
		}
	})

	t.Run("non-streaming 200 ok with non-degraded observability headers", func(t *testing.T) {
		h := NewAIHandler(nil, nil, false)
		r := gin.New()
		r.POST("/api/ai/chat", func(c *gin.Context) {
			serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[ai.ChatResponse]{
				stream:        false,
				successStatus: http.StatusOK,
				syncFn: func(_ context.Context) (ai.ChatResponse, error) {
					return ai.ChatResponse{
						Provider:     ai.ProviderID("deepseek"),
						Model:        "deepseek-chat",
						UsedFallback: false,
						Reply:        "你好",
					}, nil
				},
				observabilityFn: func(resp ai.ChatResponse) (string, string, bool) {
					return string(resp.Provider), resp.Model, resp.UsedFallback
				},
			})
		})

		req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected HTTP 200 OK, got %d body=%s", w.Code, w.Body.String())
		}
		if got := w.Header().Get("X-AI-Degraded"); got != "false" {
			t.Fatalf("expected X-AI-Degraded=false, got %q", got)
		}
		if got := w.Header().Get("X-AI-Provider"); got != "deepseek" {
			t.Fatalf("expected X-AI-Provider=deepseek, got %q", got)
		}
		if got := w.Header().Get("X-AI-Model"); got != "deepseek-chat" {
			t.Fatalf("expected X-AI-Model=deepseek-chat, got %q", got)
		}
	})

	t.Run("non-streaming security error maps status without observability headers", func(t *testing.T) {
		h := NewAIHandler(nil, nil, false)
		r := gin.New()
		r.POST("/api/student/tutor/sessions/:id/messages", func(c *gin.Context) {
			serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[service.SendTutorMessageResponse]{
				stream:        false,
				successStatus: http.StatusCreated,
				syncFn: func(_ context.Context) (service.SendTutorMessageResponse, error) {
					return service.SendTutorMessageResponse{}, ai.ErrBYOKRequired
				},
				observabilityFn: func(resp service.SendTutorMessageResponse) (string, string, bool) {
					return string(resp.Provider), resp.Model, resp.UsedFallback
				},
			})
		})

		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/tut_err/messages", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests {
			t.Fatalf("expected HTTP 429 for BYOK required error, got %d body=%s", w.Code, w.Body.String())
		}
		if !strings.Contains(w.Body.String(), ai.ErrCodeBYOKRequired) {
			t.Fatalf("expected error code %s in body, got %s", ai.ErrCodeBYOKRequired, w.Body.String())
		}
		if w.Header().Get("X-AI-Degraded") != "" || w.Header().Get("X-AI-Provider") != "" || w.Header().Get("X-AI-Model") != "" {
			t.Fatalf("expected no observability headers on error, got degraded=%q provider=%q model=%q",
				w.Header().Get("X-AI-Degraded"), w.Header().Get("X-AI-Provider"), w.Header().Get("X-AI-Model"))
		}
	})

	t.Run("streaming success emits delta and done events", func(t *testing.T) {
		h := NewAIHandler(nil, nil, false)
		r := gin.New()
		r.POST("/api/student/tutor/sessions/:id/messages", func(c *gin.Context) {
			serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[service.SendTutorMessageResponse]{
				stream:        true,
				successStatus: http.StatusCreated,
				streamFn: func(_ context.Context, onDelta ai.DeltaCallback) (service.SendTutorMessageResponse, error) {
					onDelta("第一步")
					onDelta("第二步")
					return service.SendTutorMessageResponse{
						ScaffoldStage: "guide",
						Provider:      ai.ProviderOpenAI,
						Model:         "gpt-4o-mini",
					}, nil
				},
			})
		})

		req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/tut_stream_ok/messages", nil)
		req.Header.Set("Accept", "text/event-stream")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected HTTP 200 SSE response, got %d body=%s", w.Code, w.Body.String())
		}
		body := w.Body.String()
		if !strings.Contains(body, "event: delta\ndata: {\"delta\":\"第一步\"}\n\n") {
			t.Fatalf("expected first delta frame, got:\n%s", body)
		}
		if !strings.Contains(body, "event: delta\ndata: {\"delta\":\"第二步\"}\n\n") {
			t.Fatalf("expected second delta frame, got:\n%s", body)
		}
		if !strings.Contains(body, "event: done\n") || !strings.Contains(body, `"scaffoldStage":"guide"`) {
			t.Fatalf("expected done frame with response payload, got:\n%s", body)
		}
	})
}
