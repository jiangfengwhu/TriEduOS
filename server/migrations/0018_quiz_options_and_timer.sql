-- TriEduOS Loop 8 Migration 0018: Quiz Options, Server-Authoritative Timer & Question Flagging
-- Forward-only ALTER TABLE migration compatible with `wrangler d1 migrations apply --remote`
-- Does NOT rebuild assignments or submissions tables.

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS time_limit_minutes INTEGER;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS flagged_question_ids_json TEXT NOT NULL DEFAULT '[]';
