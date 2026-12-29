-- 0090_billing_lifecycle_and_gateways.sql
-- 全周期订阅折算、期末预约降级/取消续费、订单作废与退款闭环、托管收银台与幂等索引（PostgreSQL 16）。

-- 1. 扩展 school_plans：期末取消续费与预约变更目标方案字段
ALTER TABLE school_plans
  ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS scheduled_plan_tier TEXT
    CHECK (scheduled_plan_tier IS NULL OR scheduled_plan_tier IN ('free', 'trial', 'campus_standard', 'campus_pro')),
  ADD COLUMN IF NOT EXISTS scheduled_seat_limit INTEGER
    CHECK (scheduled_seat_limit IS NULL OR scheduled_seat_limit >= 1),
  ADD COLUMN IF NOT EXISTS scheduled_billing_cycle TEXT
    CHECK (scheduled_billing_cycle IS NULL OR scheduled_billing_cycle IN ('monthly', 'annual')),
  ADD COLUMN IF NOT EXISTS scheduled_change_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_change_requested_by TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_school_plans_period_end_scheduled
  ON school_plans (current_period_end)
  WHERE status = 'active' AND (cancel_at_period_end = TRUE OR scheduled_plan_tier IS NOT NULL);

-- 2. 扩展 school_billing_orders：按日折算残值、订单取消、原路退款与托管收银台字段
ALTER TABLE school_billing_orders
  ADD COLUMN IF NOT EXISTS proration_credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (proration_credit_cents >= 0),
  ADD COLUMN IF NOT EXISTS proration_remaining_days INTEGER NOT NULL DEFAULT 0 CHECK (proration_remaining_days >= 0),
  ADD COLUMN IF NOT EXISTS proration_detail_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS refund_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount_cents >= 0),
  ADD COLUMN IF NOT EXISTS refund_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS checkout_url TEXT NOT NULL DEFAULT '';

-- 渠道流水号与退款流水号幂等唯一索引（防止并发 Webhook 重复激活或重复退款）
CREATE UNIQUE INDEX IF NOT EXISTS idx_school_billing_orders_provider_trade_no
  ON school_billing_orders (payment_provider, provider_trade_no)
  WHERE provider_trade_no <> '' AND status IN ('paid', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS idx_school_billing_orders_gateway_refund_id
  ON school_billing_orders (payment_provider, gateway_refund_id)
  WHERE gateway_refund_id <> '';

-- 3. 扩展 family_ai_packs：原路退款、托管收银台与幂等索引
ALTER TABLE family_ai_packs
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS checkout_url TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_family_ai_packs_provider_trade_no
  ON family_ai_packs (payment_provider, provider_trade_no)
  WHERE provider_trade_no <> '' AND status IN ('active', 'exhausted', 'expired', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS idx_family_ai_packs_gateway_refund_id
  ON family_ai_packs (payment_provider, gateway_refund_id)
  WHERE gateway_refund_id <> '';
