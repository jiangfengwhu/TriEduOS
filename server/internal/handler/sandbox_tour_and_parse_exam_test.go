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
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestSandboxTourAndReadOnlyMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator("trieduos_session", nil)
	authHandler := NewAuthHandler(nil, authenticator, true, nil, "https://eduos.example.com", nil)
	// Simulate production where demo login and sandbox tour are disabled by default.
	authHandler.SetDemoLoginEnabled(false)

	textbookHandler := NewTextbookHandler(nil, authenticator, true)
	searchHandler := NewSearchHandler(nil, authenticator, true)
	commSvc := service.NewCommunicationService(nil, nil, nil)
	twSvc := service.NewTeacherWorkflowService(nil, nil, nil, nil)

	engine := gin.New()
	api := engine.Group("/api")
	api.Use(middleware.SandboxReadOnlyMiddleware(authenticator))
	authHandler.RegisterRoutes(api)
	textbookHandler.RegisterRoutes(api)
	searchHandler.RegisterRoutes(api)
	api.GET("/classes", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"classes": []any{}})
	})
	api.POST("/classes", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusCreated, gin.H{"id": "cls_new"})
	})
	api.DELETE("/classes/cls_1", authenticator.RequireAuth("teacher", "admin"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})

	// 1. In production default, recovery-status reports sandboxTourEnabled=true while demoLoginEnabled=false.
	recDefaultStatus := httptest.NewRecorder()
	engine.ServeHTTP(recDefaultStatus, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	if recDefaultStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 for recovery-status, got %d", recDefaultStatus.Code)
	}
	var defaultStatusBody map[string]any
	_ = json.Unmarshal(recDefaultStatus.Body.Bytes(), &defaultStatusBody)
	if enabled, _ := defaultStatusBody["sandboxTourEnabled"].(bool); !enabled {
		t.Fatalf("expected sandboxTourEnabled=true in production default, got %+v", defaultStatusBody)
	}
	if demoEnabled, _ := defaultStatusBody["demoLoginEnabled"].(bool); demoEnabled {
		t.Fatalf("expected demoLoginEnabled=false in production")
	}

	// 1b. When explicitly disabled (ENABLE_SANDBOX_TOUR=false), recovery-status reports false and POST returns 403 SANDBOX_TOUR_DISABLED.
	authHandler.SetSandboxTourEnabled(false)
	recStatus := httptest.NewRecorder()
	engine.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 for recovery-status, got %d", recStatus.Code)
	}
	var statusBody map[string]any
	_ = json.Unmarshal(recStatus.Body.Bytes(), &statusBody)
	if enabled, _ := statusBody["sandboxTourEnabled"].(bool); enabled {
		t.Fatalf("expected sandboxTourEnabled=false when explicitly disabled, got %+v", statusBody)
	}

	recBlockedStart := httptest.NewRecorder()
	reqBlockedStart := httptest.NewRequest(http.MethodPost, "/api/auth/sandbox-tour", bytes.NewBufferString(`{"role":"teacher"}`))
	reqBlockedStart.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(recBlockedStart, reqBlockedStart)
	if recBlockedStart.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when sandbox tour is explicitly disabled, got %d: %s", recBlockedStart.Code, recBlockedStart.Body.String())
	}
	if !bytes.Contains(recBlockedStart.Body.Bytes(), []byte("SANDBOX_TOUR_DISABLED")) {
		t.Fatalf("expected SANDBOX_TOUR_DISABLED error code, got: %s", recBlockedStart.Body.String())
	}
	if recBlockedStart.Header().Get("Set-Cookie") != "" {
		t.Fatalf("expected no Set-Cookie when sandbox tour is disabled, got %q", recBlockedStart.Header().Get("Set-Cookie"))
	}

	// 2. Re-enable sandbox tour and verify recovery-status + isolated SandboxSchoolID token issuance
	authHandler.SetSandboxTourEnabled(true)
	recStatusEnabled := httptest.NewRecorder()
	engine.ServeHTTP(recStatusEnabled, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	var statusEnabledBody map[string]any
	_ = json.Unmarshal(recStatusEnabled.Body.Bytes(), &statusEnabledBody)
	if enabled, _ := statusEnabledBody["sandboxTourEnabled"].(bool); !enabled {
		t.Fatalf("expected sandboxTourEnabled=true when explicitly enabled, got %+v", statusEnabledBody)
	}

	var startBody struct {
		User     auth.AuthUser `json:"user"`
		Token    string        `json:"token"`
		ReadOnly bool          `json:"readOnly"`
	}
	for _, role := range []string{"student", "parent", "teacher"} {
		recStart := httptest.NewRecorder()
		reqStart := httptest.NewRequest(http.MethodPost, "/api/auth/sandbox-tour", bytes.NewBufferString(`{"role":"`+role+`"}`))
		reqStart.Header.Set("Content-Type", "application/json")
		engine.ServeHTTP(recStart, reqStart)
		if recStart.Code != http.StatusOK {
			t.Fatalf("expected 200 from sandbox-tour (%s), got %d: %s", role, recStart.Code, recStart.Body.String())
		}
		startBody = struct {
			User     auth.AuthUser `json:"user"`
			Token    string        `json:"token"`
			ReadOnly bool          `json:"readOnly"`
		}{}
		if err := json.Unmarshal(recStart.Body.Bytes(), &startBody); err != nil {
			t.Fatalf("failed to decode sandbox-tour response: %v", err)
		}
		if !startBody.ReadOnly || !startBody.User.IsSandbox || startBody.User.Role != role || startBody.Token == "" {
			t.Fatalf("unexpected sandbox-tour response for %s: %+v", role, startBody)
		}
		if startBody.User.SchoolID != auth.SandboxSchoolID || startBody.User.SchoolID == auth.DefaultSchoolID {
			t.Fatalf("expected isolated SchoolID=%q (not %q) for %s, got %q", auth.SandboxSchoolID, auth.DefaultSchoolID, role, startBody.User.SchoolID)
		}
	}

	// 3. Allowed read endpoints succeed with sandbox token; textbook/document lists return empty sets;
	// sensitive endpoints (search, chunks, textbook pdf) are blocked.
	recGet := httptest.NewRecorder()
	reqGet := httptest.NewRequest(http.MethodGet, "/api/classes", nil)
	reqGet.Header.Set("Authorization", "Bearer "+startBody.Token)
	engine.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("expected GET /api/classes to succeed in sandbox mode, got %d: %s", recGet.Code, recGet.Body.String())
	}

	for _, emptyEndpoint := range []string{"/api/textbooks", "/api/documents"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, emptyEndpoint, nil)
		req.Header.Set("Authorization", "Bearer "+startBody.Token)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 empty list for %s in sandbox mode, got %d: %s", emptyEndpoint, rec.Code, rec.Body.String())
		}
		if bytes.Contains(rec.Body.Bytes(), []byte(auth.DefaultSchoolID)) {
			t.Fatalf("sandbox response for %s must not contain default school data: %s", emptyEndpoint, rec.Body.String())
		}
	}

	for _, blockedRead := range []string{"/api/search?q=test", "/api/documents/doc_1/chunks", "/api/textbooks/tb_1/pdf"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, blockedRead, nil)
		req.Header.Set("Authorization", "Bearer "+startBody.Token)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %s in sandbox mode, got %d: %s", blockedRead, rec.Code, rec.Body.String())
		}
	}

	// Service-level defense-in-depth guards prevent sandbox sessions from reading sch_triedu_01 data
	if anns, err := commSvc.ListAnnouncements(context.Background(), &startBody.User, ""); err != nil || len(anns) != 0 {
		t.Fatalf("expected empty announcements for sandbox user, got len=%d err=%v", len(anns), err)
	}
	if qs, err := twSvc.ListSchoolQuestions(context.Background(), &startBody.User, repository.SchoolQuestionFilter{}); err != nil || len(qs) != 0 {
		t.Fatalf("expected empty school questions for sandbox user, got len=%d err=%v", len(qs), err)
	}
	forgedSandboxUser := &auth.AuthUser{ID: "usr_forged", SchoolID: auth.DefaultSchoolID, Role: "teacher", IsSandbox: true}
	if _, err := commSvc.ListAnnouncements(context.Background(), forgedSandboxUser, ""); err == nil {
		t.Fatalf("expected ListAnnouncements to reject sandbox user bound to DefaultSchoolID")
	}
	if _, err := twSvc.ListSchoolQuestions(context.Background(), forgedSandboxUser, repository.SchoolQuestionFilter{}); err == nil {
		t.Fatalf("expected ListSchoolQuestions to reject sandbox user bound to DefaultSchoolID")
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
