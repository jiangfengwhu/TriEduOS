-- 0086_calendar_forms_and_scheduled_announcements.sql
-- PostgreSQL 16 migration:
-- 1. Scheduled announcements (scheduled_publish_at, scheduled_notified_at)
-- 2. Structured home-school collection forms, polls & e-signature confirmations

ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS scheduled_publish_at TIMESTAMPTZ;

ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS scheduled_notified_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_announcements_scheduled_publish_due
  ON announcements (scheduled_publish_at)
  WHERE deleted_at IS NULL
    AND scheduled_publish_at IS NOT NULL
    AND scheduled_notified_at IS NULL;

CREATE TABLE IF NOT EXISTS announcement_forms (
  id TEXT PRIMARY KEY,
  announcement_id TEXT NOT NULL UNIQUE REFERENCES announcements(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  form_type TEXT NOT NULL DEFAULT 'collection' CHECK (form_type IN ('collection', 'poll', 'signoff')),
  title_zh TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '',
  fields_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  require_signature BOOLEAN NOT NULL DEFAULT FALSE,
  allow_edit_before_deadline BOOLEAN NOT NULL DEFAULT TRUE,
  deadline_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_announcement_forms_school
  ON announcement_forms (school_id, created_at DESC);

CREATE TABLE IF NOT EXISTS announcement_form_submissions (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES announcement_forms(id) ON DELETE CASCADE,
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  respondent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  respondent_role TEXT NOT NULL CHECK (respondent_role IN ('parent', 'student', 'teacher', 'admin')),
  student_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  answers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  signature_text TEXT NOT NULL DEFAULT '',
  signed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (form_id, respondent_user_id)
);

CREATE INDEX IF NOT EXISTS idx_ann_form_sub_form_submitted
  ON announcement_form_submissions (form_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_ann_form_sub_announcement
  ON announcement_form_submissions (announcement_id);

CREATE INDEX IF NOT EXISTS idx_ann_form_sub_respondent
  ON announcement_form_submissions (respondent_user_id, announcement_id);
