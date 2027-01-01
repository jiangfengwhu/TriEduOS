-- 0097_family_ai_pack_cancelled_status.sql
-- 扩展 family_ai_packs 状态约束以允许 'cancelled'（待支付家庭 AI 加量包主动取消作废），PostgreSQL 16 幂等可重放。

ALTER TABLE family_ai_packs
  DROP CONSTRAINT IF EXISTS family_ai_packs_status_check;

ALTER TABLE family_ai_packs
  ADD CONSTRAINT family_ai_packs_status_check
  CHECK (status IN ('pending', 'active', 'exhausted', 'expired', 'refund_pending', 'refunded', 'cancelled'));
