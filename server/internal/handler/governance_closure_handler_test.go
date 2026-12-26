package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type exhaustedQuotaProvider struct{}

func (exhaustedQuotaProvider) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	return &repository.AIQuotaPolicy{
		SchoolID:        schoolID,
		Role:            "*",
		DailyTokenLimit: 100,
		RPMLimit:        50,
		MaxConcurrent:   4,
		Enabled:         true,
	}, nil
}

func (exhaustedQuotaProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return 500, nil
}

type govClosureSessionStore struct {
	user *auth.AuthUser
}

func (s *govClosureSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	if rawToken == "student-token" {
		return s.user, nil
	}
	return nil, nil
}

func TestGovernanceClosure_MistakeSubmitAndAgentActionsBlockedWhenQuotaExhausted(t *testing.T) {
	gin.SetMode(gin.TestMode)

	sessionStore := &govClosureSessionStore{
		user: &auth.AuthUser{
			ID:       "stu-gov-1",
			SchoolID: "school-gov-1",
			Role:     "student",
		},
	}
	authenticator := auth.NewAuthenticator("test-secret-for-governance-closure", "trieduos_session", sessionStore)
	gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: exhaustedQuotaProvider{},
	})

	mistakeHandler := NewMistakeHandler(nil, authenticator, false)
	mistakeHandler.SetGovernor(gov)

	agentHandler := NewAgentHandler(nil, authenticator, false)
	agentHandler.SetGovernor(gov)

	engine := gin.New()
	api := engine.Group("/api")
	mistakeHandler.RegisterRoutes(api)
	agentHandler.RegisterRoutes(api)

	stuToken := "student-token"

	paths := []string{
		"/api/student/practice/sess-1/submit",
		"/api/agent/sessions/sess-1/actions/invoke",
		"/api/agent/actions/act-1/confirm",
	}

	for _, path := range paths {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+stuToken)
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Fatalf("POST %s expected 429 AI_DAILY_QUOTA_EXCEEDED, got status=%d body=%s", path, w.Code, w.Body.String())
		}
	}
}
