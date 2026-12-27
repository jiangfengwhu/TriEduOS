-- 0062: Functional LOWER(email) indexes for users and class_student_pre_invites.
-- Forward-only, idempotent PostgreSQL 16 migration; indexes are non-unique so
-- legacy case-variant emails (if any) never block migration while preserving
-- existing UNIQUE constraints.

CREATE INDEX IF NOT EXISTS idx_users_lower_email
  ON users (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_class_pre_invites_lower_email_status
  ON class_student_pre_invites (LOWER(email), status);
