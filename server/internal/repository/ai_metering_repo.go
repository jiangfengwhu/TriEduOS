package repository

import (
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

const (
	defaultRepoPolicyCacheTTL     = 30 * time.Second
	defaultRepoDailyUsageCacheTTL = 10 * time.Second
	defaultRepoCacheMaxEntries    = 4096
)

type repoPolicyCacheItem struct {
	key       string
	schoolID  string
	policy    *AIQuotaPolicy // nil 表示负缓存
	expiresAt time.Time
	elem      *list.Element
}

type repoDailyUsageCacheItem struct {
	key       string
	schoolID  string
	tokens    int64
	expiresAt time.Time
	elem      *list.Element
}

type aiMeteringRepoCache struct {
	mu           sync.Mutex
	policyTTL    time.Duration
	dailyTTL     time.Duration
	maxEntries   int
	now          func() time.Time
	policyItems  map[string]*repoPolicyCacheItem
	policyLRU    *list.List
	dailyItems   map[string]*repoDailyUsageCacheItem
	dailyLRU     *list.List
}

var aiMeteringRepoCaches sync.Map // map[*AIRepository]*aiMeteringRepoCache

func (r *AIRepository) meteringCache() *aiMeteringRepoCache {
	if r == nil {
		return nil
	}
	if v, ok := aiMeteringRepoCaches.Load(r); ok {
		return v.(*aiMeteringRepoCache)
	}
	c := &aiMeteringRepoCache{
		policyTTL:   defaultRepoPolicyCacheTTL,
		dailyTTL:    defaultRepoDailyUsageCacheTTL,
		maxEntries:  defaultRepoCacheMaxEntries,
		now:         func() time.Time { return time.Now().UTC() },
		policyItems: make(map[string]*repoPolicyCacheItem),
		policyLRU:   list.New(),
		dailyItems:  make(map[string]*repoDailyUsageCacheItem),
		dailyLRU:    list.New(),
	}
	actual, _ := aiMeteringRepoCaches.LoadOrStore(r, c)
	return actual.(*aiMeteringRepoCache)
}

func (c *aiMeteringRepoCache) getPolicy(schoolID, role string) (*AIQuotaPolicy, bool) {
	if c == nil {
		return nil, false
	}
	key := schoolID + "|" + role
	now := c.now()
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.policyItems[key]
	if !ok {
		return nil, false
	}
	if !now.Before(item.expiresAt) {
		if item.elem != nil {
			c.policyLRU.Remove(item.elem)
		}
		delete(c.policyItems, key)
		return nil, false
	}
	if item.elem != nil {
		c.policyLRU.MoveToFront(item.elem)
	}
	if item.policy == nil {
		return nil, true
	}
	cp := *item.policy
	return &cp, true
}

func (c *aiMeteringRepoCache) setPolicy(schoolID, role string, policy *AIQuotaPolicy) {
	if c == nil {
		return
	}
	key := schoolID + "|" + role
	now := c.now()
	var stored *AIQuotaPolicy
	if policy != nil {
		cp := *policy
		stored = &cp
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if existing, ok := c.policyItems[key]; ok {
		existing.policy = stored
		existing.expiresAt = now.Add(c.policyTTL)
		if existing.elem != nil {
			c.policyLRU.MoveToFront(existing.elem)
		}
		return
	}
	for len(c.policyItems) >= c.maxEntries {
		back := c.policyLRU.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*repoPolicyCacheItem)
		c.policyLRU.Remove(back)
		delete(c.policyItems, oldest.key)
	}
	item := &repoPolicyCacheItem{
		key:       key,
		schoolID:  schoolID,
		policy:    stored,
		expiresAt: now.Add(c.policyTTL),
	}
	item.elem = c.policyLRU.PushFront(item)
	c.policyItems[key] = item
}

func (c *aiMeteringRepoCache) invalidateSchoolPolicies(schoolID string) {
	if c == nil || schoolID == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, item := range c.policyItems {
		if item.schoolID == schoolID {
			if item.elem != nil {
				c.policyLRU.Remove(item.elem)
			}
			delete(c.policyItems, k)
		}
	}
}

func (c *aiMeteringRepoCache) getDailyTokens(schoolID, role, day string) (int64, bool) {
	if c == nil {
		return 0, false
	}
	key := schoolID + "|" + role + "|" + day
	now := c.now()
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.dailyItems[key]
	if !ok {
		return 0, false
	}
	if !now.Before(item.expiresAt) {
		if item.elem != nil {
			c.dailyLRU.Remove(item.elem)
		}
		delete(c.dailyItems, key)
		return 0, false
	}
	if item.elem != nil {
		c.dailyLRU.MoveToFront(item.elem)
	}
	return item.tokens, true
}

func (c *aiMeteringRepoCache) setDailyTokens(schoolID, role, day string, tokens int64) {
	if c == nil {
		return
	}
	key := schoolID + "|" + role + "|" + day
	now := c.now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if existing, ok := c.dailyItems[key]; ok {
		existing.tokens = tokens
		existing.expiresAt = now.Add(c.dailyTTL)
		if existing.elem != nil {
			c.dailyLRU.MoveToFront(existing.elem)
		}
		return
	}
	for len(c.dailyItems) >= c.maxEntries {
		back := c.dailyLRU.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*repoDailyUsageCacheItem)
		c.dailyLRU.Remove(back)
		delete(c.dailyItems, oldest.key)
	}
	item := &repoDailyUsageCacheItem{
		key:       key,
		schoolID:  schoolID,
		tokens:    tokens,
		expiresAt: now.Add(c.dailyTTL),
	}
	item.elem = c.dailyLRU.PushFront(item)
	c.dailyItems[key] = item
}

func (c *aiMeteringRepoCache) addDailyTokens(schoolID, role, day string, delta int64) {
	if c == nil || schoolID == "" || delta <= 0 {
		return
	}
	now := c.now()
	keys := []string{schoolID + "|*|" + day}
	if role != "" && role != "*" {
		keys = append(keys, schoolID+"|"+role+"|"+day)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, k := range keys {
		if item, ok := c.dailyItems[k]; ok && now.Before(item.expiresAt) {
			item.tokens += delta
			if item.elem != nil {
				c.dailyLRU.MoveToFront(item.elem)
			}
		}
	}
}

// ==================== AI Metering & Quota Models ====================

type AIUsageFilter struct {
	SchoolID  string
	UserID    string
	Role      string
	Endpoint  string
	Provider  string
	Model     string
	KeySource string
	From      *time.Time
	To        *time.Time
}

type AIUsageSummary struct {
	TotalRequests               int64    `json:"totalRequests"`
	SuccessCount                int64    `json:"successCount"`
	FallbackCount               int64    `json:"fallbackCount"`
	ErrorCount                  int64    `json:"errorCount"`
	ErrorRate                   float64  `json:"errorRate"`
	FallbackRate                float64  `json:"fallbackRate"`
	PromptTokens                int64    `json:"promptTokens"`
	CompletionTokens            int64    `json:"completionTokens"`
	TotalTokens                 int64    `json:"totalTokens"`
	CachedTokens                int64    `json:"cachedTokens"`
	CacheCreationTokens         int64    `json:"cacheCreationTokens"`
	ReasoningTokens             int64    `json:"reasoningTokens"`
	CachedTokenRatio            float64  `json:"cachedTokenRatio"`
	ReasoningTokenRatio         float64  `json:"reasoningTokenRatio"`
	PlatformTokens              int64    `json:"platformTokens"`
	BYOKTokens                  int64    `json:"byokTokens"`
	BYOKRatio                   float64  `json:"byokRatio"`
	EstimatedCostMicros         int64    `json:"estimatedCostMicros"`
	PlatformEstimatedCostMicros int64    `json:"platformEstimatedCostMicros"`
	BYOKEstimatedCostMicros     int64    `json:"byokEstimatedCostMicros"`
	UnpricedRequests            int64    `json:"unpricedRequests"`
	UnpricedModels              []string `json:"unpricedModels"`
	EstimatedCount              int64    `json:"estimatedCount"`
	AvgLatencyMs                float64  `json:"avgLatencyMs"`
	P95LatencyMs                float64  `json:"p95LatencyMs"`
	AvgTTFTMs                   float64  `json:"avgTtftMs"`
	P95TTFTMs                   float64  `json:"p95TtftMs"`
}

type AIUsageEndpointBreakdown struct {
	Endpoint     string  `json:"endpoint"`
	Requests     int64   `json:"requests"`
	ErrorCount   int64   `json:"errorCount"`
	TotalTokens  int64   `json:"totalTokens"`
	AvgLatencyMs float64 `json:"avgLatencyMs"`
	AvgTTFTMs    float64 `json:"avgTtftMs"`
}

type AIUsageModelBreakdown struct {
	Provider            string `json:"provider"`
	Model               string `json:"model"`
	Requests            int64  `json:"requests"`
	ErrorCount          int64  `json:"errorCount"`
	PromptTokens        int64  `json:"promptTokens"`
	CompletionTokens    int64  `json:"completionTokens"`
	TotalTokens         int64  `json:"totalTokens"`
	CachedTokens        int64  `json:"cachedTokens"`
	CacheCreationTokens int64  `json:"cacheCreationTokens"`
	ReasoningTokens     int64  `json:"reasoningTokens"`
	EstimatedCostMicros int64  `json:"estimatedCostMicros"`
	PricingConfigured   bool   `json:"pricingConfigured"`
}

type AIUsageRoleBreakdown struct {
	Role        string `json:"role"`
	Requests    int64  `json:"requests"`
	ErrorCount  int64  `json:"errorCount"`
	TotalTokens int64  `json:"totalTokens"`
}

type AIUsageKeySourceBreakdown struct {
	KeySource   string `json:"keySource"`
	Requests    int64  `json:"requests"`
	TotalTokens int64  `json:"totalTokens"`
}

type AIUsageDailyPoint struct {
	Date                        string `json:"date"`
	Requests                    int64  `json:"requests"`
	ErrorCount                  int64  `json:"errorCount"`
	TotalTokens                 int64  `json:"totalTokens"`
	CachedTokens                int64  `json:"cachedTokens"`
	CacheCreationTokens         int64  `json:"cacheCreationTokens"`
	ReasoningTokens             int64  `json:"reasoningTokens"`
	PlatformTokens              int64  `json:"platformTokens"`
	BYOKTokens                  int64  `json:"byokTokens"`
	EstimatedCostMicros         int64  `json:"estimatedCostMicros"`
	PlatformEstimatedCostMicros int64  `json:"platformEstimatedCostMicros"`
	BYOKEstimatedCostMicros     int64  `json:"byokEstimatedCostMicros"`
}

type AIUsageReport struct {
	Summary     AIUsageSummary              `json:"summary"`
	ByEndpoint  []AIUsageEndpointBreakdown  `json:"byEndpoint"`
	ByModel     []AIUsageModelBreakdown     `json:"byModel"`
	ByRole      []AIUsageRoleBreakdown      `json:"byRole"`
	ByKeySource []AIUsageKeySourceBreakdown `json:"byKeySource"`
	DailyTrend  []AIUsageDailyPoint         `json:"dailyTrend"`
}

type AIQuotaPolicy struct {
	ID              string  `json:"id"`
	SchoolID        string  `json:"schoolId"`
	Role            string  `json:"role"` // "*" | "teacher" | "student" | "parent" | "admin"
	DailyTokenLimit int64   `json:"dailyTokenLimit"`
	RPMLimit        int     `json:"rpmLimit"`
	MaxConcurrent   int     `json:"maxConcurrent"`
	Enabled         bool    `json:"enabled"`
	UpdatedBy       *string `json:"updatedBy,omitempty"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
}

type UpsertAIQuotaPolicyInput struct {
	SchoolID        string
	Role            string
	DailyTokenLimit int64
	RPMLimit        int
	MaxConcurrent   int
	Enabled         bool
	UpdatedBy       string
}

// AIMeteringStore abstracts persistence for AI usage logs, cost analytics, and quota policies.
type AIMeteringStore interface {
	RecordUsageEvent(ctx context.Context, ev ai.UsageEvent) error
	QueryUsageReport(ctx context.Context, filter AIUsageFilter) (*AIUsageReport, error)
	ListQuotaPolicies(ctx context.Context, schoolID string) ([]AIQuotaPolicy, error)
	GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*AIQuotaPolicy, error)
	UpsertQuotaPolicy(ctx context.Context, in UpsertAIQuotaPolicyInput) (*AIQuotaPolicy, error)
	DeleteQuotaPolicy(ctx context.Context, schoolID, role string) error
	GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error)
}

var _ AIMeteringStore = (*AIRepository)(nil)

func roundRate(n, denom int64) float64 {
	if denom <= 0 {
		return 0
	}
	return math.Round(float64(n)/float64(denom)*10000) / 10000
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

// RecordUsageEvent persists a single normalized UsageEvent into ai_usage_logs
// and atomically accumulates daily school/user/role counters in ai_quota_daily_usage.
func (r *AIRepository) RecordUsageEvent(ctx context.Context, ev ai.UsageEvent) error {
	if r == nil || r.pool == nil {
		return nil
	}
	now := ev.CreatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}

	role := strings.TrimSpace(ev.Role)
	if role != "teacher" && role != "student" && role != "parent" && role != "admin" {
		role = "student"
	}
	locale := ev.Locale
	if locale != "en" {
		locale = "zh-CN"
	}
	keySource := strings.TrimSpace(ev.KeySource)
	if keySource != ai.KeySourceBYOK && keySource != ai.KeySourceMock {
		keySource = ai.KeySourcePlatform
	}
	status := strings.TrimSpace(ev.Status)
	if status != "success" && status != "fallback" && status != "error" {
		if ev.UsedFallback {
			status = "fallback"
		} else {
			status = "success"
		}
	}
	usedFb := 0
	if ev.UsedFallback || status == "fallback" {
		usedFb = 1
	}

	var userIDPtr *string
	if uid := strings.TrimSpace(ev.UserID); uid != "" {
		userIDPtr = &uid
	}

	var sessionIDPtr *string
	if sid := strings.TrimSpace(ev.SessionID); sid != "" && strings.TrimSpace(ev.AgentRunID) == "" &&
		(ev.Endpoint == "ai.chat" || ev.Endpoint == "ai.chat.stream") {
		title := strings.TrimSpace(ev.Title)
		if len([]rune(title)) > 80 {
			title = string([]rune(title)[:80])
		}
		if title == "" {
			title = "AI Session"
		}
		_, err := r.pool.Exec(ctx,
			`INSERT INTO ai_sessions (id, user_id, role, provider_id, model, title, locale, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			 ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
			sid, userIDPtr, role, string(ev.Provider), ev.Model, title, locale, now, now,
		)
		if err == nil {
			sessionIDPtr = &sid
		}
	}

	var agentRunIDPtr *string
	if rid := strings.TrimSpace(ev.AgentRunID); rid != "" {
		agentRunIDPtr = &rid
	}

	costMicros := ev.EstimatedCostMicros
	if costMicros <= 0 && ev.Provider != ai.ProviderMock &&
		(ev.TotalTokens > 0 || ev.CachedTokens > 0 || ev.CacheCreationTokens > 0 || ev.ReasoningTokens > 0) {
		costMicros, _ = ai.EstimateUsageCostMicrosContext(
			ctx,
			ev.Provider,
			ev.Model,
			ev.PromptTokens,
			ev.CompletionTokens,
			ev.CachedTokens,
			ev.CacheCreationTokens,
			ev.ReasoningTokens,
		)
	}

	logID := "ail_" + ai.RandomHex(6)
	_, err := r.pool.Exec(ctx,
		`INSERT INTO ai_usage_logs (
			id, session_id, user_id, school_id, role, endpoint,
			provider_id, model, key_source,
			prompt_tokens, completion_tokens, total_tokens,
			cached_tokens, cache_creation_tokens, reasoning_tokens, estimated_cost_micros,
			ttft_ms, latency_ms, is_estimated,
			used_fallback, status, error_code, agent_run_id, created_at
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9,
			$10, $11, $12,
			$13, $14, $15, $16,
			$17, $18, $19,
			$20, $21, $22, $23, $24
		)`,
		logID, sessionIDPtr, userIDPtr, strings.TrimSpace(ev.SchoolID), role, strings.TrimSpace(ev.Endpoint),
		string(ev.Provider), ev.Model, keySource,
		ev.PromptTokens, ev.CompletionTokens, ev.TotalTokens,
		ev.CachedTokens, ev.CacheCreationTokens, ev.ReasoningTokens, costMicros,
		ev.TTFTMs, ev.LatencyMs, ev.IsEstimated,
		usedFb, status, strings.TrimSpace(ev.ErrorCode), agentRunIDPtr, now,
	)
	if err != nil {
		return err
	}

	schoolID := strings.TrimSpace(ev.SchoolID)
	if schoolID != "" {
		usageDate := now.UTC().Format("2006-01-02")
		var platformTokens, byokTokens int64
		switch keySource {
		case ai.KeySourcePlatform:
			platformTokens = int64(ev.TotalTokens)
		case ai.KeySourceBYOK:
			byokTokens = int64(ev.TotalTokens)
		}
		errCount := 0
		if status == "error" {
			errCount = 1
		}
		_, err = r.pool.Exec(ctx,
			`INSERT INTO ai_quota_daily_usage (
				usage_date, school_id, user_id, role,
				platform_tokens, byok_tokens, request_count, error_count, updated_at
			) VALUES ($1::date, $2, $3, $4, $5, $6, 1, $7, $8)
			ON CONFLICT (usage_date, school_id, user_id, role) DO UPDATE SET
				platform_tokens = ai_quota_daily_usage.platform_tokens + EXCLUDED.platform_tokens,
				byok_tokens     = ai_quota_daily_usage.byok_tokens + EXCLUDED.byok_tokens,
				request_count   = ai_quota_daily_usage.request_count + EXCLUDED.request_count,
				error_count     = ai_quota_daily_usage.error_count + EXCLUDED.error_count,
				updated_at      = EXCLUDED.updated_at`,
			usageDate, schoolID, strings.TrimSpace(ev.UserID), role,
			platformTokens, byokTokens, errCount, now,
		)
		if err != nil {
			return err
		}
		if platformTokens > 0 {
			r.meteringCache().addDailyTokens(schoolID, role, usageDate, platformTokens)
		}
	}

	return nil
}

func buildUsageWhereClause(filter AIUsageFilter) (string, []any) {
	clauses := []string{"1=1"}
	args := make([]any, 0, 8)
	add := func(cond string, val any) {
		args = append(args, val)
		clauses = append(clauses, fmt.Sprintf(cond, len(args)))
	}

	if v := strings.TrimSpace(filter.SchoolID); v != "" {
		add("school_id = $%d", v)
	}
	if v := strings.TrimSpace(filter.UserID); v != "" {
		add("user_id = $%d", v)
	}
	if v := strings.TrimSpace(filter.Role); v != "" {
		add("role = $%d", v)
	}
	if v := strings.TrimSpace(filter.Endpoint); v != "" {
		add("endpoint = $%d", v)
	}
	if v := strings.TrimSpace(filter.Provider); v != "" {
		add("provider_id = $%d", v)
	}
	if v := strings.TrimSpace(filter.Model); v != "" {
		add("model = $%d", v)
	}
	if v := strings.TrimSpace(filter.KeySource); v != "" {
		add("key_source = $%d", v)
	}
	if filter.From != nil {
		add("created_at >= $%d", filter.From.UTC())
	}
	if filter.To != nil {
		add("created_at <= $%d", filter.To.UTC())
	}
	return strings.Join(clauses, " AND "), args
}

func (r *AIRepository) QueryUsageReport(ctx context.Context, filter AIUsageFilter) (*AIUsageReport, error) {
	if r == nil || r.pool == nil {
		return &AIUsageReport{
			Summary:     AIUsageSummary{UnpricedModels: []string{}},
			ByEndpoint:  []AIUsageEndpointBreakdown{},
			ByModel:     []AIUsageModelBreakdown{},
			ByRole:      []AIUsageRoleBreakdown{},
			ByKeySource: []AIUsageKeySourceBreakdown{},
			DailyTrend:  []AIUsageDailyPoint{},
		}, nil
	}

	whereSQL, args := buildUsageWhereClause(filter)
	report := &AIUsageReport{
		Summary:     AIUsageSummary{UnpricedModels: []string{}},
		ByEndpoint:  []AIUsageEndpointBreakdown{},
		ByModel:     []AIUsageModelBreakdown{},
		ByRole:      []AIUsageRoleBreakdown{},
		ByKeySource: []AIUsageKeySourceBreakdown{},
		DailyTrend:  []AIUsageDailyPoint{},
	}

	// 单次 MATERIALIZED CTE 扫描 ai_usage_logs，合并总览及 5 个维度分组聚合，消除 6 次串行全范围扫描。
	query := fmt.Sprintf(`
		WITH filtered AS MATERIALIZED (
			SELECT
				status,
				used_fallback,
				prompt_tokens,
				completion_tokens,
				total_tokens,
				cached_tokens,
				cache_creation_tokens,
				reasoning_tokens,
				estimated_cost_micros,
				key_source,
				is_estimated,
				latency_ms,
				ttft_ms,
				COALESCE(NULLIF(endpoint, ''), 'unknown') AS ep,
				provider_id,
				model,
				role,
				TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
			FROM ai_usage_logs
			WHERE %s
		),
		summary_agg AS (
			SELECT
				COUNT(*) AS total_requests,
				COUNT(*) FILTER (WHERE status = 'success') AS success_count,
				COUNT(*) FILTER (WHERE status = 'fallback' OR used_fallback = 1) AS fallback_count,
				COUNT(*) FILTER (WHERE status = 'error') AS error_count,
				COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
				COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
				COALESCE(SUM(total_tokens), 0) AS total_tokens,
				COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
				COALESCE(SUM(cache_creation_tokens), 0) AS cache_creation_tokens,
				COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
				COALESCE(SUM(CASE WHEN key_source = 'platform' THEN total_tokens ELSE 0 END), 0) AS platform_tokens,
				COALESCE(SUM(CASE WHEN key_source = 'byok' THEN total_tokens ELSE 0 END), 0) AS byok_tokens,
				COALESCE(SUM(estimated_cost_micros), 0) AS estimated_cost_micros,
				COALESCE(SUM(CASE WHEN key_source = 'platform' THEN estimated_cost_micros ELSE 0 END), 0) AS platform_estimated_cost_micros,
				COALESCE(SUM(CASE WHEN key_source = 'byok' THEN estimated_cost_micros ELSE 0 END), 0) AS byok_estimated_cost_micros,
				COUNT(*) FILTER (WHERE is_estimated = TRUE) AS estimated_count,
				COALESCE(AVG(latency_ms), 0)::double precision AS avg_latency_ms,
				COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0)::double precision AS p95_latency_ms,
				COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0)::double precision AS avg_ttft_ms,
				COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms > 0), 0)::double precision AS p95_ttft_ms
			FROM filtered
		),
		ep_agg AS (
			SELECT COALESCE(jsonb_agg(row_data ORDER BY total_tokens DESC, requests DESC), '[]'::jsonb) AS data
			FROM (
				SELECT
					jsonb_build_object(
						'endpoint', ep,
						'requests', COUNT(*),
						'errorCount', COUNT(*) FILTER (WHERE status = 'error'),
						'totalTokens', COALESCE(SUM(total_tokens), 0),
						'avgLatencyMs', COALESCE(AVG(latency_ms), 0)::double precision,
						'avgTtftMs', COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0)::double precision
					) AS row_data,
					COALESCE(SUM(total_tokens), 0) AS total_tokens,
					COUNT(*) AS requests
				FROM filtered
				GROUP BY ep
				ORDER BY SUM(total_tokens) DESC, COUNT(*) DESC
				LIMIT 50
			) t
		),
		model_agg AS (
			SELECT COALESCE(jsonb_agg(row_data ORDER BY estimated_cost_micros DESC, total_tokens DESC, requests DESC), '[]'::jsonb) AS data
			FROM (
				SELECT
					jsonb_build_object(
						'provider', provider_id,
						'model', model,
						'requests', COUNT(*),
						'errorCount', COUNT(*) FILTER (WHERE status = 'error'),
						'promptTokens', COALESCE(SUM(prompt_tokens), 0),
						'completionTokens', COALESCE(SUM(completion_tokens), 0),
						'totalTokens', COALESCE(SUM(total_tokens), 0),
						'cachedTokens', COALESCE(SUM(cached_tokens), 0),
						'cacheCreationTokens', COALESCE(SUM(cache_creation_tokens), 0),
						'reasoningTokens', COALESCE(SUM(reasoning_tokens), 0),
						'estimatedCostMicros', COALESCE(SUM(estimated_cost_micros), 0)
					) AS row_data,
					COALESCE(SUM(estimated_cost_micros), 0) AS estimated_cost_micros,
					COALESCE(SUM(total_tokens), 0) AS total_tokens,
					COUNT(*) AS requests
				FROM filtered
				GROUP BY provider_id, model
				ORDER BY SUM(estimated_cost_micros) DESC, SUM(total_tokens) DESC, COUNT(*) DESC
				LIMIT 50
			) t
		),
		role_agg AS (
			SELECT COALESCE(jsonb_agg(row_data ORDER BY total_tokens DESC), '[]'::jsonb) AS data
			FROM (
				SELECT
					jsonb_build_object(
						'role', role,
						'requests', COUNT(*),
						'errorCount', COUNT(*) FILTER (WHERE status = 'error'),
						'totalTokens', COALESCE(SUM(total_tokens), 0)
					) AS row_data,
					COALESCE(SUM(total_tokens), 0) AS total_tokens
				FROM filtered
				GROUP BY role
				ORDER BY SUM(total_tokens) DESC
			) t
		),
		ks_agg AS (
			SELECT COALESCE(jsonb_agg(row_data ORDER BY total_tokens DESC), '[]'::jsonb) AS data
			FROM (
				SELECT
					jsonb_build_object(
						'keySource', key_source,
						'requests', COUNT(*),
						'totalTokens', COALESCE(SUM(total_tokens), 0)
					) AS row_data,
					COALESCE(SUM(total_tokens), 0) AS total_tokens
				FROM filtered
				GROUP BY key_source
				ORDER BY SUM(total_tokens) DESC
			) t
		),
		daily_agg AS (
			SELECT COALESCE(jsonb_agg(row_data ORDER BY day ASC), '[]'::jsonb) AS data
			FROM (
				SELECT
					jsonb_build_object(
						'date', day,
						'requests', COUNT(*),
						'errorCount', COUNT(*) FILTER (WHERE status = 'error'),
						'totalTokens', COALESCE(SUM(total_tokens), 0),
						'cachedTokens', COALESCE(SUM(cached_tokens), 0),
						'cacheCreationTokens', COALESCE(SUM(cache_creation_tokens), 0),
						'reasoningTokens', COALESCE(SUM(reasoning_tokens), 0),
						'platformTokens', COALESCE(SUM(CASE WHEN key_source = 'platform' THEN total_tokens ELSE 0 END), 0),
						'byokTokens', COALESCE(SUM(CASE WHEN key_source = 'byok' THEN total_tokens ELSE 0 END), 0),
						'estimatedCostMicros', COALESCE(SUM(estimated_cost_micros), 0),
						'platformEstimatedCostMicros', COALESCE(SUM(CASE WHEN key_source = 'platform' THEN estimated_cost_micros ELSE 0 END), 0),
						'byokEstimatedCostMicros', COALESCE(SUM(CASE WHEN key_source = 'byok' THEN estimated_cost_micros ELSE 0 END), 0)
					) AS row_data,
					day
				FROM filtered
				GROUP BY day
				ORDER BY day ASC
				LIMIT 90
			) t
		)
		SELECT
			s.total_requests, s.success_count, s.fallback_count, s.error_count,
			s.prompt_tokens, s.completion_tokens, s.total_tokens,
			s.cached_tokens, s.cache_creation_tokens, s.reasoning_tokens,
			s.platform_tokens, s.byok_tokens,
			s.estimated_cost_micros, s.platform_estimated_cost_micros, s.byok_estimated_cost_micros,
			s.estimated_count,
			s.avg_latency_ms, s.p95_latency_ms, s.avg_ttft_ms, s.p95_ttft_ms,
			ep.data, m.data, rl.data, ks.data, d.data
		FROM summary_agg s
		CROSS JOIN ep_agg ep
		CROSS JOIN model_agg m
		CROSS JOIN role_agg rl
		CROSS JOIN ks_agg ks
		CROSS JOIN daily_agg d
	`, whereSQL)

	var s AIUsageSummary
	var epRaw, modelRaw, roleRaw, ksRaw, dailyRaw []byte
	err := r.pool.QueryRow(ctx, query, args...).Scan(
		&s.TotalRequests, &s.SuccessCount, &s.FallbackCount, &s.ErrorCount,
		&s.PromptTokens, &s.CompletionTokens, &s.TotalTokens,
		&s.CachedTokens, &s.CacheCreationTokens, &s.ReasoningTokens,
		&s.PlatformTokens, &s.BYOKTokens,
		&s.EstimatedCostMicros, &s.PlatformEstimatedCostMicros, &s.BYOKEstimatedCostMicros,
		&s.EstimatedCount,
		&s.AvgLatencyMs, &s.P95LatencyMs, &s.AvgTTFTMs, &s.P95TTFTMs,
		&epRaw, &modelRaw, &roleRaw, &ksRaw, &dailyRaw,
	)
	if err != nil {
		return nil, err
	}

	s.ErrorRate = roundRate(s.ErrorCount, s.TotalRequests)
	s.FallbackRate = roundRate(s.FallbackCount, s.TotalRequests)
	s.BYOKRatio = roundRate(s.BYOKTokens, s.PlatformTokens+s.BYOKTokens)
	s.CachedTokenRatio = min(roundRate(s.CachedTokens, max(s.TotalTokens, s.CachedTokens)), 1)
	s.ReasoningTokenRatio = min(roundRate(s.ReasoningTokens, max(s.TotalTokens, s.ReasoningTokens)), 1)
	s.AvgLatencyMs = round1(s.AvgLatencyMs)
	s.P95LatencyMs = round1(s.P95LatencyMs)
	s.AvgTTFTMs = round1(s.AvgTTFTMs)
	s.P95TTFTMs = round1(s.P95TTFTMs)
	s.UnpricedModels = []string{}

	if len(epRaw) > 0 && json.Unmarshal(epRaw, &report.ByEndpoint) == nil {
		for i := range report.ByEndpoint {
			report.ByEndpoint[i].AvgLatencyMs = round1(report.ByEndpoint[i].AvgLatencyMs)
			report.ByEndpoint[i].AvgTTFTMs = round1(report.ByEndpoint[i].AvgTTFTMs)
		}
	}
	if report.ByEndpoint == nil {
		report.ByEndpoint = []AIUsageEndpointBreakdown{}
	}
	if len(modelRaw) > 0 {
		_ = json.Unmarshal(modelRaw, &report.ByModel)
	}
	if report.ByModel == nil {
		report.ByModel = []AIUsageModelBreakdown{}
	}
	for i := range report.ByModel {
		m := &report.ByModel[i]
		prov := ai.ProviderID(strings.TrimSpace(m.Provider))
		m.PricingConfigured = ai.HasModelPricingContext(ctx, prov, m.Model)
		if !m.PricingConfigured && prov != ai.ProviderMock {
			s.UnpricedRequests += m.Requests
			label := m.Model
			if m.Provider != "" {
				label = m.Provider + "/" + m.Model
			}
			s.UnpricedModels = append(s.UnpricedModels, label)
		}
	}
	report.Summary = s
	if len(roleRaw) > 0 {
		_ = json.Unmarshal(roleRaw, &report.ByRole)
	}
	if report.ByRole == nil {
		report.ByRole = []AIUsageRoleBreakdown{}
	}
	if len(ksRaw) > 0 {
		_ = json.Unmarshal(ksRaw, &report.ByKeySource)
	}
	if report.ByKeySource == nil {
		report.ByKeySource = []AIUsageKeySourceBreakdown{}
	}
	if len(dailyRaw) > 0 {
		_ = json.Unmarshal(dailyRaw, &report.DailyTrend)
	}
	if report.DailyTrend == nil {
		report.DailyTrend = []AIUsageDailyPoint{}
	}

	return report, nil
}

func scanQuotaPolicy(row pgx.Row) (*AIQuotaPolicy, error) {
	var p AIQuotaPolicy
	var createdAt, updatedAt time.Time
	if err := row.Scan(
		&p.ID, &p.SchoolID, &p.Role, &p.DailyTokenLimit, &p.RPMLimit, &p.MaxConcurrent,
		&p.Enabled, &p.UpdatedBy, &createdAt, &updatedAt,
	); err != nil {
		return nil, err
	}
	p.CreatedAt = FormatISO(createdAt)
	p.UpdatedAt = FormatISO(updatedAt)
	return &p, nil
}

func (r *AIRepository) ListQuotaPolicies(ctx context.Context, schoolID string) ([]AIQuotaPolicy, error) {
	if r == nil || r.pool == nil {
		return []AIQuotaPolicy{}, nil
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id, school_id, role, daily_token_limit, rpm_limit, max_concurrent, enabled, updated_by, created_at, updated_at
		 FROM ai_quota_policies
		 WHERE school_id = $1
		 ORDER BY CASE WHEN role = '*' THEN 0 ELSE 1 END, role ASC`,
		strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AIQuotaPolicy, 0)
	for rows.Next() {
		p, err := scanQuotaPolicy(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

func (r *AIRepository) GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*AIQuotaPolicy, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil, nil
	}
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	cache := r.meteringCache()
	if cached, hit := cache.getPolicy(sid, rl); hit {
		return cached, nil
	}
	p, err := scanQuotaPolicy(r.pool.QueryRow(ctx,
		`SELECT id, school_id, role, daily_token_limit, rpm_limit, max_concurrent, enabled, updated_by, created_at, updated_at
		 FROM ai_quota_policies
		 WHERE school_id = $1 AND enabled = TRUE AND role IN ($2, '*')
		 ORDER BY CASE WHEN role = $2 THEN 0 ELSE 1 END
		 LIMIT 1`,
		sid, rl,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		cache.setPolicy(sid, rl, nil)
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	cache.setPolicy(sid, rl, p)
	return p, nil
}

func (r *AIRepository) UpsertQuotaPolicy(ctx context.Context, in UpsertAIQuotaPolicyInput) (*AIQuotaPolicy, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("AI quota store is not configured")
	}
	id := "aiq_" + ai.RandomHex(6)
	now := time.Now().UTC()
	var updatedBy *string
	if ub := strings.TrimSpace(in.UpdatedBy); ub != "" {
		updatedBy = &ub
	}
	sid := strings.TrimSpace(in.SchoolID)
	p, err := scanQuotaPolicy(r.pool.QueryRow(ctx,
		`INSERT INTO ai_quota_policies (
			id, school_id, role, daily_token_limit, rpm_limit, max_concurrent, enabled, updated_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
		ON CONFLICT (school_id, role) DO UPDATE SET
			daily_token_limit = EXCLUDED.daily_token_limit,
			rpm_limit         = EXCLUDED.rpm_limit,
			max_concurrent    = EXCLUDED.max_concurrent,
			enabled           = EXCLUDED.enabled,
			updated_by        = EXCLUDED.updated_by,
			updated_at        = EXCLUDED.updated_at
		RETURNING id, school_id, role, daily_token_limit, rpm_limit, max_concurrent, enabled, updated_by, created_at, updated_at`,
		id, sid, strings.TrimSpace(in.Role),
		in.DailyTokenLimit, in.RPMLimit, in.MaxConcurrent, in.Enabled, updatedBy, now,
	))
	if err != nil {
		return nil, err
	}
	r.meteringCache().invalidateSchoolPolicies(sid)
	return p, nil
}

func (r *AIRepository) DeleteQuotaPolicy(ctx context.Context, schoolID, role string) error {
	if r == nil || r.pool == nil {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	_, err := r.pool.Exec(ctx,
		`DELETE FROM ai_quota_policies WHERE school_id = $1 AND role = $2`,
		sid, strings.TrimSpace(role),
	)
	if err == nil {
		r.meteringCache().invalidateSchoolPolicies(sid)
	}
	return err
}

func (r *AIRepository) GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error) {
	if r == nil || r.pool == nil {
		return 0, nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return 0, nil
	}
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	day := date.UTC().Format("2006-01-02")
	cache := r.meteringCache()
	if cached, hit := cache.getDailyTokens(sid, rl, day); hit {
		return cached, nil
	}

	var total int64
	var err error
	if rl != "*" {
		err = r.pool.QueryRow(ctx,
			`SELECT COALESCE(SUM(platform_tokens), 0)
			 FROM ai_quota_daily_usage
			 WHERE school_id = $1 AND usage_date = $2::date AND role = $3`,
			sid, day, rl,
		).Scan(&total)
	} else {
		err = r.pool.QueryRow(ctx,
			`SELECT COALESCE(SUM(platform_tokens), 0)
			 FROM ai_quota_daily_usage
			 WHERE school_id = $1 AND usage_date = $2::date`,
			sid, day,
		).Scan(&total)
	}
	if err != nil {
		return 0, err
	}
	cache.setDailyTokens(sid, rl, day, total)
	return total, nil
}
