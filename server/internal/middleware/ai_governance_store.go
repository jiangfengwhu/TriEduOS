package middleware

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultGovernanceLeaseTTL       = 2 * time.Minute
	defaultGovernanceReservationTTL = 3 * time.Minute
	rateCounterSubBucketSeconds     = int64(10)
)

// GovernanceStore 抽象统一 AI 治理网关的共享状态存储接口。
// 支持基于 PostgreSQL 16 的多副本共享实现与内存实现（单测/本地兜底），
// 同时保留扩展 Redis 适配器的统一契约。
type GovernanceStore interface {
	// AcquireConcurrencyLease 原子校验用户与学校在途并发租约（自动回收过期租约）并写入新租约。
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

// PostgresGovernanceStore 基于 PostgreSQL 16 与事务级咨询锁（pg_advisory_xact_lock）
// 实现多副本共享的并发租约（带 TTL 过期回收）、滑动窗口 RPM/TPM 计数与日配额预留。
type PostgresGovernanceStore struct {
	pool *pgxpool.Pool
}

func NewPostgresGovernanceStore(pool *pgxpool.Pool) *PostgresGovernanceStore {
	if pool == nil {
		return nil
	}
	return &PostgresGovernanceStore{pool: pool}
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
	if schoolID != "" {
		if _, err := tx.Exec(qCtx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "gov_lease_school:"+schoolID); err != nil {
			return "", "", "", err
		}
	}
	if userKey != "" {
		if _, err := tx.Exec(qCtx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "gov_lease_user:"+userKey); err != nil {
			return "", "", "", err
		}
	}

	// 惰性回收目标作用域下已过期的租约。
	if userKey != "" {
		if _, err := tx.Exec(qCtx,
			`DELETE FROM ai_governance_concurrency_leases WHERE scope_type = 'user' AND scope_key = $1 AND expires_at <= $2`,
			userKey, now,
		); err != nil {
			return "", "", "", err
		}
		var userActive int
		if err := tx.QueryRow(qCtx,
			`SELECT COUNT(*)::int FROM ai_governance_concurrency_leases WHERE scope_type = 'user' AND scope_key = $1 AND expires_at > $2`,
			userKey, now,
		).Scan(&userActive); err != nil {
			return "", "", "", err
		}
		if userLimit > 0 && userActive >= userLimit {
			return "", "AI_CONCURRENCY_LIMITED", "您当前同时进行的 AI 请求过多，请等待上一请求完成后再试。", nil
		}
	}

	if schoolID != "" {
		if _, err := tx.Exec(qCtx,
			`DELETE FROM ai_governance_concurrency_leases WHERE scope_type = 'school' AND scope_key = $1 AND expires_at <= $2`,
			schoolID, now,
		); err != nil {
			return "", "", "", err
		}
		var schoolActive int
		if err := tx.QueryRow(qCtx,
			`SELECT COUNT(*)::int FROM ai_governance_concurrency_leases WHERE scope_type = 'school' AND scope_key = $1 AND expires_at > $2`,
			schoolID, now,
		).Scan(&schoolActive); err != nil {
			return "", "", "", err
		}
		if schoolLimit > 0 && schoolActive >= schoolLimit {
			return "", "AI_SCHOOL_CONCURRENCY_LIMITED", "当前学校正在处理的 AI 请求已达并发上限，请稍后再试。", nil
		}
	}

	leaseBase := newGovernanceTokenID("govl")
	if userKey != "" {
		if _, err := tx.Exec(qCtx,
			`INSERT INTO ai_governance_concurrency_leases (lease_id, scope_type, scope_key, school_id, expires_at, created_at)
			 VALUES ($1, 'user', $2, $3, $4, $5)`,
			leaseBase+":u", userKey, schoolID, expiresAt, now,
		); err != nil {
			return "", "", "", err
		}
	}
	if schoolID != "" {
		if _, err := tx.Exec(qCtx,
			`INSERT INTO ai_governance_concurrency_leases (lease_id, scope_type, scope_key, school_id, expires_at, created_at)
			 VALUES ($1, 'school', $2, $3, $4, $5)`,
			leaseBase+":s", schoolID, schoolID, expiresAt, now,
		); err != nil {
			return "", "", "", err
		}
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
	cutoff := now.Add(-window)
	bucketStart := alignRateBucket(now)
	bucketExpires := bucketStart.Add(window + time.Duration(rateCounterSubBucketSeconds)*time.Second)

	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	tx, err := p.pool.Begin(qCtx)
	if err != nil {
		return false, 0, err
	}
	defer func() { _ = tx.Rollback(qCtx) }()

	if _, err := tx.Exec(qCtx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "gov_rate:"+scopeKey); err != nil {
		return false, 0, err
	}

	if _, err := tx.Exec(qCtx,
		`DELETE FROM ai_governance_rate_counters WHERE scope_key = $1 AND expires_at <= $2`,
		scopeKey, now,
	); err != nil {
		return false, 0, err
	}

	var total int64
	var earliest *time.Time
	if err := tx.QueryRow(qCtx,
		`SELECT COALESCE(SUM(count_value), 0)::bigint, MIN(bucket_start)
		 FROM ai_governance_rate_counters
		 WHERE scope_key = $1
		   AND count_value > 0
		   AND bucket_start + make_interval(secs => $2) > $3
		   AND expires_at > $4`,
		scopeKey, float64(rateCounterSubBucketSeconds), cutoff, now,
	).Scan(&total, &earliest); err != nil {
		return false, 0, err
	}

	if (delta > 0 && total+delta > limit) || (delta <= 0 && total >= limit) {
		retryAfter := time.Second
		if earliest != nil && !earliest.IsZero() {
			if d := earliest.Add(window).Sub(now); d > retryAfter {
				retryAfter = d
			}
		}
		return false, retryAfter, nil
	}

	if delta > 0 {
		if _, err := tx.Exec(qCtx,
			`INSERT INTO ai_governance_rate_counters (scope_key, bucket_start, count_value, expires_at)
			 VALUES ($1, $2, $3, $4)
			 ON CONFLICT (scope_key, bucket_start)
			 DO UPDATE SET count_value = ai_governance_rate_counters.count_value + EXCLUDED.count_value,
			               expires_at = GREATEST(ai_governance_rate_counters.expires_at, EXCLUDED.expires_at)`,
			scopeKey, bucketStart, delta, bucketExpires,
		); err != nil {
			return false, 0, err
		}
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
