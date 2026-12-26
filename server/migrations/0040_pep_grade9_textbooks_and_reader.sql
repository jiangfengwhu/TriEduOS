-- 0040: National PEP Grade 9 27 Full-Subject Textbooks, PDF Reader Metadata & Multi-Tenant Document Key Isolation
-- Forward-only, idempotent PostgreSQL 16 migration.

-- ============================================================================
-- 1. Extend textbooks table with built-in PDF source & bookshelf metadata
-- ============================================================================
ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS pdf_source_type TEXT NOT NULL DEFAULT '';

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS pdf_source_id TEXT NOT NULL DEFAULT '';

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS pdf_filename TEXT NOT NULL DEFAULT '';

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS pdf_file_size BIGINT NOT NULL DEFAULT 0;

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS cover_accent TEXT NOT NULL DEFAULT '';

ALTER TABLE textbooks
  ADD COLUMN IF NOT EXISTS revision_label TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_textbooks_pdf_source_type
  ON textbooks (pdf_source_type);

CREATE INDEX IF NOT EXISTS idx_textbooks_grade_subject
  ON textbooks (grade_level, subject_code);

-- ============================================================================
-- 2. Migrate textbook_documents UNIQUE(r2_key) -> UNIQUE(school_id, r2_key)
--    so multiple schools can independently open & annotate built-in textbooks
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'textbook_documents'
      AND con.conname = 'textbook_documents_r2_key_key'
  ) THEN
    ALTER TABLE textbook_documents
      DROP CONSTRAINT textbook_documents_r2_key_key;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'textbook_documents'
      AND con.conname = 'uq_textbook_documents_school_r2_key'
  ) THEN
    ALTER TABLE textbook_documents
      ADD CONSTRAINT uq_textbook_documents_school_r2_key
      UNIQUE (school_id, r2_key);
  END IF;
END $$;

-- ============================================================================
-- 3. Seed National PEP Curriculum Region (sort_order = 0)
-- ============================================================================
INSERT INTO curriculum_regions (
  code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en,
  description_zh, description_en, sort_order
) VALUES (
  'national_pep',
  '全国人教版（统编/2022课标）',
  'National PEP (2022 Curriculum)',
  '6-3',
  '六三学制（全国统编/人教版2022课标修订全科内置高清PDF教材）',
  '6-3 System (National Unified / PEP 2022 Curriculum Built-in PDF Textbooks)',
  '内置人民教育出版社初三（九年级）全科27本高清电子教材，覆盖语文、数学、英语、物理、化学、世界历史、道德与法治、日语、俄语、美术、音乐（五线谱/简谱）及艺术·影视/戏剧/舞蹈，支持流式阅读与三端批注协同。',
  'Built-in 27 PEP Grade 9 full-subject PDF textbooks covering Chinese, Math, English, Physics, Chemistry, World History, Morality & Law, Japanese, Russian, Fine Art, Music (Staff/Jianpu), and Performing Arts (Film/Drama/Dance) with streaming reader and multi-role annotations.',
  0
)
ON CONFLICT (code) DO UPDATE SET
  name_zh = EXCLUDED.name_zh,
  name_en = EXCLUDED.name_en,
  default_school_system = EXCLUDED.default_school_system,
  stage_note_zh = EXCLUDED.stage_note_zh,
  stage_note_en = EXCLUDED.stage_note_en,
  description_zh = EXCLUDED.description_zh,
  description_en = EXCLUDED.description_en,
  sort_order = EXCLUDED.sort_order;

-- ============================================================================
-- 4. Seed All 27 PEP Grade 9 Full-Subject Textbooks (Idempotent Upsert)
-- ============================================================================
INSERT INTO textbooks (
  id, region_code, stage, school_system, grade_level, semester, semester_en,
  subject_code, subject_zh, subject_en, title_zh, title_en,
  edition_name, publisher, revision_year, curriculum_standard_zh, curriculum_standard_en,
  pdf_source_type, pdf_source_id, pdf_filename, pdf_file_size, cover_accent, revision_label
) VALUES
(
  'tb_pep_g9_chinese_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'chinese', '语文', 'Chinese', '统编版语文九年级上册（2022版课标修订）', 'Unified Chinese Grade 9 Term 1 (2022 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '依据《义务教育语文课程标准（2022年版）》修订，涵盖现代诗歌、议论性文章、古典游记、中外小说及古白话小说精读与写作任务群。',
  'Aligned with 2022 Compulsory Chinese Standard: modern poetry, argumentative essays, classical travelogues, fiction, and vernacular classics.',
  'gdrive', '1jDVtdZ7Yy0ntrLYPGNgY4_H3CEfqDAbp', '义务教育教科书·语文_九年级上册（2022版课标修订）.pdf', 16905079, 'chinese', '2022版课标修订'
),
(
  'tb_pep_g9_chinese_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'chinese', '语文', 'Chinese', '统编版语文九年级下册', 'Unified Chinese Grade 9 Term 2',
  '统编版', '人民教育出版社', 2023,
  '统编九年级下册语文，聚焦家国情怀现代诗、经典短篇小说、文言史传与策论、文艺鉴赏、戏剧活动探究及古诗文综合复习。',
  'Unified Grade 9 Term 2 Chinese: patriotic poetry, short stories, classical historical prose, literary criticism, drama inquiry, and classical poetry.',
  'gdrive', '1RPTJUOEwcREZvauvJpoCCcU3JiI9rIHa', '义务教育教科书·语文_九年级下册.pdf', 19716405, 'chinese', '统编版'
),
(
  'tb_pep_g9_math_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'math', '数学', 'Mathematics', '人教版数学九年级上册（2022版课标修订）', 'PEP Mathematics Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育数学课标修订，系统构建一元二次方程、二次函数、图形旋转、圆与概率初步五大中考核心知识模块。',
  'Aligned with 2022 Math Standard: quadratic equations, quadratic functions, geometric rotation, circles, and introductory probability.',
  'gdrive', '1dX5P7Vj58HNR6B6ik7ipRFzMQ8eb9uef', '义务教育教科书·数学_九年级上册（2022版课标修订）.pdf', 17284611, 'math', '2022版课标修订'
),
(
  'tb_pep_g9_math_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'math', '数学', 'Mathematics', '人教版数学九年级下册', 'PEP Mathematics Grade 9 Term 2',
  '人教版', '人民教育出版社', 2023,
  '人教版九年级下册数学，涵盖反比例函数、相似三角形与位似、锐角三角函数及解直角三角形、投影与三视图。',
  'PEP Grade 9 Term 2 Math: inverse proportional functions, similarity, trigonometric ratios & right-triangle solving, and projections/views.',
  'gdrive', '1VOQibE5G1VVVJxJHPHZ_AMKm0aUsfFa1', '义务教育教科书·数学_九年级下册.pdf', 10269933, 'math', '人教版'
),
(
  'tb_pep_g9_english_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'english', '英语', 'English', '人教版英语九年级上册（2022版课标修订）', 'PEP English Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育英语课标修订，围绕学习策略、传统节日、文化礼仪、成长变化、发明创造与规则意识深化听说读写综合素养。',
  'Aligned with 2022 English Standard: learning strategies, festivals, polite communication, personal growth, inventions, and rules.',
  'gdrive', '19mOhhD5UsJBhrKMJnxohOFiAhqj8I7Zz', '义务教育教科书·英语_九年级上册（2022版课标修订）.pdf', 22859697, 'english', '2022版课标修订'
),
(
  'tb_pep_g9_physics_all', 'national_pep', 'middle', '6-3', 9, '全一册', 'Full Volume',
  'physics', '物理', 'Physics', '人教版物理九年级全一册（2022版课标修订）', 'PEP Physics Grade 9 Full Volume (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育物理课标修订，涵盖内能与热机、电流与电路、电压与电阻、欧姆定律、电功率、家庭电路、电与磁、信息传递及能源可持续发展。',
  'Aligned with 2022 Physics Standard: internal energy & heat engines, circuits, voltage/resistance, Ohm''s law, electric power, magnetism, and energy.',
  'gdrive', '14NypWGeoq8fdrp_T1SkeSAgveOmIOwL_', '义务教育教科书·物理_九年级全一册（2022版课标修订）.pdf', 26794457, 'physics', '2022版课标修订'
),
(
  'tb_pep_g9_chemistry_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'chemistry', '化学', 'Chemistry', '人教版化学九年级上册（2022版课标修订）', 'PEP Chemistry Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育化学课标修订，建立宏微结合思维，涵盖空气与氧气、物质构成的奥秘、自然界的水、化学反应定量关系、碳和碳的氧化物及能源利用。',
  'Aligned with 2022 Chemistry Standard: air & oxygen, atomic structure, water, quantitative chemical reactions, carbon oxides, and energy utilization.',
  'gdrive', '10OAZtKW7A38ZD27xovyhOLeOctxjuo5U', '义务教育教科书·化学_九年级上册（2022版课标修订）.pdf', 22372171, 'chemistry', '2022版课标修订'
),
(
  'tb_pep_g9_chemistry_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'chemistry', '化学', 'Chemistry', '人教版化学九年级下册（2022版课标修订）', 'PEP Chemistry Grade 9 Term 2 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育化学课标修订，系统学习金属和金属材料、溶液与溶解度、常见的酸碱盐及复分解反应、化学与社会可持续发展。',
  'Aligned with 2022 Chemistry Standard: metals & alloys, solutions & solubility, acids/bases/salts, and chemistry for sustainable society.',
  'gdrive', '1ME6FyUE_1uotxCtbdXlAVTlm107q-86P', '义务教育教科书·化学_九年级下册（2022版课标修订）.pdf', 13874922, 'chemistry', '2022版课标修订'
),
(
  'tb_pep_g9_history_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'history', '历史', 'History', '统编版世界历史九年级上册（2022版课标修订）', 'Unified World History Grade 9 Term 1 (2022 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '依据2022版义务教育历史课标修订，梳理古代亚非与欧洲文明、封建时代欧亚国家、走向近代、资本主义制度初步确立与第一次工业革命。',
  'Aligned with 2022 History Standard: ancient civilizations, medieval Eurasia, early modern era, rise of capitalism, and First Industrial Revolution.',
  'gdrive', '1Mtl8yQIPeP_jx3yllMu5wClgEIn7zmGK', '义务教育教科书·世界历史_九年级上册（2022版课标修订）.pdf', 29930557, 'history', '2022版课标修订'
),
(
  'tb_pep_g9_history_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'history', '历史', 'History', '统编版世界历史九年级下册', 'Unified World History Grade 9 Term 2',
  '统编版', '人民教育出版社', 2023,
  '统编世界历史九年级下册，系统学习殖民地反抗与资本主义制度扩展、第二次工业革命、一战与战后初期、经济大危机与二战、二战后世界格局演变。',
  'Unified Grade 9 Term 2 World History: anti-colonial struggles, Second Industrial Revolution, WWI & WWII, Cold War, and contemporary multipolar world.',
  'gdrive', '1AjxYdsEnB1Rb7-KJBWYwHh3O1grchHYo', '义务教育教科书·世界历史_九年级下册.pdf', 18044217, 'history', '统编版'
),
(
  'tb_pep_g9_morality_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'morality_politics', '道德与法治', 'Morality & Law', '统编版道德与法治九年级上册（2022版课标修订）', 'Unified Morality & Law Grade 9 Term 1 (2022 Rev.)',
  '统编版', '人民教育出版社', 2024,
  '依据2022版义务教育道德与法治课标修订，聚焦富强与创新、民主与法治、文明与家园、和谐与梦想四大主题，培育政治认同与法治观念。',
  'Aligned with 2022 Morality & Law Standard: prosperity & innovation, democracy & rule of law, civilization & ecology, and national harmony.',
  'gdrive', '1hSv1j3Y3K8ZzUUH5xoTK4wSNUkpf8iIw', '义务教育教科书·道德与法治_九年级上册（2022版课标修订）.pdf', 12795217, 'morality', '2022版课标修订'
),
(
  'tb_pep_g9_morality_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'morality_politics', '道德与法治', 'Morality & Law', '统编版道德与法治九年级下册', 'Unified Morality & Law Grade 9 Term 2',
  '统编版', '人民教育出版社', 2023,
  '统编九年级下册道德与法治，围绕我们共同的世界、世界舞台上的中国及走向未来的少年展开，涵养人类命运共同体意识与生涯规划能力。',
  'Unified Grade 9 Term 2 Morality & Law: our shared world, China on the global stage, and youth preparing for future careers and citizenship.',
  'gdrive', '1fHsRXeQYRkgjTtGzVWws5yafr8YDYJCf', '义务教育教科书·道德与法治_九年级下册.pdf', 11990165, 'morality', '统编版'
),
(
  'tb_pep_g9_japanese_all', 'national_pep', 'middle', '6-3', 9, '全一册', 'Full Volume',
  'japanese', '日语', 'Japanese', '人教版日语九年级全一册（2022版课标修订）', 'PEP Japanese Grade 9 Full Volume (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育日语课标修订，涵盖校园生活、文化体验、社会实践、环保科技与毕业展望等交际语境及敬体/简体与复合句表达。',
  'Aligned with 2022 Japanese Standard: school life, cultural exchange, social practice, environment/science, and graduation reflections.',
  'gdrive', '19YH1fZMRl5_cq9JArk9CWO5TBb3TQumB', '义务教育教科书·日语_九年级全一册（2022版课标修订）.pdf', 23419587, 'language', '2022版课标修订'
),
(
  'tb_pep_g9_russian_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'russian', '俄语', 'Russian', '人教版俄语九年级上册（2022版课标修订）', 'PEP Russian Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育俄语课标修订，深化名动词变格变位、时间与地点表达、中俄文化交流与日常生活实用交际语篇。',
  'Aligned with 2022 Russian Standard: declensions/conjugations, everyday communication, and Sino-Russian cultural exchange.',
  'gdrive', '1vHDEslcTHVN-CciEgo2SA9Kyf_0K4RxT', '义务教育教科书·俄语_九年级上册（2022版课标修订）.pdf', 9749474, 'language', '2022版课标修订'
),
(
  'tb_pep_g9_russian_all', 'national_pep', 'middle', '6-3', 9, '全一册', 'Full Volume',
  'russian', '俄语', 'Russian', '人教版俄语九年级全一册', 'PEP Russian Grade 9 Full Volume',
  '人教版', '人民教育出版社', 2023,
  '人教版九年级全一册俄语，系统整合初中阶段核心词法、句法、复合句阅读与跨文化主题写作训练。',
  'PEP Grade 9 Full Volume Russian: comprehensive review of morphology, syntax, reading comprehension, and cross-cultural writing.',
  'gdrive', '1V08HSNIw9biH3jR5soknfTexa5tvxpzP', '义务教育教科书·俄语_九年级全一册.pdf', 17577874, 'language', '人教版'
),
(
  'tb_pep_g9_art_fine_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'art', '美术', 'Fine Art', '人教版美术九年级上册（2022版课标修订）', 'PEP Fine Art Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，涵盖中外美术鉴赏、造型表现、视觉传达设计与传统工艺传承实践。',
  'Aligned with 2022 Art Standard: Chinese and world art appreciation, modeling & expression, visual communication design, and heritage crafts.',
  'gdrive', '1ko8OSjsS2TC-D3iFXol3Gh9toP8CS6jm', '义务教育教科书·美术_九年级上册（2022版课标修订）.pdf', 15247173, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_fine_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'art', '美术', 'Fine Art', '人教版美术九年级下册', 'PEP Fine Art Grade 9 Term 2',
  '人教版', '人民教育出版社', 2023,
  '人教版九年级下册美术，聚焦现代美术流派赏析、环境与公共空间设计、毕业创意展示与审美评述。',
  'PEP Grade 9 Term 2 Fine Art: modern art movements, environmental & public design, and graduation exhibition curation.',
  'gdrive', '1_o2jKIyJtAu2nZyZUyjJw88Fp5xFzYaC', '义务教育教科书·美术_九年级下册.pdf', 17504088, 'art', '人教版'
),
(
  'tb_pep_g9_music_staff_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'music', '音乐（五线谱）', 'Music (Staff Notation)', '人教版音乐（五线谱）九年级上册（2022版课标修订）', 'PEP Music (Staff) Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，以五线谱识读为主线，涵盖合唱艺术、民族音乐瑰宝、西洋古典交响乐与音乐剧赏析。',
  'Aligned with 2022 Art Standard (Staff): choral singing, Chinese traditional music, Western symphonic works, and musical theater.',
  'gdrive', '1XnZ85Ua6njfYqp-tHKWzhLfVk9b-yqdq', '义务教育教科书·音乐（五线谱）_九年级上册（2022版课标修订）.pdf', 33133768, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_music_staff_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'music', '音乐（五线谱）', 'Music (Staff Notation)', '人教版音乐（五线谱）九年级下册', 'PEP Music (Staff) Grade 9 Term 2',
  '人教版', '人民教育出版社', 2023,
  '人教版九年级下册音乐（五线谱），包含声乐套曲、世界多元民族音乐、影视配乐鉴赏与毕业音乐会创编。',
  'PEP Grade 9 Term 2 Music (Staff): vocal cycles, world folk music, film scores, and graduation concert performance.',
  'gdrive', '10kdTrX-pX3JQuIvbU0_ty_893rROi14k', '义务教育教科书·音乐（五线谱）_九年级下册.pdf', 6266138, 'art', '人教版'
),
(
  'tb_pep_g9_music_jianpu_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'music', '音乐（简谱）', 'Music (Jianpu Notation)', '人教版音乐（简谱）九年级上册（2022版课标修订）', 'PEP Music (Jianpu) Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，以简谱识唱为主线，涵盖中外经典合唱、戏曲说唱、管弦乐与现当代音乐鉴赏。',
  'Aligned with 2022 Art Standard (Jianpu): choral classics, Chinese opera & folk arts, orchestral music, and contemporary works.',
  'gdrive', '1B8-IuPBPDTSTCnOpdY645IFSfzLHm8nq', '义务教育教科书·音乐（简谱）_九年级上册（2022版课标修订）.pdf', 32996700, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_music_jianpu_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'music', '音乐（简谱）', 'Music (Jianpu Notation)', '人教版音乐（简谱）九年级下册', 'PEP Music (Jianpu) Grade 9 Term 2',
  '人教版', '人民教育出版社', 2023,
  '人教版九年级下册音乐（简谱），涵盖丝路乐韵、世界民族音乐、音乐与影视舞台及青春毕业歌会实践。',
  'PEP Grade 9 Term 2 Music (Jianpu): Silk Road melodies, world folk traditions, stage & film music, and graduation singing.',
  'gdrive', '1AgUobvzisuMo6H3Fv7yk046KEyC1cD4l', '义务教育教科书·音乐（简谱）_九年级下册.pdf', 6386641, 'art', '人教版'
),
(
  'tb_pep_g9_art_film_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'art_performing', '艺术·影视', 'Performing Arts: Film & Digital Media', '人教版艺术·影视（含数字媒体艺术）九年级上册（2022版课标修订）', 'PEP Arts: Film & Digital Media Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，系统学习视听语言、分镜头脚本、纪录片与短片创作及数字媒体艺术表达。',
  'Aligned with 2022 Art Standard: audiovisual language, storyboarding, documentary/short film production, and digital media art.',
  'gdrive', '1ESK2x-S8-W51NPDzYaKKJvsXecP3WxT9', '义务教育教科书·艺术·影视（含数字媒体艺术）_九年级上册（2022版课标修订）.pdf', 23250542, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_film_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'art_performing', '艺术·影视', 'Performing Arts: Film & Digital Media', '人教版艺术·影视（含数字媒体艺术）九年级下册（2022版课标修订）', 'PEP Arts: Film & Digital Media Grade 9 Term 2 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，深化剪辑蒙太奇、声音设计、交互数字媒体艺术与校园微电影综合展映。',
  'Aligned with 2022 Art Standard: montage editing, sound design, interactive digital media, and campus short film showcase.',
  'gdrive', '1DDQp9Jyr3O6Rx3oGDKzbfM8yFuZXngWW', '义务教育教科书·艺术·影视（含数字媒体艺术）_九年级下册（2022版课标修订）.pdf', 26389573, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_drama_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'art_performing', '艺术·戏剧', 'Performing Arts: Drama', '人教版艺术·戏剧九年级上册（2022版课标修订）', 'PEP Arts: Drama Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，涵盖戏剧冲突与剧本分析、台词与形体表演基础、中国戏曲与中外经典话剧赏析。',
  'Aligned with 2022 Art Standard: dramatic conflict & script analysis, voice & movement, Chinese opera, and classic stage plays.',
  'gdrive', '1-vhLUAqoQRNvf7fga8TWvjUSan3jTh8b', '义务教育教科书·艺术·戏剧_九年级上册（2022版课标修订）.pdf', 32265921, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_drama_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'art_performing', '艺术·戏剧', 'Performing Arts: Drama', '人教版艺术·戏剧九年级下册（2022版课标修订）', 'PEP Arts: Drama Grade 9 Term 2 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，聚焦舞台美术与灯光调度、独幕剧创编排演及校园戏剧节综合实践。',
  'Aligned with 2022 Art Standard: stagecraft & lighting, one-act playwriting and rehearsal, and school drama festival production.',
  'gdrive', '1ExVFfbHgAQnr9qxaTPVMoyF0s3ikxODc', '义务教育教科书·艺术·戏剧_九年级下册（2022版课标修订）.pdf', 21024787, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_dance_1', 'national_pep', 'middle', '6-3', 9, '上册', 'Term 1',
  'art_performing', '艺术·舞蹈', 'Performing Arts: Dance', '人教版艺术·舞蹈九年级上册（2022版课标修订）', 'PEP Arts: Dance Grade 9 Term 1 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，涵盖中国古典舞与民族民间舞韵律、现代舞基础动作语言与经典舞剧赏析。',
  'Aligned with 2022 Art Standard: Chinese classical & folk dance, contemporary movement vocabulary, and dance drama appreciation.',
  'gdrive', '1efXF_JqyQNvUY-inEdf6k31XII849pxE', '义务教育教科书·艺术·舞蹈_九年级上册（2022版课标修订）.pdf', 20039710, 'art', '2022版课标修订'
),
(
  'tb_pep_g9_art_dance_2', 'national_pep', 'middle', '6-3', 9, '下册', 'Term 2',
  'art_performing', '艺术·舞蹈', 'Performing Arts: Dance', '人教版艺术·舞蹈九年级下册（2022版课标修订）', 'PEP Arts: Dance Grade 9 Term 2 (2022 Rev.)',
  '人教版', '人民教育出版社', 2024,
  '依据2022版义务教育艺术课标修订，聚焦舞蹈编创技法、群舞队形调度、世界经典舞剧赏析与毕业汇报演出实践。',
  'Aligned with 2022 Art Standard: choreography techniques, ensemble staging, world dance dramas, and graduation showcase.',
  'gdrive', '1U8ztmDhHuH1OtDnH37QppzlGunPAPW_4', '义务教育教科书·艺术·舞蹈_九年级下册（2022版课标修订）.pdf', 30206516, 'art', '2022版课标修订'
)
ON CONFLICT (id) DO UPDATE SET
  region_code = EXCLUDED.region_code,
  stage = EXCLUDED.stage,
  school_system = EXCLUDED.school_system,
  grade_level = EXCLUDED.grade_level,
  semester = EXCLUDED.semester,
  semester_en = EXCLUDED.semester_en,
  subject_code = EXCLUDED.subject_code,
  subject_zh = EXCLUDED.subject_zh,
  subject_en = EXCLUDED.subject_en,
  title_zh = EXCLUDED.title_zh,
  title_en = EXCLUDED.title_en,
  edition_name = EXCLUDED.edition_name,
  publisher = EXCLUDED.publisher,
  revision_year = EXCLUDED.revision_year,
  curriculum_standard_zh = EXCLUDED.curriculum_standard_zh,
  curriculum_standard_en = EXCLUDED.curriculum_standard_en,
  pdf_source_type = EXCLUDED.pdf_source_type,
  pdf_source_id = EXCLUDED.pdf_source_id,
  pdf_filename = EXCLUDED.pdf_filename,
  pdf_file_size = EXCLUDED.pdf_file_size,
  cover_accent = EXCLUDED.cover_accent,
  revision_label = EXCLUDED.revision_label;

-- ============================================================================
-- 5. Seed Authentic PEP Grade 9 Units & Chapters (textbook_chapters)
--    Covering all 27 textbooks (detailed sections for core Zhongkao subjects,
--    complete unit structures for all remaining language & arts subjects)
-- ============================================================================
INSERT INTO textbook_chapters (
  id, textbook_id, parent_id, sort_order, node_type, code,
  title_zh, title_en, learning_objectives, key_points_json, curriculum_standard
) VALUES
-- -------------------- 1. 语文九年级上册 --------------------
('ch_pep_g9_cn1_u1', 'tb_pep_g9_chinese_1', NULL, 10, 'unit', '第一单元', '活动·探究：现代诗歌阅读与创作', 'Unit 1: Modern Poetry Inquiry', '把握现代诗意象与节奏，尝试朗诵与自由诗创作。', '["意象分析","节奏韵律","诗歌朗诵","尝试创作"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u1_s1', 'tb_pep_g9_chinese_1', 'ch_pep_g9_cn1_u1', 11, 'section', '第1课', '沁园春·雪 / 我爱这土地 / 乡愁', 'Snow / I Love This Land / Nostalgia', '体会诗人的家国情怀与象征手法。', '["借景抒情","象征意象","豪放词风"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u2', 'tb_pep_g9_chinese_1', NULL, 20, 'unit', '第二单元', '议论性文章与思辨表达', 'Unit 2: Argumentative Essays', '辨析观点与材料的关系，掌握举例、道理论证等基本方法。', '["中心论点","论据类型","论证思路","观点明确"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u2_s1', 'tb_pep_g9_chinese_1', 'ch_pep_g9_cn1_u2', 21, 'section', '第5课', '敬业与乐业 / 就英法联军远征中国致巴特勒上尉的信', 'Devotion to Work / Letter to Captain Butler', '学习演讲词与书信体议论文的说理逻辑与反讽修辞。', '["演讲论证","对比论证","反语修辞"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u3', 'tb_pep_g9_chinese_1', NULL, 30, 'unit', '第三单元', '古典诗文中的山川与情志', 'Unit 3: Classical Prose & Poetry', '积累文言实词虚词，感悟古代士大夫的忧乐观与山水意境。', '["岳阳楼记","醉翁亭记","湖心亭看雪","诗词三首"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u3_s1', 'tb_pep_g9_chinese_1', 'ch_pep_g9_cn1_u3', 31, 'section', '第10课', '岳阳楼记 / 醉翁亭记', 'Memorial to Yueyang Tower / Old Drunkard''s Pavilion', '理解先忧后乐与与民同乐的思想内涵，掌握骈散结合句式。', '["先忧后乐","寓情于景","文言虚词"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u4', 'tb_pep_g9_chinese_1', NULL, 40, 'unit', '第四单元', '少年成长与中外小说阅读', 'Unit 4: Coming-of-Age Fiction', '梳理小说情节冲突，分析人物形象与环境描写作用。', '["故乡","我的叔叔于勒","孤独之旅","人物塑造"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u5', 'tb_pep_g9_chinese_1', NULL, 50, 'unit', '第五单元', '思辨求真与驳论文写作', 'Unit 5: Critical Thinking & Refutation', '学习驳论方法与严密论证，提升批判性阅读能力。', '["中国人失掉自信力了吗","怀疑与学问","谈创造性思维"]', '义务教育语文课程标准（2022年版）'),
('ch_pep_g9_cn1_u6', 'tb_pep_g9_chinese_1', NULL, 60, 'unit', '第六单元', '明清白话小说精读', 'Unit 6: Classical Vernacular Novels', '品味古典白话小说叙事艺术与讽刺手法，开展整本书阅读。', '["智取生辰纲","范进中举","三顾茅庐","刘姥姥进大观园"]', '义务教育语文课程标准（2022年版）'),

-- -------------------- 2. 语文九年级下册 --------------------
('ch_pep_g9_cn2_u1', 'tb_pep_g9_chinese_2', NULL, 10, 'unit', '第一单元', '家国情怀与现代诗诵读', 'Unit 1: Patriotic Modern Poetry', '把握诗歌情感脉络与深层意蕴，提升朗诵表现力。', '["祖国啊，我亲爱的祖国","梅岭三章","海燕"]', '统编初中语文课程标准'),
('ch_pep_g9_cn2_u2', 'tb_pep_g9_chinese_2', NULL, 20, 'unit', '第二单元', '社会百态与经典短篇小说', 'Unit 2: Classic Short Stories', '品析细节描写、喜剧讽刺与悲剧力量。', '["孔乙己","变色龙","溜索","蒲柳人家"]', '统编初中语文课程标准'),
('ch_pep_g9_cn2_u3', 'tb_pep_g9_chinese_2', NULL, 30, 'unit', '第三单元', '先秦两汉文言名篇与词曲', 'Unit 3: Classical Essays & Ci Poetry', '精读儒家论辩与史传名篇，掌握文言推理与典故运用。', '["鱼我所欲也","唐雎不辱使命","送东阳马生序","词四首"]', '统编初中语文课程标准'),
('ch_pep_g9_cn2_u4', 'tb_pep_g9_chinese_2', NULL, 40, 'unit', '第四单元', '读书求知与文艺美学', 'Unit 4: Reading & Aesthetics', '理解读书治学方法与中西绘画、诗画美学观。', '["短文两篇","山水画的意境","驱遣我们的想象"]', '统编初中语文课程标准'),
('ch_pep_g9_cn2_u5', 'tb_pep_g9_chinese_2', NULL, 50, 'unit', '第五单元', '活动·探究：戏剧阅读与排演', 'Unit 5: Drama Reading & Performance', '把握戏剧冲突与潜台词，完成剧本改编与舞台排演。', '["屈原","天下第一楼","枣儿","舞台排演"]', '统编初中语文课程标准'),
('ch_pep_g9_cn2_u6', 'tb_pep_g9_chinese_2', NULL, 60, 'unit', '第六单元', '史传策论与古诗文综合', 'Unit 6: Historical Prose & Classical Verse', '综合巩固文言阅读与古诗词鉴赏，备战中考语文。', '["曹刿论战","邹忌讽齐王纳谏","出师表","诗词曲五首"]', '统编初中语文课程标准'),

-- -------------------- 3. 数学九年级上册 --------------------
('ch_pep_g9_m1_u21', 'tb_pep_g9_math_1', NULL, 10, 'unit', '第21章', '一元二次方程', 'Ch. 21: Quadratic Equations', '掌握配方法、公式法、因式分解法解一元二次方程及根与系数关系，解决实际应用问题。', '["一元二次方程","求根公式","判别式","韦达定理"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u21_s1', 'tb_pep_g9_math_1', 'ch_pep_g9_m1_u21', 11, 'section', '21.2', '解一元二次方程（配方、公式与因式分解）', '21.2 Solving Quadratic Equations', '灵活选择解法并运用判别式判断实数根个数。', '["配方法","公式法","因式分解法","根的判别式"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u22', 'tb_pep_g9_math_1', NULL, 20, 'unit', '第22章', '二次函数', 'Ch. 22: Quadratic Functions', '掌握二次函数图象与性质、解析式求法、与一元二次方程的关系及最值建模。', '["抛物线顶点","对称轴与增减性","二次函数与方程","最值应用"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u22_s1', 'tb_pep_g9_math_1', 'ch_pep_g9_m1_u22', 21, 'section', '22.1', '二次函数的图象和性质', '22.1 Graphs & Properties of Quadratic Functions', '熟练进行一般式与顶点式互化，分析平移规律。', '["顶点式","图象平移","开口方向","对称轴"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u23', 'tb_pep_g9_math_1', NULL, 30, 'unit', '第23章', '旋转', 'Ch. 23: Geometric Rotation', '理解图形旋转与中心对称性质，在坐标系中刻画中心对称变换。', '["图形旋转","中心对称","中心对称图形","原点对称坐标"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u24', 'tb_pep_g9_math_1', NULL, 40, 'unit', '第24章', '圆', 'Ch. 24: Circles', '掌握垂径定理、圆周角定理、点线与圆的位置关系、切线判定及弧长扇形面积。', '["垂径定理","圆周角定理","切线性质与判定","弧长与扇形面积"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u24_s1', 'tb_pep_g9_math_1', 'ch_pep_g9_m1_u24', 41, 'section', '24.2', '点和圆、直线和圆的位置关系', '24.2 Positions of Points, Lines & Circles', '掌握切线的判定与性质定理、三角形外接圆与内切圆。', '["切线判定","切线长定理","外心与内心"]', '义务教育数学课程标准（2022年版）'),
('ch_pep_g9_m1_u25', 'tb_pep_g9_math_1', NULL, 50, 'unit', '第25章', '概率初步', 'Ch. 25: Introduction to Probability', '会用列举法（列表、树状图）计算古典概型概率，理解用频率估计概率。', '["随机事件","列表法","树状图法","频率估计概率"]', '义务教育数学课程标准（2022年版）'),

-- -------------------- 4. 数学九年级下册 --------------------
('ch_pep_g9_m2_u26', 'tb_pep_g9_math_2', NULL, 10, 'unit', '第26章', '反比例函数', 'Ch. 26: Inverse Proportional Functions', '掌握反比例函数双曲线图象、系数 k 的几何意义及与一次函数综合应用。', '["反比例函数","双曲线","k的几何意义","函数综合建模"]', '义务教育数学课程标准'),
('ch_pep_g9_m2_u27', 'tb_pep_g9_math_2', NULL, 20, 'unit', '第27章', '相似', 'Ch. 27: Geometric Similarity', '掌握平行线分线段成比例、相似三角形判定与性质及位似变换。', '["相似三角形判定","相似比与面积比","位似变换","实际测量"]', '义务教育数学课程标准'),
('ch_pep_g9_m2_u27_s1', 'tb_pep_g9_math_2', 'ch_pep_g9_m2_u27', 21, 'section', '27.2', '相似三角形的判定与性质', '27.2 Criteria & Properties of Similar Triangles', '灵活运用 AA、SAS、SSS 判定相似并解决综合几何证明。', '["AA判定","SAS判定","SSS判定","A字型与8字型"]', '义务教育数学课程标准'),
('ch_pep_g9_m2_u28', 'tb_pep_g9_math_2', NULL, 30, 'unit', '第28章', '锐角三角函数', 'Ch. 28: Acute Trigonometric Functions', '掌握正弦、余弦、正切定义与特殊角三角函数值，解直角三角形解决坡度俯仰角问题。', '["sin/cos/tan","特殊角三角函数值","解直角三角形","仰角俯角坡度"]', '义务教育数学课程标准'),
('ch_pep_g9_m2_u29', 'tb_pep_g9_math_2', NULL, 40, 'unit', '第29章', '投影与视图', 'Ch. 29: Projections and Views', '理解平行投影与中心投影，能画出并还原几何体的三视图。', '["平行投影","中心投影","三视图","立体图形展开"]', '义务教育数学课程标准'),

-- -------------------- 5. 英语九年级上册 --------------------
('ch_pep_g9_en1_u1', 'tb_pep_g9_english_1', NULL, 10, 'unit', 'Unit 1', 'How can we become good learners?', 'Unit 1: How can we become good learners?', '掌握 by + doing 表方式及英语学习策略表达。', '["by + doing","学习策略","语篇阅读","写作表达"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u2', 'tb_pep_g9_english_1', NULL, 20, 'unit', 'Unit 2', 'I think that mooncakes are delicious!', 'Unit 2: Traditional Festivals & Object Clauses', '掌握 that/if/whether 引导的宾语从句与感叹句，讲好中国传统节日故事。', '["宾语从句","感叹句","传统节日文化"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u3', 'tb_pep_g9_english_1', NULL, 30, 'unit', 'Unit 3', 'Could you please tell me where the restrooms are?', 'Unit 3: Polite Requests & Wh- Clauses', '掌握特殊疑问词引导的宾语从句及礼貌问路交际用语。', '["疑问词宾语从句","礼貌表达","语序规范"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u4', 'tb_pep_g9_english_1', NULL, 40, 'unit', 'Unit 4', 'I used to be afraid of the dark.', 'Unit 4: Personal Growth & used to', '掌握 used to do 句型对比过去与现在的成长变化。', '["used to","人物成长描写","前后对比"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u5', 'tb_pep_g9_english_1', NULL, 50, 'unit', 'Unit 5', 'What are the shirts made of?', 'Unit 5: Passive Voice (Present) & Chinese Crafts', '掌握一般现在时被动语态，介绍中国传统工艺与制造文化。', '["一般现在时被动语态","be made of/from","非遗工艺"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u6', 'tb_pep_g9_english_1', NULL, 60, 'unit', 'Unit 6', 'When was it invented?', 'Unit 6: Passive Voice (Past) & Inventions', '掌握一般过去时被动语态，描述改变生活的重要发明。', '["一般过去时被动语态","科技发明","说明文阅读"]', '义务教育英语课程标准（2022年版）'),
('ch_pep_g9_en1_u7', 'tb_pep_g9_english_1', NULL, 70, 'unit', 'Unit 7', 'Teenagers should be allowed to choose their own clothes.', 'Unit 7: Modal Passive Voice & Rules', '掌握含情态动词的被动语态，理性表达规则与成长自主权。', '["情态动词被动语态","观点辩论","校园规则"]', '义务教育英语课程标准（2022年版）'),

-- -------------------- 6. 物理九年级全一册 --------------------
('ch_pep_g9_phy_u13', 'tb_pep_g9_physics_all', NULL, 10, 'unit', '第13章', '内能', 'Ch. 13: Internal Energy', '理解分子热运动、内能改变方式及比热容计算。', '["分子动理论","做功与热传递","比热容","Q=cmΔt"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u14', 'tb_pep_g9_physics_all', NULL, 20, 'unit', '第14章', '内能的利用', 'Ch. 14: Utilization of Internal Energy', '掌握热机四冲程、热值、热机效率及能量守恒定律。', '["四冲程内燃机","热值与热效率","能量守恒定律"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u15', 'tb_pep_g9_physics_all', NULL, 30, 'unit', '第15章', '电流和电路', 'Ch. 15: Electric Current and Circuits', '掌握串并联电路识别、电流表使用及串并联电流规律。', '["摩擦起电","串并联电路","电流表读数","电流规律"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u16', 'tb_pep_g9_physics_all', NULL, 40, 'unit', '第16章', '电压 电阻', 'Ch. 16: Voltage and Resistance', '掌握串并联电压规律、决定电阻大小的因素及滑动变阻器使用。', '["电压表","串并联电压规律","电阻影响因素","滑动变阻器"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u17', 'tb_pep_g9_physics_all', NULL, 50, 'unit', '第17章', '欧姆定律', 'Ch. 17: Ohm''s Law', '探究电流与电压、电阻关系，熟练运用欧姆定律及伏安法测电阻。', '["I=U/R","控制变量实验","伏安法测电阻","动态电路分析"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u17_s1', 'tb_pep_g9_physics_all', 'ch_pep_g9_phy_u17', 51, 'section', '17.3', '电阻的测量（伏安法）', '17.3 Measuring Resistance', '掌握伏安法测定值电阻与小灯泡电阻的实验设计与误差分析。', '["伏安法","电路故障排查","U-I图象"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u18', 'tb_pep_g9_physics_all', NULL, 60, 'unit', '第18章', '电功率', 'Ch. 18: Electric Power', '掌握电功、电功率、额定功率测量及焦耳定律综合计算。', '["W=UIt","P=UI","测小灯泡电功率","焦耳定律"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u19', 'tb_pep_g9_physics_all', NULL, 70, 'unit', '第19章', '生活用电', 'Ch. 19: Household Electricity & Safety', '理解家庭电路组成、测电笔使用、电流过大原因及安全用电原则。', '["家庭电路","保险丝与空气开关","安全用电"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u20', 'tb_pep_g9_physics_all', NULL, 80, 'unit', '第20章', '电与磁', 'Ch. 20: Electricity and Magnetism', '掌握磁场、安培定则、电磁铁、电动机与电磁感应发电机原理。', '["安培定则","电磁铁","磁场对电流作用","电磁感应"]', '义务教育物理课程标准（2022年版）'),
('ch_pep_g9_phy_u21', 'tb_pep_g9_physics_all', NULL, 90, 'unit', '第21-22章', '信息的传递与能源可持续发展', 'Ch. 21-22: Information & Sustainable Energy', '了解电磁波通信、核能太阳能利用及绿色低碳能源发展。', '["电磁波","光纤通信","核能与太阳能","能源可持续发展"]', '义务教育物理课程标准（2022年版）'),

-- -------------------- 7. 化学九年级上册 --------------------
('ch_pep_g9_ch1_u1', 'tb_pep_g9_chemistry_1', NULL, 10, 'unit', '第一单元', '走进化学世界', 'Unit 1: Entering the World of Chemistry', '区分物理变化与化学变化，规范掌握化学实验基本操作。', '["物质变化与性质","化学实验规范","科学探究"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u2', 'tb_pep_g9_chemistry_1', NULL, 20, 'unit', '第二单元', '空气和氧气', 'Unit 2: Air and Oxygen', '掌握空气成分测定、氧气性质及实验室制取氧气的原理与装置。', '["空气成分测定","氧气性质","实验室制取氧气","催化剂"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u3', 'tb_pep_g9_chemistry_1', NULL, 30, 'unit', '第三单元', '物质构成的奥秘', 'Unit 3: Mystery of Matter Structure', '建立分子、原子、离子与元素概念，识读元素周期表基础信息。', '["分子与原子","原子结构示意图","离子","元素周期表"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u4', 'tb_pep_g9_chemistry_1', NULL, 40, 'unit', '第四单元', '自然界的水', 'Unit 4: Water in Nature', '掌握水的净化、电解水实验、化合价与化学式书写及相对分子质量计算。', '["水的净化","电解水","化合价","化学式计算"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u5', 'tb_pep_g9_chemistry_1', NULL, 50, 'unit', '第五单元', '化学反应的定量关系', 'Unit 5: Quantitative Chemical Reactions', '理解质量守恒定律，熟练配平化学方程式并进行定量计算。', '["质量守恒定律","化学方程式配平","定量计算"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u6', 'tb_pep_g9_chemistry_1', NULL, 60, 'unit', '第六单元', '碳和碳的氧化物', 'Unit 6: Carbon and Its Oxides', '掌握碳单质、二氧化碳实验室制取与性质、一氧化碳还原性及碳中和理念。', '["碳单质","CO2实验室制取","CO还原性","碳中和"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch1_u7', 'tb_pep_g9_chemistry_1', NULL, 70, 'unit', '第七单元', '能源的合理利用与开发', 'Unit 7: Rational Use of Energy', '掌握燃烧条件、灭火原理及化石能源与清洁能源的合理利用。', '["燃烧条件","灭火原理","新能源开发"]', '义务教育化学课程标准（2022年版）'),

-- -------------------- 8. 化学九年级下册 --------------------
('ch_pep_g9_ch2_u8', 'tb_pep_g9_chemistry_2', NULL, 10, 'unit', '第八单元', '金属和金属材料', 'Unit 8: Metals and Metallic Materials', '掌握金属活动性顺序、置换反应、工业炼铁及金属防锈措施。', '["金属活动性顺序","置换反应","一氧化碳炼铁","铁生锈防护"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch2_u9', 'tb_pep_g9_chemistry_2', NULL, 20, 'unit', '第九单元', '溶液', 'Unit 9: Solutions', '掌握溶解度曲线分析、溶质质量分数计算及一定溶质质量分数溶液的配制。', '["饱和与不饱和溶液","溶解度曲线","溶质质量分数","溶液配制"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch2_u10', 'tb_pep_g9_chemistry_2', NULL, 30, 'unit', '第十单元', '常见的酸、碱、盐', 'Unit 10: Common Acids, Bases and Salts', '掌握常见酸碱通性、中和反应、pH测定、复分解反应条件及粗盐提纯。', '["酸碱通性","中和反应与pH","复分解反应","常见盐与化肥"]', '义务教育化学课程标准（2022年版）'),
('ch_pep_g9_ch2_u11', 'tb_pep_g9_chemistry_2', NULL, 40, 'unit', '第十一单元', '化学与社会', 'Unit 11: Chemistry and Society', '认识化学与健康营养、合成材料及绿色化学可持续发展。', '["人体必需营养素","有机合成材料","绿色化学"]', '义务教育化学课程标准（2022年版）'),

-- -------------------- 9. 世界历史九年级上册 --------------------
('ch_pep_g9_h1_u1', 'tb_pep_g9_history_1', NULL, 10, 'unit', '第一单元', '古代亚非文明', 'Unit 1: Ancient Asian & African Civilizations', '了解古埃及、古巴比伦《汉谟拉比法典》与古代印度文明成就。', '["金字塔","汉谟拉比法典","种姓制度与佛教"]', '义务教育历史课程标准（2022年版）'),
('ch_pep_g9_h1_u2', 'tb_pep_g9_history_1', NULL, 20, 'unit', '第二单元', '古代欧洲文明', 'Unit 2: Ancient European Civilizations', '把握雅典民主政治、罗马法与古典希腊罗马文化传承。', '["雅典民主政治","亚历山大东征","十二铜表法","罗马帝国"]', '义务教育历史课程标准（2022年版）'),
('ch_pep_g9_h1_u3', 'tb_pep_g9_history_1', NULL, 30, 'unit', '第三-四单元', '封建时代的欧洲与亚洲国家', 'Units 3-4: Feudal Europe and Asia', '理解西欧庄园与城市大学兴起、拜占庭帝国、日本大化改新与阿拉伯帝国。', '["西欧庄园","中世纪大学","大化改新","阿拉伯文化"]', '义务教育历史课程标准（2022年版）'),
('ch_pep_g9_h1_u5', 'tb_pep_g9_history_1', NULL, 40, 'unit', '第五单元', '走向近代', 'Unit 5: Toward the Modern Era', '掌握文艺复兴人文主义、新航路开辟及早期殖民掠夺的历史影响。', '["文艺复兴","新航路开辟","三角贸易"]', '义务教育历史课程标准（2022年版）'),
('ch_pep_g9_h1_u6', 'tb_pep_g9_history_1', NULL, 50, 'unit', '第六单元', '资本主义制度的初步确立', 'Unit 6: Early Establishment of Capitalism', '比较英美法资产阶级革命及《权利法案》《独立宣言》《人权宣言》。', '["英国资产阶级革命","美国独立战争","法国大革命","拿破仑帝国"]', '义务教育历史课程标准（2022年版）'),
('ch_pep_g9_h1_u7', 'tb_pep_g9_history_1', NULL, 60, 'unit', '第七单元', '工业革命和国际共产主义运动的兴起', 'Unit 7: Industrial Revolution & Marxism', '理解蒸汽时代到来与《共产党宣言》发表的伟大意义。', '["第一次工业革命","蒸汽机与铁路","马克思主义诞生","巴黎公社"]', '义务教育历史课程标准（2022年版）'),

-- -------------------- 10. 世界历史九年级下册 --------------------
('ch_pep_g9_h2_u1', 'tb_pep_g9_history_2', NULL, 10, 'unit', '第一单元', '殖民地人民的反抗与资本主义制度的扩展', 'Unit 1: Anti-Colonial Struggles & Capitalist Expansion', '掌握俄国1861年改革、美国内战与日本明治维新。', '["俄国农奴制改革","美国内战","明治维新"]', '统编初中历史课程标准'),
('ch_pep_g9_h2_u2', 'tb_pep_g9_history_2', NULL, 20, 'unit', '第二单元', '第二次工业革命和近代科学文化', 'Unit 2: Second Industrial Revolution & Modern Science', '理解电气时代与工业化社会变迁及近代科学文化成就。', '["第二次工业革命","电气时代","牛顿与达尔文"]', '统编初中历史课程标准'),
('ch_pep_g9_h2_u3', 'tb_pep_g9_history_2', NULL, 30, 'unit', '第三单元', '第一次世界大战和战后初期的世界', 'Unit 3: WWI and Postwar World', '把握一战爆发与影响、十月革命及凡尔赛—华盛顿体系。', '["第一次世界大战","俄国十月革命","凡尔赛-华盛顿体系","甘地与凯末尔"]', '统编初中历史课程标准'),
('ch_pep_g9_h2_u4', 'tb_pep_g9_history_2', NULL, 40, 'unit', '第四单元', '经济大危机和第二次世界大战', 'Unit 4: Great Depression and WWII', '分析罗斯福新政、世界反法西斯同盟建立及二战胜利意义。', '["罗斯福新政","世界反法西斯同盟","诺曼底登陆","雅尔塔会议"]', '统编初中历史课程标准'),
('ch_pep_g9_h2_u5', 'tb_pep_g9_history_2', NULL, 50, 'unit', '第五-六单元', '二战后的世界变化与走向和平发展的世界', 'Units 5-6: Post-WWII Cold War to Contemporary World', '理解冷战格局演变、联合国与经济全球化及多极化趋势。', '["冷战与两极格局","欧洲联合","联合国与WTO","世界多极化"]', '统编初中历史课程标准'),

-- -------------------- 11. 道德与法治九年级上册 --------------------
('ch_pep_g9_ml1_u1', 'tb_pep_g9_morality_1', NULL, 10, 'unit', '第一单元', '富强与创新', 'Unit 1: Prosperity and Innovation', '理解改革开放决定当代中国命运与创新驱动发展战略。', '["改革开放","共同富裕","科教兴国","创新驱动"]', '义务教育道德与法治课程标准（2022年版）'),
('ch_pep_g9_ml1_u2', 'tb_pep_g9_morality_1', NULL, 20, 'unit', '第二单元', '民主与法治', 'Unit 2: Democracy and Rule of Law', '理解全过程人民民主与全面依法治国基本方略。', '["全过程人民民主","民主参与","依法行政","厉行法治"]', '义务教育道德与法治课程标准（2022年版）'),
('ch_pep_g9_ml1_u3', 'tb_pep_g9_morality_1', NULL, 30, 'unit', '第三单元', '文明与家园', 'Unit 3: Civilization and Homeland', '坚定文化自信，弘扬民族精神，践行绿色生态文明理念。', '["中华优秀传统文化","民族精神","社会主义核心价值观","人与自然和谐共生"]', '义务教育道德与法治课程标准（2022年版）'),
('ch_pep_g9_ml1_u4', 'tb_pep_g9_morality_1', NULL, 40, 'unit', '第四单元', '和谐与梦想', 'Unit 4: Harmony and National Dream', '筑牢中华民族共同体意识，理解中国式现代化与民族复兴。', '["民族团结","一国两制","中国梦","自信中国人"]', '义务教育道德与法治课程标准（2022年版）'),

-- -------------------- 12. 道德与法治九年级下册 --------------------
('ch_pep_g9_ml2_u1', 'tb_pep_g9_morality_2', NULL, 10, 'unit', '第一单元', '我们共同的世界', 'Unit 1: Our Shared World', '认识经济全球化、世界多极化与构建人类命运共同体。', '["经济全球化","文化多样性","和平与发展","人类命运共同体"]', '统编初中道德与法治课程标准'),
('ch_pep_g9_ml2_u2', 'tb_pep_g9_morality_2', NULL, 20, 'unit', '第二单元', '世界舞台上的中国', 'Unit 2: China on the World Stage', '理解中国担当、中国智慧及高水平对外开放新格局。', '["中国担当","文明交流互鉴","合作共赢"]', '统编初中道德与法治课程标准'),
('ch_pep_g9_ml2_u3', 'tb_pep_g9_morality_2', NULL, 30, 'unit', '第三单元', '走向未来的少年', 'Unit 3: Youth Stepping into the Future', '树立家国情怀与终身学习观念，做好升学与职业生涯规划。', '["少年当自强","终身学习","敬业精神","生涯规划"]', '统编初中道德与法治课程标准'),

-- -------------------- 13. 日语九年级全一册 --------------------
('ch_pep_g9_jp_u1', 'tb_pep_g9_japanese_all', NULL, 10, 'unit', '第一单元', '校园生活与社团活动', 'Unit 1: School Life & Club Activities', '掌握日常校园交流、授受动词与建议表达。', '["授受动词","简体与敬体","社团对话"]', '义务教育日语课程标准（2022年版）'),
('ch_pep_g9_jp_u2', 'tb_pep_g9_japanese_all', NULL, 20, 'unit', '第二单元', '文化交流与传统节日', 'Unit 2: Cultural Exchange & Festivals', '运用日语介绍中日传统习俗与旅行见闻。', '["条件表达","被动与使役","文化语篇"]', '义务教育日语课程标准（2022年版）'),
('ch_pep_g9_jp_u3', 'tb_pep_g9_japanese_all', NULL, 30, 'unit', '第三单元', '科技环保与毕业展望', 'Unit 3: Science, Environment & Graduation', '围绕环保科技与未来梦想开展主题演讲与写作。', '["复合句表达","观点陈述","毕业演讲"]', '义务教育日语课程标准（2022年版）'),

-- -------------------- 14. 俄语九年级上册 --------------------
('ch_pep_g9_ru1_u1', 'tb_pep_g9_russian_1', NULL, 10, 'unit', '第一单元', '校园学习与兴趣爱好', 'Unit 1: School Studies & Hobbies', '巩固名词复数变格与动词体态用法。', '["动词完成体/未完成体","名词变格","校园交际"]', '义务教育俄语课程标准（2022年版）'),
('ch_pep_g9_ru1_u2', 'tb_pep_g9_russian_1', NULL, 20, 'unit', '第二单元', '城市交通与文化旅行', 'Unit 2: City Travel & Cultural Visits', '掌握运动动词及时间、地点状语从句。', '["运动动词","地点与时间表达","旅行对话"]', '义务教育俄语课程标准（2022年版）'),
('ch_pep_g9_ru1_u3', 'tb_pep_g9_russian_1', NULL, 30, 'unit', '第三单元', '中俄友谊与科技生活', 'Unit 3: Sino-Russian Friendship & Technology', '提升语篇阅读与书信短文写作能力。', '["定语从句","中俄文化","书信写作"]', '义务教育俄语课程标准（2022年版）'),

-- -------------------- 15. 俄语九年级全一册 --------------------
('ch_pep_g9_ruall_u1', 'tb_pep_g9_russian_all', NULL, 10, 'unit', '第一单元', '生活交际与语法深化', 'Unit 1: Daily Communication & Grammar', '系统梳理九年级俄语核心词法与句型。', '["六格综合","动词变位","交际语境"]', '人教版初中俄语课程标准'),
('ch_pep_g9_ruall_u2', 'tb_pep_g9_russian_all', NULL, 20, 'unit', '第二单元', '文学阅读与跨文化视野', 'Unit 2: Literature & Cross-Cultural Reading', '阅读俄语经典文学节选，拓展跨文化认知。', '["复合句分析","文学节选阅读","主题写作"]', '人教版初中俄语课程标准'),
('ch_pep_g9_ruall_u3', 'tb_pep_g9_russian_all', NULL, 30, 'unit', '第三单元', '初中俄语综合复习', 'Unit 3: Comprehensive Review', '综合训练听力、阅读与书面表达。', '["词汇归纳","语法综合","书面表达"]', '人教版初中俄语课程标准'),

-- -------------------- 16. 美术九年级上册 --------------------
('ch_pep_g9_art1_u1', 'tb_pep_g9_art_fine_1', NULL, 10, 'unit', '第一单元', '美术鉴赏与文化传承', 'Unit 1: Art Appreciation & Heritage', '理解中国传统绘画与雕塑的美学精神。', '["中国画意境","雕塑鉴赏","审美评述"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_art1_u2', 'tb_pep_g9_art_fine_1', NULL, 20, 'unit', '第二单元', '造型表现与构图实践', 'Unit 2: Modeling & Composition', '运用素描、色彩与版画技法进行创意表现。', '["构图规律","明暗色彩","造型创意"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_art1_u3', 'tb_pep_g9_art_fine_1', NULL, 30, 'unit', '第三单元', '视觉传达与传统工艺设计', 'Unit 3: Visual Design & Traditional Crafts', '结合现代设计理念完成海报与文创设计。', '["视觉传达","非遗文创","版式设计"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 17. 美术九年级下册 --------------------
('ch_pep_g9_art2_u1', 'tb_pep_g9_art_fine_2', NULL, 10, 'unit', '第一单元', '中外现代美术作品赏析', 'Unit 1: Modern Art Appreciation', '认识近现代艺术流派及其社会文化背景。', '["现代艺术流派","风格辨析","艺术评论"]', '人教版初中美术课程标准'),
('ch_pep_g9_art2_u2', 'tb_pep_g9_art_fine_2', NULL, 20, 'unit', '第二单元', '环境艺术与公共空间设计', 'Unit 2: Environmental & Public Space Design', '探索建筑、景观与校园公共空间的审美设计。', '["空间规划","公共艺术","绿色设计"]', '人教版初中美术课程标准'),
('ch_pep_g9_art2_u3', 'tb_pep_g9_art_fine_2', NULL, 30, 'unit', '第三单元', '毕业创意策划与作品展陈', 'Unit 3: Graduation Exhibition Curation', '团队协作策划校园毕业美术作品展。', '["策展流程","作品装裱","展示交流"]', '人教版初中美术课程标准'),

-- -------------------- 18. 音乐（五线谱）九年级上册 --------------------
('ch_pep_g9_ms1_u1', 'tb_pep_g9_music_staff_1', NULL, 10, 'unit', '第一单元', '青春合唱与多声部演唱', 'Unit 1: Youth Choral Singing', '掌握五线谱多声部视唱与合唱声部均衡。', '["五线谱视唱","多声部合唱","气息控制"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ms1_u2', 'tb_pep_g9_music_staff_1', NULL, 20, 'unit', '第二单元', '中华民族音乐瑰宝', 'Unit 2: Chinese Traditional Music', '鉴赏民歌、戏曲与民族管弦乐经典曲目。', '["民族调式","戏曲声腔","民乐合奏"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ms1_u3', 'tb_pep_g9_music_staff_1', NULL, 30, 'unit', '第三单元', '交响乐与音乐剧赏析', 'Unit 3: Symphony & Musical Theater', '了解奏鸣曲式、交响乐队编制及经典音乐剧选段。', '["交响乐编制","奏鸣曲式","音乐剧赏析"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 19. 音乐（五线谱）九年级下册 --------------------
('ch_pep_g9_ms2_u1', 'tb_pep_g9_music_staff_2', NULL, 10, 'unit', '第一单元', '经典声乐与艺术歌曲', 'Unit 1: Vocal & Art Songs', '感受声乐套曲与中外艺术歌曲的情感张力。', '["艺术歌曲","声乐表现","曲式分析"]', '人教版初中音乐课程标准'),
('ch_pep_g9_ms2_u2', 'tb_pep_g9_music_staff_2', NULL, 20, 'unit', '第二单元', '世界多元音乐与影视配乐', 'Unit 2: World Music & Film Scores', '赏析各大洲民族音乐特色与影视音乐叙事功能。', '["世界民族音乐","影视配乐","文化多元性"]', '人教版初中音乐课程标准'),
('ch_pep_g9_ms2_u3', 'tb_pep_g9_music_staff_2', NULL, 30, 'unit', '第三单元', '青春毕业音乐会创编', 'Unit 3: Graduation Concert', '综合运用演唱、演奏与编配组织毕业音乐会。', '["节目编排","合奏伴奏","舞台表现"]', '人教版初中音乐课程标准'),

-- -------------------- 20. 音乐（简谱）九年级上册 --------------------
('ch_pep_g9_mj1_u1', 'tb_pep_g9_music_jianpu_1', NULL, 10, 'unit', '第一单元', '青春之歌与合唱艺术', 'Unit 1: Youth Songs & Choir', '熟练运用简谱识唱二声部与三声部合唱作品。', '["简谱视唱","和声听辨","合唱排练"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_mj1_u2', 'tb_pep_g9_music_jianpu_1', NULL, 20, 'unit', '第二单元', '国乐芳华与戏曲曲艺', 'Unit 2: Chinese Instruments & Opera', '体会京剧、地方戏曲及民族器乐的艺术魅力。', '["京剧行当","民族乐器","板腔体"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_mj1_u3', 'tb_pep_g9_music_jianpu_1', NULL, 30, 'unit', '第三单元', '经典管弦乐与舞台音乐', 'Unit 3: Orchestral & Stage Music', '聆听中外管弦乐与歌剧选段，理解音乐主题发展。', '["主题变奏","管弦乐赏析","歌剧选段"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 21. 音乐（简谱）九年级下册 --------------------
('ch_pep_g9_mj2_u1', 'tb_pep_g9_music_jianpu_2', NULL, 10, 'unit', '第一单元', '丝路乐韵与世界风情', 'Unit 1: Silk Road & World Folk', '探索丝绸之路沿线及世界各民族音乐风格。', '["丝路音乐","节奏律动","民族风格"]', '人教版初中音乐课程标准'),
('ch_pep_g9_mj2_u2', 'tb_pep_g9_music_jianpu_2', NULL, 20, 'unit', '第二单元', '银幕旋律与舞台交响', 'Unit 2: Film Melodies & Stage', '分析经典影视主题曲与配乐对剧情的烘托作用。', '["影视主题曲","情绪渲染","视听结合"]', '人教版初中音乐课程标准'),
('ch_pep_g9_mj2_u3', 'tb_pep_g9_music_jianpu_2', NULL, 30, 'unit', '第三单元', '岁月如歌·毕业歌会', 'Unit 3: Graduation Singing Showcase', '合作创编与演绎青春毕业主题合唱曲目。', '["简谱编唱","毕业合唱","情感表达"]', '人教版初中音乐课程标准'),

-- -------------------- 22. 艺术·影视九年级上册 --------------------
('ch_pep_g9_af1_u1', 'tb_pep_g9_art_film_1', NULL, 10, 'unit', '第一单元', '认识视听语言与镜头美学', 'Unit 1: Audiovisual Language & Cinematography', '掌握景别、运动镜头、构图与光线叙事功能。', '["景别与构图","运动镜头","光影叙事"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_af1_u2', 'tb_pep_g9_art_film_1', NULL, 20, 'unit', '第二单元', '故事脚本与分镜头设计', 'Unit 2: Scriptwriting & Storyboarding', '学会撰写校园短片梗概并绘制分镜头脚本。', '["三幕剧结构","分镜头脚本","角色塑造"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_af1_u3', 'tb_pep_g9_art_film_1', NULL, 30, 'unit', '第三单元', '数字媒体艺术与影像创作', 'Unit 3: Digital Media Art & Production', '尝试动态图形、定格动画或微纪录片拍摄。', '["数字媒体艺术","微纪录片","后期初探"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 23. 艺术·影视九年级下册 --------------------
('ch_pep_g9_af2_u1', 'tb_pep_g9_art_film_2', NULL, 10, 'unit', '第一单元', '剪辑蒙太奇与节奏控制', 'Unit 1: Montage Editing & Pacing', '理解叙事蒙太奇与表现蒙太奇的剪辑原理。', '["蒙太奇","转场与节奏","剪辑实战"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_af2_u2', 'tb_pep_g9_art_film_2', NULL, 20, 'unit', '第二单元', '声音设计与交互数字媒体', 'Unit 2: Sound Design & Interactive Media', '结合对白、音效、配乐与交互媒体提升作品表现力。', '["声画关系","音效设计","交互媒体"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_af2_u3', 'tb_pep_g9_art_film_2', NULL, 30, 'unit', '第三单元', '校园微电影综合创作与展映', 'Unit 3: Campus Short Film Showcase', '完成团队微电影摄制、影评写作与展映交流。', '["微电影摄制","影评鉴赏","展映复盘"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 24. 艺术·戏剧九年级上册 --------------------
('ch_pep_g9_ad1_u1', 'tb_pep_g9_art_drama_1', NULL, 10, 'unit', '第一单元', '戏剧的本质与剧本结构', 'Unit 1: Essence of Drama & Script Structure', '分析戏剧冲突、行动线与经典剧作人物关系。', '["戏剧冲突","人物行动","剧本分析"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ad1_u2', 'tb_pep_g9_art_drama_1', NULL, 20, 'unit', '第二单元', '台词、形体与即兴表演', 'Unit 2: Voice, Movement & Improvisation', '通过发声吐字、肢体解放与即兴情境提升表演力。', '["台词表达","形体表现","即兴表演"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ad1_u3', 'tb_pep_g9_art_drama_1', NULL, 30, 'unit', '第三单元', '中国传统戏曲与中外经典话剧', 'Unit 3: Chinese Opera & Classic Plays', '赏析戏曲程式美感与中外经典话剧艺术成就。', '["戏曲程式","话剧经典","跨文化戏剧"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 25. 艺术·戏剧九年级下册 --------------------
('ch_pep_g9_ad2_u1', 'tb_pep_g9_art_drama_2', NULL, 10, 'unit', '第一单元', '舞台美术、服化道与灯光调度', 'Unit 1: Stagecraft, Costumes & Lighting', '理解舞台空间设计、灯光氛围与道具叙事作用。', '["舞台调度","服化道设计","灯光氛围"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ad2_u2', 'tb_pep_g9_art_drama_2', NULL, 20, 'unit', '第二单元', '校园独幕剧创编与导演排练', 'Unit 2: One-Act Playwriting & Directing', '从生活素材出发创编独幕剧并开展分组排演。', '["独幕剧创作","导演构思","联排合成"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ad2_u3', 'tb_pep_g9_art_drama_2', NULL, 30, 'unit', '第三单元', '校园戏剧节综合展演与评析', 'Unit 3: School Drama Festival', '完整呈现舞台演出并开展戏剧观摩评议。', '["舞台演出","团队协作","戏剧评析"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 26. 艺术·舞蹈九年级上册 --------------------
('ch_pep_g9_ada1_u1', 'tb_pep_g9_art_dance_1', NULL, 10, 'unit', '第一单元', '中国古典舞身韵与民族民间舞', 'Unit 1: Chinese Classical & Folk Dance', '体会古典舞身韵与各民族民间舞的风格律动。', '["古典舞身韵","民族民间舞","节奏韵律"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ada1_u2', 'tb_pep_g9_art_dance_1', NULL, 20, 'unit', '第二单元', '现代舞动作语言与即兴表达', 'Unit 2: Contemporary Movement & Improvisation', '探索空间、时间与力量要素，进行肢体创意表达。', '["空间与力量","即兴舞动","动作语言"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ada1_u3', 'tb_pep_g9_art_dance_1', NULL, 30, 'unit', '第三单元', '中外经典舞剧作品赏析', 'Unit 3: Classic Dance Drama Appreciation', '赏析中外经典舞剧的编舞结构与舞台美学。', '["舞剧结构","音乐与舞蹈","审美评述"]', '义务教育艺术课程标准（2022年版）'),

-- -------------------- 27. 艺术·舞蹈九年级下册 --------------------
('ch_pep_g9_ada2_u1', 'tb_pep_g9_art_dance_2', NULL, 10, 'unit', '第一单元', '舞蹈编创技法与动机发展', 'Unit 1: Choreography & Motif Development', '学习动作动机捕捉、发展与双人/三人舞编创。', '["动作动机","编创技法","情感叙事"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ada2_u2', 'tb_pep_g9_art_dance_2', NULL, 20, 'unit', '第二单元', '群舞队形调度与舞台呈现', 'Unit 2: Ensemble Formations & Staging', '掌握群舞画面构图、队形流动与音乐契合。', '["队形变化","舞台构图","群舞配合"]', '义务教育艺术课程标准（2022年版）'),
('ch_pep_g9_ada2_u3', 'tb_pep_g9_art_dance_2', NULL, 30, 'unit', '第三单元', '青春舞韵·毕业汇报展演', 'Unit 3: Graduation Dance Showcase', '合作完成主题舞蹈作品排演与校园汇报展示。', '["排练合成","舞台展示","艺术反思"]', '义务教育艺术课程标准（2022年版）')
ON CONFLICT (id) DO UPDATE SET
  textbook_id = EXCLUDED.textbook_id,
  parent_id = EXCLUDED.parent_id,
  sort_order = EXCLUDED.sort_order,
  node_type = EXCLUDED.node_type,
  code = EXCLUDED.code,
  title_zh = EXCLUDED.title_zh,
  title_en = EXCLUDED.title_en,
  learning_objectives = EXCLUDED.learning_objectives,
  key_points_json = EXCLUDED.key_points_json,
  curriculum_standard = EXCLUDED.curriculum_standard;
