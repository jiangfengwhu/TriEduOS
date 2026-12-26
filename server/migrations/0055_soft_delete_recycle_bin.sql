-- Migration 0055: Core teaching assets soft-delete columns & recycle bin indexes
-- Adds 30-day recoverable soft-delete support (deleted_at, deleted_by) to:
--   assignments, lesson_plans, announcements, textbook_documents
-- Strictly numbered sequentially after 0054_k12_unclaimed_roster_and_student_no.sql.

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE textbook_documents
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;

-- Partial indexes for active (non-deleted) queries to preserve hot-path performance
CREATE INDEX IF NOT EXISTS idx_assignments_active_class_due
  ON assignments (class_id, due_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_active_teacher
  ON lesson_plans (teacher_user_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_active_school
  ON lesson_plans (school_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_announcements_active_school_pub
  ON announcements (school_id, published_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_textbook_documents_active_school
  ON textbook_documents (school_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- Partial indexes for recycle bin listing and 30-day TTL purge
CREATE INDEX IF NOT EXISTS idx_assignments_deleted_at
  ON assignments (deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_deleted_at
  ON lesson_plans (school_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_announcements_deleted_at
  ON announcements (school_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_textbook_documents_deleted_at
  ON textbook_documents (school_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;
