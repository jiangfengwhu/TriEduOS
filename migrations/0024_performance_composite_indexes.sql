-- TriEduOS Performance Optimization: Core Table Composite Indexes
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- Deduplicated against migrations 0001-0023:
--   - Already exists in 0005: idx_student_mistakes_student ON student_mistakes(student_user_id, mastery_status, updated_at DESC)
--   - Already exists in 0006: idx_messages_student_created ON home_school_messages(student_user_id, created_at DESC)

-- 1. Attendance: class-scoped and student-scoped reverse chronological queries
CREATE INDEX IF NOT EXISTS idx_attendance_class_date
  ON attendance_records (class_id, record_date DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_student_date_desc
  ON attendance_records (student_user_id, record_date DESC);

-- 2. Announcements: school-wide and class-scoped pinned + reverse chronological queries
CREATE INDEX IF NOT EXISTS idx_announcements_school_pinned_pub
  ON announcements (school_id, is_pinned DESC, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_announcements_class_pinned_pub
  ON announcements (class_id, is_pinned DESC, published_at DESC);

-- 3. Home-School Messages: school feed & unread thread aggregation
CREATE INDEX IF NOT EXISTS idx_messages_school_created
  ON home_school_messages (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_recipient_unread_thread
  ON home_school_messages (recipient_user_id, read_at, student_user_id, sender_user_id);

-- 4. Assignments & Submissions: status-filtered due-date queries & submission aggregation
CREATE INDEX IF NOT EXISTS idx_assignments_class_status_due
  ON assignments (class_id, status, due_at);

CREATE INDEX IF NOT EXISTS idx_submissions_assignment_status
  ON submissions (assignment_id, status);

-- 5. Lesson Plans: school + class recent materials lookup
CREATE INDEX IF NOT EXISTS idx_lesson_plans_school_class_updated
  ON lesson_plans (school_id, class_id, updated_at DESC);
