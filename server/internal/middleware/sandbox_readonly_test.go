package middleware

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestSandboxReadOnlyMiddleware_AllowlistAndBlocking(t *testing.T) {
	gin.SetMode(gin.TestMode)

	authenticator := auth.NewAuthenticator("trieduos_session", nil)
	sandboxUser, sandboxToken, _, err := authenticator.IssueSandboxSession("teacher")
	if err != nil {
		t.Fatalf("failed to issue sandbox session: %v", err)
	}
	if sandboxUser == nil || sandboxToken == "" || !sandboxUser.IsSandbox {
		t.Fatalf("unexpected sandbox session: user=%+v token=%q", sandboxUser, sandboxToken)
	}
	if sandboxUser.SchoolID != auth.SandboxSchoolID || sandboxUser.SchoolID == auth.DefaultSchoolID {
		t.Fatalf("expected sandbox user SchoolID=%q (not %q), got %q", auth.SandboxSchoolID, auth.DefaultSchoolID, sandboxUser.SchoolID)
	}

	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		c.Set("request_id", "req_sandbox_test_001")
		c.Next()
	})
	api := engine.Group("/api")
	api.Use(SandboxReadOnlyMiddleware(authenticator))

	okHandler := func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}

	// Safe read endpoints
	api.GET("/classes", okHandler)
	api.HEAD("/classes", okHandler)
	api.OPTIONS("/classes", okHandler)
	// Sensitive unisolated read-only endpoints blocked for sandbox sessions
	api.GET("/search", okHandler)
	api.GET("/documents/:id/chunks", okHandler)
	api.GET("/textbooks/:id/pdf", okHandler)
	api.HEAD("/textbooks/:id/pdf", okHandler)

	// Allowlisted auth lifecycle & upgrade endpoints
	allowlistedPaths := []string{
		"/api/auth/logout",
		"/api/auth/sandbox-tour",
		"/api/auth/login",
		"/api/auth/register",
		"/api/auth/accounts/switch",
		"/api/auth/demo",
	}
	for _, p := range allowlistedPaths {
		rel := p[len("/api"):]
		api.POST(rel, okHandler)
	}

	// Blocked business mutations & AI quota-consuming endpoints
	api.POST("/classes", okHandler)
	api.PUT("/assignments/asg_1", okHandler)
	api.PATCH("/announcements/ann_1", okHandler)
	api.DELETE("/classes/cls_1", okHandler)
	api.POST("/ai/chat", okHandler)
	api.POST("/ai/assignments/parse-exam", okHandler)
	api.POST("/auth/password", okHandler)

	// 1. Safe HTTP read methods pass through for sandbox sessions
	for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodOptions} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/classes", nil)
		req.Header.Set("Authorization", "Bearer "+sandboxToken)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected %s /api/classes to pass in sandbox mode, got %d: %s", method, rec.Code, rec.Body.String())
		}
	}

	// 2. Allowlisted auth endpoints pass through for sandbox sessions
	for _, p := range allowlistedPaths {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, p, bytes.NewBufferString(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+sandboxToken)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected POST %s to be allowlisted in sandbox mode, got %d: %s", p, rec.Code, rec.Body.String())
		}
	}

	// 3. Business write & AI quota endpoints are strictly blocked with 403 SANDBOX_READ_ONLY
	blockedCases := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/classes"},
		{http.MethodPut, "/api/assignments/asg_1"},
		{http.MethodPatch, "/api/announcements/ann_1"},
		{http.MethodDelete, "/api/classes/cls_1"},
		{http.MethodPost, "/api/ai/chat"},
		{http.MethodPost, "/api/ai/assignments/parse-exam"},
		{http.MethodPost, "/api/auth/password"},
	}
	for _, tc := range blockedCases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+sandboxToken)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %s %s in sandbox mode, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		var body struct {
			Error struct {
				Code      string `json:"code"`
				Message   string `json:"message"`
				RequestID string `json:"requestId"`
			} `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("failed to decode 403 payload for %s %s: %v", tc.method, tc.path, err)
		}
		if body.Error.Code != "SANDBOX_READ_ONLY" {
			t.Fatalf("expected SANDBOX_READ_ONLY for %s %s, got %q", tc.method, tc.path, body.Error.Code)
		}
		if body.Error.RequestID != "req_sandbox_test_001" {
			t.Fatalf("expected requestId propagation for %s %s, got %q", tc.method, tc.path, body.Error.RequestID)
		}
	}

	// 4. Sensitive unisolated read-only endpoints are blocked for sandbox sessions
	sensitiveReadCases := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/search?q=math"},
		{http.MethodGet, "/api/documents/doc_1/chunks"},
		{http.MethodGet, "/api/textbooks/tb_1/pdf"},
		{http.MethodHead, "/api/textbooks/tb_1/pdf"},
	}
	for _, tc := range sensitiveReadCases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+sandboxToken)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for sensitive read %s %s in sandbox mode, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

func TestSandboxReadOnlyMiddleware_RejectsDefaultSchoolSandboxTenant(t *testing.T) {
	gin.SetMode(gin.TestMode)

	engine := gin.New()
	api := engine.Group("/api")
	// Simulate a misconfigured/forged sandbox user pointing to production DefaultSchoolID
	api.Use(func(c *gin.Context) {
		c.Set(auth.ContextUserKey, &auth.AuthUser{
			ID:        "usr_forged_sandbox",
			SchoolID:  auth.DefaultSchoolID,
			Role:      "teacher",
			IsSandbox: true,
		})
		c.Next()
	})
	api.Use(SandboxReadOnlyMiddleware(nil))
	api.GET("/classes", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/classes", nil)
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for sandbox user bound to DefaultSchoolID, got %d: %s", rec.Code, rec.Body.String())
	}
	if !bytes.Contains(rec.Body.Bytes(), []byte("SANDBOX_TENANT_FORBIDDEN")) {
		t.Fatalf("expected SANDBOX_TENANT_FORBIDDEN error code, got: %s", rec.Body.String())
	}
}

func TestSandboxReadOnlyMiddleware_NonSandboxUserAllowed(t *testing.T) {
	gin.SetMode(gin.TestMode)

	engine := gin.New()
	api := engine.Group("/api")
	// Simulate an already-authenticated writable demo user (IsDemo=true, IsSandbox=false)
	api.Use(func(c *gin.Context) {
		c.Set("auth_user", &auth.AuthUser{
			ID:        "u_demo_teacher",
			Role:      "teacher",
			IsDemo:    true,
			IsSandbox: false,
		})
		c.Next()
	})
	api.Use(SandboxReadOnlyMiddleware(nil))
	api.POST("/classes", func(c *gin.Context) {
		c.JSON(http.StatusCreated, gin.H{"id": "cls_demo"})
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/classes", bytes.NewBufferString(`{}`))
	req.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected writable demo user to pass POST /api/classes, got %d: %s", rec.Code, rec.Body.String())
	}
}
