-- ============================================================================
-- Migration 0058: Parent Encouragements (Classroom Highlights & Sticker Loop)
-- PostgreSQL 16 idempotent schema for parent-to-child positive encouragements
-- on classroom behavior praise logs and graded assignments.
-- ============================================================================

CREATE TABLE IF NOT EXISTS parent_encouragements (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('behavior_log', 'assignment')),
  target_id TEXT NOT NULL CHECK (BTRIM(target_id) <> ''),
  reaction_type TEXT NOT NULL CHECK (reaction_type IN ('flower', 'heart', 'clap')),
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotency guard: one reaction type per parent per target item
CREATE UNIQUE INDEX IF NOT EXISTS uq_parent_encouragements_parent_target_reaction
  ON parent_encouragements (parent_user_id, target_type, target_id, reaction_type);

-- Student growth journal & parent hub timeline lookup
CREATE INDEX IF NOT EXISTS idx_parent_encouragements_student_created
  ON parent_encouragements (student_user_id, created_at DESC);

-- Target-level aggregation lookup
CREATE INDEX IF NOT EXISTS idx_parent_encouragements_target
  ON parent_encouragements (target_type, target_id);
