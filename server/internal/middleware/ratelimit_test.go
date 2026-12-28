package middleware

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func init() {
	gin.SetMode(gin.TestMode)
}

func TestBoundedRateLimiterWindowRetryAfterAndEviction(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	rl := NewBoundedRateLimiter(2, time.Minute, 3)
	rl.SetClock(func() time.Time { return now })

	if ok, retry := rl.Allow("k1"); !ok || retry != 0 {
		t.Fatalf("1st request should pass, got ok=%v retry=%v", ok, retry)
	}
	if ok, retry := rl.Allow("k1"); !ok || retry != 0 {
		t.Fatalf("2nd request should pass, got ok=%v retry=%v", ok, retry)
	}
	if ok, retry := rl.Allow("k1"); ok || retry < 59*time.Second {
		t.Fatalf("3rd request should be denied with ~60s retryAfter, got ok=%v retry=%v", ok, retry)
	}

	// Advancing past window allows again
	now = now.Add(61 * time.Second)
	if ok, _ := rl.Allow("k1"); !ok {
		t.Fatalf("request after window expiry should pass")
	}

	// Hard maxEntries cap prevents unbounded memory growth under random key flooding
	for i := range 20 {
		now = now.Add(time.Second)
		_, _ = rl.Allow(fmt.Sprintf("flood-%d", i))
	}
	if rl.Len() > 3 {
		t.Fatalf("expected bounded size <= 3, got %d", rl.Len())
	}

	rl.Reset()
	if rl.Len() != 0 {
		t.Fatalf("expected Len()=0 after Reset(), got %d", rl.Len())
	}
}

func TestBoundedRateLimiterConcurrentSafety(t *testing.T) {
	rl := NewBoundedRateLimiter(50, time.Minute, 200)
	var wg sync.WaitGroup
	for g := range 16 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range 40 {
				_, _ = rl.Allow(fmt.Sprintf("key-%d-%d", id%4, i%10))
			}
		}(g)
	}
	wg.Wait()
	if rl.Len() == 0 || rl.Len() > 200 {
		t.Fatalf("unexpected bucket count after concurrent access: %d", rl.Len())
	}
}

func TestRateLimitMiddlewareTrustedIPAndDualDimension(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	ipLimiter := NewBoundedRateLimiter(3, time.Minute, 100)
	ipLimiter.SetClock(func() time.Time { return now })
	targetLimiter := NewBoundedRateLimiter(2, time.Minute, 100)
	targetLimiter.SetClock(func() time.Time { return now })

	r := gin.New()
	if err := r.SetTrustedProxies(nil); err != nil {
		t.Fatalf("SetTrustedProxies(nil): %v", err)
	}

	r.POST("/login", RateLimitMiddleware(RateLimitConfig{
		Scope:         "login",
		IPLimiter:     ipLimiter,
		TargetLimiter: targetLimiter,
		TargetKey:     JSONEmailKey,
		Message:       "Too many login attempts.",
	}), func(c *gin.Context) {
		// Verify request body was preserved after JSONEmailKey peeked it
		var body struct {
			Email string `json:"email"`
		}
		if err := c.ShouldBindJSON(&body); err != nil || body.Email == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "body lost"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"email": body.Email, "ip": c.ClientIP()})
	})

	doReq := func(remoteAddr, spoofedXFF, spoofedCF, email string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/login", bytes.NewBufferString(fmt.Sprintf(`{"email":%q}`, email)))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = remoteAddr
		if spoofedXFF != "" {
			req.Header.Set("X-Forwarded-For", spoofedXFF)
		}
		if spoofedCF != "" {
			req.Header.Set("CF-Connecting-IP", spoofedCF)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// 1. Target account dimension blocks 3rd attempt even from different IPs
	if w := doReq("198.51.100.1:1234", "", "", "alice@school.edu"); w.Code != http.StatusOK {
		t.Fatalf("1st alice attempt expected 200, got %d (%s)", w.Code, w.Body.String())
	}
	if w := doReq("198.51.100.2:1234", "", "", "ALICE@school.edu"); w.Code != http.StatusOK {
		t.Fatalf("2nd alice attempt expected 200, got %d (%s)", w.Code, w.Body.String())
	}
	w3 := doReq("198.51.100.3:1234", "", "", "alice@school.edu")
	if w3.Code != http.StatusTooManyRequests {
		t.Fatalf("3rd alice attempt expected 429, got %d (%s)", w3.Code, w3.Body.String())
	}
	retrySecs, err := strconv.Atoi(w3.Header().Get("Retry-After"))
	if err != nil || retrySecs < 1 {
		t.Fatalf("expected valid Retry-After header >= 1, got %q", w3.Header().Get("Retry-After"))
	}
	var errResp struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w3.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "RATE_LIMITED" {
		t.Fatalf("expected RATE_LIMITED error envelope, got %s", w3.Body.String())
	}

	// 2. Spoofing X-Forwarded-For / CF-Connecting-IP cannot bypass IP rate limit when TrustedProxies is nil
	for i := range 3 {
		w := doReq("203.0.113.9:5555", fmt.Sprintf("1.2.3.%d", i+1), fmt.Sprintf("9.8.7.%d", i+1), fmt.Sprintf("user%d@school.edu", i))
		if w.Code != http.StatusOK {
			t.Fatalf("IP attempt %d expected 200, got %d (%s)", i+1, w.Code, w.Body.String())
		}
	}
	wSpoof := doReq("203.0.113.9:5555", "8.8.8.8", "1.1.1.1", "fresh@school.edu")
	if wSpoof.Code != http.StatusTooManyRequests {
		t.Fatalf("4th attempt from same RemoteAddr with spoofed XFF/CF headers must return 429, got %d", wSpoof.Code)
	}
}

func TestRateLimitMiddlewareAuthenticatedUserKey(t *testing.T) {
	userLimiter := NewBoundedRateLimiter(2, time.Minute, 100)
	r := gin.New()
	_ = r.SetTrustedProxies(nil)

	r.POST("/redeem", func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "usr_parent_1", Role: "parent"})
		c.Next()
	}, RateLimitMiddleware(RateLimitConfig{
		Scope:         "parent-redeem",
		TargetLimiter: userLimiter,
		TargetKey:     AuthenticatedUserKey,
	}), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	for i := range 2 {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/redeem", nil)
		req.RemoteAddr = fmt.Sprintf("10.0.0.%d:1234", i+1)
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("attempt %d expected 200, got %d", i+1, w.Code)
		}
	}

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/redeem", nil)
	req.RemoteAddr = "10.0.0.99:1234"
	r.ServeHTTP(w, req)
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("3rd attempt for same authenticated user expected 429, got %d", w.Code)
	}
}

func TestBoundedRateLimiterFullCapacityO1LRUEvictionOrder(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	rl := NewBoundedRateLimiter(5, time.Minute, 3)
	rl.SetClock(func() time.Time { return now })

	// Insert k1, k2, k3
	_, _ = rl.Allow("k1")
	now = now.Add(time.Second)
	_, _ = rl.Allow("k2")
	now = now.Add(time.Second)
	_, _ = rl.Allow("k3")
	now = now.Add(time.Second)

	// Touch k1 so k2 becomes the LRU oldest entry
	_, _ = rl.Allow("k1")
	now = now.Add(time.Second)

	// Insert k4 -> must evict k2 in O(1), keeping k1, k3, k4
	_, _ = rl.Allow("k4")
	if rl.Len() != 3 {
		t.Fatalf("expected Len()=3, got %d", rl.Len())
	}
	rl.mu.Lock()
	_, hasK1 := rl.buckets["k1"]
	_, hasK2 := rl.buckets["k2"]
	_, hasK3 := rl.buckets["k3"]
	_, hasK4 := rl.buckets["k4"]
	lruLen := rl.lru.Len()
	rl.mu.Unlock()

	if !hasK1 || hasK2 || !hasK3 || !hasK4 {
		t.Fatalf("expected k2 evicted and k1/k3/k4 retained, got k1=%v k2=%v k3=%v k4=%v", hasK1, hasK2, hasK3, hasK4)
	}
	if lruLen != 3 {
		t.Fatalf("expected lru.Len()=3 matching map size, got %d", lruLen)
	}

	// Flood 500 active keys within window -> capacity must stay strictly <= 3
	for i := range 500 {
		_, _ = rl.Allow(fmt.Sprintf("active-flood-%d", i))
	}
	if rl.Len() != 3 {
		t.Fatalf("expected Len()=3 after active flood, got %d", rl.Len())
	}
}

func TestRateLimitMiddlewareOversizedJSONReturns413AndExactLimitSucceeds(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	emailTargetRL := NewBoundedRateLimiter(1, time.Minute, 100)
	emailTargetRL.SetClock(func() time.Time { return now })
	tokenTargetRL := NewBoundedRateLimiter(1, time.Minute, 100)
	tokenTargetRL.SetClock(func() time.Time { return now })

	r := gin.New()
	_ = r.SetTrustedProxies(nil)

	emailHandlerCalls := 0
	r.POST("/login", RateLimitMiddleware(RateLimitConfig{
		Scope:         "auth-login",
		TargetLimiter: emailTargetRL,
		TargetKey:     JSONEmailKey,
	}), func(c *gin.Context) {
		emailHandlerCalls++
		var body struct {
			Email string `json:"email"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"code": "INVALID_JSON"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"email": body.Email})
	})

	tokenHandlerCalls := 0
	r.POST("/reset", RateLimitMiddleware(RateLimitConfig{
		Scope:         "auth-reset",
		TargetLimiter: tokenTargetRL,
		TargetKey:     JSONTokenDigestKey,
	}), func(c *gin.Context) {
		tokenHandlerCalls++
		var body struct {
			Token string `json:"token"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"code": "INVALID_JSON"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"token": body.Token})
	})

	// 1. Oversized padded JSON (> AuthJSONBodyLimitBytes) must return 413 PAYLOAD_TOO_LARGE and not invoke downstream handler
	oversizedEmail := `{"email":"alice@school.edu","pad":"` + strings.Repeat("a", int(AuthJSONBodyLimitBytes)) + `"}`
	req1 := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(oversizedEmail))
	req1.Header.Set("Content-Type", "application/json")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w1.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("expected 413 PAYLOAD_TOO_LARGE for oversized login, got %d: %s", w1.Code, w1.Body.String())
	}
	if emailHandlerCalls != 0 {
		t.Fatalf("downstream handler must not be called on 413, got %d calls", emailHandlerCalls)
	}

	// 2. Chunked request (ContentLength = -1) exceeding limit must also return 413 PAYLOAD_TOO_LARGE
	oversizedToken := `{"token":"reset-tok-123"}` + strings.Repeat(" ", int(AuthJSONBodyLimitBytes))
	req2 := httptest.NewRequest(http.MethodPost, "/reset", io.NopCloser(strings.NewReader(oversizedToken)))
	req2.ContentLength = -1
	req2.Header.Set("Content-Type", "application/json")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w2.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("expected 413 PAYLOAD_TOO_LARGE for chunked oversized reset, got %d: %s", w2.Code, w2.Body.String())
	}
	if tokenHandlerCalls != 0 {
		t.Fatalf("downstream token handler must not be called on 413, got %d calls", tokenHandlerCalls)
	}

	// 3. Payload with exact AuthJSONBodyLimitBytes succeeds, triggers target limiter, and preserves body for downstream
	prefix := `{"email":"exact@school.edu"}`
	exactPayload := prefix + strings.Repeat(" ", int(AuthJSONBodyLimitBytes)-len(prefix))
	if int64(len(exactPayload)) != AuthJSONBodyLimitBytes {
		t.Fatalf("unexpected exact payload size: %d", len(exactPayload))
	}
	req3 := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(exactPayload))
	req3.Header.Set("Content-Type", "application/json")
	w3 := httptest.NewRecorder()
	r.ServeHTTP(w3, req3)
	if w3.Code != http.StatusOK {
		t.Fatalf("exact-limit legal JSON expected 200, got %d: %s", w3.Code, w3.Body.String())
	}
	// Second request with same email hits target rate limit (429)
	req4 := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(exactPayload))
	req4.Header.Set("Content-Type", "application/json")
	w4 := httptest.NewRecorder()
	r.ServeHTTP(w4, req4)
	if w4.Code != http.StatusTooManyRequests {
		t.Fatalf("2nd exact-limit request for same email expected 429, got %d: %s", w4.Code, w4.Body.String())
	}

	// 4. Malformed JSON or missing target field within limit passes through to handler (400 / 200) without panic
	reqBad := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(`{"email":`))
	reqBad.Header.Set("Content-Type", "application/json")
	wBad := httptest.NewRecorder()
	r.ServeHTTP(wBad, reqBad)
	if wBad.Code != http.StatusBadRequest {
		t.Fatalf("malformed JSON expected 400 from handler, got %d: %s", wBad.Code, wBad.Body.String())
	}
}

func TestRateLimitMiddlewareStudentNoUnifiedBucket(t *testing.T) {
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	ipLimiter := NewBoundedRateLimiter(60, 15*time.Minute, 100)
	ipLimiter.SetClock(func() time.Time { return now })
	targetLimiter := NewBoundedRateLimiter(3, 15*time.Minute, 100)
	targetLimiter.SetClock(func() time.Time { return now })

	r := gin.New()
	_ = r.SetTrustedProxies(nil)
	r.POST("/login", RateLimitMiddleware(RateLimitConfig{
		Scope:         "auth-login",
		IPLimiter:     ipLimiter,
		TargetLimiter: targetLimiter,
		TargetKey:     JSONEmailKey,
		Message:       "Too many login attempts.",
	}), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	doLogin := func(ip, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = ip + ":12345"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// All three variants target the same student number S20250901 across different scopes/formats
	payloads := []string{
		`{"studentNo":"S20250901","password":"wrong"}`,
		`{"studentNo":"  s20250901 ","schoolCode":"SCH01","password":"wrong"}`,
		`{"identifier":"SCH02:S20250901","classCode":"CLS-101","password":"wrong"}`,
	}
	for i, body := range payloads {
		w := doLogin(fmt.Sprintf("198.51.100.%d", i+1), body)
		if w.Code != http.StatusOK {
			t.Fatalf("attempt %d expected 200, got %d (%s)", i+1, w.Code, w.Body.String())
		}
	}

	// 4th attempt switching schoolCode:studentNo again must hit the shared target bucket -> 429 RATE_LIMITED
	w4 := doLogin("198.51.100.99", `{"identifier":"SCH99 : s20250901 ","password":"wrong"}`)
	if w4.Code != http.StatusTooManyRequests || !strings.Contains(w4.Body.String(), "RATE_LIMITED") {
		t.Fatalf("4th studentNo variant expected 429 RATE_LIMITED, got %d: %s", w4.Code, w4.Body.String())
	}

	// Existing email & phone target keys remain unaffected
	for i := range 3 {
		if w := doLogin(fmt.Sprintf("203.0.113.%d", i+1), `{"phone":"13800138000","password":"wrong"}`); w.Code != http.StatusOK {
			t.Fatalf("phone attempt %d expected 200, got %d", i+1, w.Code)
		}
	}
	if w := doLogin("203.0.113.99", `{"phone":"13800138000","password":"wrong"}`); w.Code != http.StatusTooManyRequests {
		t.Fatalf("4th phone attempt expected 429, got %d", w.Code)
	}
}
