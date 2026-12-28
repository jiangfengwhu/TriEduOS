package repository

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func TestDedupeTrimmedStrings_PreservesOrderAndDeduplicates(t *testing.T) {
	got := textutil.DedupeTrimmedStrings([]string{"  doc_b ", "", "doc_a", "doc_b", "   ", "doc_c", "doc_a "})
	want := []string{"doc_b", "doc_a", "doc_c"}
	if len(got) != len(want) {
		t.Fatalf("expected %v, got %v", want, got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("index %d: expected %q, got %q (full=%v)", i, want[i], got[i], got)
		}
	}
}

func TestFormatDocumentExcerpts_OrderFormattingAndRuneBudget(t *testing.T) {
	docNames := map[string]string{
		"doc_a": "讲义A.pdf",
		"doc_b": "讲义B.pdf",
		"doc_c": "空分块讲义.pdf",
	}
	chunksByDoc := map[string][]documentExcerptChunk{
		"doc_a": {
			{PageNumber: 1, Heading: "第一节", Content: "甲内容"},
		},
		"doc_b": {
			{PageNumber: 2, Heading: "第二节", Content: "乙内容"},
		},
	}

	// Preserve input order (doc_b -> doc_missing -> doc_c -> doc_a)
	out := formatDocumentExcerpts([]string{"doc_b", "doc_missing", "doc_c", "doc_a"}, docNames, chunksByDoc, 500)
	idxB := strings.Index(out, "[讲义: 讲义B.pdf]")
	idxC := strings.Index(out, "[讲义: 空分块讲义.pdf]")
	idxA := strings.Index(out, "[讲义: 讲义A.pdf]")
	if idxB < 0 || idxC < 0 || idxA < 0 {
		t.Fatalf("expected all valid document headers, got:\n%s", out)
	}
	if !(idxB < idxC && idxC < idxA) {
		t.Fatalf("expected order doc_b < doc_c < doc_a, got idxB=%d idxC=%d idxA=%d\n%s", idxB, idxC, idxA, out)
	}
	if !strings.Contains(out, "## 第二节 (p.2)\n乙内容\n") {
		t.Fatalf("expected formatted heading and content for doc_b, got:\n%s", out)
	}

	// Verify exact CJK rune budget truncation
	longChunks := map[string][]documentExcerptChunk{
		"doc_a": {
			{PageNumber: 1, Heading: "重点一", Content: strings.Repeat("函", 120)},
			{PageNumber: 2, Heading: "重点二", Content: strings.Repeat("数", 120)},
		},
		"doc_b": {
			{PageNumber: 3, Heading: "重点三", Content: strings.Repeat("图", 120)},
		},
	}
	const budget = 150
	truncated := formatDocumentExcerpts([]string{"doc_a", "doc_b"}, docNames, longChunks, budget)
	if got := utf8.RuneCountInString(truncated); got != budget {
		t.Fatalf("expected exact %d runes after truncation, got %d: %q", budget, got, truncated)
	}
	if !strings.HasSuffix(truncated, "…") {
		t.Fatalf("expected ellipsis suffix when truncated, got: %q", truncated)
	}
	if strings.Contains(truncated, "讲义B.pdf") {
		t.Fatalf("expected early exit before doc_b when budget reached, got: %q", truncated)
	}
}

func TestBatchSQLContracts_Wave58D(t *testing.T) {
	if !strings.Contains(coursewareDocsByR2KeysStudentSQL, "r2_key = ANY($1)") ||
		!strings.Contains(coursewareDocsByR2KeysStudentSQL, "source_type = 'textbook'") ||
		!strings.Contains(coursewareDocsByR2KeysStudentSQL, "deleted_at IS NULL") {
		t.Fatalf("coursewareDocsByR2KeysStudentSQL missing required batch/security predicates: %s", coursewareDocsByR2KeysStudentSQL)
	}
	if !strings.Contains(coursewareDocsByR2KeysAllSQL, "r2_key = ANY($1)") ||
		!strings.Contains(coursewareDocsByR2KeysAllSQL, "deleted_at IS NULL") {
		t.Fatalf("coursewareDocsByR2KeysAllSQL missing required batch/soft-delete predicates: %s", coursewareDocsByR2KeysAllSQL)
	}
	for name, q := range map[string]string{
		"coursewareChapterChunksBatchSQL":  coursewareChapterChunksBatchSQL,
		"coursewareFallbackChunksBatchSQL": coursewareFallbackChunksBatchSQL,
	} {
		if !strings.Contains(q, "document_id = ANY($1)") ||
			!strings.Contains(q, "ROW_NUMBER() OVER (PARTITION BY") ||
			!strings.Contains(q, "rn <= 12") {
			t.Fatalf("%s missing batch window function limit: %s", name, q)
		}
	}
	if !strings.Contains(documentExcerptDocsStudentBatchSQL, "id = ANY($1)") ||
		!strings.Contains(documentExcerptDocsStudentBatchSQL, "source_type = 'textbook'") ||
		!strings.Contains(documentExcerptDocsStudentBatchSQL, "deleted_at IS NULL") {
		t.Fatalf("documentExcerptDocsStudentBatchSQL missing required batch/security predicates: %s", documentExcerptDocsStudentBatchSQL)
	}
	for name, q := range map[string]string{
		"documentExcerptChapterChunksBatchSQL": documentExcerptChapterChunksBatchSQL,
		"documentExcerptChunksBatchSQL":        documentExcerptChunksBatchSQL,
	} {
		if !strings.Contains(q, "document_id = ANY($1)") ||
			!strings.Contains(q, "ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY chunk_index ASC)") ||
			!strings.Contains(q, "rn <= 6") {
			t.Fatalf("%s missing batch window function limit: %s", name, q)
		}
	}
	if !strings.Contains(bktPrerequisiteAncestorsSQL, "WITH RECURSIVE") ||
		!strings.Contains(bktPrerequisiteAncestorsSQL, "target_node_id = ANY($1)") ||
		!strings.Contains(bktPrerequisiteAncestorsSQL, "UNION") ||
		!strings.Contains(bktPrerequisiteAncestorsSQL, "depth < 8") {
		t.Fatalf("bktPrerequisiteAncestorsSQL missing recursive indexed traversal guards: %s", bktPrerequisiteAncestorsSQL)
	}
}

func BenchmarkFormatDocumentExcerpts(b *testing.B) {
	docIDs := make([]string, 8)
	docNames := make(map[string]string, 8)
	chunksByDoc := make(map[string][]documentExcerptChunk, 8)
	for i := range 8 {
		id := fmt.Sprintf("doc_%02d", i)
		docIDs[i] = id
		docNames[id] = fmt.Sprintf("校本讲义_%02d.pdf", i)
		chunks := make([]documentExcerptChunk, 6)
		for j := range 6 {
			chunks[j] = documentExcerptChunk{
				PageNumber: j + 1,
				Heading:    fmt.Sprintf("第%d节核心概念", j+1),
				Content:    strings.Repeat("二次函数图像与性质推导过程示例文本。", 20),
			}
		}
		chunksByDoc[id] = chunks
	}

	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		out := formatDocumentExcerpts(docIDs, docNames, chunksByDoc, 4000)
		if out == "" {
			b.Fatal("unexpected empty excerpt")
		}
	}
}

func TestAIRepository_BuildDocumentExcerptByIDs_BatchOrderIsolationAndQueryCount_PG(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("doc_excerpt_batch_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	uploaderID := "usr_t_" + suffix
	regionCode := "beijing"
	tbID := "tb_" + suffix
	chID := "ch_" + suffix
	docA := "doc_a_" + suffix
	docB := "doc_b_" + suffix
	docC := "doc_c_" + suffix
	docPriv := "doc_priv_" + suffix
	docDel := "doc_del_" + suffix

	if _, err := pool.Exec(ctx,
		`INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '批量讲义测试学校', 'Batch Excerpt School')`,
		schoolID, "code_"+suffix,
	); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, '王老师', 'Mr Wang', 'teacher')`,
		uploaderID, schoolID, uploaderID+"@test.edu",
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO curriculum_regions (
		   code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en, description_zh, description_en
		 ) VALUES ($1, '北京市', 'Beijing', '6-3', '六三学制', '6-3 System', '北京课标', 'Beijing Standard')
		 ON CONFLICT (code) DO NOTHING`,
		regionCode,
	); err != nil {
		t.Fatalf("insert region: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbooks (
		   id, region_code, stage, school_system, grade_level, semester, semester_en,
		   subject_code, subject_zh, subject_en, title_zh, title_en,
		   edition_name, publisher, curriculum_standard_zh, curriculum_standard_en
		 ) VALUES ($1, $2, 'middle', '6-3', 8, '上册', 'Term 1', 'math', '数学', 'Math', '八年级数学', 'Grade 8 Math', '人教版', '人教社', '课标', 'Standard')`,
		tbID, regionCode,
	); err != nil {
		t.Fatalf("insert textbook: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, node_type, code, title_zh, title_en, sort_order)
		 VALUES ($1, $2, 'section', '1.1', '全等三角形', 'Congruent Triangles', 1)`,
		chID, tbID,
	); err != nil {
		t.Fatalf("insert chapter: %v", err)
	}

	insertDoc := func(id, filename, sourceType string, deleted bool) {
		var delExpr any
		if deleted {
			delExpr = time.Now().UTC()
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO textbook_documents (
			   id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size,
			   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
			   summary_text, word_count, created_at, updated_at, deleted_at
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'application/pdf', 100, $8, 'ready', 8, 0, '[]', '[]', '', 800, NOW(), NOW(), $9)`,
			id, schoolID, uploaderID, tbID, chID, "r2/"+id+".pdf", filename, sourceType, delExpr,
		); err != nil {
			t.Fatalf("insert doc %s: %v", id, err)
		}
		for idx := range 8 {
			if _, err := pool.Exec(ctx,
				`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, 'NOTE', 0, NOW())`,
				fmt.Sprintf("chk_%s_%d", id, idx), id, idx, idx+1, chID,
				fmt.Sprintf("%s_H%d", filename, idx), fmt.Sprintf("%s_BODY_%d", filename, idx),
			); err != nil {
				t.Fatalf("insert chunk %s/%d: %v", id, idx, err)
			}
		}
	}

	insertDoc(docA, "公开教材A.pdf", "textbook", false)
	insertDoc(docB, "公开教材B.pdf", "textbook", false)
	insertDoc(docC, "公开教材C.pdf", "textbook", false)
	insertDoc(docPriv, "教师私有讲义.pdf", "courseware", false)
	insertDoc(docDel, "已删除教材.pdf", "textbook", true)

	repo := NewAIRepository(pool)

	// Student: constant <= 2 SQL queries for 5 docIDs, preserves order C -> A -> B, enforces <= 6 chunks/doc & student isolation
	tracer.Reset()
	stuOut := repo.buildDocumentExcerptByIDs(ctx, schoolID, "student", []string{docC, docPriv, docDel, docA, docB, docC}, chID, 4000)
	if qCount := tracer.Count(); qCount > 2 {
		t.Fatalf("expected <= 2 SQL queries for student buildDocumentExcerptByIDs, got %d", qCount)
	}
	if strings.Contains(stuOut, "教师私有讲义.pdf") || strings.Contains(stuOut, "已删除教材.pdf") {
		t.Fatalf("student buildDocumentExcerptByIDs leaked restricted doc: %s", stuOut)
	}
	idxC := strings.Index(stuOut, "[讲义: 公开教材C.pdf]")
	idxA := strings.Index(stuOut, "[讲义: 公开教材A.pdf]")
	idxB := strings.Index(stuOut, "[讲义: 公开教材B.pdf]")
	if !(idxC >= 0 && idxA > idxC && idxB > idxA) {
		t.Fatalf("expected order C < A < B, got idxC=%d idxA=%d idxB=%d\n%s", idxC, idxA, idxB, stuOut)
	}
	if strings.Count(stuOut, "[讲义: 公开教材C.pdf]") != 1 {
		t.Fatalf("expected duplicate docC to be deduplicated, got:\n%s", stuOut)
	}
	if strings.Contains(stuOut, "公开教材C.pdf_BODY_6") || strings.Contains(stuOut, "公开教材C.pdf_BODY_7") {
		t.Fatalf("expected window function limit <= 6 chunks per doc, got:\n%s", stuOut)
	}

	// Teacher: may access private courseware, still excludes soft-deleted docs, <= 2 SQL queries
	tracer.Reset()
	tchOut := repo.buildDocumentExcerptByIDs(ctx, schoolID, "teacher", []string{docPriv, docDel, docA}, chID, 4000)
	if qCount := tracer.Count(); qCount > 2 {
		t.Fatalf("expected <= 2 SQL queries for teacher buildDocumentExcerptByIDs, got %d", qCount)
	}
	idxPriv := strings.Index(tchOut, "[讲义: 教师私有讲义.pdf]")
	idxTchA := strings.Index(tchOut, "[讲义: 公开教材A.pdf]")
	if !(idxPriv >= 0 && idxTchA > idxPriv) {
		t.Fatalf("expected teacher order Priv < A, got idxPriv=%d idxA=%d\n%s", idxPriv, idxTchA, tchOut)
	}
	if strings.Contains(tchOut, "已删除教材.pdf") {
		t.Fatalf("teacher buildDocumentExcerptByIDs must not include soft-deleted doc")
	}
}

func TestAIRepository_BuildCoursewareContext_BatchAttachmentsAndFallbackQueryCount_PG(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("cw_batch_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	uploaderID := "usr_t_" + suffix
	regionCode := "beijing"
	tbID := "tb_" + suffix
	chID := "ch_" + suffix
	docHit := "doc_hit_" + suffix
	docMiss1 := "doc_miss1_" + suffix
	docMiss2 := "doc_miss2_" + suffix
	docPriv := "doc_priv_" + suffix

	r2Hit := "builtin-textbooks/hit_" + suffix + ".pdf"
	r2Miss1 := "builtin-textbooks/miss1_" + suffix + ".pdf"
	r2Miss2 := "builtin-textbooks/miss2_" + suffix + ".pdf"
	r2Priv := fmt.Sprintf("schools/%s/priv_%s.pdf", schoolID, suffix)

	if _, err := pool.Exec(ctx,
		`INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '批量课件测试学校', 'Batch Courseware School')`,
		schoolID, "code_"+suffix,
	); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, '李老师', 'Ms Li', 'teacher')`,
		uploaderID, schoolID, uploaderID+"@test.edu",
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO curriculum_regions (
		   code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en, description_zh, description_en
		 ) VALUES ($1, '北京市', 'Beijing', '6-3', '六三学制', '6-3 System', '北京课标', 'Beijing Standard')
		 ON CONFLICT (code) DO NOTHING`,
		regionCode,
	); err != nil {
		t.Fatalf("insert region: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbooks (
		   id, region_code, stage, school_system, grade_level, semester, semester_en,
		   subject_code, subject_zh, subject_en, title_zh, title_en,
		   edition_name, publisher, curriculum_standard_zh, curriculum_standard_en
		 ) VALUES ($1, $2, 'middle', '6-3', 9, '上册', 'Term 1', 'math', '数学', 'Math', '九年级数学', 'Grade 9 Math', '人教版', '人教社', '课标', 'Standard')`,
		tbID, regionCode,
	); err != nil {
		t.Fatalf("insert textbook: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, node_type, code, title_zh, title_en, sort_order)
		 VALUES ($1, $2, 'section', '2.1', '二次函数', 'Quadratic Functions', 1)`,
		chID, tbID,
	); err != nil {
		t.Fatalf("insert chapter: %v", err)
	}

	insertDoc := func(id, r2Key, filename, sourceType string) {
		if _, err := pool.Exec(ctx,
			`INSERT INTO textbook_documents (
			   id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size,
			   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
			   summary_text, word_count, created_at, updated_at
			 ) VALUES ($1, $2, $3, $4, NULL, $5, $6, 'application/pdf', 100, $7, 'ready', 2, 0, '[]', '[]', '', 200, NOW(), NOW())`,
			id, schoolID, uploaderID, tbID, r2Key, filename, sourceType,
		); err != nil {
			t.Fatalf("insert doc %s: %v", id, err)
		}
	}
	insertDoc(docHit, r2Hit, "命中章节教材.pdf", "textbook")
	insertDoc(docMiss1, r2Miss1, "回退教材一.pdf", "textbook")
	insertDoc(docMiss2, r2Miss2, "回退教材二.pdf", "textbook")
	insertDoc(docPriv, r2Priv, "教师私有课件.pdf", "courseware")

	// docHit has a chapter-bound chunk AND a non-chapter chunk
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $3, 0, 1, $4, '章节命中', 'CHAPTER_HIT_CONTENT', 'SECRET_NOTE_HIT', 0, NOW()),
		        ($2, $3, 1, 2, NULL, '非章节', 'NON_CHAPTER_SHOULD_NOT_FALLBACK', 'SECRET_NOTE_2', 0, NOW())`,
		"chk_hit_0_"+suffix, "chk_hit_1_"+suffix, docHit, chID,
	); err != nil {
		t.Fatalf("insert docHit chunks: %v", err)
	}
	// docMiss1 and docMiss2 have NO chapter-bound chunks, so they must trigger the single batch fallback query
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $3, 0, 1, NULL, '回退一', 'FALLBACK_CONTENT_1', 'SECRET_NOTE_M1', 0, NOW()),
		        ($2, $4, 0, 1, NULL, '回退二', 'FALLBACK_CONTENT_2', 'SECRET_NOTE_M2', 0, NOW())`,
		"chk_m1_"+suffix, "chk_m2_"+suffix, docMiss1, docMiss2,
	); err != nil {
		t.Fatalf("insert miss chunks: %v", err)
	}
	// docPriv has a chapter-bound chunk with teacher notes
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $2, 0, 1, $3, '教案要点', 'TEACHER_PRIVATE_CONTENT', 'TEACHER_PRIVATE_NOTE', 0, NOW())`,
		"chk_priv_"+suffix, docPriv, chID,
	); err != nil {
		t.Fatalf("insert priv chunk: %v", err)
	}

	repo := NewAIRepository(pool)

	// 1) Attachments-only (no textbookID/chapterID): <= 2 queries for 4 keys
	tracer.Reset()
	attOnly, err := repo.BuildCoursewareContext(ctx, schoolID, "student", []string{r2Miss2, r2Priv, r2Hit, r2Miss1, r2Miss2}, "", "", 6000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext(attachments-only): %v", err)
	}
	if qCount := tracer.Count(); qCount > 2 {
		t.Fatalf("expected <= 2 SQL queries for attachments-only BuildCoursewareContext, got %d", qCount)
	}
	if strings.Contains(attOnly, "TEACHER_PRIVATE_CONTENT") || strings.Contains(attOnly, "SECRET_NOTE") {
		t.Fatalf("student attachments-only leaked private content or notes: %s", attOnly)
	}

	// 2) Mixed chapter-hit + chapter-missing fallback with attachment ordering:
	//    1 attachments batch + 1 school-scoped doc lookup + 1 chapter chunks batch + 1 fallback chunks batch = 4 queries total (constant!)
	tracer.Reset()
	stuOut, err := repo.BuildCoursewareContext(ctx, schoolID, "student", []string{r2Miss2, r2Priv, r2Hit, r2Miss1}, tbID, chID, 6000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext(student mixed): %v", err)
	}
	if qCount := tracer.Count(); qCount > 4 {
		t.Fatalf("expected <= 4 SQL queries for mixed BuildCoursewareContext, got %d", qCount)
	}
	if !strings.Contains(stuOut, "CHAPTER_HIT_CONTENT") || !strings.Contains(stuOut, "FALLBACK_CONTENT_1") || !strings.Contains(stuOut, "FALLBACK_CONTENT_2") {
		t.Fatalf("expected chapter-hit and fallback contents, got:\n%s", stuOut)
	}
	if strings.Contains(stuOut, "NON_CHAPTER_SHOULD_NOT_FALLBACK") {
		t.Fatalf("docHit should NOT fall back when chapter chunks exist, got:\n%s", stuOut)
	}
	if strings.Contains(stuOut, "TEACHER_PRIVATE_CONTENT") || strings.Contains(stuOut, "SECRET_NOTE") || strings.Contains(stuOut, "Notes:") {
		t.Fatalf("student BuildCoursewareContext leaked private courseware or notes:\n%s", stuOut)
	}
	idxM2 := strings.Index(stuOut, "[Document: 回退教材二.pdf]")
	idxHit := strings.Index(stuOut, "[Document: 命中章节教材.pdf]")
	idxM1 := strings.Index(stuOut, "[Document: 回退教材一.pdf]")
	if !(idxM2 >= 0 && idxHit > idxM2 && idxM1 > idxHit) {
		t.Fatalf("expected attachment order Miss2 < Hit < Miss1, got idxM2=%d idxHit=%d idxM1=%d\n%s", idxM2, idxHit, idxM1, stuOut)
	}

	// 3) Teacher sees private courseware and notes_text
	tchOut, err := repo.BuildCoursewareContext(ctx, schoolID, "teacher", []string{r2Priv, r2Hit}, tbID, chID, 6000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext(teacher): %v", err)
	}
	if !strings.Contains(tchOut, "TEACHER_PRIVATE_CONTENT") || !strings.Contains(tchOut, "Notes: TEACHER_PRIVATE_NOTE") {
		t.Fatalf("teacher BuildCoursewareContext should include private courseware and notes, got:\n%s", tchOut)
	}
}

func TestAIRepository_BuildBKTWeakPrerequisitesLine_IndexedSkipAndCycleSafe_PG(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("bkt_kg_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	studentID := "usr_s_" + suffix

	if _, err := pool.Exec(ctx,
		`INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '知识图谱测试学校', 'KG Test School')`,
		schoolID, "code_"+suffix,
	); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, '小明', 'Xiao Ming', 'student')`,
		studentID, schoolID, studentID+"@test.edu",
	); err != nil {
		t.Fatalf("insert student: %v", err)
	}

	// Clear seeded knowledge_nodes in this isolated schema so our test nodes are well within LIMIT 200
	if _, err := pool.Exec(ctx, `DELETE FROM knowledge_edges`); err != nil {
		t.Fatalf("clear knowledge_edges: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM student_knowledge_mastery`); err != nil {
		t.Fatalf("clear student_knowledge_mastery: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM knowledge_nodes`); err != nil {
		t.Fatalf("clear knowledge_nodes: %v", err)
	}

	nodes := []struct {
		id     string
		nameZh string
		nameEn string
		pKnow  float64
	}{
		{"kn_target_" + suffix, "二次函数综合", "Quadratic Synthesis", 0.80},
		{"kn_mid_" + suffix, "配方法", "Completing the Square", 0.45},
		{"kn_root_" + suffix, "因式分解", "Factorization", 0.30},
		{"kn_strong_" + suffix, "一元一次方程", "Linear Equations", 0.90},
		{"kn_cyc_target_" + suffix, "循环目标节点", "Cycle Target", 0.75},
		{"kn_cyc_a_" + suffix, "循环前置甲", "Cycle A", 0.35},
		{"kn_cyc_b_" + suffix, "循环前置乙", "Cycle B", 0.40},
		{"kn_other_" + suffix, "平面几何基础", "Plane Geometry", 0.20},
	}
	for _, n := range nodes {
		if _, err := pool.Exec(ctx,
			`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level)
			 VALUES ($1, 'math', '数学', 'Math', $2, $3, 'middle', 9)`,
			n.id, n.nameZh, n.nameEn,
		); err != nil {
			t.Fatalf("insert node %s: %v", n.id, err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO student_knowledge_mastery (id, school_id, student_user_id, node_id, p_know)
			 VALUES ($1, $2, $3, $4, $5)`,
			"skm_"+n.id, schoolID, studentID, n.id, n.pKnow,
		); err != nil {
			t.Fatalf("insert mastery %s: %v", n.id, err)
		}
	}

	edges := [][2]string{
		{"kn_mid_" + suffix, "kn_target_" + suffix},
		{"kn_root_" + suffix, "kn_mid_" + suffix},
		{"kn_strong_" + suffix, "kn_target_" + suffix},
		// Cycle: cyc_a -> cyc_b -> cyc_a, and cyc_b -> cyc_target
		{"kn_cyc_b_" + suffix, "kn_cyc_target_" + suffix},
		{"kn_cyc_a_" + suffix, "kn_cyc_b_" + suffix},
		{"kn_cyc_b_" + suffix, "kn_cyc_a_" + suffix},
	}
	for i, e := range edges {
		if _, err := pool.Exec(ctx,
			`INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type) VALUES ($1, $2, $3, 'prerequisite')`,
			fmt.Sprintf("ke_%s_%d", suffix, i), e[0], e[1],
		); err != nil {
			t.Fatalf("insert edge %d: %v", i, err)
		}
	}

	repo := NewAIRepository(pool)

	// 1) Empty targetIDs: MUST skip knowledge_edges completely (only 1 query total) and fall back to weak same-subject nodes
	tracer.Reset()
	fallbackLine := repo.buildBKTWeakPrerequisitesLine(ctx, studentID, "完全不匹配的开放主题", nil, "数学")
	if qCount := tracer.Count(); qCount != 1 {
		t.Fatalf("expected exactly 1 SQL query (0 knowledge_edges queries) when targetIDs is empty, got %d", qCount)
	}
	if !strings.HasPrefix(fallbackLine, "BKT 薄弱前置点: ") {
		t.Fatalf("expected fallback weak subject line, got: %q", fallbackLine)
	}

	// 2) Multi-hop DAG: exactly 2 queries (knowledge_nodes + indexed recursive knowledge_edges), finds weak ancestors < 0.60 in depth order
	tracer.Reset()
	dagLine := repo.buildBKTWeakPrerequisitesLine(ctx, studentID, "二次函数综合", nil, "数学")
	if qCount := tracer.Count(); qCount != 2 {
		t.Fatalf("expected exactly 2 SQL queries for DAG traversal, got %d", qCount)
	}
	idxMid := strings.Index(dagLine, "配方法（掌握度 45%）")
	idxRoot := strings.Index(dagLine, "因式分解（掌握度 30%）")
	if !(idxMid >= 0 && idxRoot > idxMid) {
		t.Fatalf("expected BFS order 配方法 -> 因式分解, got: %q", dagLine)
	}
	if strings.Contains(dagLine, "一元一次方程") {
		t.Fatalf("expected mastered prerequisite (>= 0.60) to be excluded, got: %q", dagLine)
	}

	// 3) Cyclic graph: safely terminates without infinite loop or duplicate labels
	tracer.Reset()
	cycLine := repo.buildBKTWeakPrerequisitesLine(ctx, studentID, "循环目标节点", nil, "数学")
	if qCount := tracer.Count(); qCount != 2 {
		t.Fatalf("expected exactly 2 SQL queries for cyclic graph traversal, got %d", qCount)
	}
	if !strings.Contains(cycLine, "循环前置乙（掌握度 40%）") || !strings.Contains(cycLine, "循环前置甲（掌握度 35%）") {
		t.Fatalf("expected both cyclic weak prerequisites, got: %q", cycLine)
	}
	if strings.Count(cycLine, "循环前置乙") != 1 || strings.Count(cycLine, "循环前置甲") != 1 {
		t.Fatalf("expected deduplicated cyclic prerequisites, got: %q", cycLine)
	}
}
