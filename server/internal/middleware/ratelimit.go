package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
	defaultPeekBodyLimitBytes  = 64 << 10 // 64 KiB for peeking JSON target key
)

type rateLimitBucket struct {
	timestamps []time.Time
	lastSeen   time.Time
}

// BoundedRateLimiter is a concurrency-safe, fixed-capacity sliding-window rate limiter
// with automatic stale-entry eviction and hard-cap oldest-entry eviction.
type BoundedRateLimiter struct {
	mu          sync.Mutex
	maxRequests int
	window      time.Duration
	maxEntries  int
	buckets     map[string]*rateLimitBucket
	now         func() time.Time
	lastCleanup time.Time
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
	now := time.Now().UTC()
	return &BoundedRateLimiter{
		maxRequests: maxRequests,
		window:      window,
		maxEntries:  maxEntries,
		buckets:     make(map[string]*rateLimitBucket),
		now:         func() time.Time { return time.Now().UTC() },
		lastCleanup: now,
	}
}

// SetClock overrides the time source (intended for deterministic unit tests).
func (rl *BoundedRateLimiter) SetClock(fn func() time.Time) {
	if rl == nil || fn == nil {
		return
	}
	rl.mu.Lock()
	rl.now = fn
	rl.lastCleanup = fn()
	rl.mu.Unlock()
}

// Reset clears all tracked rate-limit buckets.
func (rl *BoundedRateLimiter) Reset() {
	if rl == nil {
		return
	}
	rl.mu.Lock()
	rl.buckets = make(map[string]*rateLimitBucket)
	rl.lastCleanup = rl.now()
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

	if now.Sub(rl.lastCleanup) >= rl.window || len(rl.buckets) > rl.maxEntries {
		rl.evictStaleLocked(cutoff)
		rl.lastCleanup = now
	}

	b, exists := rl.buckets[k]
	if !exists {
		if len(rl.buckets) >= rl.maxEntries {
			rl.evictStaleLocked(cutoff)
		}
		if len(rl.buckets) >= rl.maxEntries {
			rl.evictOldestLocked()
		}
		b = &rateLimitBucket{
			timestamps: make([]time.Time, 0, min(rl.maxRequests, 16)),
			lastSeen:   now,
		}
		rl.buckets[k] = b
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
		retryAfter := b.timestamps[0].Add(rl.window).Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return false, retryAfter
	}

	b.timestamps = append(b.timestamps, now)
	return true, 0
}

func (rl *BoundedRateLimiter) evictStaleLocked(cutoff time.Time) {
	for k, b := range rl.buckets {
		if !b.lastSeen.After(cutoff) {
			delete(rl.buckets, k)
		}
	}
}

func (rl *BoundedRateLimiter) evictOldestLocked() {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, b := range rl.buckets {
		if first || b.lastSeen.Before(oldestTime) {
			oldestKey = k
			oldestTime = b.lastSeen
			first = false
		}
	}
	if !first {
		delete(rl.buckets, oldestKey)
	}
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
	secs := int(math.Ceil(retryAfter.Seconds()))
	if secs < 1 {
		secs = 1
	}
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
// and returns the normalized lowercase "email" field if present.
func JSONEmailKey(c *gin.Context) string {
	raw, ok := peekJSONBody(c)
	if !ok {
		return ""
	}
	var payload struct {
		Email string `json:"email"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(payload.Email))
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

func peekJSONBody(c *gin.Context) ([]byte, bool) {
	if c == nil || c.Request == nil || c.Request.Body == nil {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, defaultPeekBodyLimitBytes+1))
	if err != nil {
		return nil, false
	}
	// Restore the request body so the downstream handler can read all bytes (including if > peek limit).
	if int64(len(raw)) > defaultPeekBodyLimitBytes {
		c.Request.Body = io.NopCloser(io.MultiReader(bytes.NewReader(raw), c.Request.Body))
		return nil, false
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(raw))
	return raw, len(bytes.TrimSpace(raw)) > 0
}

// AuthRateLimiters groups preconfigured dual-dimension rate-limit middlewares
// for authentication, password recovery, class invite redemption, and parent link redemption.
type AuthRateLimiters struct {
	Login          gin.HandlerFunc
	Register       gin.HandlerFunc
	ForgotPassword gin.HandlerFunc
	ResetPassword  gin.HandlerFunc
	ChangePassword gin.HandlerFunc
	JoinClass      gin.HandlerFunc
	RedeemParent   gin.HandlerFunc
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
		Register: RateLimitMiddleware(RateLimitConfig{
			Scope:         "auth-register",
			IPLimiter:     NewBoundedRateLimiter(20, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetLimiter: NewBoundedRateLimiter(5, 15*time.Minute, DefaultMaxRateLimitEntries),
			TargetKey:     JSONEmailKey,
			Message:       "Too many registration attempts. Please try again later.",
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
	}
}
