-- 0049: Expand student_mistakes.source_type for unified auto-ingest pipeline and add dedupe indexes.
-- Forward-only, idempotent PostgreSQL 16 migration.

ALTER TABLE student_mistakes
  DROP CONSTRAINT IF EXISTS student_mistakes_source_type_check;

ALTER TABLE student_mistakes
  ADD CONSTRAINT student_mistakes_source_type_check
  CHECK (source_type IN ('manual', 'submission', 'oer', 'practice'));

CREATE INDEX IF NOT EXISTS idx_student_mistakes_submission_dedupe
  ON student_mistakes (student_user_id, submission_id, md5(question_text))
  WHERE submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_student_mistakes_source_dedupe
  ON student_mistakes (student_user_id, source_type, md5(question_text));
