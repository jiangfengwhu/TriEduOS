-- TriEduOS Loop 7 (PostgreSQL 16): Submission Revision State Machine (returned status + revision tracking)
-- Uses native PostgreSQL ALTER TABLE constraint & column updates without dropping submissions (preserving incoming FKs).

ALTER TABLE submissions
  DROP CONSTRAINT IF EXISTS chk_submissions_status;

ALTER TABLE submissions
  ADD CONSTRAINT chk_submissions_status
  CHECK (status IN ('pending', 'submitted', 'graded', 'late', 'returned'));

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS return_reason TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS revision_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_user_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_status ON submissions(assignment_id, status);
