package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestSandboxTourAndReadOnlyMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator("trieduos_session", nil)
	authHandler := NewAuthHandler(nil, authenticator, true, nil, "https://eduos.example.com", nil)
	// Simulate production where demo login is disabled.
	authHandler.SetDemoLoginEnabled(false)

	engine := gin.New()
	api := engine.Group("/api")
	api.Use(middleware.SandboxReadOnlyMiddleware(authenticator))
	authHandler.RegisterRoutes(api)
	api.GET("/classes", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"classes": []any{}})
	})
	api.POST("/classes", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusCreated, gin.H{"id": "cls_new"})
	})
	api.DELETE("/classes/cls_1", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})

	// 1. Recovery status advertises sandboxTourEnabled even when demoLoginEnabled is false
	recStatus := httptest.NewRecorder()
	engine.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 for recovery-status, got %d", recStatus.Code)
	}
	var statusBody map[string]any
	_ = json.Unmarshal(recStatus.Body.Bytes(), &statusBody)
	if enabled, _ := statusBody["sandboxTourEnabled"].(bool); !enabled {
		t.Fatalf("expected sandboxTourEnabled=true, got %+v", statusBody)
	}
	if demoEnabled, _ := statusBody["demoLoginEnabled"].(bool); demoEnabled {
		t.Fatalf("expected demoLoginEnabled=false in production")
	}

	// 2. Start read-only sandbox tour as teacher
	recStart := httptest.NewRecorder()
	reqStart := httptest.NewRequest(http.MethodPost, "/api/auth/sandbox-tour", bytes.NewBufferString(`{"role":"teacher"}`))
	reqStart.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(recStart, reqStart)
	if recStart.Code != http.StatusOK {
		t.Fatalf("expected 200 from sandbox-tour, got %d: %s", recStart.Code, recStart.Body.String())
	}
	var startBody struct {
		User     auth.AuthUser `json:"user"`
		Token    string        `json:"token"`
		ReadOnly bool          `json:"readOnly"`
	}
	if err := json.Unmarshal(recStart.Body.Bytes(), &startBody); err != nil {
		t.Fatalf("failed to decode sandbox-tour response: %v", err)
	}
	if !startBody.ReadOnly || !startBody.User.IsSandbox || startBody.User.Role != "teacher" || startBody.Token == "" {
		t.Fatalf("unexpected sandbox-tour response: %+v", startBody)
	}

	// 3. GET endpoints succeed with sandbox token
	recGet := httptest.NewRecorder()
	reqGet := httptest.NewRequest(http.MethodGet, "/api/classes", nil)
	reqGet.Header.Set("Authorization", "Bearer "+startBody.Token)
	engine.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("expected GET /api/classes to succeed in sandbox mode, got %d: %s", recGet.Code, recGet.Body.String())
	}

	// 4. Mutating POST & DELETE requests are strictly blocked with 403 SANDBOX_READ_ONLY
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/classes"},
		{http.MethodDelete, "/api/classes/cls_1"},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+startBody.Token)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %s %s in sandbox mode, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		if !bytes.Contains(rec.Body.Bytes(), []byte("SANDBOX_READ_ONLY")) {
			t.Fatalf("expected SANDBOX_READ_ONLY error code, got: %s", rec.Body.String())
		}
	}

	// 5. Logout is allowed and revokes the sandbox token
	recLogout := httptest.NewRecorder()
	reqLogout := httptest.NewRequest(http.MethodPost, "/api/auth/logout", bytes.NewBufferString(`{}`))
	reqLogout.Header.Set("Content-Type", "application/json")
	reqLogout.Header.Set("Authorization", "Bearer "+startBody.Token)
	engine.ServeHTTP(recLogout, reqLogout)
	if recLogout.Code != http.StatusOK {
		t.Fatalf("expected logout to succeed for sandbox token, got %d", recLogout.Code)
	}

	recAfterLogout := httptest.NewRecorder()
	reqAfterLogout := httptest.NewRequest(http.MethodGet, "/api/classes", nil)
	reqAfterLogout.Header.Set("Authorization", "Bearer "+startBody.Token)
	engine.ServeHTTP(recAfterLogout, reqAfterLogout)
	if recAfterLogout.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after sandbox logout, got %d", recAfterLogout.Code)
	}
}

type staticSessionResolver struct {
	users map[string]*auth.AuthUser
}

func (r staticSessionResolver) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	return r.users[rawToken], nil
}

func TestAIHandler_ParseExamEndpoint(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator("trieduos_session", staticSessionResolver{
		users: map[string]*auth.AuthUser{
			"tok_teacher": {ID: "u_t", SchoolID: "sch_1", Role: "teacher"},
			"tok_student": {ID: "u_s", SchoolID: "sch_1", Role: "student"},
		},
	})
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: string(ai.ProviderMock)}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	aiHandler := NewAIHandler(aiSvc, authenticator, false)

	engine := gin.New()
	api := engine.Group("/api")
	aiHandler.RegisterRoutes(api)

	// 1. Multipart upload by teacher succeeds
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, _ := mw.CreateFormFile("file", "quiz.txt")
	_, _ = fw.Write([]byte("1. 计算 3 + 5 的值（10分）\n2. 写出勾股定理表达式（15分）"))
	_ = mw.WriteField("subject", "数学")
	_ = mw.Close()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/ai/assignments/parse-exam", &mpBuf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer tok_teacher")
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from parse-exam multipart, got %d: %s", rec.Code, rec.Body.String())
	}
	var parsed ai.ParseExamResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("failed to decode parse-exam response: %v", err)
	}
	if len(parsed.Questions) < 2 {
		t.Fatalf("expected >= 2 parsed questions, got %+v", parsed)
	}

	// 2. Student role is rejected with 403
	recStu := httptest.NewRecorder()
	reqStu := httptest.NewRequest(http.MethodPost, "/api/ai/assignments/parse-exam", bytes.NewBufferString(`{"rawText":"1. test"}`))
	reqStu.Header.Set("Content-Type", "application/json")
	reqStu.Header.Set("Authorization", "Bearer tok_student")
	engine.ServeHTTP(recStu, reqStu)
	if recStu.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student calling parse-exam, got %d", recStu.Code)
	}
}
