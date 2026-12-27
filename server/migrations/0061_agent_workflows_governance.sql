-- Scheduled Agent Workflows Governance: consecutive failure circuit breaker,
-- auto-disable metadata, and cross-school fair scheduling / quota indexes.

ALTER TABLE agent_workflows
  ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS disabled_reason TEXT,
  ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_agent_workflows_school_enabled
  ON agent_workflows(school_id, enabled)
  WHERE enabled = TRUE;

CREATE INDEX IF NOT EXISTS idx_agent_workflows_due_school_fair
  ON agent_workflows(school_id, next_run_at, id)
  WHERE enabled = TRUE AND next_run_at IS NOT NULL;
