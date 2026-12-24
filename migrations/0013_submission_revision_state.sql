-- TriEduOS Loop 7: Submission Revision State Machine (returned status + revision tracking)
-- Rebuilds submissions table while preserving ALL existing columns from 0001, 0004, 0005, and 0010.

PRAGMA foreign_keys = OFF;

CREATE TABLE submissions_new (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL DEFAULT '',
  attachment_key TEXT,
  score REAL,
  feedback TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'graded', 'late', 'returned')),
  submitted_at TEXT,
  graded_at TEXT,
  ai_suggested_score REAL,
  ai_feedback_json TEXT,
  answers_json TEXT NOT NULL DEFAULT '[]',
  rubric_scores_json TEXT,
  returned_at TEXT,
  return_reason TEXT,
  revision_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(assignment_id, student_user_id)
);

INSERT INTO submissions_new (
  id,
  assignment_id,
  student_user_id,
  content,
  attachment_key,
  score,
  feedback,
  status,
  submitted_at,
  graded_at,
  ai_suggested_score,
  ai_feedback_json,
  answers_json,
  rubric_scores_json,
  returned_at,
  return_reason,
  revision_count
)
SELECT
  id,
  assignment_id,
  student_user_id,
  content,
  attachment_key,
  score,
  feedback,
  status,
  submitted_at,
  graded_at,
  ai_suggested_score,
  ai_feedback_json,
  answers_json,
  rubric_scores_json,
  NULL,
  NULL,
  0
FROM submissions;

DROP TABLE submissions;

ALTER TABLE submissions_new RENAME TO submissions;

CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_user_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_status ON submissions(assignment_id, status);

PRAGMA foreign_keys = ON;
