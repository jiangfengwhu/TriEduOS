-- 0073_voice_feedback_and_audio_support.sql
-- Adds optional teacher voice feedback audio metadata columns to submissions
-- with idempotent constraints and a partial index for fast storage RBAC lookups.

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS voice_feedback_key TEXT,
  ADD COLUMN IF NOT EXISTS voice_feedback_mime TEXT,
  ADD COLUMN IF NOT EXISTS voice_feedback_duration_sec INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_submissions_voice_feedback_duration'
      AND conrelid = 'submissions'::regclass
  ) THEN
    ALTER TABLE submissions
      ADD CONSTRAINT chk_submissions_voice_feedback_duration
      CHECK (
        voice_feedback_duration_sec IS NULL
        OR (voice_feedback_duration_sec >= 0 AND voice_feedback_duration_sec <= 180)
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_submissions_voice_feedback_key
  ON submissions (voice_feedback_key)
  WHERE voice_feedback_key IS NOT NULL;
