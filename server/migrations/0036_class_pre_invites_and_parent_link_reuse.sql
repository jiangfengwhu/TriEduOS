-- TriEduOS Wave 15 Track 15-A: Class Student Pre-Invites & Multi-Guardian Parent Link Code Reuse
-- Builds cleanly on 0035_school_ai_settings.sql (PostgreSQL 16)

CREATE TABLE IF NOT EXISTS class_student_pre_invites (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'revoked')),
  redeemed_by_student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  redeemed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, email)
);

CREATE INDEX IF NOT EXISTS idx_class_pre_invites_email_status
  ON class_student_pre_invites(email, status);

CREATE INDEX IF NOT EXISTS idx_class_pre_invites_class_status
  ON class_student_pre_invites(class_id, status, created_at DESC);

ALTER TABLE parent_link_codes
  ADD COLUMN IF NOT EXISTS max_uses INTEGER NOT NULL DEFAULT 1;

ALTER TABLE parent_link_codes
  ADD COLUMN IF NOT EXISTS use_count INTEGER NOT NULL DEFAULT 0;

UPDATE parent_link_codes
SET use_count = 1
WHERE is_used = 1 AND use_count = 0;

CREATE INDEX IF NOT EXISTS idx_parent_link_codes_student_active
  ON parent_link_codes(student_user_id, is_used, expires_at DESC);
