-- TriEduOS Phase 2 Teacher Super Workbench & School Operations Migration
-- Forward migration compatible with `wrangler d1 migrations apply --remote`
-- Builds cleanly on 0001_initial_schema.sql, 0002_seed_demo_data.sql, and 0003_auth_and_invites.sql
-- 1. Extend existing tables with Phase 2 columns
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS assignment_type TEXT NOT NULL DEFAULT 'homework' CHECK (assignment_type IN ('homework', 'quiz'));
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS questions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS rubric_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_suggested_score DOUBLE PRECISION;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_feedback_json TEXT;

ALTER TABLE announcements ADD COLUMN IF NOT EXISTS is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1));

-- 2. Structured K12 Lesson Plans (AI Lesson Prep Studio)
CREATE TABLE IF NOT EXISTS lesson_plans (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('elementary', 'middle', 'high')),
  grade_level INTEGER NOT NULL CHECK (grade_level BETWEEN 1 AND 12),
  subject TEXT NOT NULL,
  topic TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 45 CHECK (duration_minutes BETWEEN 10 AND 240),
  objectives_json TEXT NOT NULL DEFAULT '[]',
  key_points_json TEXT NOT NULL DEFAULT '[]',
  difficult_points_json TEXT NOT NULL DEFAULT '[]',
  teaching_flow_json TEXT NOT NULL DEFAULT '[]',
  differentiated_exercises_json TEXT NOT NULL DEFAULT '[]',
  attachment_keys_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  ai_provider TEXT,
  ai_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lesson_plans_teacher ON lesson_plans(teacher_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_lesson_plans_class ON lesson_plans(class_id, updated_at DESC);

-- 3. Class Weekly Timetable Slots
CREATE TABLE IF NOT EXISTS class_timetable_slots (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week TEXT NOT NULL CHECK (day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')),
  period_label TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  subject TEXT NOT NULL,
  room TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_timetable_class_day ON class_timetable_slots(class_id, day_of_week, start_time);

-- 4. Idempotent demo seed data for Teacher Workbench (only when demo school/class/teacher exist)
INSERT INTO lesson_plans (
  id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic, duration_minutes,
  objectives_json, key_points_json, difficult_points_json, teaching_flow_json,
  differentiated_exercises_json, attachment_keys_json, notes, ai_provider, ai_model
)
SELECT
  'lp_demo_01',
  'sch_triedu_01',
  'cls_mid_8a',
  'usr_teacher_01',
  'middle',
  8,
  '数学 / Mathematics',
  '一次函数的图像与性质 (Linear Functions & Slope)',
  45,
  '["理解一次函数 y=kx+b 的斜率 k 与截距 b 的几何意义","能够通过两点法快速绘制一次函数图像","运用一次函数解决行程与费用等生活建模问题"]',
  '["斜率 k 决定函数增减性与倾斜程度","截距 b 决定图像与 y 轴的交点位置"]',
  '["参数 k、b 符号变化与象限分布的综合判断","将实际应用题抽象为分段一次函数模型"]',
  '[{"phase":"情境导入","durationMinutes":5,"activity":"通过出租车计费情境引出 y=kx+b 关系式"},{"phase":"探究新知","durationMinutes":15,"activity":"小组描点画图，对比 k>0 与 k<0 的图像走势"},{"phase":"典例精讲","durationMinutes":15,"activity":"待定系数法求解析式及图像交点分析"},{"phase":"分层检测与小结","durationMinutes":10,"activity":"完成随堂 3 题分层练习并归纳思维导图"}]',
  '[{"level":"foundation","prompt":"已知一次函数 y=2x-3，求图像与坐标轴的两个交点坐标。","hint":"分别令 x=0 与 y=0 求解。"},{"level":"standard","prompt":"若一次函数经过点 A(1,3) 和 B(-1,-1)，求解析式并判断经过的象限。","hint":"使用待定系数法列二元一次方程组。"},{"level":"challenge","prompt":"设计一个阶梯电价的分段一次函数模型，并比较两套计费方案的临界点。","hint":"先确定分段区间，再联立方程求交点。"}]',
  '["schools/sch_triedu_01/lesson-materials/crs_math_8a/linear-functions-slides.pdf"]',
  '准备几何画板动态演示 k、b 滑动条效果。',
  'workers-ai',
  '@cf/meta/llama-3.1-8b-instruct'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_timetable_slots (
  id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note
)
SELECT 'tt_demo_01', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'Mon', '第1节 / P1', '08:30', '09:15', '数学 / Mathematics', 'B-204', '一次函数单元新课'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_timetable_slots (
  id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note
)
SELECT 'tt_demo_02', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'Tue', '第2节 / P2', '09:25', '10:10', '物理 / Physics', 'Lab-302', '浮力分组实验'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_timetable_slots (
  id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note
)
SELECT 'tt_demo_03', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'Wed', '第3节 / P3', '10:15', '11:00', '数学 / Mathematics', 'B-204', '习题讲评与拓展'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_timetable_slots (
  id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note
)
SELECT 'tt_demo_04', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'Thu', '第6节 / P6', '14:00', '14:45', '物理 / Physics', 'Lab-302', '阿基米德原理习题课'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

INSERT INTO class_timetable_slots (
  id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note
)
SELECT 'tt_demo_05', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'Fri', '第2节 / P2', '09:25', '10:10', '数学测验 / Math Quiz', 'B-204', '阶段性小测'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_lesson_plans_updated_at ON lesson_plans;
CREATE TRIGGER trg_lesson_plans_updated_at
  BEFORE UPDATE ON lesson_plans
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_class_timetable_slots_updated_at ON class_timetable_slots;
CREATE TRIGGER trg_class_timetable_slots_updated_at
  BEFORE UPDATE ON class_timetable_slots
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
