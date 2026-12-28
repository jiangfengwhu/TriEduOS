-- Term report cards archive, frozen academic snapshots, teacher bilingual comments,
-- and parent acknowledgement receipts (PostgreSQL 16).
-- Builds cleanly on 0082_lesson_plan_sharing_and_pacing.sql.

CREATE TABLE IF NOT EXISTS term_report_cards (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  term_name TEXT NOT NULL,
  term_type TEXT NOT NULL DEFAULT 'final'
    CHECK (term_type IN ('midterm', 'final', 'monthly', 'custom')),
  period_start DATE,
  period_end DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'recalled')),
  snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  teacher_comment_zh TEXT NOT NULL DEFAULT '',
  teacher_comment_en TEXT NOT NULL DEFAULT '',
  strengths_zh TEXT NOT NULL DEFAULT '',
  growth_suggestions_zh TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  updated_by_user_id TEXT REFERENCES users(id),
  published_by_user_id TEXT REFERENCES users(id),
  published_at TIMESTAMPTZ,
  recalled_at TIMESTAMPTZ,
  parent_acknowledged_at TIMESTAMPTZ,
  parent_acknowledged_by_user_id TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, student_user_id, term_name)
);

CREATE INDEX IF NOT EXISTS idx_term_report_cards_school_class_term
  ON term_report_cards(school_id, class_id, term_name, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_term_report_cards_student_status
  ON term_report_cards(student_user_id, status, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_term_report_cards_class_status
  ON term_report_cards(class_id, status, updated_at DESC);
