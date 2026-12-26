-- 0045: Per-User Textbook Workbench Shelf (Role-Converged Textbook Selections)
-- Forward-only, idempotent PostgreSQL 16 migration.

CREATE TABLE IF NOT EXISTS user_textbook_shelf (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, textbook_id)
);

CREATE INDEX IF NOT EXISTS idx_user_textbook_shelf_school_user
  ON user_textbook_shelf (school_id, user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_textbook_shelf_textbook
  ON user_textbook_shelf (textbook_id);
