-- Wave 33: Quiz Anti-Cheat Policy, Delayed Answer Release, Multi-Select Partial Credit, Bulk Regrade & Cloud Draft Sync

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS answer_release_policy TEXT NOT NULL DEFAULT 'immediate'
    CHECK (answer_release_policy IN ('immediate', 'after_due', 'manual'));

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS answers_released_at TIMESTAMPTZ;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS time_limit_grace_seconds INTEGER NOT NULL DEFAULT 30
    CHECK (time_limit_grace_seconds >= 0 AND time_limit_grace_seconds <= 600);

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS multi_select_scoring TEXT NOT NULL DEFAULT 'all_or_nothing'
    CHECK (multi_select_scoring IN ('all_or_nothing', 'half_for_partial', 'proportional'));

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS draft_answers_json TEXT;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS draft_updated_at TIMESTAMPTZ;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS timed_out BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS time_limit_exceeded_seconds INTEGER NOT NULL DEFAULT 0;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS timeout_reason TEXT;
