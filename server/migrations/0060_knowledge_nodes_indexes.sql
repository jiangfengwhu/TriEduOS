-- 0060: Knowledge nodes name & chapter lookup indexes for indexed BKT node resolution.
-- Forward-only, idempotent PostgreSQL 16 migration; does not modify table schema or existing data.

CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_name_zh
  ON knowledge_nodes (name_zh);

CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_lower_name_en
  ON knowledge_nodes (LOWER(name_en));

CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_chapter_id
  ON knowledge_nodes (chapter_id);
