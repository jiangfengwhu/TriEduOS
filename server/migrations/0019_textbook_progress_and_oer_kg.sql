-- TriEduOS Loop 8 Migration 0019: Textbook Chapter Progress/Bookmarks, Knowledge Graph DAG + BKT, & OER Compliance Bank
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- 1. Student Textbook Chapter Progress & Bookmarks
CREATE TABLE IF NOT EXISTS student_chapter_progress (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES textbook_chapters(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'mastered')),
  is_bookmarked INTEGER NOT NULL DEFAULT 0 CHECK (is_bookmarked IN (0, 1)),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(student_user_id, chapter_id)
);

CREATE INDEX IF NOT EXISTS idx_student_chapter_progress_book
  ON student_chapter_progress(student_user_id, textbook_id);

-- 2. Extend student_practice_sessions with optional textbook/chapter provenance
ALTER TABLE student_practice_sessions ADD COLUMN IF NOT EXISTS textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL;
ALTER TABLE student_practice_sessions ADD COLUMN IF NOT EXISTS chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL;

-- 3. Knowledge Graph DAG Entities & Prerequisite Edges
CREATE TABLE IF NOT EXISTS knowledge_nodes (
  id TEXT PRIMARY KEY,
  subject_code TEXT NOT NULL,
  subject_zh TEXT NOT NULL,
  subject_en TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'middle' CHECK (stage IN ('elementary', 'middle', 'high')),
  grade_level INTEGER NOT NULL DEFAULT 8 CHECK (grade_level BETWEEN 1 AND 12),
  textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL,
  chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL,
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_subject ON knowledge_nodes(subject_code, stage, grade_level);

CREATE TABLE IF NOT EXISTS knowledge_edges (
  id TEXT PRIMARY KEY,
  source_node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL DEFAULT 'prerequisite' CHECK (relation_type IN ('prerequisite', 'related')),
  weight DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(source_node_id, target_node_id),
  CHECK (source_node_id != target_node_id)
);

CREATE INDEX IF NOT EXISTS idx_knowledge_edges_source ON knowledge_edges(source_node_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_edges_target ON knowledge_edges(target_node_id);

-- 4. Student Per-Node BKT Mastery State (4-parameter Bayesian Knowledge Tracing)
CREATE TABLE IF NOT EXISTS student_knowledge_mastery (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
  p_know DOUBLE PRECISION NOT NULL DEFAULT 0.25,
  p_init DOUBLE PRECISION NOT NULL DEFAULT 0.25,
  p_transit DOUBLE PRECISION NOT NULL DEFAULT 0.15,
  p_guess DOUBLE PRECISION NOT NULL DEFAULT 0.20,
  p_slip DOUBLE PRECISION NOT NULL DEFAULT 0.10,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  last_event_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(student_user_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_student_knowledge_mastery_student
  ON student_knowledge_mastery(student_user_id, p_know);

-- 5. License-Audited OER Sources & Question Bank (MIT / Apache-2.0 / CC-BY-4.0 allowlist only)
CREATE TABLE IF NOT EXISTS oer_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo_url TEXT NOT NULL DEFAULT '',
  code_license TEXT NOT NULL,
  content_license TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'rejected')),
  rejection_reason TEXT NOT NULL DEFAULT '',
  imported_count INTEGER NOT NULL DEFAULT 0,
  imported_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oer_questions (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES oer_sources(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL DEFAULT '',
  subject_code TEXT NOT NULL DEFAULT 'math',
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_text TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer_key TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  knowledge_point_routes_json TEXT NOT NULL DEFAULT '[]',
  knowledge_node_id TEXT REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
  locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (locale IN ('zh-CN', 'en')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oer_questions_source ON oer_questions(source_id, subject_code);
CREATE INDEX IF NOT EXISTS idx_oer_questions_node ON oer_questions(knowledge_node_id);

-- ============================================================================
-- 6. Idempotent Seed Data: Initial K12 Knowledge Graph DAG & TAL-SCQ5K (MIT) Sample
-- ============================================================================

INSERT INTO knowledge_nodes (
  id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description
) VALUES
('kn_math_rational_ops', 'math', '数学', 'Mathematics', '有理数与代数式运算', 'Rational Numbers & Algebraic Operations', 'middle', 7, 'easy', '掌握有理数四则运算、去括号与合并同类项。'),
('kn_math_linear_eq', 'math', '数学', 'Mathematics', '一元一次方程求解', 'Solving Linear Equations', 'middle', 7, 'easy', '熟练移项、去分母解一元一次方程并检验解。'),
('kn_math_coord_plane', 'math', '数学', 'Mathematics', '平面直角坐标系', 'Cartesian Coordinate Plane', 'middle', 8, 'easy', '理解象限划分、点坐标符号特征与对称变换。'),
('kn_math_linear_func', 'math', '数学', 'Mathematics', '一次函数斜率与象限判断', 'Linear Function Slope & Quadrants', 'middle', 8, 'medium', '理解 y=kx+b 中 k 与 b 对图像走向和象限分布的影响。'),
('kn_math_linear_model', 'math', '数学', 'Mathematics', '分段一次函数建模', 'Piecewise Linear Modeling', 'middle', 8, 'hard', '将行程、阶梯计费等实际问题抽象为分段一次函数求交点。'),
('kn_math_rational_expr', 'math', '数学', 'Mathematics', '分式有意义条件与约分', 'Rational Expressions & Simplification', 'middle', 8, 'medium', '判断分母不为零条件，利用因式分解进行约分与通分。'),
('kn_math_rational_eq', 'math', '数学', 'Mathematics', '分式方程与增根检验', 'Rational Equations & Extraneous Roots', 'middle', 8, 'hard', '去分母化为整式方程并规范验根排除增根。'),
('kn_phy_density', 'physics', '物理', 'Physics', '质量与密度计算', 'Mass & Density', 'middle', 8, 'easy', '理解密度公式 ρ=m/V 及单位换算。'),
('kn_phy_liquid_pressure', 'physics', '物理', 'Physics', '液体压强与深度关系', 'Hydrostatic Pressure', 'middle', 8, 'medium', '掌握 p=ρgh 公式，区分液体压强与固体压强。'),
('kn_phy_archimedes', 'physics', '物理', 'Physics', '阿基米德原理与排开液体体积', 'Archimedes Principle & Buoyancy', 'middle', 8, 'medium', '理解 F浮=ρ液gV排，明确完全浸没后浮力与深度无关。')
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight) VALUES
('ke_01', 'kn_math_rational_ops', 'kn_math_linear_eq', 'prerequisite', 1.0),
('ke_02', 'kn_math_linear_eq', 'kn_math_linear_func', 'prerequisite', 1.0),
('ke_03', 'kn_math_coord_plane', 'kn_math_linear_func', 'prerequisite', 1.0),
('ke_04', 'kn_math_linear_func', 'kn_math_linear_model', 'prerequisite', 1.0),
('ke_05', 'kn_math_rational_ops', 'kn_math_rational_expr', 'prerequisite', 1.0),
('ke_06', 'kn_math_linear_eq', 'kn_math_rational_eq', 'prerequisite', 1.0),
('ke_07', 'kn_math_rational_expr', 'kn_math_rational_eq', 'prerequisite', 1.0),
('ke_08', 'kn_phy_density', 'kn_phy_liquid_pressure', 'prerequisite', 1.0),
('ke_09', 'kn_phy_density', 'kn_phy_archimedes', 'prerequisite', 1.0),
('ke_10', 'kn_phy_liquid_pressure', 'kn_phy_archimedes', 'prerequisite', 0.8)
ON CONFLICT DO NOTHING;

-- Seed initial BKT mastery for demo student (only when demo school/student exist)
INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_01', 'sch_triedu_01', 'usr_student_01', 'kn_math_rational_ops', 0.88, 6, 5
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_02', 'sch_triedu_01', 'usr_student_01', 'kn_math_linear_eq', 0.78, 5, 4
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_03', 'sch_triedu_01', 'usr_student_01', 'kn_math_coord_plane', 0.42, 4, 2
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_04', 'sch_triedu_01', 'usr_student_01', 'kn_math_linear_func', 0.38, 4, 1
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_05', 'sch_triedu_01', 'usr_student_01', 'kn_math_linear_model', 0.31, 2, 0
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_06', 'sch_triedu_01', 'usr_student_01', 'kn_phy_density', 0.84, 5, 4
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_07', 'sch_triedu_01', 'usr_student_01', 'kn_phy_liquid_pressure', 0.51, 3, 2
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

INSERT INTO student_knowledge_mastery (
  id, school_id, student_user_id, node_id, p_know, attempts, correct_count
)
SELECT 'skm_demo_08', 'sch_triedu_01', 'usr_student_01', 'kn_phy_archimedes', 0.35, 3, 1
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01') AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_student_01')
ON CONFLICT DO NOTHING;

-- Seed approved OER source: math-eval/TAL-SCQ5K (MIT License)
INSERT INTO oer_sources (
  id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count
) VALUES (
  'oer_tal_scq5k',
  'math-eval/TAL-SCQ5K',
  'https://github.com/math-eval/TAL-SCQ5K',
  'MIT',
  'MIT',
  'approved',
  '',
  3
)
ON CONFLICT DO NOTHING;

INSERT INTO oer_questions (
  id, source_id, external_id, subject_code, difficulty, question_text, options_json, answer_key, explanation, knowledge_point_routes_json, knowledge_node_id, locale
) VALUES
(
  'oerq_tal_001',
  'oer_tal_scq5k',
  'TAL-CN-001',
  'math',
  'medium',
  '已知一次函数 $y = kx + b$ 的图像经过第一、三、四象限，则下列判断正确的是（  ）',
  '["A. $k > 0, b > 0$","B. $k > 0, b < 0$","C. $k < 0, b > 0$","D. $k < 0, b < 0$"]',
  'B',
  '图像经过第一、三象限说明 $k > 0$；经过第四象限且不经过第二象限说明与 $y$ 轴交于负半轴，即 $b < 0$。',
  '["初中数学->函数->一次函数->一次函数斜率与象限判断"]',
  'kn_math_linear_func',
  'zh-CN'
),
(
  'oerq_tal_002',
  'oer_tal_scq5k',
  'TAL-CN-002',
  'math',
  'easy',
  '若分式 $\\frac{x - 2}{x + 3}$ 的值为 $0$，则 $x$ 的值为（  ）',
  '["A. $2$","B. $-3$","C. $2$ 或 $-3$","D. $0$"]',
  'A',
  '分式值为 $0$ 需满足分子 $x - 2 = 0$ 且分母 $x + 3 \\neq 0$，解得 $x = 2$。',
  '["初中数学->代数式->分式->分式有意义条件与约分"]',
  'kn_math_rational_expr',
  'zh-CN'
),
(
  'oerq_tal_003',
  'oer_tal_scq5k',
  'TAL-CN-003',
  'math',
  'hard',
  '解分式方程 $\\frac{1}{x-1} = \\frac{2}{x^2-1}$ 时，去分母后求得的解需要检验，原方程的解为（  ）',
  '["A. $x = 1$","B. $x = -1$","C. $x = 2$","D. 无解"]',
  'D',
  '两边同乘 $(x-1)(x+1)$ 得 $x + 1 = 2$，即 $x = 1$；代入最简公分母得 $x - 1 = 0$，故 $x = 1$ 是增根，原方程无解。',
  '["初中数学->方程->分式方程->分式方程与增根检验"]',
  'kn_math_rational_eq',
  'zh-CN'
)
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_student_chapter_progress_updated_at ON student_chapter_progress;
CREATE TRIGGER trg_student_chapter_progress_updated_at
  BEFORE UPDATE ON student_chapter_progress
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_student_knowledge_mastery_updated_at ON student_knowledge_mastery;
CREATE TRIGGER trg_student_knowledge_mastery_updated_at
  BEFORE UPDATE ON student_knowledge_mastery
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_oer_sources_updated_at ON oer_sources;
CREATE TRIGGER trg_oer_sources_updated_at
  BEFORE UPDATE ON oer_sources
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
