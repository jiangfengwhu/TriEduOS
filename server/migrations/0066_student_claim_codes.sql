-- 0066: Per-student one-time high-entropy claim codes for email-less unclaimed student activation.
-- Forward-only, idempotent PostgreSQL 16 migration.
-- Stores only irreversible SHA-256 hash digests (never plaintext) plus optional AES-256-GCM ciphertext
-- for teacher login-card printing that is immediately cleared upon claim, revocation, or lockout.

CREATE TABLE IF NOT EXISTS student_claim_codes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  code_ciphertext TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'used', 'revoked', 'locked')),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_student_claim_codes_active_student
  ON student_claim_codes (student_user_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_student_claim_codes_school_student
  ON student_claim_codes (school_id, student_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_claim_codes_expires
  ON student_claim_codes (expires_at)
  WHERE status = 'active';
