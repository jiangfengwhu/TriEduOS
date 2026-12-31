-- 0092_family_ai_pack_billing_closure.sql
-- 家庭 AI 加量包扣减流水表与在途预占表（PostgreSQL 16）。
-- family_ai_packs.status 已在 0081_school_billing_orders_and_family_packs.sql 中支持 exhausted 状态。

-- 1. 家庭 AI 加量包扣减流水表（按 request_id + pack_id 保证幂等核销）
CREATE TABLE IF NOT EXISTS family_ai_pack_deductions (
    id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES family_ai_packs(id) ON DELETE CASCADE,
    school_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_role TEXT NOT NULL,
    request_id TEXT NOT NULL,
    endpoint TEXT NOT NULL DEFAULT '',
    deducted_tokens BIGINT NOT NULL CHECK (deducted_tokens > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_family_ai_pack_deductions_req_pack
    ON family_ai_pack_deductions (request_id, pack_id);
CREATE INDEX IF NOT EXISTS idx_family_ai_pack_deductions_pack_created
    ON family_ai_pack_deductions (pack_id, created_at DESC);

-- 2. 家庭 AI 加量包在途预占表（TTL 自动过期，防止高并发超扣与使用中退款）
CREATE TABLE IF NOT EXISTS family_ai_pack_reservations (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_role TEXT NOT NULL,
    request_id TEXT NOT NULL,
    reserved_tokens BIGINT NOT NULL CHECK (reserved_tokens > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_family_ai_pack_reservations_lookup
    ON family_ai_pack_reservations (school_id, user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_family_ai_pack_reservations_expires
    ON family_ai_pack_reservations (expires_at);
