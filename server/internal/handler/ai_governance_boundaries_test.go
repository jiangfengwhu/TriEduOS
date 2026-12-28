package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubSchoolTestSettingsStore struct{}

func (stubSchoolTestSettingsStore) GetBySchoolID(_ context.Context, _ string) (*repository.SchoolAISettingsRecord, error) {
	return nil, nil
}
func (stubSchoolTestSettingsStore) Upsert(_ context.Context, rec repository.SchoolAISettingsRecord) (*repository.SchoolAISettingsRecord, error) {
	return &rec, nil
}
func (stubSchoolTestSettingsStore) DeleteBySchoolID(_ context.Context, _ string) error { return nil }
func (stubSchoolTestSettingsStore) UpdateTestStatus(_ context.Context, _, _ string, _ time.Time) error {
	return nil
}
func (stubSchoolTestSettingsStore) HasAnyEnabled(_ context.Context) (bool, string, string, error) {
	return false, "", "", nil
}

type exhaustedQuotaStub struct {
	limit int64
	used  int64
}

func (s *exhaustedQuotaStub) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	return &repository.AIQuotaPolicy{
		ID:              "pol_exhausted",
		SchoolID:        schoolID,
		Role:            "*",
		DailyTokenLimit: s.limit,
		RPMLimit:        30,
		MaxConcurrent:   4,
		Enabled:         true,
	}, nil
}

func (s *exhaustedQuotaStub) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return s.used, nil
}

func TestSchoolAISettingsTest_GovernedAndForbidsEmptyKeyPlatformFallback(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var platformCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		platformCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "gpt-4o-mini",
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": "OK"}}},
		})
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-platform-secret-should-never-be-used",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())
	schoolSvc := service.NewSchoolAISettingsService(stubSchoolTestSettingsStore{}, ai.NewSecretCipher("master", "jwt"), reg, false)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})

	// 1. 配额耗尽且不带 BYOK 时，POST /api/school/ai-settings/test 必须命中 governMiddleware 返回 429
	govExhausted := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: &exhaustedQuotaStub{limit: 1000, used: 1000},
	})
	h1 := NewAIHandler(aiSvc, authenticator, false)
	h1.SetSchoolSettingsService(schoolSvc)
	h1.SetGovernor(govExhausted)
	r1 := gin.New()
	h1.RegisterRoutes(r1.Group("/api"))

	adminToken := signTestRoleToken(t, "adm-gov-1", "admin")
	rec429 := doAISecurityRequest(r1, http.MethodPost, "/api/school/ai-settings/test", map[string]any{
		"provider": "openai",
		"apiKey":   "",
	}, adminToken)
	if rec429.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 from governMiddleware on /api/school/ai-settings/test, got %d body=%s", rec429.Code, rec429.Body.String())
	}
	if platformCalls.Load() != 0 {
		t.Fatalf("expected 0 platform upstream calls when blocked by governor, got %d", platformCalls.Load())
	}

	// 2. 配额充足但学校无密钥且提交空 apiKey 时，TestSchoolSettings 必须返回 400 禁止回退平台默认密钥
	govOpen := middleware.NewAIGovernor(middleware.AIGovernanceConfig{})
	h2 := NewAIHandler(aiSvc, authenticator, false)
	h2.SetSchoolSettingsService(schoolSvc)
	h2.SetGovernor(govOpen)
	r2 := gin.New()
	h2.RegisterRoutes(r2.Group("/api"))

	rec400 := doAISecurityRequest(r2, http.MethodPost, "/api/school/ai-settings/test", map[string]any{
		"provider": "openai",
		"apiKey":   "",
	}, adminToken)
	if rec400.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 SCHOOL_AI_API_KEY_REQUIRED for empty apiKey without stored school key, got %d body=%s", rec400.Code, rec400.Body.String())
	}
	if code := decodeAIErrorCode(t, rec400); code != "SCHOOL_AI_API_KEY_REQUIRED" {
		t.Fatalf("expected SCHOOL_AI_API_KEY_REQUIRED, got %q", code)
	}
	if platformCalls.Load() != 0 {
		t.Fatalf("expected 0 platform upstream calls when empty apiKey rejected, got %d", platformCalls.Load())
	}
}

func TestWorkflowTrigger_DisablesRequestBYOKHeaderBypass(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
	gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: &exhaustedQuotaStub{limit: 1000, used: 1500},
	})

	var handlerInvoked atomic.Int32
	r := gin.New()
	r.POST(
		"/api/agent/workflows/:workflowId/trigger",
		authenticator.RequireAuth("teacher", "admin"),
		gov.MiddlewareAsync(agent.AgentRunEndpointWorkflowManual),
		func(c *gin.Context) {
			handlerInvoked.Add(1)
			c.JSON(http.StatusOK, gin.H{"ok": true})
		},
	)

	teacherToken := signTestRoleToken(t, "tch-wf-1", "teacher")
	req := httptest.NewRequest(http.MethodPost, "/api/agent/workflows/agwf_1/trigger", bytes.NewBufferString(`{"apiKey":"sk-spoof-byok"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+teacherToken)
	req.Header.Set(middleware.HeaderAIBYOK, "1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 for workflow trigger with X-AI-BYOK when quota exhausted, got %d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected AI_DAILY_QUOTA_EXCEEDED, got %s", w.Body.String())
	}
	if handlerInvoked.Load() != 0 {
		t.Fatalf("expected workflow trigger handler NOT to run when quota exhausted, invoked=%d", handlerInvoked.Load())
	}
}

func TestAuthDemoRoute_EnforcesLoginRateLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &aiSecurityStubSessionStore{})
	h := NewAuthHandler(nil, authenticator, true, nil, "http://localhost:8787", nil)
	h.SetDemoLoginEnabled(false) // 禁用演示登录时仍应先经过 rl.Login 限流

	r := gin.New()
	h.RegisterRoutes(r.Group("/api"))

	// 默认 rl.Login IP 限流为 60 次/15 分钟；连续发送 61 次请求后第 61 次应命中 429 RATE_LIMITED
	hit429 := false
	for i := 0; i < 65; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/demo", bytes.NewBufferString(`{"role":"teacher"}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "198.51.100.42:12345"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			hit429 = true
			break
		}
	}
	if !hit429 {
		t.Fatalf("expected POST /api/auth/demo to enforce rl.Login rate limit and return 429")
	}
}
