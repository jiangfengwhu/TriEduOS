package middleware

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type byokTestSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *byokTestSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	return s.users[rawToken], nil
}

func newTestAuthMiddleware(token string, user *auth.AuthUser) gin.HandlerFunc {
	authenticator := auth.NewAuthenticator("unit-test-secret-for-byok-async", "trieduos_session", &byokTestSessionStore{
		users: map[string]*auth.AuthUser{token: user},
	})
	return authenticator.RequireAuth()
}

func TestAIGovernor_SchoolBYOKExemptionAndCacheInvalidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var schoolBYOKEnabled atomic.Bool
	schoolBYOKEnabled.Store(true)
	var lookupCount atomic.Int32

	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "school-byok",
			Role:            "*",
			DailyTokenLimit: 1000,
			RPMLimit:        50,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyUsed: 5000, // platform daily quota exhausted
	}

	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: provider,
		SchoolBYOKChecker: func(_ context.Context, schoolID string) (bool, error) {
			lookupCount.Add(1)
			return schoolID == "school-byok" && schoolBYOKEnabled.Load(), nil
		},
		SchoolBYOKCacheTTL: 30 * time.Second,
	})

	r := gin.New()
	r.POST("/ai/chat",
		newTestAuthMiddleware("tok-byok", &auth.AuthUser{ID: "u-1", SchoolID: "school-byok", Role: "teacher"}),
		gov.Middleware("ai.chat"),
		func(c *gin.Context) {
			c.JSON(http.StatusOK, gin.H{"ok": true})
		},
	)

	// 1. School BYOK active -> exempt from exhausted platform daily quota (200 OK)
	for range 2 {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", strings.NewReader(`{"messages":[]}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok-byok")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 with school BYOK active, got %d body=%s", w.Code, w.Body.String())
		}
	}
	if lookupCount.Load() != 1 {
		t.Fatalf("expected school BYOK check to be cached (1 lookup), got %d", lookupCount.Load())
	}

	// 2. Disable school BYOK + invalidate cache -> immediately blocked with 429 AI_DAILY_QUOTA_EXCEEDED
	schoolBYOKEnabled.Store(false)
	gov.InvalidateSchoolBYOK("school-byok")

	req := httptest.NewRequest(http.MethodPost, "/ai/chat", strings.NewReader(`{"messages":[]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok-byok")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED after school BYOK disabled & invalidated, got %d body=%s", w.Code, w.Body.String())
	}
}

func TestAIGovernor_LargeMultimodalBodyBYOKDetection(t *testing.T) {
	gin.SetMode(gin.TestMode)

	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "school-mm",
			Role:            "*",
			DailyTokenLimit: 100,
			RPMLimit:        50,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyUsed: 500, // platform daily quota exhausted
	}
	gov := NewAIGovernor(AIGovernanceConfig{QuotaProvider: provider})

	var receivedBodyLen int
	r := gin.New()
	r.POST("/ai/chat",
		newTestAuthMiddleware("tok-mm", &auth.AuthUser{ID: "u-mm", SchoolID: "school-mm", Role: "student"}),
		gov.Middleware("ai.chat"),
		func(c *gin.Context) {
			b, _ := io.ReadAll(c.Request.Body)
			receivedBodyLen = len(b)
			c.JSON(http.StatusOK, gin.H{"ok": true})
		},
	)

	// Build a ~5 MiB base64 imageDataUrl BEFORE apiKey
	largeImage := "data:image/png;base64," + strings.Repeat("A", 5*1024*1024)
	withBYOK := `{"imageDataUrl":"` + largeImage + `","messages":[{"role":"user","content":"看图"}],"apiKey":"sk-mm-byok-key"}`

	req := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewReader([]byte(withBYOK)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok-mm")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 5MB multimodal BYOK request to pass quota check, got %d body=%s", w.Code, w.Body.String())
	}
	if receivedBodyLen != len(withBYOK) {
		t.Fatalf("expected lossless body restoration (%d bytes), got %d bytes", len(withBYOK), receivedBodyLen)
	}

	// Same 5 MiB payload WITHOUT apiKey must be blocked
	withoutBYOK := `{"imageDataUrl":"` + largeImage + `","messages":[{"role":"user","content":"看图"}]}`
	req2 := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewReader([]byte(withoutBYOK)))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Authorization", "Bearer tok-mm")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusTooManyRequests || !strings.Contains(w2.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected 5MB non-BYOK request to be blocked with AI_DAILY_QUOTA_EXCEEDED, got %d body=%s", w2.Code, w2.Body.String())
	}
}

func TestAIGovernor_AsyncConcurrencySlotHandoffAndZeroLeak(t *testing.T) {
	gin.SetMode(gin.TestMode)

	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      100,
		DefaultSchoolRPM:    200,
		DefaultUserConcurr:  1,
		DefaultSchoolConcur: 10,
	})

	var heldRelease func()
	r := gin.New()
	r.POST("/agent/runs",
		newTestAuthMiddleware("tok-async", &auth.AuthUser{ID: "u-async", SchoolID: "s-async", Role: "teacher"}),
		gov.MiddlewareAsync("agent.run"),
		func(c *gin.Context) {
			if c.Query("fail") == "1" {
				// Return early without calling TakeAIGovernorRelease -> slot must be released immediately
				c.JSON(http.StatusBadRequest, gin.H{"error": "bad"})
				return
			}
			heldRelease = TakeAIGovernorRelease(c)
			c.JSON(http.StatusAccepted, gin.H{"status": "queued"})
		},
	)

	// 1. Error path without handoff must NOT leak slot
	reqErr := httptest.NewRequest(http.MethodPost, "/agent/runs?fail=1", strings.NewReader(`{}`))
	reqErr.Header.Set("Content-Type", "application/json")
	reqErr.Header.Set("Authorization", "Bearer tok-async")
	wErr := httptest.NewRecorder()
	r.ServeHTTP(wErr, reqErr)
	if wErr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", wErr.Code)
	}

	// 2. Async request hands off slot and returns 202
	req1 := httptest.NewRequest(http.MethodPost, "/agent/runs", strings.NewReader(`{}`))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("Authorization", "Bearer tok-async")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusAccepted || heldRelease == nil {
		t.Fatalf("expected 202 and non-nil release func, got code=%d", w1.Code)
	}

	// 3. Second concurrent request while background job holds slot must be rejected with 429
	req2 := httptest.NewRequest(http.MethodPost, "/agent/runs", strings.NewReader(`{}`))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Authorization", "Bearer tok-async")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusTooManyRequests || !strings.Contains(w2.Body.String(), "AI_CONCURRENCY_LIMITED") {
		t.Fatalf("expected 429 AI_CONCURRENCY_LIMITED while async slot held, got %d body=%s", w2.Code, w2.Body.String())
	}

	// 4. Release background slot -> subsequent request succeeds
	heldRelease()
	heldRelease() // idempotent double release must not underflow
	req3 := httptest.NewRequest(http.MethodPost, "/agent/runs", strings.NewReader(`{}`))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("Authorization", "Bearer tok-async")
	w3 := httptest.NewRecorder()
	r.ServeHTTP(w3, req3)
	if w3.Code != http.StatusAccepted {
		t.Fatalf("expected 202 after async slot released, got %d body=%s", w3.Code, w3.Body.String())
	}
	if heldRelease != nil {
		heldRelease()
	}
}
