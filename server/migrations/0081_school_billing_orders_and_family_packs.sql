-- 0081_school_billing_orders_and_family_packs.sql
-- 校园账单结账开票、套餐周期计费字段、发票抬头/凭证中心与家庭 AI 加量包表结构（PostgreSQL 16）。

-- 1. 扩展 school_plans 计费周期、生效周期与单价字段（向后兼容存量记录）
ALTER TABLE school_plans
  ADD COLUMN IF NOT EXISTS billing_cycle TEXT NOT NULL DEFAULT 'monthly'
    CHECK (billing_cycle IN ('monthly', 'annual')),
  ADD COLUMN IF NOT EXISTS current_period_start TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'CNY';

-- 2. 学校账单订单表（覆盖自助在线结账与对公采购单双轨流程，严格按 school_id 多租户隔离）
CREATE TABLE IF NOT EXISTS school_billing_orders (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  order_no TEXT NOT NULL UNIQUE,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('free', 'trial', 'campus_standard', 'campus_pro')),
  plan_name TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'annual')),
  seat_count INTEGER NOT NULL CHECK (seat_count >= 1),
  daily_token_limit BIGINT NOT NULL DEFAULT 0 CHECK (daily_token_limit >= 0),
  unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  payment_method TEXT NOT NULL CHECK (payment_method IN ('online', 'corporate_po')),
  payment_provider TEXT NOT NULL DEFAULT 'mock_gateway',
  provider_trade_no TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'quote_issued', 'proof_submitted', 'paid', 'cancelled', 'refunded')),
  quote_no TEXT NOT NULL DEFAULT '',
  payment_proof_ref TEXT NOT NULL DEFAULT '',
  payment_proof_note TEXT NOT NULL DEFAULT '',
  buyer_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  buyer_name TEXT NOT NULL DEFAULT '',
  confirmed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  paid_at TIMESTAMPTZ,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_billing_orders_school_created
  ON school_billing_orders (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_school_billing_orders_school_status
  ON school_billing_orders (school_id, status, created_at DESC);

-- 3. 学校发票抬头配置表（每校唯一配置，严格按 school_id 隔离）
CREATE TABLE IF NOT EXISTS school_invoice_profiles (
  school_id TEXT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  invoice_type TEXT NOT NULL DEFAULT 'vat_normal' CHECK (invoice_type IN ('vat_normal', 'vat_special', 'electronic_receipt')),
  bank_name TEXT NOT NULL DEFAULT '',
  bank_account TEXT NOT NULL DEFAULT '',
  address_phone TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 学校账单凭证/报价单/开票记录表
CREATE TABLE IF NOT EXISTS school_billing_vouchers (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES school_billing_orders(id) ON DELETE CASCADE,
  voucher_no TEXT NOT NULL UNIQUE,
  voucher_type TEXT NOT NULL CHECK (voucher_type IN ('receipt', 'invoice', 'quote')),
  invoice_title TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_billing_vouchers_school_order
  ON school_billing_vouchers (school_id, order_id, created_at DESC);

-- 5. 家庭 AI 加量包表（仅允许家长账号购买，按 school_id 隔离并支持关联同校绑定学生）
CREATE TABLE IF NOT EXISTS family_ai_packs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  order_no TEXT NOT NULL UNIQUE,
  pack_code TEXT NOT NULL CHECK (pack_code IN ('family_boost_200k', 'family_boost_600k', 'family_term_2m')),
  pack_name TEXT NOT NULL,
  total_tokens BIGINT NOT NULL CHECK (total_tokens > 0),
  used_tokens BIGINT NOT NULL DEFAULT 0 CHECK (used_tokens >= 0),
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  payment_provider TEXT NOT NULL DEFAULT 'mock_gateway',
  provider_trade_no TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'exhausted', 'expired', 'refunded')),
  paid_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_family_ai_packs_school_parent_status
  ON family_ai_packs (school_id, parent_user_id, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_family_ai_packs_school_student_status
  ON family_ai_packs (school_id, student_user_id, status, expires_at DESC);
