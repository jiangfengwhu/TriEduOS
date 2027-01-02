-- Per-student assignment due date overrides (differentiated assignment extensions)
-- Allows teachers to extend deadlines for individual students without splitting assignments
-- or altering the single-column gradebook structure.

CREATE TABLE IF NOT EXISTS assignment_due_overrides (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  extended_due_at TIMESTAMPTZ NOT NULL,
  waive_late_penalty BOOLEAN NOT NULL DEFAULT TRUE,
  reason TEXT NOT NULL DEFAULT '',
  granted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, student_user_id)
);

CREATE INDEX IF NOT EXISTS idx_assignment_due_overrides_assignment
  ON assignment_due_overrides(assignment_id);

CREATE INDEX IF NOT EXISTS idx_assignment_due_overrides_student
  ON assignment_due_overrides(student_user_id, assignment_id);
