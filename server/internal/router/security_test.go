package router

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func newSecurityTestEngine(t *testing.T, appEnv string, corsOrigins []string) (*httptest.ResponseRecorder, http.Handler) {
	t.Helper()
	tmpDir := t.TempDir()
	staticDir := filepath.Join(tmpDir, "dist", "client")
	if err := os.MkdirAll(staticDir, 0o750); err != nil {
		t.Fatalf("mkdir staticDir: %v", err)
	}
	indexHTML := "<!doctype html><html><head><script src=\"/theme-init.js\"></script></head><body><div id=\"root\">TriEduOS</div></body></html>"
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte(indexHTML), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}

	store, err := storage.NewLocalStorage(filepath.Join(tmpDir, "storage"))
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	engine := New(Dependencies{
		Config: config.Config{
			AppEnv:           appEnv,
			AppDomain:        "eduos.297782.xyz",
			StaticDir:        staticDir,
			JWTSecret:        "test-secret",
			CORSAllowOrigins: corsOrigins,
		},
		DBHealth: stubDBHealth{err: nil},
		Storage:  store,
	})
	return httptest.NewRecorder(), engine
}

func assertBaselineSecurityHeaders(t *testing.T, w *httptest.ResponseRecorder, route string) {
	t.Helper()

	csp := w.Header().Get("Content-Security-Policy")
	if csp == "" {
		t.Fatalf("%s: expected Content-Security-Policy header to be set", route)
	}
	for _, directive := range []string{
		"default-src 'self'",
		"script-src 'self' 'wasm-unsafe-eval'",
		"worker-src 'self' blob:",
		"child-src 'self' blob: https://meeting.tencent.com",
		"frame-src 'self' blob: https://meeting.tencent.com",
		"https://checkout.stripe.com",
		"https://huggingface.co",
		"https://*.huggingface.co",
		"https://*.hf.co",
		"https://hf-mirror.com",
		"https://*.hf-mirror.com",
		"https://dkaraush.github.io",
		"object-src 'none'",
		"base-uri 'self'",
		"frame-ancestors 'self'",
	} {
		if !strings.Contains(csp, directive) {
			t.Fatalf("%s: expected CSP to contain %q, got %q", route, directive, csp)
		}
	}
	// Ensure script-src does not allow 'unsafe-inline', and child-src/frame-src enforce allowlisted HTTPS origins
	// without unrestricted https:, insecure http:, or standalone wildcard *.
	for part := range strings.SplitSeq(csp, ";") {
		trimmed := strings.TrimSpace(part)
		if strings.HasPrefix(trimmed, "script-src ") && strings.Contains(trimmed, "unsafe-inline") {
			t.Fatalf("%s: script-src must not allow 'unsafe-inline', got %q", route, trimmed)
		}
		if strings.HasPrefix(trimmed, "frame-src ") || strings.HasPrefix(trimmed, "child-src ") {
			fields := strings.Fields(trimmed)
			for _, token := range fields[1:] {
				if token == "*" || token == "https:" || strings.HasPrefix(token, "http:") {
					t.Fatalf("%s: %s must not allow unrestricted https:, insecure http:, or wildcard *, got %q", route, fields[0], trimmed)
				}
			}
		}
	}

	if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("%s: expected X-Content-Type-Options=nosniff, got %q", route, got)
	}
	if got := w.Header().Get("X-Frame-Options"); got != "SAMEORIGIN" {
		t.Fatalf("%s: expected X-Frame-Options=SAMEORIGIN, got %q", route, got)
	}
	if got := w.Header().Get("Referrer-Policy"); got != "strict-origin-when-cross-origin" {
		t.Fatalf("%s: expected Referrer-Policy=strict-origin-when-cross-origin, got %q", route, got)
	}
	if got := w.Header().Get("Permissions-Policy"); got == "" ||
		!strings.Contains(got, "camera=()") ||
		!strings.Contains(got, "microphone=(self)") ||
		!strings.Contains(got, "display-capture=()") {
		t.Fatalf("%s: expected Permissions-Policy restricting camera=(), microphone=(self), and display-capture=(), got %q", route, got)
	}
}

func TestSecurityHeadersOnAPIAndSPAEntrypoints(t *testing.T) {
	_, devEngine := newSecurityTestEngine(t, "development", []string{"https://eduos.297782.xyz"})

	for _, route := range []string{"/api/health", "/", "/teacher/assignments"} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, route, nil)
		devEngine.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d", route, w.Code)
		}
		assertBaselineSecurityHeaders(t, w, route)
		if hsts := w.Header().Get("Strict-Transport-Security"); hsts != "" {
			t.Fatalf("GET %s (dev HTTP): did not expect HSTS header, got %q", route, hsts)
		}
	}

	// Production HTTPS request must include Strict-Transport-Security
	_, prodEngine := newSecurityTestEngine(t, "production", []string{"https://eduos.297782.xyz"})
	for _, route := range []string{"/api/health", "/"} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, route, nil)
		req.Header.Set("X-Forwarded-Proto", "https")
		prodEngine.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("prod HTTPS GET %s: expected 200, got %d", route, w.Code)
		}
		assertBaselineSecurityHeaders(t, w, route)
		if hsts := w.Header().Get("Strict-Transport-Security"); !strings.Contains(hsts, "max-age=") {
			t.Fatalf("prod HTTPS GET %s: expected Strict-Transport-Security header, got %q", route, hsts)
		}
	}
}

func TestCORSWildcardNeverReflectsOriginOrAllowsCredentials(t *testing.T) {
	attackerOrigin := "https://attacker.example"

	// 1. Development wildcard '*' must return '*' and NEVER reflect Origin or set Allow-Credentials: true
	_, devWildcardEngine := newSecurityTestEngine(t, "development", []string{"*"})
	for _, method := range []string{http.MethodOptions, http.MethodGet} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/health", nil)
		req.Header.Set("Origin", attackerOrigin)
		devWildcardEngine.ServeHTTP(w, req)

		if got := w.Header().Get("Access-Control-Allow-Origin"); got == attackerOrigin {
			t.Fatalf("dev wildcard %s: must NOT reflect attacker Origin %q", method, attackerOrigin)
		} else if got != "*" {
			t.Fatalf("dev wildcard %s: expected Access-Control-Allow-Origin='*', got %q", method, got)
		}
		if creds := w.Header().Get("Access-Control-Allow-Credentials"); creds != "" {
			t.Fatalf("dev wildcard %s: must NOT emit Access-Control-Allow-Credentials, got %q", method, creds)
		}
	}

	// 2. Production wildcard '*' must be ignored; attacker Origin gets no CORS headers
	_, prodWildcardEngine := newSecurityTestEngine(t, "production", []string{"*"})
	for _, method := range []string{http.MethodOptions, http.MethodGet} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/health", nil)
		req.Header.Set("Origin", attackerOrigin)
		prodWildcardEngine.ServeHTTP(w, req)

		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("prod wildcard %s: expected empty Access-Control-Allow-Origin, got %q", method, got)
		}
		if creds := w.Header().Get("Access-Control-Allow-Credentials"); creds != "" {
			t.Fatalf("prod wildcard %s: expected empty Access-Control-Allow-Credentials, got %q", method, creds)
		}
	}

	// 3. Explicit allowlist reflects exact matched Origin with Allow-Credentials: true, and rejects others
	trustedOrigin := "https://eduos.297782.xyz"
	_, explicitEngine := newSecurityTestEngine(t, "production", []string{"*", trustedOrigin})

	wTrusted := httptest.NewRecorder()
	reqTrusted := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	reqTrusted.Header.Set("Origin", trustedOrigin)
	explicitEngine.ServeHTTP(wTrusted, reqTrusted)

	if got := wTrusted.Header().Get("Access-Control-Allow-Origin"); got != trustedOrigin {
		t.Fatalf("explicit trusted origin: expected %q, got %q", trustedOrigin, got)
	}
	if got := wTrusted.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("explicit trusted origin: expected Allow-Credentials=true, got %q", got)
	}
	if got := wTrusted.Header().Get("Vary"); got != "Origin" {
		t.Fatalf("explicit trusted origin: expected Vary=Origin, got %q", got)
	}

	wUntrusted := httptest.NewRecorder()
	reqUntrusted := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	reqUntrusted.Header.Set("Origin", attackerOrigin)
	explicitEngine.ServeHTTP(wUntrusted, reqUntrusted)

	if got := wUntrusted.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("explicit untrusted origin: expected empty ACAO, got %q", got)
	}
	if got := wUntrusted.Header().Get("Access-Control-Allow-Credentials"); got != "" {
		t.Fatalf("explicit untrusted origin: expected empty ACAC, got %q", got)
	}
}

func TestSecurityHeadersConfigurableFrameSrcAllowlist(t *testing.T) {
	tmpDir := t.TempDir()
	staticDir := filepath.Join(tmpDir, "dist", "client")
	if err := os.MkdirAll(staticDir, 0o750); err != nil {
		t.Fatalf("mkdir staticDir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte("<!doctype html><html><body>ok</body></html>"), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	store, err := storage.NewLocalStorage(filepath.Join(tmpDir, "storage"))
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	engine := New(Dependencies{
		Config: config.Config{
			AppEnv:                   "production",
			AppDomain:                "eduos.297782.xyz",
			StaticDir:                staticDir,
			JWTSecret:                "test-secret-with-sufficient-length-for-tests",
			CORSAllowOrigins:         []string{"https://eduos.297782.xyz"},
			TrustedConferenceDomains: []string{"meet.campus.edu.cn", "http://insecure.example.com", "127.0.0.1", "*"},
			TrustedCheckoutDomains:   []string{"pay.campus.edu.cn"},
			CSPFrameSrcDomains:       []string{"docs.campus.edu.cn"},
		},
		DBHealth: stubDBHealth{err: nil},
		Storage:  store,
	})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	engine.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	csp := w.Header().Get("Content-Security-Policy")
	for _, want := range []string{
		"frame-src 'self' blob: https://meet.campus.edu.cn https://*.meet.campus.edu.cn https://pay.campus.edu.cn https://*.pay.campus.edu.cn https://docs.campus.edu.cn https://*.docs.campus.edu.cn",
		"child-src 'self' blob: https://meet.campus.edu.cn https://*.meet.campus.edu.cn https://pay.campus.edu.cn https://*.pay.campus.edu.cn https://docs.campus.edu.cn https://*.docs.campus.edu.cn",
	} {
		if !strings.Contains(csp, want) {
			t.Fatalf("expected custom CSP to contain %q, got %q", want, csp)
		}
	}
	for _, forbidden := range []string{"insecure.example.com", "127.0.0.1", "frame-src 'self' blob: https:;", "child-src 'self' blob: https:;"} {
		if strings.Contains(csp, forbidden) {
			t.Fatalf("custom CSP must not contain %q, got %q", forbidden, csp)
		}
	}
	if pp := w.Header().Get("Permissions-Policy"); !strings.Contains(pp, "display-capture=()") {
		t.Fatalf("expected Permissions-Policy to contain display-capture=(), got %q", pp)
	}

	// Verify read-only GET /api/preview-policy exposes synchronized allowlists to frontend
	wPolicy := httptest.NewRecorder()
	reqPolicy := httptest.NewRequest(http.MethodGet, "/api/preview-policy", nil)
	engine.ServeHTTP(wPolicy, reqPolicy)
	if wPolicy.Code != http.StatusOK {
		t.Fatalf("GET /api/preview-policy: expected 200, got %d", wPolicy.Code)
	}
	body := wPolicy.Body.String()
	if !strings.Contains(body, `"meet.campus.edu.cn"`) || !strings.Contains(body, `"pay.campus.edu.cn"`) {
		t.Fatalf("GET /api/preview-policy: expected configured allowlists, got %s", body)
	}
}
