-- TriEduOS Loop 7: Scheduled Assignment Publishing (publish_at)
-- Zero-polling visibility gating for scheduled assignments.

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS publish_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_assignments_class_status_publish
  ON assignments (class_id, status, publish_at);
