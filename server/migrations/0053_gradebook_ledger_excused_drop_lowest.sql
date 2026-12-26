-- 0053: Gradebook full-featured ledger (excused status, offline direct entry metadata, and drop-lowest rules)
-- Idempotent PostgreSQL 16 migration.

ALTER TABLE submissions
  DROP CONSTRAINT IF EXISTS submissions_status_check;

ALTER TABLE submissions
  ADD CONSTRAINT submissions_status_check
  CHECK (status IN ('pending', 'submitted', 'graded', 'late', 'returned', 'excused'));

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS is_offline_entry BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS grade_note TEXT;

ALTER TABLE class_gradebook_weights
  ADD COLUMN IF NOT EXISTS drop_lowest_rules_json TEXT NOT NULL DEFAULT '{}';
