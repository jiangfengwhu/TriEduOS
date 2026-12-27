-- 0071_class_comments.sql
-- 班级答疑讨论区与作业/公告评论流数据模型（PostgreSQL 16，幂等可重入）

CREATE TABLE IF NOT EXISTS class_comments (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('assignment', 'submission', 'announcement', 'class_qa')),
  target_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  parent_comment_id TEXT REFERENCES class_comments(id) ON DELETE SET NULL,
  author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_role TEXT NOT NULL CHECK (author_role IN ('teacher', 'student', 'parent', 'admin')),
  body TEXT NOT NULL,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_class_comments_target_active
  ON class_comments(school_id, target_type, target_id, created_at ASC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_class_comments_class_type_active
  ON class_comments(school_id, class_id, target_type, is_pinned DESC, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_class_comments_author
  ON class_comments(author_user_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_class_comments_parent
  ON class_comments(parent_comment_id)
  WHERE parent_comment_id IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS allow_comments BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS allow_comments BOOLEAN NOT NULL DEFAULT TRUE;
