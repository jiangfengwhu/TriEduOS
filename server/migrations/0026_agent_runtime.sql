-- Wave 2: Persistent Background Agent Runtime (waitUntil + D1 State Machine)
-- & High-Risk Write HITL Confirmation Guardrails + Audit Logs
-- 1. Agent Sessions (unified cross-role persistent sessions with optional parent child isolation)
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student', 'parent', 'admin')),
  student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  last_run_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_user_updated
  ON agent_sessions(school_id, user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_user_student
  ON agent_sessions(user_id, student_id, updated_at DESC);

-- 2. Agent Runs (background execution state machine)
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student', 'parent', 'admin')),
  student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'awaiting_confirmation', 'completed', 'failed', 'cancelled', 'timed_out')
  ),
  provider TEXT,
  model TEXT,
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  input_message TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',
  final_output TEXT NOT NULL DEFAULT '',
  result_cards_json TEXT NOT NULL DEFAULT '[]',
  error_code TEXT,
  error_message TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  timeout_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_session_created
  ON agent_runs(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_runs_user_status
  ON agent_runs(school_id, user_id, status, updated_at DESC);

-- 3. Agent Run Steps (append-only monotonic event log for afterSeq cursor recovery & SSE replay)
CREATE TABLE IF NOT EXISTS agent_run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  step_type TEXT NOT NULL CHECK (
    step_type IN (
      'plan',
      'tool_call',
      'tool_result',
      'assistant_delta',
      'assistant_message',
      'result_card',
      'confirmation_required',
      'action_confirmed',
      'action_cancelled',
      'status_change',
      'error'
    )
  ),
  title TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_run_steps_run_seq
  ON agent_run_steps(run_id, seq);

-- 4. Agent Pending Actions (server-side HITL confirmation & single-consumption idempotency lock)
CREATE TABLE IF NOT EXISTS agent_pending_actions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  step_seq INTEGER NOT NULL DEFAULT 0,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('teacher', 'student', 'parent', 'admin')),
  tool_name TEXT NOT NULL,
  tool_call_id TEXT NOT NULL DEFAULT '',
  risk_level TEXT NOT NULL CHECK (risk_level IN ('read', 'write', 'high_risk')),
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  impact_summary TEXT NOT NULL DEFAULT '',
  params_snapshot_json TEXT NOT NULL DEFAULT '{}',
  editable_fields_json TEXT NOT NULL DEFAULT '[]',
  edited_params_json TEXT,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'confirmed', 'executing', 'executed', 'rejected', 'expired', 'failed')
  ),
  expires_at TIMESTAMPTZ NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  result_json TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_pending_actions_actor_status_exp
  ON agent_pending_actions(actor_user_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_agent_pending_actions_run_status
  ON agent_pending_actions(run_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_pending_actions_idempotency
  ON agent_pending_actions(idempotency_key);

-- 5. Agent Audit Logs (full-lifecycle traceability for tool calls, confirmations, rejections, expirations & failures)
CREATE TABLE IF NOT EXISTS agent_audit_logs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('teacher', 'student', 'parent', 'admin')),
  session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
  run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  pending_action_id TEXT REFERENCES agent_pending_actions(id) ON DELETE SET NULL,
  tool_name TEXT NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('read', 'write', 'high_risk')),
  decision TEXT NOT NULL CHECK (
    decision IN (
      'auto_executed',
      'pending_created',
      'confirmed',
      'rejected',
      'expired',
      'validation_failed',
      'execution_failed'
    )
  ),
  params_before_json TEXT NOT NULL DEFAULT '{}',
  params_after_json TEXT,
  outcome_status TEXT NOT NULL CHECK (outcome_status IN ('ok', 'pending', 'rejected', 'expired', 'error')),
  error_code TEXT,
  error_message TEXT,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_school_created
  ON agent_audit_logs(school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_actor_created
  ON agent_audit_logs(actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_run
  ON agent_audit_logs(run_id);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_action
  ON agent_audit_logs(pending_action_id);

-- 6. Extend notifications category CHECK constraint with 'agent' natively in PostgreSQL
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS chk_notifications_category;

ALTER TABLE notifications
  ADD CONSTRAINT chk_notifications_category
  CHECK (category IN ('grade', 'assignment', 'announcement', 'attendance', 'message', 'agent'));

CREATE INDEX IF NOT EXISTS idx_notifications_user_read_created
  ON notifications(user_id, is_read, created_at DESC);

-- 7. Extend notification_preferences with enable_agent_alerts (enabled by default for existing users)
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS enable_agent_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_agent_alerts IN (0, 1));

DROP TRIGGER IF EXISTS trg_agent_sessions_updated_at ON agent_sessions;
CREATE TRIGGER trg_agent_sessions_updated_at
  BEFORE UPDATE ON agent_sessions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_agent_runs_updated_at ON agent_runs;
CREATE TRIGGER trg_agent_runs_updated_at
  BEFORE UPDATE ON agent_runs
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_agent_pending_actions_updated_at ON agent_pending_actions;
CREATE TRIGGER trg_agent_pending_actions_updated_at
  BEFORE UPDATE ON agent_pending_actions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
