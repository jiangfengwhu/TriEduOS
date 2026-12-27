-- 0065_ai_governance_shared_state.sql
-- 为统一 AI 治理网关落地 PostgreSQL 16 共享状态表：
-- 1. 并发租约表（带 expires_at TTL，防止进程崩溃导致槽位永久泄漏）
-- 2. 滑动窗口 RPM/TPM 速率计数表（10 秒子桶聚合，支持多副本共享限流）
-- 3. 日配额在途预留表（带 expires_at TTL，支持前后台共享日配额预留）

CREATE TABLE IF NOT EXISTS ai_governance_concurrency_leases (
    lease_id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('user', 'school')),
    scope_key TEXT NOT NULL,
    school_id TEXT NOT NULL DEFAULT '',
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_gov_leases_scope_expires
    ON ai_governance_concurrency_leases (scope_type, scope_key, expires_at);

CREATE INDEX IF NOT EXISTS idx_ai_gov_leases_expires
    ON ai_governance_concurrency_leases (expires_at);

CREATE TABLE IF NOT EXISTS ai_governance_rate_counters (
    scope_key TEXT NOT NULL,
    bucket_start TIMESTAMPTZ NOT NULL,
    count_value BIGINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (scope_key, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_ai_gov_rate_counters_expires
    ON ai_governance_rate_counters (expires_at);

CREATE TABLE IF NOT EXISTS ai_governance_daily_reservations (
    reservation_id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    role TEXT NOT NULL,
    usage_date DATE NOT NULL,
    reserved_tokens BIGINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_gov_daily_res_lookup
    ON ai_governance_daily_reservations (school_id, role, usage_date, expires_at);
