-- Wave 16: Class Study Groups, Assignment Targeting, Deadline/Late Policies & Auto-Reminder State

CREATE TABLE IF NOT EXISTS class_study_groups (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'custom' CHECK (tier IN ('foundation', 'standard', 'challenge', 'custom')),
  description TEXT NOT NULL DEFAULT '',
  student_ids_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_class_study_groups_school_class
  ON class_study_groups(school_id, class_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_class_study_groups_class_tier
  ON class_study_groups(class_id, tier);

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS target_student_ids_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS target_group_ids_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS late_policy TEXT NOT NULL DEFAULT 'allow'
    CHECK (late_policy IN ('allow', 'block', 'window', 'deduct'));

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS late_window_minutes INTEGER NOT NULL DEFAULT 0;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS late_deduct_percent INTEGER NOT NULL DEFAULT 0;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS auto_remind_before_minutes INTEGER;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS auto_reminded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_assignments_auto_remind_due
  ON assignments(due_at)
  WHERE status = 'published'
    AND auto_remind_before_minutes IS NOT NULL
    AND auto_reminded_at IS NULL;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS is_late BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS late_penalty_applied DOUBLE PRECISION NOT NULL DEFAULT 0;
