-- 0080_paper_scan_multipage_and_photo_annotations.sql
-- Adds multi-page attachment persistence (attachment_keys_json) and teacher red-pen
-- photo annotation fields (annotated_attachment_key, annotations_json) to submissions,
-- plus multi-page snapshot support and paper_scan_overwrite trigger_event on submission_versions.
-- Strictly idempotent PostgreSQL 16 migration.

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS attachment_keys_json TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS annotated_attachment_key TEXT,
  ADD COLUMN IF NOT EXISTS annotations_json TEXT;

UPDATE submissions
SET attachment_keys_json = jsonb_build_array(attachment_key)::text
WHERE attachment_key IS NOT NULL
  AND BTRIM(attachment_key) <> ''
  AND (attachment_keys_json IS NULL OR BTRIM(attachment_keys_json) = '' OR BTRIM(attachment_keys_json) = '[]');

CREATE INDEX IF NOT EXISTS idx_submissions_annotated_attachment_key
  ON submissions (annotated_attachment_key)
  WHERE annotated_attachment_key IS NOT NULL;

ALTER TABLE submission_versions
  ADD COLUMN IF NOT EXISTS attachment_keys_json TEXT NOT NULL DEFAULT '[]';

UPDATE submission_versions
SET attachment_keys_json = jsonb_build_array(attachment_key)::text
WHERE attachment_key IS NOT NULL
  AND BTRIM(attachment_key) <> ''
  AND (attachment_keys_json IS NULL OR BTRIM(attachment_keys_json) = '' OR BTRIM(attachment_keys_json) = '[]');

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'submission_versions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%trigger_event%'
      AND conname <> 'chk_submission_versions_trigger_event'
  LOOP
    EXECUTE format('ALTER TABLE submission_versions DROP CONSTRAINT IF EXISTS %I', c.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_submission_versions_trigger_event'
      AND conrelid = 'submission_versions'::regclass
  ) THEN
    ALTER TABLE submission_versions
      ADD CONSTRAINT chk_submission_versions_trigger_event
      CHECK (
        trigger_event IN ('submit', 'resubmit', 'return', 'regrade_snapshot', 'paper_scan_overwrite')
      );
  END IF;
END
$$;
