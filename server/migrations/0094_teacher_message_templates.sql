-- 0094_teacher_message_templates.sql
-- Home-school quick reply templates for teachers (personal & school-shared scopes)

CREATE TABLE IF NOT EXISTS teacher_message_templates (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'school')),
  category TEXT NOT NULL DEFAULT 'general' CHECK (
    category IN ('homework', 'leave', 'praise', 'activity', 'general')
  ),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_teacher_message_templates_school_scope
  ON teacher_message_templates(school_id, scope, category, is_pinned DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_teacher_message_templates_creator
  ON teacher_message_templates(creator_user_id, is_pinned DESC, updated_at DESC);
