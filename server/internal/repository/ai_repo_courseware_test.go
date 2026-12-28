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

func TestIsStudentCoursewareRole(t *testing.T) {
	if !isStudentCoursewareRole("student") {
		t.Fatalf("expected student role to be treated as student")
	}
	if !isStudentCoursewareRole("  STUDENT ") {
		t.Fatalf("expected case-insensitive student role to be treated as student")
	}
	if !isStudentCoursewareRole("") {
		t.Fatalf("expected empty role to fail-closed as student")
	}
	for _, role := range []string{"teacher", "admin", "parent"} {
		if isStudentCoursewareRole(role) {
			t.Fatalf("expected role %q not to be treated as student", role)
		}
	}
}

func TestAppendCoursewareChunk_StudentSkipsNotesAndCountsChineseRunes(t *testing.T) {
	// 850 Chinese runes = 2550 UTF-8 bytes; previously sb.Len() >= 850 truncated around ~280 chars.
	const budget = 850
	chunk1 := strings.Repeat("数", 400)
	chunk2 := strings.Repeat("学", 380)
	chunk3 := strings.Repeat("题", 200)
	secretNotes := "TEACHER_PRIVATE_NOTES_DO_NOT_LEAK"

	var sb strings.Builder
	writtenRunes := 0
	wroteAny := false

	// Student mode: includeNotes=false
	reached := appendCoursewareChunk(&sb, &writtenRunes, "人教版数学.pdf", "第一章", 1, chunk1, secretNotes, false, &wroteAny, budget)
	if reached {
		t.Fatalf("expected 400 Chinese runes (< 850) not to reach budget, writtenRunes=%d", writtenRunes)
	}
	reached = appendCoursewareChunk(&sb, &writtenRunes, "人教版数学.pdf", "第二节", 2, chunk2, secretNotes, false, &wroteAny, budget)
	if reached {
		t.Fatalf("expected ~825 Chinese runes (< 850) not to reach budget, writtenRunes=%d", writtenRunes)
	}
	reached = appendCoursewareChunk(&sb, &writtenRunes, "人教版数学.pdf", "第三节", 3, chunk3, secretNotes, false, &wroteAny, budget)
	if !reached {
		t.Fatalf("expected > 850 Chinese runes to reach budget, writtenRunes=%d", writtenRunes)
	}

	res := sb.String()
	if strings.Contains(res, secretNotes) || strings.Contains(res, "Notes:") {
		t.Fatalf("student courseware chunk must NOT include notes_text, got: %s", res)
	}
	if utf8.RuneCountInString(res) > budget {
		res = string([]rune(res)[:budget])
	}
	if got := utf8.RuneCountInString(res); got != budget {
		t.Fatalf("expected exact %d Chinese runes after truncation, got %d", budget, got)
	}

	// Teacher mode: includeNotes=true
	var teacherSB strings.Builder
	teacherRunes := 0
	teacherWrote := false
	_ = appendCoursewareChunk(&teacherSB, &teacherRunes, "教案.pdf", "重点", 1, "正文内容", secretNotes, true, &teacherWrote, 2000)
	if !strings.Contains(teacherSB.String(), secretNotes) {
		t.Fatalf("teacher courseware chunk should preserve notes_text, got: %s", teacherSB.String())
	}
}

func TestAIRepository_CoursewareContextRoleIsolationAndRuneBudget(t *testing.T) {
	dbURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL courseware isolation test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("rag_role_iso_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	schoolCode := "code_" + suffix
	uploaderID := "usr_t_" + suffix
	uploaderEmail := uploaderID + "@test.local"
	regionCode := "beijing"
	tbID := "tb_" + suffix
	chID := "ch_" + suffix
	pubDocID := "doc_pub_" + suffix
	privDocID := "doc_priv_" + suffix
	delDocID := "doc_del_" + suffix
	pubR2Key := fmt.Sprintf("builtin-textbooks/pub_%s.pdf", suffix)
	privR2Key := fmt.Sprintf("schools/%s/private-slides_%s.pdf", schoolID, suffix)
	delR2Key := fmt.Sprintf("builtin-textbooks/deleted_%s.pdf", suffix)
	chkPub1 := "chk_pub_1_" + suffix
	chkPub2 := "chk_pub_2_" + suffix
	chkPriv1 := "chk_priv_1_" + suffix
	chkDel1 := "chk_del_1_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_document_chunks WHERE document_id = ANY($1)`, []string{pubDocID, privDocID, delDocID})
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_documents WHERE id = ANY($1)`, []string{pubDocID, privDocID, delDocID})
		_, _ = pool.Exec(cCtx, `DELETE FROM textbook_chapters WHERE id = $1`, chID)
		_, _ = pool.Exec(cCtx, `DELETE FROM textbooks WHERE id = $1`, tbID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = $1`, uploaderID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	_, err = pool.Exec(ctx,
		`INSERT INTO schools (id, code, name, name_en)
		 VALUES ($1, $2, 'RAG Iso School', 'RAG Iso School')`,
		schoolID, schoolCode,
	)
	if err != nil {
		t.Fatalf("insert school: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
		 VALUES ($1, $2, $3, '张老师', 'Ms Zhang', 'teacher')`,
		uploaderID, schoolID, uploaderEmail,
	)
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO curriculum_regions (
		   code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en, description_zh, description_en
		 ) VALUES (
		   $1, '北京市', 'Beijing', '6-3', '六三学制', '6-3 System', '北京地区测试课标', 'Beijing test curriculum'
		 ) ON CONFLICT (code) DO NOTHING`,
		regionCode,
	)
	if err != nil {
		t.Fatalf("insert curriculum_region: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbooks (
		   id, region_code, stage, school_system, grade_level, semester, semester_en,
		   subject_code, subject_zh, subject_en, title_zh, title_en,
		   edition_name, publisher, curriculum_standard_zh, curriculum_standard_en
		 ) VALUES (
		   $1, $2, 'middle', '6-3', 8, '上册', 'Term 1',
		   'math', '数学', 'Mathematics', '八年级数学', 'Grade 8 Math',
		   '人教版', '人民教育出版社', '2022版义务教育数学课标', '2022 Compulsory Math Standard'
		 )`,
		tbID, regionCode,
	)
	if err != nil {
		t.Fatalf("insert textbook: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_chapters (id, textbook_id, node_type, code, title_zh, title_en, sort_order)
		 VALUES ($1, $2, 'section', '1.1', '一次函数', 'Linear Functions', 1)`,
		chID, tbID,
	)
	if err != nil {
		t.Fatalf("insert chapter: %v", err)
	}

	// 1) Public textbook document (non-deleted, source_type='textbook') with > 900 Chinese runes + secret notes_text
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, '公开教材.pdf', 'application/pdf', 100, 'textbook', 'ready', 2, 0, '[]', '[]', '', 950, NOW(), NOW())`,
		pubDocID, schoolID, uploaderID, tbID, chID, pubR2Key,
	)
	if err != nil {
		t.Fatalf("insert pub doc: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $3, 0, 1, $4, '概念', $5, 'SECRET_TEACHER_LECTURE_NOTE', 0, NOW()),
		        ($2, $3, 1, 2, $4, '例题', $6, 'SECRET_TEACHER_LECTURE_NOTE_2', 0, NOW())`,
		chkPub1, chkPub2, pubDocID, chID, strings.Repeat("甲", 450), strings.Repeat("乙", 500),
	)
	if err != nil {
		t.Fatalf("insert pub chunks: %v", err)
	}

	// 2) Private teacher courseware (source_type='courseware', higher word_count so it would rank first if unfiltered!)
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, '教师私有讲义.pdf', 'application/pdf', 200, 'courseware', 'ready', 1, 0, '[]', '[]', '', 5000, NOW(), NOW())`,
		privDocID, schoolID, uploaderID, tbID, chID, privR2Key,
	)
	if err != nil {
		t.Fatalf("insert priv doc: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $2, 0, 1, $3, '内部答案', 'PRIVATE_TEACHER_SLIDE_CONTENT', 'PRIVATE_SLIDE_NOTE', 0, NOW())`,
		chkPriv1, privDocID, chID,
	)
	if err != nil {
		t.Fatalf("insert priv chunk: %v", err)
	}

	// 3) Soft-deleted textbook document
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, chapter_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at, deleted_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, '已删除教材.pdf', 'application/pdf', 100, 'textbook', 'ready', 1, 0, '[]', '[]', '', 9999, NOW(), NOW(), NOW())`,
		delDocID, schoolID, uploaderID, tbID, chID, delR2Key,
	)
	if err != nil {
		t.Fatalf("insert deleted doc: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ($1, $2, 0, 1, $3, '废弃内容', 'SOFT_DELETED_TEXTBOOK_CONTENT', '', 0, NOW())`,
		chkDel1, delDocID, chID,
	)
	if err != nil {
		t.Fatalf("insert deleted chunk: %v", err)
	}

	repo := NewAIRepository(pool)

	// Student BuildCoursewareContext: only public non-deleted textbook, no notes_text, 850 Chinese runes
	stuCtx, err := repo.BuildCoursewareContext(ctx, schoolID, "student", []string{privR2Key}, tbID, chID, 850)
	if err != nil {
		t.Fatalf("BuildCoursewareContext(student): %v", err)
	}
	if strings.Contains(stuCtx, "PRIVATE_TEACHER_SLIDE_CONTENT") || strings.Contains(stuCtx, "SECRET_TEACHER_LECTURE_NOTE") || strings.Contains(stuCtx, "SOFT_DELETED_TEXTBOOK_CONTENT") {
		t.Fatalf("student BuildCoursewareContext leaked restricted content: %s", stuCtx)
	}
	if !strings.Contains(stuCtx, "甲") || !strings.Contains(stuCtx, "乙") {
		t.Fatalf("student BuildCoursewareContext should span both chunks up to 850 Chinese runes, got len=%d runes", utf8.RuneCountInString(stuCtx))
	}
	if got := utf8.RuneCountInString(stuCtx); got != 850 {
		t.Fatalf("expected student BuildCoursewareContext to truncate at 850 runes, got %d", got)
	}

	// Teacher BuildCoursewareContext: may access private courseware and notes_text
	tchCtx, err := repo.BuildCoursewareContext(ctx, schoolID, "teacher", nil, tbID, chID, 4000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext(teacher): %v", err)
	}
	if !strings.Contains(tchCtx, "PRIVATE_TEACHER_SLIDE_CONTENT") || !strings.Contains(tchCtx, "PRIVATE_SLIDE_NOTE") {
		t.Fatalf("teacher BuildCoursewareContext should include private courseware and notes, got: %s", tchCtx)
	}
	if strings.Contains(tchCtx, "SOFT_DELETED_TEXTBOOK_CONTENT") {
		t.Fatalf("teacher BuildCoursewareContext must not include soft-deleted docs")
	}

	// Student buildDocumentExcerptByIDs: rejects private courseware & soft-deleted docs
	byIDs := repo.buildDocumentExcerptByIDs(ctx, schoolID, "student", []string{privDocID, delDocID, pubDocID}, chID, 850)
	if strings.Contains(byIDs, "PRIVATE_TEACHER_SLIDE_CONTENT") || strings.Contains(byIDs, "SOFT_DELETED_TEXTBOOK_CONTENT") || strings.Contains(byIDs, "SECRET_TEACHER_LECTURE_NOTE") {
		t.Fatalf("student buildDocumentExcerptByIDs leaked restricted content: %s", byIDs)
	}
	if !strings.Contains(byIDs, "公开教材.pdf") {
		t.Fatalf("expected student buildDocumentExcerptByIDs to include public textbook, got: %s", byIDs)
	}
}
