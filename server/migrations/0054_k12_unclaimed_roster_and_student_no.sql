-- 0054: K12 email-less unclaimed student roster accounts, parent phone metadata, and same-school unique student_no index.
-- Forward-only, idempotent PostgreSQL 16 migration.

-- 1. Allow 'unclaimed' status for placeholder student accounts created via roster import.
ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_status_check;

ALTER TABLE users
  ADD CONSTRAINT users_status_check
  CHECK (status IN ('active', 'inactive', 'suspended', 'unclaimed'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS parent_phone TEXT;

CREATE INDEX IF NOT EXISTS idx_users_school_status_role
  ON users (school_id, status, role);

CREATE INDEX IF NOT EXISTS idx_users_phone_lookup
  ON users (phone)
  WHERE phone IS NOT NULL AND BTRIM(phone) <> '';

-- 2. Add school_id to role_profiles (backfilled from users) to enforce same-school non-empty student_no uniqueness.
ALTER TABLE role_profiles
  ADD COLUMN IF NOT EXISTS school_id TEXT REFERENCES schools(id) ON DELETE CASCADE;

UPDATE role_profiles rp
SET school_id = u.school_id
FROM users u
WHERE rp.user_id = u.id
  AND (rp.school_id IS NULL OR rp.school_id = '');

CREATE UNIQUE INDEX IF NOT EXISTS uq_role_profiles_school_student_no
  ON role_profiles (school_id, student_no)
  WHERE student_no IS NOT NULL AND BTRIM(student_no) <> '';
