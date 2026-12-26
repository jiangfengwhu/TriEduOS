-- 0039: Period-level attendance, temporary timetable date overrides, and persistent classroom behavior points

-- 1. Extend attendance_records with timetable_slot_id and period_label (backward compatible with '' for full-day records)
ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS timetable_slot_id TEXT NOT NULL DEFAULT '';

ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS period_label TEXT NOT NULL DEFAULT '';

-- Smoothly replace legacy UNIQUE(class_id, student_user_id, record_date) with period-aware UNIQUE(class_id, student_user_id, record_date, timetable_slot_id)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'attendance_records_class_id_student_user_id_record_date_key'
      AND conrelid = 'attendance_records'::regclass
  ) THEN
    ALTER TABLE attendance_records
      DROP CONSTRAINT attendance_records_class_id_student_user_id_record_date_key;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'uq_attendance_class_student_date_slot'
      AND conrelid = 'attendance_records'::regclass
  ) THEN
    ALTER TABLE attendance_records
      ADD CONSTRAINT uq_attendance_class_student_date_slot
      UNIQUE (class_id, student_user_id, record_date, timetable_slot_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_attendance_class_date_slot
  ON attendance_records (class_id, record_date, timetable_slot_id);

-- 2. Temporary Single-Date Timetable Overrides (substitute / reschedule / cancelled)
CREATE TABLE IF NOT EXISTS timetable_date_overrides (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  base_slot_id TEXT REFERENCES class_timetable_slots(id) ON DELETE SET NULL,
  override_date TEXT NOT NULL,
  override_type TEXT NOT NULL CHECK (override_type IN ('substitute', 'reschedule', 'cancelled')),
  teacher_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  period_label TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_timetable_overrides_school_date
  ON timetable_date_overrides (school_id, override_date);

CREATE INDEX IF NOT EXISTS idx_timetable_overrides_class_date
  ON timetable_date_overrides (class_id, override_date);

-- 3. Persistent Classroom Behavior Rules & Logs
CREATE TABLE IF NOT EXISTS classroom_behavior_rules (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE CASCADE,
  label_zh TEXT NOT NULL,
  label_en TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('positive', 'needs_work')),
  default_delta INTEGER NOT NULL CHECK (default_delta <> 0 AND default_delta BETWEEN -20 AND 20),
  icon TEXT NOT NULL DEFAULT 'star',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_behavior_rules_school_class
  ON classroom_behavior_rules (school_id, class_id, is_active);

CREATE TABLE IF NOT EXISTS classroom_behavior_logs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  timetable_slot_id TEXT NOT NULL DEFAULT '',
  rule_id TEXT REFERENCES classroom_behavior_rules(id) ON DELETE SET NULL,
  label_zh TEXT NOT NULL,
  label_en TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('positive', 'needs_work')),
  delta INTEGER NOT NULL CHECK (delta <> 0 AND delta BETWEEN -20 AND 20),
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_behavior_logs_class_created
  ON classroom_behavior_logs (class_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_behavior_logs_student_created
  ON classroom_behavior_logs (student_user_id, created_at DESC);

-- 4. Idempotent default behavior rules for demo school (only when demo school exists)
INSERT INTO classroom_behavior_rules (
  id, school_id, class_id, label_zh, label_en, category, default_delta, icon, is_active
)
SELECT v.id, 'sch_triedu_01', NULL, v.label_zh, v.label_en, v.category, v.default_delta, v.icon, TRUE
FROM (
  VALUES
    ('cbr_default_01', '积极发言', 'Active Participation', 'positive', 1, 'sparkles'),
    ('cbr_default_02', '小组协作', 'Great Teamwork', 'positive', 2, 'users'),
    ('cbr_default_03', '专注听讲', 'Focused Listening', 'positive', 1, 'star'),
    ('cbr_default_04', '主动助人', 'Helping Peers', 'positive', 1, 'heart'),
    ('cbr_default_05', '需要专注', 'Needs Focus', 'needs_work', -1, 'alert')
) AS v(id, label_zh, label_en, category, default_delta, icon)
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
ON CONFLICT (id) DO NOTHING;
