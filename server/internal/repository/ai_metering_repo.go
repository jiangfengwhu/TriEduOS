package repository

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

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
	TotalRequests    int64   `json:"totalRequests"`
	SuccessCount     int64   `json:"successCount"`
	FallbackCount    int64   `json:"fallbackCount"`
	ErrorCount       int64   `json:"errorCount"`
	ErrorRate        float64 `json:"errorRate"`
	FallbackRate     float64 `json:"fallbackRate"`
	PromptTokens     int64   `json:"promptTokens"`
	CompletionTokens int64   `json:"completionTokens"`
	TotalTokens      int64   `json:"totalTokens"`
	PlatformTokens   int64   `json:"platformTokens"`
	BYOKTokens       int64   `json:"byokTokens"`
	BYOKRatio        float64 `json:"byokRatio"`
	EstimatedCount   int64   `json:"estimatedCount"`
	AvgLatencyMs     float64 `json:"avgLatencyMs"`
	P95LatencyMs     float64 `json:"p95LatencyMs"`
	AvgTTFTMs        float64 `json:"avgTtftMs"`
	P95TTFTMs        float64 `json:"p95TtftMs"`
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
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	Requests    int64  `json:"requests"`
	ErrorCount  int64  `json:"errorCount"`
	TotalTokens int64  `json:"totalTokens"`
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
	Date           string `json:"date"`
	Requests       int64  `json:"requests"`
	ErrorCount     int64  `json:"errorCount"`
	TotalTokens    int64  `json:"totalTokens"`
	PlatformTokens int64  `json:"platformTokens"`
	BYOKTokens     int64  `json:"byokTokens"`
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

	logID := "ail_" + ai.RandomHex(6)
	_, err := r.pool.Exec(ctx,
		`INSERT INTO ai_usage_logs (
			id, session_id, user_id, school_id, role, endpoint,
			provider_id, model, key_source,
			prompt_tokens, completion_tokens, total_tokens,
			ttft_ms, latency_ms, is_estimated,
			used_fallback, status, error_code, agent_run_id, created_at
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9,
			$10, $11, $12,
			$13, $14, $15,
			$16, $17, $18, $19, $20
		)`,
		logID, sessionIDPtr, userIDPtr, strings.TrimSpace(ev.SchoolID), role, strings.TrimSpace(ev.Endpoint),
		string(ev.Provider), ev.Model, keySource,
		ev.PromptTokens, ev.CompletionTokens, ev.TotalTokens,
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
			ByEndpoint:  []AIUsageEndpointBreakdown{},
			ByModel:     []AIUsageModelBreakdown{},
			ByRole:      []AIUsageRoleBreakdown{},
			ByKeySource: []AIUsageKeySourceBreakdown{},
			DailyTrend:  []AIUsageDailyPoint{},
		}, nil
	}

	whereSQL, args := buildUsageWhereClause(filter)
	report := &AIUsageReport{
		ByEndpoint:  []AIUsageEndpointBreakdown{},
		ByModel:     []AIUsageModelBreakdown{},
		ByRole:      []AIUsageRoleBreakdown{},
		ByKeySource: []AIUsageKeySourceBreakdown{},
		DailyTrend:  []AIUsageDailyPoint{},
	}

	var s AIUsageSummary
	err := r.pool.QueryRow(ctx, fmt.Sprintf(`
		SELECT
			COUNT(*) AS total_requests,
			COUNT(*) FILTER (WHERE status = 'success') AS success_count,
			COUNT(*) FILTER (WHERE status = 'fallback' OR used_fallback = 1) AS fallback_count,
			COUNT(*) FILTER (WHERE status = 'error') AS error_count,
			COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
			COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
			COALESCE(SUM(total_tokens), 0) AS total_tokens,
			COALESCE(SUM(CASE WHEN key_source = 'platform' THEN total_tokens ELSE 0 END), 0) AS platform_tokens,
			COALESCE(SUM(CASE WHEN key_source = 'byok' THEN total_tokens ELSE 0 END), 0) AS byok_tokens,
			COUNT(*) FILTER (WHERE is_estimated = TRUE) AS estimated_count,
			COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
			COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0) AS p95_latency_ms,
			COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0) AS avg_ttft_ms,
			COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms > 0), 0) AS p95_ttft_ms
		FROM ai_usage_logs
		WHERE %s`, whereSQL), args...).Scan(
		&s.TotalRequests, &s.SuccessCount, &s.FallbackCount, &s.ErrorCount,
		&s.PromptTokens, &s.CompletionTokens, &s.TotalTokens,
		&s.PlatformTokens, &s.BYOKTokens, &s.EstimatedCount,
		&s.AvgLatencyMs, &s.P95LatencyMs, &s.AvgTTFTMs, &s.P95TTFTMs,
	)
	if err != nil {
		return nil, err
	}
	s.ErrorRate = roundRate(s.ErrorCount, s.TotalRequests)
	s.FallbackRate = roundRate(s.FallbackCount, s.TotalRequests)
	s.BYOKRatio = roundRate(s.BYOKTokens, s.PlatformTokens+s.BYOKTokens)
	s.AvgLatencyMs = round1(s.AvgLatencyMs)
	s.P95LatencyMs = round1(s.P95LatencyMs)
	s.AvgTTFTMs = round1(s.AvgTTFTMs)
	s.P95TTFTMs = round1(s.P95TTFTMs)
	report.Summary = s

	// Breakdown by endpoint
	if rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		SELECT COALESCE(NULLIF(endpoint, ''), 'unknown') AS ep,
		       COUNT(*),
		       COUNT(*) FILTER (WHERE status = 'error'),
		       COALESCE(SUM(total_tokens), 0),
		       COALESCE(AVG(latency_ms), 0),
		       COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0)
		FROM ai_usage_logs
		WHERE %s
		GROUP BY ep
		ORDER BY SUM(total_tokens) DESC, COUNT(*) DESC
		LIMIT 50`, whereSQL), args...); err == nil {
		defer rows.Close()
		for rows.Next() {
			var item AIUsageEndpointBreakdown
			if err := rows.Scan(&item.Endpoint, &item.Requests, &item.ErrorCount, &item.TotalTokens, &item.AvgLatencyMs, &item.AvgTTFTMs); err == nil {
				item.AvgLatencyMs = round1(item.AvgLatencyMs)
				item.AvgTTFTMs = round1(item.AvgTTFTMs)
				report.ByEndpoint = append(report.ByEndpoint, item)
			}
		}
	}

	// Breakdown by provider + model
	if rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		SELECT provider_id, model, COUNT(*), COUNT(*) FILTER (WHERE status = 'error'), COALESCE(SUM(total_tokens), 0)
		FROM ai_usage_logs
		WHERE %s
		GROUP BY provider_id, model
		ORDER BY SUM(total_tokens) DESC, COUNT(*) DESC
		LIMIT 50`, whereSQL), args...); err == nil {
		defer rows.Close()
		for rows.Next() {
			var item AIUsageModelBreakdown
			if err := rows.Scan(&item.Provider, &item.Model, &item.Requests, &item.ErrorCount, &item.TotalTokens); err == nil {
				report.ByModel = append(report.ByModel, item)
			}
		}
	}

	// Breakdown by role
	if rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		SELECT role, COUNT(*), COUNT(*) FILTER (WHERE status = 'error'), COALESCE(SUM(total_tokens), 0)
		FROM ai_usage_logs
		WHERE %s
		GROUP BY role
		ORDER BY SUM(total_tokens) DESC`, whereSQL), args...); err == nil {
		defer rows.Close()
		for rows.Next() {
			var item AIUsageRoleBreakdown
			if err := rows.Scan(&item.Role, &item.Requests, &item.ErrorCount, &item.TotalTokens); err == nil {
				report.ByRole = append(report.ByRole, item)
			}
		}
	}

	// Breakdown by key_source
	if rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		SELECT key_source, COUNT(*), COALESCE(SUM(total_tokens), 0)
		FROM ai_usage_logs
		WHERE %s
		GROUP BY key_source
		ORDER BY SUM(total_tokens) DESC`, whereSQL), args...); err == nil {
		defer rows.Close()
		for rows.Next() {
			var item AIUsageKeySourceBreakdown
			if err := rows.Scan(&item.KeySource, &item.Requests, &item.TotalTokens); err == nil {
				report.ByKeySource = append(report.ByKeySource, item)
			}
		}
	}

	// Daily trend
	if rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
		       COUNT(*),
		       COUNT(*) FILTER (WHERE status = 'error'),
		       COALESCE(SUM(total_tokens), 0),
		       COALESCE(SUM(CASE WHEN key_source = 'platform' THEN total_tokens ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN key_source = 'byok' THEN total_tokens ELSE 0 END), 0)
		FROM ai_usage_logs
		WHERE %s
		GROUP BY day
		ORDER BY day ASC
		LIMIT 90`, whereSQL), args...); err == nil {
		defer rows.Close()
		for rows.Next() {
			var item AIUsageDailyPoint
			if err := rows.Scan(&item.Date, &item.Requests, &item.ErrorCount, &item.TotalTokens, &item.PlatformTokens, &item.BYOKTokens); err == nil {
				report.DailyTrend = append(report.DailyTrend, item)
			}
		}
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
	p, err := scanQuotaPolicy(r.pool.QueryRow(ctx,
		`SELECT id, school_id, role, daily_token_limit, rpm_limit, max_concurrent, enabled, updated_by, created_at, updated_at
		 FROM ai_quota_policies
		 WHERE school_id = $1 AND enabled = TRUE AND role IN ($2, '*')
		 ORDER BY CASE WHEN role = $2 THEN 0 ELSE 1 END
		 LIMIT 1`,
		sid, rl,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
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
		id, strings.TrimSpace(in.SchoolID), strings.TrimSpace(in.Role),
		in.DailyTokenLimit, in.RPMLimit, in.MaxConcurrent, in.Enabled, updatedBy, now,
	))
	if err != nil {
		return nil, err
	}
	return p, nil
}

func (r *AIRepository) DeleteQuotaPolicy(ctx context.Context, schoolID, role string) error {
	if r == nil || r.pool == nil {
		return nil
	}
	_, err := r.pool.Exec(ctx,
		`DELETE FROM ai_quota_policies WHERE school_id = $1 AND role = $2`,
		strings.TrimSpace(schoolID), strings.TrimSpace(role),
	)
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
	day := date.UTC().Format("2006-01-02")
	var total int64
	var err error
	if rl := strings.TrimSpace(role); rl != "" && rl != "*" {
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
	return total, nil
}
