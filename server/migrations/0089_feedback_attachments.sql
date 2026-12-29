-- 0089_feedback_attachments.sql
-- PostgreSQL 16 migration:
-- 1. Extend user_feedback_tickets with denormalized attachments_json summary
-- 2. Add user_feedback_attachments metadata table strictly scoped by school_id and user_id

ALTER TABLE user_feedback_tickets
  ADD COLUMN IF NOT EXISTS attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS user_feedback_attachments (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  feedback_id TEXT REFERENCES user_feedback_tickets(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_attachments_school_user_created
  ON user_feedback_attachments (school_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_feedback_attachments_feedback
  ON user_feedback_attachments (feedback_id)
  WHERE feedback_id IS NOT NULL;
