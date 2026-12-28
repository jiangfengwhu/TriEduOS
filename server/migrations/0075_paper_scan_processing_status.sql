-- 0075_paper_scan_processing_status.sql
-- 扩展 paper_scan_batches.status 约束以支持异步视觉识别中状态 'processing'，
-- 并添加滞留处理批次恢复扫描部分索引（PostgreSQL 16）。

DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'paper_scan_batches'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
      AND conname <> 'paper_scan_batches_status_v2_check'
  LOOP
    EXECUTE format('ALTER TABLE paper_scan_batches DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'paper_scan_batches_status_v2_check'
      AND conrelid = 'paper_scan_batches'::regclass
  ) THEN
    ALTER TABLE paper_scan_batches
      ADD CONSTRAINT paper_scan_batches_status_v2_check
      CHECK (status IN ('processing', 'draft', 'archived', 'pregrading', 'completed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_paper_scan_batches_processing_updated
  ON paper_scan_batches(updated_at ASC)
  WHERE status = 'processing';
