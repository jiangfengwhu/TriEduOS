package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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
	excerpt, err := aiRepo.BuildCoursewareContext(ctx, schoolID, "teacher", nil, tbID, "ch_pep_g9_m1_u21", 4000)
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

	isolatedExcerpt, err := aiRepo.BuildCoursewareContext(ctx, schoolID, "teacher", nil, tbID, "ch_pep_g9_m1_u21", 4000)
	if err != nil {
		t.Fatalf("BuildCoursewareContext isolation check: %v", err)
	}
	if strings.Contains(isolatedExcerpt, "TOP_SECRET_OTHER_SCHOOL_CONTENT_DO_NOT_LEAK") {
		t.Fatalf("multi-tenant isolation violation: other school private chunk leaked into school %s", schoolID)
	}
}

type stubPDFSourceFinder struct {
	src *repository.TextbookPDFSource
	err error
}

func (f *stubPDFSourceFinder) GetTextbookPDFSource(_ context.Context, _ string) (*repository.TextbookPDFSource, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.src, nil
}

func newTestPDFProxyService(src *repository.TextbookPDFSource, mirrorBaseURL, gdriveBaseURL string, client *http.Client, store storage.Store) *TextbookService {
	svc := NewTextbookService(nil, nil, store)
	svc.pdfSourceFinder = &stubPDFSourceFinder{src: src}
	svc.SetPDFMirrorForTest(mirrorBaseURL, client)
	svc.SetPDFProxyForTest(gdriveBaseURL, client)
	return svc
}

func TestServeTextbookPDF_MirrorSuccessDoesNotCallGDrive(t *testing.T) {
	t.Parallel()

	pdfBytes := []byte("%PDF-1.7\n%mirror-payload-content\n%%EOF\n")
	var mirrorHits, gdriveHits atomic.Int32

	mirrorSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mirrorHits.Add(1)
		if r.URL.Path != "/textbooks/tb_math_8a.pdf" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pdfBytes)
	}))
	defer mirrorSrv.Close()

	gdriveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gdriveHits.Add(1)
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("%PDF-1.7\n%gdrive-should-not-be-called\n"))
	}))
	defer gdriveSrv.Close()

	src := &repository.TextbookPDFSource{
		ID:            "tb_math_8a",
		PDFSourceType: "gdrive",
		PDFSourceID:   "1AbCdEfGhIjKlMnOpQrStUvWxYz",
		PDFFilename:   "人教版八年级数学上册.pdf",
	}
	svc := newTestPDFProxyService(src, mirrorSrv.URL+"/textbooks", gdriveSrv.URL+"/download", mirrorSrv.Client(), nil)

	req := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_math_8a/pdf", nil)
	rec := httptest.NewRecorder()
	if err := svc.ServeTextbookPDFForSchool(context.Background(), rec, req, "sch_test", src.ID); err != nil {
		t.Fatalf("ServeTextbookPDFForSchool returned unexpected error: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !bytes.Equal(rec.Body.Bytes(), pdfBytes) {
		t.Fatalf("body mismatch: got %q, want %q", rec.Body.String(), string(pdfBytes))
	}
	if mirrorHits.Load() != 1 {
		t.Errorf("mirrorHits = %d, want 1", mirrorHits.Load())
	}
	if gdriveHits.Load() != 0 {
		t.Errorf("gdriveHits = %d, want 0", gdriveHits.Load())
	}
}

func TestServeTextbookPDF_MirrorFallbacksToGDrive(t *testing.T) {
	t.Parallel()

	gdrivePDF := []byte("%PDF-1.7\n%gdrive-fallback-pdf-stream-bytes-0123456789\n%%EOF\n")

	cases := []struct {
		name          string
		setupMirror   func(t *testing.T) (baseURL string, cleanup func(), hits *atomic.Int32)
		rangeHeader   string
		wantStatus    int
		wantBody      []byte
		wantMinMirror int32
	}{
		{
			name: "mirror_404_falls_back_to_gdrive_200",
			setupMirror: func(t *testing.T) (string, func(), *atomic.Int32) {
				hits := &atomic.Int32{}
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					hits.Add(1)
					http.NotFound(w, r)
				}))
				return srv.URL + "/textbooks", srv.Close, hits
			},
			wantStatus:    http.StatusOK,
			wantBody:      gdrivePDF,
			wantMinMirror: 1,
		},
		{
			name: "mirror_500_falls_back_to_gdrive_200",
			setupMirror: func(t *testing.T) (string, func(), *atomic.Int32) {
				hits := &atomic.Int32{}
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					hits.Add(1)
					http.Error(w, "upstream error", http.StatusInternalServerError)
				}))
				return srv.URL + "/textbooks", srv.Close, hits
			},
			wantStatus:    http.StatusOK,
			wantBody:      gdrivePDF,
			wantMinMirror: 1,
		},
		{
			name: "mirror_html_falls_back_to_gdrive_200",
			setupMirror: func(t *testing.T) (string, func(), *atomic.Int32) {
				hits := &atomic.Int32{}
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					hits.Add(1)
					w.Header().Set("Content-Type", "text/html; charset=utf-8")
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write([]byte("<html><body>Not a PDF</body></html>"))
				}))
				return srv.URL + "/textbooks", srv.Close, hits
			},
			wantStatus:    http.StatusOK,
			wantBody:      gdrivePDF,
			wantMinMirror: 1,
		},
		{
			name: "mirror_network_error_falls_back_to_gdrive_206_range",
			setupMirror: func(t *testing.T) (string, func(), *atomic.Int32) {
				hits := &atomic.Int32{}
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					hits.Add(1)
				}))
				u := srv.URL + "/textbooks"
				// Close immediately to force connection refused network error
				srv.Close()
				return u, func() {}, hits
			},
			rangeHeader:   "bytes=0-15",
			wantStatus:    http.StatusPartialContent,
			wantBody:      gdrivePDF[:16],
			wantMinMirror: 0,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			mirrorBase, cleanupMirror, mirrorHits := tc.setupMirror(t)
			defer cleanupMirror()

			var gdriveHits atomic.Int32
			gdriveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gdriveHits.Add(1)
				if gotID := r.URL.Query().Get("id"); gotID != "1AbCdEfGhIjKlMnOpQrStUvWxYz" {
					t.Errorf("gdrive query id = %q, want 1AbCdEfGhIjKlMnOpQrStUvWxYz", gotID)
				}
				w.Header().Set("Content-Type", "application/pdf")
				if rng := r.Header.Get("Range"); rng == "bytes=0-15" {
					w.Header().Set("Content-Range", "bytes 0-15/57")
					w.WriteHeader(http.StatusPartialContent)
					_, _ = w.Write(gdrivePDF[:16])
					return
				}
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(gdrivePDF)
			}))
			defer gdriveSrv.Close()

			src := &repository.TextbookPDFSource{
				ID:            "tb_math_8a",
				PDFSourceType: "gdrive",
				PDFSourceID:   "1AbCdEfGhIjKlMnOpQrStUvWxYz",
				PDFFilename:   "math8a.pdf",
			}
			svc := newTestPDFProxyService(src, mirrorBase, gdriveSrv.URL+"/download", gdriveSrv.Client(), nil)

			req := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_math_8a/pdf", nil)
			if tc.rangeHeader != "" {
				req.Header.Set("Range", tc.rangeHeader)
			}
			rec := httptest.NewRecorder()

			if err := svc.ServeTextbookPDFForSchool(context.Background(), rec, req, "sch_test", src.ID); err != nil {
				t.Fatalf("ServeTextbookPDFForSchool returned unexpected error: %v", err)
			}
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tc.wantStatus)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/pdf" {
				t.Errorf("Content-Type = %q, want application/pdf", ct)
			}
			if !bytes.Equal(rec.Body.Bytes(), tc.wantBody) {
				t.Errorf("body = %q, want %q", rec.Body.String(), string(tc.wantBody))
			}
			if mirrorHits.Load() < tc.wantMinMirror {
				t.Errorf("mirrorHits = %d, want >= %d", mirrorHits.Load(), tc.wantMinMirror)
			}
			if gdriveHits.Load() != 1 {
				t.Errorf("gdriveHits = %d, want 1", gdriveHits.Load())
			}
		})
	}
}

func TestServeTextbookPDF_BothMirrorAndGDriveFailReturns502(t *testing.T) {
	t.Parallel()

	mirrorSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	defer mirrorSrv.Close()

	gdriveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "<html>quota exceeded</html>")
	}))
	defer gdriveSrv.Close()

	src := &repository.TextbookPDFSource{
		ID:            "tb_math_8a",
		PDFSourceType: "gdrive",
		PDFSourceID:   "1AbCdEfGhIjKlMnOpQrStUvWxYz",
	}
	svc := newTestPDFProxyService(src, mirrorSrv.URL+"/textbooks", gdriveSrv.URL+"/download", gdriveSrv.Client(), nil)

	req := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_math_8a/pdf", nil)
	rec := httptest.NewRecorder()
	err := svc.ServeTextbookPDFForSchool(context.Background(), rec, req, "sch_test", src.ID)
	if err == nil {
		t.Fatalf("expected 502 error when both mirror and gdrive fail, got nil")
	}
	appErr, ok := err.(*apierror.AppError)
	if !ok {
		t.Fatalf("expected *apierror.AppError, got %T: %v", err, err)
	}
	if appErr.Status != http.StatusBadGateway {
		t.Errorf("status = %d, want %d", appErr.Status, http.StatusBadGateway)
	}
	if appErr.Code != "UPSTREAM_PDF_INVALID_CONTENT" {
		t.Errorf("code = %q, want UPSTREAM_PDF_INVALID_CONTENT", appErr.Code)
	}
}

func TestServeTextbookPDF_WarmupUsesFallbackGDriveURL(t *testing.T) {
	t.Parallel()

	gdrivePDF := []byte("%PDF-1.7\n%warmup-cached-from-gdrive\n%%EOF\n")

	mirrorSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	defer mirrorSrv.Close()

	gdriveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(gdrivePDF)
	}))
	defer gdriveSrv.Close()

	tmpStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	src := &repository.TextbookPDFSource{
		ID:            "tb_math_8a",
		PDFSourceType: "gdrive",
		PDFSourceID:   "1AbCdEfGhIjKlMnOpQrStUvWxYz",
		PDFFilename:   "math8a.pdf",
	}
	svc := newTestPDFProxyService(src, mirrorSrv.URL+"/textbooks", gdriveSrv.URL+"/download", gdriveSrv.Client(), tmpStore)

	req := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_math_8a/pdf", nil)
	rec := httptest.NewRecorder()
	if err := svc.ServeTextbookPDFForSchool(context.Background(), rec, req, "sch_test", src.ID); err != nil {
		t.Fatalf("ServeTextbookPDFForSchool failed: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}

	cacheKey, err := storage.BuildBuiltinTextbookKey(src.ID)
	if err != nil {
		t.Fatalf("BuildBuiltinTextbookKey: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	var cached *storage.ObjectData
	for time.Now().Before(deadline) {
		obj, getErr := tmpStore.Get(context.Background(), cacheKey)
		if getErr == nil && obj != nil && len(obj.Body) > 0 {
			cached = obj
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if cached == nil {
		t.Fatalf("expected warmup to cache PDF under %s from fallback gdrive URL", cacheKey)
	}
	if !bytes.Equal(cached.Body, gdrivePDF) {
		t.Errorf("cached PDF body mismatch: got %q, want %q", string(cached.Body), string(gdrivePDF))
	}
}

type countingTextbookStore struct {
	storage.Store
	getCalls atomic.Int32
	onGet    func()
}

func (c *countingTextbookStore) Get(ctx context.Context, key string) (*storage.ObjectData, error) {
	c.getCalls.Add(1)
	if c.onGet != nil {
		c.onGet()
	}
	return c.Store.Get(ctx, key)
}

type sqlQueryTracer struct {
	mu      sync.Mutex
	queries []string
}

func (tr *sqlQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	tr.queries = append(tr.queries, data.SQL)
	tr.mu.Unlock()
	return ctx
}

func (tr *sqlQueryTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (tr *sqlQueryTracer) Reset() {
	tr.mu.Lock()
	tr.queries = nil
	tr.mu.Unlock()
}

func (tr *sqlQueryTracer) Snapshot() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.queries))
	copy(out, tr.queries)
	return out
}

func TestBuiltinTextbookSingleParseSharing_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 single-parse sharing test")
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

	var uploaderID string
	if err := pool.QueryRow(ctx, `SELECT id FROM users LIMIT 1`).Scan(&uploaderID); err != nil {
		t.Fatalf("load demo user: %v", err)
	}

	tbID := "tb_pep_g9_math_1"
	r2Key := "builtin-textbooks/" + tbID + ".pdf"
	schools := []string{"sch_share_perf_1", "sch_share_perf_2", "sch_share_perf_3"}
	docIDs := []string{"doc_share_perf_1", "doc_share_perf_2", "doc_share_perf_3"}

	for i, schID := range schools {
		if _, err := pool.Exec(ctx,
			`INSERT INTO schools (id, name, name_en, code)
			 VALUES ($1, $2, $2, $3) ON CONFLICT (id) DO NOTHING`,
			schID, fmt.Sprintf("Share Perf School %d", i+1), fmt.Sprintf("SPF%d", i+1),
		); err != nil {
			t.Fatalf("seed school %s: %v", schID, err)
		}
	}
	defer func() {
		for _, docID := range docIDs {
			_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docID)
			_, _ = pool.Exec(ctx, `DELETE FROM textbook_documents WHERE id = $1`, docID)
		}
		for _, schID := range schools {
			_, _ = pool.Exec(ctx, `DELETE FROM schools WHERE id = $1`, schID)
		}
	}()

	pdfBytes := buildTestPDF([]struct {
		text       string
		compressed bool
		rawStream  []byte
	}{
		{text: "第21章 一元二次方程 概念与解法 配方法与求根公式"},
		{text: "第22章 二次函数 抛物线顶点坐标与对称轴性质"},
	})

	baseStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	if _, err := baseStore.Put(ctx, r2Key, pdfBytes, "application/pdf", "g9_math.pdf"); err != nil {
		t.Fatalf("store.Put: %v", err)
	}

	resetDocs := func() {
		for i, docID := range docIDs {
			_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docID)
			_, err := pool.Exec(ctx,
				`INSERT INTO textbook_documents (
				   id, school_id, uploader_user_id, textbook_id, r2_key, filename, mime_type, file_size,
				   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
				   summary_text, word_count, created_at, updated_at
				 ) VALUES ($1, $2, $3, $4, $5, 'g9_math.pdf', 'application/pdf', $6, 'textbook', 'pending', 0, 0, '[]', '[]', '', 0, NOW(), NOW())
				 ON CONFLICT (school_id, r2_key) DO UPDATE SET
				   id = EXCLUDED.id, word_count = 0, page_count = 0, parse_status = 'pending', deleted_at = NULL`,
				docID, schools[i], uploaderID, tbID, r2Key, len(pdfBytes),
			)
			if err != nil {
				t.Fatalf("seed doc %s: %v", docID, err)
			}
		}
	}

	verifyAllIndexed := func(phase string) {
		for _, docID := range docIDs {
			var wordCount int
			var parseStatus string
			if err := pool.QueryRow(ctx, `SELECT word_count, parse_status FROM textbook_documents WHERE id = $1`, docID).Scan(&wordCount, &parseStatus); err != nil {
				t.Fatalf("[%s] query doc %s: %v", phase, docID, err)
			}
			if wordCount <= 0 || parseStatus != "ready" {
				t.Fatalf("[%s] expected doc %s indexed (wordCount>0, status=ready), got wordCount=%d status=%q", phase, docID, wordCount, parseStatus)
			}
			var chunkCount int
			if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docID).Scan(&chunkCount); err != nil {
				t.Fatalf("[%s] count chunks for %s: %v", phase, docID, err)
			}
			if chunkCount == 0 {
				t.Fatalf("[%s] expected chunks > 0 for %s", phase, docID)
			}
		}
	}

	// 1. indexExistingBuiltinDocuments should read & extract PDF exactly once for all 3 schools.
	resetDocs()
	store1 := &countingTextbookStore{Store: baseStore}
	var extractCalls1 atomic.Int32
	svc1 := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), store1)
	svc1.extractPDFTextPagesFn = func(data []byte, maxPages int) PDFExtractionResult {
		extractCalls1.Add(1)
		return ExtractPDFTextPages(data, maxPages)
	}
	svc1.indexExistingBuiltinDocuments(ctx, tbID, r2Key)

	if got := store1.getCalls.Load(); got != 1 {
		t.Fatalf("indexExistingBuiltinDocuments: expected store.Get called 1 time, got %d", got)
	}
	if got := extractCalls1.Load(); got != 1 {
		t.Fatalf("indexExistingBuiltinDocuments: expected ExtractPDFTextPages called 1 time, got %d", got)
	}
	verifyAllIndexed("indexExistingBuiltinDocuments")

	// 2. Concurrent triggerBuiltinTextbookIndex across 3 schools should deduplicate by textbookID
	// and still read & extract PDF exactly once while indexing all 3 documents.
	resetDocs()
	storeStarted := make(chan struct{})
	releaseStore := make(chan struct{})
	var closeOnce sync.Once
	store2 := &countingTextbookStore{
		Store: baseStore,
		onGet: func() {
			closeOnce.Do(func() { close(storeStarted) })
			<-releaseStore
		},
	}
	var extractCalls2 atomic.Int32
	svc2 := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), store2)
	svc2.extractPDFTextPagesFn = func(data []byte, maxPages int) PDFExtractionResult {
		extractCalls2.Add(1)
		return ExtractPDFTextPages(data, maxPages)
	}

	svc2.triggerBuiltinTextbookIndex(ctx, docIDs[0], tbID, schools[0])
	<-storeStarted
	svc2.triggerBuiltinTextbookIndex(ctx, docIDs[1], tbID, schools[1])
	svc2.triggerBuiltinTextbookIndex(ctx, docIDs[2], tbID, schools[2])
	close(releaseStore)

	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var indexedCount int
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_documents WHERE id = ANY($1) AND word_count > 0`, docIDs).Scan(&indexedCount)
		if indexedCount == len(docIDs) {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	if got := store2.getCalls.Load(); got != 1 {
		t.Fatalf("concurrent triggerBuiltinTextbookIndex: expected store.Get called 1 time, got %d", got)
	}
	if got := extractCalls2.Load(); got != 1 {
		t.Fatalf("concurrent triggerBuiltinTextbookIndex: expected ExtractPDFTextPages called 1 time, got %d", got)
	}
	verifyAllIndexed("concurrent triggerBuiltinTextbookIndex")
}

func TestBulkWriteQueryCount_BuiltinAndBYOD_PG16(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 bulk write query count test")
	}
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("parse pgx config: %v", err)
	}
	tracer := &sqlQueryTracer{}
	cfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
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

	baseStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	cStore := &countingTextbookStore{Store: baseStore}
	svc := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), cStore)

	// 1. Builtin textbook with 300 pages -> single UNNEST batch chunk insert & at most 1 UNNEST chapter update.
	tbID := "tb_pep_g9_math_1"
	r2Key := "builtin-textbooks/" + tbID + ".pdf"
	docID := "doc_bulk_builtin_300"
	if _, err := baseStore.Put(ctx, r2Key, []byte("%PDF-1.7\n%synthetic-300p\n%%EOF\n"), "application/pdf", "g9_math.pdf"); err != nil {
		t.Fatalf("store.Put: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, textbook_id, r2_key, filename, mime_type, file_size,
		   source_type, parse_status, page_count, is_scanned, scanned_pages_json, outline_json,
		   summary_text, word_count, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, 'g9_math.pdf', 'application/pdf', 1024, 'textbook', 'ready', 0, 0, '[]', '[]', '', 0, NOW(), NOW())
		 ON CONFLICT (school_id, r2_key) DO UPDATE SET page_count = 0, word_count = 0, deleted_at = NULL`,
		docID, schoolID, uploaderID, tbID, r2Key,
	); err != nil {
		t.Fatalf("seed builtin doc: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id FROM textbook_documents WHERE school_id = $1 AND r2_key = $2`, schoolID, r2Key).Scan(&docID); err != nil {
		t.Fatalf("resolve builtin docID: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_documents WHERE id = $1`, docID)
	}()

	pages300 := make([]PDFExtractedPage, 300)
	for i := range pages300 {
		pages300[i] = PDFExtractedPage{
			PageNumber: i + 1,
			Text:       fmt.Sprintf("第 %d 页 数学教材正文内容，包含核心概念与例题解析。", i+1),
		}
	}
	// Put headings on new page numbers so AlignChaptersWithPDFPages produces chapter page updates.
	pages300[11].Text = "第21章 一元二次方程 概念与解法例题"
	pages300[51].Text = "第22章 二次函数 抛物线顶点坐标与性质"
	// Save & restore chapter start_page/end_page after test.
	var origU21SP, origU21EP, origU22SP, origU22EP *int
	_ = pool.QueryRow(ctx, `SELECT start_page, end_page FROM textbook_chapters WHERE id = 'ch_pep_g9_m1_u21'`).Scan(&origU21SP, &origU21EP)
	_ = pool.QueryRow(ctx, `SELECT start_page, end_page FROM textbook_chapters WHERE id = 'ch_pep_g9_m1_u22'`).Scan(&origU22SP, &origU22EP)
	defer func() {
		_, _ = pool.Exec(ctx, `UPDATE textbook_chapters SET start_page = $1, end_page = $2 WHERE id = 'ch_pep_g9_m1_u21'`, origU21SP, origU21EP)
		_, _ = pool.Exec(ctx, `UPDATE textbook_chapters SET start_page = $1, end_page = $2 WHERE id = 'ch_pep_g9_m1_u22'`, origU22SP, origU22EP)
	}()
	svc.extractPDFTextPagesFn = func(_ []byte, _ int) PDFExtractionResult {
		return PDFExtractionResult{
			PageCount: 300,
			Pages:     pages300,
			WordCount: 6000,
		}
	}

	tracer.Reset()
	if err := svc.IndexBuiltinTextbookDocument(ctx, docID, tbID, schoolID); err != nil {
		t.Fatalf("IndexBuiltinTextbookDocument(300p): %v", err)
	}
	var builtinChunkInserts, builtinChapterUpdates int
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "INSERT INTO textbook_document_chunks") {
			builtinChunkInserts++
			if !strings.Contains(q, "UNNEST(") {
				t.Fatalf("expected UNNEST batch INSERT for textbook_document_chunks, got: %s", q)
			}
		}
		if strings.Contains(q, "UPDATE textbook_chapters") {
			builtinChapterUpdates++
			if !strings.Contains(q, "UNNEST(") {
				t.Fatalf("expected UNNEST batch UPDATE for textbook_chapters, got: %s", q)
			}
		}
	}
	if builtinChunkInserts != 1 {
		t.Fatalf("expected 1 batched chunk INSERT for 300 pages, got %d", builtinChunkInserts)
	}
	if builtinChapterUpdates != 1 {
		t.Fatalf("expected 1 batched chapter UPDATE via UNNEST, got %d", builtinChapterUpdates)
	}
	var persistedBuiltinChunks int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docID).Scan(&persistedBuiltinChunks); err != nil {
		t.Fatalf("count builtin chunks: %v", err)
	}
	if persistedBuiltinChunks != 300 {
		t.Fatalf("expected 300 persisted builtin chunks, got %d", persistedBuiltinChunks)
	}

	// 2. RegisterAndParseDocument (BYOD) with 300 chunks -> single UNNEST batch chunk insert.
	teacher := &auth.AuthUser{
		ID:       uploaderID,
		SchoolID: schoolID,
		Role:     "teacher",
	}
	byodKey := fmt.Sprintf("schools/%s/textbook-docs/%s/bulk_test_300.pdf", schoolID, uploaderID)
	preparsed := make([]PreparsedChunkInput, 300)
	for i := range preparsed {
		preparsed[i] = PreparsedChunkInput{
			PageNumber: i + 1,
			Heading:    fmt.Sprintf("课件第 %d 页", i+1),
			Content:    fmt.Sprintf("BYOD 课件第 %d 页正文内容，用于批量写库验证。", i+1),
		}
	}

	tracer.Reset()
	detail, err := svc.RegisterAndParseDocument(ctx, teacher, ParseDocumentInput{
		R2Key:           byodKey,
		Filename:        "bulk_test_300.pdf",
		MimeType:        "application/pdf",
		FileSize:        4096,
		SourceType:      "courseware",
		PreparsedChunks: preparsed,
		PageCount:       300,
	})
	if err != nil {
		t.Fatalf("RegisterAndParseDocument(300 chunks): %v", err)
	}
	docItem, ok := detail["document"].(*repository.TextbookDocumentItem)
	if !ok || docItem == nil {
		t.Fatalf("unexpected document payload: %#v", detail["document"])
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docItem.ID)
		_, _ = pool.Exec(ctx, `DELETE FROM textbook_documents WHERE id = $1`, docItem.ID)
	}()

	var byodChunkInserts int
	for _, q := range tracer.Snapshot() {
		if strings.Contains(q, "INSERT INTO textbook_document_chunks") {
			byodChunkInserts++
			if !strings.Contains(q, "UNNEST(") {
				t.Fatalf("expected UNNEST batch INSERT for BYOD chunks, got: %s", q)
			}
		}
	}
	if byodChunkInserts != 1 {
		t.Fatalf("expected 1 batched chunk INSERT for 300 BYOD chunks, got %d", byodChunkInserts)
	}
	var persistedBYODChunks int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docItem.ID).Scan(&persistedBYODChunks); err != nil {
		t.Fatalf("count BYOD chunks: %v", err)
	}
	if persistedBYODChunks != 300 {
		t.Fatalf("expected 300 persisted BYOD chunks, got %d", persistedBYODChunks)
	}

	// 3. Unauthorized overwrite attempt by another teacher must fail fast before store.Get.
	cStore.getCalls.Store(0)
	otherTeacher := &auth.AuthUser{
		ID:       "usr_other_teacher_for_precheck",
		SchoolID: schoolID,
		Role:     "teacher",
	}
	_, err = svc.RegisterAndParseDocument(ctx, otherTeacher, ParseDocumentInput{
		R2Key:      byodKey,
		Filename:   "bulk_test_300.pdf",
		MimeType:   "application/pdf",
		SourceType: "courseware",
	})
	if err == nil {
		t.Fatalf("expected FORBIDDEN when another teacher attempts to overwrite existing BYOD document")
	}
	if cStore.getCalls.Load() != 0 {
		t.Fatalf("expected store.Get not to be called when pre-check rejects overwrite, got %d calls", cStore.getCalls.Load())
	}
}
