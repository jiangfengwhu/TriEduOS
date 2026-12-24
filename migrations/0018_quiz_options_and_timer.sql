-- TriEduOS Loop 8 Migration 0018: Quiz Options, Server-Authoritative Timer & Question Flagging
-- Forward-only ALTER TABLE migration compatible with `wrangler d1 migrations apply --remote`
-- Does NOT rebuild assignments or submissions tables.

PRAGMA foreign_keys = ON;

ALTER TABLE assignments ADD COLUMN time_limit_minutes INTEGER;
ALTER TABLE submissions ADD COLUMN started_at TEXT;
ALTER TABLE submissions ADD COLUMN flagged_question_ids_json TEXT NOT NULL DEFAULT '[]';
