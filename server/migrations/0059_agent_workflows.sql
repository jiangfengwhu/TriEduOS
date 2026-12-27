-- Scheduled Agent Workflows & Preset Templates
-- Adds persistent scheduled workflow definitions and idempotent execution history
-- with multi-instance deduplication via UNIQUE(workflow_id, scheduled_for).

CREATE TABLE IF NOT EXISTS agent_workflows (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'parent', 'admin')),
  student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  template_type TEXT NOT NULL CHECK (
    template_type IN (
      'teacher_daily_missing_homework',
      'teacher_weekly_weakness_brief',
      'parent_weekly_growth_brief'
    )
  ),
  cron_expr TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  custom_prompt TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_run_status TEXT CHECK (
    last_run_status IS NULL OR last_run_status IN (
      'queued',
      'running',
      'awaiting_confirmation',
      'completed',
      'failed',
      'skipped_quota',
      'skipped_concurrency',
      'cancelled',
      'timed_out'
    )
  ),
  last_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  last_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
  last_error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_workflows_due
  ON agent_workflows(enabled, next_run_at)
  WHERE enabled = TRUE AND next_run_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_workflows_owner
  ON agent_workflows(school_id, user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_workflows_owner_student
  ON agent_workflows(school_id, user_id, student_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES agent_workflows(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scheduled_for TIMESTAMPTZ NOT NULL,
  trigger_type TEXT NOT NULL DEFAULT 'scheduled' CHECK (trigger_type IN ('scheduled', 'manual')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN (
      'queued',
      'running',
      'awaiting_confirmation',
      'completed',
      'failed',
      'skipped_quota',
      'skipped_concurrency',
      'cancelled',
      'timed_out'
    )
  ),
  session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
  run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_workflow_runs_idempotent
  ON agent_workflow_runs(workflow_id, scheduled_for);

CREATE INDEX IF NOT EXISTS idx_agent_workflow_runs_workflow_created
  ON agent_workflow_runs(workflow_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_workflow_runs_run_id
  ON agent_workflow_runs(run_id)
  WHERE run_id IS NOT NULL;
