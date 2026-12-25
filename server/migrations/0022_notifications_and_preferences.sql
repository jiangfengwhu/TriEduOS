-- Loop 9 Task 4: Persistent Notification Center & Per-Event Threshold Preferences
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student', 'parent', 'admin')),
  category TEXT NOT NULL CONSTRAINT chk_notifications_category CHECK (category IN ('grade', 'assignment', 'announcement', 'attendance', 'message')),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'urgent')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  target_view TEXT NOT NULL DEFAULT 'overview',
  target_entity_id TEXT,
  child_student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read_created
  ON notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enable_grade_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_grade_alerts IN (0, 1)),
  grade_threshold INTEGER NOT NULL DEFAULT 75 CHECK (grade_threshold BETWEEN 0 AND 100),
  enable_assignment_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_assignment_alerts IN (0, 1)),
  enable_announcement_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_announcement_alerts IN (0, 1)),
  enable_attendance_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_attendance_alerts IN (0, 1)),
  enable_message_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_message_alerts IN (0, 1)),
  quiet_hours_start TEXT,
  quiet_hours_end TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_notification_preferences_updated_at ON notification_preferences;
CREATE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
