-- TriEduOS Phase 5: Built-in K12 Textbook Catalog & Regional Curriculum Adaptation Migration
-- Forward-only migration compatible with `wrangler d1 migrations apply --remote`
-- Builds cleanly on 0001_initial_schema.sql through 0006_parent_companion_hub.sql.
-- Copyright compliance: stores ONLY structured textbook metadata, official publisher/edition
-- mappings, school-system/grade/semester mappings, unit/section outline titles, learning
-- objectives, core knowledge points, and curriculum standard summaries.
-- 1. Supported Curriculum Regions (北京、上海、江苏、山东)
CREATE TABLE IF NOT EXISTS curriculum_regions (
  code TEXT PRIMARY KEY,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  default_school_system TEXT NOT NULL, -- '6-3' | '5-4' | '5-4 & 6-3'
  stage_note_zh TEXT NOT NULL,
  stage_note_en TEXT NOT NULL,
  description_zh TEXT NOT NULL,
  description_en TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Built-in K12 Textbook Metadata Catalog
CREATE TABLE IF NOT EXISTS textbooks (
  id TEXT PRIMARY KEY,
  region_code TEXT NOT NULL REFERENCES curriculum_regions(code) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('elementary', 'middle', 'high')),
  school_system TEXT NOT NULL CHECK (school_system IN ('6-3', '5-4', 'unified')),
  grade_level INTEGER NOT NULL CHECK (grade_level BETWEEN 1 AND 12),
  semester TEXT NOT NULL,
  semester_en TEXT NOT NULL,
  subject_code TEXT NOT NULL,
  subject_zh TEXT NOT NULL,
  subject_en TEXT NOT NULL,
  title_zh TEXT NOT NULL,
  title_en TEXT NOT NULL,
  edition_name TEXT NOT NULL,
  publisher TEXT NOT NULL,
  revision_year INTEGER NOT NULL DEFAULT 2024,
  curriculum_standard_zh TEXT NOT NULL,
  curriculum_standard_en TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbooks_region_stage_grade
  ON textbooks(region_code, stage, grade_level, subject_code);
CREATE INDEX IF NOT EXISTS idx_textbooks_subject_edition
  ON textbooks(subject_code, edition_name);

-- 3. Hierarchical Textbook Units & Sections (单元章节与课时目录大纲)
CREATE TABLE IF NOT EXISTS textbook_chapters (
  id TEXT PRIMARY KEY,
  textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES textbook_chapters(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  node_type TEXT NOT NULL CHECK (node_type IN ('unit', 'section')),
  code TEXT NOT NULL DEFAULT '',
  title_zh TEXT NOT NULL,
  title_en TEXT NOT NULL,
  learning_objectives TEXT NOT NULL DEFAULT '',
  key_points_json TEXT NOT NULL DEFAULT '[]',
  curriculum_standard TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbook_chapters_book_parent
  ON textbook_chapters(textbook_id, parent_id, sort_order);

-- 4. Class-Subject Default Textbook Bindings (班级学科默认教材绑定)
CREATE TABLE IF NOT EXISTS class_textbooks (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES grades_classes(id) ON DELETE CASCADE,
  subject_code TEXT NOT NULL,
  subject_zh TEXT NOT NULL,
  textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
  bound_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(class_id, subject_code)
);

CREATE INDEX IF NOT EXISTS idx_class_textbooks_class ON class_textbooks(class_id);
CREATE INDEX IF NOT EXISTS idx_class_textbooks_textbook ON class_textbooks(textbook_id);

-- 5. Forward-compatible Textbook / Chapter context columns on existing workflow tables
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL;
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL;

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS knowledge_points_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL;
ALTER TABLE student_mistakes ADD COLUMN IF NOT EXISTS chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL;

ALTER TABLE student_tutor_sessions ADD COLUMN IF NOT EXISTS textbook_id TEXT REFERENCES textbooks(id) ON DELETE SET NULL;
ALTER TABLE student_tutor_sessions ADD COLUMN IF NOT EXISTS chapter_id TEXT REFERENCES textbook_chapters(id) ON DELETE SET NULL;
ALTER TABLE student_tutor_sessions ADD COLUMN IF NOT EXISTS knowledge_point TEXT NOT NULL DEFAULT '';

-- ============================================================================
-- 6. Built-in Seed Data: Priority 4 Regions (北京、上海、江苏、山东)
-- ============================================================================

INSERT INTO curriculum_regions (
  code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en,
  description_zh, description_en, sort_order
) VALUES
(
  'beijing',
  '北京市',
  'Beijing',
  '6-3',
  '六三学制（小学1-6、初中7-9、高中高一至高三）',
  '6-3 System (Elementary G1-6, Middle G7-9, High G10-12)',
  '全面对接2022版义务教育课标与2019版普通高中课标，涵盖统编版文史政、北京版数学/英语/生物、人教A版高中数学、北师大版初中物理与高中英语、中图版地理等核心版本。',
  'Aligned with 2022 Compulsory & 2019 High School Curriculum Standards, featuring Unified Edition Humanities, Beijing Edition Math/English/Biology, PEP-A High School Math, BNU Physics/English, and Sinomaps Geography.',
  1
),
(
  'shanghai',
  '上海市',
  'Shanghai',
  '5-4',
  '五四学制（小学1-5、初中6-9/预初至初三、高中高一至高三）',
  '5-4 System (Elementary G1-5, Middle G6-9 / Prep-G9, High G10-12)',
  '立足上海五四学制与2024秋季新教材改版，内置统编版五四学制文史政、沪教版/上教版2024新修订数英化地以及沪科版物理、生物等上海本地权威教材目录与课标大纲。',
  'Tailored to Shanghai 5-4 schooling and the Autumn 2024 curriculum revision, featuring Unified 5-4 Humanities, Shanghai Education Press (HuJiao) Math/English/Chemistry/Geography, and HuKe Physics/Biology.',
  2
),
(
  'jiangsu',
  '江苏省',
  'Jiangsu',
  '6-3',
  '六三学制（小学1-6、初中7-9、高中高一至高三）',
  '6-3 System (Elementary G1-6, Middle G7-9, High G10-12)',
  '精准适配江苏六三学制与2024新修订教材体系，覆盖统编版文史政、苏教版小学/高中数学与高中化学、苏科版初中数理生、译林版小初高全学段英语以及沪教版初中化学、鲁教版高中地理。',
  'Adapted to Jiangsu 6-3 schooling and 2024 revisions, featuring Unified Humanities, SuJiao Elementary/High Math & Chemistry, SuKe Middle Math/Physics/Biology, Yilin K12 English, HuJiao Middle Chemistry, and LuJiao High Geography.',
  3
),
(
  'shandong',
  '山东省',
  'Shandong',
  '5-4 & 6-3',
  '五四学制与六三学制并存（按地市自动区分学制）',
  'Coexisting 5-4 & 6-3 Systems (auto-adapted by city)',
  '完整兼容山东多地市五四学制与六三学制并存特点，覆盖统编版文史政、青岛版小学数学、鲁教版五四学制初中数英化地、人教PEP/鲁科版小学英语、鲁科版初高中物理与高中化学、人教A版高中数学及外研版高中英语。',
  'Supports Shandong coexisting 5-4 and 6-3 districts with Unified Humanities, Qingdao Elementary Math, LuJiao 5-4 Middle Math/English/Chemistry/Geography, PEP/LuKe Elementary English, LuKe Physics/Chemistry, PEP-A High Math, and FLTRP High English.',
  4
)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 7. Built-in Seed Data: Regional Textbooks (Beijing / Shanghai / Jiangsu / Shandong)
-- ============================================================================

INSERT INTO textbooks (
  id, region_code, stage, school_system, grade_level, semester, semester_en,
  subject_code, subject_zh, subject_en, title_zh, title_en,
  edition_name, publisher, revision_year, curriculum_standard_zh, curriculum_standard_en
) VALUES
-- ==================== BEIJING (6-3) ====================
(
  'tb_bj_elem_3_cn_1', 'beijing', 'elementary', '6-3', 3, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文三年级上册', 'Unified Chinese Grade 3 Term 1',
  '统编版', '人民教育出版社', 2024,
  '依据《义务教育语文课程标准（2022年版）》2024秋季新修订，注重识字写字、观察习作与童话想象阅读。',
  'Revised Autumn 2024 per 2022 Compulsory Chinese Standard, emphasizing literacy, observational writing, and fable reading.'
),
(
  'tb_bj_elem_5_math_1', 'beijing', 'elementary', '6-3', 5, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '北京版数学五年级上册', 'Beijing Edition Math Grade 5 Term 1',
  '北京版', '北京出版社', 2024,
  '依据2022版义务教育数学课标，聚焦小数乘除法运算、多边形面积推导与简易方程思维启蒙。',
  'Aligned with 2022 Math Standard: decimal operations, polygon area derivation, and introductory algebraic equations.'
),
(
  'tb_bj_elem_4_en_1', 'beijing', 'elementary', '6-3', 4, '上册', 'Term 1',
  'english', '英语', 'English', '北京版英语四年级上册', 'Beijing Edition English Grade 4 Term 1',
  '北京版', '北京出版社', 2024,
  '依据2022版义务教育英语课标2024新修订，围绕校园生活与人际沟通培养听说读写综合语用能力。',
  'Revised 2024 per 2022 English Standard: everyday school communication and foundational listening/speaking/reading.'
),
(
  'tb_bj_mid_7_cn_1', 'beijing', 'middle', '6-3', 7, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文七年级上册（2024新修订）', 'Unified Chinese Grade 7 Term 1 (2024 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '2024秋季新修订七年级语文，强化整本书阅读、写景抒情散文品析与文言文基础积累。',
  'Autumn 2024 revision focusing on whole-book reading, lyrical prose appreciation, and classical Chinese foundations.'
),
(
  'tb_bj_mid_8_math_1', 'beijing', 'middle', '6-3', 8, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '北京版数学八年级上册', 'Beijing Edition Math Grade 8 Term 1',
  '北京版', '北京出版社', 2024,
  '衔接北京中考数学素养导向，系统构建分式运算、实数与二次根式、三角形全等与一次函数建模基础。',
  'Aligned with Beijing middle school assessment: rational expressions, real numbers & radicals, triangle congruence, and linear function modeling.'
),
(
  'tb_bj_mid_8_en_1', 'beijing', 'middle', '6-3', 8, '上册', 'Term 1',
  'english', '英语', 'English', '人教版英语八年级上册（Go for it!）', 'PEP English Grade 8 Term 1',
  '人教版', '人民教育出版社', 2024,
  '围绕人与自我、人与社会主题语境，强化比较级与最高级、一般将来时及语篇逻辑写作。',
  'Theme-based units covering comparatives/superlatives, future tense, and structured paragraph writing.'
),
(
  'tb_bj_mid_8_phy_1', 'beijing', 'middle', '6-3', 8, '上册', 'Term 1',
  'physics', '物理', 'Physics', '北师大版物理八年级上册（2024新修订）', 'BNU Physics Grade 8 Term 1 (2024 Rev.)',
  '北师大版', '北京师范大学出版社', 2024,
  '突出科学探究与物理实验素养，涵盖物态变化、物质性质与密度、机械运动、声现象与光现象。',
  'Inquiry-driven physics covering phase changes, density, mechanical motion, acoustics, and geometric optics.'
),
(
  'tb_bj_mid_9_chem_1', 'beijing', 'middle', '6-3', 9, '上册', 'Term 1',
  'chemistry', '化学', 'Chemistry', '人教版化学九年级上册（2024新修订）', 'PEP Chemistry Grade 9 Term 1 (2024 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '2024新修订九年级化学，构建宏观辨识与微观探析思维，涵盖空气氧气、物质构成奥秘与质量守恒定律。',
  '2024 revision connecting macroscopic observation with microscopic models: air & oxygen, atomic structure, and conservation of mass.'
),
(
  'tb_bj_mid_7_bio_1', 'beijing', 'middle', '6-3', 7, '上册', 'Term 1',
  'biology', '生物学', 'Biology', '北京版生物学七年级上册', 'Beijing Edition Biology Grade 7 Term 1',
  '北京版', '北京出版社', 2024,
  '围绕生命观念与科学探究，学习显微镜使用、细胞结构与功能、绿色植物光合作用与呼吸作用。',
  'Life science foundations: microscopy, cell structure & division, and plant photosynthesis & respiration.'
),
(
  'tb_bj_mid_7_geo_1', 'beijing', 'middle', '6-3', 7, '上册', 'Term 1',
  'geography', '地理', 'Geography', '中图版地理七年级上册', 'Sinomaps Geography Grade 7 Term 1',
  '中图版', '中国地图出版社', 2024,
  '北京地区核心初中地理版本，聚焦地球与地图、陆地与海洋分布、天气与气候区域认知。',
  'Beijing core middle school geography: Earth & maps, continents & oceans, and global weather & climate patterns.'
),
(
  'tb_bj_mid_7_hist_1', 'beijing', 'middle', '6-3', 7, '上册', 'Term 1',
  'history', '历史', 'History', '统编版中国历史七年级上册（2024新修订）', 'Unified Chinese History Grade 7 Term 1 (2024 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '依据2022版历史课标，以唯物史观与史料实证梳理史前时期至魏晋南北朝的中华文明演进。',
  'Traces Chinese civilization from prehistoric eras through Wei-Jin & Northern-Southern Dynasties with historical evidence literacy.'
),
(
  'tb_bj_mid_7_pol_1', 'beijing', 'middle', '6-3', 7, '上册', 'Term 1',
  'morality_politics', '道德与法治', 'Morality & Law', '统编版道德与法治七年级上册（2024新修订）', 'Unified Morality & Law Grade 7 Term 1 (2024 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '2024新修订七年级道德与法治，聚焦少年有梦、成长时空、珍爱生命与确立人生目标。',
  'Focuses on adolescent identity, family & teacher-student relationships, valuing life, and personal responsibility.'
),
(
  'tb_bj_high_10_math_1', 'beijing', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'math', '数学', 'Mathematics', '人教A版高中数学必修第一册', 'PEP-A High School Math Compulsory Vol. 1',
  '人教A版', '人民教育出版社', 2024,
  '依据2019版普通高中数学课标，夯实集合与常用逻辑用语、一元二次不等式、函数概念与指数对数三角函数。',
  '2019 High School Math Standard: sets & logic, quadratic inequalities, function concepts, exponential/logarithmic & trigonometric functions.'
),
(
  'tb_bj_high_10_en_1', 'beijing', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'english', '英语', 'English', '北师大版高中英语必修第一册', 'BNU High School English Compulsory Vol. 1',
  '北师大版', '北京师范大学出版社', 2024,
  '北京高中主流英语版本，围绕生活选择、体育健康与节日文化深化语篇分析与批判性表达。',
  'Beijing mainstream high school English focusing on Life Choices, Sports & Fitness, and Celebrations.'
),
(
  'tb_bj_high_10_phy_1', 'beijing', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'physics', '物理', 'Physics', '人教版高中物理必修第一册', 'PEP High School Physics Compulsory Vol. 1',
  '人教版', '人民教育出版社', 2024,
  '构建高中力学核心模型，涵盖质点运动描述、匀变速直线运动、相互作用力与牛顿运动定律。',
  'Core high school mechanics: kinematics, uniform acceleration, forces & equilibrium, and Newton laws of motion.'
),
(
  'tb_bj_high_10_geo_1', 'beijing', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'geography', '地理', 'Geography', '中图版高中地理必修第一册', 'Sinomaps High School Geography Compulsory Vol. 1',
  '中图版', '中国地图出版社', 2024,
  '北京高中地理主力版本，系统阐释宇宙中的地球、大气圈与水圈循环、地貌演化与自然灾害防灾。',
  'Earth in the universe, atmospheric & hydrological cycles, landforms, and natural hazard mitigation.'
),

-- ==================== SHANGHAI (5-4) ====================
(
  'tb_sh_elem_3_cn_1', 'shanghai', 'elementary', '5-4', 3, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文（五四学制）三年级上册', 'Unified Chinese (5-4 System) Grade 3 Term 1',
  '统编版·五四学制', '人民教育出版社', 2024,
  '适配上海五四学制小学阶段进度，强化阅读策略、口语交际与观察日记表达训练。',
  'Adapted to Shanghai 5-4 elementary pacing with reading strategies, oral communication, and observational writing.'
),
(
  'tb_sh_elem_5_math_1', 'shanghai', 'elementary', '5-4', 5, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '沪教版数学（五四学制）五年级上册', 'HuJiao Math (5-4 System) Grade 5 Term 1',
  '沪教版', '上海教育出版社', 2024,
  '上海五四学制小学毕业学年核心册次，重点突破小数乘除、平均数统计、简易方程与几何图形面积。',
  'Shanghai 5-4 capstone elementary year: decimal arithmetic, statistical averages, equations, and geometric areas.'
),
(
  'tb_sh_elem_4_en_1', 'shanghai', 'elementary', '5-4', 4, '上册', 'Term 1',
  'english', '英语', 'English', '沪教版/上教版英语四年级上册（2024新修订）', 'HuJiao English Grade 4 Term 1 (2024 Rev.)',
  '沪教版/上教版', '上海教育出版社', 2024,
  '2024秋季上海新修订小学英语，注重情境对话、自然拼读与跨文化主题阅读。',
  'Autumn 2024 Shanghai revision focusing on situational dialogues, phonics, and cross-cultural reading.'
),
(
  'tb_sh_mid_6_math_1', 'shanghai', 'middle', '5-4', 6, '上册（预初）', 'Term 1 (Prep)',
  'math', '数学', 'Mathematics', '沪教版数学（五四学制）六年级上册（2024新教材）', 'HuJiao Math (5-4 System) Grade 6 Prep Term 1 (2024 New)',
  '沪教版', '上海教育出版社', 2024,
  '上海五四学制预备年级（六年级）2024全新修订教材，涵盖有理数、简单代数式、一元一次方程与圆和扇形。',
  'Shanghai 5-4 Grade 6 (Prep) 2024 new textbook: rational numbers, algebraic expressions, linear equations, and circles & sectors.'
),
(
  'tb_sh_mid_7_en_1', 'shanghai', 'middle', '5-4', 7, '上册', 'Term 1',
  'english', '英语', 'English', '沪教版/上教版英语七年级上册（2024新修订）', 'HuJiao English Grade 7 Term 1 (2024 Rev.)',
  '沪教版/上教版', '上海教育出版社', 2024,
  '贴合上海初中英语新课标，围绕城市生活、科技探索与环保实践训练阅读推理与多模态表达。',
  'Aligned with Shanghai middle school English: urban life, science & technology, and sustainability reading/writing.'
),
(
  'tb_sh_mid_8_phy_1', 'shanghai', 'middle', '5-4', 8, '上册', 'Term 1',
  'physics', '物理', 'Physics', '沪教版/沪科版物理八年级上册', 'HuKe Physics Grade 8 Term 1',
  '沪教版/沪科版', '上海科学技术出版社', 2024,
  '依据上海初中物理课标，系统探究声、光反射与折射、机械运动与力的相互作用实验。',
  'Shanghai middle school physics covering acoustics, reflection & refraction of light, motion, and forces.'
),
(
  'tb_sh_mid_9_chem_1', 'shanghai', 'middle', '5-4', 9, '上册', 'Term 1',
  'chemistry', '化学', 'Chemistry', '沪教版化学九年级上册', 'HuJiao Chemistry Grade 9 Term 1',
  '沪教版', '上海教育出版社', 2024,
  '上海本土化学体系，涵盖化学的魅力、浩瀚的大气、走进溶液世界与燃料及其燃烧。',
  'Shanghai chemistry curriculum: foundations of chemistry, atmosphere & oxygen, aqueous solutions, and combustion.'
),
(
  'tb_sh_mid_7_bio_1', 'shanghai', 'middle', '5-4', 7, '上册', 'Term 1',
  'biology', '生物学', 'Biology', '沪教版/沪科版生物学七年级上册', 'HuKe Biology Grade 7 Term 1',
  '沪教版/沪科版', '上海科学技术出版社', 2024,
  '上海初中生命科学核心册次，涵盖生物体结构层次、生态系统与人体健康基础。',
  'Shanghai life science core: biological organization, ecosystems, and human physiology foundations.'
),
(
  'tb_sh_mid_6_geo_1', 'shanghai', 'middle', '5-4', 6, '上册（预初）', 'Term 1 (Prep)',
  'geography', '地理', 'Geography', '沪教版地理六年级上册', 'HuJiao Geography Grade 6 Prep Term 1',
  '沪教版', '上海教育出版社', 2024,
  '上海五四学制预初地理启蒙，聚焦中国疆域人口、地形地势、河流湖泊与上海本土乡土地理。',
  'Shanghai Prep-year geography: China territory, landforms, rivers, and local Shanghai urban geography.'
),
(
  'tb_sh_mid_7_hist_1', 'shanghai', 'middle', '5-4', 7, '上册', 'Term 1',
  'history', '历史', 'History', '统编版中国历史（五四学制）七年级上册', 'Unified Chinese History (5-4) Grade 7 Term 1',
  '统编版·五四学制', '人民教育出版社', 2024,
  '适配上海五四学制历史课程进度，以史料研读与时间轴梳理隋唐至明清社会演进。',
  'Shanghai 5-4 history pacing covering Sui-Tang through Ming-Qing periods with primary source analysis.'
),
(
  'tb_sh_high_10_math_1', 'shanghai', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'math', '数学', 'Mathematics', '沪教版高中数学必修第一册', 'HuJiao High School Math Compulsory Vol. 1',
  '沪教版', '上海教育出版社', 2024,
  '上海新高考数学核心必修册，涵盖集合与逻辑、等式与不等式、幂指数与对数函数及函数基本性质。',
  'Shanghai Gaokao core math: sets & logic, equalities & inequalities, power/exponential/log functions, and function properties.'
),
(
  'tb_sh_high_10_phy_1', 'shanghai', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'physics', '物理', 'Physics', '沪科版高中物理必修第一册', 'HuKe High School Physics Compulsory Vol. 1',
  '沪科版', '上海科学技术出版社', 2024,
  '结合上海等级考物理实验要求，涵盖直线运动、相互作用与力的平衡、牛顿运动定律及超重失重。',
  'Aligned with Shanghai physics grading exam: kinematics, force equilibrium, and Newton laws of motion.'
),

-- ==================== JIANGSU (6-3) ====================
(
  'tb_js_elem_4_cn_1', 'jiangsu', 'elementary', '6-3', 4, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文四年级上册', 'Unified Chinese Grade 4 Term 1',
  '统编版', '人民教育出版社', 2024,
  '依据2022版义务教育语文课标，注重提问策略、连续观察习作与神话故事批注阅读。',
  '2022 Chinese Standard: questioning strategies, continuous observation writing, and annotated mythology reading.'
),
(
  'tb_js_elem_5_math_1', 'jiangsu', 'elementary', '6-3', 5, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '苏教版数学五年级上册', 'SuJiao Math Grade 5 Term 1',
  '苏教版', '江苏凤凰教育出版社', 2024,
  '江苏小学主流版本，涵盖负数初步认识、多边形面积、小数的意义与性质及用字母表示数。',
  'Jiangsu elementary math: intro to negative numbers, polygon areas, decimal concepts, and algebraic notation.'
),
(
  'tb_js_elem_5_en_1', 'jiangsu', 'elementary', '6-3', 5, '上册', 'Term 1',
  'english', '英语', 'English', '译林版英语五年级上册（2024新修订）', 'Yilin English Grade 5 Term 1 (2024 Rev.)',
  '译林版', '译林出版社', 2024,
  '江苏小初高全学段核心英语版本，以 Story time 与 Fun time 培养语篇理解与真实情境交际。',
  'Jiangsu K12 Yilin English series featuring Story time and communicative tasks.'
),
(
  'tb_js_mid_8_math_1', 'jiangsu', 'middle', '6-3', 8, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '苏科版数学八年级上册（2024新修订）', 'SuKe Math Grade 8 Term 1 (2024 Rev.)',
  '苏科版', '江苏凤凰科学技术出版社', 2024,
  '江苏初中数学权威版本，涵盖全等三角形、轴对称图形、勾股定理、实数、平面直角坐标系与一次函数。',
  'Jiangsu core middle school math: congruent triangles, symmetry, Pythagorean theorem, real numbers, coordinates, and linear functions.'
),
(
  'tb_js_mid_8_en_1', 'jiangsu', 'middle', '6-3', 8, '上册', 'Term 1',
  'english', '英语', 'English', '译林版英语八年级上册（2024新修订）', 'Yilin English Grade 8 Term 1 (2024 Rev.)',
  '译林版', '译林出版社', 2024,
  '2024新修订译林版初中英语，围绕校园友谊、DIY实践、自然保护深化语篇阅读与任务型写作。',
  '2024 revised Yilin middle school English focusing on friendship, school life, DIY projects, and wildlife conservation.'
),
(
  'tb_js_mid_8_phy_1', 'jiangsu', 'middle', '6-3', 8, '上册', 'Term 1',
  'physics', '物理', 'Physics', '苏科版物理八年级上册（2024新修订）', 'SuKe Physics Grade 8 Term 1 (2024 Rev.)',
  '苏科版', '江苏凤凰科学技术出版社', 2024,
  '强调从生活走向物理、从物理走向社会，涵盖声现象、物态变化、光现象、透镜成像与物体运动。',
  'Experimental physics covering sound, phase changes, light, lens imaging, and kinematics.'
),
(
  'tb_js_mid_9_chem_1', 'jiangsu', 'middle', '6-3', 9, '上册', 'Term 1',
  'chemistry', '化学', 'Chemistry', '沪教版化学九年级上册（江苏适用）', 'HuJiao Chemistry Grade 9 Term 1 (Jiangsu)',
  '沪教版', '上海教育出版社', 2024,
  '江苏多地市初中化学选用版本，聚焦开启化学之门、身边的化学物质、物质构成的奥秘与认识化学变化。',
  'Widely adopted in Jiangsu middle schools: intro to chemistry, everyday substances, atomic models, and chemical reactions.'
),
(
  'tb_js_mid_7_bio_1', 'jiangsu', 'middle', '6-3', 7, '上册', 'Term 1',
  'biology', '生物学', 'Biology', '苏科版生物学七年级上册', 'SuKe Biology Grade 7 Term 1',
  '苏科版', '江苏凤凰科学技术出版社', 2024,
  '江苏初中生物主力版本，涵盖走进生命世界、生态系统、生物体的细胞结构与绿色植物生理活动。',
  'Jiangsu middle school biology: ecosystems, cellular organization, and green plant physiology.'
),
(
  'tb_js_mid_7_geo_1', 'jiangsu', 'middle', '6-3', 7, '上册', 'Term 1',
  'geography', '地理', 'Geography', '人教版地理七年级上册（2024新修订）', 'PEP Geography Grade 7 Term 1 (2024 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版地理课标2024新修订，构建地球与地图、陆地海洋、天气气候与世界居民发展认知。',
  '2024 revised PEP Geography: Earth & maps, oceans & continents, climate zones, and human geography.'
),
(
  'tb_js_high_10_math_1', 'jiangsu', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'math', '数学', 'Mathematics', '苏教版高中数学必修第一册', 'SuJiao High School Math Compulsory Vol. 1',
  '苏教版', '江苏凤凰教育出版社', 2024,
  '江苏新高考数学核心版本，覆盖集合、常用逻辑用语、不等式、指对数运算、函数概念与三角函数。',
  'Jiangsu high school math: sets, logic, inequalities, exponential/log operations, functions, and trigonometry.'
),
(
  'tb_js_high_10_en_1', 'jiangsu', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'english', '英语', 'English', '译林版高中英语必修第一册', 'Yilin High School English Compulsory Vol. 1',
  '译林版', '译林出版社', 2024,
  '江苏高中全覆盖译林版，围绕高中启航、亲子沟通、真挚友谊与健康审美提升读后续写与思辨能力。',
  'Jiangsu universal high school English: Back to School, Teenagers & Parents, Friendship, and Healthy Living.'
),
(
  'tb_js_high_10_chem_1', 'jiangsu', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'chemistry', '化学', 'Chemistry', '苏教版高中化学必修第一册', 'SuJiao High School Chemistry Compulsory Vol. 1',
  '苏教版', '江苏凤凰教育出版社', 2024,
  '江苏高中化学核心版本，涵盖物质的分类与转化、研究物质的方法（物质的量）、氯溴碘及钠镁元素化合物。',
  'Jiangsu high school chemistry: classification of matter, mole & stoichiometry, halogens, and alkali/alkaline-earth metals.'
),
(
  'tb_js_high_10_geo_1', 'jiangsu', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'geography', '地理', 'Geography', '鲁教版高中地理必修第一册（江苏适用）', 'LuJiao High School Geography Compulsory Vol. 1 (Jiangsu)',
  '鲁教版', '山东教育出版社', 2024,
  '江苏高中广泛选用的地理版本，涵盖从宇宙看地球、从圈层作用看地貌与土壤、从人地作用看自然灾害。',
  'Widely used in Jiangsu high schools: Earth in space, spheres & landforms, and human-environment disaster studies.'
),

-- ==================== SHANDONG (5-4 & 6-3) ====================
(
  'tb_sd_elem_5_math_1', 'shandong', 'elementary', '5-4', 5, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '青岛版数学（五四学制）五年级上册', 'Qingdao Edition Math (5-4) Grade 5 Term 1',
  '青岛版', '青岛出版社', 2024,
  '山东五四学制小学代表版本，涵盖方向与位置、分数加减乘除、长方体和正方体及复式统计图。',
  'Shandong 5-4 elementary math: coordinates & direction, fraction operations, cuboids, and compound charts.'
),
(
  'tb_sd_elem_4_en_pep_1', 'shandong', 'elementary', '6-3', 4, '上册', 'Term 1',
  'english', '英语', 'English', '人教PEP版英语（六三学制）四年级上册', 'PEP English (6-3) Grade 4 Term 1',
  '人教PEP版', '人民教育出版社', 2024,
  '山东六三学制地市小学主流英语版本，围绕教室、书包、朋友与家庭场景开展情境听说训练。',
  'Shandong 6-3 elementary English focusing on classroom, friends, home, and daily communication.'
),
(
  'tb_sd_elem_4_en_luke_1', 'shandong', 'elementary', '5-4', 4, '上册', 'Term 1',
  'english', '英语', 'English', '鲁科版英语（五四学制）四年级上册', 'LuKe English (5-4) Grade 4 Term 1',
  '鲁科版', '山东科学技术出版社', 2024,
  '山东五四学制小学英语特色版本，涵盖校园科目、兴趣爱好、天气季节与家庭职业表达。',
  'Shandong 5-4 elementary English covering school subjects, hobbies, weather & seasons, and family.'
),
(
  'tb_sd_mid_7_cn_54_1', 'shandong', 'middle', '5-4', 7, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文（五四学制）七年级上册', 'Unified Chinese (5-4) Grade 7 Term 1',
  '统编版·五四学制', '人民教育出版社', 2024,
  '适配山东五四学制初中二年级进度，注重新闻阅读、回忆性散文、山水文言名篇与说明文逻辑。',
  'Shandong 5-4 Grade 7 Chinese: news literacy, memoir prose, classical landscape essays, and expository writing.'
),
(
  'tb_sd_mid_7_math_54_1', 'shandong', 'middle', '5-4', 7, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '鲁教版数学（五四学制）七年级上册', 'LuJiao Math (5-4) Grade 7 Term 1',
  '鲁教版·五四学制', '山东教育出版社', 2024,
  '山东五四学制初中数学核心版本，涵盖三角形全等、轴对称、勾股定理、实数、位置与坐标及一次函数。',
  'Shandong 5-4 middle school math: congruent triangles, symmetry, Pythagorean theorem, real numbers, coordinates, and linear functions.'
),
(
  'tb_sd_mid_7_en_54_1', 'shandong', 'middle', '5-4', 7, '上册', 'Term 1',
  'english', '英语', 'English', '鲁教版英语（五四学制）七年级上册', 'LuJiao English (5-4) Grade 7 Term 1',
  '鲁教版·五四学制', '山东教育出版社', 2024,
  '山东五四学制初中英语核心版本，聚焦人物外貌描述、饮食文化、假期游记与一般过去时综合运用。',
  'Shandong 5-4 middle school English covering descriptions, food culture, travel narratives, and past tense.'
),
(
  'tb_sd_mid_8_phy_54_1', 'shandong', 'middle', '5-4', 8, '上册', 'Term 1',
  'physics', '物理', 'Physics', '鲁科版物理（五四学制）八年级上册', 'LuKe Physics (5-4) Grade 8 Term 1',
  '鲁科版', '山东科学技术出版社', 2024,
  '山东初中物理主力版本，系统展开机械运动、声现象、光现象、透镜应用与质量密度实验探究。',
  'Shandong middle school physics: mechanical motion, acoustics, optics, lenses, and mass/density labs.'
),
(
  'tb_sd_mid_9_chem_54_1', 'shandong', 'middle', '5-4', 9, '上册', 'Term 1',
  'chemistry', '化学', 'Chemistry', '鲁教版化学（五四学制）九年级上册', 'LuJiao Chemistry (5-4) Grade 9 Term 1',
  '鲁教版', '山东教育出版社', 2024,
  '山东初中化学核心版本，涵盖步入化学殿堂、探秘水世界、溶液与金属的化学性质及酸碱盐入门。',
  'Shandong middle school chemistry: intro to chemistry, water & molecules, solutions, and quantitative reactions.'
),
(
  'tb_sd_mid_7_bio_54_1', 'shandong', 'middle', '5-4', 7, '上册', 'Term 1',
  'biology', '生物学', 'Biology', '鲁科版/济南版生物学七年级上册', 'LuKe / Jinan Biology Grade 7 Term 1',
  '鲁科版/济南版', '山东科学技术出版社', 2024,
  '山东初中生物代表版本，涵盖生物圈中的绿色植物、动物类群与微生物多样性及生态保护。',
  'Shandong middle school biology: plant biology, animal taxonomy, microbial diversity, and ecology.'
),
(
  'tb_sd_mid_7_geo_54_1', 'shandong', 'middle', '5-4', 7, '上册', 'Term 1',
  'geography', '地理', 'Geography', '鲁教版地理（五四学制）七年级上册', 'LuJiao Geography (5-4) Grade 7 Term 1',
  '鲁教版', '山东教育出版社', 2024,
  '山东初中地理主力版本，系统学习中国的疆域与人口、自然环境、自然资源与经济发展区域格局。',
  'Shandong middle school geography: China territory, natural environment, resources, and regional economy.'
),
(
  'tb_sd_high_10_math_1', 'shandong', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'math', '数学', 'Mathematics', '人教A版高中数学必修第一册（山东适用）', 'PEP-A High School Math Compulsory Vol. 1 (Shandong)',
  '人教A版', '人民教育出版社', 2024,
  '山东新高考数学主流版本，夯实集合逻辑、一元二次不等式、函数性质、指数对数与三角函数。',
  'Shandong Gaokao mainstream math: sets & logic, inequalities, functions, exponential/log & trigonometry.'
),
(
  'tb_sd_high_10_en_1', 'shandong', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'english', '英语', 'English', '外研版高中英语必修第一册（山东适用）', 'FLTRP High School English Compulsory Vol. 1 (Shandong)',
  '外研版', '外语教学与研究出版社', 2024,
  '山东高中英语核心版本，围绕 A New Start、Exploring English、Family Matters 与 Into the Wild 深化核心素养。',
  'Shandong high school English (FLTRP): A New Start, Exploring English, Family Matters, and Into the Wild.'
),
(
  'tb_sd_high_10_phy_1', 'shandong', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'physics', '物理', 'Physics', '鲁科版高中物理必修第一册', 'LuKe High School Physics Compulsory Vol. 1',
  '鲁科版', '山东科学技术出版社', 2024,
  '山东高中物理本土核心版本，聚焦运动的描述、匀变速直线运动、相互作用与力及牛顿运动定律。',
  'Shandong high school physics: kinematics, uniform acceleration, forces & interactions, and Newton laws.'
),
(
  'tb_sd_high_10_chem_1', 'shandong', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'chemistry', '化学', 'Chemistry', '鲁科版高中化学必修第一册', 'LuKe High School Chemistry Compulsory Vol. 1',
  '鲁科版', '山东科学技术出版社', 2024,
  '山东高中化学本土核心版本，围绕认识化学科学、元素与物质世界（氧化还原/离子反应）及自然界中的元素展开。',
  'Shandong high school chemistry: chemical science methods, redox & ionic reactions, and carbon/nitrogen/sulfur cycles.'
),
(
  'tb_sd_high_10_geo_1', 'shandong', 'high', 'unified', 10, '必修第一册', 'Compulsory Vol. 1',
  'geography', '地理', 'Geography', '鲁教版高中地理必修第一册', 'LuJiao High School Geography Compulsory Vol. 1',
  '鲁教版', '山东教育出版社', 2024,
  '山东高中地理核心版本，系统阐释地球宇宙环境、大气受热与运动、水循环与海水性质及地貌土壤演化。',
  'Shandong high school geography: Earth in space, atmospheric dynamics, water cycle, and landforms & soils.'
)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 8. Built-in Seed Data: Hierarchical Units & Sections with Learning Objectives & Key Points
-- ============================================================================

INSERT INTO textbook_chapters (
  id, textbook_id, parent_id, sort_order, node_type, code, title_zh, title_en,
  learning_objectives, key_points_json, curriculum_standard
) VALUES
-- Beijing Elem G3 Chinese
('ch_bj_e3cn_u1', 'tb_bj_elem_3_cn_1', NULL, 1, 'unit', '第一单元', '校园生活与新鲜感词句', 'Unit 1: School Life & Vivid Expressions',
 '阅读时关注有新鲜感的词语和句子，体会校园生活的美好并尝试口头与书面表达。',
 '["有新鲜感的词句","校园生活观察","朗读重音与停顿"]', '2022版义务教育语文课标·第二学段阅读与鉴赏'),
('ch_bj_e3cn_u1_s1', 'tb_bj_elem_3_cn_1', 'ch_bj_e3cn_u1', 1, 'section', '第1课', '大青树下的小学', 'The Primary School Under the Banyan Tree',
 '认识多民族小学生活场景，找出并积累有新鲜感的词语，仿写校园一角。',
 '["多民族团结主题","排比与场景描写","校园片段仿写"]', '语言运用与审美创造'),
('ch_bj_e3cn_u1_s2', 'tb_bj_elem_3_cn_1', 'ch_bj_e3cn_u1', 2, 'section', '第2课', '花的学校', 'The Flower School',
 '展开奇特想象，感受拟人化描写带来的童真意趣，学习把自然事物当作人来写。',
 '["拟人修辞","想象力拓展","朗读情感表达"]', '文学阅读与创意表达'),
('ch_bj_e3cn_u2', 'tb_bj_elem_3_cn_1', NULL, 2, 'unit', '第二单元', '金秋时节与多种方法理解词语', 'Unit 2: Autumn & Vocabulary Strategies',
 '运用联系上下文、查字典、找近义词等多种方法理解难懂词语，学习写观察日记。',
 '["多方法解词","日记格式规范","秋景观察描写"]', '2022版义务教育语文课标·实用性阅读与交流'),
('ch_bj_e3cn_u2_s1', 'tb_bj_elem_3_cn_1', 'ch_bj_e3cn_u2', 1, 'section', '第4课', '古诗三首（山行·赠刘景文·夜书所见）', 'Three Autumn Poems',
 '背诵并默写三首描写秋景的古诗，结合注释体会诗人的思乡与惜秋之情。',
 '["古诗意象赏析","结合注释解诗意","名句背诵默写"]', '中华优秀传统文化传承'),

-- Beijing Elem G5 Math
('ch_bj_e5m_u1', 'tb_bj_elem_5_math_1', NULL, 1, 'unit', '第一单元', '小数乘法', 'Unit 1: Decimal Multiplication',
 '理解小数乘法的算理，掌握小数点位置移动规律与积的近似数，解决分段计费问题。',
 '["小数乘整数与小数乘小数","积的近似数","乘法运算律推广","分段计费建模"]', '2022版数学课标·数与代数'),
('ch_bj_e5m_u1_s1', 'tb_bj_elem_5_math_1', 'ch_bj_e5m_u1', 1, 'section', '1.1', '小数乘法的算理与竖式计算', 'Decimal Multiplication Algorithms',
 '通过转化为整数乘法理解小数乘法的算理，正确确定积的小数位数。',
 '["转化思想","因数小数位数之和","末尾去零化简"]', '运算能力与推理意识'),
('ch_bj_e5m_u2', 'tb_bj_elem_5_math_1', NULL, 2, 'unit', '第三单元', '平行四边形、梯形和三角形面积', 'Unit 3: Area of Polygons',
 '通过割补、拼摆等操作推导多边形面积公式，建立图形转化思想。',
 '["平行四边形面积 S=ah","三角形面积 S=ah÷2","梯形面积 S=(a+b)h÷2","组合图形面积"]', '2022版数学课标·图形与几何'),
('ch_bj_e5m_u2_s1', 'tb_bj_elem_5_math_1', 'ch_bj_e5m_u2', 1, 'section', '3.1', '三角形与梯形面积公式推导', 'Deriving Triangle & Trapezoid Areas',
 '利用两个完全相同的三角形或梯形拼成平行四边形，推导面积公式并灵活求高。',
 '["等底等高面积关系","逆向求底或高","割补法求阴影面积"]', '空间观念与几何直观'),

-- Beijing Elem G4 English
('ch_bj_e4en_u1', 'tb_bj_elem_4_en_1', NULL, 1, 'unit', 'Unit 1', 'Why Are You So Happy?', 'Unit 1: Emotions & Daily Reasons',
 '能够用 Why... / Because... 询问和表达情绪原因，开展友好同伴交流。',
 '["Why/Because 问答句型","情绪形容词词汇","关心同伴的交际用语"]', '2022版英语课标·人与自我'),
('ch_bj_e4en_u1_s1', 'tb_bj_elem_4_en_1', 'ch_bj_e4en_u1', 1, 'section', 'Lesson 1', 'Talking About Feelings', 'Lesson 1: Talking About Feelings',
 '掌握 happy, excited, sad, worried 等核心词汇并在真实校园情境中对话。',
 '["核心情绪词汇","日常问候与关怀","语音语调模仿"]', '语言能力与文化意识'),

-- Beijing Middle G7 Chinese
('ch_bj_m7cn_u1', 'tb_bj_mid_7_cn_1', NULL, 1, 'unit', '第一单元', '四季美景与写景散文', 'Unit 1: Four Seasons & Scenery Prose',
 '品味写景散文的语言美，掌握重音和停连朗读技巧，学习抓住景物特征进行描写。',
 '["比喻与拟人赏析","多感官写景手法","朗读重音与停连"]', '2022版语文课标·第四学段文学阅读'),
('ch_bj_m7cn_u1_s1', 'tb_bj_mid_7_cn_1', 'ch_bj_m7cn_u1', 1, 'section', '第1课', '春（朱自清）', 'Spring (Zhu Ziqing)',
 '梳理盼春、绘春、赞春结构，赏析春草图、春花图、春风图、春雨图中的精妙动词。',
 '["绘春五幅图景","通感与多感官描写","结构总分总"]', '审美创造与语言建构'),
('ch_bj_m7cn_u1_s2', 'tb_bj_mid_7_cn_1', 'ch_bj_m7cn_u1', 2, 'section', '第2课', '济南的冬天（老舍）', 'Winter in Jinan (Lao She)',
 '体会“温晴”特点，学习情景交融的写景顺序与比喻拟人表达。',
 '["温晴核心特征","空间顺序写景","情景交融"]', '文学鉴赏能力'),

-- Beijing Middle G8 Math (Demo Bound!)
('ch_bj_m8m_u1', 'tb_bj_mid_8_math_1', NULL, 1, 'unit', '第十章', '分式与分式方程', 'Chapter 10: Rational Expressions & Equations',
 '掌握分式的基本性质、通分约分与混合运算，能够解可化为一元一次方程的分式方程并验根。',
 '["分式有意义条件","分式约分与通分","分式方程验根与增根","工程行程应用题"]', '2022版数学课标·代数推理与模型观念'),
('ch_bj_m8m_u1_s1', 'tb_bj_mid_8_math_1', 'ch_bj_m8m_u1', 1, 'section', '10.1', '分式的概念与基本性质', 'Concept & Properties of Rational Expressions',
 '区分整式与分式，准确判断分式有意义及分式值为零的条件，熟练进行约分。',
 '["分母不为零","分子为零且分母不为零","公因式约分"]', '抽象能力与运算能力'),
('ch_bj_m8m_u1_s2', 'tb_bj_mid_8_math_1', 'ch_bj_m8m_u1', 2, 'section', '10.5', '可化为一元一次方程的分式方程', 'Equations Reducible to Linear Equations',
 '掌握去分母化分式方程为整式方程的步骤，理解产生增根的原因并养成必验根习惯。',
 '["最简公分母去分母","增根检验","分式方程实际建模"]', '模型观念与规范求解'),
('ch_bj_m8m_u2', 'tb_bj_mid_8_math_1', NULL, 2, 'unit', '第十二章', '三角形与全等三角形', 'Chapter 12: Triangles & Congruence',
 '掌握三角形全等的判定定理（SSS/SAS/ASA/AAS/HL）及角平分线性质，规范书写几何证明。',
 '["全等三角形判定","角平分线性质与判定","辅助线构造思路"]', '2022版数学课标·图形的性质与推理能力'),
('ch_bj_m8m_u2_s1', 'tb_bj_mid_8_math_1', 'ch_bj_m8m_u2', 1, 'section', '12.6', '一次函数与坐标建模衔接专题', 'Linear Functions & Coordinate Modeling Bridge',
 '结合北京版初中函数进阶要求，理解 y=kx+b 的斜率 k 与截距 b 对图像象限分布的影响。',
 '["一次函数斜率与象限判断","待定系数法求解析式","分段函数行程费用模型"]', '函数模型观念与数形结合'),

-- Beijing Middle G8 English
('ch_bj_m8en_u1', 'tb_bj_mid_8_en_1', NULL, 1, 'unit', 'Unit 3', 'I''m More Outgoing Than My Sister', 'Unit 3: Comparing People & Personalities',
 '熟练运用形容词和副词比较级描述人物性格与能力差异，完成对比类短文写作。',
 '["形容词/副词比较级规则","as...as 同级比较","both/neither 用法"]', '2022版英语课标·人与社会'),
('ch_bj_m8en_u1_s1', 'tb_bj_mid_8_en_1', 'ch_bj_m8en_u1', 1, 'section', 'Section A', 'Comparatives & Friendship', 'Section A: Comparatives & Friendship',
 '听懂人物对比对话并运用比较级结构介绍好友之间的异同点。',
 '["比较级构成与不规则变化","much/a little 修饰比较级","交友观表达"]', '语言能力与思维品质'),

-- Beijing Middle G8 Physics (Demo Bound!)
('ch_bj_m8p_u1', 'tb_bj_mid_8_phy_1', NULL, 1, 'unit', '第二章', '物质世界的尺度、质量与密度', 'Chapter 2: Scale, Mass & Density of Matter',
 '学会使用天平和量筒测量固体与液体密度，理解密度是物质的特性并解决鉴别物质问题。',
 '["天平调平与读数","密度公式 ρ=m/V","排水法测不规则固体密度","浮力与密度综合衔接"]', '2022版物理课标·物质与科学探究'),
('ch_bj_m8p_u1_s1', 'tb_bj_mid_8_phy_1', 'ch_bj_m8p_u1', 1, 'section', '2.3', '探究物质的密度与实验测量', 'Investigating Density & Lab Measurement',
 '通过 m-V 图像归纳同种物质质量与体积成正比规律，分析测量过程中的误差来源。',
 '["m-V 图像斜率含义","先测质量还是先测体积的误差分析","密度的实际应用"]', '科学探究与实验误差分析'),
('ch_bj_m8p_u2', 'tb_bj_mid_8_phy_1', NULL, 2, 'unit', '第五章', '光现象与平面镜成像', 'Chapter 5: Light Phenomena & Plane Mirror Imaging',
 '掌握光的直线传播、反射定律与折射规律，通过实验探究平面镜成像的对称特点。',
 '["光的反射定律","平面镜成像等大等距","光的折射规律与作图"]', '2022版物理课标·运动和相互作用'),
('ch_bj_m8p_u2_s1', 'tb_bj_mid_8_phy_1', 'ch_bj_m8p_u2', 1, 'section', '5.3', '探究平面镜成像特点', 'Exploring Plane Mirror Images',
 '理解用玻璃板代替平面镜确定像位置的等效替代法，规范完成平面镜成像光路作图。',
 '["等效替代法","虚像概念","对称法画光路图"]', '科学思维与实验设计'),

-- Beijing Middle G9 Chemistry
('ch_bj_m9ch_u1', 'tb_bj_mid_9_chem_1', NULL, 1, 'unit', '第二单元', '空气和氧气', 'Unit 2: Air and Oxygen',
 '掌握空气成分测定实验原理、氧气的化学性质以及实验室制取氧气的装置与收集方法。',
 '["红磷测定氧气含量","化合反应与分解反应","催化剂与催化作用","实验室制氧气装置"]', '2022版化学课标·物质的性质与应用'),
('ch_bj_m9ch_u1_s1', 'tb_bj_mid_9_chem_1', 'ch_bj_m9ch_u1', 1, 'section', '课题3', '制取氧气', 'Preparing Oxygen in the Lab',
 '掌握高锰酸钾与过氧化氢制取氧气的文字/符号表达式及检验、验满操作规范。',
 '["固固加热型与固液常温型装置","排水法与向上排空气法","带火星木条验满"]', '科学探究与实践'),

-- Beijing Middle G7 Biology, Geography, History, Morality
('ch_bj_m7bio_u1', 'tb_bj_mid_7_bio_1', NULL, 1, 'unit', '第二单元', '细胞是生命活动的基本单位', 'Unit 2: Cells as Basic Units of Life',
 '规范操作光学显微镜，对比动植物细胞结构异同，理解细胞分裂与分化过程。',
 '["显微镜成像与放大倍数","动植物细胞结构对比","细胞分裂与组织形成"]', '2022版生物课标·生物体的结构层次'),
('ch_bj_m7bio_u1_s1', 'tb_bj_mid_7_bio_1', 'ch_bj_m7bio_u1', 1, 'section', '第1节', '练习使用显微镜与观察细胞', 'Using a Microscope & Observing Cells',
 '掌握对光、调焦与临时装片制作步骤，准确辨认细胞壁、叶绿体与液泡。',
 '["临时装片制作七字诀","倒像规律与移片方向","细胞结构功能匹配"]', '探究实践与生命观念'),

('ch_bj_m7geo_u1', 'tb_bj_mid_7_geo_1', NULL, 1, 'unit', '第一章', '地球和地图', 'Chapter 1: Earth and Maps',
 '掌握经纬网定位、地球自转公转产生的昼夜与四季现象，以及等高线地形图判读。',
 '["经纬网定位与东西半球划分","地球公转与二分二至","等高线山脊山谷判读"]', '2022版地理课标·区域认知与综合思维'),
('ch_bj_m7geo_u1_s1', 'tb_bj_mid_7_geo_1', 'ch_bj_m7geo_u1', 1, 'section', '1.3', '等高线地形图的判读与应用', 'Reading Contour Topographic Maps',
 '能在等高线图上识别山峰、鞍部、陡崖、山脊与山谷，并结合实际进行选线与选址分析。',
 '["等高线疏密与坡度","凸高为谷凸低为脊","水库大坝选址"]', '地理实践力'),

('ch_bj_m7hist_u1', 'tb_bj_mid_7_hist_1', NULL, 1, 'unit', '第三单元', '秦汉时期：统一多民族封建国家的建立和巩固', 'Unit 3: Qin & Han Dynasties',
 '理解秦统一全国及中央集权制度的历史意义，分析汉武帝巩固大一统与丝绸之路的深远影响。',
 '["秦朝中央集权与郡县制","汉武帝推恩令与盐铁专卖","丝绸之路与中外交流"]', '2022版历史课标·唯物史观与家国情怀'),
('ch_bj_m7hist_u1_s1', 'tb_bj_mid_7_hist_1', 'ch_bj_m7hist_u1', 1, 'section', '第14课', '沟通中外文明的丝绸之路', 'The Silk Road Connecting Civilizations',
 '识读丝绸之路路线图，理解张骞通西域与西域都护设置对边疆治理和文明互鉴的价值。',
 '["张骞出使西域","陆上与海上丝绸之路","西域都护府"]', '时空观念与史料实证'),

('ch_bj_m7pol_u1', 'tb_bj_mid_7_pol_1', NULL, 1, 'unit', '第一单元', '少年有梦', 'Unit 1: Youth with Dreams',
 '认识初中阶段成长新起点，学会客观全面认识自己，将个人梦想融入强国建设时代征程。',
 '["正确认识自我","做更好的自己","梦想与努力的关系"]', '2022版道德与法治课标·健全人格与责任意识'),
('ch_bj_m7pol_u1_s1', 'tb_bj_mid_7_pol_1', 'ch_bj_m7pol_u1', 1, 'section', '第2课', '正确认识自我', 'Knowing Yourself Objectively',
 '掌握自我全面分析与正确对待他人评价的方法，发掘自身潜能。',
 '["生理心理社会三维度","理性对待他人评价","接纳与欣赏自己"]', '健全人格培养'),

-- Beijing High School G10 Math, English, Physics, Geography
('ch_bj_h10m_u1', 'tb_bj_high_10_math_1', NULL, 1, 'unit', '第三章', '函数的概念与性质', 'Chapter 3: Concept & Properties of Functions',
 '理解函数三要素、单调性与奇偶性的严格定义，能够借助图像与代数推导分析函数最值。',
 '["函数定义域与值域","单调性定义法证明","奇偶性与对称性","抽象函数性质"]', '2019版高中数学课标·函数主线'),
('ch_bj_h10m_u1_s1', 'tb_bj_high_10_math_1', 'ch_bj_h10m_u1', 1, 'section', '3.2', '函数的基本性质（单调性与奇偶性）', 'Monotonicity & Parity of Functions',
 '熟练运用作差法证明函数单调性，利用奇偶性简化函数求值与不等式求解。',
 '["取值作差变形定号","定义域关于原点对称","奇偶性与单调性综合"]', '数学抽象与逻辑推理'),

('ch_bj_h10en_u1', 'tb_bj_high_10_en_1', NULL, 1, 'unit', 'Unit 1', 'Life Choices', 'Unit 1: Life Choices',
 '阅读不同人生选择的多模态语篇，掌握 -ed/-ing 形容词与不定式结构，撰写个人成长规划书。',
 '["人物经历语篇分析","不定式作宾补与状语","个人规划书面表达"]', '2019版高中英语课标·人与自我'),
('ch_bj_h10en_u1_s1', 'tb_bj_high_10_en_1', 'ch_bj_h10en_u1', 1, 'section', 'Lesson 3', 'Your Life Is What You Make It', 'Lesson 3: Volunteer Teacher Story',
 '分析支教教师张天的心路历程，体会奉献精神并运用细节描写复述故事。',
 '["人物情感变化脉络","长难句结构拆解","价值引领与读后续写"]', '思维品质与文化意识'),

('ch_bj_h10p_u1', 'tb_bj_high_10_phy_1', NULL, 1, 'unit', '第四章', '运动和力的关系（牛顿运动定律）', 'Chapter 4: Newton Laws of Motion',
 '深入理解牛顿三定律，熟练运用整体法与隔离法解决斜面、连接体及超重失重动力学问题。',
 '["牛顿第二定律 F=ma","受力分析正交分解","连接体整体与隔离法","超重与失重本质"]', '2019版高中物理课标·机械运动与物理模型'),
('ch_bj_h10p_u1_s1', 'tb_bj_high_10_phy_1', 'ch_bj_h10p_u1', 1, 'section', '4.4', '力学单位制与牛顿第二定律应用', 'Applying Newton Second Law',
 '建立“受力分析→求合力→求加速度→分析运动”的两类动力学标准解题模型。',
 '["两类动力学基本问题","瞬时加速度突变","传送带与板块模型入门"]', '物理观念与科学推理'),

('ch_bj_h10geo_u1', 'tb_bj_high_10_geo_1', NULL, 1, 'unit', '第二章', '自然地理要素及现象（大气热力环流）', 'Chapter 2: Atmospheric Thermal Circulation',
 '理解大气受热过程与保温作用，绘制热力环流与风向受力示意图并解释海陆风、城市热岛。',
 '["大气削弱与保温作用","热力环流气压比较","水平气压梯度力与地转偏向力"]', '2019版高中地理课标·综合思维'),
('ch_bj_h10geo_u1_s1', 'tb_bj_high_10_geo_1', 'ch_bj_h10geo_u1', 1, 'section', '2.2', '大气的受热过程与热力环流', 'Atmospheric Heating & Thermal Circulation',
 '通过等压面凹凸规律判断近地面冷热差异，分析城市热岛效应的成因与缓解措施。',
 '["太阳短波与地面长波辐射","等压面高凸低凹","海陆风与山谷风"]', '区域认知与人地协调观'),

-- ==================== SHANGHAI (5-4) CHAPTERS ====================
('ch_sh_e3cn_u1', 'tb_sh_elem_3_cn_1', NULL, 1, 'unit', '第一单元', '童真校园与写话表达', 'Unit 1: Campus Life & Expressive Writing',
 '结合上海五四学制三年级要求，积累鲜活词句，围绕熟悉同学写出特点鲜明的片段。',
 '["人物外貌与性格描写","新鲜感词句积累","口语交际礼仪"]', '上海五四学制语文课标'),
('ch_sh_e3cn_u1_s1', 'tb_sh_elem_3_cn_1', 'ch_sh_e3cn_u1', 1, 'section', '习作1', '猜猜他是谁', 'Writing: Guess Who He/She Is',
 '选取 1-2 个最突出的事例表现人物特点，做到语句通顺、段落分明。',
 '["典型事例选材","段落开头空两格","互评修改习惯"]', '表达与交流'),

('ch_sh_e5m_u1', 'tb_sh_elem_5_math_1', NULL, 1, 'unit', '第二单元', '小数乘除法与估算', 'Unit 2: Decimal Multiplication, Division & Estimation',
 '掌握沪教版五年级小数乘除竖式、循环小数概念及用四舍五入法求商的近似值。',
 '["小数除法转化整数","循环小数简便记法","去尾法与进一法应用"]', '上海小学五四学制数学课标'),
('ch_sh_e5m_u1_s1', 'tb_sh_elem_5_math_1', 'ch_sh_e5m_u1', 1, 'section', '2.4', '除数是小数的除法', 'Dividing by Decimals',
 '运用商不变性质将除数转化为整数，准确处理被除数位数不够补零的情形。',
 '["商不变性质","小数点同步右移","余数小数点定位"]', '运算能力'),

('ch_sh_e4en_u1', 'tb_sh_elem_4_en_1', NULL, 1, 'unit', 'Module 1', 'Getting to Know You', 'Module 1: Meeting New Friends & Abilities',
 '运用 can/cannot 谈论特长，介绍新同学的姓名、年龄与学号，提升语音语调自然度。',
 '["can 情态动词句型","自我介绍与介绍他人","常见动词短语"]', '上海2024新修订小学英语课标'),
('ch_sh_e4en_u1_s1', 'tb_sh_elem_4_en_1', 'ch_sh_e4en_u1', 1, 'section', 'Unit 2', 'Can You Swim?', 'Unit 2: Expressing Abilities',
 '熟练运用 Can you...? Yes, I can. / No, I can''t. 开展课堂调查与汇报。',
 '["一般疑问句及回答","swim/run/draw/write 动词","小组调查口语任务"]', '交际能力'),

('ch_sh_m6m_u1', 'tb_sh_mid_6_math_1', NULL, 1, 'unit', '第一章', '有理数（2024五四新教材）', 'Chapter 1: Rational Numbers (2024 5-4 New)',
 '适配上海2024秋季预初新教材，系统建立数轴、相反数、绝对值与有理数混合运算体系。',
 '["数轴三要素","绝对值几何意义","有理数加减乘除与乘方","科学记数法"]', '2022版义务教育数学课标·上海五四预初'),
('ch_sh_m6m_u1_s1', 'tb_sh_mid_6_math_1', 'ch_sh_m6m_u1', 1, 'section', '1.2', '数轴、相反数与绝对值', 'Number Line, Opposites & Absolute Value',
 '借助数轴直观理解绝对值的非负性，学会比较有理数大小并解决含绝对值的分类讨论题。',
 '["绝对值非负性","数形结合比较大小","分类讨论初步"]', '抽象能力与几何直观'),
('ch_sh_m6m_u2', 'tb_sh_mid_6_math_1', NULL, 2, 'unit', '第三章', '一元一次方程及其应用', 'Chapter 3: Linear Equations in One Variable',
 '掌握移项、去括号、去分母解一元一次方程，能列方程解决上海生活情境中的行程与折扣问题。',
 '["等式基本性质","解一元一次方程五步法","行程与盈亏问题建模"]', '方程与模型观念'),
('ch_sh_m6m_u2_s1', 'tb_sh_mid_6_math_1', 'ch_sh_m6m_u2', 1, 'section', '3.2', '一元一次方程的解法', 'Solving Linear Equations',
 '准确处理去分母时的最小公倍数乘遍每一项及去括号符号变化。',
 '["去分母防漏乘","去括号变号法则","检验方程解"]', '运算规范性'),

('ch_sh_m7en_u1', 'tb_sh_mid_7_en_1', NULL, 1, 'unit', 'Unit 1', 'Trying New Things', 'Unit 1: Exploring Challenges & Growth',
 '结合上海2024新修订七年级英语，阅读尝试新事物的真实故事并掌握一般现在时与频度副词。',
 '["挑战与成长主题词汇","一般现在时与频度副词","记叙文段落结构"]', '上海初中英语2024新课标'),
('ch_sh_m7en_u1_s1', 'tb_sh_mid_7_en_1', 'ch_sh_m7en_u1', 1, 'section', 'Reading', 'A Step Out of Comfort Zone', 'Reading: Stepping Out of Your Comfort Zone',
 '提取文章主旨与细节信息，分享自己克服畏难情绪的一次学习体验。',
 '["主旨大意归纳","细节定位技巧","观点陈述表达"]', '语篇阅读与表达'),

('ch_sh_m8p_u1', 'tb_sh_mid_8_phy_1', NULL, 1, 'unit', '第二章', '光现象与凸透镜成像', 'Chapter 2: Optics & Convex Lens Imaging',
 '通过沪科版经典光具座实验，归纳凸透镜成倒立/正立、放大/缩小实像与虚像的物距规律。',
 '["光的反射与折射","凸透镜成像规律","物近像远像变大","照相机与投影仪原理"]', '上海初中物理课标·光学探究'),
('ch_sh_m8p_u1_s1', 'tb_sh_mid_8_phy_1', 'ch_sh_m8p_u1', 1, 'section', '2.5', '探究凸透镜成像规律', 'Exploring Convex Lens Imaging Rules',
 '准确区分一倍焦距分虚实、二倍焦距分大小临界点，并解释近视与远视矫正原理。',
 '["u>2f / f<u<2f / u<f 三区间","动态成像判断","视力矫正光学模型"]', '实验探究与科学推理'),

('ch_sh_m9ch_u1', 'tb_sh_mid_9_chem_1', NULL, 1, 'unit', '第三章', '走进溶液世界', 'Unit 3: World of Solutions',
 '理解溶液、溶质、溶剂概念与饱和溶液转化，掌握溶质质量分数计算及一定溶质质量分数溶液配制。',
 '["溶液均一性与稳定性","溶解度曲线判读","溶质质量分数计算","溶液配制误差分析"]', '上海初中化学课标'),
('ch_sh_m9ch_u1_s1', 'tb_sh_mid_9_chem_1', 'ch_sh_m9ch_u1', 1, 'section', '3.2', '溶解度与溶解度曲线', 'Solubility & Solubility Curves',
 '利用溶解度曲线比较不同物质溶解能力，选择降温结晶或蒸发结晶方法提纯物质。',
 '["交点含义","饱和与不饱和转化","结晶提纯方案选择"]', '证据推理与模型认知'),

('ch_sh_m7bio_u1', 'tb_sh_mid_7_bio_1', NULL, 1, 'unit', '第一单元', '生物与环境', 'Unit 1: Organisms and Environment',
 '理解生态系统的组成成分、食物链与食物网中物质循环与能量流动特点。',
 '["生产者消费者分解者","食物链书写规范","生物富集现象","生态平衡保护"]', '上海生命科学课标'),
('ch_sh_m7bio_u1_s1', 'tb_sh_mid_7_bio_1', 'ch_sh_m7bio_u1', 1, 'section', '1.2', '食物链与生态系统稳定性', 'Food Chains & Ecosystem Stability',
 '正确书写从生产者出发的食物链，分析某种生物数量变化对食物网的连锁影响。',
 '["箭头指向捕食者","能量单向流动逐级递减","自动调节能力限度"]', '生命观念与社会责任'),

('ch_sh_m6geo_u1', 'tb_sh_mid_6_geo_1', NULL, 1, 'unit', '第二章', '中国的地形与长江三角洲', 'Chapter 2: China Landforms & Yangtze Delta',
 '识别我国三级阶梯分界线与主要地形区，结合上海位置说明长三角平原对城市发展的支撑作用。',
 '["三级阶梯分界山脉","四大高原与三大平原","长三角冲积平原与水网"]', '上海预初地理课标'),
('ch_sh_m6geo_u1_s1', 'tb_sh_mid_6_geo_1', 'ch_sh_m6geo_u1', 1, 'section', '2.1', '地势西高东低与三级阶梯', 'Three-Step Terrain of China',
 '分析地势特征对气候降水、河流流向及水能资源分布的综合影响。',
 '["西高东低呈阶梯状","水能集中于阶梯交界处","海陆水汽深入内陆"]', '区域认知与综合思维'),

('ch_sh_m7hist_u1', 'tb_sh_mid_7_hist_1', NULL, 1, 'unit', '第一单元', '隋唐时期：繁荣与开放的时代', 'Unit 1: Sui & Tang Dynasties — Prosperity & Openness',
 '理解科举制创立、贞观之治与开元盛世的制度基础，认识唐代中外文化交流的开放气象。',
 '["大运河与科举制","贞观之治与开元盛世","鉴真东渡与玄奘西行"]', '上海五四学制历史课标'),
('ch_sh_m7hist_u1_s1', 'tb_sh_mid_7_hist_1', 'ch_sh_m7hist_u1', 1, 'section', '第4课', '唐朝的中外文化交流', 'Tang Cultural Exchanges',
 '通过遣唐使、鉴真与玄奘史实，论证唐朝文化对东亚及世界的辐射力与包容性。',
 '["遣唐使","鉴真东渡","玄奘西行与大唐西域记"]', '历史解释与文化自信'),

('ch_sh_h10m_u1', 'tb_sh_high_10_math_1', NULL, 1, 'unit', '第二章', '等式与不等式', 'Chapter 2: Equalities and Inequalities',
 '掌握沪教版高中核心不等式工具：一元二次不等式、分式不等式与基本不等式求最值技巧。',
 '["三个二次关系","基本不等式一正二定三相等","分式与绝对值不等式"]', '上海新高考数学课标'),
('ch_sh_h10m_u1_s1', 'tb_sh_high_10_math_1', 'ch_sh_h10m_u1', 1, 'section', '2.3', '基本不等式及其应用', 'AM-GM Inequality & Optimization',
 '熟练运用配凑法、常数代换法（“1”的妙用）求解条件最值问题，严查取等条件。',
 '["一正二定三相等","常数代换法","实际利润/造价最优化"]', '逻辑推理与数学运算'),

('ch_sh_h10p_u1', 'tb_sh_high_10_phy_1', NULL, 1, 'unit', '第二章', '匀变速直线运动', 'Chapter 2: Uniformly Accelerated Linear Motion',
 '推导并灵活选用位移-时间、速度-时间及速度-位移公式，结合 v-t 图像面积解决追及相遇问题。',
 '["v-t 图像斜率与面积","自由落体运动","追及相遇临界条件"]', '上海高中物理等级考课标'),
('ch_sh_h10p_u1_s1', 'tb_sh_high_10_phy_1', 'ch_sh_h10p_u1', 1, 'section', '2.3', '匀变速直线运动规律与图像分析', 'Kinematics Equations & Graph Analysis',
 '熟练运用平均速度推论与逐差法处理打点计时器纸带数据。',
 '["纸带逐差法求加速度","中间时刻速度推论","刹车问题时间陷阱"]', '科学探究与物理模型'),

-- ==================== JIANGSU (6-3) CHAPTERS ====================
('ch_js_e4cn_u1', 'tb_js_elem_4_cn_1', NULL, 1, 'unit', '第三单元', '处处留心皆学问（连续观察）', 'Unit 3: Continuous Observation & Nature Notes',
 '学习准确生动的观察表达，体会作者连续细致的观察态度并撰写观察日记。',
 '["连续观察方法","准确动词与修辞","观察日记记录"]', '2022版语文课标·第二学段'),
('ch_js_e4cn_u1_s1', 'tb_js_elem_4_cn_1', 'ch_js_e4cn_u1', 1, 'section', '第10课', '爬山虎的脚', 'The Feet of the Boston Ivy',
 '把握叶圣陶先生对爬山虎叶与脚的细致描写顺序，学习围绕特点写具体。',
 '["细节观察顺序","动词精准选用","事物变化过程记录"]', '语言运用'),

('ch_js_e5m_u1', 'tb_js_elem_5_math_1', NULL, 1, 'unit', '第二单元', '多边形的面积（苏教版）', 'Unit 2: Areas of Polygons (SuJiao)',
 '结合苏教版动手探究活动，掌握平行四边形、三角形、梯形面积及公顷与平方千米换算。',
 '["割补转化思想","公顷与平方千米换算","不规则图形面积估算"]', '2022版数学课标·图形与几何'),
('ch_js_e5m_u1_s1', 'tb_js_elem_5_math_1', 'ch_js_e5m_u1', 1, 'section', '2.4', '公顷和平方千米的认识', 'Hectares & Square Kilometers',
 '建立 1 公顷 = 10000 平方米与 1 平方千米 = 100 公顷的量感，解决土地面积应用题。',
 '["面积单位进率","大面积量感建立","复合应用题"]', '量感与空间观念'),

('ch_js_e5en_u1', 'tb_js_elem_5_en_1', NULL, 1, 'unit', 'Unit 1', 'Goldilocks and the Three Bears', 'Unit 1: There Be Structure & Story Reading',
 '熟练运用 There is/are... 描述物品位置，结合方位介词复述经典绘本故事。',
 '["There be 就近原则","方位介词 in/on/beside/between","感官形容词 soft/hard"]', '译林版小学英语2024新课标'),
('ch_js_e5en_u1_s1', 'tb_js_elem_5_en_1', 'ch_js_e5en_u1', 1, 'section', 'Story time', 'Goldilocks in the Forest', 'Story Time: Goldilocks in the Forest',
 '理解故事情节脉络并能分角色表演对话，准确使用 some/any。',
 '["故事复述框架","some 与 any 区别","情感语气朗读"]', '语言能力'),

('ch_js_m8m_u1', 'tb_js_mid_8_math_1', NULL, 1, 'unit', '第三章', '勾股定理（苏科版）', 'Chapter 3: Pythagorean Theorem (SuKe)',
 '通过面积拼图探索勾股定理及其逆定理，熟练运用勾股定理解决折叠、最短路径与实际测量问题。',
 '["勾股定理 a²+b²=c²","勾股逆定理判直角","立体图形表面最短路径","折叠问题方程思想"]', '2022版数学课标·推理能力与模型观念'),
('ch_js_m8m_u1_s1', 'tb_js_mid_8_math_1', 'ch_js_m8m_u1', 1, 'section', '3.1', '勾股定理的探索与证明', 'Exploring & Proving the Pythagorean Theorem',
 '理解赵爽弦图等经典几何拼图证明，能结合方程思想求解直角三角形边长。',
 '["赵爽弦图面积法","常见勾股数","直角三角形分类讨论"]', '几何直观与逻辑推理'),
('ch_js_m8m_u2', 'tb_js_mid_8_math_1', NULL, 2, 'unit', '第六章', '一次函数（苏科版）', 'Chapter 6: Linear Functions (SuKe)',
 '系统掌握苏科版一次函数图像性质、待定系数法及一次函数与一元一次方程、不等式的内在联系。',
 '["函数图像与 k,b 符号","待定系数法","函数与方程不等式联动","方案选择优化建模"]', '函数思想与数形结合'),
('ch_js_m8m_u2_s1', 'tb_js_mid_8_math_1', 'ch_js_m8m_u2', 1, 'section', '6.3', '一次函数的图像与性质', 'Graphs & Properties of Linear Functions',
 '掌握直线平移规律（上加下减、左加右减），准确由图像读取交点与增减性信息。',
 '["直线平移规律","象限分布判断","交点坐标几何意义"]', '数形结合素养'),

('ch_js_m8en_u1', 'tb_js_mid_8_en_1', NULL, 1, 'unit', 'Unit 5', 'Wild Animals', 'Unit 5: Wildlife Protection & Reasoning',
 '围绕大熊猫等野生动物保护语篇，掌握 may 表示推测及动词不定式作宾语，撰写倡议书。',
 '["情态动词 may 表推测","动词不定式 to do","动物保护倡议书写作"]', '译林版初中英语2024新课标'),
('ch_js_m8en_u1_s1', 'tb_js_mid_8_en_1', 'ch_js_m8en_u1', 1, 'section', 'Reading', 'The Story of Xi Wang', 'Reading: Growth & Protection of Giant Panda Xi Wang',
 '梳理大熊猫“希望”的成长阶段与面临危机，归纳保护措施并完成英文倡议段落。',
 '["时间轴信息提取","因果逻辑连接词","环保责任意识"]', '思维品质与社会责任'),

('ch_js_m8p_u1', 'tb_js_mid_8_phy_1', NULL, 1, 'unit', '第二章', '物态变化（苏科版）', 'Chapter 2: Changes of State (SuKe)',
 '通过水沸腾与晶体熔化实验，辨析六种物态变化的吸放热特征并解释自然界云雨雾霜。',
 '["晶体与非晶体熔化曲线","沸腾与蒸发异同","六种物态变化吸放热","水循环与节能"]', '2022版物理课标·物质变化'),
('ch_js_m8p_u1_s1', 'tb_js_mid_8_phy_1', 'ch_js_m8p_u1', 1, 'section', '2.3', '熔化和凝固实验探究', 'Melting & Solidification Lab',
 '规范读取温度-时间图像中的熔点与固液共存态区间，理解水浴法加热的均匀受热目的。',
 '["水浴法加热","晶体熔点与吸热温度不变","图像分段解读"]', '实验探究能力'),

('ch_js_m9ch_u1', 'tb_js_mid_9_chem_1', NULL, 1, 'unit', '第四章', '认识化学变化', 'Chapter 4: Understanding Chemical Changes',
 '深入理解质量守恒定律的微观实质，规范配平化学方程式并开展基于化学方程式的定量计算。',
 '["质量守恒定律微观解释","化学方程式配平","依据化学方程式计算","燃烧条件与灭火原理"]', '2022版化学课标·物质的化学变化'),
('ch_js_m9ch_u1_s1', 'tb_js_mid_9_chem_1', 'ch_js_m9ch_u1', 1, 'section', '4.2', '化学反应中的质量关系与方程式', 'Mass Conservation & Chemical Equations',
 '准确运用最小公倍数法配平方程式，注意气体沉淀符号及反应条件的规范标注。',
 '["原子种类数目质量不变","配平步骤规范","守恒法综合计算"]', '宏观辨识与微观探析'),

('ch_js_m7bio_u1', 'tb_js_mid_7_bio_1', NULL, 1, 'unit', '第三单元', '生物圈中的绿色植物', 'Unit 3: Green Plants in the Biosphere',
 '探究绿色植物光合作用与呼吸作用的原料、产物及条件，理解植物在碳氧平衡中的关键作用。',
 '["光合作用反应式与实验","呼吸作用与有机物分解","蒸腾作用与气孔调节","碳中和生态意义"]', '2022版生物课标·植物生理'),
('ch_js_m7bio_u1_s1', 'tb_js_mid_7_bio_1', 'ch_js_m7bio_u1', 1, 'section', '第6章', '绿色植物的光合作用和呼吸作用', 'Photosynthesis & Respiration',
 '设计对照实验验证光、二氧化碳是光合作用必需条件，并分析大棚增产调控原理。',
 '["暗处理与酒精脱色","控制单一变量","昼夜温差与农业增产"]', '探究实践与科学思维'),

('ch_js_m7geo_u1', 'tb_js_mid_7_geo_1', NULL, 1, 'unit', '第四章', '天气与气候', 'Chapter 4: Weather and Climate',
 '识读气温曲线与降水量柱状图，归纳世界主要气候类型分布规律及影响气候的纬度、海陆、地形因素。',
 '["气温降水图判读","世界主要气候类型","纬度海陆地形影响因素"]', '2022版地理课标·区域认知'),
('ch_js_m7geo_u1_s1', 'tb_js_mid_7_geo_1', 'ch_js_m7geo_u1', 1, 'section', '4.4', '世界的气候', 'World Climate Types',
 '掌握“以温定带、以水定型”气候判读口诀，对比温带季风与地中海气候差异。',
 '["以温定带以水定型","季风气候雨热同期","地中海气候冬雨型"]', '综合思维'),

('ch_js_h10m_u1', 'tb_js_high_10_math_1', NULL, 1, 'unit', '第六章', '幂函数、指数函数和对数函数（苏教版）', 'Chapter 6: Power, Exponential & Logarithmic Functions',
 '系统对比幂、指、对三类基本初等函数的图像、单调性与增长速率，解决复合函数与零点问题。',
 '["指对数互化与运算性质","底数分类讨论单调性","换元法求值域","函数零点存在定理"]', '2019版高中数学课标·江苏新高考'),
('ch_js_h10m_u1_s1', 'tb_js_high_10_math_1', 'ch_js_h10m_u1', 1, 'section', '6.3', '对数函数图像与性质', 'Logarithmic Functions & Graphs',
 '掌握对数函数过定点 (1,0) 及底数 a>1 与 0<a<1 的图像差异，能比较对数值大小。',
 '["定点 (1,0)","中间量法比大小","定义域优先原则"]', '直观想象与逻辑推理'),

('ch_js_h10en_u1', 'tb_js_high_10_en_1', NULL, 1, 'unit', 'Unit 2', 'Let''s Talk Teens', 'Unit 2: Teenager-Parent Communication',
 '阅读青春期亲子沟通议论文，掌握简单句、并列句与复合句辨析，撰写建议信。',
 '["亲子沟通主题词块","三大句子结构辨析","建议信语篇框架"]', '译林版高中英语课标'),
('ch_js_h10en_u1_s1', 'tb_js_high_10_en_1', 'ch_js_h10en_u1', 1, 'section', 'Reading', 'Strangers Under the Same Roof?', 'Reading: Bridging the Generation Gap',
 '分析代际冲突成因与解决路径，运用客观平和的英文表达提出家庭沟通建议。',
 '["议论文论点论据结构","情绪管理表达","共情沟通策略"]', '语言能力与文化意识'),

('ch_js_h10ch_u1', 'tb_js_high_10_chem_1', NULL, 1, 'unit', '专题2', '研究物质的基本方法（物质的量）', 'Topic 2: The Mole & Quantitative Chemistry',
 '建立以物质的量（mol）为核心的宏观质量、微粒数、气体体积与物质的量浓度换算网络。',
 '["阿伏加德罗常数 NA","摩尔质量与气体摩尔体积","物质的量浓度配制","溶液稀释守恒"]', '2019版高中化学课标·苏教版'),
('ch_js_h10ch_u1_s1', 'tb_js_high_10_chem_1', 'ch_js_h10ch_u1', 1, 'section', '第2单元', '溶液组成的定量研究', 'Molar Concentration & Solution Prep',
 '掌握容量瓶检漏、转移、洗涤、定容规范步骤，准确判断俯视仰视刻度线对浓度的误差影响。',
 '["容量瓶使用规范","仰小俯大误差分析","c=1000ρω/M 换算"]', '实验探究与定量思维'),

('ch_js_h10geo_u1', 'tb_js_high_10_geo_1', NULL, 1, 'unit', '第二单元', '从地球圈层看地表环境（流水与风成地貌）', 'Unit 2: Fluvial & Aeolian Landforms',
 '识别冲积扇、河曲、三角洲与雅丹、沙丘地貌，阐释外力侵蚀与堆积对聚落选址的影响。',
 '["河流侵蚀与堆积地貌","风蚀与风积地貌","地貌观察顺序","聚落与地貌关系"]', '2019版高中地理课标·鲁教版'),
('ch_js_h10geo_u1_s1', 'tb_js_high_10_geo_1', 'ch_js_h10geo_u1', 1, 'section', '第3节', '水圈与水循环', 'Hydrosphere & Water Cycle',
 '绘制海陆间大循环示意图，分析城市硬化地面如何改变下渗与地表径流并探讨海绵城市建设。',
 '["蒸发水汽输送降水径流","人类活动对下渗的影响","海绵城市生态原理"]', '人地协调观'),

-- ==================== SHANDONG (5-4 & 6-3) CHAPTERS ====================
('ch_sd_e5m_u1', 'tb_sd_elem_5_math_1', NULL, 1, 'unit', '第三单元', '包装盒——长方体和正方体（青岛版）', 'Unit 3: Cuboids & Cubes (Qingdao Ed.)',
 '认识长方体和正方体的棱长、表面积与体积/容积公式，解决生活包装与排水测体积问题。',
 '["棱长总和与表面积","体积与容积单位换算","不规则物体排水法求体积"]', '山东五四学制小学数学课标'),
('ch_sd_e5m_u1_s1', 'tb_sd_elem_5_math_1', 'ch_sd_e5m_u1', 1, 'section', '3.3', '长方体和正方体的体积', 'Volume of Cuboids & Cubes',
 '通过小正方体拼摆归纳 V=abh 与 V=Sh，区分表面积与体积的概念差异。',
 '["体积公式推导","底面积乘高统一公式","拼接切分表面积变化"]', '空间观念与量感'),

('ch_sd_e4en_pep_u1', 'tb_sd_elem_4_en_pep_1', NULL, 1, 'unit', 'Unit 1', 'My Classroom (6-3 PEP)', 'Unit 1: Classroom Objects & Polite Requests',
 '掌握教室物品词汇及 Where is...? / Let''s clean... 等交际句型，养成爱护班级环境习惯。',
 '["教室物品核心词","Let''s / Let me 祈使句","a-e 开音节拼读"]', '山东六三学制小学英语课标'),
('ch_sd_e4en_pep_u1_s1', 'tb_sd_elem_4_en_pep_1', 'ch_sd_e4en_pep_u1', 1, 'section', 'Part A', 'Let''s Talk & Let''s Learn', 'Part A: Describing Our New Classroom',
 '能用 We have a new classroom. 与方位介词准确介绍教室布置。',
 '["near/on/in/under 方位词","自然拼读 a-e","合作值日情景对话"]', '语言运用'),

('ch_sd_e4en_lk_u1', 'tb_sd_elem_4_en_luke_1', NULL, 1, 'unit', 'Unit 1', 'School Life (5-4 LuKe)', 'Unit 1: School Subjects & Timetable',
 '结合山东五四学制鲁科版进度，谈论最喜欢的学科与每日课表安排。',
 '["学科名词拼读","What subjects do you have?","课程表口语介绍"]', '山东五四学制小学英语课标'),
('ch_sd_e4en_lk_u1_s1', 'tb_sd_elem_4_en_luke_1', 'ch_sd_e4en_lk_u1', 1, 'section', 'Lesson 1', 'We Have English Today', 'Lesson 1: Talking About Today''s Classes',
 '熟练询问并回答当天课程安排，表达对某门学科的喜爱理由。',
 '["Chinese/Math/English/Science","favorite subject 表达","真实课表交流"]', '交际能力'),

('ch_sd_m7cn_u1', 'tb_sd_mid_7_cn_54_1', NULL, 1, 'unit', '第三单元', '山川之美（文言山水名篇）', 'Unit 3: Classical Landscape Prose',
 '借助注释与工具书疏通《三峡》《答谢中书书》《记承天寺夜游》文意，体会文人雅趣。',
 '["重点文言实词虚词","动静结合写景手法","情景交融与闲人心境"]', '山东五四学制初中语文课标'),
('ch_sd_m7cn_u1_s1', 'tb_sd_mid_7_cn_54_1', 'ch_sd_m7cn_u1', 1, 'section', '第10课', '三峡（郦道元）', 'The Three Gorges (Li Daoyuan)',
 '赏析先山后水、按季节变幻描绘三峡雄奇壮丽景致的写景结构与凝练语言。',
 '["四季水势变化","侧面烘托手法","文言精准翻译"]', '文化传承与理解'),

('ch_sd_m7m_u1', 'tb_sd_mid_7_math_54_1', NULL, 1, 'unit', '第六章', '一次函数（鲁教版五四学制）', 'Chapter 6: Linear Functions (LuJiao 5-4)',
 '贴合山东五四学制七年级进度，掌握函数概念、一次函数图像性质、待定系数法及生活建模。',
 '["函数自变量与因变量","一次函数 y=kx+b 图像","斜率 k 与截距 b 作用","一次函数实际应用"]', '山东五四学制初中数学课标'),
('ch_sd_m7m_u1_s1', 'tb_sd_mid_7_math_54_1', 'ch_sd_m7m_u1', 1, 'section', '6.3', '一次函数的图像与性质', 'Graphs & Properties of Linear Functions',
 '通过描点作图归纳 k>0 与 k<0 的增减规律，快速判断直线经过的象限。',
 '["两点法画直线","增减性与象限判断","平行直线斜率相等"]', '数形结合与模型观念'),

('ch_sd_m7en_u1', 'tb_sd_mid_7_en_54_1', NULL, 1, 'unit', 'Unit 4', 'How Was Your School Trip?', 'Unit 4: School Trips & Past Simple',
 '熟练运用一般过去时叙述研学与旅行经历，掌握规则与不规则动词过去式变化。',
 '["一般过去时陈述与疑问","动词过去式变化规则","游记时间顺序写作"]', '山东五四学制初中英语课标'),
('ch_sd_m7en_u1_s1', 'tb_sd_mid_7_en_54_1', 'ch_sd_m7en_u1', 1, 'section', 'Section B', 'Writing a School Trip Diary', 'Section B: Writing a Trip Diary',
 '结合情感形容词对比积极与消极体验，写出结构完整的英文研学日记。',
 '["日记格式与过去时一致性","情感评价形容词","细节拓展技巧"]', '语篇表达'),

('ch_sd_m8p_u1', 'tb_sd_mid_8_phy_54_1', NULL, 1, 'unit', '第五章', '质量与密度（鲁科版）', 'Chapter 5: Mass and Density (LuKe)',
 '掌握托盘天平与量筒操作规范，理解密度公式变形及空心实心、混合密度问题分析。',
 '["天平使用注意事项","密度公式 ρ=m/V","测液体与固体密度实验","密度与生活应用"]', '山东初中物理课标'),
('ch_sd_m8p_u1_s1', 'tb_sd_mid_8_phy_54_1', 'ch_sd_m8p_u1', 1, 'section', '5.3', '测量物质的密度', 'Measuring Material Density',
 '通过“剩余法”测盐水密度减少烧杯挂壁残留误差，培养严谨实验数据评估意识。',
 '["剩余法测液体密度","误差偏大偏小分析","量筒俯视仰视读数"]', '科学探究与实践'),

('ch_sd_m9ch_u1', 'tb_sd_mid_9_chem_54_1', NULL, 1, 'unit', '第二单元', '探秘水世界（鲁教版）', 'Unit 2: Exploring Water & Molecules (LuJiao)',
 '从水的三态变化与电解水实验认识分子与原子概念，掌握水的净化方法与元素符号书写。',
 '["分子性质与微粒观","电解水正氧负氢","过滤吸附蒸馏净水","原子结构示意图"]', '山东初中化学课标'),
('ch_sd_m9ch_u1_s1', 'tb_sd_mid_9_chem_54_1', 'ch_sd_m9ch_u1', 1, 'section', '第3节', '原子的构成与元素', 'Atomic Structure & Elements',
 '理解质子数决定元素种类、最外层电子数决定化学性质，能识别常见离子符号。',
 '["质子中子电子关系","相对原子质量","原子得失电子成离子"]', '宏观辨识与微观探析'),

('ch_sd_m7bio_u1', 'tb_sd_mid_7_bio_54_1', NULL, 1, 'unit', '第一单元', '生物圈中的绿色植物', 'Unit 1: Green Plants & Seed Germination',
 '对比单子叶与双子叶种子结构，探究种子萌发的外界条件并理解植物蒸腾与光合作用。',
 '["菜豆与玉米种子对比","种子萌发对照实验","叶片结构与光合作用"]', '山东初中生物课标'),
('ch_sd_m7bio_u1_s1', 'tb_sd_mid_7_bio_54_1', 'ch_sd_m7bio_u1', 1, 'section', '第1节', '种子的萌发', 'Seed Germination Inquiry',
 '分析适宜温度、一定水分和充足空气三个外界条件，解释发芽率测定的抽样检测原则。',
 '["胚是新植物幼体","多组对照变量控制","随机抽样测发芽率"]', '科学探究'),

('ch_sd_m7geo_u1', 'tb_sd_mid_7_geo_54_1', NULL, 1, 'unit', '第二单元', '中国的自然环境（气候与黄河长江）', 'Unit 2: China Climate, Yellow River & Yangtze River',
 '结合山东母亲河黄河下游“地上河”特征，对比长江与黄河水文特点及生态治理措施。',
 '["季风区与非季风区","黄河中游水土保持与下游地上河","长江黄金水道与水能开发"]', '山东初中地理课标'),
('ch_sd_m7geo_u1_s1', 'tb_sd_mid_7_geo_54_1', 'ch_sd_m7geo_u1', 1, 'section', '第3节', '河流与湖泊——黄河治理', 'Yellow River Governance',
 '分析黄土高原水土流失成因与下游凌汛治理，形成人地协调与流域可持续发展观念。',
 '["地上河成因与治理","凌汛发生河段","流域生态保护"]', '综合思维与人地协调观'),

('ch_sd_h10m_u1', 'tb_sd_high_10_math_1', NULL, 1, 'unit', '第五章', '三角函数（人教A版）', 'Chapter 5: Trigonometric Functions (PEP-A)',
 '掌握任意角与弧度制、同角三角函数关系、诱导公式及 y=Asin(ωx+φ) 图像变换规律。',
 '["弧度制与扇形面积","诱导公式奇变偶不变","三角函数图像平移伸缩","三角恒等变换"]', '2019版高中数学课标·山东新高考'),
('ch_sd_h10m_u1_s1', 'tb_sd_high_10_math_1', 'ch_sd_h10m_u1', 1, 'section', '5.4', '三角函数的图像与性质', 'Graphs & Properties of Trig Functions',
 '熟练运用五点作图法与整体代换法求正弦、余弦函数的单调区间、对称轴与最值。',
 '["整体代换法","周期公式 T=2π/|ω|","对称中心与对称轴"]', '直观想象与数学运算'),

('ch_sd_h10en_u1', 'tb_sd_high_10_en_1', NULL, 1, 'unit', 'Unit 1', 'A New Start (FLTRP)', 'Unit 1: High School Transition & Goal Setting',
 '阅读高中开学第一天日记，系统复习七种基本句型结构，撰写入学反思日志。',
 '["七种英语基本句型","高中适应主题词块","反思日记写作结构"]', '外研版高中英语课标'),
('ch_sd_h10en_u1_s1', 'tb_sd_high_10_en_1', 'ch_sd_h10en_u1', 1, 'section', 'Understanding Ideas', 'My First Day at Senior High', 'Understanding Ideas: First Day Reflections',
 '梳理主人公心情起伏线索，掌握“动作+心理”双线叙事表达技巧。',
 '["情绪变化词汇链","倒装与强调句感知","叙事视角运用"]', '语言能力与思维品质'),

('ch_sd_h10p_u1', 'tb_sd_high_10_phy_1', NULL, 1, 'unit', '第三章', '相互作用与力（鲁科版）', 'Chapter 3: Forces & Static Equilibrium (LuKe)',
 '掌握重力、弹力、摩擦力方向与大小判定，熟练运用平行四边形定则与正交分解解决共点力平衡。',
 '["静摩擦力与滑动摩擦力","力的合成与正交分解","动态平衡图解法","胡克定律实验"]', '2019版高中物理课标·鲁科版'),
('ch_sd_h10p_u1_s1', 'tb_sd_high_10_phy_1', 'ch_sd_h10p_u1', 1, 'section', '3.5', '共点力的平衡条件', 'Equilibrium of Concurrent Forces',
 '运用矢量三角形法与相似三角形法分析三力动态平衡问题，规范绘制受力分析图。',
 '["隔离法与整体法","矢量三角形动态分析","正交分解列方程"]', '物理观念与科学思维'),

('ch_sd_h10ch_u1', 'tb_sd_high_10_chem_1', NULL, 1, 'unit', '第2章', '元素与物质世界（氧化还原与离子反应）', 'Chapter 2: Redox & Ionic Reactions (LuKe)',
 '理解电解质电离与离子方程式书写规则，从化合价升降与电子转移本质分析氧化还原反应。',
 '["强弱电解质与离子共存","离子方程式正误判断","双线桥标电子转移","氧化性还原性强弱比较"]', '2019版高中化学课标·鲁科版'),
('ch_sd_h10ch_u1_s1', 'tb_sd_high_10_chem_1', 'ch_sd_h10ch_u1', 1, 'section', '2.3', '氧化还原反应', 'Redox Reactions & Electron Transfer',
 '准确判断氧化剂、还原剂及氧化产物、还原产物，掌握“升失氧、降得还”与电子守恒配平。',
 '["化合价升降本质","电子得失守恒计算","铁三角转化应用"]', '变化观念与平衡思想'),

('ch_sd_h10geo_u1', 'tb_sd_high_10_geo_1', NULL, 1, 'unit', '第二单元', '从地球圈层看地表环境（大气运动）', 'Unit 2: Atmospheric Circulation & Climate (LuJiao)',
 '结合鲁教版高中地理，阐释大气垂直分层、大气受热过程、热力环流与风向形成机制。',
 '["对流层平流层特征","温室效应原理","高空风与近地面风受力","热力环流应用"]', '2019版高中地理课标·鲁教版'),
('ch_sd_h10geo_u1_s1', 'tb_sd_high_10_geo_1', 'ch_sd_h10geo_u1', 1, 'section', '第2节', '大气圈与大气运动', 'Atmosphere & Wind Dynamics',
 '读懂等压线分布图，根据水平气压梯度力、地转偏向力和摩擦力准确判断南北半球风向与风力大小。',
 '["等压线疏密判风力","北右南左地转偏向","城市风与焚风效应"]', '综合思维与地理实践力')
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 9. Idempotent Demo Class-Textbook Bindings (only when demo school/class/teacher exist)
-- ============================================================================

INSERT INTO class_textbooks (
  id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note
)
SELECT
  'ctb_demo_math_8a',
  'sch_triedu_01',
  'cls_mid_8a',
  'math',
  '数学',
  'tb_bj_mid_8_math_1',
  'usr_teacher_01',
  '八年级(1)班默认数学区域教材（北京版·六三学制）'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
  AND EXISTS (SELECT 1 FROM textbooks WHERE id = 'tb_bj_mid_8_math_1')
ON CONFLICT DO NOTHING;

INSERT INTO class_textbooks (
  id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note
)
SELECT
  'ctb_demo_phy_8a',
  'sch_triedu_01',
  'cls_mid_8a',
  'physics',
  '物理',
  'tb_bj_mid_8_phy_1',
  'usr_teacher_01',
  '八年级(1)班默认物理区域教材（北师大版·2024新修订）'
WHERE EXISTS (SELECT 1 FROM schools WHERE id = 'sch_triedu_01')
  AND EXISTS (SELECT 1 FROM grades_classes WHERE id = 'cls_mid_8a')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_teacher_01')
  AND EXISTS (SELECT 1 FROM textbooks WHERE id = 'tb_bj_mid_8_phy_1')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_class_textbooks_updated_at ON class_textbooks;
CREATE TRIGGER trg_class_textbooks_updated_at
  BEFORE UPDATE ON class_textbooks
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
