package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubMailer struct {
	configured bool
	provider   string
	sendErr    error
	mu         sync.Mutex
	sent       []mail.Message
}

func (s *stubMailer) Provider() string { return s.provider }
func (s *stubMailer) IsConfigured() bool {
	return s.configured
}
func (s *stubMailer) Send(_ context.Context, msg mail.Message) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sendErr != nil {
		return s.sendErr
	}
	s.sent = append(s.sent, msg)
	return nil
}

type handlerTestAuthStore struct {
	service.AuthStore
	mu           sync.Mutex
	usersByEmail map[string]*auth.AuthUser
	usersByID    map[string]*auth.AuthUser
	createdCount int
}

func (h *handlerTestAuthStore) FindActiveUserByEmail(_ context.Context, lowerEmail string) (*auth.AuthUser, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	u, ok := h.usersByEmail[lowerEmail]
	if !ok {
		return nil, nil
	}
	cp := *u
	return &cp, nil
}

func (h *handlerTestAuthStore) FindActiveUserByID(_ context.Context, userID string) (*auth.AuthUser, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	u, ok := h.usersByID[userID]
	if !ok {
		return nil, nil
	}
	cp := *u
	return &cp, nil
}

func (h *handlerTestAuthStore) CreatePasswordResetToken(_ context.Context, _, _, _ string, _ time.Time) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.createdCount++
	return nil
}

func (h *handlerTestAuthStore) ReplacePasswordResetToken(_ context.Context, _, _, _ string, _, _ time.Time) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.createdCount++
	return nil
}

type handlerTestClassStore struct {
	allowed map[string]bool
}

func (h *handlerTestClassStore) IsTeacherOfStudent(_ context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if user != nil && user.Role == "admin" {
		return true, nil
	}
	return h.allowed[user.ID+":"+studentID], nil
}

type handlerTestSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *handlerTestSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	u, ok := s.users[auth.HashSessionToken(rawToken)]
	if !ok {
		return nil, nil
	}
	cp := *u
	return &cp, nil
}

func newHandlerTestEngine(mailer mail.Mailer, store *handlerTestAuthStore, classStore *handlerTestClassStore, sessionUsers map[string]*auth.AuthUser) *gin.Engine {
	gin.SetMode(gin.TestMode)
	authSvc := service.NewAuthServiceWithStores(store, classStore)
	authenticator := auth.NewAuthenticator("trieduos_session", &handlerTestSessionStore{users: sessionUsers})
	h := NewAuthHandler(authSvc, authenticator, false, mailer, "https://eduos.example.com", nil)
	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)
	return engine
}

func TestForgotPasswordUnconfiguredReturns503AndNoOrphanToken(t *testing.T) {
	stu := &auth.AuthUser{
		ID:              "usr_stu_1",
		SchoolID:        "sch_1",
		Email:           "stu@school.edu",
		DisplayName:     "张同学",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}
	store := &handlerTestAuthStore{
		usersByEmail: map[string]*auth.AuthUser{"stu@school.edu": stu},
		usersByID:    map[string]*auth.AuthUser{stu.ID: stu},
	}
	mailer := &stubMailer{configured: false, provider: "none"}
	engine := newHandlerTestEngine(mailer, store, &handlerTestClassStore{}, nil)

	// Probe recovery-status
	probeRec := httptest.NewRecorder()
	engine.ServeHTTP(probeRec, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	if probeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for recovery-status, got %d", probeRec.Code)
	}
	var probeBody map[string]any
	_ = json.Unmarshal(probeRec.Body.Bytes(), &probeBody)
	if enabled, _ := probeBody["emailResetEnabled"].(bool); enabled {
		t.Fatalf("expected emailResetEnabled=false when mailer unconfigured")
	}

	// Submit forgot-password -> 503 MAIL_SERVICE_UNCONFIGURED
	req := httptest.NewRequest(http.MethodPost, "/api/auth/forgot-password", bytes.NewBufferString(`{"email":"stu@school.edu"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "MAIL_SERVICE_UNCONFIGURED") {
		t.Fatalf("expected MAIL_SERVICE_UNCONFIGURED in body, got %s", rec.Body.String())
	}
	if store.createdCount != 0 {
		t.Fatalf("expected zero orphan tokens created when mail service unconfigured, got %d", store.createdCount)
	}
}

func TestForgotPasswordConfiguredDeliversEmailAndHandlesFailure(t *testing.T) {
	stu := &auth.AuthUser{
		ID:              "usr_stu_1",
		SchoolID:        "sch_1",
		Email:           "stu@school.edu",
		DisplayName:     "张同学",
		Role:            "student",
		PreferredLocale: "zh-CN",
	}
	store := &handlerTestAuthStore{
		usersByEmail: map[string]*auth.AuthUser{"stu@school.edu": stu},
		usersByID:    map[string]*auth.AuthUser{stu.ID: stu},
	}
	mailer := &stubMailer{configured: true, provider: "resend"}
	engine := newHandlerTestEngine(mailer, store, &handlerTestClassStore{}, nil)

	// 1. Registered user -> sends real email containing /#resetToken=
	req := httptest.NewRequest(http.MethodPost, "/api/auth/forgot-password", bytes.NewBufferString(`{"email":"stu@school.edu"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if len(mailer.sent) != 1 {
		t.Fatalf("expected 1 email sent, got %d", len(mailer.sent))
	}
	if !strings.Contains(mailer.sent[0].TextBody, "https://eduos.example.com/#resetToken=") {
		t.Fatalf("expected fragment reset URL in email body, got: %s", mailer.sent[0].TextBody)
	}

	// 2. Unregistered email -> uniform 200 OK, no email sent
	req2 := httptest.NewRequest(http.MethodPost, "/api/auth/forgot-password", bytes.NewBufferString(`{"email":"nobody@school.edu"}`))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	engine.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected uniform 200 for unknown email, got %d", rec2.Code)
	}
	if len(mailer.sent) != 1 {
		t.Fatalf("expected no additional email sent for unknown address")
	}

	// 3. Mail delivery failure -> 503 MAIL_DELIVERY_FAILED
	mailer.sendErr = errors.New("upstream smtp connection refused")
	req3 := httptest.NewRequest(http.MethodPost, "/api/auth/forgot-password", bytes.NewBufferString(`{"email":"stu@school.edu"}`))
	req3.Header.Set("Content-Type", "application/json")
	rec3 := httptest.NewRecorder()
	engine.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on delivery error, got %d: %s", rec3.Code, rec3.Body.String())
	}
	if !strings.Contains(rec3.Body.String(), "MAIL_DELIVERY_FAILED") {
		t.Fatalf("expected MAIL_DELIVERY_FAILED in response, got %s", rec3.Body.String())
	}
}

func TestIssueStudentResetTokenEndpointAuthz(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_1", SchoolID: "sch_1", Role: "teacher", DisplayName: "张老师"}
	parent := &auth.AuthUser{ID: "usr_parent_1", SchoolID: "sch_1", Role: "parent", DisplayName: "家长"}
	student := &auth.AuthUser{ID: "usr_stu_1", SchoolID: "sch_1", Role: "student", Email: "stu1@school.edu", DisplayName: "李明", DisplayNameEn: "Li Ming"}

	store := &handlerTestAuthStore{
		usersByEmail: map[string]*auth.AuthUser{student.Email: student},
		usersByID: map[string]*auth.AuthUser{
			teacher.ID: teacher,
			parent.ID:  parent,
			student.ID: student,
		},
	}
	classStore := &handlerTestClassStore{
		allowed: map[string]bool{"usr_teacher_1:usr_stu_1": true},
	}
	sessionUsers := map[string]*auth.AuthUser{
		auth.HashSessionToken("teacher-tok"): teacher,
		auth.HashSessionToken("parent-tok"):  parent,
	}
	engine := newHandlerTestEngine(&stubMailer{configured: false}, store, classStore, sessionUsers)

	// Unauthenticated -> 401
	unauthRec := httptest.NewRecorder()
	engine.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodPost, "/api/auth/admin/students/usr_stu_1/reset-token", nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated request, got %d", unauthRec.Code)
	}

	// Parent -> 403
	parentReq := httptest.NewRequest(http.MethodPost, "/api/auth/admin/students/usr_stu_1/reset-token", nil)
	parentReq.Header.Set("Authorization", "Bearer parent-tok")
	parentRec := httptest.NewRecorder()
	engine.ServeHTTP(parentRec, parentReq)
	if parentRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent role, got %d", parentRec.Code)
	}

	// Homeroom teacher -> 201 Created with token and resetUrl
	teacherReq := httptest.NewRequest(http.MethodPost, "/api/auth/admin/students/usr_stu_1/reset-token", nil)
	teacherReq.Header.Set("Authorization", "Bearer teacher-tok")
	teacherRec := httptest.NewRecorder()
	engine.ServeHTTP(teacherRec, teacherReq)
	if teacherRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for homeroom teacher, got %d: %s", teacherRec.Code, teacherRec.Body.String())
	}
	var res service.IssuedStudentResetToken
	if err := json.Unmarshal(teacherRec.Body.Bytes(), &res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if res.StudentID != student.ID || res.Token == "" || !strings.Contains(res.ResetURL, "/#resetToken="+res.Token) {
		t.Fatalf("unexpected issued student reset token response: %+v", res)
	}
}

func TestDemoLoginDisabledByDefaultInProductionAndExposedInRecoveryStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &handlerTestAuthStore{}
	authSvc := service.NewAuthServiceWithStores(store, &handlerTestClassStore{})
	authenticator := auth.NewAuthenticator("trieduos_session", &handlerTestSessionStore{})

	// Production handler: demo login disabled by default
	prodHandler := NewAuthHandler(authSvc, authenticator, true, &stubMailer{configured: false}, "https://eduos.example.com", nil)
	engine := gin.New()
	prodHandler.RegisterRoutes(engine.Group("/api"))

	// recovery-status reports demoLoginEnabled=false
	statusRec := httptest.NewRecorder()
	engine.ServeHTTP(statusRec, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	if statusRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for recovery-status, got %d", statusRec.Code)
	}
	var statusBody map[string]any
	_ = json.Unmarshal(statusRec.Body.Bytes(), &statusBody)
	if enabled, ok := statusBody["demoLoginEnabled"].(bool); !ok || enabled {
		t.Fatalf("expected demoLoginEnabled=false in production, got %#v", statusBody["demoLoginEnabled"])
	}

	// POST /api/auth/demo -> 403 DEMO_LOGIN_DISABLED
	req := httptest.NewRequest(http.MethodPost, "/api/auth/demo", bytes.NewBufferString(`{"role":"teacher"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when demo login disabled in production, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "DEMO_LOGIN_DISABLED") {
		t.Fatalf("expected DEMO_LOGIN_DISABLED error code, got %s", rec.Body.String())
	}

	// Explicit override enables demoLoginEnabled in recovery-status
	prodHandler.SetDemoLoginEnabled(true)
	statusRec2 := httptest.NewRecorder()
	engine.ServeHTTP(statusRec2, httptest.NewRequest(http.MethodGet, "/api/auth/recovery-status", nil))
	_ = json.Unmarshal(statusRec2.Body.Bytes(), &statusBody)
	if enabled, ok := statusBody["demoLoginEnabled"].(bool); !ok || !enabled {
		t.Fatalf("expected demoLoginEnabled=true after SetDemoLoginEnabled(true), got %#v", statusBody["demoLoginEnabled"])
	}
}

func TestAuthHandler_Session_OptionalAuthNo401(t *testing.T) {
	sessionToken := "session-check-token"
	teacher := &auth.AuthUser{
		ID:          "usr_teacher_session",
		Email:       "teacher.session@school.edu",
		Role:        "teacher",
		DisplayName: "Session Teacher",
		SchoolID:    "sch_01",
	}
	engine := newHandlerTestEngine(
		&stubMailer{},
		&handlerTestAuthStore{},
		&handlerTestClassStore{},
		map[string]*auth.AuthUser{
			auth.HashSessionToken(sessionToken): teacher,
		},
	)

	// 1. Unauthenticated request returns 200 with authenticated=false, user=nil
	recAnon := httptest.NewRecorder()
	engine.ServeHTTP(recAnon, httptest.NewRequest(http.MethodGet, "/api/auth/session", nil))
	if recAnon.Code != http.StatusOK {
		t.Fatalf("expected 200 for unauthenticated GET /api/auth/session, got %d: %s", recAnon.Code, recAnon.Body.String())
	}
	var anonBody map[string]any
	if err := json.Unmarshal(recAnon.Body.Bytes(), &anonBody); err != nil {
		t.Fatalf("unmarshal unauthenticated session body: %v", err)
	}
	if authFlag, ok := anonBody["authenticated"].(bool); !ok || authFlag {
		t.Fatalf("expected authenticated=false, got %#v", anonBody["authenticated"])
	}
	if anonBody["user"] != nil {
		t.Fatalf("expected user=nil when unauthenticated, got %#v", anonBody["user"])
	}
	capsAnon, ok := anonBody["capabilities"].(map[string]any)
	if !ok {
		t.Fatalf("expected capabilities object in unauthenticated /api/auth/session, got %#v", anonBody["capabilities"])
	}
	if _, ok := capsAnon["demoLoginEnabled"].(bool); !ok {
		t.Fatalf("expected boolean capabilities.demoLoginEnabled, got %#v", capsAnon["demoLoginEnabled"])
	}
	if _, ok := capsAnon["sandboxTourEnabled"].(bool); !ok {
		t.Fatalf("expected boolean capabilities.sandboxTourEnabled, got %#v", capsAnon["sandboxTourEnabled"])
	}
	if len(capsAnon) != 2 {
		t.Fatalf("expected only non-sensitive boolean capabilities, got %#v", capsAnon)
	}

	// 2. Authenticated request returns 200 with authenticated=true and user payload
	reqAuth := httptest.NewRequest(http.MethodGet, "/api/auth/session", nil)
	reqAuth.Header.Set("Authorization", "Bearer "+sessionToken)
	recAuth := httptest.NewRecorder()
	engine.ServeHTTP(recAuth, reqAuth)
	if recAuth.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated GET /api/auth/session, got %d: %s", recAuth.Code, recAuth.Body.String())
	}
	var authBody map[string]any
	if err := json.Unmarshal(recAuth.Body.Bytes(), &authBody); err != nil {
		t.Fatalf("unmarshal authenticated session body: %v", err)
	}
	if authFlag, ok := authBody["authenticated"].(bool); !ok || !authFlag {
		t.Fatalf("expected authenticated=true, got %#v", authBody["authenticated"])
	}
	userMap, ok := authBody["user"].(map[string]any)
	if !ok || userMap["id"] != teacher.ID {
		t.Fatalf("expected authenticated user %q, got %#v", teacher.ID, authBody["user"])
	}
	capsAuth, ok := authBody["capabilities"].(map[string]any)
	if !ok {
		t.Fatalf("expected capabilities object in authenticated /api/auth/session, got %#v", authBody["capabilities"])
	}
	if _, ok := capsAuth["demoLoginEnabled"].(bool); !ok {
		t.Fatalf("expected boolean capabilities.demoLoginEnabled, got %#v", capsAuth["demoLoginEnabled"])
	}

	// 3. Production default reports demoLoginEnabled=false and SetDemoLoginEnabled(true) flips it to true
	prodRouter := gin.New()
	prodAuth := auth.NewAuthenticator("trieduos_session", &handlerTestSessionStore{})
	prodHandler := NewAuthHandler(nil, prodAuth, true, nil, "https://edu.example.com", nil)
	prodHandler.RegisterRoutes(prodRouter.Group("/api"))

	recProdOff := httptest.NewRecorder()
	prodRouter.ServeHTTP(recProdOff, httptest.NewRequest(http.MethodGet, "/api/auth/session", nil))
	var prodOffBody map[string]any
	if err := json.Unmarshal(recProdOff.Body.Bytes(), &prodOffBody); err != nil {
		t.Fatalf("unmarshal prod off session body: %v", err)
	}
	if caps, ok := prodOffBody["capabilities"].(map[string]any); !ok || caps["demoLoginEnabled"] != false {
		t.Fatalf("expected capabilities.demoLoginEnabled=false in production, got %#v", prodOffBody["capabilities"])
	}

	prodHandler.SetDemoLoginEnabled(true)
	recProdOn := httptest.NewRecorder()
	prodRouter.ServeHTTP(recProdOn, httptest.NewRequest(http.MethodGet, "/api/auth/session", nil))
	var prodOnBody map[string]any
	if err := json.Unmarshal(recProdOn.Body.Bytes(), &prodOnBody); err != nil {
		t.Fatalf("unmarshal prod on session body: %v", err)
	}
	if caps, ok := prodOnBody["capabilities"].(map[string]any); !ok || caps["demoLoginEnabled"] != true {
		t.Fatalf("expected capabilities.demoLoginEnabled=true after override, got %#v", prodOnBody["capabilities"])
	}
}

func TestPublicAuthEndpointsRejectOversizedJSONWith413(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &handlerTestAuthStore{
		usersByEmail: map[string]*auth.AuthUser{},
		usersByID:    map[string]*auth.AuthUser{},
	}
	mailer := &stubMailer{configured: true, provider: "resend"}
	engine := newHandlerTestEngine(mailer, store, &handlerTestClassStore{}, nil)

	pad := strings.Repeat("x", int(middleware.AuthJSONBodyLimitBytes)+128)
	endpoints := []struct {
		path    string
		payload string
	}{
		{"/api/auth/register", `{"email":"reg@school.edu","password":"Password123!","displayName":"Test","role":"student","pad":"` + pad + `"}`},
		{"/api/auth/login", `{"email":"login@school.edu","password":"Password123!","pad":"` + pad + `"}`},
		{"/api/auth/forgot-password", `{"email":"forgot@school.edu","pad":"` + pad + `"}`},
		{"/api/auth/reset-password", `{"token":"tok123","newPassword":"NewPassword123!","pad":"` + pad + `"}`},
	}

	for _, ep := range endpoints {
		t.Run("Middleware_"+ep.path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, ep.path, strings.NewReader(ep.payload))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "PAYLOAD_TOO_LARGE") {
				t.Fatalf("%s expected 413 PAYLOAD_TOO_LARGE, got %d: %s", ep.path, rec.Code, rec.Body.String())
			}

			// Chunked transfer (unknown Content-Length) must also return 413
			chunkedReq := httptest.NewRequest(http.MethodPost, ep.path, io.NopCloser(strings.NewReader(ep.payload)))
			chunkedReq.ContentLength = -1
			chunkedReq.Header.Set("Content-Type", "application/json")
			chunkedRec := httptest.NewRecorder()
			engine.ServeHTTP(chunkedRec, chunkedReq)
			if chunkedRec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(chunkedRec.Body.String(), "PAYLOAD_TOO_LARGE") {
				t.Fatalf("%s (chunked) expected 413 PAYLOAD_TOO_LARGE, got %d: %s", ep.path, chunkedRec.Code, chunkedRec.Body.String())
			}
		})
	}

	// Defense-in-depth: handlers called directly without rate-limit middleware must also enforce 413
	authSvc := service.NewAuthServiceWithStores(store, &handlerTestClassStore{})
	authenticator := auth.NewAuthenticator("trieduos_session", &handlerTestSessionStore{})
	h := NewAuthHandler(authSvc, authenticator, false, mailer, "https://eduos.example.com", nil)
	direct := gin.New()
	direct.POST("/api/auth/register", h.Register)
	direct.POST("/api/auth/login", h.Login)
	direct.POST("/api/auth/forgot-password", h.ForgotPassword)
	direct.POST("/api/auth/reset-password", h.ResetPassword)

	for _, ep := range endpoints {
		t.Run("DirectHandler_"+ep.path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, ep.path, io.NopCloser(strings.NewReader(ep.payload)))
			req.ContentLength = -1
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			direct.ServeHTTP(rec, req)
			if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "PAYLOAD_TOO_LARGE") {
				t.Fatalf("direct %s expected 413 PAYLOAD_TOO_LARGE, got %d: %s", ep.path, rec.Code, rec.Body.String())
			}
		})
	}
}

func TestUpsertAndWriteSessionCookies(t *testing.T) {
	gin.SetMode(gin.TestMode)
	authenticator := auth.NewAuthenticator("trieduos_session", &handlerTestSessionStore{})
	h := NewAuthHandler(nil, authenticator, false, nil, "https://eduos.example.com", nil)

	t.Run("DefaultMaxAgeAndHeaderOrder", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodPost, "https://eduos.example.com/api/auth/login", nil)
		c.Request.Header.Set("X-Forwarded-Proto", "https")

		nextVault := h.upsertAndWriteSessionCookies(c, nil, "usr_1", "tok_1", 0)
		if len(nextVault) != 1 || nextVault[0].UserID != "usr_1" || nextVault[0].Token != "tok_1" {
			t.Fatalf("unexpected nextVault: %#v", nextVault)
		}

		setCookies := rec.Header().Values("Set-Cookie")
		if len(setCookies) != 2 {
			t.Fatalf("expected 2 Set-Cookie headers, got %d: %#v", len(setCookies), setCookies)
		}
		wantSession := auth.BuildSessionCookie("trieduos_session", "tok_1", c.Request)
		wantVault := auth.BuildAccountVaultCookie(nextVault, c.Request)
		if setCookies[0] != wantSession {
			t.Fatalf("first Set-Cookie mismatch:\n got: %s\nwant: %s", setCookies[0], wantSession)
		}
		if setCookies[1] != wantVault {
			t.Fatalf("second Set-Cookie mismatch:\n got: %s\nwant: %s", setCookies[1], wantVault)
		}
		for i, raw := range setCookies {
			if !strings.Contains(raw, "HttpOnly") || !strings.Contains(raw, "SameSite=Lax") || !strings.Contains(raw, "Path=/") || !strings.Contains(raw, "Secure") {
				t.Fatalf("Set-Cookie[%d] missing expected security attributes: %s", i, raw)
			}
		}
	})

	t.Run("CustomMaxAgeForRefreshSession", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/refresh", nil)

		existing := []auth.VaultEntry{{UserID: "usr_1", Token: "old_tok"}}
		nextVault := h.upsertAndWriteSessionCookies(c, existing, "usr_1", "refreshed_tok", 1800)
		if len(nextVault) != 1 || nextVault[0].UserID != "usr_1" || nextVault[0].Token != "refreshed_tok" {
			t.Fatalf("unexpected refreshed nextVault: %#v", nextVault)
		}

		setCookies := rec.Header().Values("Set-Cookie")
		if len(setCookies) != 2 {
			t.Fatalf("expected 2 Set-Cookie headers, got %d", len(setCookies))
		}
		wantSession := auth.BuildSessionCookieWithMaxAge("trieduos_session", "refreshed_tok", 1800, c.Request)
		wantVault := auth.BuildAccountVaultCookie(nextVault, c.Request)
		if setCookies[0] != wantSession {
			t.Fatalf("session Set-Cookie mismatch:\n got: %s\nwant: %s", setCookies[0], wantSession)
		}
		if setCookies[1] != wantVault {
			t.Fatalf("vault Set-Cookie mismatch:\n got: %s\nwant: %s", setCookies[1], wantVault)
		}
		if !strings.Contains(setCookies[0], "Max-Age=1800") {
			t.Fatalf("expected custom Max-Age=1800 in session cookie, got: %s", setCookies[0])
		}
		if strings.Contains(setCookies[0], "Secure") {
			t.Fatalf("did not expect Secure attribute on plain HTTP request: %s", setCookies[0])
		}
	})

	t.Run("SwitchAccountPromotesTargetToFrontOfVault", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/accounts/switch", nil)

		existing := []auth.VaultEntry{
			{UserID: "usr_a", Token: "tok_a"},
			{UserID: "usr_b", Token: "tok_b"},
			{UserID: "usr_c", Token: "tok_c"},
		}
		nextVault := h.upsertAndWriteSessionCookies(c, existing, "usr_b", "tok_b", 0)
		if len(nextVault) != 3 {
			t.Fatalf("expected 3 vault entries, got %d: %#v", len(nextVault), nextVault)
		}
		if nextVault[0].UserID != "usr_b" || nextVault[1].UserID != "usr_a" || nextVault[2].UserID != "usr_c" {
			t.Fatalf("expected usr_b promoted to front [usr_b, usr_a, usr_c], got %#v", nextVault)
		}

		res := rec.Result()
		defer res.Body.Close()
		cookies := res.Cookies()
		if len(cookies) != 2 {
			t.Fatalf("expected 2 parsed cookies, got %d", len(cookies))
		}
		if cookies[0].Name != "trieduos_session" || cookies[0].Value != "tok_b" {
			t.Fatalf("unexpected session cookie: %#v", cookies[0])
		}
		if cookies[1].Name != auth.DefaultAccountVaultCookieName {
			t.Fatalf("unexpected vault cookie name: %s", cookies[1].Name)
		}
		decoded := auth.DecodeAccountVault(cookies[1].Value)
		if len(decoded) != 3 || decoded[0].UserID != "usr_b" || decoded[1].UserID != "usr_a" || decoded[2].UserID != "usr_c" {
			t.Fatalf("decoded vault cookie order mismatch: %#v", decoded)
		}
	})
}

var _ *repository.AuthRepository
