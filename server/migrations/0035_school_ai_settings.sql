-- Migration 0035: School-level encrypted AI provider settings (PostgreSQL 16)
-- Stores one encrypted AI provider configuration per school (tenant-isolated by school_id).

CREATE TABLE IF NOT EXISTS school_ai_settings (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('openai', 'gemini', 'anthropic', 'custom')),
  base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  encrypted_api_key TEXT NOT NULL DEFAULT '',
  key_hint TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_tested_at TIMESTAMPTZ,
  last_test_status TEXT NOT NULL DEFAULT '' CHECK (last_test_status IN ('', 'ok', 'failed')),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_school_ai_settings_school_id
  ON school_ai_settings (school_id);

CREATE INDEX IF NOT EXISTS idx_school_ai_settings_enabled
  ON school_ai_settings (school_id)
  WHERE is_enabled = TRUE;
