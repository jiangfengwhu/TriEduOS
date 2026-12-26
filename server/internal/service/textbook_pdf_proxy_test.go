package service

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestBuildOutlineFromChapters_DoesNotForgeSequentialPages(t *testing.T) {
	parentID := "ch_1"
	chapters := []repository.TextbookChapter{
		{ID: "ch_1", Code: "第21章", TitleZh: "一元二次方程", NodeType: "unit"},
		{ID: "ch_2", ParentID: &parentID, Code: "21.1", TitleZh: "一元二次方程", NodeType: "section"},
		{ID: "ch_3", ParentID: &parentID, Code: "21.2", TitleZh: "解一元二次方程", NodeType: "section"},
	}

	outline := buildOutlineFromChapters(chapters)
	if outline == nil {
		t.Fatalf("expected non-nil empty slice, got nil")
	}
	for _, item := range outline {
		if item.PageNumber > 0 {
			t.Fatalf("expected no forged positive page numbers, got item %+v", item)
		}
	}
	if len(outline) != 0 {
		t.Fatalf("expected empty outline when chapters have no real page mapping, got %d items", len(outline))
	}
}

func TestGetPDFHTTPClient_UsesTransportStageTimeoutsWithoutWholeBodyTimeout(t *testing.T) {
	svc := NewTextbookService(nil, nil, nil)
	client := svc.getPDFHTTPClient()
	if client == nil {
		t.Fatal("expected non-nil PDF HTTP client")
	}
	if client.Timeout != 0 {
		t.Fatalf("expected Client.Timeout == 0 to avoid truncating large PDF streams, got %v", client.Timeout)
	}
	tr, ok := client.Transport.(*http.Transport)
	if !ok || tr == nil {
		t.Fatalf("expected *http.Transport, got %T", client.Transport)
	}
	if tr.ResponseHeaderTimeout <= 0 {
		t.Fatalf("expected positive ResponseHeaderTimeout, got %v", tr.ResponseHeaderTimeout)
	}
	if tr.TLSHandshakeTimeout <= 0 {
		t.Fatalf("expected positive TLSHandshakeTimeout, got %v", tr.TLSHandshakeTimeout)
	}
	if tr.DialContext == nil {
		t.Fatal("expected custom DialContext with dial timeout")
	}
}

func TestNewPDFProxyHTTPClient_AllowsSlowStreamingBodyBeyondHeaderTimeout(t *testing.T) {
	// Configure a short ResponseHeaderTimeout (80ms) while streaming the body over ~220ms.
	// A whole-body http.Client.Timeout of 80ms would abort mid-stream, whereas transport-stage
	// timeouts must allow the already-started PDF stream to finish completely.
	headerTimeout := 80 * time.Millisecond
	client := newPDFProxyHTTPClient(2*time.Second, 2*time.Second, headerTimeout)

	chunks := [][]byte{
		[]byte("%PDF-1.7\n"),
		bytes.Repeat([]byte("A"), 4096),
		bytes.Repeat([]byte("B"), 4096),
		bytes.Repeat([]byte("C"), 4096),
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		if flusher != nil {
			flusher.Flush()
		}
		for _, chunk := range chunks {
			time.Sleep(55 * time.Millisecond)
			_, _ = w.Write(chunk)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer srv.Close()

	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatalf("expected slow-body stream to succeed, got error: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("expected full body read without mid-stream timeout, got error: %v", err)
	}
	if err := validatePDFMagic(body); err != nil {
		t.Fatalf("expected valid PDF magic header, got error: %v", err)
	}
	expectedLen := len(chunks[0]) + len(chunks[1]) + len(chunks[2]) + len(chunks[3])
	if len(body) != expectedLen {
		t.Fatalf("expected %d bytes, got %d", expectedLen, len(body))
	}
}

func TestNewPDFProxyHTTPClient_EnforcesResponseHeaderTimeout(t *testing.T) {
	client := newPDFProxyHTTPClient(2*time.Second, 2*time.Second, 60*time.Millisecond)
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(300 * time.Millisecond):
		case <-done:
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer func() {
		close(done)
		srv.Close()
	}()

	_, err := client.Get(srv.URL)
	if err == nil {
		t.Fatal("expected ResponseHeaderTimeout error when upstream stalls before headers")
	}
}

func TestPDFProxySecurityGuardrails(t *testing.T) {
	if _, err := buildControlledGDriveURL(defaultGDriveDownloadBase, "../etc/passwd"); err == nil {
		t.Fatal("expected invalid file ID to be rejected")
	}
	u, err := buildControlledGDriveURL(defaultGDriveDownloadBase, "1AbCdEfGhIjKlMnOpQrStUvWxYz")
	if err != nil {
		t.Fatalf("expected valid file ID to succeed, got %v", err)
	}
	if !bytes.Contains([]byte(u), []byte("export=download")) {
		t.Fatalf("expected controlled gdrive URL to include export=download, got %s", u)
	}
	if err := validatePDFMagic([]byte("<html>not a pdf</html>")); err == nil {
		t.Fatal("expected HTML payload to fail validatePDFMagic")
	}
	if err := validatePDFMagic([]byte("%PDF-1.7\n")); err != nil {
		t.Fatalf("expected valid PDF header to pass validatePDFMagic, got %v", err)
	}
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestTextbookPDFWarmupPropagatesRequestIDToWarnLogs(t *testing.T) {
	prevLogger := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prevLogger) })

	logBuf := &lockedBuffer{}
	observability.InitLogger("production", "warn", logBuf)

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	svc := NewTextbookService(nil, nil, store)
	svc.SetPDFProxyForTest(srv.URL, srv.Client())

	ctx := observability.WithRequestID(context.Background(), "req-pdf-warmup-log-001")
	svc.triggerTextbookPDFWarmup(ctx, "tb_warmup_1", "builtin-textbooks/tb_warmup_1.pdf", srv.URL, "tb_warmup_1.pdf")

	deadline := time.Now().Add(3 * time.Second)
	var line string
	for time.Now().Before(deadline) {
		if out := strings.TrimSpace(logBuf.String()); strings.Contains(out, "textbook_pdf_warmup_bad_status") {
			line = out
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if line == "" {
		t.Fatalf("timed out waiting for textbook_pdf_warmup_bad_status log, got: %s", logBuf.String())
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON log line: %v (raw=%s)", err, line)
	}
	if parsed["request_id"] != "req-pdf-warmup-log-001" || parsed["trace_id"] != "req-pdf-warmup-log-001" {
		t.Fatalf("expected request_id/trace_id propagated in warmup warn log, got %+v", parsed)
	}
}

func TestBuildOutlineFromChapters_UsesRealStartPagesWhenPresent(t *testing.T) {
	p5 := 5
	p10 := 10
	p31 := 31
	parentID := "ch_u21"
	chapters := []repository.TextbookChapter{
		{ID: "ch_u21", Code: "第21章", TitleZh: "一元二次方程", NodeType: "unit", StartPage: &p5},
		{ID: "ch_u21_s1", ParentID: &parentID, Code: "21.2", TitleZh: "解一元二次方程", NodeType: "section", StartPage: &p10},
		{ID: "ch_u22", Code: "第22章", TitleZh: "二次函数", NodeType: "unit", StartPage: &p31},
		{ID: "ch_unmapped", Code: "附录", TitleZh: "未映射页码", NodeType: "unit", StartPage: nil},
	}

	outline := buildOutlineFromChapters(chapters)
	if len(outline) != 3 {
		t.Fatalf("expected 3 real-page outline items, got %d: %+v", len(outline), outline)
	}
	if outline[0].PageNumber != 5 || outline[0].Level != 0 {
		t.Fatalf("unexpected outline[0]: %+v", outline[0])
	}
	if outline[1].PageNumber != 10 || outline[1].Level != 1 {
		t.Fatalf("unexpected outline[1]: %+v", outline[1])
	}
	if outline[2].PageNumber != 31 || outline[2].Level != 0 {
		t.Fatalf("unexpected outline[2]: %+v", outline[2])
	}
}

func TestDomesticMirrorPDFResolutionAndGuardrails(t *testing.T) {
	svc := NewTextbookService(nil, nil, nil)
	svc.SetPDFMirrorForTest("https://oss.example.cn/trieduos/textbooks", nil)

	// 1. gdrive textbook automatically uses domestic mirror when configured
	u, err := svc.resolveUpstreamPDFURL(&repository.TextbookPDFSource{
		ID:            "tb_pep_g9_math_1",
		PDFSourceType: "gdrive",
		PDFSourceID:   "1dX5P7Vj58HNR6B6ik7ipRFzMQ8eb9uef",
	})
	if err != nil {
		t.Fatalf("expected domestic mirror URL for gdrive source, got error: %v", err)
	}
	if u != "https://oss.example.cn/trieduos/textbooks/tb_pep_g9_math_1.pdf" {
		t.Fatalf("unexpected mirror URL: %s", u)
	}

	// 2. oss source type uses configured mirror + safe object path
	u2, err := svc.resolveUpstreamPDFURL(&repository.TextbookPDFSource{
		ID:            "tb_pep_g9_physics_all",
		PDFSourceType: "oss",
		PDFSourceID:   "pep/g9/physics.pdf",
	})
	if err != nil {
		t.Fatalf("expected oss mirror URL, got error: %v", err)
	}
	if u2 != "https://oss.example.cn/trieduos/textbooks/pep/g9/physics.pdf" {
		t.Fatalf("unexpected oss URL: %s", u2)
	}

	// 3. Path traversal in oss source ID must be rejected
	if _, err := svc.resolveUpstreamPDFURL(&repository.TextbookPDFSource{
		ID:            "tb_bad",
		PDFSourceType: "oss",
		PDFSourceID:   "../../etc/passwd",
	}); err == nil {
		t.Fatalf("expected path traversal in oss source ID to be rejected")
	}
}

func TestIndexBuiltinTextbookAndChapterRAG_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 builtin textbook RAG test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, "../../migrations"); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	var schoolID, uploaderID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users LIMIT 1`).Scan(&uploaderID, &schoolID); err != nil {
		t.Fatalf("load demo user/school: %v", err)
	}

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	// Build a synthetic 2-page PDF aligned with Grade 9 math chapter 21 (pages 1-2) and chapter 22 (pages 3+)
	pdfBytes := buildTestPDF([]struct {
		text       string
		compressed bool
		rawStream  []byte
	}{
		{text: "Chapter 21 Quadratic Equation discriminant formula ax^2 + bx + c = 0 root analysis"},
		{text: "Chapter 22 Quadratic Function vertex form parabola axis of symmetry maximum minimum"},
	})

	tbID := "tb_pep_g9_math_1"
	docID := "doc_test_rag_g9_math"
	r2Key := "builtin-textbooks/" + tbID + ".pdf"
	if _, err := store.Put(ctx, r2Key, pdfBytes, "application/pdf", "g9_math.pdf"); err != nil {
		t.Fatalf("store.Put: %v", err)
	}

	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, 'g9_math.pdf', 'application/pdf', $6, 'textbook', 'ready', 0, 0, '[]', '[]', '', 0, NOW(), NOW())
		 ON CONFLICT (school_id, r2_key) DO UPDATE SET page_count = 0, word_count = 0, textbook_id = EXCLUDED.textbook_id
		 RETURNING id`,
		docID, schoolID, uploaderID, tbID, r2Key, len(pdfBytes),
	)
	if err != nil {
		t.Fatalf("insert test textbook_documents: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM textbook_documents WHERE school_id = $1 AND r2_key = $2`, schoolID, r2Key).Scan(&docID); err != nil {
		t.Fatalf("resolve docID: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_documents WHERE id = $1`, docID)
	}()

	tbSvc := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), store)
	if err := tbSvc.IndexBuiltinTextbookDocument(ctx, docID, tbID, schoolID); err != nil {
		t.Fatalf("IndexBuiltinTextbookDocument: %v", err)
	}

	var pageCount, wordCount int
	if err := pool.QueryRow(ctx, `SELECT page_count, word_count FROM textbook_documents WHERE id = $1`, docID).Scan(&pageCount, &wordCount); err != nil {
		t.Fatalf("query updated textbook_documents: %v", err)
	}
	if pageCount != 2 || wordCount == 0 {
		t.Fatalf("expected pageCount=2 and wordCount>0, got pageCount=%d wordCount=%d", pageCount, wordCount)
	}

	var chunkCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docID).Scan(&chunkCount); err != nil {
		t.Fatalf("count chunks: %v", err)
	}
	if chunkCount == 0 {
		t.Fatalf("expected indexed chunks > 0 for %s", docID)
	}

	// Verify BuildCoursewareContext retrieves chunks for this textbook & respects multi-tenant isolation
	aiRepo := repository.NewAIRepository(pool)
	excerpt, err := aiRepo.BuildCoursewareContext(ctx, schoolID, nil, tbID, "ch_pep_g9_m1_u21", 4000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext: %v", err)
	}
	if !strings.Contains(excerpt, "Quadratic") {
		t.Fatalf("expected BuildCoursewareContext to contain indexed PDF excerpt, got: %s", excerpt)
	}

	// Multi-tenant check: a private document belonging to another school must NOT leak into schoolID
	otherSchoolID := "sch_other_isolation_test"
	privateDocID := "doc_private_other_school"
	_, _ = pool.Exec(ctx,
		`INSERT INTO schools (id, name, name_en, region, school_system, is_demo)
		 VALUES ($1, 'Other School', 'Other School', 'BJ', '6-3', false) ON CONFLICT (id) DO NOTHING`,
		otherSchoolID,
	)
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, 'private-courseware/secret.pdf', 'secret.pdf', 'application/pdf', 128, 'courseware', 'ready', 1, 0, '[]', '[]', '', 5, NOW(), NOW())
		 ON CONFLICT (id) DO NOTHING`,
		privateDocID, otherSchoolID, uploaderID, tbID,
	)
	if err != nil {
		t.Fatalf("insert other school private doc: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO textbook_document_chunks (id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at)
		 VALUES ('chk_private_secret_1', $1, 0, 1, 'ch_pep_g9_m1_u21', 'Secret Heading', 'TOP_SECRET_OTHER_SCHOOL_CONTENT_DO_NOT_LEAK', '', 0, NOW())
		 ON CONFLICT (id) DO NOTHING`,
		privateDocID,
	)
	if err != nil {
		t.Fatalf("insert other school private chunk: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, privateDocID)
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_documents WHERE id = $1`, privateDocID)
		_, _ = pool.Exec(ctx, `DELETE FROM schools WHERE id = $1`, otherSchoolID)
	}()

	isolatedExcerpt, err := aiRepo.BuildCoursewareContext(ctx, schoolID, nil, tbID, "ch_pep_g9_m1_u21", 4000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext isolation check: %v", err)
	}
	if strings.Contains(isolatedExcerpt, "TOP_SECRET_OTHER_SCHOOL_CONTENT_DO_NOT_LEAK") {
		t.Fatalf("multi-tenant isolation violation: other school private chunk leaked into school %s", schoolID)
	}
}


