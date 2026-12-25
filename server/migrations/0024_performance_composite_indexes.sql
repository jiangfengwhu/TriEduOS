-- Migration 0024: Loop 11 Performance Composite Indexes
-- Covers workspace dashboard, student/parent learning hubs, home-school message threads,
-- student mistake summaries, and lesson plan queries. All indexes use IF NOT EXISTS for idempotency.

-- 1. Assignments: class-scoped filtering with status/due_at and teacher-scoped ordering
CREATE INDEX IF NOT EXISTS idx_assignments_class_status_due
  ON assignments(class_id, status, due_at);

CREATE INDEX IF NOT EXISTS idx_assignments_teacher_due
  ON assignments(teacher_user_id, due_at);

-- 2. Submissions: assignment-level status aggregation (idempotent)
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_status
  ON submissions(assignment_id, status);

-- 3. Attendance records: student-scoped & class-scoped descending date queries (fixes global LIMIT 30 truncation)
CREATE INDEX IF NOT EXISTS idx_attendance_student_date_desc
  ON attendance_records(student_user_id, record_date DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_class_date_desc
  ON attendance_records(class_id, record_date DESC);

-- 4. Home-school messages: dashboard participant filtering & N+1 thread batch aggregation
CREATE INDEX IF NOT EXISTS idx_messages_school_sender_created
  ON home_school_messages(school_id, sender_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_school_recipient_created
  ON home_school_messages(school_id, recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_recipient_unread_thread
  ON home_school_messages(recipient_user_id, read_at, student_user_id, sender_user_id);

CREATE INDEX IF NOT EXISTS idx_messages_student_created_desc
  ON home_school_messages(student_user_id, created_at DESC, id DESC);

-- 5. Student mistakes: mastery status aggregation & bounded weak-item lookup (idempotent)
CREATE INDEX IF NOT EXISTS idx_student_mistakes_student_status_updated
  ON student_mistakes(student_user_id, mastery_status, updated_at DESC);

-- 6. Lesson plans: school + class scoped bounded recent materials lookup
CREATE INDEX IF NOT EXISTS idx_lesson_plans_school_class_updated
  ON lesson_plans(school_id, class_id, updated_at DESC);
