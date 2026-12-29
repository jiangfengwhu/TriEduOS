package middleware

import (
	"bytes"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const (
	// DefaultMaxRateLimitEntries caps the number of distinct keys tracked in memory
	// to prevent memory exhaustion under random IP or email flooding.
	DefaultMaxRateLimitEntries = 10000
	// AuthJSONBodyLimitBytes is the shared maximum JSON request body size (16 KiB)
	// enforced by both rate-limit body peeking and public auth handlers.
	AuthJSONBodyLimitBytes    int64 = 16 << 10
	defaultPeekBodyLimitBytes       = AuthJSONBodyLimitBytes
	maxLazyStaleEvictions           = 4
)

type rateLimitBucket struct {
	key        string
	timestamps []time.Time
	lastSeen   time.Time
	elem       *list.Element
}

// BoundedRateLimiter is a concurrency-safe, fixed-capacity sliding-window rate limiter
// with O(1) LRU stale-entry and oldest-entry eviction.
type BoundedRateLimiter struct {
	mu          sync.Mutex
	maxRequests int
	window      time.Duration
	maxEntries  int
	buckets     map[string]*rateLimitBucket
	lru         *list.List
	now         func() time.Time
}

// NewBoundedRateLimiter creates a sliding-window limiter allowing at most maxRequests
// within window per key, storing at most maxEntries distinct keys in memory.
func NewBoundedRateLimiter(maxRequests int, window time.Duration, maxEntries int) *BoundedRateLimiter {
	if maxRequests <= 0 {
		maxRequests = 10
	}
	if window <= 0 {
		window = time.Minute
	}
	if maxEntries <= 0 {
		maxEntries = DefaultMaxRateLimitEntries
	}
	return &BoundedRateLimiter{
		maxRequests: maxRequests,
		window:      window,
		maxEntries:  maxEntries,
		buckets:     make(map[string]*rateLimitBucket),
		lru:         list.New(),
		now:         func() time.Time { return time.Now().UTC() },
	}
}

// SetClock overrides the time source (intended for deterministic unit tests).
func (rl *BoundedRateLimiter) SetClock(fn func() time.Time) {
	if rl == nil || fn == nil {
		return
	}
	rl.mu.Lock()
	rl.now = fn
	rl.mu.Unlock()
}

// Reset clears all tracked rate-limit buckets.
func (rl *BoundedRateLimiter) Reset() {
	if rl == nil {
		return
	}
	rl.mu.Lock()
	rl.buckets = make(map[string]*rateLimitBucket)
	rl.lru = list.New()
	rl.mu.Unlock()
}

// Len returns the current number of tracked keys in memory.
func (rl *BoundedRateLimiter) Len() int {
	if rl == nil {
		return 0
	}
	rl.mu.Lock()
	defer rl.mu.Unlock()
	return len(rl.buckets)
}

// Allow checks and records a request for key.
// If denied, retryAfter indicates how long the caller should wait before retrying.
func (rl *BoundedRateLimiter) Allow(key string) (bool, time.Duration) {
	if rl == nil {
		return true, 0
	}
	k := strings.TrimSpace(key)
	if k == "" {
		return true, 0
	}

	now := rl.now()
	cutoff := now.Add(-rl.window)

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if rl.lru == nil {
		rl.lru = list.New()
	}

	// O(1) bounded tail expiration: LRU tail always holds the oldest lastSeen entry.
	for range maxLazyStaleEvictions {
		back := rl.lru.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*rateLimitBucket)
		if oldest.lastSeen.After(cutoff) {
			break
		}
		rl.lru.Remove(back)
		delete(rl.buckets, oldest.key)
	}

	b, exists := rl.buckets[k]
	if !exists {
		for len(rl.buckets) >= rl.maxEntries {
			back := rl.lru.Back()
			if back == nil {
				break
			}
			oldest := back.Value.(*rateLimitBucket)
			rl.lru.Remove(back)
			delete(rl.buckets, oldest.key)
		}
		b = &rateLimitBucket{
			key:        k,
			timestamps: make([]time.Time, 0, min(rl.maxRequests, 16)),
			lastSeen:   now,
		}
		b.elem = rl.lru.PushFront(b)
		rl.buckets[k] = b
	} else if b.elem != nil {
		rl.lru.MoveToFront(b.elem)
	}

	// Prune timestamps outside the active window.
	kept := b.timestamps[:0]
	for _, ts := range b.timestamps {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	b.timestamps = kept
	b.lastSeen = now

	if len(b.timestamps) >= rl.maxRequests {
		retryAfter := max(b.timestamps[0].Add(rl.window).Sub(now), time.Second)
		return false, retryAfter
	}

	b.timestamps = append(b.timestamps, now)
	return true, 0
}

// TargetKeyFunc extracts an optional secondary rate-limit dimension (e.g. email, user ID, token hash)
// from the incoming Gin request.
type TargetKeyFunc func(c *gin.Context) string

// RateLimitConfig configures a dual-dimension (trusted client IP + target identifier) rate limiter.
type RateLimitConfig struct {
	Scope         string
	IPLimiter     *BoundedRateLimiter
	TargetLimiter *BoundedRateLimiter
	TargetKey     TargetKeyFunc
	Message       string
}

// RateLimitMiddleware enforces dual-dimension rate limiting using Gin's trusted c.ClientIP()
// and an optional target identifier (account email, authenticated user ID, or token digest).
// When exceeded, it sets Retry-After and aborts with HTTP 429 Too Many Requests.
func RateLimitMiddleware(cfg RateLimitConfig) gin.HandlerFunc {
	scope := strings.TrimSpace(cfg.Scope)
	if scope == "" {
		scope = "api"
	}
	msg := strings.TrimSpace(cfg.Message)
	if msg == "" {
		msg = "Too many requests. Please try again later."
	}

	return func(c *gin.Context) {
		clientIP := strings.TrimSpace(c.ClientIP())
		if cfg.IPLimiter != nil && clientIP != "" {
			allowed, retryAfter := cfg.IPLimiter.Allow(scope + ":ip:" + clientIP)
			if !allowed {
				abortRateLimited(c, retryAfter, msg)
				return
			}
		}

		if cfg.TargetLimiter != nil && cfg.TargetKey != nil {
			target := strings.TrimSpace(cfg.TargetKey(c))
			if c.IsAborted() {
				return
			}
			if target != "" {
				allowed, retryAfter := cfg.TargetLimiter.Allow(scope + ":target:" + target)
				if !allowed {
					abortRateLimited(c, retryAfter, msg)
					return
				}
			}
		}

		c.Next()
	}
}

func abortRateLimited(c *gin.Context, retryAfter time.Duration, message string) {
	secs := max(int(math.Ceil(retryAfter.Seconds())), 1)
	c.Header("Retry-After", strconv.Itoa(secs))
	apierror.WriteError(c, apierror.TooManyRequests("RATE_LIMITED", message), true)
}

// AuthenticatedUserKey extracts the authenticated user ID from Gin context.
func AuthenticatedUserKey(c *gin.Context) string {
	if user, ok := auth.CurrentUser(c); ok && user != nil {
		return strings.TrimSpace(user.ID)
	}
	return ""
}

// JSONEmailKey peeks a small JSON request body (restoring c.Request.Body for downstream handlers)
// and returns the normalized lowercase "email" field if present, falling back to "phone",
// canonical "student_no:<normalized>" (from "studentNo" or "schoolCode:studentNo" identifier),
// or lowercased "identifier".
func JSONEmailKey(c *gin.Context) string {
	raw, ok := peekJSONBody(c)
	if !ok {
		return ""
	}
	var payload struct {
		Email      string `json:"email"`
		Phone      string `json:"phone"`
		StudentNo  string `json:"studentNo"`
		Identifier string `json:"identifier"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	if v := strings.ToLower(strings.TrimSpace(payload.Email)); v != "" {
		return v
	}
	if v := strings.TrimSpace(payload.Phone); v != "" {
		return "phone:" + v
	}
	if stu := normalizeRateLimitStudentNo(payload.StudentNo); stu != "" {
		return "student_no:" + stu
	}
	ident := strings.TrimSpace(payload.Identifier)
	if ident == "" {
		return ""
	}
	if !strings.Contains(ident, "@") && strings.Contains(ident, ":") {
		if stu := normalizeRateLimitStudentNo(ident); stu != "" {
			return "student_no:" + stu
		}
	}
	return strings.ToLower(ident)
}

func normalizeRateLimitStudentNo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if !strings.Contains(trimmed, "@") && strings.Contains(trimmed, ":") {
		parts := strings.SplitN(trimmed, ":", 2)
		trimmed = strings.TrimSpace(parts[1])
	}
	return strings.ToLower(trimmed)
}

// JSONClaimKey peeks a small JSON request body for student account claim requests
// and returns a normalized key combining class/school code and student number to throttle brute-force enumeration.
func JSONClaimKey(c *gin.Context) string {
	raw, ok := peekJSONBody(c)
	if !ok {
		return ""
	}
	var payload struct {
		JoinCode    string `json:"joinCode"`
		SchoolCode  string `json:"schoolCode"`
		StudentNo   string `json:"studentNo"`
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	scope := strings.ToUpper(strings.TrimSpace(payload.JoinCode))
	if scope == "" {
		scope = strings.ToUpper(strings.TrimSpace(payload.SchoolCode))
	}
	stu := strings.ToLower(strings.TrimSpace(payload.StudentNo))
	if stu == "" {
		stu = strings.ToLower(strings.TrimSpace(payload.DisplayName))
	}
	if scope == "" && stu == "" {
		return ""
	}
	return scope + ":" + stu
}

// JSONTokenDigestKey peeks a small JSON request body (restoring c.Request.Body)
// and returns a SHA-256 hex prefix of the "token" field so raw reset tokens are never held in memory.
func JSONTokenDigestKey(c *gin.Context) string {
	raw, ok := peekJSONBody(c)
	if !ok {
		return ""
	}
	var payload struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	tok := strings.TrimSpace(payload.Token)
	if tok == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:16])
}

// SessionTokenDigestKey extracts the incoming session token (from Authorization: Bearer or
// the session cookie) and returns a SHA-256 hex prefix so raw session tokens are never held in memory.
func SessionTokenDigestKey(c *gin.Context) string {
	if c == nil || c.Request == nil {
		return ""
	}
	var tok string
	authHeader := strings.TrimSpace(c.Request.Header.Get("Authorization"))
	if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
		tok = strings.TrimSpace(authHeader[7:])
	}
	if tok == "" {
		if cookie, err := c.Request.Cookie(auth.DefaultSessionCookieName); err == nil {
			tok = strings.TrimSpace(cookie.Value)
		}
	}
	if tok == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:16])
}

func peekJSONBody(c *gin.Context) ([]byte, bool) {
	if c == nil || c.Request == nil || c.Request.Body == nil {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, defaultPeekBodyLimitBytes+1))
	if err != nil {
		return nil, false
	}
	if int64(len(raw)) > defaultPeekBodyLimitBytes {
		apierror.WriteError(
			c,
			apierror.PayloadTooLarge("PAYLOAD_TOO_LARGE", fmt.Sprintf("请求体大小超出限制（最大允许 %d 字节）", defaultPeekBodyLimitBytes)),
			true,
		)
		return nil, false
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(raw))
	return raw, len(bytes.TrimSpace(raw)) > 0
}

// AuthRateLimiters groups preconfigured dual-dimension rate-limit middlewares
// for authentication, password recovery, class invite redemption, and parent link redemption.
type AuthRateLimiters struct {
	Login           gin.HandlerFunc
	RefreshSession  gin.HandlerFunc
	Register        gin.HandlerFunc
	ClaimAccount    gin.HandlerFunc
	ForgotPassword  gin.HandlerFunc
	ResetPassword   gin.HandlerFunc
	ChangePassword  gin.HandlerFunc
	JoinClass       gin.HandlerFunc
	RedeemParent    gin.HandlerFunc
	SchoolBootstrap gin.HandlerFunc
	TeacherActivate gin.HandlerFunc
}

// NewDefaultAuthRateLimiters builds production-ready dual-dimension rate limiters.
// IP limits are sized to accommodate campus NAT environments while per-account/user limits
// strictly throttle targeted credential or 6-character code brute-force attempts.
func NewDefaultAuthRateLimiters() *AuthRateLimiters {
	return &AuthRateLimiters{
		Login: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-login",
			IPLimiter:     NewBoundedRateLimiter(60, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(10, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONEmailKey,
			Message:       "Too many login attempts. Please try again later.",
		}),
		RefreshSession: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-refresh",
			IPLimiter:     NewBoundedRateLimiter(60, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     SessionTokenDigestKey,
			Message:       "Too many session refresh attempts. Please try again later.",
		}),
		Register: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-register",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONEmailKey,
			Message:       "Too many registration attempts. Please try again later.",
		}),
		ClaimAccount: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-claim-student",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONClaimKey,
			Message:       "Too many account claim attempts. Please try again later.",
		}),
		ForgotPassword: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-forgot-password",
			IPLimiter:     NewBoundedRateLimiter(10, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONEmailKey,
			Message:       "Too many password reset requests. Please try again later.",
		}),
		ResetPassword: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-reset-password",
			IPLimiter:     NewBoundedRateLimiter(15, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONTokenDigestKey,
			Message:       "Too many password reset attempts. Please try again later.",
		}),
		ChangePassword: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-change-password",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     AuthenticatedUserKey,
			Message:       "Too many password change attempts. Please try again later.",
		}),
		JoinClass: RateLimitMiddleware(RateLimitConfig{
			Scope:         "class-join",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     AuthenticatedUserKey,
			Message:       "Too many class invite code attempts. Please try again later.",
		}),
		RedeemParent: RateLimitMiddleware(RateLimitConfig{
			Scope:         "parent-link-redeem",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     AuthenticatedUserKey,
			Message:       "Too many parent link code attempts. Please try again later.",
		}),
		SchoolBootstrap: RateLimitMiddleware(RateLimitConfig{
			Scope:         "school-bootstrap",
			IPLimiter:     NewBoundedRateLimiter(10, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONEmailKey,
			Message:       "Too many school initialization attempts. Please try again later.",
		}),
		TeacherActivate: RateLimitMiddleware(RateLimitConfig{
			Scope:         "teacher-activate",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONTokenDigestKey,
			Message:       "Too many teacher activation attempts. Please try again later.",
		}),
	}
}
