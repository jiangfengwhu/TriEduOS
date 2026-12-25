-- 0031_ai_metering_and_quotas.sql
-- Incremental, backward-compatible schema extensions for full-path AI metering,
-- Agent run token/latency accounting, and multi-tenant PostgreSQL quota governance.

-- 1. Extend ai_usage_logs with school, role, endpoint, key_source, TTFT, estimation, error, and agent run dimensions.
ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS school_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student',
  ADD COLUMN IF NOT EXISTS endpoint TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS key_source TEXT NOT NULL DEFAULT 'platform',
  ADD COLUMN IF NOT EXISTS ttft_ms INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS error_code TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS agent_run_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_usage_school_created
  ON ai_usage_logs (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_school_endpoint_created
  ON ai_usage_logs (school_id, endpoint, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_school_user_created
  ON ai_usage_logs (school_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_school_key_source_created
  ON ai_usage_logs (school_id, key_source, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_agent_run
  ON ai_usage_logs (agent_run_id)
  WHERE agent_run_id IS NOT NULL;

-- 2. Extend agent_runs with aggregated token, latency, TTFT, and LLM call count metrics.
ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS prompt_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS completion_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ttft_ms INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS latency_ms INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS llm_calls_count INTEGER NOT NULL DEFAULT 0;

-- 3. School / role quota policies (role = '*' acts as the school-wide default policy).
CREATE TABLE IF NOT EXISTS ai_quota_policies (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '*' CHECK (role IN ('*', 'teacher', 'student', 'parent', 'admin')),
  daily_token_limit BIGINT NOT NULL DEFAULT 500000 CHECK (daily_token_limit >= 0),
  rpm_limit INTEGER NOT NULL DEFAULT 30 CHECK (rpm_limit >= 1),
  max_concurrent INTEGER NOT NULL DEFAULT 4 CHECK (max_concurrent >= 1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, role)
);

CREATE INDEX IF NOT EXISTS idx_ai_quota_policies_school
  ON ai_quota_policies (school_id, role);

-- 4. Atomic daily token & request accumulator supporting high-concurrency UPSERT.
CREATE TABLE IF NOT EXISTS ai_quota_daily_usage (
  usage_date DATE NOT NULL,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  platform_tokens BIGINT NOT NULL DEFAULT 0,
  byok_tokens BIGINT NOT NULL DEFAULT 0,
  request_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (usage_date, school_id, user_id, role)
);

CREATE INDEX IF NOT EXISTS idx_ai_quota_daily_school_date
  ON ai_quota_daily_usage (school_id, usage_date DESC);

CREATE INDEX IF NOT EXISTS idx_ai_quota_daily_school_role_date
  ON ai_quota_daily_usage (school_id, role, usage_date DESC);
