-- 0101: Dual-session guardrail attribution (agent_session_id) & substitute handover bidirectional closure

-- 1. Link student general AI assistant (agent_sessions) guardrail events without breaking student_tutor_sessions FK
ALTER TABLE ai_guardrail_events
  ADD COLUMN IF NOT EXISTS agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ai_guardrail_events_agent_session
  ON ai_guardrail_events(agent_session_id, created_at DESC)
  WHERE agent_session_id IS NOT NULL;

-- 2. Substitute handover acceptance workflow & post-class feedback columns on timetable_date_overrides
ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS handover_status TEXT NOT NULL DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_timetable_date_overrides_handover_status'
  ) THEN
    ALTER TABLE timetable_date_overrides
      ADD CONSTRAINT chk_timetable_date_overrides_handover_status
      CHECK (handover_status IN ('pending', 'accepted', 'declined'));
  END IF;
END $$;

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS handover_responded_at TIMESTAMPTZ;

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS post_class_progress TEXT NOT NULL DEFAULT '';

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS post_class_homework TEXT NOT NULL DEFAULT '';

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS post_class_notes TEXT NOT NULL DEFAULT '';

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS feedback_submitted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_timetable_overrides_handover_status
  ON timetable_date_overrides (school_id, teacher_user_id, handover_status, override_date DESC)
  WHERE override_type = 'substitute';
