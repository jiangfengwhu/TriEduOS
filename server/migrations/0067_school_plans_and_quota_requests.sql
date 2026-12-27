-- 0067_school_plans_and_quota_requests.sql
-- Wave 57A：轻量学校套餐档案与成员 AI 配额扩容申请闭环表结构（PostgreSQL 16）。

-- 1. 轻量学校套餐与容量配置表（未配置的存量学校在服务层自动回退为默认试用套餐视图）
CREATE TABLE IF NOT EXISTS school_plans (
  school_id TEXT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL DEFAULT 'trial' CHECK (plan_code IN ('free', 'trial', 'campus_standard', 'campus_pro')),
  plan_name TEXT NOT NULL DEFAULT '校园试用版',
  max_seats INTEGER NOT NULL DEFAULT 200 CHECK (max_seats >= 1),
  default_daily_token_limit BIGINT NOT NULL DEFAULT 500000 CHECK (default_daily_token_limit >= 0),
  trial_ends_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('active', 'trialing', 'expired', 'suspended')),
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_plans_status
  ON school_plans (status, updated_at DESC);

-- 2. 校内成员 AI 配额扩容申请表
CREATE TABLE IF NOT EXISTS quota_expansion_requests (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_name TEXT NOT NULL DEFAULT '',
  requester_role TEXT NOT NULL CHECK (requester_role IN ('teacher', 'student', 'parent', 'admin')),
  target_role TEXT NOT NULL DEFAULT '*' CHECK (target_role IN ('*', 'teacher', 'student', 'parent', 'admin')),
  current_daily_limit BIGINT NOT NULL DEFAULT 0 CHECK (current_daily_limit >= 0),
  requested_extra_tokens BIGINT NOT NULL DEFAULT 100000 CHECK (requested_extra_tokens >= 0),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  request_day DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  approved_daily_limit BIGINT CHECK (approved_daily_limit IS NULL OR approved_daily_limit >= 0),
  reviewer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewer_note TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quota_expansion_requests_school_status_created
  ON quota_expansion_requests (school_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_quota_expansion_requests_requester_day
  ON quota_expansion_requests (school_id, requester_id, request_day DESC);

-- 同一用户在同一 UTC 自然日内最多保留 1 条处于 pending 状态的扩容申请（防刷与幂等护栏）
CREATE UNIQUE INDEX IF NOT EXISTS idx_quota_expansion_requests_one_pending_per_day
  ON quota_expansion_requests (school_id, requester_id, request_day)
  WHERE status = 'pending';
