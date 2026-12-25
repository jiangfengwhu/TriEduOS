-- TriEduOS Loop 8 Migration 0017: Mistake Notebook FSRS Spaced Repetition & Photo Capture
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- Combines student_mistakes FSRS state columns, photo image_key, and mistake_review_logs in one migration.

-- 1. Extend student_mistakes with photo attachment key and FSRS state fields
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS image_key TEXT;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_state INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_state IN (0, 1, 2, 3));
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_stability DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_difficulty DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_reps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_lapses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_scheduled_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_learning_steps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS fsrs_last_review_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_student_mistakes_due
  ON student_mistakes(student_user_id, due_at);

-- 2. Append-only FSRS Review Audit Logs (mistake_review_logs)
CREATE TABLE IF NOT EXISTS mistake_review_logs (
  id TEXT PRIMARY KEY,
  mistake_id TEXT NOT NULL REFERENCES student_mistakes(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
  state_before INTEGER NOT NULL DEFAULT 0,
  state_after INTEGER NOT NULL DEFAULT 0,
  stability_after DOUBLE PRECISION NOT NULL DEFAULT 0,
  difficulty_after DOUBLE PRECISION NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  due_after TIMESTAMPTZ NOT NULL,
  elapsed_ms INTEGER,
  source TEXT NOT NULL DEFAULT 'flashcard' CHECK (source IN ('flashcard', 'practice')),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mistake_review_logs_student
  ON mistake_review_logs(student_user_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_mistake_review_logs_mistake
  ON mistake_review_logs(mistake_id, reviewed_at DESC);
