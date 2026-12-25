-- TriEduOS Phase 3 Student Super Learning Hub Migration
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- Builds cleanly on 0001_initial_schema.sql, 0002_seed_demo_data.sql,
-- 0003_auth_and_invites.sql, and 0004_teacher_workbench.sql.
-- 1. Extend submissions table for structured quiz answers
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS answers_json TEXT NOT NULL DEFAULT '[]';

-- 2. Mistake Notebook Entries (智能错题本)
CREATE TABLE IF NOT EXISTS student_mistakes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  course_id TEXT REFERENCES subjects_courses(id) ON DELETE SET NULL,
  assignment_id TEXT REFERENCES assignments(id) ON DELETE SET NULL,
  submission_id TEXT REFERENCES submissions(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  knowledge_point TEXT NOT NULL,
  question_text TEXT NOT NULL,
  student_answer TEXT NOT NULL DEFAULT '',
  correct_answer TEXT NOT NULL DEFAULT '',
  error_reason TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  mastery_status TEXT NOT NULL DEFAULT 'unmastered' CHECK (mastery_status IN ('unmastered', 'reviewing', 'mastered')),
  notes TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'submission')),
  practice_count INTEGER NOT NULL DEFAULT 0,
  last_practiced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_mistakes_student ON student_mistakes(student_user_id, mastery_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_student_mistakes_subject ON student_mistakes(student_user_id, subject);
CREATE INDEX IF NOT EXISTS idx_student_mistakes_submission ON student_mistakes(student_user_id, submission_id);

-- 3. Personalized "举一反三" Practice Sessions
CREATE TABLE IF NOT EXISTS student_practice_sessions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mistake_id TEXT REFERENCES student_mistakes(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  knowledge_point TEXT NOT NULL,
  title TEXT NOT NULL,
  questions_json TEXT NOT NULL DEFAULT '[]',
  answers_json TEXT NOT NULL DEFAULT '[]',
  score DOUBLE PRECISION,
  max_score INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  ai_provider TEXT,
  ai_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_student_practice_student ON student_practice_sessions(student_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_student_practice_mistake ON student_practice_sessions(mistake_id, created_at DESC);

-- 4. Socratic AI Tutor Sessions & Messages (AI 苏格拉底启发式学伴)
CREATE TABLE IF NOT EXISTS student_tutor_sessions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  assignment_id TEXT REFERENCES assignments(id) ON DELETE SET NULL,
  mistake_id TEXT REFERENCES student_mistakes(id) ON DELETE SET NULL,
  locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (locale IN ('zh-CN', 'en')),
  ai_provider TEXT,
  ai_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_tutor_sessions_student ON student_tutor_sessions(student_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS student_tutor_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES student_tutor_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  hint_level INTEGER NOT NULL DEFAULT 0,
  ai_provider TEXT,
  ai_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_tutor_messages_session ON student_tutor_messages(session_id, created_at ASC);

-- 5. Idempotent demo seed data for Student Learning Hub (only when demo school/student exist)
INSERT INTO student_mistakes (
  id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
  subject, knowledge_point, question_text, student_answer, correct_answer,
  error_reason, difficulty, mastery_status, notes, source_type, practice_count
)
SELECT
  'mst_demo_01',
  'sch_triedu_01',
  'usr_student_01',
  'cls_mid_8a',
  'crs_math_8a',
  'asg_01',
  'sub_01',
  '数学 / Mathematics',
  '一次函数斜率与象限判断',
  '已知一次函数 y = kx + b 经过第二、三、四象限，判断 k 与 b 的符号。',
  'k > 0, b < 0',
  'k < 0, b < 0（图像从左到右下降，且与 y 轴负半轴相交）',
  '混淆了斜率 k 的正负与函数增减性的对应关系',
  'medium',
  'reviewing',
  '画草图先看截距 b（与 y 轴交点），再看图像走向确定 k。',
  'submission',
  1
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM subjects_courses WHERE id = 'crs_math_8a')
  AND EXISTS (SELECT 1 FROM assignments WHERE id = 'asg_01')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_mistakes (
  id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
  subject, knowledge_point, question_text, student_answer, correct_answer,
  error_reason, difficulty, mastery_status, notes, source_type, practice_count
)
SELECT
  'mst_demo_02',
  'sch_triedu_01',
  'usr_student_01',
  'cls_mid_8a',
  'crs_phys_8a',
  'asg_02',
  NULL,
  '物理 / Physics',
  '阿基米德原理与排开液体体积',
  '实心铁块完全浸没在水中后继续下沉，它受到的浮力如何变化？',
  '深度增加，浮力变大',
  '浮力不变（完全浸没后 V排 不再变化，F浮 = ρ液 g V排 保持不变）',
  '将液体压强随深度增大与浮力公式混淆',
  'easy',
  'unmastered',
  '浮力只看 ρ液 和 V排，与浸没深度无关！',
  'manual',
  0
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM subjects_courses WHERE id = 'crs_phys_8a')
  AND EXISTS (SELECT 1 FROM assignments WHERE id = 'asg_02')
ON CONFLICT DO NOTHING;

INSERT INTO student_tutor_sessions (
  id, school_id, student_user_id, title, subject, class_id, assignment_id, mistake_id, locale, ai_provider, ai_model
)
SELECT
  'tut_demo_01',
  'sch_triedu_01',
  'usr_student_01',
  '一次函数象限与斜率思路引导',
  '数学 / Mathematics',
  'cls_mid_8a',
  'asg_01',
  'mst_demo_01',
  'zh-CN',
  'workers-ai',
  '@cf/meta/llama-3.1-8b-instruct'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM assignments WHERE id = 'asg_01')
  AND EXISTS (SELECT 1 FROM student_mistakes WHERE id = 'mst_demo_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_tutor_messages (
  id, session_id, role, content, hint_level, ai_provider, ai_model
)
SELECT
  'tmsg_demo_01',
  'tut_demo_01',
  'user',
  '老师，我总是分不清一次函数经过二、三、四象限时 k 和 b 谁是正谁是负，能一步步引导我吗？',
  0,
  NULL,
  NULL
WHERE EXISTS (SELECT 1 FROM student_tutor_sessions WHERE id = 'tut_demo_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_tutor_messages (
  id, session_id, role, content, hint_level, ai_provider, ai_model
)
SELECT
  'tmsg_demo_02',
  'tut_demo_01',
  'assistant',
  '很好的问题！我们不急着背结论，先一步步在脑海里画一条直线：

1. 第一步（看截距 b）：直线经过第二、三、四象限，但不经过第一象限。你想想，它和 y 轴的交点 (0, b) 会落在原点的上方还是下方？由此可以判断 b 的符号是什么？
2. 第二步（看走势 k）：从左往右看，这条直线是从第二象限走向第四象限，它是“上坡”还是“下坡”？

试着先回答第 1 步，告诉我你判断的 b 的符号！',
  1,
  'workers-ai',
  '@cf/meta/llama-3.1-8b-instruct'
WHERE EXISTS (SELECT 1 FROM student_tutor_sessions WHERE id = 'tut_demo_01')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_student_mistakes_updated_at ON student_mistakes;
CREATE TRIGGER trg_student_mistakes_updated_at
  BEFORE UPDATE ON student_mistakes
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_student_tutor_sessions_updated_at ON student_tutor_sessions;
CREATE TRIGGER trg_student_tutor_sessions_updated_at
  BEFORE UPDATE ON student_tutor_sessions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
