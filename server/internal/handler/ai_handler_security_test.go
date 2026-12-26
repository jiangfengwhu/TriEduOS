package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type aiSecurityStubSessionStore struct{}

func (s *aiSecurityStubSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	parts := strings.Split(rawToken, ":")
	if len(parts) != 3 || parts[0] != "tok" || parts[1] == "" || parts[2] == "" {
		return nil, nil
	}
	return &auth.AuthUser{
		ID:          parts[1],
		SchoolID:    "school-sec-1",
		Role:        parts[2],
		Email:       parts[1] + "@school.edu",
		DisplayName: parts[1],
		IsDemo:      strings.HasPrefix(parts[1], "demo-"),
	}, nil
}

func newAISecurityTestEngine(t *testing.T, isProd bool, aiCfg config.AIConfig) (*gin.Engine, *AIHandler) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistry(aiCfg, nil)
	aiRepo := repository.NewAIRepository(nil)
	aiSvc := service.NewAIService(reg, aiRepo, nil, nil, nil)
	sessions := &aiSecurityStubSessionStore{}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
	h := NewAIHandler(aiSvc, authenticator, isProd)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)
	return engine, h
}

func signTestRoleToken(t *testing.T, userID, role string) string {
	t.Helper()
	return "tok:" + userID + ":" + role
}

func doAISecurityRequest(engine *gin.Engine, method, path string, body any, token string) *httptest.ResponseRecorder {
	var reader *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	return rec
}

func decodeAIErrorCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("failed to decode JSON error body %q: %v", rec.Body.String(), err)
	}
	return payload.Error.Code
}

func TestAIHandler_AuthAndRBAC(t *testing.T) {
	engine, _ := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})

	studentToken := signTestRoleToken(t, "stu-1", "student")
	parentToken := signTestRoleToken(t, "par-1", "parent")
	teacherToken := signTestRoleToken(t, "tch-1", "teacher")
	adminToken := signTestRoleToken(t, "adm-1", "admin")

	// 1. Unauthenticated requests must return 401 UNAUTHORIZED for all 3 core AI routes.
	unauthCases := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{"providers", http.MethodGet, "/api/ai/providers", nil},
		{"test", http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}},
		{"chat", http.MethodPost, "/api/ai/chat", map[string]any{"provider": "mock", "messages": []map[string]any{{"role": "user", "content": "hi"}}}},
	}
	for _, tc := range unauthCases {
		t.Run("unauthenticated/"+tc.name, func(t *testing.T) {
			rec := doAISecurityRequest(engine, tc.method, tc.path, tc.body, "")
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("expected 401 for unauthenticated %s %s, got %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
			}
			if code := decodeAIErrorCode(t, rec); code != "UNAUTHORIZED" {
				t.Fatalf("expected UNAUTHORIZED, got %q", code)
			}
		})
	}

	// Invalid token must also return 401.
	badTokRec := doAISecurityRequest(engine, http.MethodGet, "/api/ai/providers", nil, "not.a.valid.jwt")
	if badTokRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid token, got %d %s", badTokRec.Code, badTokRec.Body.String())
	}

	// 2. All /api/school/ai-settings* routes are admin-only (403 FORBIDDEN for teacher/student/parent and demo admin),
	// while POST /api/ai/test allows student/parent to test mock or explicit personal BYOK apiKey
	// and rejects empty apiKey for external providers with 400 VALIDATION_ERROR (no probing server/school keys).
	demoAdminToken := signTestRoleToken(t, "demo-adm-1", "admin")
	schoolRoutes := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{"get", http.MethodGet, "/api/school/ai-settings", nil},
		{"put", http.MethodPut, "/api/school/ai-settings", map[string]any{"provider": "openai", "apiKey": "sk-test", "isEnabled": true}},
		{"delete", http.MethodDelete, "/api/school/ai-settings", nil},
		{"test", http.MethodPost, "/api/school/ai-settings/test", map[string]any{"provider": "openai", "apiKey": "sk-test"}},
	}
	for _, tc := range []struct {
		role  string
		token string
	}{
		{"teacher", teacherToken},
		{"student", studentToken},
		{"parent", parentToken},
	} {
		for _, rt := range schoolRoutes {
			t.Run("school_settings_forbidden/"+tc.role+"/"+rt.name, func(t *testing.T) {
				rec := doAISecurityRequest(engine, rt.method, rt.path, rt.body, tc.token)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("expected 403 for %s on %s %s, got %d %s", tc.role, rt.method, rt.path, rec.Code, rec.Body.String())
				}
				if code := decodeAIErrorCode(t, rec); code != "FORBIDDEN" {
					t.Fatalf("expected FORBIDDEN, got %q", code)
				}
			})
		}
	}

	// Demo admin must also be rejected with 403 Forbidden by SchoolAISettingsService.
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	schoolSvc := service.NewSchoolAISettingsService(nil, ai.NewSecretCipher("test-key", "jwt"), reg, false)
	demoEngine, demoHandler := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})
	demoHandler.SetSchoolSettingsService(schoolSvc)
	for _, rt := range schoolRoutes {
		t.Run("school_settings_forbidden/demo_admin/"+rt.name, func(t *testing.T) {
			rec := doAISecurityRequest(demoEngine, rt.method, rt.path, rt.body, demoAdminToken)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("expected 403 for demo admin on %s %s, got %d %s", rt.method, rt.path, rec.Code, rec.Body.String())
			}
			if code := decodeAIErrorCode(t, rec); code != "FORBIDDEN" {
				t.Fatalf("expected FORBIDDEN, got %q", code)
			}
		})
	}
	if rec := doAISecurityRequest(demoEngine, http.MethodGet, "/api/school/ai-settings", nil, adminToken); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for non-demo admin GET /api/school/ai-settings, got %d %s", rec.Code, rec.Body.String())
	}

	for _, tc := range []struct {
		role  string
		token string
	}{
		{"student", studentToken},
		{"parent", parentToken},
	} {
		t.Run("personal_test_requires_explicit_key/"+tc.role, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "openai"}, tc.token)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for %s on POST /api/ai/test without apiKey, got %d %s", tc.role, rec.Code, rec.Body.String())
			}
			if code := decodeAIErrorCode(t, rec); code != "VALIDATION_ERROR" {
				t.Fatalf("expected VALIDATION_ERROR, got %q", code)
			}
		})
		t.Run("personal_test_mock_allowed/"+tc.role, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, tc.token)
			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 for %s on POST /api/ai/test with mock, got %d %s", tc.role, rec.Code, rec.Body.String())
			}
		})
	}

	// 3. Authenticated roles have proper access to permitted endpoints.
	if rec := doAISecurityRequest(engine, http.MethodGet, "/api/ai/providers", nil, studentToken); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for student GET /api/ai/providers, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "mock",
		"messages": []map[string]any{{"role": "user", "content": "请讲解勾股定理"}},
	}, studentToken); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for student POST /api/ai/chat, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for teacher POST /api/ai/test, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, adminToken); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin POST /api/ai/test, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestAIHandler_PerUserRateLimiting(t *testing.T) {
	engine, h := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})
	h.SetRateLimits(2, 2, time.Minute)

	teacher1 := signTestRoleToken(t, "tch-rl-1", "teacher")
	teacher2 := signTestRoleToken(t, "tch-rl-2", "teacher")
	student1 := signTestRoleToken(t, "stu-rl-1", "student")
	student2 := signTestRoleToken(t, "stu-rl-2", "student")

	// /api/ai/test per-user rate limit
	for i := range 2 {
		rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacher1)
		if rec.Code != http.StatusOK {
			t.Fatalf("teacher1 request %d expected 200, got %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
	rec3 := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacher1)
	if rec3.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec3) != "RATE_LIMITED" {
		t.Fatalf("teacher1 3rd /api/ai/test expected 429 RATE_LIMITED, got %d %s", rec3.Code, rec3.Body.String())
	}
	// Separate user must not be impacted by teacher1's rate limit.
	recOther := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacher2)
	if recOther.Code != http.StatusOK {
		t.Fatalf("teacher2 expected 200 (independent quota), got %d %s", recOther.Code, recOther.Body.String())
	}

	// /api/ai/chat per-user rate limit
	chatPayload := map[string]any{
		"provider": "mock",
		"messages": []map[string]any{{"role": "user", "content": "hello"}},
	}
	for i := range 2 {
		rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, student1)
		if rec.Code != http.StatusOK {
			t.Fatalf("student1 chat %d expected 200, got %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
	chat3 := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, student1)
	if chat3.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, chat3) != "RATE_LIMITED" {
		t.Fatalf("student1 3rd /api/ai/chat expected 429 RATE_LIMITED, got %d %s", chat3.Code, chat3.Body.String())
	}
	chatOther := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, student2)
	if chatOther.Code != http.StatusOK {
		t.Fatalf("student2 expected 200 (independent quota), got %d %s", chatOther.Code, chatOther.Body.String())
	}
}

func TestAIHandler_BaseURLValidationAndKeyIsolation(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	engine, h := newAISecurityTestEngine(t, true, config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-server-prod-secret-do-not-leak",
		OpenAIBaseURL:   "https://api.openai.com/v1",
	})
	h.SetRateLimits(50, 50, time.Minute)

	teacherToken := signTestRoleToken(t, "tch-sec-1", "teacher")
	studentToken := signTestRoleToken(t, "stu-sec-1", "student")

	badURLs := []string{
		"http://api.openai.com/v1",
		"https://127.0.0.1:8080/v1",
		"https://[::1]/v1",
		"https://10.0.0.1/v1",
		"https://172.16.0.1/v1",
		"https://192.168.1.1/v1",
		"https://169.254.169.254/latest/meta-data",
		"https://[::ffff:169.254.169.254]/v1",
		"https://user:pass@api.openai.com/v1",
	}

	for _, badURL := range badURLs {
		t.Run("test_invalid_baseUrl/"+badURL, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{
				"provider": "openai",
				"apiKey":   "sk-caller",
				"baseUrl":  badURL,
			}, teacherToken)
			if rec.Code != http.StatusBadRequest || decodeAIErrorCode(t, rec) != ai.ErrCodeInvalidBaseURL {
				t.Fatalf("POST /api/ai/test with %q expected 400 INVALID_BASE_URL, got %d %s", badURL, rec.Code, rec.Body.String())
			}
		})

		t.Run("chat_invalid_baseUrl/"+badURL, func(t *testing.T) {
			rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
				"provider": "openai",
				"apiKey":   "sk-caller",
				"baseUrl":  badURL,
				"messages": []map[string]any{{"role": "user", "content": "hi"}},
			}, studentToken)
			if rec.Code != http.StatusBadRequest || decodeAIErrorCode(t, rec) != ai.ErrCodeInvalidBaseURL {
				t.Fatalf("POST /api/ai/chat with %q expected 400 INVALID_BASE_URL, got %d %s", badURL, rec.Code, rec.Body.String())
			}
		})
	}

	// Custom public HTTPS baseUrl without apiKey must return 400 CUSTOM_ENDPOINT_REQUIRES_API_KEY
	// and never fall back to server OPENAI_API_KEY.
	recTest := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{
		"provider": "openai",
		"baseUrl":  "https://attacker-proxy.example.com/v1",
	}, teacherToken)
	if recTest.Code != http.StatusBadRequest || decodeAIErrorCode(t, recTest) != ai.ErrCodeCustomEndpointRequiresAPIKey {
		t.Fatalf("POST /api/ai/test custom baseUrl without apiKey expected 400 CUSTOM_ENDPOINT_REQUIRES_API_KEY, got %d %s", recTest.Code, recTest.Body.String())
	}

	recChat := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "openai",
		"baseUrl":  "https://attacker-proxy.example.com/v1",
		"messages": []map[string]any{{"role": "user", "content": "hi"}},
	}, studentToken)
	if recChat.Code != http.StatusBadRequest || decodeAIErrorCode(t, recChat) != ai.ErrCodeCustomEndpointRequiresAPIKey {
		t.Fatalf("POST /api/ai/chat custom baseUrl without apiKey expected 400 CUSTOM_ENDPOINT_REQUIRES_API_KEY, got %d %s", recChat.Code, recChat.Body.String())
	}
}

func TestAIHandler_SetRateLimitsDynamicReconfigureAfterRegisterRoutes(t *testing.T) {
	engine, h := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})
	teacherToken := signTestRoleToken(t, "tch-reconf-1", "teacher")
	studentToken := signTestRoleToken(t, "stu-reconf-1", "student")
	chatPayload := map[string]any{
		"provider": "mock",
		"messages": []map[string]any{{"role": "user", "content": "hello"}},
	}

	// RegisterRoutes has already been called; overriding limits afterwards must take effect immediately.
	h.SetRateLimits(1, 1, time.Minute)
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("1st /api/ai/test expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec) != "RATE_LIMITED" {
		t.Fatalf("2nd /api/ai/test expected 429 RATE_LIMITED, got %d %s", rec.Code, rec.Body.String())
	}

	// Reconfiguring again must reset window counters and apply the new quotas immediately.
	h.SetRateLimits(2, 3, time.Minute)
	for i := range 2 {
		rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken)
		if rec.Code != http.StatusOK {
			t.Fatalf("post-reconfig /api/ai/test request %d expected 200, got %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec) != "RATE_LIMITED" {
		t.Fatalf("post-reconfig 3rd /api/ai/test expected 429 RATE_LIMITED, got %d %s", rec.Code, rec.Body.String())
	}

	for i := range 3 {
		rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, studentToken)
		if rec.Code != http.StatusOK {
			t.Fatalf("post-reconfig /api/ai/chat request %d expected 200, got %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, studentToken); rec.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec) != "RATE_LIMITED" {
		t.Fatalf("post-reconfig 4th /api/ai/chat expected 429 RATE_LIMITED, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestAIHandler_RateLimitPreciseRetryAfter(t *testing.T) {
	engine, h := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})
	window := 30 * time.Second
	h.SetRateLimits(1, 1, window)

	var clockMu sync.Mutex
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	h.testLimiter.Load().SetClock(func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	})

	teacherToken := signTestRoleToken(t, "tch-retry-1", "teacher")

	// First request succeeds at t0.
	if rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("1st request expected 200, got %d %s", rec.Code, rec.Body.String())
	}

	// Advance 12.5s -> 17.5s remaining -> Retry-After must be ceil(17.5) = 18s (not full 30s window).
	clockMu.Lock()
	now = now.Add(12500 * time.Millisecond)
	clockMu.Unlock()

	rec2 := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken)
	if rec2.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec2) != "RATE_LIMITED" {
		t.Fatalf("2nd request expected 429 RATE_LIMITED, got %d %s", rec2.Code, rec2.Body.String())
	}
	retryAfter2, err := strconv.Atoi(rec2.Header().Get("Retry-After"))
	if err != nil {
		t.Fatalf("expected integer Retry-After header, got %q: %v", rec2.Header().Get("Retry-After"), err)
	}
	if retryAfter2 != 18 || retryAfter2 < 1 || retryAfter2 > int(window.Seconds()) {
		t.Fatalf("expected precise Retry-After=18 (in [1,%d]), got %d", int(window.Seconds()), retryAfter2)
	}

	// Advance to 29.5s elapsed -> 0.5s remaining -> Retry-After must be clamped to minimum 1s.
	clockMu.Lock()
	now = now.Add(17 * time.Second)
	clockMu.Unlock()

	rec3 := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken)
	if rec3.Code != http.StatusTooManyRequests || decodeAIErrorCode(t, rec3) != "RATE_LIMITED" {
		t.Fatalf("3rd request expected 429 RATE_LIMITED, got %d %s", rec3.Code, rec3.Body.String())
	}
	if got := rec3.Header().Get("Retry-After"); got != "1" {
		t.Fatalf("expected minimum Retry-After=1, got %q", got)
	}

	// Advance past window expiry -> request is allowed again.
	clockMu.Lock()
	now = now.Add(1 * time.Second)
	clockMu.Unlock()

	if rec4 := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken); rec4.Code != http.StatusOK {
		t.Fatalf("request after window expiry expected 200, got %d %s", rec4.Code, rec4.Body.String())
	}
}

func TestAIHandler_RateLimitConcurrentUserIsolationAndReconfigure(t *testing.T) {
	engine, h := newAISecurityTestEngine(t, false, config.AIConfig{DefaultProvider: "mock"})
	h.SetRateLimits(3, 3, time.Minute)

	// Verify independent per-user quotas under concurrent requests from the same client IP.
	const numUsers = 8
	const reqsPerUser = 5
	var wg sync.WaitGroup
	okCounts := make([]int, numUsers)
	rlCounts := make([]int, numUsers)

	for u := range numUsers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			tok := signTestRoleToken(t, fmt.Sprintf("tch-conc-%d", idx), "teacher")
			for range reqsPerUser {
				rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, tok)
				switch rec.Code {
				case http.StatusOK:
					okCounts[idx]++
				case http.StatusTooManyRequests:
					rlCounts[idx]++
				default:
					t.Errorf("user %d unexpected status %d: %s", idx, rec.Code, rec.Body.String())
				}
			}
		}(u)
	}
	wg.Wait()

	for u := range numUsers {
		if okCounts[u] != 3 || rlCounts[u] != 2 {
			t.Fatalf("user %d expected 3 OK and 2 rate-limited, got %d OK and %d rate-limited", u, okCounts[u], rlCounts[u])
		}
	}

	// Verify concurrent SetRateLimits calls alongside live requests do not race or panic.
	done := make(chan struct{})
	var reconfWG sync.WaitGroup
	reconfWG.Add(1)
	go func() {
		defer reconfWG.Done()
		for i := range 20 {
			h.SetRateLimits((i%3)+1, (i%3)+1, time.Minute)
		}
		close(done)
	}()

	var reqWG sync.WaitGroup
	for u := range 4 {
		reqWG.Add(1)
		go func(idx int) {
			defer reqWG.Done()
			tok := signTestRoleToken(t, fmt.Sprintf("stu-race-%d", idx), "student")
			chatPayload := map[string]any{
				"provider": "mock",
				"messages": []map[string]any{{"role": "user", "content": "hi"}},
			}
			for {
				select {
				case <-done:
					return
				default:
					rec := doAISecurityRequest(engine, http.MethodPost, "/api/ai/chat", chatPayload, tok)
					if rec.Code != http.StatusOK && rec.Code != http.StatusTooManyRequests {
						t.Errorf("unexpected status during concurrent reconfigure: %d %s", rec.Code, rec.Body.String())
						return
					}
				}
			}
		}(u)
	}
	reconfWG.Wait()
	reqWG.Wait()
}
