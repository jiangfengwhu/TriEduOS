package middleware

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultGovernanceLeaseTTL         = 2 * time.Minute
	defaultGovernanceReservationTTL   = 3 * time.Minute
	rateCounterSubBucketSeconds       = int64(10)
	defaultGovernanceCleanupInterval  = 30 * time.Second
	defaultGovernanceCleanupBatchSize = 500
	defaultConcurrencyRetryAfter      = 3 * time.Second
)

// AdmissionRateCheck 描述单事务原子准入中的一条滑动窗口速率预算检查项。
// 当 Delta <= 0 时为只读预检（免咨询锁、免写）；当 Delta > 0 时原子校验并扣减。
type AdmissionRateCheck struct {
	ScopeKey        string
	Delta           int64
	Limit           int64
	Window          time.Duration
	RejectedCode    string
	RejectedMessage string
}

// AdmissionRequest 描述单次 AI 请求或后台任务的批量原子准入参数。
type AdmissionRequest struct {
	UserKey     string
	UserLimit   int
	SchoolID    string
	SchoolLimit int
	LeaseTTL    time.Duration
	RateChecks  []AdmissionRateCheck
	Now         time.Time
}

// AdmissionResult 描述批量原子准入结果。
// Allowed 为 true 时 LeaseID 为本次获取的并发租约 ID；
// Allowed 为 false 时整个事务已回滚，未写入任何租约或速率计数，RejectedCode/RejectedMessage/RetryAfter 描述拒绝原因。
type AdmissionResult struct {
	Allowed         bool
	LeaseID         string
	RejectedCode    string
	RejectedMessage string
	RetryAfter      time.Duration
}

// GovernanceStore 抽象统一 AI 治理网关的共享状态存储接口。
// 支持基于 PostgreSQL 16 的多副本共享实现与内存实现（单测/本地兜底），
// 同时保留扩展 Redis 适配器的统一契约。
type GovernanceStore interface {
	// AcquireAdmission 在单次原子操作/单事务中按固定优先级完成用户/学校并发租约校验写入、
	// 写速率（RPM / 后台 TPM）计数更新及只读速率（前台 TPM, Delta<=0）免锁预检；
	// 任一维度超限时整事务回滚并返回完全一致的错误码、提示文案和建议重试间隔。
	AcquireAdmission(ctx context.Context, req AdmissionRequest) (AdmissionResult, error)

	// AcquireConcurrencyLease 原子校验用户与学校在途并发租约并写入新租约。
	AcquireConcurrencyLease(
		ctx context.Context,
		userKey string,
		userLimit int,
		schoolID string,
		schoolLimit int,
		ttl time.Duration,
		now time.Time,
	) (leaseID string, rejectedCode string, rejectedMsg string, err error)

	// ReleaseConcurrencyLease 主动释放已获取的并发租约（幂等）。
	ReleaseConcurrencyLease(ctx context.Context, leaseID string) error

	// ConsumeRateBudget 原子检查并扣减滑动窗口速率预算（适用于 RPM 与预检 TPM）。
	// 当超出上限时不扣减计数，并返回建议重试间隔。
	ConsumeRateBudget(
		ctx context.Context,
		scopeKey string,
		delta int64,
		limit int64,
		window time.Duration,
		now time.Time,
	) (allowed bool, retryAfter time.Duration, err error)

	// AddRateUsage 在真实模型调用完成后将实际消耗的 Token 数计入滑动窗口（用于 TPM 后置精确计量）。
	AddRateUsage(
		ctx context.Context,
		scopeKey string,
		delta int64,
		window time.Duration,
		now time.Time,
	) error

	// AdjustRateUsage 对指定时间桶的滑动窗口速率计数执行正/负差额校正（用于后台 TPM 预占对账与失败回冲），
	// 并发负向调整时保证桶计数不小于 0。
	AdjustRateUsage(
		ctx context.Context,
		scopeKey string,
		delta int64,
		window time.Duration,
		bucketTime time.Time,
	) error

	// ReserveDailyTokens 原子校验（已用 Token + 有效在途预留 < 日限额）并写入带 TTL 的预留记录。
	ReserveDailyTokens(
		ctx context.Context,
		schoolID, role string,
		date time.Time,
		usedTokens, dailyLimit, reserveTokens int64,
		ttl time.Duration,
		now time.Time,
	) (reservationID string, allowed bool, err error)

	// ReleaseDailyReservation 释放指定的日配额预留记录（幂等）。
	ReleaseDailyReservation(ctx context.Context, reservationID string) error

	// GetActiveDailyReservedTokens 返回指定学校/角色当日尚未过期的在途预留 Token 总量。
	GetActiveDailyReservedTokens(ctx context.Context, schoolID, role string, date time.Time, now time.Time) (int64, error)
}

func newGovernanceTokenID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s_%d", prefix, time.Now().UTC().UnixNano())
	}
	return prefix + "_" + hex.EncodeToString(b[:])
}

func alignRateBucket(ts time.Time) time.Time {
	sec := ts.UTC().Unix()
	aligned := (sec / rateCounterSubBucketSeconds) * rateCounterSubBucketSeconds
	return time.Unix(aligned, 0).UTC()
}

// ==================== 内存实现（单测与本地兜底） ====================

type memLeaseRecord struct {
	leaseID   string
	userKey   string
	schoolID  string
	expiresAt time.Time
}

type memRateBucket struct {
	bucketStart time.Time
	count       int64
	expiresAt   time.Time
}

type memDailyReservation struct {
	id        string
	key       string
	tokens    int64
	expiresAt time.Time
}

// MemoryGovernanceStore 是线程安全的进程内 GovernanceStore 实现，
// 支持租约 TTL 自动过期回收、滑动窗口 RPM/TPM 与日配额预留。
type MemoryGovernanceStore struct {
	mu           sync.Mutex
	leases       map[string]*memLeaseRecord
	rateBuckets  map[string]map[int64]*memRateBucket
	reservations map[string]*memDailyReservation
}

func NewMemoryGovernanceStore() *MemoryGovernanceStore {
	return &MemoryGovernanceStore{
		leases:       make(map[string]*memLeaseRecord),
		rateBuckets:  make(map[string]map[int64]*memRateBucket),
		reservations: make(map[string]*memDailyReservation),
	}
}

func (m *MemoryGovernanceStore) pruneExpiredLeasesLocked(now time.Time) {
	for id, rec := range m.leases {
		if !rec.expiresAt.After(now) {
			delete(m.leases, id)
		}
	}
}

func (m *MemoryGovernanceStore) AcquireAdmission(_ context.Context, req AdmissionRequest) (AdmissionResult, error) {
	ttl := req.LeaseTTL
	if ttl <= 0 {
		ttl = defaultGovernanceLeaseTTL
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	m.pruneExpiredLeasesLocked(now)

	userActive := 0
	schoolActive := 0
	for _, rec := range m.leases {
		if req.UserKey != "" && rec.userKey == req.UserKey {
			userActive++
		}
		if req.SchoolID != "" && rec.schoolID == req.SchoolID {
			schoolActive++
		}
	}

	if req.UserKey != "" && req.UserLimit > 0 && userActive >= req.UserLimit {
		return AdmissionResult{
			Allowed:         false,
			RejectedCode:    "AI_CONCURRENCY_LIMITED",
			RejectedMessage: "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。",
			RetryAfter:      defaultConcurrencyRetryAfter,
		}, nil
	}
	if req.SchoolID != "" && req.SchoolLimit > 0 && schoolActive >= req.SchoolLimit {
		return AdmissionResult{
			Allowed:         false,
			RejectedCode:    "AI_SCHOOL_CONCURRENCY_LIMITED",
			RejectedMessage: "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。",
			RetryAfter:      defaultConcurrencyRetryAfter,
		}, nil
	}

	// 校验所有速率预算后再统一提交，确保任一维度超限时零状态泄漏。
	subBucketDur := time.Duration(rateCounterSubBucketSeconds) * time.Second
	for _, rc := range req.RateChecks {
		scopeKey := strings.TrimSpace(rc.ScopeKey)
		if rc.Limit <= 0 || scopeKey == "" {
			continue
		}
		window := rc.Window
		if window <= 0 {
			window = time.Minute
		}
		cutoff := now.Add(-window)
		buckets := m.rateBuckets[scopeKey]
		var total int64
		var earliest time.Time
		for k, b := range buckets {
			if !b.expiresAt.After(now) || !b.bucketStart.Add(subBucketDur).After(cutoff) {
				delete(buckets, k)
				continue
			}
			if b.count <= 0 {
				delete(buckets, k)
				continue
			}
			total += b.count
			if earliest.IsZero() || b.bucketStart.Before(earliest) {
				earliest = b.bucketStart
			}
		}

		if (rc.Delta > 0 && total+rc.Delta > rc.Limit) || (rc.Delta <= 0 && total >= rc.Limit) {
			retryAfter := time.Second
			if !earliest.IsZero() {
				if d := earliest.Add(window).Sub(now); d > retryAfter {
					retryAfter = d
				}
			}
			return AdmissionResult{
				Allowed:         false,
				RejectedCode:    rc.RejectedCode,
				RejectedMessage: rc.RejectedMessage,
				RetryAfter:      retryAfter,
			}, nil
		}
	}

	var leaseID string
	if req.UserKey != "" || req.SchoolID != "" {
		leaseID = newGovernanceTokenID("govl")
		m.leases[leaseID] = &memLeaseRecord{
			leaseID:   leaseID,
			userKey:   req.UserKey,
			schoolID:  req.SchoolID,
			expiresAt: now.Add(ttl),
		}
	}

	bucketTime := alignRateBucket(now)
	bucketKey := bucketTime.Unix()
	for _, rc := range req.RateChecks {
		scopeKey := strings.TrimSpace(rc.ScopeKey)
		if rc.Limit <= 0 || scopeKey == "" || rc.Delta <= 0 {
			continue
		}
		window := rc.Window
		if window <= 0 {
			window = time.Minute
		}
		buckets := m.rateBuckets[scopeKey]
		if buckets == nil {
			buckets = make(map[int64]*memRateBucket)
			m.rateBuckets[scopeKey] = buckets
		}
		b, ok := buckets[bucketKey]
		if !ok {
			b = &memRateBucket{
				bucketStart: bucketTime,
			}
			buckets[bucketKey] = b
		}
		b.count += rc.Delta
		b.expiresAt = bucketTime.Add(window + subBucketDur)
	}

	return AdmissionResult{
		Allowed: true,
		LeaseID: leaseID,
	}, nil
}

func (m *MemoryGovernanceStore) AcquireConcurrencyLease(
	_ context.Context,
	userKey string,
	userLimit int,
	schoolID string,
	schoolLimit int,
	ttl time.Duration,
	now time.Time,
) (string, string, string, error) {
	if ttl <= 0 {
		ttl = defaultGovernanceLeaseTTL
	}
	now = now.UTC()

	m.mu.Lock()
	defer m.mu.Unlock()

	m.pruneExpiredLeasesLocked(now)

	userActive := 0
	schoolActive := 0
	for _, rec := range m.leases {
		if userKey != "" && rec.userKey == userKey {
			userActive++
		}
		if schoolID != "" && rec.schoolID == schoolID {
			schoolActive++
		}
	}

	if userKey != "" && userLimit > 0 && userActive >= userLimit {
		return "", "AI_CONCURRENCY_LIMITED", "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。", nil
	}
	if schoolID != "" && schoolLimit > 0 && schoolActive >= schoolLimit {
		return "", "AI_SCHOOL_CONCURRENCY_LIMITED", "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。", nil
	}

	leaseID := newGovernanceTokenID("govl")
	m.leases[leaseID] = &memLeaseRecord{
		leaseID:   leaseID,
		userKey:   userKey,
		schoolID:  schoolID,
		expiresAt: now.Add(ttl),
	}
	return leaseID, "", "", nil
}

func (m *MemoryGovernanceStore) ReleaseConcurrencyLease(_ context.Context, leaseID string) error {
	if strings.TrimSpace(leaseID) == "" {
		return nil
	}
	m.mu.Lock()
	delete(m.leases, leaseID)
	m.mu.Unlock()
	return nil
}

func (m *MemoryGovernanceStore) ConsumeRateBudget(
	_ context.Context,
	scopeKey string,
	delta int64,
	limit int64,
	window time.Duration,
	now time.Time,
) (bool, time.Duration, error) {
	if limit <= 0 || strings.TrimSpace(scopeKey) == "" {
		return true, 0, nil
	}
	if window <= 0 {
		window = time.Minute
	}
	now = now.UTC()
	cutoff := now.Add(-window)
	bucketTime := alignRateBucket(now)
	bucketKey := bucketTime.Unix()

	m.mu.Lock()
	defer m.mu.Unlock()

	buckets := m.rateBuckets[scopeKey]
	var total int64
	var earliest time.Time
	for k, b := range buckets {
		if !b.expiresAt.After(now) || !b.bucketStart.Add(time.Duration(rateCounterSubBucketSeconds)*time.Second).After(cutoff) {
			delete(buckets, k)
			continue
		}
		if b.count <= 0 {
			delete(buckets, k)
			continue
		}
		total += b.count
		if earliest.IsZero() || b.bucketStart.Before(earliest) {
			earliest = b.bucketStart
		}
	}

	if delta > 0 && total+delta > limit || (delta <= 0 && total >= limit) {
		retryAfter := time.Second
		if !earliest.IsZero() {
			if d := earliest.Add(window).Sub(now); d > retryAfter {
				retryAfter = d
			}
		}
		return false, retryAfter, nil
	}

	if delta > 0 {
		if buckets == nil {
			buckets = make(map[int64]*memRateBucket)
			m.rateBuckets[scopeKey] = buckets
		}
		b, ok := buckets[bucketKey]
		if !ok {
			b = &memRateBucket{
				bucketStart: bucketTime,
				expiresAt:   bucketTime.Add(window + time.Duration(rateCounterSubBucketSeconds)*time.Second),
			}
			buckets[bucketKey] = b
		}
		b.count += delta
		b.expiresAt = bucketTime.Add(window + time.Duration(rateCounterSubBucketSeconds)*time.Second)
	}
	return true, 0, nil
}

func (m *MemoryGovernanceStore) AddRateUsage(
	_ context.Context,
	scopeKey string,
	delta int64,
	window time.Duration,
	now time.Time,
) error {
	if delta <= 0 || strings.TrimSpace(scopeKey) == "" {
		return nil
	}
	if window <= 0 {
		window = time.Minute
	}
	now = now.UTC()
	bucketTime := alignRateBucket(now)
	bucketKey := bucketTime.Unix()

	m.mu.Lock()
	defer m.mu.Unlock()

	buckets := m.rateBuckets[scopeKey]
	if buckets == nil {
		buckets = make(map[int64]*memRateBucket)
		m.rateBuckets[scopeKey] = buckets
	}
	b, ok := buckets[bucketKey]
	if !ok {
		b = &memRateBucket{
			bucketStart: bucketTime,
		}
		buckets[bucketKey] = b
	}
	b.count += delta
	b.expiresAt = bucketTime.Add(window + time.Duration(rateCounterSubBucketSeconds)*time.Second)
	return nil
}

func (m *MemoryGovernanceStore) AdjustRateUsage(
	ctx context.Context,
	scopeKey string,
	delta int64,
	window time.Duration,
	bucketTime time.Time,
) error {
	if delta == 0 || strings.TrimSpace(scopeKey) == "" {
		return nil
	}
	if delta > 0 {
		return m.AddRateUsage(ctx, scopeKey, delta, window, bucketTime)
	}
	aligned := alignRateBucket(bucketTime.UTC())
	bucketKey := aligned.Unix()

	m.mu.Lock()
	defer m.mu.Unlock()

	buckets := m.rateBuckets[scopeKey]
	if buckets == nil {
		return nil
	}
	b, ok := buckets[bucketKey]
	if !ok {
		return nil
	}
	b.count += delta
	if b.count < 0 {
		b.count = 0
	}
	return nil
}

// CleanupExpired 按行数上限批量清理内存存储中已过期的并发租约、速率计数桶与跨日配额预留。
func (m *MemoryGovernanceStore) CleanupExpired(now time.Time, batchSize int) (int64, int64, int64) {
	if m == nil {
		return 0, 0, 0
	}
	if batchSize <= 0 {
		batchSize = defaultGovernanceCleanupBatchSize
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	var leasesDeleted, ratesDeleted, reservationsDeleted int64
	for id, l := range m.leases {
		if leasesDeleted >= int64(batchSize) {
			break
		}
		if !l.expiresAt.After(now) {
			delete(m.leases, id)
			leasesDeleted++
		}
	}
	for scopeKey, buckets := range m.rateBuckets {
		for bk, b := range buckets {
			if ratesDeleted >= int64(batchSize) {
				break
			}
			if !b.expiresAt.After(now) {
				delete(buckets, bk)
				ratesDeleted++
			}
		}
		if len(buckets) == 0 {
			delete(m.rateBuckets, scopeKey)
		}
		if ratesDeleted >= int64(batchSize) {
			break
		}
	}
	for id, res := range m.reservations {
		if reservationsDeleted >= int64(batchSize) {
			break
		}
		if !res.expiresAt.After(now) {
			delete(m.reservations, id)
			reservationsDeleted++
		}
	}
	return leasesDeleted, ratesDeleted, reservationsDeleted
}

func (m *MemoryGovernanceStore) ReserveDailyTokens(
	_ context.Context,
	schoolID, role string,
	date time.Time,
	usedTokens, dailyLimit, reserveTokens int64,
	ttl time.Duration,
	now time.Time,
) (string, bool, error) {
	if dailyLimit <= 0 {
		return "", true, nil
	}
	if ttl <= 0 {
		ttl = defaultGovernanceReservationTTL
	}
	now = now.UTC()
	key := dailyUsageCacheKey(schoolID, role, date)

	m.mu.Lock()
	defer m.mu.Unlock()

	var activeReserved int64
	for id, res := range m.reservations {
		if !res.expiresAt.After(now) {
			delete(m.reservations, id)
			continue
		}
		if res.key == key {
			activeReserved += res.tokens
		}
	}
	if usedTokens+activeReserved >= dailyLimit {
		return "", false, nil
	}
	remaining := dailyLimit - usedTokens - activeReserved
	amt := min(reserveTokens, remaining)
	if amt <= 0 {
		amt = 1
	}
	resID := newGovernanceTokenID("govr")
	m.reservations[resID] = &memDailyReservation{
		id:        resID,
		key:       key,
		tokens:    amt,
		expiresAt: now.Add(ttl),
	}
	return resID, true, nil
}

func (m *MemoryGovernanceStore) ReleaseDailyReservation(_ context.Context, reservationID string) error {
	if strings.TrimSpace(reservationID) == "" {
		return nil
	}
	m.mu.Lock()
	delete(m.reservations, reservationID)
	m.mu.Unlock()
	return nil
}

func (m *MemoryGovernanceStore) GetActiveDailyReservedTokens(
	_ context.Context,
	schoolID, role string,
	date time.Time,
	now time.Time,
) (int64, error) {
	now = now.UTC()
	key := dailyUsageCacheKey(schoolID, role, date)

	m.mu.Lock()
	defer m.mu.Unlock()

	var total int64
	for id, res := range m.reservations {
		if !res.expiresAt.After(now) {
			delete(m.reservations, id)
			continue
		}
		if res.key == key {
			total += res.tokens
		}
	}
	return total, nil
}

// ==================== PostgreSQL 16 共享实现 ====================

const (
	sqlAcquireAdvisoryLocksBatch = `
SELECT pg_advisory_xact_lock(hashtext(k))
FROM unnest($1::text[]) WITH ORDINALITY AS t(k, ord)
ORDER BY ord`

	sqlAcquireConcurrencyLeaseCTE = `
WITH lease_counts AS (
	SELECT
		CASE WHEN $2::text <> '' THEN (
			SELECT COUNT(*)::int
			FROM ai_governance_concurrency_leases
			WHERE scope_type = 'user' AND scope_key = $2::text AND expires_at > $6::timestamptz
		) ELSE 0 END AS user_active,
		CASE WHEN $1::text <> '' THEN (
			SELECT COUNT(*)::int
			FROM ai_governance_concurrency_leases
			WHERE scope_type = 'school' AND scope_key = $1::text AND expires_at > $6::timestamptz
		) ELSE 0 END AS school_active
),
decision AS (
	SELECT
		($2::text <> '' AND $3::int > 0 AND lc.user_active >= $3::int) AS user_rejected,
		($1::text <> '' AND $4::int > 0 AND lc.school_active >= $4::int) AS school_rejected,
		(
			NOT ($2::text <> '' AND $3::int > 0 AND lc.user_active >= $3::int)
			AND NOT ($1::text <> '' AND $4::int > 0 AND lc.school_active >= $4::int)
		) AS allowed
	FROM lease_counts lc
),
ins_leases AS (
	INSERT INTO ai_governance_concurrency_leases (lease_id, scope_type, scope_key, school_id, expires_at, created_at)
	SELECT v.lease_id, v.scope_type, v.scope_key, $1::text, $7::timestamptz, $6::timestamptz
	FROM decision d
	CROSS JOIN (
		VALUES
			($5::text || ':u', 'user', $2::text),
			($5::text || ':s', 'school', $1::text)
	) AS v(lease_id, scope_type, scope_key)
	WHERE d.allowed AND v.scope_key <> ''
	RETURNING 1
)
SELECT d.allowed, d.user_rejected, d.school_rejected
FROM decision d`

	sqlRateBudgetReadOnly = `
SELECT COALESCE(SUM(count_value), 0)::bigint, MIN(bucket_start)
FROM ai_governance_rate_counters
WHERE scope_key = $1::text
  AND bucket_start > $2::timestamptz
  AND expires_at > $3::timestamptz
  AND count_value > 0`

	sqlRateBudgetConsumeCTE = `
WITH agg AS (
	SELECT
		COALESCE(SUM(count_value), 0)::bigint AS total,
		MIN(bucket_start) AS earliest
	FROM ai_governance_rate_counters
	WHERE scope_key = $1::text
	  AND bucket_start > $2::timestamptz
	  AND expires_at > $3::timestamptz
	  AND count_value > 0
),
decision AS (
	SELECT
		total,
		earliest,
		(total + $4::bigint <= $5::bigint) AS allowed
	FROM agg
),
ins AS (
	INSERT INTO ai_governance_rate_counters (scope_key, bucket_start, count_value, expires_at)
	SELECT $1::text, $6::timestamptz, $4::bigint, $7::timestamptz
	FROM decision d
	WHERE d.allowed
	ON CONFLICT (scope_key, bucket_start)
	DO UPDATE SET
		count_value = ai_governance_rate_counters.count_value + EXCLUDED.count_value,
		expires_at = GREATEST(ai_governance_rate_counters.expires_at, EXCLUDED.expires_at)
	RETURNING 1
)
SELECT d.allowed, d.earliest
FROM decision d`

	sqlAcquireAdmissionReadOnly = `
WITH rate_specs AS (
	SELECT
		ord::int AS ord,
		scope_key,
		lim,
		min_bucket
	FROM unnest(
		$1::text[],
		$2::bigint[],
		$3::timestamptz[]
	) WITH ORDINALITY AS t(scope_key, lim, min_bucket, ord)
),
rate_eval AS (
	SELECT
		rs.ord,
		agg.earliest,
		(COALESCE(agg.total, 0) < rs.lim) AS ok
	FROM rate_specs rs
	LEFT JOIN LATERAL (
		SELECT
			COALESCE(SUM(rc.count_value), 0)::bigint AS total,
			MIN(rc.bucket_start) AS earliest
		FROM ai_governance_rate_counters rc
		WHERE rc.scope_key = rs.scope_key
		  AND rc.bucket_start > rs.min_bucket
		  AND rc.expires_at > $4::timestamptz
		  AND rc.count_value > 0
	) agg ON TRUE
),
first_rate_reject AS (
	SELECT ord, earliest
	FROM rate_eval
	WHERE NOT ok
	ORDER BY ord
	LIMIT 1
)
SELECT
	NOT EXISTS (SELECT 1 FROM first_rate_reject) AS allowed,
	COALESCE((SELECT ord FROM first_rate_reject), 0)::int AS rejected_rate_ord,
	(SELECT earliest FROM first_rate_reject) AS rejected_rate_earliest`

	sqlAcquireAdmissionCTE = `
WITH lease_counts AS (
	SELECT
		CASE WHEN $2::text <> '' THEN (
			SELECT COUNT(*)::int
			FROM ai_governance_concurrency_leases
			WHERE scope_type = 'user' AND scope_key = $2::text AND expires_at > $6::timestamptz
		) ELSE 0 END AS user_active,
		CASE WHEN $1::text <> '' THEN (
			SELECT COUNT(*)::int
			FROM ai_governance_concurrency_leases
			WHERE scope_type = 'school' AND scope_key = $1::text AND expires_at > $6::timestamptz
		) ELSE 0 END AS school_active
),
rate_specs AS (
	SELECT
		ord::int AS ord,
		scope_key,
		delta,
		lim,
		min_bucket,
		bucket_start,
		bucket_expires
	FROM unnest(
		$8::text[],
		$9::bigint[],
		$10::bigint[],
		$11::timestamptz[],
		$12::timestamptz[],
		$13::timestamptz[]
	) WITH ORDINALITY AS t(scope_key, delta, lim, min_bucket, bucket_start, bucket_expires, ord)
),
rate_eval AS (
	SELECT
		rs.ord,
		rs.scope_key,
		rs.delta,
		rs.lim,
		rs.bucket_start,
		rs.bucket_expires,
		COALESCE(agg.total, 0)::bigint AS total,
		agg.earliest,
		CASE
			WHEN rs.delta > 0 THEN (COALESCE(agg.total, 0) + rs.delta <= rs.lim)
			ELSE (COALESCE(agg.total, 0) < rs.lim)
		END AS ok
	FROM rate_specs rs
	LEFT JOIN LATERAL (
		SELECT
			COALESCE(SUM(rc.count_value), 0)::bigint AS total,
			MIN(rc.bucket_start) AS earliest
		FROM ai_governance_rate_counters rc
		WHERE rc.scope_key = rs.scope_key
		  AND rc.bucket_start > rs.min_bucket
		  AND rc.expires_at > $6::timestamptz
		  AND rc.count_value > 0
	) agg ON TRUE
),
first_rate_reject AS (
	SELECT ord, earliest
	FROM rate_eval
	WHERE NOT ok
	ORDER BY ord
	LIMIT 1
),
decision AS (
	SELECT
		($2::text <> '' AND $3::int > 0 AND lc.user_active >= $3::int) AS user_lease_rejected,
		($1::text <> '' AND $4::int > 0 AND lc.school_active >= $4::int) AS school_lease_rejected,
		COALESCE((SELECT ord FROM first_rate_reject), 0)::int AS rejected_rate_ord,
		(SELECT earliest FROM first_rate_reject) AS rejected_rate_earliest,
		(
			NOT ($2::text <> '' AND $3::int > 0 AND lc.user_active >= $3::int)
			AND NOT ($1::text <> '' AND $4::int > 0 AND lc.school_active >= $4::int)
			AND NOT EXISTS (SELECT 1 FROM first_rate_reject)
		) AS allowed
	FROM lease_counts lc
),
ins_leases AS (
	INSERT INTO ai_governance_concurrency_leases (lease_id, scope_type, scope_key, school_id, expires_at, created_at)
	SELECT v.lease_id, v.scope_type, v.scope_key, $1::text, $7::timestamptz, $6::timestamptz
	FROM decision d
	CROSS JOIN (
		VALUES
			($5::text || ':u', 'user', $2::text),
			($5::text || ':s', 'school', $1::text)
	) AS v(lease_id, scope_type, scope_key)
	WHERE d.allowed AND v.scope_key <> ''
	RETURNING 1
),
ins_rates AS (
	INSERT INTO ai_governance_rate_counters (scope_key, bucket_start, count_value, expires_at)
	SELECT re.scope_key, re.bucket_start, SUM(re.delta)::bigint, MAX(re.bucket_expires)
	FROM rate_eval re
	CROSS JOIN decision d
	WHERE d.allowed AND re.delta > 0
	GROUP BY re.scope_key, re.bucket_start
	ON CONFLICT (scope_key, bucket_start)
	DO UPDATE SET
		count_value = ai_governance_rate_counters.count_value + EXCLUDED.count_value,
		expires_at = GREATEST(ai_governance_rate_counters.expires_at, EXCLUDED.expires_at)
	RETURNING 1
)
SELECT
	d.allowed,
	d.user_lease_rejected,
	d.school_lease_rejected,
	d.rejected_rate_ord,
	d.rejected_rate_earliest
FROM decision d`

	sqlCleanupExpiredLeasesBatch = `
WITH doomed AS (
	SELECT lease_id
	FROM ai_governance_concurrency_leases
	WHERE expires_at <= $1::timestamptz
	ORDER BY expires_at
	LIMIT $2::int
)
DELETE FROM ai_governance_concurrency_leases t
USING doomed d
WHERE t.lease_id = d.lease_id`

	sqlCleanupExpiredRateCountersBatch = `
WITH doomed AS (
	SELECT scope_key, bucket_start
	FROM ai_governance_rate_counters
	WHERE expires_at <= $1::timestamptz
	ORDER BY expires_at
	LIMIT $2::int
)
DELETE FROM ai_governance_rate_counters t
USING doomed d
WHERE t.scope_key = d.scope_key AND t.bucket_start = d.bucket_start`

	sqlCleanupExpiredDailyReservationsBatch = `
WITH doomed AS (
	SELECT reservation_id
	FROM ai_governance_daily_reservations
	WHERE expires_at <= $1::timestamptz
	ORDER BY expires_at
	LIMIT $2::int
)
DELETE FROM ai_governance_daily_reservations t
USING doomed d
WHERE t.reservation_id = d.reservation_id`
)

// buildAdmissionLockKeys 按固定防死锁顺序收集单事务原子准入所需的写作用域咨询锁键：
// 1. 先 gov_lease_school，再 gov_lease_user；
// 2. 再按字典序追加所有 Delta > 0 的 gov_rate:<scope>；
// 3. Delta <= 0 的只读检查项（如前台 TPM 预检）严禁加锁。
func buildAdmissionLockKeys(userKey, schoolID string, checks []AdmissionRateCheck) []string {
	lockKeys := make([]string, 0, 2+len(checks))
	if schoolID != "" {
		lockKeys = append(lockKeys, "gov_lease_school:"+schoolID)
	}
	if userKey != "" {
		lockKeys = append(lockKeys, "gov_lease_user:"+userKey)
	}
	rateLockSet := make(map[string]struct{}, len(checks))
	rateLocks := make([]string, 0, len(checks))
	for _, rc := range checks {
		scopeKey := strings.TrimSpace(rc.ScopeKey)
		if rc.Limit <= 0 || scopeKey == "" || rc.Delta <= 0 {
			continue
		}
		lk := "gov_rate:" + scopeKey
		if _, exists := rateLockSet[lk]; !exists {
			rateLockSet[lk] = struct{}{}
			rateLocks = append(rateLocks, lk)
		}
	}
	slices.Sort(rateLocks)
	lockKeys = append(lockKeys, rateLocks...)
	return lockKeys
}

func computeRateRetryAfter(earliest *time.Time, window time.Duration, now time.Time) time.Duration {
	retryAfter := time.Second
	if earliest != nil && !earliest.IsZero() {
		if d := earliest.Add(window).Sub(now); d > retryAfter {
			retryAfter = d
		}
	}
	return retryAfter
}

// PostgresGovernanceStore 基于 PostgreSQL 16 与事务级咨询锁（pg_advisory_xact_lock）
// 实现多副本共享的单事务原子准入（并发租约 + 滑动窗口 RPM/TPM）、只读免锁预检与低频后台过期清理。
type PostgresGovernanceStore struct {
	pool *pgxpool.Pool

	cleanupMu     sync.Mutex
	cleanupCancel context.CancelFunc
	cleanupDone   chan struct{}
}

func NewPostgresGovernanceStore(pool *pgxpool.Pool) *PostgresGovernanceStore {
	if pool == nil {
		return nil
	}
	return &PostgresGovernanceStore{pool: pool}
}

// CleanupExpired 按行数上限批量清理已过期的并发租约、速率计数桶与跨日配额预留行，避免长事务锁表。
func (p *PostgresGovernanceStore) CleanupExpired(ctx context.Context, now time.Time, batchSize int) (int64, int64, int64, error) {
	if p == nil || p.pool == nil {
		return 0, 0, 0, nil
	}
	if batchSize <= 0 {
		batchSize = defaultGovernanceCleanupBatchSize
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	qCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	leaseTag, err := p.pool.Exec(qCtx, sqlCleanupExpiredLeasesBatch, now, batchSize)
	if err != nil {
		return 0, 0, 0, err
	}
	rateTag, err := p.pool.Exec(qCtx, sqlCleanupExpiredRateCountersBatch, now, batchSize)
	if err != nil {
		return leaseTag.RowsAffected(), 0, 0, err
	}
	resTag, err := p.pool.Exec(qCtx, sqlCleanupExpiredDailyReservationsBatch, now, batchSize)
	if err != nil {
		return leaseTag.RowsAffected(), rateTag.RowsAffected(), 0, err
	}
	return leaseTag.RowsAffected(), rateTag.RowsAffected(), resTag.RowsAffected(), nil
}

// StartCleanupLoop 启动绑定服务生命周期 context 的低频后台过期行清理协程。
// 默认每 30 秒按 batchSize 上限（默认 500 行）清理过期并发租约与速率计数桶，支持优雅退出。
func (p *PostgresGovernanceStore) StartCleanupLoop(parent context.Context, interval time.Duration, batchSize int) {
	if p == nil || p.pool == nil {
		return
	}
	if parent == nil {
		parent = context.Background()
	}
	if interval <= 0 {
		interval = defaultGovernanceCleanupInterval
	}
	if batchSize <= 0 {
		batchSize = defaultGovernanceCleanupBatchSize
	}

	p.cleanupMu.Lock()
	defer p.cleanupMu.Unlock()
	if p.cleanupCancel != nil {
		return
	}

	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	p.cleanupCancel = cancel
	p.cleanupDone = done

	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				leasesDeleted, ratesDeleted, reservationsDeleted, err := p.CleanupExpired(ctx, time.Now().UTC(), batchSize)
				if err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "ai_governance_expired_cleanup_failed",
						slog.String("error", err.Error()),
					)
				} else if leasesDeleted > 0 || ratesDeleted > 0 || reservationsDeleted > 0 {
					slog.DebugContext(ctx, "ai_governance_expired_cleanup_completed",
						slog.Int64("leases_deleted", leasesDeleted),
						slog.Int64("rate_counters_deleted", ratesDeleted),
						slog.Int64("daily_reservations_deleted", reservationsDeleted),
					)
				}
			}
		}
	}()
}

// Shutdown 停止后台过期清理协程并等待其在 ctx 超时前优雅退出。
func (p *PostgresGovernanceStore) Shutdown(ctx context.Context) error {
	if p == nil {
		return nil
	}
	p.cleanupMu.Lock()
	cancel := p.cleanupCancel
	done := p.cleanupDone
	p.cleanupCancel = nil
	p.cleanupDone = nil
	p.cleanupMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done == nil {
		return nil
	}
	if ctx == nil {
		<-done
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *PostgresGovernanceStore) AcquireAdmission(ctx context.Context, req AdmissionRequest) (AdmissionResult, error) {
	if p == nil || p.pool == nil {
		return AdmissionResult{}, fmt.Errorf("postgres governance store pool is nil")
	}
	ttl := req.LeaseTTL
	if ttl <= 0 {
		ttl = defaultGovernanceLeaseTTL
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	expiresAt := now.Add(ttl)
	subBucketDur := time.Duration(rateCounterSubBucketSeconds) * time.Second
	bucketStart := alignRateBucket(now)

	activeChecks := make([]AdmissionRateCheck, 0, len(req.RateChecks))
	for _, rc := range req.RateChecks {
		scopeKey := strings.TrimSpace(rc.ScopeKey)
		if rc.Limit <= 0 || scopeKey == "" {
			continue
		}
		rc.ScopeKey = scopeKey
		if rc.Window <= 0 {
			rc.Window = time.Minute
		}
		activeChecks = append(activeChecks, rc)
	}

	if req.UserKey == "" && req.SchoolID == "" && len(activeChecks) == 0 {
		return AdmissionResult{Allowed: true}, nil
	}

	lockKeys := buildAdmissionLockKeys(req.UserKey, req.SchoolID, activeChecks)

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	// 纯只读预检快路径（无并发租约且所有速率检查均为 delta <= 0）：免事务、免咨询锁、免写。
	if len(lockKeys) == 0 {
		rcScopes := make([]string, len(activeChecks))
		rcLimits := make([]int64, len(activeChecks))
		rcMinBuckets := make([]time.Time, len(activeChecks))
		for i, rc := range activeChecks {
			rcScopes[i] = rc.ScopeKey
			rcLimits[i] = rc.Limit
			rcMinBuckets[i] = now.Add(-rc.Window).Add(-subBucketDur)
		}
		var (
			allowed         bool
			rejectedRateOrd int
			rejectedEarliest *time.Time
		)
		if err := p.pool.QueryRow(
			qCtx,
			sqlAcquireAdmissionReadOnly,
			rcScopes, rcLimits, rcMinBuckets, now,
		).Scan(&allowed, &rejectedRateOrd, &rejectedEarliest); err != nil {
			return AdmissionResult{}, err
		}
		if allowed {
			return AdmissionResult{Allowed: true}, nil
		}
		if rejectedRateOrd >= 1 && rejectedRateOrd <= len(activeChecks) {
			rc := activeChecks[rejectedRateOrd-1]
			return AdmissionResult{
				Allowed:         false,
				RejectedCode:    rc.RejectedCode,
				RejectedMessage: rc.RejectedMessage,
				RetryAfter:      computeRateRetryAfter(rejectedEarliest, rc.Window, now),
			}, nil
		}
		return AdmissionResult{Allowed: false, RetryAfter: time.Second}, nil
	}

	tx, err := p.pool.Begin(qCtx)
	if err != nil {
		return AdmissionResult{}, err
	}
	defer func() { _ = tx.Rollback(qCtx) }()

	if _, err := tx.Exec(qCtx, sqlAcquireAdvisoryLocksBatch, lockKeys); err != nil {
		return AdmissionResult{}, err
	}

	var leaseBase string
	if req.UserKey != "" || req.SchoolID != "" {
		leaseBase = newGovernanceTokenID("govl")
	}

	rcScopes := make([]string, len(activeChecks))
	rcDeltas := make([]int64, len(activeChecks))
	rcLimits := make([]int64, len(activeChecks))
	rcMinBuckets := make([]time.Time, len(activeChecks))
	rcBucketStarts := make([]time.Time, len(activeChecks))
	rcBucketExpires := make([]time.Time, len(activeChecks))
	for i, rc := range activeChecks {
		rcScopes[i] = rc.ScopeKey
		rcDeltas[i] = rc.Delta
		rcLimits[i] = rc.Limit
		rcMinBuckets[i] = now.Add(-rc.Window).Add(-subBucketDur)
		rcBucketStarts[i] = bucketStart
		rcBucketExpires[i] = bucketStart.Add(rc.Window + subBucketDur)
	}

	var (
		allowed             bool
		userLeaseRejected   bool
		schoolLeaseRejected bool
		rejectedRateOrd     int
		rejectedEarliest    *time.Time
	)
	if err := tx.QueryRow(
		qCtx,
		sqlAcquireAdmissionCTE,
		req.SchoolID,
		req.UserKey,
		req.UserLimit,
		req.SchoolLimit,
		leaseBase,
		now,
		expiresAt,
		rcScopes,
		rcDeltas,
		rcLimits,
		rcMinBuckets,
		rcBucketStarts,
		rcBucketExpires,
	).Scan(
		&allowed,
		&userLeaseRejected,
		&schoolLeaseRejected,
		&rejectedRateOrd,
		&rejectedEarliest,
	); err != nil {
		return AdmissionResult{}, err
	}

	if !allowed {
		// 事务通过 defer 自动回滚，零租约与零速率计数写入。
		if userLeaseRejected {
			return AdmissionResult{
				Allowed:         false,
				RejectedCode:    "AI_CONCURRENCY_LIMITED",
				RejectedMessage: "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。",
				RetryAfter:      defaultConcurrencyRetryAfter,
			}, nil
		}
		if schoolLeaseRejected {
			return AdmissionResult{
				Allowed:         false,
				RejectedCode:    "AI_SCHOOL_CONCURRENCY_LIMITED",
				RejectedMessage: "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。",
				RetryAfter:      defaultConcurrencyRetryAfter,
			}, nil
		}
		if rejectedRateOrd >= 1 && rejectedRateOrd <= len(activeChecks) {
			rc := activeChecks[rejectedRateOrd-1]
			return AdmissionResult{
				Allowed:         false,
				RejectedCode:    rc.RejectedCode,
				RejectedMessage: rc.RejectedMessage,
				RetryAfter:      computeRateRetryAfter(rejectedEarliest, rc.Window, now),
			}, nil
		}
		return AdmissionResult{Allowed: false, RetryAfter: time.Second}, nil
	}

	if err := tx.Commit(qCtx); err != nil {
		return AdmissionResult{}, err
	}
	return AdmissionResult{
		Allowed: true,
		LeaseID: leaseBase,
	}, nil
}

func (p *PostgresGovernanceStore) AcquireConcurrencyLease(
	ctx context.Context,
	userKey string,
	userLimit int,
	schoolID string,
	schoolLimit int,
	ttl time.Duration,
	now time.Time,
) (string, string, string, error) {
	if p == nil || p.pool == nil {
		return "", "", "", fmt.Errorf("postgres governance store pool is nil")
	}
	if ttl <= 0 {
		ttl = defaultGovernanceLeaseTTL
	}
	now = now.UTC()
	expiresAt := now.Add(ttl)

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	tx, err := p.pool.Begin(qCtx)
	if err != nil {
		return "", "", "", err
	}
	defer func() { _ = tx.Rollback(qCtx) }()

	// 按固定顺序加事务级咨询锁（先 school 后 user），避免跨实例死锁。
	lockKeys := buildAdmissionLockKeys(userKey, schoolID, nil)
	if len(lockKeys) > 0 {
		if _, err := tx.Exec(qCtx, sqlAcquireAdvisoryLocksBatch, lockKeys); err != nil {
			return "", "", "", err
		}
	}

	leaseBase := newGovernanceTokenID("govl")
	var allowed, userRejected, schoolRejected bool
	if err := tx.QueryRow(
		qCtx,
		sqlAcquireConcurrencyLeaseCTE,
		schoolID, userKey, userLimit, schoolLimit, leaseBase, now, expiresAt,
	).Scan(&allowed, &userRejected, &schoolRejected); err != nil {
		return "", "", "", err
	}

	if !allowed {
		if userRejected {
			return "", "AI_CONCURRENCY_LIMITED", "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。", nil
		}
		return "", "AI_SCHOOL_CONCURRENCY_LIMITED", "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。", nil
	}

	if err := tx.Commit(qCtx); err != nil {
		return "", "", "", err
	}
	return leaseBase, "", "", nil
}

func (p *PostgresGovernanceStore) ReleaseConcurrencyLease(ctx context.Context, leaseID string) error {
	if p == nil || p.pool == nil || strings.TrimSpace(leaseID) == "" {
		return nil
	}
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_, err := p.pool.Exec(qCtx,
		`DELETE FROM ai_governance_concurrency_leases WHERE lease_id IN ($1, $2)`,
		leaseID+":u", leaseID+":s",
	)
	return err
}

func (p *PostgresGovernanceStore) ConsumeRateBudget(
	ctx context.Context,
	scopeKey string,
	delta int64,
	limit int64,
	window time.Duration,
	now time.Time,
) (bool, time.Duration, error) {
	if p == nil || p.pool == nil {
		return false, 0, fmt.Errorf("postgres governance store pool is nil")
	}
	if limit <= 0 || strings.TrimSpace(scopeKey) == "" {
		return true, 0, nil
	}
	if window <= 0 {
		window = time.Minute
	}
	now = now.UTC()
	subBucketDur := time.Duration(rateCounterSubBucketSeconds) * time.Second
	minBucketStart := now.Add(-window).Add(-subBucketDur)

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	// 只读预检分支（delta <= 0）：免事务、免咨询锁、免 DELETE，直接走主键范围索引查询活跃桶聚合值。
	if delta <= 0 {
		var total int64
		var earliest *time.Time
		if err := p.pool.QueryRow(qCtx, sqlRateBudgetReadOnly, scopeKey, minBucketStart, now).Scan(&total, &earliest); err != nil {
			return false, 0, err
		}
		if total >= limit {
			return false, computeRateRetryAfter(earliest, window, now), nil
		}
		return true, 0, nil
	}

	bucketStart := alignRateBucket(now)
	bucketExpires := bucketStart.Add(window + subBucketDur)

	tx, err := p.pool.Begin(qCtx)
	if err != nil {
		return false, 0, err
	}
	defer func() { _ = tx.Rollback(qCtx) }()

	if _, err := tx.Exec(qCtx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "gov_rate:"+scopeKey); err != nil {
		return false, 0, err
	}

	var allowed bool
	var earliest *time.Time
	if err := tx.QueryRow(
		qCtx,
		sqlRateBudgetConsumeCTE,
		scopeKey, minBucketStart, now, delta, limit, bucketStart, bucketExpires,
	).Scan(&allowed, &earliest); err != nil {
		return false, 0, err
	}

	if !allowed {
		return false, computeRateRetryAfter(earliest, window, now), nil
	}

	if err := tx.Commit(qCtx); err != nil {
		return false, 0, err
	}
	return true, 0, nil
}

func (p *PostgresGovernanceStore) AddRateUsage(
	ctx context.Context,
	scopeKey string,
	delta int64,
	window time.Duration,
	now time.Time,
) error {
	if p == nil || p.pool == nil || delta <= 0 || strings.TrimSpace(scopeKey) == "" {
		return nil
	}
	if window <= 0 {
		window = time.Minute
	}
	now = now.UTC()
	bucketStart := alignRateBucket(now)
	bucketExpires := bucketStart.Add(window + time.Duration(rateCounterSubBucketSeconds)*time.Second)

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	_, err := p.pool.Exec(qCtx,
		`INSERT INTO ai_governance_rate_counters (scope_key, bucket_start, count_value, expires_at)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (scope_key, bucket_start)
		 DO UPDATE SET count_value = ai_governance_rate_counters.count_value + EXCLUDED.count_value,
		               expires_at = GREATEST(ai_governance_rate_counters.expires_at, EXCLUDED.expires_at)`,
		scopeKey, bucketStart, delta, bucketExpires,
	)
	return err
}

func (p *PostgresGovernanceStore) AdjustRateUsage(
	ctx context.Context,
	scopeKey string,
	delta int64,
	window time.Duration,
	bucketTime time.Time,
) error {
	if p == nil || p.pool == nil || delta == 0 || strings.TrimSpace(scopeKey) == "" {
		return nil
	}
	if delta > 0 {
		return p.AddRateUsage(ctx, scopeKey, delta, window, bucketTime)
	}
	bucketStart := alignRateBucket(bucketTime.UTC())
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	_, err := p.pool.Exec(qCtx,
		`UPDATE ai_governance_rate_counters
		 SET count_value = GREATEST(0, count_value + $3)
		 WHERE scope_key = $1 AND bucket_start = $2`,
		scopeKey, bucketStart, delta,
	)
	return err
}

func (p *PostgresGovernanceStore) ReserveDailyTokens(
	ctx context.Context,
	schoolID, role string,
	date time.Time,
	usedTokens, dailyLimit, reserveTokens int64,
	ttl time.Duration,
	now time.Time,
) (string, bool, error) {
	if p == nil || p.pool == nil {
		return "", false, fmt.Errorf("postgres governance store pool is nil")
	}
	if dailyLimit <= 0 {
		return "", true, nil
	}
	if ttl <= 0 {
		ttl = defaultGovernanceReservationTTL
	}
	now = now.UTC()
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	dayStr := date.UTC().Format("2006-01-02")

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	tx, err := p.pool.Begin(qCtx)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = tx.Rollback(qCtx) }()

	if _, err := tx.Exec(qCtx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "gov_res:"+schoolID+"|"+rl+"|"+dayStr); err != nil {
		return "", false, err
	}

	if _, err := tx.Exec(qCtx,
		`DELETE FROM ai_governance_daily_reservations
		 WHERE school_id = $1 AND role = $2 AND usage_date = $3::date AND expires_at <= $4`,
		schoolID, rl, dayStr, now,
	); err != nil {
		return "", false, err
	}

	var activeReserved int64
	if err := tx.QueryRow(qCtx,
		`SELECT COALESCE(SUM(reserved_tokens), 0)::bigint
		 FROM ai_governance_daily_reservations
		 WHERE school_id = $1 AND role = $2 AND usage_date = $3::date AND expires_at > $4`,
		schoolID, rl, dayStr, now,
	).Scan(&activeReserved); err != nil {
		return "", false, err
	}

	if usedTokens+activeReserved >= dailyLimit {
		return "", false, nil
	}
	remaining := dailyLimit - usedTokens - activeReserved
	amt := min(reserveTokens, remaining)
	if amt <= 0 {
		amt = 1
	}

	resID := newGovernanceTokenID("govr")
	if _, err := tx.Exec(qCtx,
		`INSERT INTO ai_governance_daily_reservations (reservation_id, school_id, role, usage_date, reserved_tokens, expires_at, created_at)
		 VALUES ($1, $2, $3, $4::date, $5, $6, $7)`,
		resID, schoolID, rl, dayStr, amt, now.Add(ttl), now,
	); err != nil {
		return "", false, err
	}

	if err := tx.Commit(qCtx); err != nil {
		return "", false, err
	}
	return resID, true, nil
}

func (p *PostgresGovernanceStore) ReleaseDailyReservation(ctx context.Context, reservationID string) error {
	if p == nil || p.pool == nil || strings.TrimSpace(reservationID) == "" {
		return nil
	}
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_, err := p.pool.Exec(qCtx, `DELETE FROM ai_governance_daily_reservations WHERE reservation_id = $1`, reservationID)
	return err
}

func (p *PostgresGovernanceStore) GetActiveDailyReservedTokens(
	ctx context.Context,
	schoolID, role string,
	date time.Time,
	now time.Time,
) (int64, error) {
	if p == nil || p.pool == nil {
		return 0, fmt.Errorf("postgres governance store pool is nil")
	}
	rl := strings.TrimSpace(role)
	if rl == "" {
		rl = "*"
	}
	dayStr := date.UTC().Format("2006-01-02")

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	var total int64
	err := p.pool.QueryRow(qCtx,
		`SELECT COALESCE(SUM(reserved_tokens), 0)::bigint
		 FROM ai_governance_daily_reservations
		 WHERE school_id = $1 AND role = $2 AND usage_date = $3::date AND expires_at > $4`,
		schoolID, rl, dayStr, now.UTC(),
	).Scan(&total)
	return total, err
}

var (
	_ GovernanceStore = (*MemoryGovernanceStore)(nil)
	_ GovernanceStore = (*PostgresGovernanceStore)(nil)
)
