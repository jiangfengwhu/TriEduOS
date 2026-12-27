-- Migration 0069: User & class-level AI custom instructions and custom slash prompt templates (PostgreSQL 16)
-- Strictly tenant-isolated by school_id and user_id; idempotent DDL for safe re-runs.

CREATE TABLE IF NOT EXISTS ai_custom_instructions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'class')),
  class_id TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ai_custom_instructions_scope_class CHECK (
    (scope = 'user' AND class_id = '')
    OR (scope = 'class' AND class_id <> '')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_custom_instructions_scope
  ON ai_custom_instructions (school_id, user_id, scope, class_id);

CREATE INDEX IF NOT EXISTS idx_ai_custom_instructions_user_scope
  ON ai_custom_instructions (school_id, user_id, scope, is_enabled);

CREATE INDEX IF NOT EXISTS idx_ai_custom_instructions_class_lookup
  ON ai_custom_instructions (school_id, class_id)
  WHERE scope = 'class';

CREATE TABLE IF NOT EXISTS ai_prompt_templates (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  command TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_prompt_templates_user_command
  ON ai_prompt_templates (school_id, user_id, LOWER(command));

CREATE INDEX IF NOT EXISTS idx_ai_prompt_templates_user_order
  ON ai_prompt_templates (school_id, user_id, is_pinned DESC, use_count DESC, updated_at DESC);
