-- TriEduOS Loop 7: 3D Timetable Conflict Detection Composite Indexes
-- Accelerates same-school, same-day overlap queries by class, teacher, and room.

CREATE INDEX IF NOT EXISTS idx_timetable_school_day_class
  ON class_timetable_slots (school_id, day_of_week, class_id, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_timetable_school_day_teacher
  ON class_timetable_slots (school_id, day_of_week, teacher_user_id, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_timetable_school_day_room
  ON class_timetable_slots (school_id, day_of_week, room, start_time, end_time);
