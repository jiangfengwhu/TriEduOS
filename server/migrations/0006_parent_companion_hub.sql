-- TriEduOS Phase 4 Parent Super Companion & Home-School Communication Hub Migration
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- Builds cleanly on 0001_initial_schema.sql through 0005_student_learning_hub.sql.

-- 1. Persisted AI Weekly Learning Reports per bound child (AI 学情周报与家庭辅导建议)
CREATE TABLE IF NOT EXISTS parent_weekly_reports (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (locale IN ('zh-CN', 'en')),
  week_start TEXT NOT NULL,
  week_end TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  highlights_json TEXT NOT NULL DEFAULT '[]',
  weak_points_json TEXT NOT NULL DEFAULT '[]',
  study_habits_json TEXT NOT NULL DEFAULT '[]',
  parent_tips_json TEXT NOT NULL DEFAULT '[]',
  metrics_snapshot_json TEXT NOT NULL DEFAULT '{}',
  ai_provider TEXT,
  ai_model TEXT,
  used_fallback INTEGER NOT NULL DEFAULT 0 CHECK (used_fallback IN (0, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_parent_weekly_reports_student
  ON parent_weekly_reports(student_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_parent_weekly_reports_parent
  ON parent_weekly_reports(parent_user_id, student_user_id, created_at DESC);

-- 2. Helpful indexes on existing home_school_messages for thread & unread queries
CREATE INDEX IF NOT EXISTS idx_messages_student_created
  ON home_school_messages(student_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_recipient_unread
  ON home_school_messages(recipient_user_id, read_at);

-- 3. Idempotent demo seed weekly report (only when demo school/parent/student exist)
INSERT INTO parent_weekly_reports (
  id, school_id, student_user_id, parent_user_id, locale, week_start, week_end,
  title, summary, highlights_json, weak_points_json, study_habits_json,
  parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
)
SELECT
  'pwr_demo_01',
  'sch_triedu_01',
  'usr_student_01',
  'usr_parent_01',
  'zh-CN',
  '2026-12-17',
  '2026-12-23',
  '张宇涵 本周学情周报 · 2026-12-17 ~ 2026-12-23',
  '本周宇涵整体学习状态积极稳健：数学「一次函数图像与斜率练习」取得 94 分的优秀成绩，课堂发言主动；物理实验报告已按时提交。需要重点关注的是错题本中仍有 2 道待巩固知识点（一次函数象限判断与阿基米德浮力原理），以及英语短文写作尚未提交，建议周末结合错题复盘与英语写作做轻量化陪伴。',
  '["数学一次函数练习获得 94 分，待定系数法运用规范，获林梅老师肯定","课堂出勤整体良好，多数时间按时到校且积极参与互动","能够主动将错题录入错题本并开始复盘一次函数相关知识点"]',
  '["数学「一次函数斜率与象限判断」处于复习中，需警惕 k 与 b 符号混淆","物理「阿基米德原理与排开液体体积」尚未掌握，容易与液体压强随深度变化混淆","英语 Unit 5 校园科技短文写作待完成，注意截止时间"]',
  '["近期 3 天考勤中出勤 2 次、雨天早自习迟到 1 次，整体守时意识较强","作业提交节奏较稳定，已完成 2/3 项近期任务，建议提前规划写作类作业时间"]',
  '["周末安排 15 分钟请孩子当「小老师」，用草图讲解一次函数 k、b 符号判断，强化理解而非死记硬背","结合生活实例（如铁块沉入水中）聊一聊浮力只与排开液体体积有关，帮助区分压强与浮力","鼓励孩子今天先列出英语短文的 3 个中文要点，再分段翻译成英文，降低写作畏难情绪","雨天早晨可提前 10 分钟出门，减少早自习迟到带来的焦虑"]',
  '{"attendanceRate":67,"attendanceRecordsCount":3,"presentCount":2,"lateCount":1,"absentCount":0,"excusedCount":0,"averageScore":94,"completedAssignments":2,"totalAssignments":3,"gradedAssignments":1,"totalMistakes":2,"masteredMistakes":0,"reviewingMistakes":1,"unmasteredMistakes":1,"subjectBreakdown":[{"subjectZh":"数学","subjectEn":"Mathematics","completedAssignments":1,"totalAssignments":1,"gradedAssignments":1,"averageScore":94,"totalMistakes":1,"masteredMistakes":0},{"subjectZh":"物理","subjectEn":"Physics","completedAssignments":1,"totalAssignments":1,"gradedAssignments":0,"averageScore":null,"totalMistakes":1,"masteredMistakes":0},{"subjectZh":"英语","subjectEn":"English","completedAssignments":0,"totalAssignments":1,"gradedAssignments":0,"averageScore":null,"totalMistakes":0,"masteredMistakes":0}]}',
  'workers-ai',
  '@cf/meta/llama-3.1-8b-instruct',
  0,
  '2026-12-23T08:00:00.000Z'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_parent_01')
ON CONFLICT DO NOTHING;
