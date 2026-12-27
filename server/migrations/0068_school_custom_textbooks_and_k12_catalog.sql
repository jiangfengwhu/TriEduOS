-- 0068_school_custom_textbooks_and_k12_catalog.sql
-- Multi-tenant school-custom textbooks isolation + full K12 catalog backfill (Elementary G1-G6, Middle G7-G8 Term 2, High G10 Vol.2 & G11-G12).
-- Forward-only, strictly idempotent PostgreSQL 16 migration.
-- Backward compatibility: preserves all 27 national_pep Grade 9 textbooks, 119 chapters, and existing kn_<chapter_id> nodes with school_id IS NULL.

-- ============================================================================
-- 1. Extend textbooks table with nullable school_id & created_by_user_id
-- ============================================================================
ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS school_id TEXT REFERENCES schools(id) ON DELETE CASCADE;

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_textbooks_school_id
  ON textbooks (school_id);

CREATE INDEX IF NOT EXISTS idx_textbooks_school_stage_grade
  ON textbooks (school_id, stage, grade_level, subject_code);

-- ============================================================================
-- 2. Seed school_custom curriculum region for school-uploaded custom textbooks
-- ============================================================================
INSERT INTO curriculum_regions (
  code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en,
  description_zh, description_en, sort_order
) VALUES (
  'school_custom',
  '校本自建教材',
  'School Custom Textbooks',
  '6-3',
  '全学段适用（小学1-6、初中7-9、高中10-12校本PDF自主建书）',
  'All K12 Stages (Elementary G1-6, Middle G7-9, High G10-12 School-Custom PDF Textbooks)',
  '支持学校与教师在合规授权下自主上传校本 PDF 教材与讲义，自动提取目录章节树、派生知识图谱节点并建立章节级 RAG 索引，严格按学校多租户隔离。',
  'Allows schools and teachers to upload authorized custom PDF textbooks with automatic chapter tree materialization, knowledge node derivation, and chapter-level RAG indexing under strict school tenant isolation.',
  99
)
ON CONFLICT (code) DO UPDATE SET
  name_zh               = EXCLUDED.name_zh,
  name_en               = EXCLUDED.name_en,
  default_school_system = EXCLUDED.default_school_system,
  stage_note_zh         = EXCLUDED.stage_note_zh,
  stage_note_en         = EXCLUDED.stage_note_en,
  description_zh        = EXCLUDED.description_zh,
  description_en        = EXCLUDED.description_en,
  sort_order            = EXCLUDED.sort_order;

-- ============================================================================
-- 3. Idempotent K12 Catalog Backfill (school_id = NULL)
--    Fills Elementary G1, G2, G6 (6-3), Term 2 for G3-G5 & G7-G8,
--    High G10 Compulsory Vol.2, High G11 & G12 Selective Compulsory volumes.
--    Note: Leaves national_pep Grade 9 untouched (exactly 27 built-in PDFs).
-- ============================================================================
INSERT INTO textbooks (
  id, region_code, stage, school_system, grade_level, semester, semester_en,
  subject_code, subject_zh, subject_en, title_zh, title_en,
  edition_name, publisher, revision_year, curriculum_standard_zh, curriculum_standard_en
) VALUES
-- ---------- Elementary Grade 1 (6-3) ----------
(
  'tb_pep_elem_1_cn_1', 'national_pep', 'elementary', '6-3', 1, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文一年级上册', 'Unified Chinese Grade 1 Term 1',
  '统编版', '人民教育出版社', 2024,
  '依据2022版义务教育语文课标，聚焦汉语拼音启蒙、基础识字写字与儿歌朗读。',
  '2022 Compulsory Chinese Standard: Pinyin foundations, basic literacy, and rhythmic reading.'
),
(
  'tb_pep_elem_1_cn_2', 'national_pep', 'elementary', '6-3', 1, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文一年级下册', 'Unified Chinese Grade 1 Term 2',
  '统编版', '人民教育出版社', 2024,
  '延续一年级识字写字与短文阅读训练，培养查字典习惯与完整句子表达能力。',
  'Continues Grade 1 literacy, short story reading, dictionary skills, and sentence expression.'
),
(
  'tb_pep_elem_1_math_1', 'national_pep', 'elementary', '6-3', 1, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '人教版数学一年级上册', 'PEP Math Grade 1 Term 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖20以内数的认识与加减法、立体图形初步感知与钟表时间启蒙。',
  'Covers numbers and addition/subtraction within 20, basic 3D shapes, and telling time.'
),
(
  'tb_pep_elem_1_math_2', 'national_pep', 'elementary', '6-3', 1, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学一年级下册', 'PEP Math Grade 1 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖20以内退位减法、100以内数的认识与加减法、平面图形拼组与人民币认识。',
  'Covers subtraction with regrouping within 20, numbers within 100, 2D shapes, and currency.'
),

-- ---------- Elementary Grade 2 (6-3) ----------
(
  'tb_pep_elem_2_cn_1', 'national_pep', 'elementary', '6-3', 2, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文二年级上册', 'Unified Chinese Grade 2 Term 1',
  '统编版', '人民教育出版社', 2024,
  '围绕自然观察、童话寓言与古诗背诵，提升独立识字与看图写话能力。',
  'Focuses on nature observation, fables, classical poems, and picture-based writing.'
),
(
  'tb_pep_elem_2_cn_2', 'national_pep', 'elementary', '6-3', 2, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文二年级下册', 'Unified Chinese Grade 2 Term 2',
  '统编版', '人民教育出版社', 2024,
  '强化默读理解、中华传统文化识字与连贯叙事写话训练。',
  'Strengthens silent reading comprehension, cultural literacy, and narrative writing.'
),
(
  'tb_pep_elem_2_math_1', 'national_pep', 'elementary', '6-3', 2, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '人教版数学二年级上册', 'PEP Math Grade 2 Term 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖长度单位、100以内加减法笔算、角的初步认识与表内乘法。',
  'Covers length units, two-digit addition/subtraction, angles, and multiplication tables.'
),
(
  'tb_pep_elem_2_math_2', 'national_pep', 'elementary', '6-3', 2, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学二年级下册', 'PEP Math Grade 2 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖表内除法、混合运算、有余数的除法、万以内数的认识与克和千克。',
  'Covers division tables, mixed operations, division with remainders, numbers to 10,000, and mass.'
),

-- ---------- Elementary Grade 3-5 Term 2 (6-3) ----------
(
  'tb_pep_elem_3_cn_2', 'national_pep', 'elementary', '6-3', 3, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文三年级下册', 'Unified Chinese Grade 3 Term 2',
  '统编版', '人民教育出版社', 2024,
  '聚焦寓言阅读、中华传统节日、观察实验记录与想象习作。',
  'Covers fables, traditional festivals, observation logs, and imaginative composition.'
),
(
  'tb_pep_elem_3_math_2', 'national_pep', 'elementary', '6-3', 3, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学三年级下册', 'PEP Math Grade 3 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖位置与方向、除数是一位数的除法、两位数乘两位数、面积与小数初步认识。',
  'Covers directions, single-digit division, two-digit multiplication, area, and intro decimals.'
),
(
  'tb_pep_elem_4_math_2', 'national_pep', 'elementary', '6-3', 4, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学四年级下册', 'PEP Math Grade 4 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖四则运算与运算律、小数的意义和性质、三角形与平均数统计。',
  'Covers four arithmetic laws, decimal properties, triangles, and statistical averages.'
),
(
  'tb_pep_elem_4_en_2', 'national_pep', 'elementary', '6-3', 4, '下册', 'Term 2',
  'english', '英语', 'English', '人教PEP版英语四年级下册', 'PEP English Grade 4 Term 2',
  '人教PEP版', '人民教育出版社', 2024,
  '围绕学校设施、时间作息、天气与购物情境开展听说读写综合训练。',
  'Covers school facilities, daily schedules, weather, and shopping dialogues.'
),
(
  'tb_pep_elem_5_cn_2', 'national_pep', 'elementary', '6-3', 5, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文五年级下册', 'Unified Chinese Grade 5 Term 2',
  '统编版', '人民教育出版社', 2024,
  '涵盖古典名著阅读单元、人物描写方法与综合性汉字文化探究。',
  'Covers classical novel excerpts, character portrayal, and Chinese character culture inquiry.'
),
(
  'tb_pep_elem_5_math_2', 'national_pep', 'elementary', '6-3', 5, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学五年级下册', 'PEP Math Grade 5 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖因数与倍数、长方体和正方体体积、分数的意义和性质及折线统计图。',
  'Covers factors & multiples, cuboid volume, fraction properties, and line graphs.'
),

-- ---------- Elementary Grade 6 (6-3) ----------
(
  'tb_pep_elem_6_cn_1', 'national_pep', 'elementary', '6-3', 6, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文六年级上册', 'Unified Chinese Grade 6 Term 1',
  '统编版', '人民教育出版社', 2024,
  '涵盖革命岁月叙事、小说阅读策略、围绕中心意思写与艺术之美鉴赏。',
  'Covers historical narratives, fiction reading strategies, thesis-centered writing, and arts appreciation.'
),
(
  'tb_pep_elem_6_cn_2', 'national_pep', 'elementary', '6-3', 6, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文六年级下册', 'Unified Chinese Grade 6 Term 2',
  '统编版', '人民教育出版社', 2024,
  '涵盖民风民俗、外国文学名著、真情流露习作与小升初古诗词综合复习。',
  'Covers folk customs, world literature classics, expressive writing, and elementary review.'
),
(
  'tb_pep_elem_6_math_1', 'national_pep', 'elementary', '6-3', 6, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '人教版数学六年级上册', 'PEP Math Grade 6 Term 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖分数乘除法、比的意义与应用、圆的周长与面积及百分数入门。',
  'Covers fraction multiplication/division, ratios, circle circumference/area, and percentages.'
),
(
  'tb_pep_elem_6_math_2', 'national_pep', 'elementary', '6-3', 6, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学六年级下册', 'PEP Math Grade 6 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖负数初步、百分数应用、圆柱与圆锥、比例与小学数学总复习。',
  'Covers negative numbers, percentage applications, cylinders & cones, proportions, and review.'
),
(
  'tb_pep_elem_6_en_1', 'national_pep', 'elementary', '6-3', 6, '上册', 'Term 1',
  'english', '英语', 'English', '人教PEP版英语六年级上册', 'PEP English Grade 6 Term 1',
  '人教PEP版', '人民教育出版社', 2024,
  '围绕问路交通、周末计划、兴趣爱好与职业理想深化语篇阅读与写作。',
  'Covers directions & transport, weekend plans, hobbies, and career aspirations.'
),
(
  'tb_pep_elem_6_en_2', 'national_pep', 'elementary', '6-3', 6, '下册', 'Term 2',
  'english', '英语', 'English', '人教PEP版英语六年级下册', 'PEP English Grade 6 Term 2',
  '人教PEP版', '人民教育出版社', 2024,
  '围绕比较级、一般过去时叙事与毕业季回顾完成小学英语综合衔接。',
  'Covers comparatives, simple past narratives, and elementary-to-middle transition review.'
),

-- ---------- Middle Grade 7 & 8 Term 2 (6-3) ----------
(
  'tb_pep_mid_7_cn_2', 'national_pep', 'middle', '6-3', 7, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文七年级下册', 'Unified Chinese Grade 7 Term 2',
  '统编版', '人民教育出版社', 2024,
  '涵盖杰出人物传记、家国情怀散文、托物言志文言文与科幻探险阅读。',
  'Covers biographies, patriotic prose, allegorical classical essays, and sci-fi exploration.'
),
(
  'tb_pep_mid_7_math_2', 'national_pep', 'middle', '6-3', 7, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学七年级下册', 'PEP Math Grade 7 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖相交线与平行线、实数、平面直角坐标系、二元一次方程组与不等式组。',
  'Covers parallel lines, real numbers, coordinate plane, linear systems, and inequalities.'
),
(
  'tb_pep_mid_7_en_2', 'national_pep', 'middle', '6-3', 7, '下册', 'Term 2',
  'english', '英语', 'English', '人教版英语七年级下册', 'PEP English Grade 7 Term 2',
  '人教版', '人民教育出版社', 2024,
  '围绕校园规则、动物保护、健康饮食与周末见闻拓展时态与语篇能力。',
  'Covers school rules, wildlife, healthy habits, and past/progressive tense narratives.'
),
(
  'tb_pep_mid_8_cn_2', 'national_pep', 'middle', '6-3', 8, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文八年级下册', 'Unified Chinese Grade 8 Term 2',
  '统编版', '人民教育出版社', 2024,
  '涵盖民俗文化、科学说明文、古诗文经典、演讲词撰写与游记散文。',
  'Covers folk traditions, scientific exposition, classical poetry, speeches, and travelogues.'
),
(
  'tb_pep_mid_8_math_2', 'national_pep', 'middle', '6-3', 8, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学八年级下册', 'PEP Math Grade 8 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖二次根式、勾股定理、平行四边形、一次函数与数据分析。',
  'Covers radicals, Pythagorean theorem, parallelograms, linear functions, and data analysis.'
),
(
  'tb_pep_mid_8_en_2', 'national_pep', 'middle', '6-3', 8, '下册', 'Term 2',
  'english', '英语', 'English', '人教版英语八年级下册', 'PEP English Grade 8 Term 2',
  '人教版', '人民教育出版社', 2024,
  '围绕志愿服务、人际沟通、自然地理与现在完成时深化读写素养。',
  'Covers volunteering, communication, geography, and present perfect tense.'
),
(
  'tb_pep_mid_8_phy_2', 'national_pep', 'middle', '6-3', 8, '下册', 'Term 2',
  'physics', '物理', 'Physics', '人教版物理八年级下册', 'PEP Physics Grade 8 Term 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖力与运动、压强与浮力、功和机械能及简单机械实验探究。',
  'Covers force & motion, pressure & buoyancy, work & mechanical energy, and simple machines.'
),

-- ---------- High Grade 10 Compulsory Vol. 2 (unified) ----------
(
  'tb_pep_high_10_cn_2', 'national_pep', 'high', 'unified', 10, '必修下册', 'Compulsory Vol. 2',
  'chinese', '语文', 'Chinese', '统编版高中语文必修下册', 'Unified High School Chinese Compulsory Vol. 2',
  '统编版', '人民教育出版社', 2024,
  '涵盖先秦诸子散文、中外戏剧经典、信息性阅读、古代建筑美学与整本书《红楼梦》研读。',
  'Covers Pre-Qin philosophy, world drama, informational reading, and Dream of the Red Chamber.'
),
(
  'tb_pep_high_10_math_2', 'national_pep', 'high', 'unified', 10, '必修第二册', 'Compulsory Vol. 2',
  'math', '数学', 'Mathematics', '人教A版高中数学必修第二册', 'PEP-A High School Math Compulsory Vol. 2',
  '人教A版', '人民教育出版社', 2024,
  '涵盖平面向量及其应用、复数、立体几何初步、统计与概率基础。',
  'Covers planar vectors, complex numbers, solid geometry foundations, statistics, and probability.'
),
(
  'tb_pep_high_10_en_2', 'national_pep', 'high', 'unified', 10, '必修第二册', 'Compulsory Vol. 2',
  'english', '英语', 'English', '人教版高中英语必修第二册', 'PEP High School English Compulsory Vol. 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖文化遗产、野生动物保护、互联网与历史传统五大主题单元。',
  'Covers cultural heritage, wildlife protection, internet life, history & traditions, and music.'
),
(
  'tb_pep_high_10_phy_2', 'national_pep', 'high', 'unified', 10, '必修第二册', 'Compulsory Vol. 2',
  'physics', '物理', 'Physics', '人教版高中物理必修第二册', 'PEP High School Physics Compulsory Vol. 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖抛体运动、圆周运动、万有引力与宇宙航行及机械能守恒定律。',
  'Covers projectile motion, circular motion, universal gravitation, and conservation of energy.'
),
(
  'tb_pep_high_10_chem_2', 'national_pep', 'high', 'unified', 10, '必修第二册', 'Compulsory Vol. 2',
  'chemistry', '化学', 'Chemistry', '人教版高中化学必修第二册', 'PEP High School Chemistry Compulsory Vol. 2',
  '人教版', '人民教育出版社', 2024,
  '涵盖化工生产中的重要非金属元素、化学反应与能量、有机化合物入门与自然资源开发。',
  'Covers key nonmetals, chemical energy & rates, introductory organic chemistry, and resources.'
),

-- ---------- High Grade 11 Selective Compulsory Vol. 1 & 2 (unified) ----------
(
  'tb_pep_high_11_cn_1', 'national_pep', 'high', 'unified', 11, '选择性必修上册', 'Selective Compulsory Vol. 1',
  'chinese', '语文', 'Chinese', '统编版高中语文选择性必修上册', 'Unified High School Chinese Selective Vol. 1',
  '统编版', '人民教育出版社', 2024,
  '聚焦先秦儒道墨法思想、外国经典小说与逻辑思辨写作。',
  'Focuses on classical Chinese thought, world fiction classics, and logical argumentation.'
),
(
  'tb_pep_high_11_math_1', 'national_pep', 'high', 'unified', 11, '选择性必修第一册', 'Selective Compulsory Vol. 1',
  'math', '数学', 'Mathematics', '人教A版高中数学选择性必修第一册', 'PEP-A High School Math Selective Vol. 1',
  '人教A版', '人民教育出版社', 2024,
  '涵盖空间向量与立体几何、直线和圆的方程、圆锥曲线的方程。',
  'Covers 3D spatial vectors, lines & circles, and conic sections.'
),
(
  'tb_pep_high_11_math_2', 'national_pep', 'high', 'unified', 11, '选择性必修第二册', 'Selective Compulsory Vol. 2',
  'math', '数学', 'Mathematics', '人教A版高中数学选择性必修第二册', 'PEP-A High School Math Selective Vol. 2',
  '人教A版', '人民教育出版社', 2024,
  '涵盖数列（等差与等比数列）及一元函数的导数及其应用。',
  'Covers sequences & series and single-variable derivatives and their applications.'
),
(
  'tb_pep_high_11_en_1', 'national_pep', 'high', 'unified', 11, '选择性必修第一册', 'Selective Compulsory Vol. 1',
  'english', '英语', 'English', '人教版高中英语选择性必修第一册', 'PEP High School English Selective Vol. 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖卓越人物、未来科技、国家公园、肢体语言与现代农业主题语篇。',
  'Covers people of achievement, future tech, national parks, body language, and agriculture.'
),
(
  'tb_pep_high_11_phy_1', 'national_pep', 'high', 'unified', 11, '选择性必修第一册', 'Selective Compulsory Vol. 1',
  'physics', '物理', 'Physics', '人教版高中物理选择性必修第一册', 'PEP High School Physics Selective Vol. 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖动量守恒定律、机械振动、机械波与光的折射衍射干涉。',
  'Covers conservation of momentum, oscillations, mechanical waves, and wave optics.'
),
(
  'tb_pep_high_11_chem_1', 'national_pep', 'high', 'unified', 11, '选择性必修第一册', 'Selective Compulsory Vol. 1',
  'chemistry', '化学', 'Chemistry', '人教版高中化学选择性必修第一册', 'PEP High School Chemistry Selective Vol. 1',
  '人教版', '人民教育出版社', 2024,
  '涵盖化学反应的热效应、化学反应速率与化学平衡、水溶液中的离子反应与电化学。',
  'Covers thermochemistry, kinetics & equilibrium, aqueous ionic equilibria, and electrochemistry.'
),

-- ---------- High Grade 12 Selective Compulsory Vol. 3 & Gaokao Review (unified) ----------
(
  'tb_pep_high_12_cn_3', 'national_pep', 'high', 'unified', 12, '选择性必修下册', 'Selective Compulsory Vol. 3',
  'chinese', '语文', 'Chinese', '统编版高中语文选择性必修下册', 'Unified High School Chinese Selective Vol. 3',
  '统编版', '人民教育出版社', 2024,
  '涵盖中华古典诗词鉴赏、现当代文学经典、自然科学论著研读与高考读写综合提升。',
  'Covers classical poetry, modern Chinese literature, science essays, and Gaokao synthesis.'
),
(
  'tb_pep_high_12_math_3', 'national_pep', 'high', 'unified', 12, '选择性必修第三册', 'Selective Compulsory Vol. 3',
  'math', '数学', 'Mathematics', '人教A版高中数学选择性必修第三册', 'PEP-A High School Math Selective Vol. 3',
  '人教A版', '人民教育出版社', 2024,
  '涵盖计数原理与排列组合、随机变量及其分布、成对数据的统计分析。',
  'Covers counting principles, random variables & distributions, and paired data regression.'
),
(
  'tb_pep_high_12_en_3', 'national_pep', 'high', 'unified', 12, '选择性必修第三册', 'Selective Compulsory Vol. 3',
  'english', '英语', 'English', '人教版高中英语选择性必修第三册', 'PEP High School English Selective Vol. 3',
  '人教版', '人民教育出版社', 2024,
  '涵盖艺术鉴赏、健康生活、环境保护、逆境成长与诗歌欣赏主题语篇。',
  'Covers art, healthy lifestyle, environmental protection, adversity & courage, and poetry.'
),
(
  'tb_pep_high_12_phy_3', 'national_pep', 'high', 'unified', 12, '选择性必修第三册', 'Selective Compulsory Vol. 3',
  'physics', '物理', 'Physics', '人教版高中物理选择性必修第三册', 'PEP High School Physics Selective Vol. 3',
  '人教版', '人民教育出版社', 2024,
  '涵盖分子动理论、气体固体液体、热力学定律、原子结构与原子核。',
  'Covers kinetic theory, thermodynamics, atomic structure, and nuclear physics.'
),
(
  'tb_pep_high_12_chem_3', 'national_pep', 'high', 'unified', 12, '选择性必修第三册', 'Selective Compulsory Vol. 3',
  'chemistry', '化学', 'Chemistry', '人教版高中化学选择性必修第三册', 'PEP High School Chemistry Selective Vol. 3',
  '人教版', '人民教育出版社', 2024,
  '涵盖有机化合物的结构特点、烃与卤代烃、烃的衍生物、生物大分子与合成高分子。',
  'Covers organic structure, hydrocarbons, functional derivatives, biomolecules, and polymers.'
)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 4. Seed Representative Initial Chapters for Newly Backfilled K12 Textbooks
-- ============================================================================
INSERT INTO textbook_chapters (
  id, textbook_id, parent_id, sort_order, node_type, code, title_zh, title_en,
  learning_objectives, key_points_json, curriculum_standard, start_page, end_page
) VALUES
-- Elementary G1 Math Term 1
('ch_pep_e1m1_u1', 'tb_pep_elem_1_math_1', NULL, 10, 'unit', '第1单元', '5以内数的认识和加减法', 'Numbers and Operations within 5', '掌握1-5的读写、大小比较与加减法含义', '["1-5的认识","分与合","5以内加减法"]', '2022课标·数与代数', 1, 33),
('ch_pep_e1m1_u2', 'tb_pep_elem_1_math_1', NULL, 20, 'unit', '第2单元', '6~10的认识和加减法', 'Numbers and Operations 6 to 10', '熟练计算10以内加减与连加连减', '["6-10的认识","凑十法准备","连加连减"]', '2022课标·数与代数', 34, 68),
('ch_pep_e1m1_u3', 'tb_pep_elem_1_math_1', NULL, 30, 'unit', '第3单元', '20以内的进位加法', 'Addition with Carrying within 20', '掌握凑十法完成20以内进位加法', '["9加几","8/7/6加几","凑十法"]', '2022课标·数与代数', 69, 98),
-- Elementary G2 Math Term 1
('ch_pep_e2m1_u1', 'tb_pep_elem_2_math_1', NULL, 10, 'unit', '第1单元', '长度单位', 'Units of Length', '认识厘米和米，掌握线段测量方法', '["厘米与米","线段测量","长度估测"]', '2022课标·图形与几何', 1, 16),
('ch_pep_e2m1_u2', 'tb_pep_elem_2_math_1', NULL, 20, 'unit', '第2单元', '100以内的加法和减法（二）', 'Addition and Subtraction within 100', '掌握两位数进位加与退位减竖式计算', '["两位数进位加","两位数退位减","连加连减混合"]', '2022课标·数与代数', 17, 45),
('ch_pep_e2m1_u3', 'tb_pep_elem_2_math_1', NULL, 30, 'unit', '第4单元', '表内乘法（一）', 'Multiplication Tables I', '理解乘法意义并熟记1-6乘法口诀', '["乘法的初步认识","2-6乘法口诀","乘加乘减"]', '2022课标·数与代数', 46, 78),
-- Elementary G6 Math Term 1
('ch_pep_e6m1_u1', 'tb_pep_elem_6_math_1', NULL, 10, 'unit', '第1单元', '分数乘法', 'Fraction Multiplication', '掌握分数乘整数、分数乘分数及简便运算', '["分数乘整数","分数乘分数","分数混合运算"]', '2022课标·数与代数', 1, 26),
('ch_pep_e6m1_u2', 'tb_pep_elem_6_math_1', NULL, 20, 'unit', '第3单元', '分数除法', 'Fraction Division', '理解倒数概念并能列方程解决分数实际问题', '["倒数的认识","分数除法","工程问题"]', '2022课标·数与代数', 27, 56),
('ch_pep_e6m1_u3', 'tb_pep_elem_6_math_1', NULL, 30, 'unit', '第5单元', '圆', 'Circles', '掌握圆的周长与面积公式及扇形基础', '["圆的认识","圆的周长","圆的面积"]', '2022课标·图形与几何', 57, 88),
-- High G10 Math Compulsory Vol. 2
('ch_pep_h10m2_u6', 'tb_pep_high_10_math_2', NULL, 10, 'unit', '第6章', '平面向量及其应用', 'Planar Vectors and Applications', '掌握向量线性运算、数量积及正余弦定理解三角形', '["平面向量线性运算","数量积","正弦定理与余弦定理"]', '2019高中数学课标', 1, 64),
('ch_pep_h10m2_u7', 'tb_pep_high_10_math_2', NULL, 20, 'unit', '第7章', '复数', 'Complex Numbers', '理解复数代数形式、几何意义与四则运算', '["复数的概念","复数的四则运算","复数的几何意义"]', '2019高中数学课标', 65, 94),
('ch_pep_h10m2_u8', 'tb_pep_high_10_math_2', NULL, 30, 'unit', '第8章', '立体几何初步', 'Introduction to Solid Geometry', '掌握空间点线面位置关系与简单几何体表面积体积', '["基本立体图形","线面平行与垂直","空间角"]', '2019高中数学课标', 95, 168),
-- High G11 Math Selective Vol. 1
('ch_pep_h11m1_u1', 'tb_pep_high_11_math_1', NULL, 10, 'unit', '第1章', '空间向量与立体几何', 'Spatial Vectors and Solid Geometry', '用空间向量法求空间角与空间距离', '["空间向量基本定理","空间直角坐标系","向量法求二面角"]', '2019高中数学课标', 1, 52),
('ch_pep_h11m1_u2', 'tb_pep_high_11_math_1', NULL, 20, 'unit', '第2章', '直线和圆的方程', 'Equations of Lines and Circles', '掌握直线斜率方程、圆的标准方程及位置关系', '["直线方程","点到直线距离","直线与圆的位置关系"]', '2019高中数学课标', 53, 104),
('ch_pep_h11m1_u3', 'tb_pep_high_11_math_1', NULL, 30, 'unit', '第3章', '圆锥曲线的方程', 'Equations of Conic Sections', '掌握椭圆、双曲线与抛物线的定义、标准方程与几何性质', '["椭圆","双曲线","抛物线","直线与圆锥曲线"]', '2019高中数学课标', 105, 162),
-- High G12 Math Selective Vol. 3
('ch_pep_h12m3_u6', 'tb_pep_high_12_math_3', NULL, 10, 'unit', '第6章', '计数原理', 'Counting Principles', '掌握分类加法、分步乘法、排列组合与二项式定理', '["两个计数原理","排列与组合","二项式定理"]', '2019高中数学课标', 1, 46),
('ch_pep_h12m3_u7', 'tb_pep_high_12_math_3', NULL, 20, 'unit', '第7章', '随机变量及其分布', 'Random Variables and Distributions', '掌握条件概率、二项分布、超几何分布与正态分布', '["条件概率与全概率","离散型随机变量","二项分布与正态分布"]', '2019高中数学课标', 47, 96),
('ch_pep_h12m3_u8', 'tb_pep_high_12_math_3', NULL, 30, 'unit', '第8章', '成对数据的统计分析', 'Statistical Analysis of Paired Data', '掌握线性回归模型与独立性检验方法', '["相关系数","一元线性回归","独立性检验"]', '2019高中数学课标', 97, 140)
ON CONFLICT DO NOTHING;
