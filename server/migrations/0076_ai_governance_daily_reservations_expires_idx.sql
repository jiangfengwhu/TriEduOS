-- 0076_ai_governance_daily_reservations_expires_idx.sql
-- 为 ai_governance_daily_reservations 增加以 expires_at 为前导列的独立索引，
-- 支持 PostgresGovernanceStore.CleanupExpired 跨 usage_date 批量回收过期日配额预留行。

CREATE INDEX IF NOT EXISTS idx_ai_gov_daily_res_expires
    ON ai_governance_daily_reservations (expires_at);
