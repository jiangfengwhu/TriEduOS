-- Wave 20 Track 20-B: Independent Class Collaborators Table & Class Lifecycle Governance (PostgreSQL 16)
-- Adds class_teachers collaboration table, grades_classes archive/promotion columns,
-- query indexes, and backward-compatible homeroom teacher backfill.

CREATE TABLE IF NOT EXISTS class_teachers (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'subject_teacher' CHECK (role IN ('homeroom', 'subject_teacher', 'assistant')),
  subject_label TEXT NOT NULL DEFAULT '',
  added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, teacher_user_id)
);

CREATE INDEX IF NOT EXISTS idx_class_teachers_teacher
  ON class_teachers(teacher_user_id, class_id);

CREATE INDEX IF NOT EXISTS idx_class_teachers_class_role
  ON class_teachers(class_id, role);

ALTER TABLE grades_classes
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS promoted_from_class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_grades_classes_school_archived
  ON grades_classes(school_id, archived_at, created_at DESC);

-- Backfill existing homeroom teachers into class_teachers without disrupting legacy rows.
INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by, created_at)
SELECT
  'ct_' || SUBSTR(MD5(gc.id || ':' || gc.homeroom_teacher_id), 1, 16),
  gc.id,
  gc.homeroom_teacher_id,
  'homeroom',
  COALESCE(gc.subject, ''),
  gc.homeroom_teacher_id,
  gc.created_at
FROM grades_classes gc
JOIN users u ON u.id = gc.homeroom_teacher_id
WHERE gc.homeroom_teacher_id IS NOT NULL
  AND gc.homeroom_teacher_id <> ''
ON CONFLICT (class_id, teacher_user_id) DO NOTHING;
