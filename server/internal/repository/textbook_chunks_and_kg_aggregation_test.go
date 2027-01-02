package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestNeedsTextbookChunkFallback_AndFormatExcerpts(t *testing.T) {
	if !needsTextbookChunkFallback("", nil) {
		t.Fatalf("expected empty objectives and key points to trigger chunk fallback")
	}
	if !needsTextbookChunkFallback("简短目标", []string{"单个要点"}) {
		t.Fatalf("expected sparse objectives and single key point to trigger chunk fallback")
	}
	if needsTextbookChunkFallback("掌握一元二次方程的配方法、公式法与因式分解法，并能解决实际应用问题。", []string{"配方法", "求根公式"}) {
		t.Fatalf("expected rich objectives and multiple key points not to need chunk fallback")
	}

	chunks := []documentExcerptChunk{
		{PageNumber: 12, Heading: "  ", Content: "   "},
		{PageNumber: 13, Heading: "21.1 一元二次方程", Content: strings.Repeat("配", 500)},
		{PageNumber: 14, Heading: "例题精讲", Content: strings.Repeat("方", 500)},
		{PageNumber: 15, Heading: "拓展练习", Content: strings.Repeat("程", 500)},
	}
	excerpts := formatTextbookChapterExcerpts(chunks, 4, 200, 350)
	if len(excerpts) == 0 {
		t.Fatalf("expected non-empty formatted excerpts")
	}
	totalRunes := 0
	for _, ex := range excerpts {
		totalRunes += utf8.RuneCountInString(ex)
	}
	if totalRunes > 350 {
		t.Fatalf("expected total runes <= 350, got %d", totalRunes)
	}
	if !strings.Contains(excerpts[0], "[第13页 · 21.1 一元二次方程]") {
		t.Fatalf("expected page and heading prefix, got %q", excerpts[0])
	}
}

func TestBuildKnowledgeNodesQuery_DistinctAndChapterMatchSQL(t *testing.T) {
	query, args := buildKnowledgeNodesQuery("sch_01", "stu_01", "math")
	if !strings.Contains(query, "COUNT(DISTINCT sm.id)::int AS mistake_count") {
		t.Fatalf("expected COUNT(DISTINCT sm.id) in buildKnowledgeNodesQuery, got:\n%s", query)
	}
	if !strings.Contains(query, "kn_m.chapter_id IS NOT NULL") || !strings.Contains(query, "sm.chapter_id = kn_m.chapter_id") {
		t.Fatalf("expected chapter_id match predicate in buildKnowledgeNodesQuery, got:\n%s", query)
	}
	if len(args) < 3 {
		t.Fatalf("expected at least 3 args, got %d", len(args))
	}
}

func TestAIRepository_GetTextbookChapterContext_ChunkFallbackAndTenantIsolation_Postgres(t *testing.T) {
	dbURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL textbook chunk fallback test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("tb_chunk_fb_%d", time.Now().UnixNano())
	schoolA := "sch_a_" + suffix
	schoolB := "sch_b_" + suffix
	uploaderA := "usr_a_" + suffix
	tbA := "tb_a_" + suffix
	chA := "ch_a_" + suffix
	docA := "doc_a_" + suffix
	docDeleted := "doc_del_" + suffix
	docCourseware := "doc_cw_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_document_chunks WHERE document_id = ANY($1)`, []string{docA, docDeleted, docCourseware})
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_documents WHERE id = ANY($1)`, []string{docA, docDeleted, docCourseware})
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_chapters WHERE id = $1`, chA)
		_, _ = pool.Exec(cCtx, `DELETE FROM textbooks WHERE id = $1`, tbA)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = $1`, uploaderA)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = ANY($1)`, []string{schoolA, schoolB})
	})

	for _, sc := range []struct{ id, code, name string }{
		{schoolA, "code_a_" + suffix, "School A"},
		{schoolB, "code_b_" + suffix, "School B"},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, $3, $3)`, sc.id, sc.code, sc.name); err != nil {
			t.Fatalf("insert school %s: %v", sc.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 VALUES ($1, $2, $3, 'Teacher A', 'Teacher A', 'teacher', 'active')`,
		uploaderA, schoolA, uploaderA+"@test.local",
	); err != nil {
		t.Fatalf("insert uploader: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbooks (id, school_id, region_code, stage, school_system, grade_level, semester, subject_code, subject_zh, subject_en, title_zh, title_en, edition_name, publisher)
		 VALUES ($1, $2, 'national', 'middle', '6-3', 9, '上册', 'math', '数学', 'Mathematics', '校本数学自编讲义', 'School Custom Math', '校本版', '实验中学')`,
		tbA, schoolA,
	); err != nil {
		t.Fatalf("insert textbook: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, sort_order, node_type, code, title_zh, title_en, learning_objectives, key_points_json, start_page, end_page)
		 VALUES ($1, $2, 10, 'unit', '第1章', '校本二次函数专题', 'Custom Quadratic', '', '[]', 10, 15)`,
		chA, tbA,
	); err != nil {
		t.Fatalf("insert chapter: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size, source_type, parse_status, word_count)
		 VALUES ($1, $2, $3, $4, NULL, $5, 'custom_math.pdf', 'application/pdf', 1024, 'textbook', 'ready', 500)`,
		docA, schoolA, uploaderA, tbA, fmt.Sprintf("schools/%s/custom_%s.pdf", schoolA, suffix),
	); err != nil {
		t.Fatalf("insert docA: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size, source_type, parse_status, word_count, deleted_at)
		 VALUES ($1, $2, $3, $4, $5, $6, 'deleted.pdf', 'application/pdf', 1024, 'textbook', 'ready', 9999, NOW())`,
		docDeleted, schoolA, uploaderA, tbA, chA, fmt.Sprintf("schools/%s/deleted_%s.pdf", schoolA, suffix),
	); err != nil {
		t.Fatalf("insert docDeleted: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size, source_type, parse_status, word_count)
		 VALUES ($1, $2, $3, $4, $5, $6, 'teacher_notes.pdf', 'application/pdf', 1024, 'courseware', 'ready', 9999)`,
		docCourseware, schoolA, uploaderA, tbA, chA, fmt.Sprintf("schools/%s/courseware_%s.pdf", schoolA, suffix),
	); err != nil {
		t.Fatalf("insert docCourseware: %v", err)
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text)
		 VALUES
		   ($1, $2, 0, 11, NULL, '1.1 顶点式推导', '通过配方将一般式转化为顶点式 y=a(x-h)^2+k。', 'TEACHER_SECRET_NOTE'),
		   ($3, $4, 0, 11, $5, '已删除切片', 'DELETED_DOC_SECRET', ''),
		   ($6, $7, 0, 11, $5, '教师私有课件', 'COURSEWARE_PRIVATE_SECRET', '')`,
		"chk_a_"+suffix, docA,
		"chk_del_"+suffix, docDeleted, chA,
		"chk_cw_"+suffix, docCourseware,
	); err != nil {
		t.Fatalf("insert chunks: %v", err)
	}

	repo := NewAIRepository(pool)
	gotA, err := repo.GetTextbookChapterContext(ctx, schoolA, tbA, chA)
	if err != nil {
		t.Fatalf("GetTextbookChapterContext schoolA: %v", err)
	}
	if gotA == nil || len(gotA.ContentExcerpts) == 0 {
		t.Fatalf("expected non-empty ContentExcerpts for schoolA custom PDF, got %+v", gotA)
	}
	joined := strings.Join(gotA.ContentExcerpts, "\n")
	if !strings.Contains(joined, "顶点式 y=a(x-h)^2+k") {
		t.Fatalf("expected page-range chunk excerpt, got %q", joined)
	}
	for _, forbidden := range []string{"TEACHER_SECRET_NOTE", "DELETED_DOC_SECRET", "COURSEWARE_PRIVATE_SECRET"} {
		if strings.Contains(joined, forbidden) {
			t.Fatalf("forbidden content %q leaked into ContentExcerpts: %q", forbidden, joined)
		}
	}

	// Cross-tenant isolation: schoolB must not access schoolA's custom textbook or chunks
	gotB, err := repo.GetTextbookChapterContext(ctx, schoolB, tbA, chA)
	if err != nil {
		t.Fatalf("GetTextbookChapterContext schoolB: %v", err)
	}
	if gotB != nil {
		t.Fatalf("expected nil for cross-school textbook context, got %+v", gotB)
	}
}

func TestTextbookRepository_KnowledgeNodesChapterMistakeAggregation_Postgres(t *testing.T) {
	dbURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL knowledge graph aggregation test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("kg_ch_agg_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	studentID := "stu_" + suffix
	tbID := "tb_" + suffix
	chID := "ch_" + suffix
	nodeID := "kn_" + suffix
	m1 := "mst_1_" + suffix
	m2 := "mst_2_" + suffix
	m3 := "mst_3_" + suffix
	m4 := "mst_4_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM student_mistakes WHERE id = ANY($1)`, []string{m1, m2, m3, m4})
		_, _ = pool.Exec(cCtx, `DELETE FROM knowledge_nodes WHERE id = $1`, nodeID)
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_chapters WHERE id = $1`, chID)
		_, _ = pool.Exec(cCtx, `DELETE FROM textbooks WHERE id = $1`, tbID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = $1`, studentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, 'KG Agg School', 'KG Agg School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 VALUES ($1, $2, $3, 'Stu Agg', 'Stu Agg', 'student', 'active')`,
		studentID, schoolID, studentID+"@test.local",
	); err != nil {
		t.Fatalf("insert student: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbooks (id, school_id, region_code, stage, school_system, grade_level, semester, subject_code, subject_zh, subject_en, title_zh, title_en, edition_name, publisher)
		 VALUES ($1, $2, 'national', 'middle', '6-3', 9, '上册', 'math', '数学', 'Mathematics', '九年级数学', 'Grade 9 Math', '人教版', '人教社')`,
		tbID, schoolID,
	); err != nil {
		t.Fatalf("insert textbook: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, sort_order, node_type, code, title_zh, title_en)
		 VALUES ($1, $2, 10, 'unit', '第21章', '一元二次方程', 'Quadratic Equations')`,
		chID, tbID,
	); err != nil {
		t.Fatalf("insert chapter: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, textbook_id, chapter_id, difficulty, description)
		 VALUES ($1, 'math', '数学', 'Mathematics', '一元二次方程', 'Quadratic Equations', 'middle', 9, $2, $3, 'medium', '测试章节节点')`,
		nodeID, tbID, chID,
	); err != nil {
		t.Fatalf("insert knowledge_node: %v", err)
	}

	// m1: sub-skill label bound by chapter_id -> counted (1)
	// m2: matches BOTH chapter_id and name_zh -> counted once (2)
	// m3: name_zh + subject match without chapter_id -> counted (3)
	// m4: mastered mistake in chapter -> excluded
	if _, err := pool.Exec(ctx,
		`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, difficulty, mastery_status, source_type, textbook_id, chapter_id)
		 VALUES
		   ($1, $5, $6, '数学', '配方法解一元二次方程', 'Q1', 'medium', 'unmastered', 'manual', $7, $8),
		   ($2, $5, $6, '数学', '一元二次方程', 'Q2', 'medium', 'reviewing', 'manual', $7, $8),
		   ($3, $5, $6, '数学', '一元二次方程', 'Q3', 'medium', 'unmastered', 'manual', NULL, NULL),
		   ($4, $5, $6, '数学', '公式法', 'Q4', 'medium', 'mastered', 'manual', $7, $8)`,
		m1, m2, m3, m4, schoolID, studentID, tbID, chID,
	); err != nil {
		t.Fatalf("insert student_mistakes: %v", err)
	}

	repo := NewTextbookRepository(pool)
	nodes, _, err := repo.ListKnowledgeNodesAndEdgesForSchool(ctx, schoolID, studentID, "math")
	if err != nil {
		t.Fatalf("ListKnowledgeNodesAndEdgesForSchool: %v", err)
	}
	var found *KnowledgeNodeRow
	for i := range nodes {
		if nodes[i].ID == nodeID {
			found = &nodes[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("expected knowledge node %s in result", nodeID)
	}
	if found.MistakeCount != 3 {
		t.Fatalf("expected mistake_count=3 (sub-skill by chapter + deduped dual match + name match, excluding mastered), got %d", found.MistakeCount)
	}
}
