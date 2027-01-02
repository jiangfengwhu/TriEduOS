package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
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
	return auth.NewAuthenticator(auth.DefaultSessionCookieName, &govTestSessionStore{})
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

	// 3. 被日配额拒绝的 reqPlatform 不再空耗 RPM，因此第 2 次 BYOK 请求仍可放行（已消耗 2/2 RPM），第 3 次触发 AI_RPM_LIMITED。
	reqBYOK2 := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(byokPayload))
	reqBYOK2.Header.Set("Content-Type", "application/json")
	reqBYOK2.Header.Set("Authorization", "Bearer tok:stu_01:sch_01:student")
	wBYOK2 := httptest.NewRecorder()
	r.ServeHTTP(wBYOK2, reqBYOK2)
	if wBYOK2.Code != http.StatusOK {
		t.Fatalf("expected 2nd BYOK request to succeed because quota-rejected reqPlatform must not consume RPM, got %d body=%s", wBYOK2.Code, wBYOK2.Body.String())
	}

	reqBYOK3 := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(byokPayload))
	reqBYOK3.Header.Set("Content-Type", "application/json")
	reqBYOK3.Header.Set("Authorization", "Bearer tok:stu_01:sch_01:student")
	wBYOK3 := httptest.NewRecorder()
	r.ServeHTTP(wBYOK3, reqBYOK3)
	if wBYOK3.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 3rd BYOK request to hit RPM limit (429), got %d body=%s", wBYOK3.Code, wBYOK3.Body.String())
	}
	if !strings.Contains(wBYOK3.Body.String(), "AI_RPM_LIMITED") {
		t.Fatalf("expected AI_RPM_LIMITED for BYOK over RPM, got %s", wBYOK3.Body.String())
	}
}

type countingQuotaProvider struct {
	mu          sync.Mutex
	policy      *repository.AIQuotaPolicy
	dailyUsed   int64
	policyCalls atomic.Int32
	dailyCalls  atomic.Int32
}

func (p *countingQuotaProvider) GetEffectiveQuotaPolicy(_ context.Context, _, _ string) (*repository.AIQuotaPolicy, error) {
	p.policyCalls.Add(1)
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.policy == nil {
		return nil, nil
	}
	cp := *p.policy
	return &cp, nil
}

func (p *countingQuotaProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	p.dailyCalls.Add(1)
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.dailyUsed, nil
}

func TestAIGovernorQuotaPolicyAndDailyUsageCacheLifecycle(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var clockMu sync.Mutex
	now := time.Date(2026, 12, 25, 14, 0, 0, 0, time.UTC)
	nowFn := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}

	provider := &countingQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_cache",
			Role:            "student",
			DailyTokenLimit: 1000,
			RPMLimit:        50,
			MaxConcurrent:   5,
			Enabled:         true,
		},
		dailyUsed: 600,
	}

	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:      provider,
		PolicyCacheTTL:     30 * time.Second,
		DailyUsageCacheTTL: 10 * time.Second,
		Now:                nowFn,
	})

	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	doReq := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"message":"hi"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok:stu_cache:sch_cache:student")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// First two requests: provider called only once for policy and once for daily usage
	if w := doReq(); w.Code != http.StatusOK {
		t.Fatalf("req 1 expected 200, got %d", w.Code)
	}
	if w := doReq(); w.Code != http.StatusOK {
		t.Fatalf("req 2 expected 200, got %d", w.Code)
	}
	if provider.policyCalls.Load() != 1 || provider.dailyCalls.Load() != 1 {
		t.Fatalf("expected 1 policy call and 1 daily usage call via cache, got policy=%d daily=%d",
			provider.policyCalls.Load(), provider.dailyCalls.Load())
	}

	// Atomically add 450 tokens -> cached total becomes 1050 >= 1000 -> immediately blocks without hitting DB
	gov.AddDailyPlatformTokens("sch_cache", "student", nowFn(), 450)
	if w := doReq(); w.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after AddDailyPlatformTokens crossed limit, got %d", w.Code)
	}
	if provider.dailyCalls.Load() != 1 {
		t.Fatalf("expected cached daily usage hit without extra DB lookup, got %d", provider.dailyCalls.Load())
	}

	// Advance clock past dailyUsageCacheTTL (10s) -> daily usage reloads from provider (still 600), policy still cached
	clockMu.Lock()
	now = now.Add(11 * time.Second)
	clockMu.Unlock()
	if w := doReq(); w.Code != http.StatusOK {
		t.Fatalf("expected 200 after daily usage cache TTL reload, got %d", w.Code)
	}
	if provider.policyCalls.Load() != 1 || provider.dailyCalls.Load() != 2 {
		t.Fatalf("expected policy still cached (1) and daily reloaded (2), got policy=%d daily=%d",
			provider.policyCalls.Load(), provider.dailyCalls.Load())
	}

	// InvalidateQuotaPolicy forces reload on next request
	provider.mu.Lock()
	provider.policy.DailyTokenLimit = 500 // now 600 >= 500 -> should block
	provider.mu.Unlock()
	gov.InvalidateQuotaPolicy("sch_cache")

	if w := doReq(); w.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 immediately after InvalidateQuotaPolicy, got %d", w.Code)
	}
	if provider.policyCalls.Load() != 2 {
		t.Fatalf("expected policy reloaded after invalidation, got %d", provider.policyCalls.Load())
	}
}

func TestScanTopLevelJSONAPIKey_DuplicateKeysAndVariants(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want bool
	}{
		{name: "single_valid", raw: `{"apiKey":"sk-valid-123","message":"hi"}`, want: true},
		{name: "single_case_insensitive", raw: `{"APIKEY":"sk-valid-123"}`, want: true},
		{name: "single_escaped_key", raw: `{"api\u004bey":"sk-valid-123"}`, want: true},
		{name: "single_with_nested_sibling", raw: `{"nested":{"apiKey":"sk-nested"},"apiKey":"sk-top"}`, want: true},
		{name: "nested_only", raw: `{"nested":{"apiKey":"sk-nested"}}`, want: false},
		{name: "empty_value", raw: `{"apiKey":""}`, want: false},
		{name: "whitespace_value", raw: `{"apiKey":"   \t\n"}`, want: false},
		{name: "null_value", raw: `{"apiKey":null}`, want: false},
		{name: "duplicate_nonempty_then_empty", raw: `{"apiKey":"sk-valid","apiKey":""}`, want: false},
		{name: "duplicate_empty_then_nonempty", raw: `{"apiKey":"","apiKey":"sk-valid"}`, want: false},
		{name: "duplicate_both_nonempty", raw: `{"apiKey":"sk-first","apiKey":"sk-second"}`, want: false},
		{name: "duplicate_case_variant_overwrite", raw: `{"apiKey":"sk-valid","APIKEY":""}`, want: false},
		{name: "duplicate_escape_variant_overwrite", raw: `{"apiKey":"sk-valid","api\u004bey":""}`, want: false},
		{name: "duplicate_escaped_then_plain", raw: `{"api\u004bey":"sk-valid","apiKey":"sk-second"}`, want: false},
		{name: "duplicate_nonempty_then_null", raw: `{"apiKey":"sk-valid","apiKey":null}`, want: false},
		{name: "trailing_comma_malformed", raw: `{"apiKey":"sk-valid",}`, want: false},
		{name: "truncated_malformed", raw: `{"apiKey":"sk-valid","extra":`, want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := scanTopLevelJSONAPIKey([]byte(tc.raw)); got != tc.want {
				t.Fatalf("scanTopLevelJSONAPIKey(%s) = %v, want %v", tc.raw, got, tc.want)
			}
		})
	}
}

func TestAIGovernorDuplicateAPIKeyRejectedFromQuotaExemption(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_dup",
				Role:            "student",
				DailyTokenLimit: 1000,
				RPMLimit:        50,
				MaxConcurrent:   4,
				Enabled:         true,
			},
			dailyUsed: 2000, // exhausted
		},
	})

	var seenRequireBYOK bool
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	duplicatePayloads := []string{
		`{"apiKey":"sk-fake","apiKey":"","message":"bypass"}`,
		`{"apiKey":"","apiKey":"sk-fake","message":"bypass"}`,
		`{"apiKey":"sk-fake","APIKEY":"","message":"bypass"}`,
		`{"apiKey":"sk-fake","api\u004bey":"","message":"bypass"}`,
	}

	for i, payload := range duplicatePayloads {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", fmt.Sprintf("Bearer tok:stu_dup_%d:sch_dup:student", i))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Fatalf("case %d (%s): expected 429 AI_DAILY_QUOTA_EXCEEDED, got %d body=%s", i, payload, w.Code, w.Body.String())
		}
	}

	// Single valid apiKey still passes and sets RequireBYOK.
	seenRequireBYOK = false
	reqOK := httptest.NewRequest(http.MethodPost, "/ai/chat", bytes.NewBufferString(`{"apiKey":"sk-real","message":"ok"}`))
	reqOK.Header.Set("Content-Type", "application/json")
	reqOK.Header.Set("Authorization", "Bearer tok:stu_dup_ok:sch_dup:student")
	wOK := httptest.NewRecorder()
	r.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for single valid apiKey, got %d body=%s", wOK.Code, wOK.Body.String())
	}
	if !seenRequireBYOK {
		t.Fatalf("expected ai.IsRequireBYOK(ctx) == true for single valid body apiKey")
	}
}

func TestAIGovernorBackgroundAdmission_ReservationRPMConcurrencyAndFailClosed(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 26, 9, 0, 0, 0, time.UTC)

	// 1. In-flight token reservation prevents 10s cache-window overshoot when multiple background
	// workflows fire in the same second near the school daily token limit.
	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_bg_1",
			Role:            "*",
			DailyTokenLimit: 10000,
			RPMLimit:        20,
			MaxConcurrent:   10,
			Enabled:         true,
		},
		dailyUsed: 6000,
	}
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:             provider,
		DefaultUserRPM:            20,
		DefaultSchoolRPM:          50,
		DefaultUserConcurr:        10,
		DefaultSchoolConcur:       20,
		BackgroundEstimatedTokens: 2500,
		DailyUsageCacheTTL:        10 * time.Second,
		Now:                       func() time.Time { return now },
	})

	rel1, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_bg_1", "u1", "teacher", false)
	if err != nil {
		t.Fatalf("expected bg run 1 admitted (6000 + 0 < 10000), got %v", err)
	}
	// Run 1 reserved 2500 -> projected 8500.
	rel2, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_bg_1", "u2", "teacher", false)
	if err != nil {
		t.Fatalf("expected bg run 2 admitted (6000 + 2500 < 10000), got %v", err)
	}
	// Run 2 reserved remaining 1500 -> projected 10000. Run 3 must be blocked even within 10s cache window.
	if _, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_bg_1", "u3", "teacher", false); err == nil {
		t.Fatalf("expected bg run 3 rejected by in-flight token reservation")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_DAILY_QUOTA_EXCEEDED" {
		t.Fatalf("expected AI_DAILY_QUOTA_EXCEEDED, got %v", err)
	}

	// Releasing run 1 frees its 2500 reservation so another run can be admitted.
	rel1()
	rel1() // idempotent
	rel4, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_bg_1", "u4", "teacher", false)
	if err != nil {
		t.Fatalf("expected bg run 4 admitted after rel1 released reservation, got %v", err)
	}
	rel2()
	rel4()

	// 2. School concurrency limit is enforced and released properly.
	govConcurr := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      50,
		DefaultSchoolRPM:    50,
		DefaultUserConcurr:  2,
		DefaultSchoolConcur: 2,
		Now:                 func() time.Time { return now },
	})
	c1, _, err := govConcurr.AcquireBackgroundAdmission(ctx, "sch_c", "u1", "teacher", false)
	if err != nil {
		t.Fatalf("expected c1 admitted, got %v", err)
	}
	c2, _, err := govConcurr.AcquireBackgroundAdmission(ctx, "sch_c", "u2", "teacher", false)
	if err != nil {
		t.Fatalf("expected c2 admitted, got %v", err)
	}
	if _, _, err := govConcurr.AcquireBackgroundAdmission(ctx, "sch_c", "u3", "teacher", false); err == nil {
		t.Fatalf("expected school concurrency limit rejection")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_SCHOOL_CONCURRENCY_LIMITED" {
		t.Fatalf("expected AI_SCHOOL_CONCURRENCY_LIMITED, got %v", err)
	}
	c1()
	c2()

	// 3. School RPM limit is enforced for background tasks.
	govRPM := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      10,
		DefaultSchoolRPM:    2,
		DefaultUserConcurr:  10,
		DefaultSchoolConcur: 10,
		Now:                 func() time.Time { return now },
	})
	// Note: schoolRPMLimit = max(defaultSchoolRPM, userRPMLimit), so set userRPM <= schoolRPM.
	govRPM = NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      2,
		DefaultSchoolRPM:    2,
		DefaultUserConcurr:  10,
		DefaultSchoolConcur: 10,
		Now:                 func() time.Time { return now },
	})
	r1, _, err := govRPM.AcquireBackgroundAdmission(ctx, "sch_rpm", "u1", "teacher", false)
	if err != nil {
		t.Fatalf("expected rpm 1 admitted, got %v", err)
	}
	r2, _, err := govRPM.AcquireBackgroundAdmission(ctx, "sch_rpm", "u2", "teacher", false)
	if err != nil {
		t.Fatalf("expected rpm 2 admitted, got %v", err)
	}
	if _, _, err := govRPM.AcquireBackgroundAdmission(ctx, "sch_rpm", "u3", "teacher", false); err == nil {
		t.Fatalf("expected school RPM rejection")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_SCHOOL_RPM_LIMITED" {
		t.Fatalf("expected AI_SCHOOL_RPM_LIMITED, got %v", err)
	}
	r1()
	r2()

	// 4. Fail-closed on quota policy lookup error and daily usage lookup error (never fail-open).
	policyErrGov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{policyErr: errors.New("db timeout")},
		Now:           func() time.Time { return now },
	})
	if _, _, err := policyErrGov.AcquireBackgroundAdmission(ctx, "sch_err", "u1", "teacher", false); err == nil {
		t.Fatalf("expected AcquireBackgroundAdmission to fail closed on policy lookup error")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_QUOTA_UNAVAILABLE" {
		t.Fatalf("expected AI_QUOTA_UNAVAILABLE, got %v", err)
	}
	if err := policyErrGov.CheckBackgroundQuota(ctx, "sch_err", "teacher"); err == nil {
		t.Fatalf("expected CheckBackgroundQuota to fail closed on policy lookup error")
	}

	usageErrGov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_err2",
				Role:            "*",
				DailyTokenLimit: 10000,
				Enabled:         true,
			},
			dailyErr: errors.New("connection refused"),
		},
		Now: func() time.Time { return now },
	})
	if _, _, err := usageErrGov.AcquireBackgroundAdmission(ctx, "sch_err2", "u1", "teacher", false); err == nil {
		t.Fatalf("expected AcquireBackgroundAdmission to fail closed on daily usage lookup error")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_QUOTA_UNAVAILABLE" {
		t.Fatalf("expected AI_QUOTA_UNAVAILABLE, got %v", err)
	}
	if err := usageErrGov.CheckBackgroundQuota(ctx, "sch_err2", "teacher"); err == nil {
		t.Fatalf("expected CheckBackgroundQuota to fail closed on daily usage lookup error")
	}
}

func TestAcquireBackgroundAdmission_DemoIsolationAndForceMock(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 11, 0, 0, 0, time.UTC)

	// 1. DemoForceMock=true: returns forceMock=true and does not consume school daily quota
	provider := &stubQuotaProvider{policy: nil, dailyUsed: 50000}
	govForceMock := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:       provider,
		DemoForceMock:       true,
		DemoDailyTokenLimit: 1000,
		DemoRPMLimit:        5,
		DemoTPMLimit:        2000,
		DemoMaxConcurrent:   1,
		Now:                 func() time.Time { return now },
	})
	rel, forceMock, err := govForceMock.AcquireBackgroundAdmission(ctx, "sch_demo", "u_demo", "parent", true)
	if err != nil {
		t.Fatalf("expected demo force-mock background admission to succeed, got %v", err)
	}
	if !forceMock {
		t.Fatalf("expected forceMock=true for demo user when DemoForceMock=true")
	}
	// DemoMaxConcurrent=1 must still be enforced
	if _, _, err := govForceMock.AcquireBackgroundAdmission(ctx, "sch_demo", "u_demo", "parent", true); err == nil {
		t.Fatalf("expected demo concurrency limit rejection")
	}
	rel()

	// Non-demo user gets forceMock=false
	relNonDemo, nonDemoForceMock, err := govForceMock.AcquireBackgroundAdmission(ctx, "sch_demo", "u_real", "parent", false)
	if err != nil {
		t.Fatalf("expected non-demo background admission to succeed, got %v", err)
	}
	if nonDemoForceMock {
		t.Fatalf("expected forceMock=false for non-demo user")
	}
	relNonDemo()

	// 2. DemoForceMock=false: enforces DemoDailyTokenLimit, DemoRPMLimit, DemoTPMLimit, DemoMaxConcurrent
	govDemoQuota := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:             &stubQuotaProvider{policy: nil, dailyUsed: 900},
		DemoForceMock:             false,
		DemoDailyTokenLimit:       1000,
		DemoRPMLimit:              2,
		DemoTPMLimit:              1500,
		DemoMaxConcurrent:         2,
		BackgroundEstimatedTokens: 500,
		Now:                       func() time.Time { return now },
	})
	r1, fm1, err := govDemoQuota.AcquireBackgroundAdmission(ctx, "sch_demo2", "u_demo2", "parent", true)
	if err != nil || fm1 {
		t.Fatalf("expected first demo run admitted with forceMock=false, got fm=%v err=%v", fm1, err)
	}
	// Daily quota: 900 used + 100 reserved (clamped to remaining) = 1000 -> 2nd run rejected
	if _, _, err := govDemoQuota.AcquireBackgroundAdmission(ctx, "sch_demo2", "u_demo2", "parent", true); err == nil {
		t.Fatalf("expected 2nd demo run rejected by DemoDailyTokenLimit")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_DAILY_QUOTA_EXCEEDED" {
		t.Fatalf("expected AI_DAILY_QUOTA_EXCEEDED, got %v", err)
	}
	r1()

	// DemoTPMLimit enforcement when daily quota is sufficient
	govDemoTPM := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:             &stubQuotaProvider{policy: nil, dailyUsed: 0},
		DemoForceMock:             false,
		DemoDailyTokenLimit:       100000,
		DemoRPMLimit:              10,
		DemoTPMLimit:              1000,
		DemoMaxConcurrent:         5,
		BackgroundEstimatedTokens: 600,
		Now:                       func() time.Time { return now },
	})
	t1, _, err := govDemoTPM.AcquireBackgroundAdmission(ctx, "sch_demo_tpm", "u_demo_tpm", "parent", true)
	if err != nil {
		t.Fatalf("expected first demo TPM run admitted, got %v", err)
	}
	if _, _, err := govDemoTPM.AcquireBackgroundAdmission(ctx, "sch_demo_tpm", "u_demo_tpm", "parent", true); err == nil {
		t.Fatalf("expected second demo TPM run rejected by DemoTPMLimit (600+600 > 1000)")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "AI_TPM_LIMITED" {
		t.Fatalf("expected AI_TPM_LIMITED, got %v", err)
	}
	t1()
}

func TestAcquireBackgroundAdmission_TPMReconciliationAndRefund(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 11, 30, 0, 0, time.UTC)
	store := NewMemoryGovernanceStore()

	gov := NewAIGovernor(AIGovernanceConfig{
		Store:                     store,
		DefaultUserRPM:            100,
		DefaultSchoolRPM:          100,
		DefaultUserTPM:            5000,
		DefaultSchoolTPM:          10000,
		DefaultUserConcurr:        10,
		DefaultSchoolConcur:       10,
		BackgroundEstimatedTokens: 4000,
		Now:                       func() time.Time { return now },
	})

	// Helper to read current window count from MemoryGovernanceStore
	windowSum := func(scopeKey string) int64 {
		store.mu.Lock()
		defer store.mu.Unlock()
		var sum int64
		for _, b := range store.rateBuckets[scopeKey] {
			sum += b.count
		}
		return sum
	}

	// Case 1: actualTokens (1200) < estimated (4000) -> net increment MUST be 1200 (not 5200!)
	rel1, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_tpm_rec", "u_tpm_rec", "teacher", false)
	if err != nil {
		t.Fatalf("AcquireBackgroundAdmission failed: %v", err)
	}
	if got := windowSum("tpm:user:u_tpm_rec"); got != 4000 {
		t.Fatalf("expected pre-reserved user TPM 4000, got %d", got)
	}
	gov.RecordTPMUsage("sch_tpm_rec", "u_tpm_rec", 1200, now)
	rel1()
	rel1() // idempotent release must not refund already-reconciled reservation
	if got := windowSum("tpm:user:u_tpm_rec"); got != 1200 {
		t.Fatalf("expected reconciled user TPM 1200, got %d", got)
	}
	if got := windowSum("tpm:school:sch_tpm_rec"); got != 1200 {
		t.Fatalf("expected reconciled school TPM 1200, got %d", got)
	}

	// Case 2: workflow aborts before LLM call -> release() refunds full 4000 back to 0
	relAbort, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_tpm_rec2", "u_abort", "teacher", false)
	if err != nil {
		t.Fatalf("AcquireBackgroundAdmission(u_abort) failed: %v", err)
	}
	if got := windowSum("tpm:user:u_abort"); got != 4000 {
		t.Fatalf("expected pre-reserved user TPM 4000, got %d", got)
	}
	relAbort()
	if got := windowSum("tpm:user:u_abort"); got != 0 {
		t.Fatalf("expected refunded user TPM 0 after abort before LLM call, got %d", got)
	}
	if got := windowSum("tpm:school:sch_tpm_rec2"); got != 0 {
		t.Fatalf("expected refunded school TPM 0 after abort before LLM call, got %d", got)
	}

	// Case 3: actualTokens (4800) > estimated (4000) -> net increment MUST be 4800
	relOver, _, err := gov.AcquireBackgroundAdmission(ctx, "sch_tpm_rec2", "u_over", "teacher", false)
	if err != nil {
		t.Fatalf("AcquireBackgroundAdmission(u_over) failed: %v", err)
	}
	gov.RecordTPMUsage("sch_tpm_rec2", "u_over", 4800, now)
	relOver()
	if got := windowSum("tpm:user:u_over"); got != 4800 {
		t.Fatalf("expected reconciled user TPM 4800, got %d", got)
	}
	if got := windowSum("tpm:school:sch_tpm_rec2"); got != 4800 {
		t.Fatalf("expected reconciled school TPM 4800, got %d", got)
	}
}

func TestMemoryGovernanceStore_CleanupExpiredCrossDateReservations(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryGovernanceStore()
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	yesterday := now.Add(-24 * time.Hour)
	past := now.Add(-10 * time.Minute)

	if _, ok, err := store.ReserveDailyTokens(ctx, "sch_mem", "*", yesterday, 0, 10000, 1000, time.Minute, past); err != nil || !ok {
		t.Fatalf("ReserveDailyTokens(yesterday) failed: ok=%v err=%v", ok, err)
	}
	if _, ok, err := store.ReserveDailyTokens(ctx, "sch_mem", "*", now, 0, 10000, 1500, 30*time.Minute, past); err != nil || !ok {
		t.Fatalf("ReserveDailyTokens(today) failed: ok=%v err=%v", ok, err)
	}

	_, _, resDel := store.CleanupExpired(now, 100)
	if resDel != 1 {
		t.Fatalf("expected 1 expired cross-date reservation cleaned, got %d", resDel)
	}
	active, err := store.GetActiveDailyReservedTokens(ctx, "sch_mem", "*", now, now)
	if err != nil || active != 1500 {
		t.Fatalf("expected active reservation 1500 to remain, got %d err=%v", active, err)
	}
}

func TestRequestHasBYOKKey_BoundedBufferingChunkedAndCloserPropagation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("zero_content_length_returns_false_with_zero_reads", func(t *testing.T) {
		body := &trackingReadCloser{r: strings.NewReader(`{"apiKey":"sk-never-read"}`)}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = 0
		req.Header.Set("Content-Type", "application/json")
		c.Request = req

		if requestHasBYOKKey(c) {
			t.Fatalf("expected false for ContentLength == 0")
		}
		if body.readCalls.Load() != 0 {
			t.Fatalf("expected 0 reads for ContentLength == 0, got %d", body.readCalls.Load())
		}
	})

	t.Run("oversized_content_length_returns_false_with_zero_reads", func(t *testing.T) {
		body := &trackingReadCloser{r: strings.NewReader(`{"apiKey":"sk-oversized"}`)}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = defaultGovernancePeekBytes + 1
		req.Header.Set("Content-Type", "application/json")
		c.Request = req

		if requestHasBYOKKey(c) {
			t.Fatalf("expected false for ContentLength > defaultGovernancePeekBytes")
		}
		if body.readCalls.Load() != 0 {
			t.Fatalf("expected 0 reads for oversized ContentLength, got %d", body.readCalls.Load())
		}
	})

	t.Run("known_content_length_restores_body_and_propagates_close", func(t *testing.T) {
		payload := `{"content":"hello","apiKey":"sk-known-len"}`
		body := &trackingReadCloser{r: strings.NewReader(payload)}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = int64(len(payload))
		req.Header.Set("Content-Type", "application/json")
		c.Request = req

		if !requestHasBYOKKey(c) {
			t.Fatalf("expected true for valid apiKey with known ContentLength")
		}
		restored, err := io.ReadAll(c.Request.Body)
		if err != nil {
			t.Fatalf("failed reading restored body: %v", err)
		}
		if string(restored) != payload {
			t.Fatalf("restored body mismatch: got %q want %q", string(restored), payload)
		}
		if err := c.Request.Body.Close(); err != nil {
			t.Fatalf("Close failed: %v", err)
		}
		if body.closeCalls.Load() != 1 {
			t.Fatalf("expected original Body.Close() called once, got %d", body.closeCalls.Load())
		}
	})

	t.Run("chunked_within_limit_detects_key_and_propagates_close", func(t *testing.T) {
		payload := `{"messages":[{"role":"user","content":"hi"}],"apiKey":"sk-chunked-ok"}`
		body := &trackingReadCloser{r: strings.NewReader(payload)}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = -1 // chunked transfer encoding
		req.Header.Set("Content-Type", "application/json")
		c.Request = req

		if !requestHasBYOKKey(c) {
			t.Fatalf("expected true for chunked request within peek limit")
		}
		restored, err := io.ReadAll(c.Request.Body)
		if err != nil {
			t.Fatalf("failed reading restored chunked body: %v", err)
		}
		if string(restored) != payload {
			t.Fatalf("restored chunked body mismatch: got %q want %q", string(restored), payload)
		}
		_ = c.Request.Body.Close()
		if body.closeCalls.Load() != 1 {
			t.Fatalf("expected original Body.Close() called once for chunked body, got %d", body.closeCalls.Load())
		}
	})

	t.Run("chunked_exceeding_limit_restores_full_stream_and_propagates_close", func(t *testing.T) {
		prefix := `{"data":"`
		middle := strings.Repeat("B", int(defaultGovernancePeekBytes)+128)
		suffix := `","apiKey":"sk-after-limit"}`
		fullPayload := prefix + middle + suffix

		body := &trackingReadCloser{r: strings.NewReader(fullPayload)}
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = -1 // chunked transfer encoding
		req.Header.Set("Content-Type", "application/json")
		c.Request = req

		if requestHasBYOKKey(c) {
			t.Fatalf("expected false when chunked body exceeds defaultGovernancePeekBytes")
		}
		if body.bytesRead.Load() > defaultGovernancePeekBytes+1 {
			t.Fatalf("expected bounded peek <= %d bytes, got %d", defaultGovernancePeekBytes+1, body.bytesRead.Load())
		}

		restored, err := io.ReadAll(c.Request.Body)
		if err != nil {
			t.Fatalf("failed reading restored oversized chunked body: %v", err)
		}
		if len(restored) != len(fullPayload) || string(restored) != fullPayload {
			t.Fatalf("lossless restoration failed for oversized chunked body: got len=%d want len=%d", len(restored), len(fullPayload))
		}
		_ = c.Request.Body.Close()
		if body.closeCalls.Load() != 1 {
			t.Fatalf("expected original Body.Close() called once for oversized chunked body, got %d", body.closeCalls.Load())
		}
	})
}

func TestAIGovernor_ExhaustedQuotaFallbackScanEdgeCases(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := newGovTestAuth()

	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_fb",
				Role:            "student",
				DailyTokenLimit: 1000,
				RPMLimit:        50,
				MaxConcurrent:   4,
				Enabled:         true,
			},
			dailyUsed: 2000, // exhausted
		},
	})

	var (
		seenBody        string
		seenRequireBYOK bool
	)
	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		seenRequireBYOK = ai.IsRequireBYOK(c.Request.Context())
		raw, _ := io.ReadAll(c.Request.Body)
		seenBody = string(raw)
		_ = c.Request.Body.Close()
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	t.Run("oversized_content_length_rejected_without_reading_body", func(t *testing.T) {
		body := &trackingReadCloser{r: strings.NewReader(`{"apiKey":"sk-huge"}`)}
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = defaultGovernancePeekBytes + 1024
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok:stu_fb_1:sch_fb:student")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED for oversized ContentLength, got %d body=%s", w.Code, w.Body.String())
		}
		if body.readCalls.Load() != 0 {
			t.Fatalf("expected 0 body reads for oversized ContentLength, got %d", body.readCalls.Load())
		}
	})

	t.Run("chunked_valid_apikey_passes_and_closes_original_body", func(t *testing.T) {
		payload := `{"apiKey":"sk-chunked-valid","message":"hello"}`
		body := &trackingReadCloser{r: strings.NewReader(payload)}
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", body)
		req.ContentLength = -1
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok:stu_fb_2:sch_fb:student")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 for chunked valid apiKey, got %d body=%s", w.Code, w.Body.String())
		}
		if !seenRequireBYOK {
			t.Fatalf("expected ai.IsRequireBYOK == true for chunked valid apiKey")
		}
		if seenBody != payload {
			t.Fatalf("expected restored chunked body %q, got %q", payload, seenBody)
		}
		if body.closeCalls.Load() != 1 {
			t.Fatalf("expected original Body.Close() propagated once, got %d", body.closeCalls.Load())
		}
	})
}

func TestAIGovernor_ReserveBatchDailyTokens_AllowsAndReleases(t *testing.T) {
	now := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	store := NewMemoryGovernanceStore()
	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_batch_ok",
			Role:            "teacher",
			DailyTokenLimit: 20000,
			RPMLimit:        30,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyUsed: 2000,
	}
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: provider,
		Store:         store,
		Now:           func() time.Time { return now },
	})

	release, err := gov.ReserveBatchDailyTokens(context.Background(), "sch_batch_ok", "teacher", false, 12000)
	if err != nil {
		t.Fatalf("expected batch reservation to succeed, got err=%v", err)
	}

	active, err := store.GetActiveDailyReservedTokens(context.Background(), "sch_batch_ok", "teacher", now, now)
	if err != nil {
		t.Fatalf("GetActiveDailyReservedTokens failed: %v", err)
	}
	if active != 12000 {
		t.Fatalf("expected 12000 active reserved tokens, got %d", active)
	}

	// Idempotent release clears the reservation.
	release()
	release()

	activeAfter, err := store.GetActiveDailyReservedTokens(context.Background(), "sch_batch_ok", "teacher", now, now)
	if err != nil {
		t.Fatalf("GetActiveDailyReservedTokens after release failed: %v", err)
	}
	if activeAfter != 0 {
		t.Fatalf("expected 0 active reserved tokens after release, got %d", activeAfter)
	}

	// School BYOK & demoForceMock exemptions bypass reservation.
	byokGov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_byok",
				Role:            "teacher",
				DailyTokenLimit: 100,
				Enabled:         true,
			},
			dailyUsed: 100,
		},
		Store: store,
		SchoolBYOKChecker: func(context.Context, string) (bool, error) {
			return true, nil
		},
		DemoForceMock: true,
		Now:           func() time.Time { return now },
	})
	relBYOK, err := byokGov.ReserveBatchDailyTokens(context.Background(), "sch_byok", "teacher", false, 120000)
	if err != nil {
		t.Fatalf("expected School BYOK batch reservation to be exempted, got err=%v", err)
	}
	relBYOK()

	demoGov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: &stubQuotaProvider{
			policy: &repository.AIQuotaPolicy{
				SchoolID:        "sch_demo",
				Role:            "teacher",
				DailyTokenLimit: 100,
				Enabled:         true,
			},
			dailyUsed: 100,
		},
		Store:         store,
		DemoForceMock: true,
		Now:           func() time.Time { return now },
	})
	relDemo, err := demoGov.ReserveBatchDailyTokens(context.Background(), "sch_demo", "teacher", true, 120000)
	if err != nil {
		t.Fatalf("expected demoForceMock batch reservation to be exempted, got err=%v", err)
	}
	relDemo()
}

func TestAIGovernor_ReserveBatchDailyTokens_RejectsWhenInsufficient(t *testing.T) {
	now := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	store := NewMemoryGovernanceStore()
	// Remaining daily quota is 6000 tokens (enough for 5 pages at 1200/page, NOT 100 pages = 120000).
	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_batch_low",
			Role:            "teacher",
			DailyTokenLimit: 10000,
			RPMLimit:        30,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyUsed: 4000,
	}
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider: provider,
		Store:         store,
		Now:           func() time.Time { return now },
	})

	_, err := gov.ReserveBatchDailyTokens(context.Background(), "sch_batch_low", "teacher", false, 100*1200)
	if err == nil {
		t.Fatalf("expected 100-page reservation to be rejected when only 6000 tokens remain")
	}
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AI_DAILY_QUOTA_EXCEEDED" {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED, got %v", err)
	}

	// Ensure no partial reservation was leaked on rejection.
	active, err := store.GetActiveDailyReservedTokens(context.Background(), "sch_batch_low", "teacher", now, now)
	if err != nil {
		t.Fatalf("GetActiveDailyReservedTokens failed: %v", err)
	}
	if active != 0 {
		t.Fatalf("expected 0 active reserved tokens after rejected reservation, got %d", active)
	}

	// A 4-page batch (4800 <= 6000) succeeds, then a concurrent 2-page batch (2400 > remaining 1200) is rejected.
	rel1, err := gov.ReserveBatchDailyTokens(context.Background(), "sch_batch_low", "teacher", false, 4*1200)
	if err != nil {
		t.Fatalf("expected 4-page batch to succeed, got err=%v", err)
	}
	defer rel1()

	if _, err := gov.ReserveBatchDailyTokens(context.Background(), "sch_batch_low", "teacher", false, 2*1200); err == nil {
		t.Fatalf("expected second batch exceeding remaining quota to be rejected")
	}
}

func TestAIGovernor_CheckPageQuotaAndTPM_BlocksOnTPMLimit(t *testing.T) {
	now := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	store := NewMemoryGovernanceStore()
	provider := &stubQuotaProvider{
		policy: &repository.AIQuotaPolicy{
			SchoolID:        "sch_tpm",
			Role:            "teacher",
			DailyTokenLimit: 50000,
			RPMLimit:        2,
			MaxConcurrent:   4,
			Enabled:         true,
		},
		dailyUsed: 1000,
	}
	gov := NewAIGovernor(AIGovernanceConfig{
		QuotaProvider:    provider,
		Store:            store,
		DefaultUserRPM:   2,
		DefaultUserTPM:   5000,
		DefaultSchoolTPM: 10000,
		RPMWindow:        time.Minute,
		Now:              func() time.Time { return now },
	})

	// Multiple read-only checks must succeed and NOT consume RPM.
	for i := range 5 {
		if err := gov.CheckPageQuotaAndTPM(context.Background(), "sch_tpm", "u_teacher", "teacher", false); err != nil {
			t.Fatalf("expected check %d to pass without consuming RPM, got err=%v", i, err)
		}
	}

	// Exhaust user minute-level TPM window.
	if err := store.AddRateUsage(context.Background(), "tpm:user:u_teacher", 5000, time.Minute, now); err != nil {
		t.Fatalf("AddRateUsage user TPM failed: %v", err)
	}
	err := gov.CheckPageQuotaAndTPM(context.Background(), "sch_tpm", "u_teacher", "teacher", false)
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AI_TPM_LIMITED" {
		t.Fatalf("expected 429 AI_TPM_LIMITED on user TPM exhaustion, got %v", err)
	}

	// Another user in the same school hits school-level TPM limit.
	if err := store.AddRateUsage(context.Background(), "tpm:school:sch_tpm", 10000, time.Minute, now); err != nil {
		t.Fatalf("AddRateUsage school TPM failed: %v", err)
	}
	err = gov.CheckPageQuotaAndTPM(context.Background(), "sch_tpm", "u_other_teacher", "teacher", false)
	if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AI_SCHOOL_TPM_LIMITED" {
		t.Fatalf("expected 429 AI_SCHOOL_TPM_LIMITED on school TPM exhaustion, got %v", err)
	}

	// Daily quota exhaustion blocks before TPM check.
	provider.dailyUsed = 50000
	gov.InvalidateDailyPlatformTokens("sch_tpm")
	err = gov.CheckPageQuotaAndTPM(context.Background(), "sch_tpm", "u_fresh", "teacher", false)
	if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AI_DAILY_QUOTA_EXCEEDED" {
		t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED when daily usage hits limit, got %v", err)
	}
}

func TestAIGovernor_ResolveAdmissionPolicy(t *testing.T) {
	baseCfg := func(provider AIQuotaProvider) AIGovernanceConfig {
		return AIGovernanceConfig{
			QuotaProvider:       provider,
			DefaultUserRPM:      30,
			DefaultSchoolRPM:    180,
			DefaultUserTPM:      60000,
			DefaultSchoolTPM:    300000,
			DefaultUserConcurr:  4,
			DefaultSchoolConcur: 24,
			DemoDailyTokenLimit: 12000,
			DemoRPMLimit:        8,
			DemoTPMLimit:        5000,
			DemoMaxConcurrent:   2,
		}
	}

	tests := []struct {
		name               string
		provider           AIQuotaProvider
		schoolID           string
		role               string
		isDemo             bool
		opts               policyResolveOptions
		wantErrStatus      int
		wantErrCode        string
		wantErrMessage     string
		wantPolicyNil      bool
		wantPolicyRole     string
		wantDailyLimit     int64
		wantDemoApplied    bool
		wantUserRPM        int
		wantUserMaxConcurr int
		wantUserTPM        int64
		wantSchoolRPM      int
		wantSchoolConcurr  int
		wantSchoolTPM      int64
	}{
		{
			name:               "normal non-demo without custom policy uses defaults",
			provider:           &stubQuotaProvider{},
			schoolID:           "sch_01",
			role:               "teacher",
			isDemo:             false,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyNil:      true,
			wantDemoApplied:    false,
			wantUserRPM:        30,
			wantUserMaxConcurr: 4,
			wantUserTPM:        60000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name: "school custom policy overrides user limits and raises school floor when higher",
			provider: &stubQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_custom",
					Role:            "teacher",
					DailyTokenLimit: 500000,
					RPMLimit:        220,
					MaxConcurrent:   30,
					Enabled:         true,
				},
			},
			schoolID:           "sch_custom",
			role:               "teacher",
			isDemo:             false,
			opts:               policyResolveOptions{failClosed: true, lookupFailLogEvent: "ai_background_quota_policy_lookup_failed"},
			wantPolicyRole:     "teacher",
			wantDailyLimit:     500000,
			wantDemoApplied:    false,
			wantUserRPM:        220,
			wantUserMaxConcurr: 30,
			wantUserTPM:        60000,
			wantSchoolRPM:      220,
			wantSchoolConcurr:  30,
			wantSchoolTPM:      300000,
		},
		{
			name: "school custom policy below school default keeps school default floor",
			provider: &stubQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_low",
					Role:            "student",
					DailyTokenLimit: 50000,
					RPMLimit:        12,
					MaxConcurrent:   3,
					Enabled:         true,
				},
			},
			schoolID:           "sch_low",
			role:               "student",
			isDemo:             false,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyRole:     "student",
			wantDailyLimit:     50000,
			wantDemoApplied:    false,
			wantUserRPM:        12,
			wantUserMaxConcurr: 3,
			wantUserTPM:        60000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name:               "demo account without policy applies default low quota, narrows user TPM, and falls back empty role to *",
			provider:           &stubQuotaProvider{},
			schoolID:           "sch_demo",
			role:               "   ",
			isDemo:             true,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyRole:     "*",
			wantDailyLimit:     12000,
			wantDemoApplied:    true,
			wantUserRPM:        8,
			wantUserMaxConcurr: 2,
			wantUserTPM:        5000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name: "demo account with active school custom policy uses custom policy without demo TPM narrowing",
			provider: &stubQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_demo_custom",
					Role:            "teacher",
					DailyTokenLimit: 80000,
					RPMLimit:        20,
					MaxConcurrent:   5,
					Enabled:         true,
				},
			},
			schoolID:           "sch_demo_custom",
			role:               "teacher",
			isDemo:             true,
			opts:               policyResolveOptions{failClosed: true, lookupFailLogEvent: "ai_background_quota_policy_lookup_failed"},
			wantPolicyRole:     "teacher",
			wantDailyLimit:     80000,
			wantDemoApplied:    false,
			wantUserRPM:        20,
			wantUserMaxConcurr: 5,
			wantUserTPM:        60000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name: "demo account with disabled school policy falls back to demo default low quota",
			provider: &stubQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					SchoolID:        "sch_disabled",
					Role:            "student",
					DailyTokenLimit: 100000,
					RPMLimit:        50,
					MaxConcurrent:   10,
					Enabled:         false,
				},
			},
			schoolID:           "sch_disabled",
			role:               "student",
			isDemo:             true,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyRole:     "student",
			wantDailyLimit:     12000,
			wantDemoApplied:    true,
			wantUserRPM:        8,
			wantUserMaxConcurr: 2,
			wantUserTPM:        5000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name:     "lookup error with failClosed true returns 503 AI_QUOTA_UNAVAILABLE",
			provider: &stubQuotaProvider{policyErr: errors.New("db timeout")},
			schoolID: "sch_err",
			role:     "teacher",
			isDemo:   false,
			opts: policyResolveOptions{
				failClosed:         true,
				lookupFailLogEvent: "ai_batch_quota_policy_lookup_failed",
				lookupFailMessage:  "学校 AI 配额策略查询异常，请稍后重试。",
			},
			wantErrStatus:  http.StatusServiceUnavailable,
			wantErrCode:    "AI_QUOTA_UNAVAILABLE",
			wantErrMessage: "学校 AI 配额策略查询异常，请稍后重试。",
		},
		{
			name:               "lookup error with failClosed false degrades non-demo to defaults",
			provider:           &stubQuotaProvider{policyErr: errors.New("db timeout")},
			schoolID:           "sch_err_open",
			role:               "teacher",
			isDemo:             false,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyNil:      true,
			wantDemoApplied:    false,
			wantUserRPM:        30,
			wantUserMaxConcurr: 4,
			wantUserTPM:        60000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name:               "lookup error with failClosed false still applies demo default low quota",
			provider:           &stubQuotaProvider{policyErr: errors.New("db timeout")},
			schoolID:           "sch_err_demo",
			role:               "teacher",
			isDemo:             true,
			opts:               policyResolveOptions{failClosed: false, lookupFailLogEvent: "ai_quota_policy_lookup_failed"},
			wantPolicyRole:     "teacher",
			wantDailyLimit:     12000,
			wantDemoApplied:    true,
			wantUserRPM:        8,
			wantUserMaxConcurr: 2,
			wantUserTPM:        5000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
		{
			name:               "nil quotaProvider skips lookup and uses defaults",
			provider:           nil,
			schoolID:           "sch_nil_provider",
			role:               "teacher",
			isDemo:             false,
			opts:               policyResolveOptions{failClosed: true, lookupFailLogEvent: "ai_page_quota_policy_lookup_failed"},
			wantPolicyNil:      true,
			wantDemoApplied:    false,
			wantUserRPM:        30,
			wantUserMaxConcurr: 4,
			wantUserTPM:        60000,
			wantSchoolRPM:      180,
			wantSchoolConcurr:  24,
			wantSchoolTPM:      300000,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gov := NewAIGovernor(baseCfg(tc.provider))
			got, err := gov.resolveAdmissionPolicy(context.Background(), tc.schoolID, tc.role, tc.isDemo, tc.opts)

			if tc.wantErrStatus != 0 {
				if err == nil {
					t.Fatalf("expected error status %d, got nil", tc.wantErrStatus)
				}
				var appErr *apierror.AppError
				if !errors.As(err, &appErr) {
					t.Fatalf("expected *apierror.AppError, got %T (%v)", err, err)
				}
				if appErr.Status != tc.wantErrStatus || appErr.Code != tc.wantErrCode || appErr.Message != tc.wantErrMessage {
					t.Fatalf("unexpected AppError: status=%d code=%q msg=%q", appErr.Status, appErr.Code, appErr.Message)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}

			if tc.wantPolicyNil {
				if got.policy != nil {
					t.Fatalf("expected nil policy, got %+v", got.policy)
				}
			} else {
				if got.policy == nil {
					t.Fatalf("expected non-nil policy, got nil")
				}
				if got.policy.Role != tc.wantPolicyRole {
					t.Fatalf("policy.Role = %q, want %q", got.policy.Role, tc.wantPolicyRole)
				}
				if got.policy.DailyTokenLimit != tc.wantDailyLimit {
					t.Fatalf("policy.DailyTokenLimit = %d, want %d", got.policy.DailyTokenLimit, tc.wantDailyLimit)
				}
			}

			if got.demoPolicyApplied != tc.wantDemoApplied {
				t.Fatalf("demoPolicyApplied = %v, want %v", got.demoPolicyApplied, tc.wantDemoApplied)
			}
			if got.userRPM != tc.wantUserRPM ||
				got.userMaxConcurr != tc.wantUserMaxConcurr ||
				got.userTPM != tc.wantUserTPM ||
				got.schoolRPM != tc.wantSchoolRPM ||
				got.schoolMaxConcurr != tc.wantSchoolConcurr ||
				got.schoolTPM != tc.wantSchoolTPM {
				t.Fatalf("resolved limits = %+v, want user=(rpm:%d,concurr:%d,tpm:%d) school=(rpm:%d,concurr:%d,tpm:%d)",
					got,
					tc.wantUserRPM, tc.wantUserMaxConcurr, tc.wantUserTPM,
					tc.wantSchoolRPM, tc.wantSchoolConcurr, tc.wantSchoolTPM,
				)
			}
		})
	}
}
