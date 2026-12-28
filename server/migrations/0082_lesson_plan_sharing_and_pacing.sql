-- Lesson plan research sharing, cloning metadata, and unit teaching pacing (PostgreSQL 16)
-- Builds cleanly on 0081_school_billing_orders_and_family_packs.sql.
-- All columns are idempotent and provide safe defaults or nullable constraints for zero-downtime migration.

ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'class', 'school')),
  ADD COLUMN IF NOT EXISTS source_plan_id TEXT REFERENCES lesson_plans(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS scheduled_date DATE,
  ADD COLUMN IF NOT EXISTS pacing_week INTEGER
    CHECK (pacing_week IS NULL OR (pacing_week BETWEEN 1 AND 52)),
  ADD COLUMN IF NOT EXISTS pacing_status TEXT NOT NULL DEFAULT 'planned'
    CHECK (pacing_status IN ('planned', 'ready', 'taught'));

CREATE INDEX IF NOT EXISTS idx_lesson_plans_school_visibility
  ON lesson_plans(school_id, visibility, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_class_visibility
  ON lesson_plans(class_id, visibility, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_pacing
  ON lesson_plans(school_id, class_id, textbook_id, chapter_id, scheduled_date)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lesson_plans_source_plan
  ON lesson_plans(source_plan_id)
  WHERE source_plan_id IS NOT NULL;
