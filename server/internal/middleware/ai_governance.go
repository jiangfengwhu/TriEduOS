package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	DefaultAIUserRPM           = 30
	DefaultAISchoolRPM         = 180
	DefaultAIUserMaxConcurrent = 4
	DefaultAISchoolMaxConcurr  = 24
	defaultGovernancePeekBytes = 128 << 10 // 128 KiB peek to detect BYOK apiKey
)

// AIQuotaProvider supplies school/role quota policies and daily platform token usage.
type AIQuotaProvider interface {
	GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error)
	GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error)
}

// AIGovernanceConfig configures multi-dimensional AI & Agent rate limiting, concurrency, and daily token quota checks.
type AIGovernanceConfig struct {
	QuotaProvider       AIQuotaProvider
	DefaultUserRPM      int
	DefaultSchoolRPM    int
	DefaultUserConcurr  int
	DefaultSchoolConcur int
	RPMWindow           time.Duration
	IsProd              bool
	Now                 func() time.Time
}

// AIGovernor enforces RPM, in-flight concurrency semaphores, and daily platform token quotas
// across all AI and Agent write endpoints. BYOK requests (non-empty apiKey) are exempt from
// daily platform token quota deduction/rejection, while still subject to RPM and concurrency limits.
type AIGovernor struct {
	quotaProvider       AIQuotaProvider
	defaultUserRPM      int
	defaultSchoolRPM    int
	defaultUserConcurr  int
	defaultSchoolConcur int
	rpmWindow           time.Duration
	isProd              bool
	now                 func() time.Time

	mu              sync.Mutex
	userRPMBuckets  map[string]*rateLimitBucket
	schoolRPMBucket map[string]*rateLimitBucket
	userInFlight    map[string]int
	schoolInFlight  map[string]int
	maxEntries      int
}

func NewAIGovernor(cfg AIGovernanceConfig) *AIGovernor {
	if cfg.DefaultUserRPM <= 0 {
		cfg.DefaultUserRPM = DefaultAIUserRPM
	}
	if cfg.DefaultSchoolRPM <= 0 {
		cfg.DefaultSchoolRPM = DefaultAISchoolRPM
	}
	if cfg.DefaultUserConcurr <= 0 {
		cfg.DefaultUserConcurr = DefaultAIUserMaxConcurrent
	}
	if cfg.DefaultSchoolConcur <= 0 {
		cfg.DefaultSchoolConcur = DefaultAISchoolMaxConcurr
	}
	if cfg.RPMWindow <= 0 {
		cfg.RPMWindow = time.Minute
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	return &AIGovernor{
		quotaProvider:       cfg.QuotaProvider,
		defaultUserRPM:      cfg.DefaultUserRPM,
		defaultSchoolRPM:    cfg.DefaultSchoolRPM,
		defaultUserConcurr:  cfg.DefaultUserConcurr,
		defaultSchoolConcur: cfg.DefaultSchoolConcur,
		rpmWindow:           cfg.RPMWindow,
		isProd:              cfg.IsProd,
		now:                 nowFn,
		userRPMBuckets:      make(map[string]*rateLimitBucket),
		schoolRPMBucket:     make(map[string]*rateLimitBucket),
		userInFlight:        make(map[string]int),
		schoolInFlight:      make(map[string]int),
		maxEntries:          DefaultMaxRateLimitEntries,
	}
}

// Middleware returns a Gin middleware enforcing multi-dimensional AI governance and
// injecting authenticated CallMeta (school_id, user_id, role, endpoint) into the request context.
func (g *AIGovernor) Middleware(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if g == nil {
			c.Next()
			return
		}

		user, hasUser := auth.CurrentUser(c)
		userID := ""
		schoolID := ""
		role := ""
		if hasUser && user != nil {
			userID = strings.TrimSpace(user.ID)
			schoolID = strings.TrimSpace(user.SchoolID)
			role = strings.TrimSpace(user.Role)
		}

		// Enrich request context with observation metadata for ai.Registry metering hook.
		if c.Request != nil {
			meta := ai.CallMeta{
				SchoolID: schoolID,
				UserID:   userID,
				Role:     role,
				Endpoint: strings.TrimSpace(endpoint),
			}
			c.Request = c.Request.WithContext(ai.WithCallMeta(c.Request.Context(), meta))
		}

		// Load effective school/role quota policy if configured.
		var policy *repository.AIQuotaPolicy
		if g.quotaProvider != nil && schoolID != "" {
			qCtx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
			p, err := g.quotaProvider.GetEffectiveQuotaPolicy(qCtx, schoolID, role)
			cancel()
			if err != nil {
				slog.WarnContext(c.Request.Context(), "ai_quota_policy_lookup_failed",
					slog.String("school_id", schoolID),
					slog.String("role", role),
					slog.String("error", err.Error()),
				)
			} else {
				policy = p
			}
		}

		userRPMLimit := g.defaultUserRPM
		userMaxConcurr := g.defaultUserConcurr
		if policy != nil && policy.Enabled {
			if policy.RPMLimit > 0 {
				userRPMLimit = policy.RPMLimit
			}
			if policy.MaxConcurrent > 0 {
				userMaxConcurr = policy.MaxConcurrent
			}
		}

		// 1. RPM Check (applies to both platform-key and BYOK requests to prevent abuse).
		userKey := "ip:" + strings.TrimSpace(c.ClientIP())
		if userID != "" {
			userKey = "user:" + userID
		}
		if allowed, retryAfter := g.allowRPM(g.userRPMBuckets, userKey, userRPMLimit); !allowed {
			g.abortTooManyRequests(c, "AI_RPM_LIMITED", retryAfter, "AI 请求过于频繁，请稍后再试。")
			return
		}
		if schoolID != "" {
			schoolRPMLimit := g.defaultSchoolRPM
			if schoolRPMLimit < userRPMLimit {
				schoolRPMLimit = userRPMLimit
			}
			if allowed, retryAfter := g.allowRPM(g.schoolRPMBucket, "school:"+schoolID, schoolRPMLimit); !allowed {
				g.abortTooManyRequests(c, "AI_SCHOOL_RPM_LIMITED", retryAfter, "当前学校 AI 请求频率已达上限，请稍后再试。")
				return
			}
		}

		// 2. Daily Platform Token Quota Check (BYOK requests are exempt from platform token quota).
		isBYOK := requestHasBYOKKey(c)
		if !isBYOK && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && schoolID != "" {
			qCtx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
			usedTokens, err := g.quotaProvider.GetDailyPlatformTokens(qCtx, schoolID, policy.Role, g.now())
			cancel()
			if err != nil {
				slog.WarnContext(c.Request.Context(), "ai_daily_usage_lookup_failed",
					slog.String("school_id", schoolID),
					slog.String("error", err.Error()),
				)
			} else if usedTokens >= policy.DailyTokenLimit {
				retryAfter := secondsUntilNextUTCDay(g.now())
				g.abortTooManyRequests(
					c,
					"AI_DAILY_QUOTA_EXCEEDED",
					retryAfter,
					"当前学校或角色今日平台 AI Token 配额已用尽，请明日再试或在设置中配置自有 API Key（BYOK）。",
				)
				return
			}
		}

		// 3. In-flight Concurrency Semaphore (applies to both platform-key and BYOK requests).
		schoolMaxConcurr := g.defaultSchoolConcur
		if schoolMaxConcurr < userMaxConcurr {
			schoolMaxConcurr = userMaxConcurr
		}
		release, code, msg := g.acquireConcurrency(userKey, userMaxConcurr, schoolID, schoolMaxConcurr)
		if code != "" {
			g.abortTooManyRequests(c, code, 3*time.Second, msg)
			return
		}
		defer release()

		c.Next()
	}
}

func (g *AIGovernor) allowRPM(buckets map[string]*rateLimitBucket, key string, limit int) (bool, time.Duration) {
	if limit <= 0 || key == "" {
		return true, 0
	}
	now := g.now()
	cutoff := now.Add(-g.rpmWindow)

	g.mu.Lock()
	defer g.mu.Unlock()

	if len(buckets) > g.maxEntries {
		for k, b := range buckets {
			if !b.lastSeen.After(cutoff) {
				delete(buckets, k)
			}
		}
	}

	b, ok := buckets[key]
	if !ok {
		b = &rateLimitBucket{
			timestamps: make([]time.Time, 0, min(limit, 16)),
			lastSeen:   now,
		}
		buckets[key] = b
	}

	kept := b.timestamps[:0]
	for _, ts := range b.timestamps {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	b.timestamps = kept
	b.lastSeen = now

	if len(b.timestamps) >= limit {
		retryAfter := b.timestamps[0].Add(g.rpmWindow).Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return false, retryAfter
	}

	b.timestamps = append(b.timestamps, now)
	return true, 0
}

func (g *AIGovernor) acquireConcurrency(userKey string, userLimit int, schoolID string, schoolLimit int) (func(), string, string) {
	g.mu.Lock()
	defer g.mu.Unlock()

	if userLimit > 0 && g.userInFlight[userKey] >= userLimit {
		return nil, "AI_CONCURRENCY_LIMITED", "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。"
	}
	if schoolID != "" && schoolLimit > 0 && g.schoolInFlight[schoolID] >= schoolLimit {
		return nil, "AI_SCHOOL_CONCURRENCY_LIMITED", "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。"
	}

	g.userInFlight[userKey]++
	if schoolID != "" {
		g.schoolInFlight[schoolID]++
	}

	var once sync.Once
	release := func() {
		once.Do(func() {
			g.mu.Lock()
			if g.userInFlight[userKey] <= 1 {
				delete(g.userInFlight, userKey)
			} else {
				g.userInFlight[userKey]--
			}
			if schoolID != "" {
				if g.schoolInFlight[schoolID] <= 1 {
					delete(g.schoolInFlight, schoolID)
				} else {
					g.schoolInFlight[schoolID]--
				}
			}
			g.mu.Unlock()
		})
	}
	return release, "", ""
}

func (g *AIGovernor) abortTooManyRequests(c *gin.Context, code string, retryAfter time.Duration, message string) {
	secs := int(math.Ceil(retryAfter.Seconds()))
	if secs < 1 {
		secs = 1
	}
	c.Header("Retry-After", strconv.Itoa(secs))
	apierror.WriteError(c, apierror.TooManyRequests(code, message), g.isProd)
}

func secondsUntilNextUTCDay(now time.Time) time.Duration {
	utc := now.UTC()
	nextDay := time.Date(utc.Year(), utc.Month(), utc.Day()+1, 0, 0, 0, 0, time.UTC)
	d := nextDay.Sub(utc)
	if d < time.Minute {
		return time.Minute
	}
	return d
}

// requestHasBYOKKey peeks up to defaultGovernancePeekBytes of a JSON request body
// (restoring c.Request.Body losslessly for downstream handlers) and returns true
// when a non-empty caller-supplied "apiKey" field is present.
func requestHasBYOKKey(c *gin.Context) bool {
	if c == nil || c.Request == nil || c.Request.Body == nil {
		return false
	}
	ct := strings.ToLower(c.GetHeader("Content-Type"))
	if ct != "" && !strings.Contains(ct, "application/json") {
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, defaultGovernancePeekBytes+1))
	if err != nil {
		return false
	}
	if int64(len(raw)) > defaultGovernancePeekBytes {
		c.Request.Body = io.NopCloser(io.MultiReader(bytes.NewReader(raw), c.Request.Body))
		return false
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(raw))
	if len(bytes.TrimSpace(raw)) == 0 {
		return false
	}
	var probe struct {
		APIKey string `json:"apiKey"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return false
	}
	return strings.TrimSpace(probe.APIKey) != ""
}
