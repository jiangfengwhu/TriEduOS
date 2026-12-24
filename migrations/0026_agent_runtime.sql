-- Wave 2: Persistent Background Agent Runtime (waitUntil + D1 State Machine)
-- & High-Risk Write HITL Confirmation Guardrails + Audit Logs
PRAGMA foreign_keys = ON;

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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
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
  heartbeat_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  timeout_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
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
  expires_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  confirmed_at TEXT,
  executed_at TEXT,
  result_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_school_created
  ON agent_audit_logs(school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_actor_created
  ON agent_audit_logs(actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_run
  ON agent_audit_logs(run_id);

CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_action
  ON agent_audit_logs(pending_action_id);

-- 6. Safely rebuild notifications table to extend category CHECK constraint with 'agent'
CREATE TABLE notifications_new (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student', 'parent', 'admin')),
  category TEXT NOT NULL CHECK (category IN ('grade', 'assignment', 'announcement', 'attendance', 'message', 'agent')),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'urgent')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  target_view TEXT NOT NULL DEFAULT 'overview',
  target_entity_id TEXT,
  child_student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO notifications_new (
  id, school_id, user_id, role, category, severity, title, body,
  target_view, target_entity_id, child_student_id, is_read, read_at, created_at
)
SELECT
  id, school_id, user_id, role, category, severity, title, body,
  target_view, target_entity_id, child_student_id, is_read, read_at, created_at
FROM notifications;

DROP TABLE notifications;

ALTER TABLE notifications_new RENAME TO notifications;

CREATE INDEX IF NOT EXISTS idx_notifications_user_read_created
  ON notifications(user_id, is_read, created_at DESC);

-- 7. Extend notification_preferences with enable_agent_alerts (enabled by default for existing users)
ALTER TABLE notification_preferences
  ADD COLUMN enable_agent_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_agent_alerts IN (0, 1));
