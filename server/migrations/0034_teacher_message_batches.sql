-- Idempotent teacher batch home-school messaging batches and per-recipient delivery items

CREATE TABLE IF NOT EXISTS teacher_message_batches (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  subject_template TEXT NOT NULL DEFAULT '',
  body_template TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (locale IN ('zh-CN', 'en')),
  attachment_key TEXT,
  attachment_name TEXT,
  attachment_mime TEXT,
  attachment_size INTEGER,
  total_count INTEGER NOT NULL DEFAULT 0 CHECK (total_count >= 0),
  sent_count INTEGER NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'partial_failed', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT uq_teacher_message_batches_teacher_idempotency UNIQUE (teacher_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_teacher_message_batches_school_teacher_created
  ON teacher_message_batches(school_id, teacher_id, created_at DESC);

CREATE TABLE IF NOT EXISTS teacher_message_batch_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES teacher_message_batches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  student_user_id TEXT NOT NULL,
  parent_user_id TEXT NOT NULL,
  class_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  message_id TEXT REFERENCES home_school_messages(id) ON DELETE SET NULL,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_teacher_message_batch_items_batch_seq UNIQUE (batch_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_teacher_message_batch_items_batch_seq
  ON teacher_message_batch_items(batch_id, seq ASC);
