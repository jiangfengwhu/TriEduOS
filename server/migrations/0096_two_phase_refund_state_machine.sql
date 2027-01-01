-- 0096_two_phase_refund_state_machine.sql
-- 两阶段退款状态机改造：为 school_billing_orders 与 family_ai_packs 引入 refund_pending 中间态、
-- 确定性退款幂等键（refund_idempotency_key）、退款发起时间（refund_requested_at）与后台补偿扫描索引（PostgreSQL 16，幂等可重放）。

-- 1. 扩展 school_billing_orders 状态约束与两阶段退款字段
ALTER TABLE school_billing_orders
  DROP CONSTRAINT IF EXISTS school_billing_orders_status_check;

ALTER TABLE school_billing_orders
  ADD CONSTRAINT school_billing_orders_status_check
  CHECK (status IN (
    'pending_payment',
    'quote_issued',
    'proof_submitted',
    'proof_rejected',
    'paid',
    'refund_pending',
    'cancelled',
    'refunded'
  ));

ALTER TABLE school_billing_orders
  ADD COLUMN IF NOT EXISTS refund_idempotency_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS refund_requested_at TIMESTAMPTZ;

DROP INDEX IF EXISTS idx_school_billing_orders_provider_trade_no;
CREATE UNIQUE INDEX IF NOT EXISTS idx_school_billing_orders_provider_trade_no
  ON school_billing_orders (payment_provider, provider_trade_no)
  WHERE provider_trade_no <> '' AND status IN ('paid', 'refund_pending', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS idx_school_billing_orders_refund_idempotency_key
  ON school_billing_orders (refund_idempotency_key)
  WHERE refund_idempotency_key <> '';

CREATE INDEX IF NOT EXISTS idx_school_billing_orders_refund_pending
  ON school_billing_orders (refund_requested_at ASC)
  WHERE status = 'refund_pending';

-- 2. 扩展 family_ai_packs 状态约束与两阶段退款字段
ALTER TABLE family_ai_packs
  DROP CONSTRAINT IF EXISTS family_ai_packs_status_check;

ALTER TABLE family_ai_packs
  ADD CONSTRAINT family_ai_packs_status_check
  CHECK (status IN ('pending', 'active', 'exhausted', 'expired', 'refund_pending', 'refunded'));

ALTER TABLE family_ai_packs
  ADD COLUMN IF NOT EXISTS refund_idempotency_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS refund_requested_at TIMESTAMPTZ;

DROP INDEX IF EXISTS idx_family_ai_packs_provider_trade_no;
CREATE UNIQUE INDEX IF NOT EXISTS idx_family_ai_packs_provider_trade_no
  ON family_ai_packs (payment_provider, provider_trade_no)
  WHERE provider_trade_no <> '' AND status IN ('active', 'exhausted', 'expired', 'refund_pending', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS idx_family_ai_packs_refund_idempotency_key
  ON family_ai_packs (refund_idempotency_key)
  WHERE refund_idempotency_key <> '';

CREATE INDEX IF NOT EXISTS idx_family_ai_packs_refund_pending
  ON family_ai_packs (refund_requested_at ASC)
  WHERE status = 'refund_pending';
