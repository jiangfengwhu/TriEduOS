-- 家长会与教师答疑时段发布、家长自助预约及会前自动提醒数据模型（PostgreSQL 16）。
-- 幂等迁移，延续 0083_term_report_cards.sql。

CREATE TABLE IF NOT EXISTS parent_conference_events (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'conference'
    CHECK (event_type IN ('conference', 'office_hours')),
  event_date DATE NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  slot_duration_minutes INTEGER NOT NULL DEFAULT 15
    CHECK (slot_duration_minutes IN (10, 15, 20, 30)),
  slot_capacity INTEGER NOT NULL DEFAULT 1
    CHECK (slot_capacity BETWEEN 1 AND 20),
  location TEXT NOT NULL DEFAULT '',
  meeting_link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'closed', 'cancelled')),
  change_deadline_at TIMESTAMPTZ,
  remind_before_minutes INTEGER NOT NULL DEFAULT 120
    CHECK (remind_before_minutes BETWEEN 15 AND 1440),
  last_reminded_at TIMESTAMPTZ,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_parent_conference_events_school_class_date
  ON parent_conference_events(school_id, class_id, event_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_parent_conference_events_school_teacher_date
  ON parent_conference_events(school_id, teacher_user_id, event_date DESC);

CREATE TABLE IF NOT EXISTS parent_conference_slots (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES parent_conference_events(id) ON DELETE CASCADE,
  slot_index INTEGER NOT NULL DEFAULT 0,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1
    CHECK (capacity BETWEEN 1 AND 20),
  booked_count INTEGER NOT NULL DEFAULT 0
    CHECK (booked_count >= 0 AND booked_count <= capacity),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'cancelled')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, start_at)
);

CREATE INDEX IF NOT EXISTS idx_parent_conference_slots_event_start
  ON parent_conference_slots(event_id, start_at ASC);

CREATE INDEX IF NOT EXISTS idx_parent_conference_slots_school_event_status
  ON parent_conference_slots(school_id, event_id, status, start_at ASC);

CREATE TABLE IF NOT EXISTS parent_conference_bookings (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES parent_conference_events(id) ON DELETE CASCADE,
  slot_id TEXT NOT NULL REFERENCES parent_conference_slots(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed', 'cancelled_by_parent', 'cancelled_by_teacher')),
  reminder_sent_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一活动下同一学生仅允许一条有效预约（数据库级防重复占档约束）
CREATE UNIQUE INDEX IF NOT EXISTS uq_parent_conference_bookings_active_student
  ON parent_conference_bookings(event_id, student_user_id)
  WHERE status = 'confirmed';

CREATE INDEX IF NOT EXISTS idx_parent_conference_bookings_slot_status
  ON parent_conference_bookings(slot_id, status);

CREATE INDEX IF NOT EXISTS idx_parent_conference_bookings_school_parent
  ON parent_conference_bookings(school_id, parent_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_parent_conference_bookings_reminder_pending
  ON parent_conference_bookings(status, reminder_sent_at)
  WHERE status = 'confirmed' AND reminder_sent_at IS NULL;
