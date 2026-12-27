package middleware

import (
	"bytes"
	"container/list"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"mime"
	"mime/multipart"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	DefaultAIUserRPM                 = 30
	DefaultAISchoolRPM               = 180
	DefaultAIUserMaxConcurrent       = 4
	DefaultAISchoolMaxConcurr        = 24
	DefaultBackgroundEstimatedTokens = int64(4000)
	defaultGovernancePeekBytes       = apierror.LargePayloadMaxJSONBodyBytes // 10 MiB max body scan for multimodal BYOK
	defaultQuotaPolicyCacheTTL       = 30 * time.Second
	defaultDailyUsageCacheTTL        = 10 * time.Second
	defaultSchoolBYOKCacheTTL        = 15 * time.Second
	defaultGovCacheMaxEntries        = 4096

	govConcurrencySlotKey = "_ai_governor_concurrency_slot"
	HeaderAIBYOK          = "X-AI-BYOK"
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

type schoolBYOKCacheEntry struct {
	schoolID  string
	enabled   bool
	expiresAt time.Time
	elem      *list.Element
}

type govConcurrencySlot struct {
	release   func()
	handedOff atomic.Bool
}

// AIQuotaProvider supplies school/role quota policies and daily platform token usage.
type AIQuotaProvider interface {
	GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error)
	GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error)
}

// SchoolBYOKProvider is an optional interface that an AIQuotaProvider may implement to
// report whether a school has an active school-level BYOK configuration.
type SchoolBYOKProvider interface {
	HasActiveSchoolBYOK(ctx context.Context, schoolID string) (bool, error)
}

// AIGovernanceConfig configures multi-dimensional AI & Agent rate limiting, concurrency, and daily token quota checks.
type AIGovernanceConfig struct {
	QuotaProvider       AIQuotaProvider
	SchoolBYOKChecker   func(ctx context.Context, schoolID string) (bool, error)
	ExamLockChecker     func(ctx context.Context, user *auth.AuthUser) error
	DefaultUserRPM      int
	DefaultSchoolRPM    int
	DefaultUserConcurr        int
	DefaultSchoolConcur       int
	BackgroundEstimatedTokens int64 // <=0 uses DefaultBackgroundEstimatedTokens
	RPMWindow                 time.Duration
	PolicyCacheTTL      time.Duration // <=0 uses default (30s)
	DailyUsageCacheTTL  time.Duration // <=0 uses default (10s)
	SchoolBYOKCacheTTL  time.Duration // <=0 uses default (15s)
	IsProd              bool
	Now                 func() time.Time
}

// AIGovernor enforces RPM, in-flight concurrency semaphores, and daily platform token quotas
// across all AI and Agent write endpoints. Request-level and school-level BYOK requests are
// exempt from daily platform token quota deduction/rejection, while still subject to RPM and concurrency limits.
type AIGovernor struct {
	quotaProvider       AIQuotaProvider
	schoolBYOKChecker   func(ctx context.Context, schoolID string) (bool, error)
	examLockChecker     func(ctx context.Context, user *auth.AuthUser) error
	defaultUserRPM      int
	defaultSchoolRPM    int
	defaultUserConcurr      int
	defaultSchoolConcur     int
	bgEstimatedTokensPerRun int64
	rpmWindow               time.Duration
	policyCacheTTL      time.Duration
	dailyUsageCacheTTL  time.Duration
	schoolBYOKCacheTTL  time.Duration
	isProd              bool
	now                 func() time.Time

	mu              sync.Mutex
	userRPMBuckets  *rpmBucketTable
	schoolRPMBucket *rpmBucketTable
	userInFlight     map[string]int
	schoolInFlight   map[string]int
	bgReservedTokens map[string]int64
	maxEntries       int

	cacheMu         sync.Mutex
	policyCache     map[string]*quotaPolicyCacheEntry
	policyLRU       *list.List
	dailyUsageCache map[string]*dailyUsageCacheEntry
	dailyUsageLRU   *list.List
	schoolBYOKCache map[string]*schoolBYOKCacheEntry
	schoolBYOKLRU   *list.List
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
	bgEstTokens := cfg.BackgroundEstimatedTokens
	if bgEstTokens <= 0 {
		bgEstTokens = DefaultBackgroundEstimatedTokens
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
	schoolBYOKTTL := cfg.SchoolBYOKCacheTTL
	if schoolBYOKTTL <= 0 {
		schoolBYOKTTL = defaultSchoolBYOKCacheTTL
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	byokChecker := cfg.SchoolBYOKChecker
	if byokChecker == nil && cfg.QuotaProvider != nil {
		if p, ok := cfg.QuotaProvider.(SchoolBYOKProvider); ok {
			byokChecker = p.HasActiveSchoolBYOK
		}
	}
	return &AIGovernor{
		quotaProvider:       cfg.QuotaProvider,
		schoolBYOKChecker:   byokChecker,
		examLockChecker:     cfg.ExamLockChecker,
		defaultUserRPM:      cfg.DefaultUserRPM,
		defaultSchoolRPM:    cfg.DefaultSchoolRPM,
		defaultUserConcurr:      cfg.DefaultUserConcurr,
		defaultSchoolConcur:     cfg.DefaultSchoolConcur,
		bgEstimatedTokensPerRun: bgEstTokens,
		rpmWindow:               cfg.RPMWindow,
		policyCacheTTL:          policyTTL,
		dailyUsageCacheTTL:      dailyTTL,
		schoolBYOKCacheTTL:      schoolBYOKTTL,
		isProd:                  cfg.IsProd,
		now:                     nowFn,
		userRPMBuckets:          newRPMBucketTable(),
		schoolRPMBucket:         newRPMBucketTable(),
		userInFlight:            make(map[string]int),
		schoolInFlight:          make(map[string]int),
		bgReservedTokens:        make(map[string]int64),
		maxEntries:              DefaultMaxRateLimitEntries,
		policyCache:         make(map[string]*quotaPolicyCacheEntry),
		policyLRU:           list.New(),
		dailyUsageCache:     make(map[string]*dailyUsageCacheEntry),
		dailyUsageLRU:       list.New(),
		schoolBYOKCache:     make(map[string]*schoolBYOKCacheEntry),
		schoolBYOKLRU:       list.New(),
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

// InvalidateSchoolBYOK 主动失效指定学校的校级 BYOK 状态缓存（保存/停用/删除校级 AI 配置时调用）。
func (g *AIGovernor) InvalidateSchoolBYOK(schoolID string) {
	if g == nil {
		return
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return
	}
	g.cacheMu.Lock()
	if entry, ok := g.schoolBYOKCache[sid]; ok {
		if g.schoolBYOKLRU != nil && entry.elem != nil {
			g.schoolBYOKLRU.Remove(entry.elem)
		}
		delete(g.schoolBYOKCache, sid)
	}
	g.cacheMu.Unlock()
}

// InvalidateAllSchoolBYOK 清空全部校级 BYOK 状态缓存。
func (g *AIGovernor) InvalidateAllSchoolBYOK() {
	if g == nil {
		return
	}
	g.cacheMu.Lock()
	g.schoolBYOKCache = make(map[string]*schoolBYOKCacheEntry)
	g.schoolBYOKLRU = list.New()
	g.cacheMu.Unlock()
}

func (g *AIGovernor) hasSchoolBYOK(ctx context.Context, schoolID string) bool {
	if g == nil || g.schoolBYOKChecker == nil {
		return false
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return false
	}
	now := g.now()

	g.cacheMu.Lock()
	if entry, ok := g.schoolBYOKCache[sid]; ok {
		if now.Before(entry.expiresAt) {
			if g.schoolBYOKLRU != nil && entry.elem != nil {
				g.schoolBYOKLRU.MoveToFront(entry.elem)
			}
			enabled := entry.enabled
			g.cacheMu.Unlock()
			return enabled
		}
		if g.schoolBYOKLRU != nil && entry.elem != nil {
			g.schoolBYOKLRU.Remove(entry.elem)
		}
		delete(g.schoolBYOKCache, sid)
	}
	g.cacheMu.Unlock()

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	enabled, err := g.schoolBYOKChecker(qCtx, sid)
	cancel()
	if err != nil {
		slog.WarnContext(ctx, "ai_school_byok_lookup_failed",
			slog.String("school_id", sid),
			slog.String("error", err.Error()),
		)
		return false
	}

	g.cacheMu.Lock()
	if g.schoolBYOKCache == nil {
		g.schoolBYOKCache = make(map[string]*schoolBYOKCacheEntry)
	}
	if g.schoolBYOKLRU == nil {
		g.schoolBYOKLRU = list.New()
	}
	if existing, ok := g.schoolBYOKCache[sid]; ok {
		existing.enabled = enabled
		existing.expiresAt = now.Add(g.schoolBYOKCacheTTL)
		if existing.elem != nil {
			g.schoolBYOKLRU.MoveToFront(existing.elem)
		}
	} else {
		for len(g.schoolBYOKCache) >= g.cacheMaxEntries {
			back := g.schoolBYOKLRU.Back()
			if back == nil {
				break
			}
			oldest := back.Value.(*schoolBYOKCacheEntry)
			g.schoolBYOKLRU.Remove(back)
			delete(g.schoolBYOKCache, oldest.schoolID)
		}
		entry := &schoolBYOKCacheEntry{
			schoolID:  sid,
			enabled:   enabled,
			expiresAt: now.Add(g.schoolBYOKCacheTTL),
		}
		entry.elem = g.schoolBYOKLRU.PushFront(entry)
		g.schoolBYOKCache[sid] = entry
	}
	g.cacheMu.Unlock()
	return enabled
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

// TakeAIGovernorRelease transfers ownership of the concurrency slot acquired by MiddlewareAsync
// to an asynchronous background job. Calling it at most once prevents the HTTP middleware's
// defer from releasing the slot prematurely; the caller MUST invoke the returned release function
// when the background job finishes, cancels, or panics.
func TakeAIGovernorRelease(c *gin.Context) func() {
	if c == nil {
		return func() {}
	}
	raw, ok := c.Get(govConcurrencySlotKey)
	if !ok {
		return func() {}
	}
	slot, ok := raw.(*govConcurrencySlot)
	if !ok || slot == nil || slot.release == nil {
		return func() {}
	}
	if slot.handedOff.CompareAndSwap(false, true) {
		return slot.release
	}
	return func() {}
}

// SetBackgroundEstimatedTokens configures the estimated per-run platform token reservation
// held while a background scheduled workflow is in-flight to prevent 10s cache-window overshoot.
func (g *AIGovernor) SetBackgroundEstimatedTokens(tokens int64) {
	if g == nil {
		return
	}
	if tokens <= 0 {
		tokens = DefaultBackgroundEstimatedTokens
	}
	g.mu.Lock()
	g.bgEstimatedTokensPerRun = tokens
	g.mu.Unlock()
}

// CheckBackgroundQuota validates school-level daily platform token quota for background
// scheduled workflows (bypassing quota when school-level BYOK is active).
// On quota policy or daily usage lookup errors, it fails closed (returns an error) so
// background tasks safely skip instead of failing open.
func (g *AIGovernor) CheckBackgroundQuota(ctx context.Context, schoolID, role string) error {
	if g == nil || g.quotaProvider == nil {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil
	}
	if g.hasSchoolBYOK(ctx, sid) {
		return nil
	}
	policy, err := g.getEffectiveQuotaPolicy(ctx, sid, strings.TrimSpace(role))
	if err != nil {
		slog.WarnContext(ctx, "ai_background_quota_policy_lookup_failed",
			slog.String("school_id", sid),
			slog.String("role", strings.TrimSpace(role)),
			slog.String("error", err.Error()),
		)
		return apierror.ServiceUnavailable(
			"AI_QUOTA_UNAVAILABLE",
			"学校 AI 配额策略查询异常，本次定时工作流已安全跳过。",
		)
	}
	if policy == nil || !policy.Enabled || policy.DailyTokenLimit <= 0 {
		return nil
	}
	now := g.now()
	usedTokens, err := g.getDailyPlatformTokens(ctx, sid, policy.Role, now)
	if err != nil {
		slog.WarnContext(ctx, "ai_background_daily_usage_lookup_failed",
			slog.String("school_id", sid),
			slog.String("error", err.Error()),
		)
		return apierror.ServiceUnavailable(
			"AI_QUOTA_UNAVAILABLE",
			"学校 AI 用量查询异常，本次定时工作流已安全跳过。",
		)
	}
	resKey := dailyUsageCacheKey(sid, policy.Role, now)
	g.mu.Lock()
	reserved := g.bgReservedTokens[resKey]
	g.mu.Unlock()
	if usedTokens+reserved >= policy.DailyTokenLimit {
		return apierror.TooManyRequests(
			"AI_DAILY_QUOTA_EXCEEDED",
			"当前学校或角色今日平台 AI Token 配额已用尽，本次定时工作流已顺延至下一周期。",
		)
	}
	return nil
}

// AcquireBackgroundAdmission enforces school/user RPM, concurrency semaphores, and daily
// platform token quota (with in-flight token reservation to prevent 10s cache-window overshoot)
// for background scheduled workflows. On quota lookup errors it fails closed so background tasks
// safely skip instead of failing open.
// When admitted, the caller MUST invoke the returned release function (via defer or handoff)
// to release both the concurrency slot and the in-flight token reservation.
func (g *AIGovernor) AcquireBackgroundAdmission(
	ctx context.Context,
	schoolID, userID, role string,
) (func(), error) {
	if g == nil {
		return func() {}, nil
	}
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(userID)
	rl := strings.TrimSpace(role)

	// 1. Load effective school/role quota policy (fail-closed for background jobs).
	var policy *repository.AIQuotaPolicy
	if g.quotaProvider != nil && sid != "" {
		p, err := g.getEffectiveQuotaPolicy(ctx, sid, rl)
		if err != nil {
			slog.WarnContext(ctx, "ai_background_quota_policy_lookup_failed",
				slog.String("school_id", sid),
				slog.String("role", rl),
				slog.String("error", err.Error()),
			)
			return nil, apierror.ServiceUnavailable(
				"AI_QUOTA_UNAVAILABLE",
				"学校 AI 配额策略查询异常，本次定时工作流已安全跳过。",
			)
		}
		policy = p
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
	schoolRPMLimit := max(g.defaultSchoolRPM, userRPMLimit)
	schoolMaxConcurr := max(g.defaultSchoolConcur, userMaxConcurr)

	// 2. Pre-check daily platform token quota (fail-closed on lookup errors; school BYOK exempt).
	now := g.now()
	hasSchoolBYOK := sid != "" && g.hasSchoolBYOK(ctx, sid)
	quotaApplies := !hasSchoolBYOK && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && sid != ""
	var (
		usedTokens int64
		resKey     string
	)
	if quotaApplies {
		uTokens, err := g.getDailyPlatformTokens(ctx, sid, policy.Role, now)
		if err != nil {
			slog.WarnContext(ctx, "ai_background_daily_usage_lookup_failed",
				slog.String("school_id", sid),
				slog.String("error", err.Error()),
			)
			return nil, apierror.ServiceUnavailable(
				"AI_QUOTA_UNAVAILABLE",
				"学校 AI 用量查询异常，本次定时工作流已安全跳过。",
			)
		}
		usedTokens = uTokens
		resKey = dailyUsageCacheKey(sid, policy.Role, now)
		if usedTokens >= policy.DailyTokenLimit {
			return nil, apierror.TooManyRequests(
				"AI_DAILY_QUOTA_EXCEEDED",
				"当前学校或角色今日平台 AI Token 配额已用尽，本次定时工作流已顺延至下一周期。",
			)
		}
	}

	// 3. Enforce per-user and school-level RPM limits.
	userKey := ""
	if uid != "" {
		userKey = "user:" + uid
		if allowed, _ := g.allowRPM(g.userRPMBuckets, userKey, userRPMLimit); !allowed {
			return nil, apierror.TooManyRequests(
				"AI_RPM_LIMITED",
				"当前用户 AI 请求频率已达上限，本次定时工作流已顺延至下一周期。",
			)
		}
	}
	if sid != "" {
		if allowed, _ := g.allowRPM(g.schoolRPMBucket, "school:"+sid, schoolRPMLimit); !allowed {
			return nil, apierror.TooManyRequests(
				"AI_SCHOOL_RPM_LIMITED",
				"当前学校 AI 请求频率已达上限，本次定时工作流已顺延至下一周期。",
			)
		}
	}

	// 4. Atomically check & reserve in-flight token estimate and user/school concurrency slots.
	g.mu.Lock()
	if g.bgReservedTokens == nil {
		g.bgReservedTokens = make(map[string]int64)
	}
	var reserveAmt int64
	if quotaApplies {
		currentReserved := g.bgReservedTokens[resKey]
		if usedTokens+currentReserved >= policy.DailyTokenLimit {
			g.mu.Unlock()
			return nil, apierror.TooManyRequests(
				"AI_DAILY_QUOTA_EXCEEDED",
				"当前学校今日平台 AI Token 预留配额已满，本次定时工作流已顺延至下一周期。",
			)
		}
		remaining := policy.DailyTokenLimit - usedTokens - currentReserved
		est := g.bgEstimatedTokensPerRun
		if est <= 0 {
			est = DefaultBackgroundEstimatedTokens
		}
		reserveAmt = min(est, remaining)
		if reserveAmt <= 0 {
			reserveAmt = 1
		}
	}
	if userKey != "" && userMaxConcurr > 0 && g.userInFlight[userKey] >= userMaxConcurr {
		g.mu.Unlock()
		return nil, apierror.TooManyRequests(
			"AI_CONCURRENCY_LIMITED",
			"当前用户同时进行的 AI 请求过多，本次定时工作流已顺延至下一周期。",
		)
	}
	if sid != "" && schoolMaxConcurr > 0 && g.schoolInFlight[sid] >= schoolMaxConcurr {
		g.mu.Unlock()
		return nil, apierror.TooManyRequests(
			"AI_SCHOOL_CONCURRENCY_LIMITED",
			"当前学校正在处理的 AI 请求已达并发上限，本次定时工作流已顺延至下一周期。",
		)
	}

	if userKey != "" {
		g.userInFlight[userKey]++
	}
	if sid != "" {
		g.schoolInFlight[sid]++
	}
	if quotaApplies && reserveAmt > 0 {
		g.bgReservedTokens[resKey] += reserveAmt
	}
	g.mu.Unlock()

	var once sync.Once
	release := func() {
		once.Do(func() {
			g.mu.Lock()
			if userKey != "" {
				if g.userInFlight[userKey] <= 1 {
					delete(g.userInFlight, userKey)
				} else {
					g.userInFlight[userKey]--
				}
			}
			if sid != "" {
				if g.schoolInFlight[sid] <= 1 {
					delete(g.schoolInFlight, sid)
				} else {
					g.schoolInFlight[sid]--
				}
			}
			if quotaApplies && reserveAmt > 0 {
				if g.bgReservedTokens[resKey] <= reserveAmt {
					delete(g.bgReservedTokens, resKey)
				} else {
					g.bgReservedTokens[resKey] -= reserveAmt
				}
			}
			g.mu.Unlock()
		})
	}
	return release, nil
}

// Middleware returns a Gin middleware enforcing multi-dimensional AI governance and
// injecting authenticated CallMeta (school_id, user_id, role, endpoint) into the request context.
func (g *AIGovernor) Middleware(endpoint string) gin.HandlerFunc {
	return g.middleware(endpoint, false)
}

// MiddlewareAsync behaves like Middleware, except the acquired concurrency slot can be handed off
// to a background goroutine via TakeAIGovernorRelease(c) so it remains held until async completion.
// If the handler returns without calling TakeAIGovernorRelease(c), the slot is released immediately.
func (g *AIGovernor) MiddlewareAsync(endpoint string) gin.HandlerFunc {
	return g.middleware(endpoint, true)
}

func (g *AIGovernor) middleware(endpoint string, asyncHandoff bool) gin.HandlerFunc {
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

		// 0. Unified student active timed-quiz AI lock check (student role only).
		if g.examLockChecker != nil && hasUser && user != nil && strings.EqualFold(role, "student") {
			reqCtx := context.Background()
			if c.Request != nil {
				reqCtx = c.Request.Context()
			}
			if err := g.examLockChecker(reqCtx, user); err != nil {
				apierror.WriteError(c, err, g.isProd)
				return
			}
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

		// 2. Daily Platform Token Quota Check (request-level and school-level BYOK requests are exempt).
		// Short-circuit body peeking unless a daily token quota is active AND exhausted, and the
		// endpoint permits request-level BYOK. Prefer lightweight cached school-BYOK and zero-alloc
		// X-AI-BYOK header checks first. Whenever request-level BYOK (header or fallback body scan)
		// exempts a non-school-BYOK request, mark context with ai.WithRequireBYOK so downstream
		// ai.Registry rejects empty apiKey instead of falling back to platform keys.
		quotaActive := policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && schoolID != ""
		allowRequestBYOK := !endpointDisablesRequestBYOK(endpoint)
		if !quotaActive {
			if allowRequestBYOK && requestHasBYOKHeader(c) && !(schoolID != "" && g.hasSchoolBYOK(c.Request.Context(), schoolID)) && c.Request != nil {
				c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
			}
		} else {
			hasSchoolBYOK := g.hasSchoolBYOK(c.Request.Context(), schoolID)
			if !hasSchoolBYOK {
				if allowRequestBYOK && requestHasBYOKHeader(c) {
					if c.Request != nil {
						c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
					}
				} else {
					usedTokens, err := g.getDailyPlatformTokens(c.Request.Context(), schoolID, policy.Role, g.now())
					if err != nil {
						slog.WarnContext(c.Request.Context(), "ai_daily_usage_lookup_failed",
							slog.String("school_id", schoolID),
							slog.String("error", err.Error()),
						)
					} else if usedTokens >= policy.DailyTokenLimit {
						if allowRequestBYOK && requestHasBYOKKey(c) {
							if c.Request != nil {
								c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
							}
						} else {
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
				}
			}
		}

		// 3. In-flight Concurrency Semaphore (applies to both platform-key and BYOK requests).
		schoolMaxConcurr := max(g.defaultSchoolConcur, userMaxConcurr)
		release, code, msg := g.acquireConcurrency(userKey, userMaxConcurr, schoolID, schoolMaxConcurr)
		if code != "" {
			g.abortTooManyRequests(c, code, 3*time.Second, msg)
			return
		}
		if asyncHandoff {
			slot := &govConcurrencySlot{release: release}
			c.Set(govConcurrencySlotKey, slot)
			defer func() {
				if !slot.handedOff.Load() {
					slot.release()
				}
			}()
		} else {
			defer release()
		}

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

func endpointDisablesRequestBYOK(endpoint string) bool {
	switch strings.TrimSpace(endpoint) {
	case "agent.action.confirm", "agent.action.invoke":
		return true
	default:
		return false
	}
}

func requestHasBYOKHeader(c *gin.Context) bool {
	if c == nil || c.Request == nil {
		return false
	}
	v := strings.TrimSpace(strings.ToLower(c.GetHeader(HeaderAIBYOK)))
	return v == "1" || v == "true"
}

// bodyReadCloser wraps a restored io.Reader while delegating Close to the original request body.
type bodyReadCloser struct {
	io.Reader
	io.Closer
}

// readBoundedBody reads at most maxBytes+1 bytes from r. When contentLength is known and within
// maxBytes, it preallocates exact capacity (+1 sentinel byte) to avoid io.ReadAll doubling allocations.
func readBoundedBody(r io.Reader, contentLength, maxBytes int64) ([]byte, bool, error) {
	limit := maxBytes + 1
	if contentLength > 0 && contentLength <= maxBytes {
		buf := make([]byte, 0, contentLength+1)
		lr := io.LimitReader(r, limit)
		for {
			if len(buf) == cap(buf) {
				nextCap := min(int64(cap(buf))*2, limit)
				if nextCap <= int64(cap(buf)) {
					break
				}
				grown := make([]byte, len(buf), nextCap)
				copy(grown, buf)
				buf = grown
			}
			n, err := lr.Read(buf[len(buf):cap(buf)])
			buf = buf[:len(buf)+n]
			if err != nil {
				if err == io.EOF {
					return buf, int64(len(buf)) > maxBytes, nil
				}
				return buf, false, err
			}
		}
		return buf, int64(len(buf)) > maxBytes, nil
	}

	raw, err := io.ReadAll(io.LimitReader(r, limit))
	if err != nil {
		return raw, false, err
	}
	return raw, int64(len(raw)) > maxBytes, nil
}

// requestHasBYOKKey scans up to defaultGovernancePeekBytes (10 MiB, matching LargePayloadMaxJSONBodyBytes)
// of a JSON or multipart/form-data request body (restoring c.Request.Body losslessly with its original
// io.Closer for downstream handlers) and returns true when a non-empty caller-supplied "apiKey" field is present.
func requestHasBYOKKey(c *gin.Context) bool {
	if requestHasBYOKHeader(c) {
		return true
	}
	if c == nil || c.Request == nil || c.Request.Body == nil {
		return false
	}
	if c.Request.ContentLength == 0 || c.Request.ContentLength > defaultGovernancePeekBytes {
		return false
	}
	rawCT := c.GetHeader("Content-Type")
	ct := strings.ToLower(rawCT)
	isJSON := ct == "" || strings.Contains(ct, "application/json")
	isMultipart := strings.Contains(ct, "multipart/form-data")
	if !isJSON && !isMultipart {
		return false
	}
	origBody := c.Request.Body
	raw, exceeded, err := readBoundedBody(origBody, c.Request.ContentLength, defaultGovernancePeekBytes)
	if err != nil {
		if len(raw) > 0 {
			c.Request.Body = &bodyReadCloser{
				Reader: io.MultiReader(bytes.NewReader(raw), origBody),
				Closer: origBody,
			}
		}
		return false
	}
	if exceeded {
		c.Request.Body = &bodyReadCloser{
			Reader: io.MultiReader(bytes.NewReader(raw), origBody),
			Closer: origBody,
		}
		return false
	}
	c.Request.Body = &bodyReadCloser{
		Reader: bytes.NewReader(raw),
		Closer: origBody,
	}
	if isMultipart {
		return scanMultipartFormAPIKey(rawCT, raw)
	}
	return scanTopLevelJSONAPIKey(raw)
}

func scanMultipartFormAPIKey(contentType string, raw []byte) bool {
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || !strings.HasPrefix(strings.ToLower(mediaType), "multipart/") {
		return false
	}
	boundary := strings.TrimSpace(params["boundary"])
	if boundary == "" {
		return false
	}
	mr := multipart.NewReader(bytes.NewReader(raw), boundary)
	for {
		part, err := mr.NextPart()
		if err != nil {
			break
		}
		if part.FormName() == "apiKey" {
			val, _ := io.ReadAll(io.LimitReader(part, 4096))
			_ = part.Close()
			if strings.TrimSpace(string(val)) != "" {
				return true
			}
			continue
		}
		_ = part.Close()
	}
	return false
}

func skipJSONWhitespace(b []byte, i int) int {
	for i < len(b) {
		switch b[i] {
		case ' ', '\t', '\r', '\n':
			i++
		default:
			return i
		}
	}
	return i
}

// skipJSONString advances past a JSON string starting at opening quote b[i] == '"'.
// Returns the index immediately after the closing quote, or -1 if malformed.
func skipJSONString(b []byte, i int) int {
	if i >= len(b) || b[i] != '"' {
		return -1
	}
	i++
	for i < len(b) {
		c := b[i]
		if c == '\\' {
			i += 2
			continue
		}
		if c == '"' {
			return i + 1
		}
		i++
	}
	return -1
}

// skipJSONValue advances past any JSON value starting at b[i] without allocating.
// Returns the index immediately after the value, or -1 if malformed.
func skipJSONValue(b []byte, i int) int {
	i = skipJSONWhitespace(b, i)
	if i >= len(b) {
		return -1
	}
	switch b[i] {
	case '"':
		return skipJSONString(b, i)
	case '{', '[':
		depth := 0
		for i < len(b) {
			switch b[i] {
			case '"':
				next := skipJSONString(b, i)
				if next < 0 {
					return -1
				}
				i = next
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					return i + 1
				}
			}
			i++
		}
		return -1
	default:
		// number, true, false, null
		start := i
		for i < len(b) {
			switch b[i] {
			case ' ', '\t', '\r', '\n', ',', '}', ']':
				if i == start {
					return -1
				}
				return i
			default:
				i++
			}
		}
		if i == start {
			return -1
		}
		return i
	}
}

// scanTopLevelJSONAPIKey inspects all top-level fields of a JSON object without unmarshaling
// large sibling fields (such as 6 MB base64 imageDataUrl strings) and returns true iff
// a top-level string field "apiKey" (case-insensitive match after JSON escape decoding, matching
// Go encoding/json) appears exactly once and its trimmed string value is non-empty.
// Duplicate "apiKey" keys are rejected (returns false) to prevent last-key-wins quota bypasses.
func scanTopLevelJSONAPIKey(b []byte) bool {
	i := skipJSONWhitespace(b, 0)
	if i >= len(b) || b[i] != '{' {
		return false
	}
	i++
	apiKeyCount := 0
	lastNonEmpty := false
	for {
		i = skipJSONWhitespace(b, i)
		if i >= len(b) {
			return false
		}
		if b[i] == '}' {
			return false
		}
		keyStart := i
		keyEnd := skipJSONString(b, i)
		if keyEnd < 0 {
			return false
		}
		rawKey := b[keyStart:keyEnd]
		isAPIKey := false
		if len(rawKey) == 8 && bytes.EqualFold(rawKey, []byte(`"apiKey"`)) {
			isAPIKey = true
		} else if bytes.IndexByte(rawKey, '\\') >= 0 {
			var decodedKey string
			if json.Unmarshal(rawKey, &decodedKey) == nil && strings.EqualFold(decodedKey, "apiKey") {
				isAPIKey = true
			}
		}

		i = skipJSONWhitespace(b, keyEnd)
		if i >= len(b) || b[i] != ':' {
			return false
		}
		i = skipJSONWhitespace(b, i+1)
		if i >= len(b) {
			return false
		}

		if isAPIKey {
			apiKeyCount++
			if apiKeyCount > 1 {
				return false
			}
			if b[i] == '"' {
				valEnd := skipJSONString(b, i)
				if valEnd < 0 {
					return false
				}
				var val string
				lastNonEmpty = json.Unmarshal(b[i:valEnd], &val) == nil && strings.TrimSpace(val) != ""
				i = valEnd
			} else {
				next := skipJSONValue(b, i)
				if next < 0 {
					return false
				}
				lastNonEmpty = false
				i = next
			}
		} else {
			next := skipJSONValue(b, i)
			if next < 0 {
				return false
			}
			i = next
		}

		i = skipJSONWhitespace(b, i)
		if i >= len(b) {
			return false
		}
		if b[i] == ',' {
			i++
			continue
		}
		if b[i] == '}' {
			return skipJSONWhitespace(b, i+1) == len(b) && apiKeyCount == 1 && lastNonEmpty
		}
		return false
	}
}
