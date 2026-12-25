-- TriEduOS Phase 1 Auth, Sessions, Class Invite Codes & Parent-Student Link Codes
-- Builds cleanly on 0001_initial_schema.sql and 0002_seed_demo_data.sql
ALTER TABLE grades_classes ADD COLUMN IF NOT EXISTS subject TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  iterations INTEGER NOT NULL DEFAULT 100000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);

CREATE TABLE IF NOT EXISTS class_enrollments (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enrolled_via_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(class_id, student_user_id)
);

CREATE INDEX IF NOT EXISTS idx_class_enrollments_class ON class_enrollments(class_id);
CREATE INDEX IF NOT EXISTS idx_class_enrollments_student ON class_enrollments(student_user_id);

CREATE TABLE IF NOT EXISTS class_invite_codes (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  max_uses INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_class_invite_codes_class ON class_invite_codes(class_id, is_active);

CREATE TABLE IF NOT EXISTS parent_link_codes (
  id TEXT PRIMARY KEY,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_used INTEGER NOT NULL DEFAULT 0 CHECK (is_used IN (0, 1)),
  used_by_parent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_parent_link_codes_student ON parent_link_codes(student_user_id, is_used);

-- Seed enrollments & active invite code for demo classes if seeded users/classes exist
INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
SELECT 'enr_demo_01', 'cls_mid_8a', 'usr_student_01', 'CLS-MID8A1'
WHERE EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
SELECT 'enr_demo_02', 'cls_mid_8a', 'usr_student_02', 'CLS-MID8A1'
WHERE EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_02')
ON CONFLICT DO NOTHING;

INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active, use_count)
SELECT 'inv_demo_mid8a', 'cls_mid_8a', 'CLS-MID8A1', 'usr_teacher_01', 1, 2
WHERE EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active, use_count)
SELECT 'inv_demo_high10a', 'cls_high_10a', 'CLS-H10A01', 'usr_teacher_01', 1, 0
WHERE EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_high_10a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_user_credentials_updated_at ON user_credentials;
CREATE TRIGGER trg_user_credentials_updated_at
  BEFORE UPDATE ON user_credentials
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
