-- 0048: AI Guardrail Audit Events for Home-School Read-Only Tutor Review & Crisis Alerts

CREATE TABLE IF NOT EXISTS ai_guardrail_events (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES student_tutor_sessions(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN (
    'self_harm_crisis',
    'bullying_crisis',
    'minor_harmful_content',
    'prompt_injection',
    'socratic_answer_leak',
    'role_spoof',
    'client_system_stripped'
  )),
  rule_hit TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  redacted_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
  acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_student_created
  ON ai_guardrail_events(student_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_school_status_created
  ON ai_guardrail_events(school_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_session
  ON ai_guardrail_events(session_id, created_at DESC)
  WHERE session_id IS NOT NULL;
