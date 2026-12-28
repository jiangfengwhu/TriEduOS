-- 0079_voice_feedback_transcripts.sql
-- Adds async voice feedback & home-school audio transcription columns and status
-- constraints to submissions and home_school_messages (PostgreSQL 16 idempotent).

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS voice_feedback_transcript TEXT,
  ADD COLUMN IF NOT EXISTS voice_feedback_transcript_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS voice_feedback_transcript_error TEXT,
  ADD COLUMN IF NOT EXISTS voice_feedback_transcribed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_submissions_voice_transcript_status'
      AND conrelid = 'submissions'::regclass
  ) THEN
    ALTER TABLE submissions
      ADD CONSTRAINT chk_submissions_voice_transcript_status
      CHECK (
        voice_feedback_transcript_status IN ('none', 'pending', 'completed', 'failed', 'skipped')
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_submissions_voice_transcript_status
  ON submissions (voice_feedback_transcript_status)
  WHERE voice_feedback_key IS NOT NULL;

ALTER TABLE home_school_messages
  ADD COLUMN IF NOT EXISTS audio_transcript TEXT,
  ADD COLUMN IF NOT EXISTS audio_transcript_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS audio_transcript_error TEXT,
  ADD COLUMN IF NOT EXISTS audio_transcribed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_home_school_messages_audio_transcript_status'
      AND conrelid = 'home_school_messages'::regclass
  ) THEN
    ALTER TABLE home_school_messages
      ADD CONSTRAINT chk_home_school_messages_audio_transcript_status
      CHECK (
        audio_transcript_status IN ('none', 'pending', 'completed', 'failed', 'skipped')
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_home_school_messages_audio_transcript_status
  ON home_school_messages (audio_transcript_status)
  WHERE attachment_key IS NOT NULL;
