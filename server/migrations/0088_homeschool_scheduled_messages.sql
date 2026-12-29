-- 0088_homeschool_scheduled_messages.sql
-- PostgreSQL 16 migration:
-- Add scheduled delivery support (scheduled_at, delivery_status, delivered_at, cancelled_at)
-- and dispatch/visibility indexes to home_school_messages.

ALTER TABLE home_school_messages
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ;

ALTER TABLE home_school_messages
  ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'sent'
    CHECK (delivery_status IN ('scheduled', 'sent', 'cancelled'));

ALTER TABLE home_school_messages
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

ALTER TABLE home_school_messages
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_home_school_messages_scheduled_due
  ON home_school_messages (scheduled_at ASC)
  WHERE delivery_status = 'scheduled' AND scheduled_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_home_school_messages_delivery_status
  ON home_school_messages (student_user_id, sender_user_id, recipient_user_id, delivery_status, created_at DESC);
