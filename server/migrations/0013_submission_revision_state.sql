-- TriEduOS Loop 7: Submission Revision State Machine (returned status + revision tracking)
-- PostgreSQL 16 migration: updates CHECK constraint and adds revision tracking columns in-place.

ALTER TABLE submissions
  DROP CONSTRAINT IF EXISTS submissions_status_check;

ALTER TABLE submissions
  ADD CONSTRAINT submissions_status_check
  CHECK (status IN ('pending', 'submitted', 'graded', 'late', 'returned'));

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS return_reason TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS revision_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_user_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_status ON submissions(assignment_id, status);
