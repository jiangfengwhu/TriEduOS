-- 0072_paper_scan_and_print_worksheets.sql
-- 纸质作业教师批量扫卷归档与跨角色可打印错题巩固卷闭环（PostgreSQL 16）

-- 1. 扩展 submissions 表：记录提交来源（线上/纸质扫卷/教师代传）与关联扫卷批次
ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS submission_source TEXT NOT NULL DEFAULT 'online';

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS paper_scan_batch_id TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'submissions_submission_source_check'
      AND conrelid = 'submissions'::regclass
  ) THEN
    ALTER TABLE submissions
      ADD CONSTRAINT submissions_submission_source_check
      CHECK (submission_source IN ('online', 'paper_scan', 'teacher_proxy'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_submissions_paper_scan_batch
  ON submissions(paper_scan_batch_id)
  WHERE paper_scan_batch_id IS NOT NULL;

-- 2. 扩展 mistake_review_logs.source 约束，支持纸面巩固卷回填（paper_worksheet）
DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'mistake_review_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%source%'
      AND conname <> 'mistake_review_logs_source_v2_check'
  LOOP
    EXECUTE format('ALTER TABLE mistake_review_logs DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mistake_review_logs_source_v2_check'
      AND conrelid = 'mistake_review_logs'::regclass
  ) THEN
    ALTER TABLE mistake_review_logs
      ADD CONSTRAINT mistake_review_logs_source_v2_check
      CHECK (source IN ('flashcard', 'practice', 'paper_worksheet'));
  END IF;
END $$;

-- 3. 教师纸质作业批量扫卷归档批次表
CREATE TABLE IF NOT EXISTS paper_scan_batches (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'archived', 'pregrading', 'completed')),
  total_pages INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  archived_count INTEGER NOT NULL DEFAULT 0,
  ocr_mode TEXT NOT NULL DEFAULT 'vision'
    CHECK (ocr_mode IN ('vision', 'fallback_manual')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paper_scan_batches_assignment
  ON paper_scan_batches(assignment_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_paper_scan_batches_school_class
  ON paper_scan_batches(school_id, class_id, created_at DESC);

-- 4. 纸质作业扫卷单页明细与 OCR 身份匹配表
CREATE TABLE IF NOT EXISTS paper_scan_pages (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES paper_scan_batches(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL DEFAULT 0,
  file_key TEXT NOT NULL,
  filename TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  ocr_raw_text TEXT NOT NULL DEFAULT '',
  detected_student_no TEXT NOT NULL DEFAULT '',
  detected_student_name TEXT NOT NULL DEFAULT '',
  matched_student_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  match_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (match_status IN ('auto_matched', 'low_confidence', 'unmatched', 'manual_assigned', 'skipped')),
  match_confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
  candidates_json TEXT NOT NULL DEFAULT '[]',
  submission_id TEXT REFERENCES submissions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paper_scan_pages_batch_idx
  ON paper_scan_pages(batch_id, page_index ASC);

-- 5. 跨角色 A4 可打印错题巩固卷与全班讲评卷批次表
CREATE TABLE IF NOT EXISTS print_worksheet_batches (
  id TEXT PRIMARY KEY,
  batch_code TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_role TEXT NOT NULL
    CHECK (creator_role IN ('teacher', 'student', 'parent', 'admin')),
  scope_type TEXT NOT NULL
    CHECK (scope_type IN ('class_mistakes', 'student_mistakes', 'parent_child_mistakes', 'assignment_blank')),
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  student_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  include_answer_sheet BOOLEAN NOT NULL DEFAULT TRUE,
  blank_height_mm INTEGER NOT NULL DEFAULT 32,
  mistake_ids_json TEXT NOT NULL DEFAULT '[]',
  items_snapshot_json TEXT NOT NULL DEFAULT '[]',
  backfill_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (backfill_status IN ('pending', 'partial', 'completed')),
  backfilled_count INTEGER NOT NULL DEFAULT 0,
  last_backfilled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_print_worksheet_batches_school_creator
  ON print_worksheet_batches(school_id, creator_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_print_worksheet_batches_student
  ON print_worksheet_batches(student_user_id, created_at DESC)
  WHERE student_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_print_worksheet_batches_class
  ON print_worksheet_batches(class_id, created_at DESC)
  WHERE class_id IS NOT NULL;
