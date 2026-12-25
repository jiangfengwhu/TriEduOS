package router

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func init() {
	gin.SetMode(gin.TestMode)
}

type failingStorage struct {
	storage.Store
}

func (f failingStorage) CheckWritable(_ context.Context) error {
	return errors.New("disk full")
}

func TestHealthEndpointHealthyAndUnhealthy(t *testing.T) {
	tmpDir := t.TempDir()
	database, err := db.OpenSQLite(filepath.Join(tmpDir, "health.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	defer database.Close()

	store, err := storage.NewLocalStorage(filepath.Join(tmpDir, "storage"))
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	cfg := config.Config{
		AppEnv:     "test",
		AppDomain:  "297782.xyz",
		StaticDir:  filepath.Join(tmpDir, "static"),
		JWTSecret:  "test-secret",
	}

	// 1. Healthy DB + Storage -> 200 with db: true, storage: true
	engine := New(Dependencies{
		Config:  cfg,
		DB:      database,
		Storage: store,
	})
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	engine.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("healthy /api/health: expected 200, got %d (%s)", w.Code, w.Body.String())
	}
	var resp HealthResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal health response: %v", err)
	}
	if !resp.DB || !resp.Storage || resp.Status != "ok" {
		t.Fatalf("expected db=true, storage=true, status=ok; got %+v", resp)
	}

	// 2. Unhealthy Storage -> 503 with db: true, storage: false
	badStorageEngine := New(Dependencies{
		Config:  cfg,
		DB:      database,
		Storage: failingStorage{Store: store},
	})
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/health", nil)
	badStorageEngine.ServeHTTP(w, req)

	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("unhealthy storage /api/health: expected 503, got %d", w.Code)
	}
	resp = HealthResponse{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal health response: %v", err)
	}
	if !resp.DB || resp.Storage || resp.Status != "degraded" {
		t.Fatalf("expected db=true, storage=false, status=degraded; got %+v", resp)
	}

	// 3. Closed DB -> 503 with db: false, storage: true
	_ = database.Close()
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/health", nil)
	engine.ServeHTTP(w, req)

	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("closed DB /api/health: expected 503, got %d", w.Code)
	}
	resp = HealthResponse{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal health response: %v", err)
	}
	if resp.DB || !resp.Storage || resp.Status != "degraded" {
		t.Fatalf("expected db=false, storage=true, status=degraded; got %+v", resp)
	}
}

func TestSPAStaticHostingAndHistoryFallback(t *testing.T) {
	tmpDir := t.TempDir()
	staticDir := filepath.Join(tmpDir, "dist", "client")
	assetsDir := filepath.Join(staticDir, "assets")
	if err := os.MkdirAll(assetsDir, 0o750); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}

	indexHTML := "<!doctype html><html><body><div id=\"root\">TriEduOS SPA</div></body></html>"
	appJS := "console.log('trieduos');"
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte(indexHTML), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "app.js"), []byte(appJS), 0o644); err != nil {
		t.Fatalf("write app.js: %v", err)
	}

	database, err := db.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	defer database.Close()

	store, err := storage.NewLocalStorage(filepath.Join(tmpDir, "storage"))
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	engine := New(Dependencies{
		Config: config.Config{
			AppEnv:    "test",
			AppDomain: "297782.xyz",
			StaticDir: staticDir,
			JWTSecret: "test-secret",
		},
		DB:      database,
		Storage: store,
	})

	// 1. Static asset file served directly with immutable cache header
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /assets/app.js: expected 200, got %d", w.Code)
	}
	if strings.TrimSpace(w.Body.String()) != appJS {
		t.Fatalf("unexpected static asset body: %q", w.Body.String())
	}
	if !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control on /assets/*, got %q", w.Header().Get("Cache-Control"))
	}

	// 2. SPA history fallback for deep client-side routes
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/teacher/classes/cls_mid_8a/assignments", nil)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("SPA fallback route: expected 200, got %d", w.Code)
	}
	if !strings.Contains(w.Body.String(), "TriEduOS SPA") {
		t.Fatalf("expected index.html content on SPA fallback, got %q", w.Body.String())
	}

	// 3. Unmatched /api/* route must return 404 JSON, NOT index.html
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/does-not-exist", nil)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("unmatched /api/*: expected 404, got %d", w.Code)
	}
	if strings.Contains(w.Body.String(), "TriEduOS SPA") {
		t.Fatalf("unmatched /api/* must not return index.html")
	}
	if !strings.Contains(w.Body.String(), "NOT_FOUND") {
		t.Fatalf("expected NOT_FOUND error code, got %s", w.Body.String())
	}
}
