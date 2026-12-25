package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubQuotaProvider struct {
	policy    *repository.AIQuotaPolicy
	dailyUsed int64
	policyErr error
	dailyErr  error
}

func (s *stubQuotaProvider) GetEffectiveQuotaPolicy(_ context.Context, _, _ string) (*repository.AIQuotaPolicy, error) {
	return s.policy, s.policyErr
}

func (s *stubQuotaProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return s.dailyUsed, s.dailyErr
}

type govTestSessionStore struct{}

func (s *govTestSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	// format: "tok:<userID>:<schoolID>:<role>"
	parts := strings.Split(rawToken, ":")
	if len(parts) != 4 || parts[0] != "tok" {
		return nil, nil
	}
	return &auth.AuthUser{
		ID:          parts[1],
		SchoolID:    parts[2],
		Role:        parts[3],
		DisplayName: parts[1],
	}, nil
}

func newGovTestAuth() *auth.Authenticator {
	return auth.NewAuthenticator("gov-test-secret", auth.DefaultSessionCookieName, &govTestSessionStore{})
}

func TestAIGovernorUserAndSchoolRPMLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      2,
		DefaultSchoolRPM:    3,
		DefaultUserConcurr:  4,
		DefaultSchoolConcur: 10,
		RPMWindow:           time.Minute,
	})

	var capturedMeta ai.CallMeta
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		capturedMeta = ai.CallMetaFromContext(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	doReq := func(userID string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"message":"hello"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok:"+userID+":sch_01:teacher")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// User 1: 2 requests allowed, 3rd hits user RPM limit
	if w := doReq("u1"); w.Code != http.StatusOK {
		t.Fatalf("expected 200 on req 1, got %d body=%s", w.Code, w.Body.String())
	}
	if capturedMeta.SchoolID != "sch_01" || capturedMeta.UserID != "u1" || capturedMeta.Endpoint != "ai.chat" {
		t.Fatalf("expected CallMeta injected by middleware, got %+v", capturedMeta)
	}
	if w := doReq("u1"); w.Code != http.StatusOK {
		t.Fatalf("expected 200 on req 2, got %d", w.Code)
	}
	w3 := doReq("u1")
	if w3.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on user RPM exceeded, got %d", w3.Code)
	}
	if w3.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429")
	}
	if !strings.Contains(w3.Body.String(), "AI_RPM_LIMITED") {
		t.Fatalf("expected AI_RPM_LIMITED error code, got %s", w3.Body.String())
	}

	// User 2 in same school: 1st request brings school total to 3 (allowed), 2nd hits school RPM limit
	if w := doReq("u2"); w.Code != http.StatusOK {
		t.Fatalf("expected 200 for u2 first req, got %d body=%s", w.Code, w.Body.String())
	}
	wSchool := doReq("u2")
	if wSchool.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on school RPM exceeded, got %d", wSchool.Code)
	}
	if !strings.Contains(wSchool.Body.String(), "AI_SCHOOL_RPM_LIMITED") {
		t.Fatalf("expected AI_SCHOOL_RPM_LIMITED error code, got %s", wSchool.Body.String())
	}
}

func TestAIGovernorConcurrencySemaphore(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      20,
		DefaultSchoolRPM:    50,
		DefaultUserConcurr:  1,
		DefaultSchoolConcur: 5,
	})

	entered := make(chan struct{})
	release := make(chan struct{})

	r := gin.New()
	r.POST("/ai/stream", authenticator.RequireAuth(), gov.Middleware("ai.chat.stream"), func(c *gin.Context) {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-release
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	var wg sync.WaitGroup
	wg.Add(1)
	var firstCode int
	go func() {
		defer wg.Done()
		req := httptest.NewRequest(http.MethodPost, "/ai/stream", bytes.NewBufferString(`{"message":"slow"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok:u_conc:sch_01:student")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		firstCode = w.Code
	}()

	<-entered

	// Second concurrent request for same user must be rejected with 429
	req2 := httptest.NewRequest(http.MethodPost, "/ai/stream", bytes.NewBufferString(`{"message":"second"}`))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Authorization", "Bearer tok:u_conc:sch_01:student")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on user concurrency limit, got %d body=%s", w2.Code, w2.Body.String())
	}
	if w2.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on concurrency 429")
	}

	close(release)
	wg.Wait()
	if firstCode != http.StatusOK {
		t.Fatalf("expected first request to succeed with 200, got %d", firstCode)
	}

	// After release, a new request must succeed
	req3 := httptest.NewRequest(http.MethodPost, "/ai/stream", bytes.NewBufferString(`{"message":"after"}`))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("Authorization", "Bearer tok:u_conc:sch_01:student")
	w3 := httptest.NewRecorder()
	r.ServeHTTP(w3, req3)
	if w3.Code != http.StatusOK {
		t.Fatalf("expected 200 after concurrency slot released, got %d body=%s", w3.Code, w3.Body.String())
	}
}

func TestAIGovernorDailyPlatformTokenQuotaAndBYOKExemption(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_01",
			Role:            "student",
			DailyTokenLimit: 10000,
			RPMLimit:        2,
			MaxConcurrent:   2,
			Enabled:         true,
		},
		dailyUsed: 10500, // exhausted!
	}

	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: provider,
	})

	var receivedBody string
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		raw, _ := io.ReadAll(c.Request.Body)
		receivedBody = string(raw)
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 1. Platform key request (no apiKey) -> blocked by daily token quota with 429 + Retry-After
	reqPlatform := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"provider":"openai","message":"hello"}`))
	reqPlatform.Header.Set("Content-Type", "application/json")
	reqPlatform.Header.Set("Authorization", "Bearer tok:stu_01:sch_01:student")
	wPlatform := httptest.NewRecorder()
	r.ServeHTTP(wPlatform, reqPlatform)
	if wPlatform.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when daily platform token quota exhausted, got %d body=%s", wPlatform.Code, wPlatform.Body.String())
	}
	if wPlatform.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on daily quota 429")
	}
	if !strings.Contains(wPlatform.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected AI_DAILY_QUOTA_EXCEEDED, got %s", wPlatform.Body.String())
	}

	// 2. BYOK request (non-empty apiKey) -> exempt from daily platform token quota, succeeds, and body is preserved intact!
	byokPayload := `{"provider":"openai","apiKey":"sk-byok-user-key","message":"still works"}`
	reqBYOK1 := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(byokPayload))
	reqBYOK1.Header.Set("Content-Type", "application/json")
	reqBYOK1.Header.Set("Authorization", "Bearer tok:stu_01:sch_01:student")
	wBYOK1 := httptest.NewRecorder()
	r.ServeHTTP(wBYOK1, reqBYOK1)
	if wBYOK1.Code != http.StatusOK {
		t.Fatalf("expected BYOK request to bypass daily token quota and return 200, got %d body=%s", wBYOK1.Code, wBYOK1.Body.String())
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(receivedBody), &parsed); err != nil || parsed["message"] != "still works" {
		t.Fatalf("expected request body to remain intact after BYOK peek, got %q", receivedBody)
	}

	// 3. BYOK request is STILL subject to RPM limit (policy.RPMLimit = 2; reqPlatform + reqBYOK1 already consumed 2)
	reqBYOK2 := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(byokPayload))
	reqBYOK2.Header.Set("Content-Type", "application/json")
	reqBYOK2.Header.Set("Authorization", "Bearer tok:stu_01:sch_01:student")
	wBYOK2 := httptest.NewRecorder()
	r.ServeHTTP(wBYOK2, reqBYOK2)
	if wBYOK2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected BYOK request to still respect RPM limit (429), got %d body=%s", wBYOK2.Code, wBYOK2.Body.String())
	}
	if !strings.Contains(wBYOK2.Body.String(), "AI_RPM_LIMITED") {
		t.Fatalf("expected AI_RPM_LIMITED for BYOK over RPM, got %s", wBYOK2.Body.String())
	}
}
