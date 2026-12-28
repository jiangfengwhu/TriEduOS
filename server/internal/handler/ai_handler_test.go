package handler

import (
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
