-- Migration 0032: Hub & Progress Composite Indexes
-- Covers homeroom teacher lookup, student textbook chapter progress aggregation,
-- OCR page chunk lookup, and knowledge graph edge SQL pushdown.
-- All statements use IF NOT EXISTS for strict idempotency.

-- 1. Grades/classes: homeroom teacher lookup (ListTeacherThreads & teaching scope queries)
CREATE INDEX IF NOT EXISTS idx_grades_classes_homeroom_teacher
  ON grades_classes(homeroom_teacher_id)
  WHERE homeroom_teacher_id IS NOT NULL;

-- 2. Student mistakes: per-student textbook chapter aggregation (GetStudentTextbookProgress)
CREATE INDEX IF NOT EXISTS idx_student_mistakes_student_textbook_chapter
  ON student_mistakes(student_user_id, textbook_id, chapter_id)
  WHERE chapter_id IS NOT NULL;

-- 3. Assignments: textbook chapter aggregation (GetStudentTextbookProgress)
CREATE INDEX IF NOT EXISTS idx_assignments_textbook_chapter
  ON assignments(textbook_id, chapter_id)
  WHERE chapter_id IS NOT NULL;

-- 4. Textbook document chunks: document + page lookup (SaveOCRPageText)
CREATE INDEX IF NOT EXISTS idx_textbook_doc_chunks_doc_page
  ON textbook_document_chunks(document_id, page_number);

-- 5. Knowledge edges: composite source + target index for subject-scoped SQL filter pushdown
CREATE INDEX IF NOT EXISTS idx_knowledge_edges_source_target
  ON knowledge_edges(source_node_id, target_node_id);
