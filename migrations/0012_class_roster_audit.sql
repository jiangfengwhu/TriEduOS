-- TriEduOS Loop 7: Class Roster & Invite Code Audit Logs
-- Tracks student removal, CSV batch imports, and invite code configuration updates.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS class_roster_audit_logs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('student_removed', 'batch_imported', 'invite_updated')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_class_roster_audit_class
  ON class_roster_audit_logs (class_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_class_roster_audit_school
  ON class_roster_audit_logs (school_id, created_at DESC);
