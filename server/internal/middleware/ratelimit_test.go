package middleware

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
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
	for i := 0; i < 20; i++ {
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
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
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
	for i := 0; i < 3; i++ {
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

	for i := 0; i < 2; i++ {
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
