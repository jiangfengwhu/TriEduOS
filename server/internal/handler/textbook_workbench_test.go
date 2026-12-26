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
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestTextbookWorkbenchConvergenceAndStorageHEAD(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping textbook workbench PG16 integration test")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_tb_wb_%d", time.Now().UTC().UnixNano())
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

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	sessionStore := auth.NewPostgresSessionStore(pool)
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)

	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	tbRepo := repository.NewTextbookRepository(pool)
	storageAuthRepo := repository.NewStorageAuthRepository(pool)

	authSvc := service.NewAuthService(authRepo, classRepo)
	tbSvc := service.NewTextbookService(tbRepo, classRepo, store)
	storageSvc := service.NewStorageService(store, storageAuthRepo, classRepo)

	r := gin.New()
	api := r.Group("/api")
	NewAuthHandler(authSvc, authenticator, false, &stubMailer{configured: false, provider: "none"}, "http://127.0.0.1:8787", nil).RegisterRoutes(api)
	NewTextbookHandler(tbSvc, authenticator, false).RegisterRoutes(api)
	NewStorageHandler(storageSvc, authenticator, false).RegisterRoutes(api)

	doJSON := func(method, target string, payload any, token string) *httptest.ResponseRecorder {
		var body *bytes.Reader
		if payload != nil {
			raw, _ := json.Marshal(payload)
			body = bytes.NewReader(raw)
		} else {
			body = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, target, body)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	demoLogin := func(role string) string {
		rec := doJSON(http.MethodPost, "/api/auth/demo", map[string]string{
			"role": role,
		}, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("demo login %s failed (%d): %s", role, rec.Code, rec.Body.String())
		}
		var out struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Token == "" {
			t.Fatalf("decode login token for %s failed: %v", role, err)
		}
		return out.Token
	}

	teacherTok := demoLogin("teacher")
	studentTok := demoLogin("student")
	parentTok := demoLogin("parent")

	// 1. Public catalog still returns >= 27 textbooks
	catRec := doJSON(http.MethodGet, "/api/textbooks", nil, teacherTok)
	if catRec.Code != http.StatusOK {
		t.Fatalf("GET /api/textbooks failed (%d): %s", catRec.Code, catRec.Body.String())
	}
	var catResp struct {
		Textbooks []struct {
			ID string `json:"id"`
		} `json:"textbooks"`
	}
	_ = json.Unmarshal(catRec.Body.Bytes(), &catResp)
	if len(catResp.Textbooks) < 27 {
		t.Fatalf("expected >= 27 public catalog textbooks, got %d", len(catResp.Textbooks))
	}

	// 2. Default workbench for Teacher, Student, Parent is strictly converged (only bound/relevant items, NOT full 27+)
	type wbResp struct {
		Items []struct {
			Textbook struct {
				ID string `json:"id"`
			} `json:"textbook"`
			Sources  []string `json:"sources"`
			ShelfID  *string  `json:"shelfId"`
			Bindings []struct {
				BindingID string `json:"bindingId"`
			} `json:"bindings"`
		} `json:"items"`
		Total int `json:"total"`
	}

	for _, tc := range []struct {
		role  string
		token string
	}{
		{"teacher", teacherTok},
		{"student", studentTok},
		{"parent", parentTok},
	} {
		rec := doJSON(http.MethodGet, "/api/textbooks/workbench", nil, tc.token)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s GET /api/textbooks/workbench failed (%d): %s", tc.role, rec.Code, rec.Body.String())
		}
		var out wbResp
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s decode workbench failed: %v", tc.role, err)
		}
		if out.Total >= 10 {
			t.Fatalf("%s workbench should be converged (not full catalog), got %d items", tc.role, out.Total)
		}
		if out.Total != len(out.Items) {
			t.Fatalf("%s workbench total=%d != len(items)=%d", tc.role, out.Total, len(out.Items))
		}
	}

	// 3. Student adds two PEP textbooks to personal shelf, sees them in workbench, and Parent also sees child's shelf textbooks
	addRec := doJSON(http.MethodPost, "/api/textbooks/workbench", map[string]any{
		"textbookIds": []string{"tb_pep_g9_math_1", "tb_pep_g9_physics_all"},
	}, studentTok)
	if addRec.Code != http.StatusCreated {
		t.Fatalf("student POST /api/textbooks/workbench failed (%d): %s", addRec.Code, addRec.Body.String())
	}

	stuWbRec := doJSON(http.MethodGet, "/api/textbooks/workbench", nil, studentTok)
	var stuWb wbResp
	_ = json.Unmarshal(stuWbRec.Body.Bytes(), &stuWb)
	foundMath := false
	for _, it := range stuWb.Items {
		if it.Textbook.ID == "tb_pep_g9_math_1" && it.ShelfID != nil {
			foundMath = true
		}
	}
	if !foundMath {
		t.Fatalf("expected student workbench to contain tb_pep_g9_math_1 with shelfId, got %+v", stuWb.Items)
	}

	parWbRec := doJSON(http.MethodGet, "/api/textbooks/workbench", nil, parentTok)
	var parWb wbResp
	_ = json.Unmarshal(parWbRec.Body.Bytes(), &parWb)
	parentSeesChildShelf := false
	for _, it := range parWb.Items {
		if it.Textbook.ID == "tb_pep_g9_math_1" {
			for _, src := range it.Sources {
				if src == "child_shelf" {
					parentSeesChildShelf = true
				}
			}
		}
	}
	if !parentSeesChildShelf {
		t.Fatalf("expected parent workbench to include child's shelf textbook tb_pep_g9_math_1, got %+v", parWb.Items)
	}

	// 4. Student removes tb_pep_g9_math_1 from personal shelf; public catalog still has it
	delRec := doJSON(http.MethodDelete, "/api/textbooks/workbench/tb_pep_g9_math_1", nil, studentTok)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/textbooks/workbench failed (%d): %s", delRec.Code, delRec.Body.String())
	}
	catAfterRec := doJSON(http.MethodGet, "/api/textbooks/tb_pep_g9_math_1", nil, studentTok)
	if catAfterRec.Code != http.StatusOK {
		t.Fatalf("public catalog textbook should remain intact after shelf removal, got %d", catAfterRec.Code)
	}

	// 5. Parent cannot query an unrelated studentId
	forbidRec := doJSON(http.MethodGet, "/api/textbooks/workbench?studentId=usr_nonexistent_student", nil, parentTok)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent querying unbound studentId, got %d", forbidRec.Code)
	}

	// 6. Teacher uploads & registers a BYOD PDF handout for tb_pep_g9_chemistry_1 ->
	//    appears in teacher workbench with source="uploaded" AND HEAD /api/storage/download returns 200 with Accept-Ranges: bytes.
	pdfKey := "schools/sch_triedu_01/textbook-docs/tb_pep_g9_chemistry_1/sample.pdf"
	if _, err := store.Put(ctx, pdfKey, []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"), "application/pdf", "sample.pdf"); err != nil {
		t.Fatalf("store.Put failed: %v", err)
	}
	parseRec := doJSON(http.MethodPost, "/api/documents/parse", map[string]any{
		"r2Key":      pdfKey,
		"filename":   "sample.pdf",
		"mimeType":   "application/pdf",
		"fileSize":   35,
		"sourceType": "textbook",
		"textbookId": "tb_pep_g9_chemistry_1",
	}, teacherTok)
	if parseRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/documents/parse failed (%d): %s", parseRec.Code, parseRec.Body.String())
	}

	tchWbRec := doJSON(http.MethodGet, "/api/textbooks/workbench", nil, teacherTok)
	var tchWb wbResp
	_ = json.Unmarshal(tchWbRec.Body.Bytes(), &tchWb)
	foundUploaded := false
	for _, it := range tchWb.Items {
		if it.Textbook.ID == "tb_pep_g9_chemistry_1" {
			for _, src := range it.Sources {
				if src == "uploaded" {
					foundUploaded = true
				}
			}
		}
	}
	if !foundUploaded {
		t.Fatalf("expected teacher workbench to include uploaded handout textbook tb_pep_g9_chemistry_1, got %+v", tchWb.Items)
	}

	headRec := doJSON(http.MethodHead, "/api/storage/download?key="+pdfKey+"&disposition=inline", nil, teacherTok)
	if headRec.Code != http.StatusOK {
		t.Fatalf("HEAD /api/storage/download failed (%d): %s", headRec.Code, headRec.Body.String())
	}
	if headRec.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("expected Accept-Ranges: bytes on HEAD /api/storage/download, got %q", headRec.Header().Get("Accept-Ranges"))
	}
}
