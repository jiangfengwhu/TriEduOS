-- 0087_user_feedback_and_idempotency.sql
-- PostgreSQL 16 migration:
-- 1. User feedback tickets (school-scoped tenant isolation)
-- 2. HTTP Idempotency-Key persistence for offline write replay protection

CREATE TABLE IF NOT EXISTS user_feedback_tickets (
  id TEXT PRIMARY KEY,
  receipt_code TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_role TEXT NOT NULL CHECK (user_role IN ('teacher', 'student', 'parent', 'admin')),
  user_display_name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('bug', 'suggestion', 'network_sync')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  diagnostics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  request_id TEXT NOT NULL DEFAULT '',
  resolution_note TEXT NOT NULL DEFAULT '',
  resolved_by TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_school_status_created
  ON user_feedback_tickets (school_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_feedback_school_role_created
  ON user_feedback_tickets (school_id, user_role, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_feedback_user_created
  ON user_feedback_tickets (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS http_idempotency_keys (
  scope_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed')),
  response_status INTEGER NOT NULL DEFAULT 0,
  response_body TEXT NOT NULL DEFAULT '',
  response_content_type TEXT NOT NULL DEFAULT 'application/json; charset=utf-8',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope_key, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_http_idempotency_keys_expires_at
  ON http_idempotency_keys (expires_at);
