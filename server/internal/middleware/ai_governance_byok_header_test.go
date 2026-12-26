package middleware

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubBYOKHeaderQuotaProvider struct {
	policy     *repository.AIQuotaPolicy
	usedTokens int64
}

func (s *stubBYOKHeaderQuotaProvider) GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	return s.policy, nil
}

func (s *stubBYOKHeaderQuotaProvider) GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error) {
	return s.usedTokens, nil
}

func TestAIGovernor_BYOKHeaderExemptsLargePayloadAndMarksRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_1",
				Role:            "student",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 2000, // Quota exhausted
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("authUser", &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"})
		c.Next()
	})
	r.POST("/api/ai/chat", gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// Large payload (> 256 KiB) with X-AI-BYOK: 1 header bypasses daily quota and sets RequireBYOK.
	largeBody := `{"content":"` + strings.Repeat("A", 300*1024) + `","apiKey":"sk-personal-key"}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(largeBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(HeaderAIBYOK, "1")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with X-AI-BYOK header, got %d %s", rec.Code, rec.Body.String())
	}
	if !seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be true when bypassing quota via X-AI-BYOK header")
	}
}

func TestAIGovernor_BodyAPIKeyExemptsAndMarksRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_1",
				Role:            "student",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 2000, // Quota exhausted
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(`{"content":"hi","apiKey":"sk-personal-key"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok:stu_1:sch_1:student")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid body apiKey, got %d %s", rec.Code, rec.Body.String())
	}
	if !seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be true when bypassing quota via body apiKey")
	}
}

func TestAIGovernor_SchoolBYOKDoesNotMarkRequireBYOK(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_byok",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 5000, // Quota exhausted
		},
		SchoolBYOKChecker: func(_ context.Context, schoolID string) (bool, error) {
			return schoolID == "sch_byok", nil
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	cases := []struct {
		name   string
		body   string
		header string
	}{
		{name: "plain_body", body: `{"content":"hello"}`},
		{name: "with_byok_header", body: `{"content":"hello"}`, header: "1"},
		{name: "with_body_apikey", body: `{"content":"hello","apiKey":"sk-user"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			seenRequireBYOK = true
			req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(tc.body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer tok:tch_1:sch_byok:teacher")
			if tc.header != "" {
				req.Header.Set(HeaderAIBYOK, tc.header)
			}
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 with school BYOK active, got %d %s", rec.Code, rec.Body.String())
			}
			if seenRequireBYOK {
				t.Fatalf("expected ai.IsRequireBYOK(ctx) to be false when school BYOK is active")
			}
		})
	}
}

func TestAIGovernor_AgentActionConfirmDisablesRequestLevelBYOKExemption(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	var schoolBYOK bool
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubBYOKHeaderQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_confirm",
				Role:            "teacher",
				DailyTokenLimit: 1000,
				Enabled:         true,
			},
			usedTokens: 5000, // Quota exhausted
		},
		SchoolBYOKChecker: func(_ context.Context, schoolID string) (bool, error) {
			return schoolID == "sch_confirm" && schoolBYOK, nil
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/api/agent/actions/:actionId/confirm", authenticator.RequireAuth(), gov.MiddlewareAsync("agent.action.confirm"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 1. Request-body apiKey must NOT exempt agent.action.confirm from exhausted daily quota.
	reqBodyBYOK := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"apiKey":"sk-spoof","idempotencyKey":"k1"}`))
	reqBodyBYOK.Header.Set("Content-Type", "application/json")
	reqBodyBYOK.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	recBodyBYOK := httptest.NewRecorder()
	r.ServeHTTP(recBodyBYOK, reqBodyBYOK)
	if recBodyBYOK.Code != http.StatusTooManyRequests || !strings.Contains(recBodyBYOK.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for agent.action.confirm with body apiKey, got %d %s", recBodyBYOK.Code, recBodyBYOK.Body.String())
	}

	// 2. X-AI-BYOK header must NOT exempt agent.action.confirm from exhausted daily quota.
	reqHeaderBYOK := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"idempotencyKey":"k2"}`))
	reqHeaderBYOK.Header.Set("Content-Type", "application/json")
	reqHeaderBYOK.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	reqHeaderBYOK.Header.Set(HeaderAIBYOK, "1")
	recHeaderBYOK := httptest.NewRecorder()
	r.ServeHTTP(recHeaderBYOK, reqHeaderBYOK)
	if recHeaderBYOK.Code != http.StatusTooManyRequests || !strings.Contains(recHeaderBYOK.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for agent.action.confirm with X-AI-BYOK header, got %d %s", recHeaderBYOK.Code, recHeaderBYOK.Body.String())
	}

	// 3. School-level BYOK MUST still exempt agent.action.confirm without setting RequireBYOK.
	schoolBYOK = true
	gov.InvalidateSchoolBYOK("sch_confirm")
	seenRequireBYOK = true
	reqSchool := httptest.NewRequest(http.MethodPost, "/api/agent/actions/act_1/confirm", bytes.NewBufferString(`{"idempotencyKey":"k3"}`))
	reqSchool.Header.Set("Content-Type", "application/json")
	reqSchool.Header.Set("Authorization", "Bearer tok:tch_1:sch_confirm:teacher")
	recSchool := httptest.NewRecorder()
	r.ServeHTTP(recSchool, reqSchool)
	if recSchool.Code != http.StatusOK {
		t.Fatalf("expected 200 for agent.action.confirm with school BYOK active, got %d %s", recSchool.Code, recSchool.Body.String())
	}
	if seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) to be false for school BYOK on agent.action.confirm")
	}
}
