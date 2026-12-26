-- 0051: Grade 9 27 Textbooks Knowledge Graph Full Seeding, Chapter Page Ranges & Mistake Source Page Deep-Link
-- Forward-only, idempotent PostgreSQL 16 migration.

-- ============================================================================
-- 1. Extend textbook_chapters with real PDF page ranges & student_mistakes with source_page
-- ============================================================================
ALTER TABLE textbook_chapters
  ADD COLUMN IF NOT EXISTS start_page INTEGER;

ALTER TABLE textbook_chapters
  ADD COLUMN IF NOT EXISTS end_page INTEGER;

ALTER TABLE student_mistakes
  ADD COLUMN IF NOT EXISTS source_page INTEGER;

CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_textbook_chapter
  ON knowledge_nodes (textbook_id, chapter_id);

CREATE INDEX IF NOT EXISTS idx_textbook_chapters_textbook_pages
  ON textbook_chapters (textbook_id, start_page, end_page);

CREATE INDEX IF NOT EXISTS idx_textbook_doc_chunks_doc_chapter_idx
  ON textbook_document_chunks (document_id, chapter_id, chunk_index);

-- ============================================================================
-- 2. Backfill textbook_id & chapter_id on the 10 legacy Grade 7/8 knowledge_nodes (0019)
--    Preserves all existing node IDs and student_knowledge_mastery records.
-- ============================================================================
UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_sh_mid_6_math_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_sh_m6m_u1')
WHERE id = 'kn_math_rational_ops'
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_sh_m6m_u1');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_sh_mid_6_math_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_sh_m6m_u2_s1')
WHERE id = 'kn_math_linear_eq'
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_sh_m6m_u2_s1');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_bj_mid_8_math_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_bj_m8m_u2_s1')
WHERE id IN ('kn_math_coord_plane', 'kn_math_linear_func', 'kn_math_linear_model')
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_bj_m8m_u2_s1');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_bj_mid_8_math_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_bj_m8m_u1_s1')
WHERE id = 'kn_math_rational_expr'
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_bj_m8m_u1_s1');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_bj_mid_8_math_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_bj_m8m_u1_s2')
WHERE id = 'kn_math_rational_eq'
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_bj_m8m_u1_s2');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_bj_mid_8_phy_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_bj_m8p_u1_s1')
WHERE id = 'kn_phy_density'
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_bj_m8p_u1_s1');

UPDATE knowledge_nodes
SET textbook_id = COALESCE(textbook_id, 'tb_bj_mid_8_phy_1'),
    chapter_id  = COALESCE(chapter_id, 'ch_bj_m8p_u1')
WHERE id IN ('kn_phy_liquid_pressure', 'kn_phy_archimedes')
  AND EXISTS (SELECT 1 FROM textbook_chapters WHERE id = 'ch_bj_m8p_u1');

-- ============================================================================
-- 3. Batch-seed knowledge_nodes for ALL chapters of the 27 PEP Grade 9 textbooks (0040)
--    Deterministic ID = 'kn_' || textbook_chapters.id, strictly idempotent.
-- ============================================================================
INSERT INTO knowledge_nodes (
  id,
  subject_code,
  subject_zh,
  subject_en,
  name_zh,
  name_en,
  stage,
  grade_level,
  textbook_id,
  chapter_id,
  difficulty,
  description
)
SELECT
  'kn_' || tc.id AS id,
  tb.subject_code,
  tb.subject_zh,
  tb.subject_en,
  tc.title_zh AS name_zh,
  tc.title_en AS name_en,
  tb.stage,
  tb.grade_level,
  tc.textbook_id,
  tc.id AS chapter_id,
  CASE
    WHEN tc.id IN (
      'ch_pep_g9_m1_u22', 'ch_pep_g9_m1_u24', 'ch_pep_g9_m1_u24_s1',
      'ch_pep_g9_m2_u26', 'ch_pep_g9_m2_u27', 'ch_pep_g9_m2_u27_s1', 'ch_pep_g9_m2_u28',
      'ch_pep_g9_phy_u17', 'ch_pep_g9_phy_u18', 'ch_pep_g9_phy_u20',
      'ch_pep_g9_ch1_u5', 'ch_pep_g9_ch2_u9', 'ch_pep_g9_ch2_u10'
    ) THEN 'hard'
    WHEN tc.sort_order <= 15 THEN 'easy'
    ELSE 'medium'
  END AS difficulty,
  COALESCE(NULLIF(tc.learning_objectives, ''), tb.title_zh || ' · ' || tc.title_zh) AS description
FROM textbook_chapters tc
JOIN textbooks tb ON tb.id = tc.textbook_id
WHERE tb.region_code = 'national_pep'
  AND tb.grade_level = 9
ON CONFLICT (id) DO UPDATE SET
  subject_code = EXCLUDED.subject_code,
  subject_zh   = EXCLUDED.subject_zh,
  subject_en   = EXCLUDED.subject_en,
  name_zh      = EXCLUDED.name_zh,
  name_en      = EXCLUDED.name_en,
  stage        = EXCLUDED.stage,
  grade_level  = EXCLUDED.grade_level,
  textbook_id  = EXCLUDED.textbook_id,
  chapter_id   = EXCLUDED.chapter_id,
  difficulty   = EXCLUDED.difficulty,
  description  = EXCLUDED.description;

-- ============================================================================
-- 4. Seed prerequisite knowledge_edges across Grade 9 subjects & Grade 7/8 -> Grade 9 bridges
-- ============================================================================
-- 4a. Within-textbook sequential unit progression for all 27 PEP Grade 9 textbooks
WITH ordered_units AS (
  SELECT
    tc.textbook_id,
    'kn_' || tc.id AS node_id,
    LAG('kn_' || tc.id) OVER (PARTITION BY tc.textbook_id ORDER BY tc.sort_order ASC, tc.id ASC) AS prev_node_id,
    ROW_NUMBER() OVER (PARTITION BY tc.textbook_id ORDER BY tc.sort_order ASC, tc.id ASC) AS rn
  FROM textbook_chapters tc
  JOIN textbooks tb ON tb.id = tc.textbook_id
  WHERE tb.region_code = 'national_pep'
    AND tb.grade_level = 9
    AND tc.parent_id IS NULL
)
INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight)
SELECT
  'ke_g9_seq_' || ou.textbook_id || '_' || ou.rn,
  ou.prev_node_id,
  ou.node_id,
  'prerequisite',
  0.85
FROM ordered_units ou
WHERE ou.prev_node_id IS NOT NULL
  AND ou.prev_node_id <> ou.node_id
ON CONFLICT (source_node_id, target_node_id) DO NOTHING;

-- 4b. Parent unit -> child section edges for all Grade 9 sections
INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight)
SELECT
  'ke_g9_sec_' || tc.id,
  'kn_' || tc.parent_id,
  'kn_' || tc.id,
  'prerequisite',
  0.95
FROM textbook_chapters tc
JOIN textbooks tb ON tb.id = tc.textbook_id
WHERE tb.region_code = 'national_pep'
  AND tb.grade_level = 9
  AND tc.parent_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM knowledge_nodes WHERE id = 'kn_' || tc.parent_id)
  AND EXISTS (SELECT 1 FROM knowledge_nodes WHERE id = 'kn_' || tc.id)
ON CONFLICT (source_node_id, target_node_id) DO NOTHING;

-- 4c. Cross-grade & cross-volume core Zhongkao prerequisite edges (Math, Physics, Chemistry, History, Morality)
INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight)
SELECT v.id, v.src, v.dst, v.rel, v.w
FROM (VALUES
  -- Math: Grade 7/8 -> Grade 9 Term 1 -> Grade 9 Term 2
  ('ke_g9_math_01', 'kn_math_linear_eq', 'kn_ch_pep_g9_m1_u21', 'prerequisite', 1.0),
  ('ke_g9_math_02', 'kn_math_rational_eq', 'kn_ch_pep_g9_m1_u21', 'prerequisite', 0.9),
  ('ke_g9_math_03', 'kn_math_linear_func', 'kn_ch_pep_g9_m1_u22', 'prerequisite', 1.0),
  ('ke_g9_math_04', 'kn_math_coord_plane', 'kn_ch_pep_g9_m1_u23', 'prerequisite', 0.9),
  ('ke_g9_math_05', 'kn_ch_pep_g9_m1_u22', 'kn_ch_pep_g9_m2_u26', 'prerequisite', 0.95),
  ('ke_g9_math_06', 'kn_math_linear_func', 'kn_ch_pep_g9_m2_u26', 'prerequisite', 0.9),
  ('ke_g9_math_07', 'kn_ch_pep_g9_m1_u24', 'kn_ch_pep_g9_m2_u27', 'prerequisite', 0.9),
  ('ke_g9_math_08', 'kn_ch_pep_g9_m2_u27', 'kn_ch_pep_g9_m2_u28', 'prerequisite', 1.0),
  -- Physics: Grade 8 -> Grade 9 & electricity core chain
  ('ke_g9_phy_01', 'kn_phy_density', 'kn_ch_pep_g9_phy_u13', 'prerequisite', 0.8),
  ('ke_g9_phy_02', 'kn_ch_pep_g9_phy_u15', 'kn_ch_pep_g9_phy_u17', 'prerequisite', 1.0),
  ('ke_g9_phy_03', 'kn_ch_pep_g9_phy_u16', 'kn_ch_pep_g9_phy_u17', 'prerequisite', 1.0),
  ('ke_g9_phy_04', 'kn_ch_pep_g9_phy_u17', 'kn_ch_pep_g9_phy_u18', 'prerequisite', 1.0),
  ('ke_g9_phy_05', 'kn_ch_pep_g9_phy_u18', 'kn_ch_pep_g9_phy_u19', 'prerequisite', 0.9),
  ('ke_g9_phy_06', 'kn_ch_pep_g9_phy_u18', 'kn_ch_pep_g9_phy_u20', 'prerequisite', 0.9),
  -- Chemistry: Term 1 -> Term 2
  ('ke_g9_chem_01', 'kn_ch_pep_g9_ch1_u5', 'kn_ch_pep_g9_ch2_u8', 'prerequisite', 1.0),
  ('ke_g9_chem_02', 'kn_ch_pep_g9_ch1_u4', 'kn_ch_pep_g9_ch2_u9', 'prerequisite', 0.9),
  ('ke_g9_chem_03', 'kn_ch_pep_g9_ch2_u8', 'kn_ch_pep_g9_ch2_u10', 'prerequisite', 1.0),
  ('ke_g9_chem_04', 'kn_ch_pep_g9_ch2_u9', 'kn_ch_pep_g9_ch2_u10', 'prerequisite', 0.95),
  -- World History: Term 1 -> Term 2
  ('ke_g9_hist_01', 'kn_ch_pep_g9_h1_u7', 'kn_ch_pep_g9_h2_u1', 'prerequisite', 0.9),
  -- Morality & Law: Term 1 -> Term 2
  ('ke_g9_ml_01', 'kn_ch_pep_g9_ml1_u4', 'kn_ch_pep_g9_ml2_u1', 'prerequisite', 0.85),
  -- Chinese: Term 1 -> Term 2
  ('ke_g9_cn_01', 'kn_ch_pep_g9_cn1_u6', 'kn_ch_pep_g9_cn2_u1', 'related', 0.75)
) AS v(id, src, dst, rel, w)
WHERE EXISTS (SELECT 1 FROM knowledge_nodes WHERE id = v.src)
  AND EXISTS (SELECT 1 FROM knowledge_nodes WHERE id = v.dst)
ON CONFLICT (source_node_id, target_node_id) DO NOTHING;

-- ============================================================================
-- 5. Seed initial PEP Grade 9 chapter page ranges (start_page / end_page)
--    Runtime PDF outline/text parser will refine these exact pages when PDFs are indexed.
-- ============================================================================
UPDATE textbook_chapters tc
SET start_page = COALESCE(tc.start_page, v.sp),
    end_page   = COALESCE(tc.end_page, v.ep)
FROM (VALUES
  -- 语文九年级上册
  ('ch_pep_g9_cn1_u1', 5, 22),
  ('ch_pep_g9_cn1_u1_s1', 6, 14),
  ('ch_pep_g9_cn1_u2', 23, 48),
  ('ch_pep_g9_cn1_u2_s1', 24, 34),
  ('ch_pep_g9_cn1_u3', 49, 76),
  ('ch_pep_g9_cn1_u3_s1', 50, 62),
  ('ch_pep_g9_cn1_u4', 77, 106),
  ('ch_pep_g9_cn1_u5', 107, 130),
  ('ch_pep_g9_cn1_u6', 131, 162),
  -- 语文九年级下册
  ('ch_pep_g9_cn2_u1', 5, 24),
  ('ch_pep_g9_cn2_u2', 25, 56),
  ('ch_pep_g9_cn2_u3', 57, 84),
  ('ch_pep_g9_cn2_u4', 85, 108),
  ('ch_pep_g9_cn2_u5', 109, 136),
  ('ch_pep_g9_cn2_u6', 137, 166),
  -- 数学九年级上册
  ('ch_pep_g9_m1_u21', 5, 30),
  ('ch_pep_g9_m1_u21_s1', 10, 22),
  ('ch_pep_g9_m1_u22', 31, 60),
  ('ch_pep_g9_m1_u22_s1', 32, 46),
  ('ch_pep_g9_m1_u23', 61, 82),
  ('ch_pep_g9_m1_u24', 83, 128),
  ('ch_pep_g9_m1_u24_s1', 96, 114),
  ('ch_pep_g9_m1_u25', 129, 152),
  -- 数学九年级下册
  ('ch_pep_g9_m2_u26', 5, 28),
  ('ch_pep_g9_m2_u27', 29, 64),
  ('ch_pep_g9_m2_u27_s1', 35, 54),
  ('ch_pep_g9_m2_u28', 65, 92),
  ('ch_pep_g9_m2_u29', 93, 118),
  -- 英语九年级上册
  ('ch_pep_g9_en1_u1', 6, 13),
  ('ch_pep_g9_en1_u2', 14, 21),
  ('ch_pep_g9_en1_u3', 22, 29),
  ('ch_pep_g9_en1_u4', 30, 37),
  ('ch_pep_g9_en1_u5', 38, 45),
  ('ch_pep_g9_en1_u6', 46, 53),
  ('ch_pep_g9_en1_u7', 54, 61),
  -- 物理九年级全一册
  ('ch_pep_g9_phy_u13', 6, 24),
  ('ch_pep_g9_phy_u14', 25, 40),
  ('ch_pep_g9_phy_u15', 41, 64),
  ('ch_pep_g9_phy_u16', 65, 84),
  ('ch_pep_g9_phy_u17', 85, 102),
  ('ch_pep_g9_phy_u17_s1', 92, 97),
  ('ch_pep_g9_phy_u18', 103, 124),
  ('ch_pep_g9_phy_u19', 125, 138),
  ('ch_pep_g9_phy_u20', 139, 162),
  ('ch_pep_g9_phy_u21', 163, 192),
  -- 化学九年级上册
  ('ch_pep_g9_ch1_u1', 6, 28),
  ('ch_pep_g9_ch1_u2', 29, 52),
  ('ch_pep_g9_ch1_u3', 53, 74),
  ('ch_pep_g9_ch1_u4', 75, 98),
  ('ch_pep_g9_ch1_u5', 99, 116),
  ('ch_pep_g9_ch1_u6', 117, 138),
  ('ch_pep_g9_ch1_u7', 139, 160),
  -- 化学九年级下册
  ('ch_pep_g9_ch2_u8', 6, 30),
  ('ch_pep_g9_ch2_u9', 31, 56),
  ('ch_pep_g9_ch2_u10', 57, 88),
  ('ch_pep_g9_ch2_u11', 89, 114),
  -- 世界历史九年级上册
  ('ch_pep_g9_h1_u1', 6, 20),
  ('ch_pep_g9_h1_u2', 21, 36),
  ('ch_pep_g9_h1_u3', 37, 64),
  ('ch_pep_g9_h1_u5', 65, 84),
  ('ch_pep_g9_h1_u6', 85, 104),
  ('ch_pep_g9_h1_u7', 105, 124),
  -- 世界历史九年级下册
  ('ch_pep_g9_h2_u1', 6, 24),
  ('ch_pep_g9_h2_u2', 25, 40),
  ('ch_pep_g9_h2_u3', 41, 62),
  ('ch_pep_g9_h2_u4', 63, 84),
  ('ch_pep_g9_h2_u5', 85, 116),
  -- 道德与法治九年级上册
  ('ch_pep_g9_ml1_u1', 6, 32),
  ('ch_pep_g9_ml1_u2', 33, 60),
  ('ch_pep_g9_ml1_u3', 61, 90),
  ('ch_pep_g9_ml1_u4', 91, 120),
  -- 道德与法治九年级下册
  ('ch_pep_g9_ml2_u1', 6, 30),
  ('ch_pep_g9_ml2_u2', 31, 58),
  ('ch_pep_g9_ml2_u3', 59, 86)
) AS v(id, sp, ep)
WHERE tc.id = v.id;
