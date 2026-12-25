-- Wave 1 Teacher Core Workflows Migration (PostgreSQL 16)
-- 1. Layered lesson plans (lesson_plans.layered_plan_json)
-- 2. School question bank (school_questions) with strict school_id isolation
-- 3. Mixed quiz auto-grading retention & per-question scores on submissions
-- 4. Teacher personal cloud quick comment bank (teacher_comment_templates)
-- 5. Extended assignment assessment categories & class gradebook category weights

-- 1. Layered lesson plan data (nullable for backward compatibility with single-layer plans)
ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS layered_plan_json TEXT;

-- 2. School Question Bank (isolated by school_id)
CREATE TABLE IF NOT EXISTS school_questions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_code TEXT NOT NULL DEFAULT 'general',
  grade_level INTEGER CHECK (grade_level IS NULL OR (grade_level BETWEEN 1 AND 12)),
  question_type TEXT NOT NULL DEFAULT 'short-answer' CHECK (
    question_type IN ('multiple-choice', 'single_choice', 'multiple_choice', 'true_false', 'short-answer', 'problem-solving')
  ),
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer_key TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  knowledge_points_json TEXT NOT NULL DEFAULT '[]',
  source_assignment_id TEXT REFERENCES assignments(id) ON DELETE SET NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_questions_school_subject
  ON school_questions(school_id, subject_code, difficulty, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_school_questions_creator
  ON school_questions(creator_user_id, updated_at DESC);

-- 3. Mixed-quiz objective auto-grading retention & per-question scores on submissions
ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS auto_objective_score DOUBLE PRECISION;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS auto_objective_summary_json TEXT;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS question_scores_json TEXT;

-- 4. Teacher personal cloud quick comment templates (isolated by teacher_user_id)
CREATE TABLE IF NOT EXISTS teacher_comment_templates (
  id TEXT PRIMARY KEY,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'general',
  content TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_teacher_comment_templates_teacher
  ON teacher_comment_templates(teacher_user_id, is_pinned DESC, usage_count DESC, updated_at DESC);

-- 5. Extend assignments.assignment_type CHECK constraint to support full assessment categories
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT con.oid, con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND con.connamespace = nsp.oid
      AND rel.relname = 'assignments'
      AND con.contype = 'c'
  LOOP
    IF pg_get_constraintdef(rec.oid) LIKE '%assignment_type%' THEN
      EXECUTE format('ALTER TABLE assignments DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END IF;
  END LOOP;
END $$;

ALTER TABLE assignments
  ADD CONSTRAINT assignments_assignment_type_check
  CHECK (assignment_type IN ('homework', 'quiz', 'midterm', 'final', 'participation'));

-- 6. Class Gradebook Category Weights Configuration
CREATE TABLE IF NOT EXISTS class_gradebook_weights (
  class_id TEXT PRIMARY KEY REFERENCES grades_classes(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  weights_json TEXT NOT NULL DEFAULT '{"homework":40,"quiz":20,"midterm":20,"final":20,"participation":0}',
  missing_category_policy TEXT NOT NULL DEFAULT 'normalize' CHECK (
    missing_category_policy IN ('normalize', 'zero')
  ),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
