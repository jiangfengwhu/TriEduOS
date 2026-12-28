-- 0078: Substitute handover pack columns (lesson_plan_id, handover_note) and substitute lookup index

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS lesson_plan_id TEXT REFERENCES lesson_plans(id) ON DELETE SET NULL;

ALTER TABLE timetable_date_overrides
  ADD COLUMN IF NOT EXISTS handover_note TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_timetable_overrides_substitute_lookup
  ON timetable_date_overrides (school_id, teacher_user_id, override_date, class_id)
  WHERE override_type = 'substitute';
