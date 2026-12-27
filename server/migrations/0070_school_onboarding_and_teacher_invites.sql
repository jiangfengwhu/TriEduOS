-- 0070: School Onboarding Status & One-Time Teacher Activation Tokens (PostgreSQL 16)
-- Forward-only, idempotent migration supporting first-time formal school initialization,
-- SHA-256 hashed single-use teacher activation tokens (72h default TTL), and staff lookup indexes.

-- 1. Track formal school onboarding completion and mark the built-in demo school explicitly.
ALTER TABLE schools
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ;

UPDATE schools
SET is_demo = TRUE
WHERE id = 'sch_triedu_01';

CREATE INDEX IF NOT EXISTS idx_schools_formal_lookup
  ON schools (is_demo, created_at ASC);

-- 2. One-time hashed teacher activation tokens (default 72-hour TTL, single-use, revocable).
CREATE TABLE IF NOT EXISTS teacher_activation_tokens (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_teacher_activation_tokens_user
  ON teacher_activation_tokens (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_teacher_activation_tokens_school
  ON teacher_activation_tokens (school_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_teacher_activation_tokens_active
  ON teacher_activation_tokens (user_id, expires_at DESC)
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- 3. Staff employee number search index scoped by school_id.
CREATE INDEX IF NOT EXISTS idx_role_profiles_school_employee_no
  ON role_profiles (school_id, employee_no)
  WHERE employee_no IS NOT NULL AND BTRIM(employee_no) <> '';
