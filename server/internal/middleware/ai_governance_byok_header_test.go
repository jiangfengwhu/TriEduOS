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
