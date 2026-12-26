-- 0046: Idempotent BKT observation deduplication table for teacher grading and practice submissions.
-- Forward-only, idempotent PostgreSQL 16 migration; does not modify existing student_knowledge_mastery rows.

CREATE TABLE IF NOT EXISTS bkt_observation_idempotency (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT '',
  is_correct BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bkt_obs_idemp_student_node
  ON bkt_observation_idempotency (student_user_id, node_id);
