package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestPEPGrade9Textbooks_PDFProxy_Cache_SSRF_And_MultiTenantReader(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PEP Grade 9 textbook integration test")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_pep_g9_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema failed: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(isolated) failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	// Build a deterministic fake PDF payload (> 256 bytes) for Range 206 testing.
	fakePDF := append([]byte("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"), bytes.Repeat([]byte("TriEduOS-PEP-G9-PDF-CONTENT-"), 32)...)

	var upstreamHits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		if r.URL.Query().Get("export") != "download" || r.URL.Query().Get("confirm") != "t" {
			http.Error(w, "missing export/confirm query", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		http.ServeContent(w, r, "textbook.pdf", time.Unix(1700000000, 0), bytes.NewReader(fakePDF))
	}))
	t.Cleanup(upstream.Close)

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	sessionStore := auth.NewPostgresSessionStore(pool)
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)

	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	textbookRepo := repository.NewTextbookRepository(pool)
	storageAuthRepo := repository.NewStorageAuthRepository(pool)

	authSvc := service.NewAuthService(authRepo, classRepo)
	textbookSvc := service.NewTextbookService(textbookRepo, classRepo, localStore)
	textbookSvc.SetPDFProxyForTest(upstream.URL+"/download", upstream.Client())
	storageSvc := service.NewStorageService(localStore, storageAuthRepo, classRepo)

	authHandler := NewAuthHandler(authSvc, authenticator, false, &stubMailer{configured: false, provider: "none"}, "http://127.0.0.1:8787", nil)
	textbookHandler := NewTextbookHandler(textbookSvc, authenticator, false)
	storageHandler := NewStorageHandler(storageSvc, authenticator, false)

	engine := gin.New()
	engine.Use(gin.Recovery())
	api := engine.Group("/api")
	authHandler.RegisterRoutes(api)
	textbookHandler.RegisterRoutes(api)
	storageHandler.RegisterRoutes(api)

	doReq := func(method, path string, body any, token string, headers map[string]string) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rdr = bytes.NewReader(raw)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}

	// Authenticate demo teacher, student, parent in School A (sch_triedu_01)
	demoToken := func(role string) string {
		rec := doReq(http.MethodPost, "/api/auth/demo", map[string]any{"role": role}, "", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("demo login %s failed: %d %s", role, rec.Code, rec.Body.String())
		}
		var out struct {
			Token string `json:"token"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.Token == "" {
			t.Fatalf("empty token for demo %s", role)
		}
		return out.Token
	}

	teacherToken := demoToken("teacher")
	studentToken := demoToken("student")
	parentToken := demoToken("parent")

	// Seed a second teacher directly in DB and assign them to a distinct School B for cross-tenant isolation tests
	// (public self-registration for teachers is disabled by security policy).
	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ('sch_school_b', 'SCH_B', '第二实验中学', 'School B Academy') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatalf("insert sch_school_b failed: %v", err)
	}
	schoolBCred, err := auth.HashPassword("StrongPass123!")
	if err != nil {
		t.Fatalf("hash school B teacher password failed: %v", err)
	}
	if err := authRepo.CreateUserWithCredentials(ctx, auth.AuthUser{
		ID:              auth.NewID("usr_teacher", 8),
		SchoolID:        "sch_school_b",
		Email:           "teacher.schoolb@example.com",
		DisplayName:     "School B Teacher",
		DisplayNameEn:   "School B Teacher",
		Role:            "teacher",
		PreferredLocale: "zh-CN",
	}, auth.NewID("prf", 10), schoolBCred); err != nil {
		t.Fatalf("seed school B teacher failed: %v", err)
	}
	loginBRec := doReq(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    "teacher.schoolb@example.com",
		"password": "StrongPass123!",
	}, "", nil)
	if loginBRec.Code != http.StatusOK {
		t.Fatalf("login school B teacher failed: %d %s", loginBRec.Code, loginBRec.Body.String())
	}
	var loginBOut struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(loginBRec.Body.Bytes(), &loginBOut)
	schoolBToken := loginBOut.Token

	// 1. Verify GET /api/textbooks?region=national_pep&hasPdf=true returns all 27 textbooks
	listRec := doReq(http.MethodGet, "/api/textbooks?region=national_pep&hasPdf=true", nil, teacherToken, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list textbooks failed: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Textbooks []struct {
			ID            string `json:"id"`
			SubjectCode   string `json:"subjectCode"`
			HasPDF        bool   `json:"hasPdf"`
			PDFURL        string `json:"pdfUrl"`
			CoverAccent   string `json:"coverAccent"`
			RevisionLabel string `json:"revisionLabel"`
			PDFFilename   string `json:"pdfFilename"`
			PDFFileSize   int64  `json:"pdfFileSize"`
			ChapterCount  int    `json:"chapterCount"`
		} `json:"textbooks"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal list textbooks: %v", err)
	}
	if len(listResp.Textbooks) != 27 {
		t.Fatalf("expected 27 national_pep textbooks with hasPdf=true, got %d", len(listResp.Textbooks))
	}
	for _, tb := range listResp.Textbooks {
		if !tb.HasPDF || tb.PDFURL != "/api/textbooks/"+tb.ID+"/pdf" || tb.CoverAccent == "" || tb.RevisionLabel == "" || tb.PDFFilename == "" || tb.PDFFileSize <= 0 || tb.ChapterCount == 0 {
			t.Fatalf("incomplete textbook PDF metadata for %s: %+v", tb.ID, tb)
		}
	}

	// Verify subject filter for new subjects (e.g., art_performing -> 6 books)
	artRec := doReq(http.MethodGet, "/api/textbooks?region=national_pep&subject=art_performing", nil, teacherToken, nil)
	if artRec.Code != http.StatusOK {
		t.Fatalf("list art_performing textbooks failed: %d", artRec.Code)
	}
	var artResp struct {
		Textbooks []map[string]any `json:"textbooks"`
	}
	_ = json.Unmarshal(artRec.Body.Bytes(), &artResp)
	if len(artResp.Textbooks) != 6 {
		t.Fatalf("expected 6 art_performing textbooks, got %d", len(artResp.Textbooks))
	}

	// 2. Verify GET /api/textbooks/:id/pdf Range 206 proxy on cache miss + background cache warmup
	targetID := "tb_pep_g9_math_1"
	proxyRec := doReq(http.MethodGet, "/api/textbooks/"+targetID+"/pdf", nil, studentToken, map[string]string{
		"Range": "bytes=0-15",
	})
	if proxyRec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content from upstream proxy, got %d: %s", proxyRec.Code, proxyRec.Body.String())
	}
	if !bytes.Equal(proxyRec.Body.Bytes(), fakePDF[:16]) {
		t.Fatalf("unexpected Range 0-15 payload: got %q want %q", proxyRec.Body.Bytes(), fakePDF[:16])
	}
	if got := proxyRec.Header().Get("Content-Type"); got != "application/pdf" {
		t.Fatalf("expected Content-Type application/pdf, got %q", got)
	}
	if got := proxyRec.Header().Get("Accept-Ranges"); got != "bytes" {
		t.Fatalf("expected Accept-Ranges bytes, got %q", got)
	}
	if got := proxyRec.Header().Get("Content-Range"); !strings.HasPrefix(got, "bytes 0-15/") {
		t.Fatalf("expected Content-Range bytes 0-15/..., got %q", got)
	}
	if got := proxyRec.Header().Get("Cache-Control"); got != "private, max-age=86400" {
		t.Fatalf("expected Cache-Control private, max-age=86400, got %q", got)
	}

	// Wait for background warmup to commit builtin-textbooks/tb_pep_g9_math_1.pdf
	cacheKey := "builtin-textbooks/" + targetID + ".pdf"
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := localStore.Head(ctx, cacheKey); err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if _, err := localStore.Head(ctx, cacheKey); err != nil {
		t.Fatalf("expected background cache warmup to store %s, got err=%v", cacheKey, err)
	}

	// 3. Verify subsequent GET & HEAD hit local disk cache (0 additional upstream hits)
	hitsBeforeCacheRead := upstreamHits.Load()
	cachedRec := doReq(http.MethodGet, "/api/textbooks/"+targetID+"/pdf", nil, parentToken, map[string]string{
		"Range": "bytes=5-24",
	})
	if cachedRec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 from local cache, got %d", cachedRec.Code)
	}
	if !bytes.Equal(cachedRec.Body.Bytes(), fakePDF[5:25]) {
		t.Fatalf("unexpected cached Range 5-24 payload")
	}
	headRec := doReq(http.MethodHead, "/api/textbooks/"+targetID+"/pdf", nil, teacherToken, nil)
	if headRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on HEAD from local cache, got %d", headRec.Code)
	}
	if upstreamHits.Load() != hitsBeforeCacheRead {
		t.Fatalf("expected 0 upstream requests on local cache hit, hits went %d -> %d", hitsBeforeCacheRead, upstreamHits.Load())
	}

	// Also verify StorageService.Download allows authenticated read-only access to builtin-textbooks/<id>.pdf
	dlRec := doReq(http.MethodGet, "/api/storage/download?key="+cacheKey+"&disposition=inline", nil, studentToken, nil)
	if dlRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/storage/download for builtin textbook, got %d: %s", dlRec.Code, dlRec.Body.String())
	}

	// 4. Verify SSRF protection: invalid pdf_source_id must be rejected with 400 and 0 upstream hits
	if _, err := pool.Exec(ctx, `UPDATE textbooks SET pdf_source_id = '../../etc/passwd?x=1' WHERE id = 'tb_pep_g9_math_2'`); err != nil {
		t.Fatalf("inject malicious pdf_source_id failed: %v", err)
	}
	hitsBeforeSSRF := upstreamHits.Load()
	ssrfRec := doReq(http.MethodGet, "/api/textbooks/tb_pep_g9_math_2/pdf", nil, teacherToken, nil)
	if ssrfRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid pdf_source_id, got %d: %s", ssrfRec.Code, ssrfRec.Body.String())
	}
	if upstreamHits.Load() != hitsBeforeSSRF {
		t.Fatalf("expected 0 upstream hits when pdf_source_id is invalid")
	}

	// 5. Verify POST /api/textbooks/:id/open-reader idempotency, tri-role annotations, and cross-school isolation
	openTeacher := doReq(http.MethodPost, "/api/textbooks/"+targetID+"/open-reader", nil, teacherToken, nil)
	if openTeacher.Code != http.StatusOK {
		t.Fatalf("teacher open-reader failed: %d %s", openTeacher.Code, openTeacher.Body.String())
	}
	var openA1 struct {
		Document struct {
			ID          string           `json:"id"`
			R2Key       string           `json:"r2Key"`
			ParseStatus string           `json:"parseStatus"`
			Outline     []map[string]any `json:"outline"`
			PDFURL      string           `json:"pdfUrl"`
		} `json:"document"`
		PDFURL string `json:"pdfUrl"`
	}
	if err := json.Unmarshal(openTeacher.Body.Bytes(), &openA1); err != nil {
		t.Fatalf("unmarshal open-reader response: %v", err)
	}
	if openA1.Document.ID == "" || openA1.Document.R2Key != cacheKey || openA1.Document.ParseStatus != "ready" {
		t.Fatalf("unexpected open-reader document: %+v", openA1.Document)
	}
	if openA1.Document.Outline == nil {
		t.Fatalf("expected non-nil outline, got nil")
	}
	// Migration 0051 seeds real chapter start_page mappings for Grade 9 textbooks;
	// verify outline uses non-forged real page numbers (not sequential 1, 2, 3...).
	for idx, item := range openA1.Document.Outline {
		pg, _ := item["pageNumber"].(float64)
		if pg <= 0 {
			t.Fatalf("expected positive real pageNumber in outline[%d], got %#v", idx, item)
		}
	}
	if len(openA1.Document.Outline) >= 2 {
		p0, _ := openA1.Document.Outline[0]["pageNumber"].(float64)
		p1, _ := openA1.Document.Outline[1]["pageNumber"].(float64)
		if p0 == 1 && p1 == 2 {
			t.Fatalf("expected real chapter start pages, not forged 1,2,... sequence: %#v", openA1.Document.Outline)
		}
	}
	if openA1.PDFURL != "/api/textbooks/"+targetID+"/pdf" || openA1.Document.PDFURL != "/api/textbooks/"+targetID+"/pdf" {
		t.Fatalf("expected pdfUrl=/api/textbooks/%s/pdf, got top=%q doc=%q", targetID, openA1.PDFURL, openA1.Document.PDFURL)
	}

	// Student and parent in School A must receive the exact same document ID (idempotent)
	openStudent := doReq(http.MethodPost, "/api/textbooks/"+targetID+"/open-reader", nil, studentToken, nil)
	if openStudent.Code != http.StatusOK {
		t.Fatalf("student open-reader failed: %d %s", openStudent.Code, openStudent.Body.String())
	}
	var openA2 struct {
		Document struct {
			ID string `json:"id"`
		} `json:"document"`
	}
	_ = json.Unmarshal(openStudent.Body.Bytes(), &openA2)
	if openA2.Document.ID != openA1.Document.ID {
		t.Fatalf("expected idempotent document ID for School A student: got %q want %q", openA2.Document.ID, openA1.Document.ID)
	}

	// Teacher and student in School A create annotations
	annT := doReq(http.MethodPost, "/api/documents/"+openA1.Document.ID+"/annotations", map[string]any{
		"pageNumber":    3,
		"highlightText": "一元二次方程求根公式",
		"noteContent":   "中考必考重点",
		"color":         "yellow",
	}, teacherToken, nil)
	if annT.Code != http.StatusCreated {
		t.Fatalf("teacher annotation failed: %d %s", annT.Code, annT.Body.String())
	}
	annS := doReq(http.MethodPost, "/api/documents/"+openA1.Document.ID+"/annotations", map[string]any{
		"pageNumber":    3,
		"highlightText": "判别式",
		"noteContent":   "需要多练大题",
		"color":         "blue",
	}, studentToken, nil)
	if annS.Code != http.StatusCreated {
		t.Fatalf("student annotation failed: %d %s", annS.Code, annS.Body.String())
	}

	// Built-in textbook document must NOT be deletable via DELETE /api/documents/:id
	delRec := doReq(http.MethodDelete, "/api/documents/"+openA1.Document.ID, nil, teacherToken, nil)
	if delRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when attempting to delete built-in textbook document, got %d: %s", delRec.Code, delRec.Body.String())
	}

	// Cross-school isolation: School B teacher opens the same textbook -> gets a separate document ID & 0 School A annotations
	openB := doReq(http.MethodPost, "/api/textbooks/"+targetID+"/open-reader", nil, schoolBToken, nil)
	if openB.Code != http.StatusOK {
		t.Fatalf("school B open-reader failed: %d %s", openB.Code, openB.Body.String())
	}
	var openBResp struct {
		Document struct {
			ID string `json:"id"`
		} `json:"document"`
		Annotations []map[string]any `json:"annotations"`
	}
	_ = json.Unmarshal(openB.Body.Bytes(), &openBResp)
	if openBResp.Document.ID == "" || openBResp.Document.ID == openA1.Document.ID {
		t.Fatalf("expected distinct school-scoped document ID for School B, got %q (School A=%q)", openBResp.Document.ID, openA1.Document.ID)
	}
	if len(openBResp.Annotations) != 0 {
		t.Fatalf("expected 0 School A annotations visible to School B, got %d", len(openBResp.Annotations))
	}

	// School B must be forbidden from viewing School A's document directly
	idorRec := doReq(http.MethodGet, "/api/documents/"+openA1.Document.ID, nil, schoolBToken, nil)
	if idorRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-school document read, got %d", idorRec.Code)
	}
}
