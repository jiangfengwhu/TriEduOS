-- 0095_corporate_po_finance_review.sql
-- 引入平台财务审核角色（platform_finance）与对公采购单职责分离、回单驳回闭环及银行流水核验追踪（PostgreSQL 16，幂等可重放）。

-- 1. 扩展 users.role 与 role_profiles.role CHECK 约束，允许独立平台财务角色 'platform_finance'
ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('teacher', 'student', 'parent', 'admin', 'platform_finance'));

ALTER TABLE role_profiles
  DROP CONSTRAINT IF EXISTS role_profiles_role_check;

ALTER TABLE role_profiles
  ADD CONSTRAINT role_profiles_role_check
  CHECK (role IN ('teacher', 'student', 'parent', 'admin', 'platform_finance'));

-- 2. 扩展 school_billing_orders.status CHECK 约束，新增 'proof_rejected'（回单已驳回，待学校管理员重新提交）
ALTER TABLE school_billing_orders
  DROP CONSTRAINT IF EXISTS school_billing_orders_status_check;

ALTER TABLE school_billing_orders
  ADD CONSTRAINT school_billing_orders_status_check
  CHECK (status IN ('pending_payment', 'quote_issued', 'proof_submitted', 'proof_rejected', 'paid', 'cancelled', 'refunded'));

-- 3. 扩展 school_billing_orders：回单提交人追踪、平台财务审核人/时间/核验银行入账流水号、回单驳回原因与历史
ALTER TABLE school_billing_orders
  ADD COLUMN IF NOT EXISTS proof_submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS proof_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS finance_reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS finance_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bank_transaction_no TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS proof_rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS proof_rejected_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS proof_rejection_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS proof_rejection_history_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 4. 平台财务跨校对公采购单审核队列索引
CREATE INDEX IF NOT EXISTS idx_school_billing_orders_corporate_review
  ON school_billing_orders (payment_method, status, created_at DESC)
  WHERE payment_method = 'corporate_po';
