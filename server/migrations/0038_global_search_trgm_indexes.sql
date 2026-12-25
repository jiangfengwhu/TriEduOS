-- Migration 0038: Wave 17 Track 17-A Global Search pg_trgm / GIN Indexes & target_student_ids_json Optimization
-- Strictly numbered sequentially after 0037_assignment_targeting_and_deadline_policy.sql.
-- 1. Safely enables pg_trgm in the public schema using a transaction-scoped advisory lock so
--    parallel isolated-schema PostgreSQL 16 test suites never collide or drop the extension.
-- 2. Eliminates per-row runtime target_student_ids_json::jsonb casts in student/parent assignment
--    search via a safe IMMUTABLE parser function, stored generated JSONB column, and GIN/partial indexes.
-- 3. Adds multi-column GIN (public.gin_trgm_ops) indexes covering all 9 tables searched via ILIKE
--    in server/internal/repository/search_repo.go.

-- 1. Enable pg_trgm extension in public schema (concurrency-safe & idempotent)
DO $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('trieduos_extension_pg_trgm'));
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE EXTENSION pg_trgm WITH SCHEMA public;
  END IF;
END
$$;

-- 2. Safe JSONB array parser & stored generated column for assignments.target_student_ids_json
--    Compatible with all existing write paths, NULL/blank strings, invalid JSON, and non-array JSON.
CREATE OR REPLACE FUNCTION safe_parse_jsonb_array(raw TEXT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  parsed JSONB;
BEGIN
  IF raw IS NULL OR btrim(raw) = '' THEN
    RETURN '[]'::jsonb;
  END IF;
  parsed := raw::jsonb;
  IF jsonb_typeof(parsed) = 'array' THEN
    RETURN parsed;
  END IF;
  RETURN '[]'::jsonb;
EXCEPTION WHEN invalid_text_representation OR data_exception THEN
  RETURN '[]'::jsonb;
END;
$$;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS target_student_ids_jsonb JSONB
  GENERATED ALWAYS AS (safe_parse_jsonb_array(target_student_ids_json)) STORED;

-- GIN index for targeted student membership checks (target_student_ids_jsonb ? student_user_id)
CREATE INDEX IF NOT EXISTS idx_assignments_target_student_ids_jsonb_gin
  ON assignments USING gin (target_student_ids_jsonb);

-- Partial B-tree index for all-class non-draft assignments (target_student_ids_jsonb = '[]'::jsonb)
CREATE INDEX IF NOT EXISTS idx_assignments_class_all_students
  ON assignments (class_id)
  WHERE status != 'draft' AND target_student_ids_jsonb = '[]'::jsonb;

-- 3. Multi-column pg_trgm GIN indexes aligned with ILIKE predicates in search_repo.go

-- 3.1 grades_classes (searchClasses & parent searchStudents)
CREATE INDEX IF NOT EXISTS idx_grades_classes_search_trgm
  ON grades_classes USING gin (
    class_name public.gin_trgm_ops,
    class_name_en public.gin_trgm_ops,
    subject public.gin_trgm_ops
  );

-- 3.2 assignments (searchAssignments)
CREATE INDEX IF NOT EXISTS idx_assignments_search_trgm
  ON assignments USING gin (
    title_zh public.gin_trgm_ops,
    title_en public.gin_trgm_ops,
    description_zh public.gin_trgm_ops,
    description_en public.gin_trgm_ops
  );

-- 3.3 announcements (searchAnnouncements)
CREATE INDEX IF NOT EXISTS idx_announcements_search_trgm
  ON announcements USING gin (
    title_zh public.gin_trgm_ops,
    title_en public.gin_trgm_ops,
    body_zh public.gin_trgm_ops,
    body_en public.gin_trgm_ops
  );

-- 3.4 users (searchStudents)
CREATE INDEX IF NOT EXISTS idx_users_search_trgm
  ON users USING gin (
    display_name public.gin_trgm_ops,
    display_name_en public.gin_trgm_ops,
    email public.gin_trgm_ops
  );

-- 3.5 textbooks (searchTextbooks - built-in catalog)
CREATE INDEX IF NOT EXISTS idx_textbooks_search_trgm
  ON textbooks USING gin (
    title_zh public.gin_trgm_ops,
    title_en public.gin_trgm_ops,
    subject_zh public.gin_trgm_ops,
    subject_en public.gin_trgm_ops,
    edition_name public.gin_trgm_ops,
    curriculum_standard_zh public.gin_trgm_ops
  );

-- 3.6 textbook_documents (searchTextbooks - school uploaded documents)
CREATE INDEX IF NOT EXISTS idx_textbook_documents_search_trgm
  ON textbook_documents USING gin (
    filename public.gin_trgm_ops,
    summary_text public.gin_trgm_ops
  );

-- 3.7 lesson_plans (searchLessonPlans)
CREATE INDEX IF NOT EXISTS idx_lesson_plans_search_trgm
  ON lesson_plans USING gin (
    topic public.gin_trgm_ops,
    subject public.gin_trgm_ops,
    notes public.gin_trgm_ops
  );

-- 3.8 student_mistakes (searchMistakes)
CREATE INDEX IF NOT EXISTS idx_student_mistakes_search_trgm
  ON student_mistakes USING gin (
    knowledge_point public.gin_trgm_ops,
    subject public.gin_trgm_ops,
    question_text public.gin_trgm_ops,
    notes public.gin_trgm_ops
  );

-- 3.9 subjects_courses (searchCourses)
CREATE INDEX IF NOT EXISTS idx_subjects_courses_search_trgm
  ON subjects_courses USING gin (
    name_zh public.gin_trgm_ops,
    name_en public.gin_trgm_ops,
    code public.gin_trgm_ops
  );
