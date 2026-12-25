package middleware

import (
	"bytes"
	"container/list"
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
	defaultQuotaPolicyCacheTTL = 30 * time.Second
	defaultDailyUsageCacheTTL  = 10 * time.Second
	defaultGovCacheMaxEntries  = 4096
)

type rpmBucketTable struct {
	buckets map[string]*rateLimitBucket
	lru     *list.List
}

func newRPMBucketTable() *rpmBucketTable {
	return &rpmBucketTable{
		buckets: make(map[string]*rateLimitBucket),
		lru:     list.New(),
	}
}

type quotaPolicyCacheEntry struct {
	key       string
	schoolID  string
	policy    *repository.AIQuotaPolicy // nil 表示负缓存（无生效策略）
	expiresAt time.Time
	elem      *list.Element
}

type dailyUsageCacheEntry struct {
	key       string
	schoolID  string
	tokens    int64
	expiresAt time.Time
	elem      *list.Element
}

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
	PolicyCacheTTL      time.Duration // <=0 uses default (30s)
	DailyUsageCacheTTL  time.Duration // <=0 uses default (10s)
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
	policyCacheTTL      time.Duration
	dailyUsageCacheTTL  time.Duration
	isProd              bool
	now                 func() time.Time

	mu              sync.Mutex
	userRPMBuckets  *rpmBucketTable
	schoolRPMBucket *rpmBucketTable
	userInFlight    map[string]int
	schoolInFlight  map[string]int
	maxEntries      int

	cacheMu         sync.Mutex
	policyCache     map[string]*quotaPolicyCacheEntry
	policyLRU       *list.List
	dailyUsageCache map[string]*dailyUsageCacheEntry
	dailyUsageLRU   *list.List
	cacheMaxEntries int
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
	policyTTL := cfg.PolicyCacheTTL
	if policyTTL <= 0 {
		policyTTL = defaultQuotaPolicyCacheTTL
	}
	dailyTTL := cfg.DailyUsageCacheTTL
	if dailyTTL <= 0 {
		dailyTTL = defaultDailyUsageCacheTTL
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
		policyCacheTTL:      policyTTL,
		dailyUsageCacheTTL:  dailyTTL,
		isProd:              cfg.IsProd,
		now:                 nowFn,
		userRPMBuckets:      newRPMBucketTable(),
		schoolRPMBucket:     newRPMBucketTable(),
		userInFlight:        make(map[string]int),
		schoolInFlight:      make(map[string]int),
		maxEntries:          DefaultMaxRateLimitEntries,
		policyCache:         make(map[string]*quotaPolicyCacheEntry),
		policyLRU:           list.New(),
		dailyUsageCache:     make(map[string]*dailyUsageCacheEntry),
		dailyUsageLRU:       list.New(),
		cacheMaxEntries:     defaultGovCacheMaxEntries,
	}
}

func quotaPolicyCacheKey(schoolID, role string) string {
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	return strings.TrimSpace(schoolID) + "|" + rl
}

func dailyUsageCacheKey(schoolID, role string, date time.Time) string {
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	return strings.TrimSpace(schoolID) + "|" + rl + "|" + date.UTC().Format("2006-01-02")
}

// InvalidateQuotaPolicy 主动失效指定学校的配额策略缓存（策略更新/删除时调用）。
func (g *AIGovernor) InvalidateQuotaPolicy(schoolID string) {
	if g == nil {
		return
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return
	}
	g.cacheMu.Lock()
	for k, entry := range g.policyCache {
		if entry.schoolID == sid {
			if g.policyLRU != nil && entry.elem != nil {
				g.policyLRU.Remove(entry.elem)
			}
			delete(g.policyCache, k)
		}
	}
	g.cacheMu.Unlock()
}

// InvalidateAllQuotaPolicies 清空全部配额策略缓存。
func (g *AIGovernor) InvalidateAllQuotaPolicies() {
	if g == nil {
		return
	}
	g.cacheMu.Lock()
	g.policyCache = make(map[string]*quotaPolicyCacheEntry)
	g.policyLRU = list.New()
	g.cacheMu.Unlock()
}

// AddDailyPlatformTokens 在记录平台 Token 用量后同步递增对应学校/角色/当日缓存，避免配额拦截明显漂移。
func (g *AIGovernor) AddDailyPlatformTokens(schoolID, role string, date time.Time, delta int64) {
	if g == nil || delta <= 0 {
		return
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return
	}
	now := g.now()
	keys := []string{dailyUsageCacheKey(sid, "*", date)}
	if rl := strings.TrimSpace(role); rl != "" && rl != "*" {
		keys = append(keys, dailyUsageCacheKey(sid, rl, date))
	}

	g.cacheMu.Lock()
	for _, k := range keys {
		if entry, ok := g.dailyUsageCache[k]; ok && now.Before(entry.expiresAt) {
			entry.tokens += delta
			if g.dailyUsageLRU != nil && entry.elem != nil {
				g.dailyUsageLRU.MoveToFront(entry.elem)
			}
		}
	}
	g.cacheMu.Unlock()
}

// InvalidateDailyPlatformTokens 主动失效指定学校的当日平台用量缓存。
func (g *AIGovernor) InvalidateDailyPlatformTokens(schoolID string) {
	if g == nil {
		return
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return
	}
	g.cacheMu.Lock()
	for k, entry := range g.dailyUsageCache {
		if entry.schoolID == sid {
			if g.dailyUsageLRU != nil && entry.elem != nil {
				g.dailyUsageLRU.Remove(entry.elem)
			}
			delete(g.dailyUsageCache, k)
		}
	}
	g.cacheMu.Unlock()
}

func (g *AIGovernor) getEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	key := quotaPolicyCacheKey(schoolID, role)
	now := g.now()

	g.cacheMu.Lock()
	if entry, ok := g.policyCache[key]; ok {
		if now.Before(entry.expiresAt) {
			if g.policyLRU != nil && entry.elem != nil {
				g.policyLRU.MoveToFront(entry.elem)
			}
			var out *repository.AIQuotaPolicy
			if entry.policy != nil {
				cp := *entry.policy
				out = &cp
			}
			g.cacheMu.Unlock()
			return out, nil
		}
		if g.policyLRU != nil && entry.elem != nil {
			g.policyLRU.Remove(entry.elem)
		}
		delete(g.policyCache, key)
	}
	g.cacheMu.Unlock()

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	p, err := g.quotaProvider.GetEffectiveQuotaPolicy(qCtx, schoolID, role)
	cancel()
	if err != nil {
		return nil, err
	}

	var stored *repository.AIQuotaPolicy
	if p != nil {
		cp := *p
		stored = &cp
	}

	g.cacheMu.Lock()
	if existing, ok := g.policyCache[key]; ok {
		existing.policy = stored
		existing.expiresAt = now.Add(g.policyCacheTTL)
		if g.policyLRU != nil && existing.elem != nil {
			g.policyLRU.MoveToFront(existing.elem)
		}
	} else {
		for len(g.policyCache) >= g.cacheMaxEntries {
			back := g.policyLRU.Back()
			if back == nil {
				break
			}
			oldest := back.Value.(*quotaPolicyCacheEntry)
			g.policyLRU.Remove(back)
			delete(g.policyCache, oldest.key)
		}
		entry := &quotaPolicyCacheEntry{
			key:       key,
			schoolID:  strings.TrimSpace(schoolID),
			policy:    stored,
			expiresAt: now.Add(g.policyCacheTTL),
		}
		entry.elem = g.policyLRU.PushFront(entry)
		g.policyCache[key] = entry
	}
	g.cacheMu.Unlock()
	return p, nil
}

func (g *AIGovernor) getDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error) {
	key := dailyUsageCacheKey(schoolID, role, date)
	now := g.now()

	g.cacheMu.Lock()
	if entry, ok := g.dailyUsageCache[key]; ok {
		if now.Before(entry.expiresAt) {
			if g.dailyUsageLRU != nil && entry.elem != nil {
				g.dailyUsageLRU.MoveToFront(entry.elem)
			}
			tokens := entry.tokens
			g.cacheMu.Unlock()
			return tokens, nil
		}
		if g.dailyUsageLRU != nil && entry.elem != nil {
			g.dailyUsageLRU.Remove(entry.elem)
		}
		delete(g.dailyUsageCache, key)
	}
	g.cacheMu.Unlock()

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	usedTokens, err := g.quotaProvider.GetDailyPlatformTokens(qCtx, schoolID, role, date)
	cancel()
	if err != nil {
		return 0, err
	}

	g.cacheMu.Lock()
	if existing, ok := g.dailyUsageCache[key]; ok {
		existing.tokens = usedTokens
		existing.expiresAt = now.Add(g.dailyUsageCacheTTL)
		if g.dailyUsageLRU != nil && existing.elem != nil {
			g.dailyUsageLRU.MoveToFront(existing.elem)
		}
	} else {
		for len(g.dailyUsageCache) >= g.cacheMaxEntries {
			back := g.dailyUsageLRU.Back()
			if back == nil {
				break
			}
			oldest := back.Value.(*dailyUsageCacheEntry)
			g.dailyUsageLRU.Remove(back)
			delete(g.dailyUsageCache, oldest.key)
		}
		entry := &dailyUsageCacheEntry{
			key:       key,
			schoolID:  strings.TrimSpace(schoolID),
			tokens:    usedTokens,
			expiresAt: now.Add(g.dailyUsageCacheTTL),
		}
		entry.elem = g.dailyUsageLRU.PushFront(entry)
		g.dailyUsageCache[key] = entry
	}
	g.cacheMu.Unlock()
	return usedTokens, nil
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

		// Load effective school/role quota policy if configured (via short-TTL cache).
		var policy *repository.AIQuotaPolicy
		if g.quotaProvider != nil && schoolID != "" {
			p, err := g.getEffectiveQuotaPolicy(c.Request.Context(), schoolID, role)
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
			schoolRPMLimit := max(g.defaultSchoolRPM, userRPMLimit)
			if allowed, retryAfter := g.allowRPM(g.schoolRPMBucket, "school:"+schoolID, schoolRPMLimit); !allowed {
				g.abortTooManyRequests(c, "AI_SCHOOL_RPM_LIMITED", retryAfter, "当前学校 AI 请求频率已达上限，请稍后再试。")
				return
			}
		}

		// 2. Daily Platform Token Quota Check (BYOK requests are exempt from platform token quota).
		isBYOK := requestHasBYOKKey(c)
		if !isBYOK && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && schoolID != "" {
			usedTokens, err := g.getDailyPlatformTokens(c.Request.Context(), schoolID, policy.Role, g.now())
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
		schoolMaxConcurr := max(g.defaultSchoolConcur, userMaxConcurr)
		release, code, msg := g.acquireConcurrency(userKey, userMaxConcurr, schoolID, schoolMaxConcurr)
		if code != "" {
			g.abortTooManyRequests(c, code, 3*time.Second, msg)
			return
		}
		defer release()

		c.Next()
	}
}

func (g *AIGovernor) allowRPM(table *rpmBucketTable, key string, limit int) (bool, time.Duration) {
	if limit <= 0 || key == "" || table == nil {
		return true, 0
	}
	now := g.now()
	cutoff := now.Add(-g.rpmWindow)

	g.mu.Lock()
	defer g.mu.Unlock()

	if table.lru == nil {
		table.lru = list.New()
	}

	// O(1) bounded tail expiration: LRU tail always holds the oldest lastSeen bucket.
	for range maxLazyStaleEvictions {
		back := table.lru.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*rateLimitBucket)
		if oldest.lastSeen.After(cutoff) {
			break
		}
		table.lru.Remove(back)
		delete(table.buckets, oldest.key)
	}

	b, ok := table.buckets[key]
	if !ok {
		for len(table.buckets) >= g.maxEntries {
			back := table.lru.Back()
			if back == nil {
				break
			}
			oldest := back.Value.(*rateLimitBucket)
			table.lru.Remove(back)
			delete(table.buckets, oldest.key)
		}
		b = &rateLimitBucket{
			key:        key,
			timestamps: make([]time.Time, 0, min(limit, 16)),
			lastSeen:   now,
		}
		b.elem = table.lru.PushFront(b)
		table.buckets[key] = b
	} else if b.elem != nil {
		table.lru.MoveToFront(b.elem)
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
		retryAfter := max(b.timestamps[0].Add(g.rpmWindow).Sub(now), time.Second)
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
	secs := max(int(math.Ceil(retryAfter.Seconds())), 1)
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
