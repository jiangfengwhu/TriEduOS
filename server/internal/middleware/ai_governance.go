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
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	DefaultAIUserRPM                 = 30
	DefaultAISchoolRPM               = 180
	DefaultAIUserTPM                 = int64(60000)
	DefaultAISchoolTPM               = int64(300000)
	DefaultAIUserMaxConcurrent       = 4
	DefaultAISchoolMaxConcurr        = 24
	DefaultBackgroundEstimatedTokens = int64(4000)
	DefaultAIDemoDailyTokenLimit     = int64(20000)
	DefaultAIDemoRPMLimit            = 10
	DefaultAIDemoTPMLimit            = int64(8000)
	DefaultAIDemoMaxConcurrent       = 2
	defaultGovernancePeekBytes       = apierror.LargePayloadMaxJSONBodyBytes // 10 MiB max body scan for multimodal BYOK
	defaultQuotaPolicyCacheTTL       = 30 * time.Second
	defaultDailyUsageCacheTTL        = 10 * time.Second
	defaultSchoolBYOKCacheTTL        = 15 * time.Second
	defaultGovCacheMaxEntries        = 4096

	govConcurrencySlotKey = "_ai_governor_concurrency_slot"
	HeaderAIBYOK          = "X-AI-BYOK"
)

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

type bgTPMReservation struct {
	schoolID        string
	userID          string
	estimatedTokens int64
	bucketTime      time.Time
	hasUserTPM      bool
	hasSchoolTPM    bool
	reconciled      atomic.Bool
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
	QuotaProvider             AIQuotaProvider
	Store                     GovernanceStore // 可选共享状态存储（PostgreSQL / Redis），为空时默认使用内存实现
	FallbackStore             GovernanceStore // 共享存储短时故障时的有界本地兜底存储
	FailOpenToLocal           *bool           // 前台请求在共享存储故障时是否降级到本地兜底（默认 true）；后台任务恒定 fail-closed
	SchoolBYOKChecker         func(ctx context.Context, schoolID string) (bool, error)
	FamilyBonusChecker        func(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, error)
	FamilyPackReserver        func(ctx context.Context, schoolID, userID, role, requestID string, estimatedTokens int64, ttl time.Duration, now time.Time) (reservationID string, allowed bool, err error)
	FamilyPackReleaser        func(ctx context.Context, reservationID string) error
	ExamLockChecker           func(ctx context.Context, user *auth.AuthUser) error
	DefaultUserRPM            int
	DefaultSchoolRPM          int
	DefaultUserTPM            int64
	DefaultSchoolTPM          int64
	DefaultUserConcurr        int
	DefaultSchoolConcur       int
	BackgroundEstimatedTokens int64 // <=0 uses DefaultBackgroundEstimatedTokens
	RPMWindow                 time.Duration
	LeaseTTL                  time.Duration // 并发租约 TTL（<=0 默认 2m）
	ReservationTTL            time.Duration // 日配额预留 TTL（<=0 默认 3m）
	PolicyCacheTTL            time.Duration // <=0 uses default (30s)
	DailyUsageCacheTTL        time.Duration // <=0 uses default (10s)
	SchoolBYOKCacheTTL        time.Duration // <=0 uses default (15s)
	DemoForceMock             bool          // 为 true 时强制将无自有 Key 的演示账号路由至 Mock
	DemoDailyTokenLimit       int64         // 演示账号默认日配额上限（学校无自定义策略时生效）
	DemoRPMLimit              int           // 演示账号默认 RPM 上限
	DemoTPMLimit              int64         // 演示账号默认 TPM 上限
	DemoMaxConcurrent         int           // 演示账号默认并发上限
	IsProd                    bool
	Now                       func() time.Time
}

// AIGovernor enforces RPM, TPM, in-flight concurrency leases, and daily platform token quotas
// across all AI and Agent write endpoints. Request-level and school-level BYOK requests are
// exempt from daily platform token quota deduction/rejection, while still subject to RPM, TPM, and concurrency limits.
type AIGovernor struct {
	quotaProvider           AIQuotaProvider
	store                   GovernanceStore
	fallbackStore           GovernanceStore
	failOpenToLocal         bool
	schoolBYOKChecker       func(ctx context.Context, schoolID string) (bool, error)
	familyBonusChecker      func(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, error)
	familyPackReserver      func(ctx context.Context, schoolID, userID, role, requestID string, estimatedTokens int64, ttl time.Duration, now time.Time) (string, bool, error)
	familyPackReleaser      func(ctx context.Context, reservationID string) error
	examLockChecker         func(ctx context.Context, user *auth.AuthUser) error
	defaultUserRPM          int
	defaultSchoolRPM        int
	defaultUserTPM          int64
	defaultSchoolTPM        int64
	defaultUserConcurr      int
	defaultSchoolConcur     int
	bgEstimatedTokensPerRun int64
	rpmWindow               time.Duration
	leaseTTL                time.Duration
	reservationTTL          time.Duration
	policyCacheTTL          time.Duration
	dailyUsageCacheTTL      time.Duration
	schoolBYOKCacheTTL      time.Duration
	demoForceMock           bool
	demoDailyTokenLimit     int64
	demoRPMLimit            int
	demoTPMLimit            int64
	demoMaxConcurrent       int
	isProd                  bool
	now                     func() time.Time

	bgTPMMu           sync.Mutex
	bgTPMReservations map[string][]*bgTPMReservation

	cacheMu                sync.Mutex
	policyCache            map[string]*quotaPolicyCacheEntry
	policyLRU              *list.List
	dailyUsageCache        map[string]*dailyUsageCacheEntry
	dailyUsageLRU          *list.List
	dailyUsagePendingDelta map[string]int64
	schoolBYOKCache        map[string]*schoolBYOKCacheEntry
	schoolBYOKLRU          *list.List
	cacheMaxEntries        int
}

func NewAIGovernor(cfg AIGovernanceConfig) *AIGovernor {
	if cfg.DefaultUserRPM <= 0 {
		cfg.DefaultUserRPM = DefaultAIUserRPM
	}
	if cfg.DefaultSchoolRPM <= 0 {
		cfg.DefaultSchoolRPM = DefaultAISchoolRPM
	}
	if cfg.DefaultUserTPM <= 0 {
		cfg.DefaultUserTPM = DefaultAIUserTPM
	}
	if cfg.DefaultSchoolTPM <= 0 {
		cfg.DefaultSchoolTPM = DefaultAISchoolTPM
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
	leaseTTL := cfg.LeaseTTL
	if leaseTTL <= 0 {
		leaseTTL = defaultGovernanceLeaseTTL
	}
	reservationTTL := cfg.ReservationTTL
	if reservationTTL <= 0 {
		reservationTTL = defaultGovernanceReservationTTL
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
	demoDailyLimit := cfg.DemoDailyTokenLimit
	if demoDailyLimit <= 0 {
		demoDailyLimit = DefaultAIDemoDailyTokenLimit
	}
	demoRPM := cfg.DemoRPMLimit
	if demoRPM <= 0 {
		demoRPM = DefaultAIDemoRPMLimit
	}
	demoTPM := cfg.DemoTPMLimit
	if demoTPM <= 0 {
		demoTPM = DefaultAIDemoTPMLimit
	}
	demoConcurr := cfg.DemoMaxConcurrent
	if demoConcurr <= 0 {
		demoConcurr = DefaultAIDemoMaxConcurrent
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
	store := cfg.Store
	if store == nil {
		store = NewMemoryGovernanceStore()
	}
	fallbackStore := cfg.FallbackStore
	if fallbackStore == nil {
		fallbackStore = NewMemoryGovernanceStore()
	}
	failOpen := true
	if cfg.FailOpenToLocal != nil {
		failOpen = *cfg.FailOpenToLocal
	}
	return &AIGovernor{
		quotaProvider:           cfg.QuotaProvider,
		store:                   store,
		fallbackStore:           fallbackStore,
		failOpenToLocal:         failOpen,
		schoolBYOKChecker:       byokChecker,
		familyBonusChecker:      cfg.FamilyBonusChecker,
		familyPackReserver:      cfg.FamilyPackReserver,
		familyPackReleaser:      cfg.FamilyPackReleaser,
		examLockChecker:         cfg.ExamLockChecker,
		defaultUserRPM:          cfg.DefaultUserRPM,
		defaultSchoolRPM:        cfg.DefaultSchoolRPM,
		defaultUserTPM:          cfg.DefaultUserTPM,
		defaultSchoolTPM:        cfg.DefaultSchoolTPM,
		defaultUserConcurr:      cfg.DefaultUserConcurr,
		defaultSchoolConcur:     cfg.DefaultSchoolConcur,
		bgEstimatedTokensPerRun: bgEstTokens,
		rpmWindow:               cfg.RPMWindow,
		leaseTTL:                leaseTTL,
		reservationTTL:          reservationTTL,
		policyCacheTTL:          policyTTL,
		dailyUsageCacheTTL:      dailyTTL,
		schoolBYOKCacheTTL:      schoolBYOKTTL,
		demoForceMock:           cfg.DemoForceMock,
		demoDailyTokenLimit:     demoDailyLimit,
		demoRPMLimit:            demoRPM,
		demoTPMLimit:            demoTPM,
		demoMaxConcurrent:       demoConcurr,
		isProd:                  cfg.IsProd,
		now:                     nowFn,
		policyCache:             make(map[string]*quotaPolicyCacheEntry),
		policyLRU:               list.New(),
		dailyUsageCache:         make(map[string]*dailyUsageCacheEntry),
		dailyUsageLRU:           list.New(),
		dailyUsagePendingDelta:  make(map[string]int64),
		schoolBYOKCache:         make(map[string]*schoolBYOKCacheEntry),
		schoolBYOKLRU:           list.New(),
		cacheMaxEntries:         defaultGovCacheMaxEntries,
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
// 同时累加 dailyUsagePendingDelta，确保并发查库期间的增量不会被旧快照覆写丢失。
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
	if g.dailyUsagePendingDelta == nil {
		g.dailyUsagePendingDelta = make(map[string]int64)
	}
	for _, k := range keys {
		g.dailyUsagePendingDelta[k] += delta
		if entry, ok := g.dailyUsageCache[k]; ok && now.Before(entry.expiresAt) {
			entry.tokens += delta
			if g.dailyUsageLRU != nil && entry.elem != nil {
				g.dailyUsageLRU.MoveToFront(entry.elem)
			}
		}
	}
	g.cacheMu.Unlock()
}

func bgTPMReservationKey(schoolID, userID string) string {
	return strings.TrimSpace(schoolID) + "|" + strings.TrimSpace(userID)
}

func (g *AIGovernor) registerBackgroundTPMReservation(res *bgTPMReservation) {
	if g == nil || res == nil || res.estimatedTokens <= 0 || (!res.hasUserTPM && !res.hasSchoolTPM) {
		return
	}
	key := bgTPMReservationKey(res.schoolID, res.userID)
	g.bgTPMMu.Lock()
	if g.bgTPMReservations == nil {
		g.bgTPMReservations = make(map[string][]*bgTPMReservation)
	}
	g.bgTPMReservations[key] = append(g.bgTPMReservations[key], res)
	g.bgTPMMu.Unlock()
}

func (g *AIGovernor) removeBackgroundTPMReservation(res *bgTPMReservation) {
	if g == nil || res == nil {
		return
	}
	key := bgTPMReservationKey(res.schoolID, res.userID)
	g.bgTPMMu.Lock()
	if list := g.bgTPMReservations[key]; len(list) > 0 {
		filtered := list[:0]
		for _, item := range list {
			if item != res {
				filtered = append(filtered, item)
			}
		}
		if len(filtered) == 0 {
			delete(g.bgTPMReservations, key)
		} else {
			g.bgTPMReservations[key] = filtered
		}
	}
	g.bgTPMMu.Unlock()
}

func (g *AIGovernor) popBackgroundTPMReservation(schoolID, userID string) *bgTPMReservation {
	if g == nil {
		return nil
	}
	key := bgTPMReservationKey(schoolID, userID)
	g.bgTPMMu.Lock()
	defer g.bgTPMMu.Unlock()
	list := g.bgTPMReservations[key]
	for len(list) > 0 {
		head := list[0]
		list = list[1:]
		if len(list) == 0 {
			delete(g.bgTPMReservations, key)
		} else {
			g.bgTPMReservations[key] = list
		}
		if head != nil && head.reconciled.CompareAndSwap(false, true) {
			return head
		}
	}
	return nil
}

func (g *AIGovernor) adjustTPMScope(ctx context.Context, scopeKey string, delta int64, bucketTime time.Time) {
	if g == nil || delta == 0 || strings.TrimSpace(scopeKey) == "" {
		return
	}
	if err := g.store.AdjustRateUsage(ctx, scopeKey, delta, g.rpmWindow, bucketTime); err != nil && g.failOpenToLocal && g.fallbackStore != nil {
		_ = g.fallbackStore.AdjustRateUsage(ctx, scopeKey, delta, g.rpmWindow, bucketTime)
	}
}

// RecordTPMUsage 在真实模型调用完成后将实际消耗的 Token 数写入共享滑动窗口 TPM 计数器。
// 若该调用对应后台工作流的在途 TPM 预占，则按 actualTokens - estimatedTokens 执行单次幂等差额对账，
// 避免后台任务被重复扣减两倍 TPM。
func (g *AIGovernor) RecordTPMUsage(schoolID, userID string, tokens int64, ts time.Time) {
	if g == nil || tokens <= 0 {
		return
	}
	if ts.IsZero() {
		ts = g.now()
	}
	ctx := context.Background()
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(userID)

	if res := g.popBackgroundTPMReservation(sid, uid); res != nil {
		delta := tokens - res.estimatedTokens
		if delta != 0 {
			if res.hasUserTPM && uid != "" {
				g.adjustTPMScope(ctx, "tpm:user:"+uid, delta, res.bucketTime)
			}
			if res.hasSchoolTPM && sid != "" {
				g.adjustTPMScope(ctx, "tpm:school:"+sid, delta, res.bucketTime)
			}
		}
		return
	}

	if uid != "" {
		scopeKey := "tpm:user:" + uid
		if err := g.store.AddRateUsage(ctx, scopeKey, tokens, g.rpmWindow, ts); err != nil && g.failOpenToLocal && g.fallbackStore != nil {
			_ = g.fallbackStore.AddRateUsage(ctx, scopeKey, tokens, g.rpmWindow, ts)
		}
	}
	if sid != "" {
		scopeKey := "tpm:school:" + sid
		if err := g.store.AddRateUsage(ctx, scopeKey, tokens, g.rpmWindow, ts); err != nil && g.failOpenToLocal && g.fallbackStore != nil {
			_ = g.fallbackStore.AddRateUsage(ctx, scopeKey, tokens, g.rpmWindow, ts)
		}
	}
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
	prefix := sid + "|"
	g.cacheMu.Lock()
	for k, entry := range g.dailyUsageCache {
		if entry.schoolID == sid {
			if g.dailyUsageLRU != nil && entry.elem != nil {
				g.dailyUsageLRU.Remove(entry.elem)
			}
			delete(g.dailyUsageCache, k)
		}
	}
	for k := range g.dailyUsagePendingDelta {
		if strings.HasPrefix(k, prefix) {
			delete(g.dailyUsagePendingDelta, k)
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
	startDelta := g.dailyUsagePendingDelta[key]
	g.cacheMu.Unlock()

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	usedTokens, err := g.quotaProvider.GetDailyPlatformTokens(qCtx, schoolID, role, date)
	cancel()
	if err != nil {
		return 0, err
	}

	g.cacheMu.Lock()
	concurrentDelta := max(g.dailyUsagePendingDelta[key]-startDelta, 0)
	effectiveTokens := usedTokens + concurrentDelta
	writeNow := g.now()
	if existing, ok := g.dailyUsageCache[key]; ok {
		if writeNow.Before(existing.expiresAt) && existing.tokens > effectiveTokens {
			effectiveTokens = existing.tokens
		}
		existing.tokens = effectiveTokens
		existing.expiresAt = writeNow.Add(g.dailyUsageCacheTTL)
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
			tokens:    effectiveTokens,
			expiresAt: writeNow.Add(g.dailyUsageCacheTTL),
		}
		entry.elem = g.dailyUsageLRU.PushFront(entry)
		g.dailyUsageCache[key] = entry
	}
	g.cacheMu.Unlock()
	return effectiveTokens, nil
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
	reserved, rErr := g.store.GetActiveDailyReservedTokens(ctx, sid, policy.Role, now, now)
	if rErr != nil {
		slog.WarnContext(ctx, "ai_background_reserved_lookup_failed",
			slog.String("school_id", sid),
			slog.String("error", rErr.Error()),
		)
		return apierror.ServiceUnavailable(
			"AI_QUOTA_UNAVAILABLE",
			"学校 AI 预留配额查询异常，本次定时工作流已安全跳过。",
		)
	}
	if usedTokens+reserved >= policy.DailyTokenLimit {
		return apierror.TooManyRequests(
			"AI_DAILY_QUOTA_EXCEEDED",
			"当前学校或角色今日平台 AI Token 配额已用尽，本次定时工作流已顺延至下一周期。",
		)
	}
	return nil
}

type policyResolveOptions struct {
	failClosed         bool
	lookupFailLogEvent string
	lookupFailMessage  string
}

type resolvedAdmissionPolicy struct {
	policy            *repository.AIQuotaPolicy
	demoPolicyApplied bool
	userRPM           int
	userMaxConcurr    int
	userTPM           int64
	schoolRPM         int
	schoolMaxConcurr  int
	schoolTPM         int64
}

func (g *AIGovernor) resolveAdmissionPolicy(
	ctx context.Context,
	schoolID, role string,
	isDemo bool,
	opts policyResolveOptions,
) (resolvedAdmissionPolicy, error) {
	sid := strings.TrimSpace(schoolID)
	rl := strings.TrimSpace(role)

	var policy *repository.AIQuotaPolicy
	if g.quotaProvider != nil && sid != "" {
		p, err := g.getEffectiveQuotaPolicy(ctx, sid, rl)
		if err != nil {
			slog.WarnContext(ctx, opts.lookupFailLogEvent,
				slog.String("school_id", sid),
				slog.String("role", rl),
				slog.String("error", err.Error()),
			)
			if opts.failClosed {
				return resolvedAdmissionPolicy{}, apierror.ServiceUnavailable(
					"AI_QUOTA_UNAVAILABLE",
					opts.lookupFailMessage,
				)
			}
		} else {
			policy = p
		}
	}

	// 演示账号独立配额隔离：当学校未配置生效配额策略时强制套用演示默认低配额策略。
	demoPolicyApplied := false
	if isDemo && (policy == nil || !policy.Enabled || policy.DailyTokenLimit <= 0) {
		demoRole := rl
		if demoRole == "" {
			demoRole = "*"
		}
		policy = &repository.AIQuotaPolicy{
			SchoolID:        sid,
			Role:            demoRole,
			DailyTokenLimit: g.demoDailyTokenLimit,
			RPMLimit:        g.demoRPMLimit,
			MaxConcurrent:   g.demoMaxConcurrent,
			Enabled:         true,
		}
		demoPolicyApplied = true
	}

	userRPM := g.defaultUserRPM
	userMaxConcurr := g.defaultUserConcurr
	userTPM := g.defaultUserTPM
	if policy != nil && policy.Enabled {
		if policy.RPMLimit > 0 {
			userRPM = policy.RPMLimit
		}
		if policy.MaxConcurrent > 0 {
			userMaxConcurr = policy.MaxConcurrent
		}
	}
	if demoPolicyApplied && g.demoTPMLimit > 0 {
		userTPM = min(userTPM, g.demoTPMLimit)
	}

	return resolvedAdmissionPolicy{
		policy:            policy,
		demoPolicyApplied: demoPolicyApplied,
		userRPM:           userRPM,
		userMaxConcurr:    userMaxConcurr,
		userTPM:           userTPM,
		schoolRPM:         max(g.defaultSchoolRPM, userRPM),
		schoolMaxConcurr:  max(g.defaultSchoolConcur, userMaxConcurr),
		schoolTPM:         max(g.defaultSchoolTPM, userTPM),
	}, nil
}

// AcquireBackgroundAdmission enforces unified background admission across replicas via GovernanceStore:
// 1) daily platform token quota + TTL reservation (fail-closed; demo low quota & demoForceMock isolation)
// 2) user & school concurrency leases with TTL
// 3) user & school sliding-window RPM & TPM budgets (with idempotent post-call reconciliation / refund)
// Checks daily quota and concurrency BEFORE consuming RPM/TPM so rejected runs never waste rate budget.
func (g *AIGovernor) AcquireBackgroundAdmission(
	ctx context.Context,
	schoolID, userID, role string,
	isDemo bool,
) (func(), bool, error) {
	if g == nil {
		return func() {}, false, nil
	}
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(userID)
	rl := strings.TrimSpace(role)

	// 1. Load effective school/role quota policy and resolve rate/concurrency limits (fail-closed for background jobs).
	resolved, err := g.resolveAdmissionPolicy(ctx, sid, rl, isDemo, policyResolveOptions{
		failClosed:         true,
		lookupFailLogEvent: "ai_background_quota_policy_lookup_failed",
		lookupFailMessage:  "学校 AI 配额策略查询异常，本次定时工作流已安全跳过。",
	})
	if err != nil {
		return nil, false, err
	}
	policy := resolved.policy

	now := g.now()
	est := g.bgEstimatedTokensPerRun
	if est <= 0 {
		est = DefaultBackgroundEstimatedTokens
	}

	// 2. Daily platform token quota check & atomic shared reservation FIRST (fail-closed; school BYOK & demoForceMock exempt).
	forceMockActive := isDemo && g.demoForceMock
	hasSchoolBYOK := sid != "" && g.hasSchoolBYOK(ctx, sid)
	quotaApplies := !forceMockActive && !hasSchoolBYOK && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && sid != ""
	var reservationID string
	if quotaApplies {
		usedTokens, err := g.getDailyPlatformTokens(ctx, sid, policy.Role, now)
		if err != nil {
			slog.WarnContext(ctx, "ai_background_daily_usage_lookup_failed",
				slog.String("school_id", sid),
				slog.String("error", err.Error()),
			)
			return nil, false, apierror.ServiceUnavailable(
				"AI_QUOTA_UNAVAILABLE",
				"学校 AI 用量查询异常，本次定时工作流已安全跳过。",
			)
		}
		if usedTokens >= policy.DailyTokenLimit {
			return nil, false, apierror.TooManyRequests(
				"AI_DAILY_QUOTA_EXCEEDED",
				"当前学校或角色今日平台 AI Token 配额已用尽，本次定时工作流已顺延至下一周期。",
			)
		}
		resID, allowed, resErr := g.store.ReserveDailyTokens(ctx, sid, policy.Role, now, usedTokens, policy.DailyTokenLimit, est, g.reservationTTL, now)
		if resErr != nil {
			slog.WarnContext(ctx, "ai_background_daily_reserve_failed",
				slog.String("school_id", sid),
				slog.String("error", resErr.Error()),
			)
			return nil, false, apierror.ServiceUnavailable(
				"AI_QUOTA_UNAVAILABLE",
				"学校 AI 预留配额写入异常，本次定时工作流已安全跳过。",
			)
		}
		if !allowed {
			return nil, false, apierror.TooManyRequests(
				"AI_DAILY_QUOTA_EXCEEDED",
				"当前学校今日平台 AI Token 预留配额已满，本次定时工作流已顺延至下一周期。",
			)
		}
		reservationID = resID
	}

	releaseReservation := func() {
		if reservationID != "" {
			_ = g.store.ReleaseDailyReservation(context.Background(), reservationID)
		}
	}

	// 3. Unified atomic admission: concurrency leases + sliding-window RPM & TPM budgets in a single transaction.
	// On rejection or error, the transaction rolls back cleanly and we release the daily quota reservation.
	userKey := ""
	if uid != "" {
		userKey = "user:" + uid
	}
	rateChecks := make([]AdmissionRateCheck, 0, 4)
	reservedUserTPM := false
	reservedSchoolTPM := false
	if userKey != "" {
		rateChecks = append(rateChecks, AdmissionRateCheck{
			ScopeKey:        "rpm:" + userKey,
			Delta:           1,
			Limit:           int64(resolved.userRPM),
			Window:          g.rpmWindow,
			RejectedCode:    "AI_RPM_LIMITED",
			RejectedMessage: "当前用户 AI 请求频率已达上限，本次定时工作流已顺延至下一周期。",
		})
		if !forceMockActive && resolved.userTPM > 0 {
			reservedUserTPM = true
			rateChecks = append(rateChecks, AdmissionRateCheck{
				ScopeKey:        "tpm:" + userKey,
				Delta:           est,
				Limit:           resolved.userTPM,
				Window:          g.rpmWindow,
				RejectedCode:    "AI_TPM_LIMITED",
				RejectedMessage: "当前用户 AI 每分钟令牌速率已达上限，本次定时工作流已顺延至下一周期。",
			})
		}
	}
	if sid != "" {
		rateChecks = append(rateChecks, AdmissionRateCheck{
			ScopeKey:        "rpm:school:" + sid,
			Delta:           1,
			Limit:           int64(resolved.schoolRPM),
			Window:          g.rpmWindow,
			RejectedCode:    "AI_SCHOOL_RPM_LIMITED",
			RejectedMessage: "当前学校 AI 请求频率已达上限，本次定时工作流已顺延至下一周期。",
		})
		if !forceMockActive && resolved.schoolTPM > 0 {
			reservedSchoolTPM = true
			rateChecks = append(rateChecks, AdmissionRateCheck{
				ScopeKey:        "tpm:school:" + sid,
				Delta:           est,
				Limit:           resolved.schoolTPM,
				Window:          g.rpmWindow,
				RejectedCode:    "AI_SCHOOL_TPM_LIMITED",
				RejectedMessage: "当前学校 AI 每分钟令牌速率已达上限，本次定时工作流已顺延至下一周期。",
			})
		}
	}

	admRes, admErr := g.store.AcquireAdmission(ctx, AdmissionRequest{
		UserKey:     userKey,
		UserLimit:   resolved.userMaxConcurr,
		SchoolID:    sid,
		SchoolLimit: resolved.schoolMaxConcurr,
		LeaseTTL:    g.leaseTTL,
		RateChecks:  rateChecks,
		Now:         now,
	})
	if admErr != nil {
		releaseReservation()
		slog.WarnContext(ctx, "ai_background_admission_failed",
			slog.String("school_id", sid),
			slog.String("error", admErr.Error()),
		)
		return nil, false, apierror.ServiceUnavailable(
			"AI_QUOTA_UNAVAILABLE",
			"学校 AI 准入状态异常，本次定时工作流已安全跳过。",
		)
	}
	if !admRes.Allowed {
		releaseReservation()
		return nil, false, apierror.TooManyRequests(admRes.RejectedCode, admRes.RejectedMessage)
	}

	var tpmRes *bgTPMReservation
	if (reservedUserTPM || reservedSchoolTPM) && est > 0 {
		tpmRes = &bgTPMReservation{
			schoolID:        sid,
			userID:          uid,
			estimatedTokens: est,
			bucketTime:      now,
			hasUserTPM:      reservedUserTPM,
			hasSchoolTPM:    reservedSchoolTPM,
		}
		g.registerBackgroundTPMReservation(tpmRes)
	}

	leaseID := admRes.LeaseID
	releaseLeaseAndReservation := func() {
		if tpmRes != nil {
			g.removeBackgroundTPMReservation(tpmRes)
			if tpmRes.reconciled.CompareAndSwap(false, true) {
				bgCtx := context.Background()
				if tpmRes.hasUserTPM && tpmRes.userID != "" {
					g.adjustTPMScope(bgCtx, "tpm:user:"+tpmRes.userID, -tpmRes.estimatedTokens, tpmRes.bucketTime)
				}
				if tpmRes.hasSchoolTPM && tpmRes.schoolID != "" {
					g.adjustTPMScope(bgCtx, "tpm:school:"+tpmRes.schoolID, -tpmRes.estimatedTokens, tpmRes.bucketTime)
				}
			}
		}
		if leaseID != "" {
			_ = g.store.ReleaseConcurrencyLease(context.Background(), leaseID)
		}
		releaseReservation()
	}

	var once sync.Once
	release := func() {
		once.Do(releaseLeaseAndReservation)
	}
	return release, forceMockActive, nil
}

// ReserveBatchDailyTokens atomically reserves estimated daily platform tokens for a multi-page
// batch job (such as teacher paper scan OCR) before background dispatch. It follows the same
// school BYOK, demoForceMock, and demo default policy rules as AcquireBackgroundAdmission.
func (g *AIGovernor) ReserveBatchDailyTokens(
	ctx context.Context,
	schoolID, role string,
	isDemo bool,
	estimatedTokens int64,
) (release func(), err error) {
	if g == nil || g.quotaProvider == nil || estimatedTokens <= 0 {
		return func() {}, nil
	}
	sid := strings.TrimSpace(schoolID)
	rl := strings.TrimSpace(role)
	if sid == "" || (isDemo && g.demoForceMock) || g.hasSchoolBYOK(ctx, sid) {
		return func() {}, nil
	}

	resolved, err := g.resolveAdmissionPolicy(ctx, sid, rl, isDemo, policyResolveOptions{
		failClosed:         true,
		lookupFailLogEvent: "ai_batch_quota_policy_lookup_failed",
		lookupFailMessage:  "学校 AI 配额策略查询异常，请稍后重试。",
	})
	if err != nil {
		return nil, err
	}
	policy := resolved.policy
	if policy == nil || !policy.Enabled || policy.DailyTokenLimit <= 0 {
		return func() {}, nil
	}

	now := g.now()
	usedTokens, err := g.getDailyPlatformTokens(ctx, sid, policy.Role, now)
	if err != nil {
		slog.WarnContext(ctx, "ai_batch_daily_usage_lookup_failed",
			slog.String("school_id", sid),
			slog.String("role", policy.Role),
			slog.String("error", err.Error()),
		)
		return nil, apierror.ServiceUnavailable("AI_QUOTA_UNAVAILABLE", "学校 AI 用量查询异常，请稍后重试。")
	}

	var (
		resID   string
		allowed bool
		resErr  error
	)
	if exactStore, ok := g.store.(exactDailyReservationStore); ok {
		resID, allowed, resErr = exactStore.ReserveDailyTokensExact(
			ctx, sid, policy.Role, now, usedTokens, policy.DailyTokenLimit, estimatedTokens, g.reservationTTL, now,
		)
	} else {
		activeReserved, rErr := g.store.GetActiveDailyReservedTokens(ctx, sid, policy.Role, now, now)
		if rErr != nil {
			slog.WarnContext(ctx, "ai_batch_daily_reserved_lookup_failed",
				slog.String("school_id", sid),
				slog.String("role", policy.Role),
				slog.String("error", rErr.Error()),
			)
			return nil, apierror.ServiceUnavailable("AI_QUOTA_UNAVAILABLE", "学校 AI 预留配额查询异常，请稍后重试。")
		}
		if usedTokens+activeReserved+estimatedTokens > policy.DailyTokenLimit {
			return nil, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "当前学校今日平台 AI 配额不足以完成本批扫卷，请减少页数或配置学校 BYOK 后重试。")
		}
		resID, allowed, resErr = g.store.ReserveDailyTokens(
			ctx, sid, policy.Role, now, usedTokens, policy.DailyTokenLimit, estimatedTokens, g.reservationTTL, now,
		)
	}
	if resErr != nil {
		slog.WarnContext(ctx, "ai_batch_daily_reserve_failed",
			slog.String("school_id", sid),
			slog.String("role", policy.Role),
			slog.String("error", resErr.Error()),
		)
		return nil, apierror.ServiceUnavailable("AI_QUOTA_UNAVAILABLE", "学校 AI 预留配额写入异常，请稍后重试。")
	}
	if !allowed {
		return nil, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "当前学校今日平台 AI 配额不足以完成本批扫卷，请减少页数或配置学校 BYOK 后重试。")
	}

	var once sync.Once
	return func() {
		once.Do(func() {
			if resID != "" {
				_ = g.store.ReleaseDailyReservation(context.Background(), resID)
			}
		})
	}, nil
}

// CheckPageQuotaAndTPM performs a read-only check of daily platform token usage and minute-level
// user/school TPM sliding windows before dispatching an individual page in a background batch.
// It does not consume RPM or acquire concurrency leases, and exempts school BYOK & demoForceMock.
func (g *AIGovernor) CheckPageQuotaAndTPM(
	ctx context.Context,
	schoolID, userID, role string,
	isDemo bool,
) error {
	if g == nil {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(userID)
	rl := strings.TrimSpace(role)
	if (isDemo && g.demoForceMock) || (sid != "" && g.hasSchoolBYOK(ctx, sid)) {
		return nil
	}

	resolved, err := g.resolveAdmissionPolicy(ctx, sid, rl, isDemo, policyResolveOptions{
		failClosed:         true,
		lookupFailLogEvent: "ai_page_quota_policy_lookup_failed",
		lookupFailMessage:  "学校 AI 配额策略查询异常，已暂停剩余页面自动识别。",
	})
	if err != nil {
		return err
	}
	policy := resolved.policy

	now := g.now()
	if g.quotaProvider != nil && sid != "" && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 {
		usedTokens, err := g.getDailyPlatformTokens(ctx, sid, policy.Role, now)
		if err != nil {
			slog.WarnContext(ctx, "ai_page_daily_usage_lookup_failed",
				slog.String("school_id", sid),
				slog.String("role", policy.Role),
				slog.String("error", err.Error()),
			)
			return apierror.ServiceUnavailable("AI_QUOTA_UNAVAILABLE", "学校 AI 用量查询异常，已暂停剩余页面自动识别。")
		}
		if usedTokens >= policy.DailyTokenLimit {
			return apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "当前学校今日平台 AI Token 配额已用尽，已暂停剩余页面自动识别。")
		}
	}

	rateChecks := make([]AdmissionRateCheck, 0, 2)
	if uid != "" && resolved.userTPM > 0 {
		rateChecks = append(rateChecks, AdmissionRateCheck{
			ScopeKey:        "tpm:user:" + uid,
			Delta:           0,
			Limit:           resolved.userTPM,
			Window:          g.rpmWindow,
			RejectedCode:    "AI_TPM_LIMITED",
			RejectedMessage: "当前用户 AI 每分钟令牌速率已达上限，已暂停剩余页面自动识别。",
		})
	}
	if sid != "" && resolved.schoolTPM > 0 {
		rateChecks = append(rateChecks, AdmissionRateCheck{
			ScopeKey:        "tpm:school:" + sid,
			Delta:           0,
			Limit:           resolved.schoolTPM,
			Window:          g.rpmWindow,
			RejectedCode:    "AI_SCHOOL_TPM_LIMITED",
			RejectedMessage: "当前学校 AI 每分钟令牌速率已达上限，已暂停剩余页面自动识别。",
		})
	}
	if len(rateChecks) > 0 && g.store != nil {
		res, err := g.store.AcquireAdmission(ctx, AdmissionRequest{
			RateChecks: rateChecks,
			Now:        now,
		})
		if err != nil {
			slog.WarnContext(ctx, "ai_page_tpm_check_failed",
				slog.String("school_id", sid),
				slog.String("user_id", uid),
				slog.String("error", err.Error()),
			)
			return apierror.ServiceUnavailable("AI_QUOTA_UNAVAILABLE", "学校 AI 速率状态查询异常，已暂停剩余页面自动识别。")
		}
		if !res.Allowed {
			return apierror.TooManyRequests(res.RejectedCode, res.RejectedMessage)
		}
	}

	return nil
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

// MiddlewareEnqueueCheck performs lightweight pre-enqueue governance checks (CallMeta injection,
// demo forceMock / request BYOK flags, student exam AI lock, and non-reserving daily quota check)
// without acquiring concurrency leases or consuming RPM/TPM budgets prematurely. Actual concurrency,
// RPM, TPM, and daily reservation enforcement happens when the queued item is dispatched in the background
// via AcquireBackgroundAdmission.
func (g *AIGovernor) MiddlewareEnqueueCheck(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if g == nil {
			c.Next()
			return
		}

		user, hasUser := auth.CurrentUser(c)
		userID := ""
		schoolID := ""
		role := ""
		isDemo := false
		if hasUser && user != nil {
			userID = strings.TrimSpace(user.ID)
			schoolID = strings.TrimSpace(user.SchoolID)
			role = strings.TrimSpace(user.Role)
			isDemo = user.IsDemo
		}

		if c.Request != nil {
			meta := ai.CallMeta{
				SchoolID: schoolID,
				UserID:   userID,
				Role:     role,
				Endpoint: strings.TrimSpace(endpoint),
				IsDemo:   isDemo,
			}
			reqCtx := ai.WithCallMeta(c.Request.Context(), meta)
			if isDemo && g.demoForceMock {
				reqCtx = ai.WithForceMock(reqCtx)
			}
			c.Request = c.Request.WithContext(reqCtx)
		}

		reqCtx := context.Background()
		if c.Request != nil {
			reqCtx = c.Request.Context()
		}

		if g.examLockChecker != nil && hasUser && user != nil && strings.EqualFold(role, "student") {
			if err := g.examLockChecker(reqCtx, user); err != nil {
				apierror.WriteError(c, err, g.isProd)
				return
			}
		}

		forceMockActive := isDemo && g.demoForceMock
		allowRequestBYOK := !endpointDisablesRequestBYOK(endpoint)
		hasSchoolBYOK := schoolID != "" && g.hasSchoolBYOK(reqCtx, schoolID)
		if allowRequestBYOK && requestHasBYOKHeader(c) && !hasSchoolBYOK && c.Request != nil {
			c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
			reqCtx = c.Request.Context()
		}

		if !forceMockActive && !hasSchoolBYOK && !(allowRequestBYOK && requestHasBYOKHeader(c)) && schoolID != "" && g.quotaProvider != nil {
			resolved, _ := g.resolveAdmissionPolicy(reqCtx, schoolID, role, isDemo, policyResolveOptions{
				failClosed:         false,
				lookupFailLogEvent: "ai_enqueue_quota_policy_lookup_failed",
			})
			policy := resolved.policy
			if policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 {
				if usedTokens, err := g.getDailyPlatformTokens(reqCtx, schoolID, policy.Role, g.now()); err == nil && usedTokens >= policy.DailyTokenLimit {
					g.abortTooManyRequestsWithDetails(
						c,
						"AI_DAILY_QUOTA_EXCEEDED",
						time.Minute,
						"当前学校或角色今日平台 AI Token 配额已用尽，暂无法加入新的追问队列。",
						map[string]any{
							"dailyLimit": policy.DailyTokenLimit,
							"usedTokens": usedTokens,
						},
					)
					return
				}
			}
		}

		c.Next()
	}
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
		isDemo := false
		if hasUser && user != nil {
			userID = strings.TrimSpace(user.ID)
			schoolID = strings.TrimSpace(user.SchoolID)
			role = strings.TrimSpace(user.Role)
			isDemo = user.IsDemo
		}

		// Enrich request context with observation metadata for ai.Registry metering hook.
		if c.Request != nil {
			meta := ai.CallMeta{
				SchoolID: schoolID,
				UserID:   userID,
				Role:     role,
				Endpoint: strings.TrimSpace(endpoint),
				IsDemo:   isDemo,
			}
			reqCtx := ai.WithCallMeta(c.Request.Context(), meta)
			if isDemo && g.demoForceMock {
				reqCtx = ai.WithForceMock(reqCtx)
			}
			c.Request = c.Request.WithContext(reqCtx)
		}

		reqCtx := context.Background()
		if c.Request != nil {
			reqCtx = c.Request.Context()
		}

		var familyPackReservationID string
		var familyPackHandedOff bool
		defer func() {
			if familyPackReservationID == "" || g.familyPackReleaser == nil {
				return
			}
			if r := recover(); r != nil {
				_ = g.familyPackReleaser(context.Background(), familyPackReservationID)
				panic(r)
			}
			if !familyPackHandedOff || c.IsAborted() || c.Writer.Status() >= http.StatusBadRequest {
				_ = g.familyPackReleaser(context.Background(), familyPackReservationID)
			}
		}()

		// 0. Unified student active timed-quiz AI lock check (student role only).
		if g.examLockChecker != nil && hasUser && user != nil && strings.EqualFold(role, "student") {
			if err := g.examLockChecker(reqCtx, user); err != nil {
				apierror.WriteError(c, err, g.isProd)
				return
			}
		}

		// Load effective school/role quota policy and resolve rate/concurrency limits (fail-open for foreground).
		resolved, _ := g.resolveAdmissionPolicy(reqCtx, schoolID, role, isDemo, policyResolveOptions{
			failClosed:         false,
			lookupFailLogEvent: "ai_quota_policy_lookup_failed",
		})
		policy := resolved.policy

		// 1. Daily Platform Token Quota Check FIRST (before concurrency & RPM/TPM so rejected requests never waste RPM).
		// Request-level and school-level BYOK requests (and demoForceMock requests routed to Mock) are exempt.
		forceMockActive := isDemo && g.demoForceMock
		quotaActive := !forceMockActive && policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 && g.quotaProvider != nil && schoolID != ""
		allowRequestBYOK := !endpointDisablesRequestBYOK(endpoint)
		if !quotaActive {
			if allowRequestBYOK && requestHasBYOKHeader(c) && !(schoolID != "" && g.hasSchoolBYOK(reqCtx, schoolID)) && c.Request != nil {
				c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
				reqCtx = c.Request.Context()
			}
		} else {
			hasSchoolBYOK := g.hasSchoolBYOK(reqCtx, schoolID)
			if !hasSchoolBYOK {
				if allowRequestBYOK && requestHasBYOKHeader(c) {
					if c.Request != nil {
						c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
						reqCtx = c.Request.Context()
					}
				} else {
					now := g.now()
					usedTokens, err := g.getDailyPlatformTokens(reqCtx, schoolID, policy.Role, now)
					if err != nil {
						slog.WarnContext(reqCtx, "ai_daily_usage_lookup_failed",
							slog.String("school_id", schoolID),
							slog.String("error", err.Error()),
						)
					} else {
						reservedTokens := int64(0)
						if r, rErr := g.store.GetActiveDailyReservedTokens(reqCtx, schoolID, policy.Role, now, now); rErr == nil {
							reservedTokens = r
						}
						if usedTokens+reservedTokens >= policy.DailyTokenLimit {
							hasFamilyBonus := false
							if (role == "parent" || role == "student") && userID != "" {
								if g.familyPackReserver != nil {
									reqID := strings.TrimSpace(observability.RequestIDFromContext(reqCtx))
									if reqID == "" {
										reqID = "fpreq_" + ai.RandomHex(6)
									}
									resID, allowed, rErr := g.familyPackReserver(reqCtx, schoolID, userID, role, reqID, g.bgEstimatedTokensPerRun, g.reservationTTL, now)
									if rErr != nil {
										slog.WarnContext(reqCtx, "ai_family_pack_reserve_failed",
											slog.String("school_id", schoolID),
											slog.String("user_id", userID),
											slog.String("role", role),
											slog.String("error", rErr.Error()),
										)
									} else if allowed {
										hasFamilyBonus = true
										familyPackReservationID = strings.TrimSpace(resID)
										if c.Request != nil {
											c.Request = c.Request.WithContext(ai.WithCallMeta(c.Request.Context(), ai.CallMeta{
												FamilyPackBilled:        true,
												FamilyPackReservationID: familyPackReservationID,
											}))
											reqCtx = c.Request.Context()
										}
									}
								} else if g.familyBonusChecker != nil {
									if bonus, bErr := g.familyBonusChecker(reqCtx, schoolID, userID, role, now); bErr == nil && bonus > 0 {
										hasFamilyBonus = true
										if c.Request != nil {
											c.Request = c.Request.WithContext(ai.WithCallMeta(c.Request.Context(), ai.CallMeta{
												FamilyPackBilled: true,
											}))
											reqCtx = c.Request.Context()
										}
									}
								}
							}
							if hasFamilyBonus {
								// 家庭 AI 加量包余额充足且已完成预占/标记，放行本次请求
							} else if allowRequestBYOK && requestHasBYOKKey(c) {
								if c.Request != nil {
									c.Request = c.Request.WithContext(ai.WithRequireBYOK(c.Request.Context()))
									reqCtx = c.Request.Context()
								}
							} else {
								retryAfter := secondsUntilNextUTCDay(now)
								quotaMsg, quotaDetails := buildDailyQuotaExceededError(role, now)
								g.abortTooManyRequestsWithDetails(
									c,
									"AI_DAILY_QUOTA_EXCEEDED",
									retryAfter,
									quotaMsg,
									quotaDetails,
								)
								return
							}
						}
					}
				}
			}
		}

		// 2. Unified Single-Transaction Atomic Admission: concurrency leases + RPM writes + read-only TPM pre-checks.
		// Rejection on any dimension rolls back the entire transaction without leaking leases or consuming RPM.
		userKey := "ip:" + strings.TrimSpace(c.ClientIP())
		if userID != "" {
			userKey = "user:" + userID
		}
		rateChecks := make([]AdmissionRateCheck, 0, 4)
		rateChecks = append(rateChecks, AdmissionRateCheck{
			ScopeKey:        "rpm:" + userKey,
			Delta:           1,
			Limit:           int64(resolved.userRPM),
			Window:          g.rpmWindow,
			RejectedCode:    "AI_RPM_LIMITED",
			RejectedMessage: "AI 请求过于频繁，请稍后再试。",
		})
		if schoolID != "" {
			rateChecks = append(rateChecks, AdmissionRateCheck{
				ScopeKey:        "rpm:school:" + schoolID,
				Delta:           1,
				Limit:           int64(resolved.schoolRPM),
				Window:          g.rpmWindow,
				RejectedCode:    "AI_SCHOOL_RPM_LIMITED",
				RejectedMessage: "当前学校 AI 请求频率已达上限，请稍后再试。",
			})
		}
		if resolved.userTPM > 0 {
			rateChecks = append(rateChecks, AdmissionRateCheck{
				ScopeKey:        "tpm:" + userKey,
				Delta:           0,
				Limit:           resolved.userTPM,
				Window:          g.rpmWindow,
				RejectedCode:    "AI_TPM_LIMITED",
				RejectedMessage: "当前用户 AI 每分钟令牌速率已达上限，请稍后再试。",
			})
		}
		if schoolID != "" && resolved.schoolTPM > 0 {
			rateChecks = append(rateChecks, AdmissionRateCheck{
				ScopeKey:        "tpm:school:" + schoolID,
				Delta:           0,
				Limit:           resolved.schoolTPM,
				Window:          g.rpmWindow,
				RejectedCode:    "AI_SCHOOL_TPM_LIMITED",
				RejectedMessage: "当前学校 AI 每分钟令牌速率已达上限，请稍后再试。",
			})
		}
		release, code, msg, retryAfter := g.acquireAdmission(reqCtx, AdmissionRequest{
			UserKey:     userKey,
			UserLimit:   resolved.userMaxConcurr,
			SchoolID:    schoolID,
			SchoolLimit: resolved.schoolMaxConcurr,
			LeaseTTL:    g.leaseTTL,
			RateChecks:  rateChecks,
			Now:         g.now(),
		})
		if code != "" {
			if retryAfter <= 0 {
				retryAfter = defaultConcurrencyRetryAfter
			}
			g.abortTooManyRequests(c, code, retryAfter, msg)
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

		if familyPackReservationID != "" {
			familyPackHandedOff = true
		}

		c.Next()
	}
}

func (g *AIGovernor) acquireAdmission(ctx context.Context, req AdmissionRequest) (func(), string, string, time.Duration) {
	if req.Now.IsZero() {
		req.Now = g.now()
	}
	activeStore := g.store
	res, err := activeStore.AcquireAdmission(ctx, req)
	if err != nil {
		slog.WarnContext(ctx, "ai_governance_store_admission_error",
			slog.String("user_key", req.UserKey),
			slog.String("school_id", req.SchoolID),
			slog.String("error", err.Error()),
		)
		if g.failOpenToLocal && g.fallbackStore != nil {
			activeStore = g.fallbackStore
			res, err = activeStore.AcquireAdmission(ctx, req)
		}
		if err != nil {
			return nil, "AI_CONCURRENCY_UNAVAILABLE", "AI 并发治理服务暂不可用，请稍后重试。", defaultConcurrencyRetryAfter
		}
	}
	if !res.Allowed {
		retryAfter := res.RetryAfter
		if retryAfter <= 0 {
			retryAfter = defaultConcurrencyRetryAfter
		}
		return nil, res.RejectedCode, res.RejectedMessage, retryAfter
	}
	leaseID := res.LeaseID
	var once sync.Once
	release := func() {
		once.Do(func() {
			if leaseID != "" {
				_ = activeStore.ReleaseConcurrencyLease(context.Background(), leaseID)
			}
		})
	}
	return release, "", "", 0
}

func (g *AIGovernor) abortTooManyRequests(c *gin.Context, code string, retryAfter time.Duration, message string) {
	g.abortTooManyRequestsWithDetails(c, code, retryAfter, message, nil)
}

func (g *AIGovernor) abortTooManyRequestsWithDetails(
	c *gin.Context,
	code string,
	retryAfter time.Duration,
	message string,
	details map[string]any,
) {
	secs := max(int(math.Ceil(retryAfter.Seconds())), 1)
	c.Header("Retry-After", strconv.Itoa(secs))
	if len(details) > 0 {
		apierror.WriteError(c, apierror.WithDetails(http.StatusTooManyRequests, code, message, details), g.isProd)
		return
	}
	apierror.WriteError(c, apierror.TooManyRequests(code, message), g.isProd)
}

// buildDailyQuotaExceededError 按请求者角色生成差异化的 AI 配额超限提示与结构化恢复动作。
// 学生与家长文案中严禁出现 BYOK 或 API Key 引导，避免 K-12 终端用户遭遇技术凭据死胡同。
func buildDailyQuotaExceededError(role string, now time.Time) (string, map[string]any) {
	utc := now.UTC()
	nextReset := time.Date(utc.Year(), utc.Month(), utc.Day()+1, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	normalizedRole := strings.ToLower(strings.TrimSpace(role))

	switch normalizedRole {
	case "student":
		return "今日学校 AI 学习额度已用完，将于明日 00:00（UTC）自动重置。您可以一键向学校申请扩容，或先继续离线浏览作业与教材。",
			map[string]any{
				"role":           "student",
				"recoveryAction": "request_expansion",
				"allowByok":      false,
				"resetAt":        nextReset,
			}
	case "parent":
		return "今日学校 AI 辅导额度已用完，将于明日 00:00（UTC）自动重置。您可以一键向学校申请扩容或联系任课老师，稍后再试。",
			map[string]any{
				"role":           "parent",
				"recoveryAction": "request_expansion",
				"allowByok":      false,
				"resetAt":        nextReset,
			}
	case "teacher":
		return "当前教师角色或学校今日平台 AI 配额已用尽，将于明日 00:00（UTC）自动重置。建议向学校管理员申请临时扩容，或在高级设置中按需使用个人模型密钥。",
			map[string]any{
				"role":           "teacher",
				"recoveryAction": "request_expansion",
				"allowByok":      true,
				"resetAt":        nextReset,
			}
	case "admin":
		return "本校今日平台 AI Token 配额已用尽，将于明日 00:00（UTC）自动重置。您可在「系统设置 - AI 配额与系统诊断」中升级学校套餐、调整角色限额或配置学校级 API Key。",
			map[string]any{
				"role":           "admin",
				"recoveryAction": "manage_plan_or_byok",
				"allowByok":      true,
				"resetAt":        nextReset,
			}
	default:
		return "今日平台 AI Token 配额已用尽，将于明日 00:00（UTC）自动重置，请明日再试。",
			map[string]any{
				"role":           normalizedRole,
				"recoveryAction": "wait_reset",
				"allowByok":      false,
				"resetAt":        nextReset,
			}
	}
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
	case "agent.action.confirm", "agent.action.invoke", "agent.workflow.trigger", "agent.workflow.manual", "agent.workflow.scheduled":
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
