-- TriEduOS 统一放分策略、多档位量规模板库与不可变提交版本历史（PostgreSQL 16 幂等迁移）
-- 1. assignments 新增成绩发布策略与批量放分时间字段（既有作业默认 immediate 保持向后兼容）
-- 2. submissions 新增单份成绩放分状态、放分时间与放分操作人字段（既有记录默认 released）
-- 3. 新增 submission_versions 不可变提交版本历史表
-- 4. 新增 rubric_templates 个人与校本共享多档位量规模板库表

-- 1. 作业级成绩放分策略
ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS grade_release_policy TEXT NOT NULL DEFAULT 'immediate';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'assignments_grade_release_policy_check'
      AND conrelid = 'assignments'::regclass
  ) THEN
    ALTER TABLE assignments
      ADD CONSTRAINT assignments_grade_release_policy_check
      CHECK (grade_release_policy IN ('immediate', 'manual'));
  END IF;
END $$;

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS grades_released_at TIMESTAMPTZ;

-- 2. 提交级成绩放分状态
ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS grade_release_status TEXT NOT NULL DEFAULT 'released';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'submissions_grade_release_status_check'
      AND conrelid = 'submissions'::regclass
  ) THEN
    ALTER TABLE submissions
      ADD CONSTRAINT submissions_grade_release_status_check
      CHECK (grade_release_status IN ('draft', 'released'));
  END IF;
END $$;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS grade_released_at TIMESTAMPTZ;

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS grade_released_by TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_assignment_release
  ON submissions(assignment_id, status, grade_release_status);

-- 3. 不可变提交版本历史表
CREATE TABLE IF NOT EXISTS submission_versions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  trigger_event TEXT NOT NULL DEFAULT 'resubmit' CHECK (
    trigger_event IN ('submit', 'resubmit', 'return', 'regrade_snapshot')
  ),
  submission_status TEXT NOT NULL DEFAULT 'submitted',
  content TEXT NOT NULL DEFAULT '',
  attachment_key TEXT,
  answers_json TEXT NOT NULL DEFAULT '[]',
  score DOUBLE PRECISION,
  feedback TEXT,
  rubric_scores_json TEXT,
  question_scores_json TEXT,
  grade_release_status TEXT NOT NULL DEFAULT 'released' CHECK (
    grade_release_status IN ('draft', 'released')
  ),
  return_reason TEXT,
  revision_count INTEGER NOT NULL DEFAULT 0,
  submitted_at TIMESTAMPTZ,
  graded_at TIMESTAMPTZ,
  returned_at TIMESTAMPTZ,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_submission_versions_sub_num UNIQUE (submission_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_submission_versions_sub_ver
  ON submission_versions(submission_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_submission_versions_assignment
  ON submission_versions(assignment_id, student_user_id, version_number DESC);

-- 4. 个人与校本共享量规模板库（遵循 0027_wave1_teacher_workflows.sql 租户隔离模式）
CREATE TABLE IF NOT EXISTS rubric_templates (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'school')),
  subject_code TEXT NOT NULL DEFAULT 'general',
  grade_level INTEGER CHECK (grade_level IS NULL OR (grade_level BETWEEN 1 AND 12)),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  total_points INTEGER NOT NULL DEFAULT 0 CHECK (total_points >= 0),
  source_assignment_id TEXT REFERENCES assignments(id) ON DELETE SET NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rubric_templates_school_scope
  ON rubric_templates(school_id, scope, subject_code, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_rubric_templates_creator
  ON rubric_templates(creator_user_id, updated_at DESC);
