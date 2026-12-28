package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/oauth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type wave65HandlerStore struct {
	*multiAccountMemoryStore
	mu         sync.Mutex
	identities []repository.UserIdentityRow
	hasPwd     map[string]bool
	sessionMeta map[string]repository.SessionRow
}

func newWave65HandlerStore() *wave65HandlerStore {
	return &wave65HandlerStore{
		multiAccountMemoryStore: newMultiAccountMemoryStore(),
		hasPwd:                  make(map[string]bool),
		sessionMeta:             make(map[string]repository.SessionRow),
	}
}

func (s *wave65HandlerStore) CreateSessionWithMeta(_ context.Context, id, userID, tokenHash string, expiresAt time.Time, meta auth.SessionMetadata, now time.Time) error {
	_ = s.multiAccountMemoryStore.CreateSession(context.Background(), id, userID, tokenHash, expiresAt)
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := now.UTC()
	s.sessionMeta[id] = repository.SessionRow{
		ID:               id,
		TokenHash:        tokenHash,
		DeviceType:       meta.DeviceType,
		BrowserName:      meta.BrowserName,
		OSName:           meta.OSName,
		ClientIP:         meta.ClientIP,
		UserAgentSummary: meta.UserAgentSummary,
		LastActiveAt:     &ts,
		CreatedAt:        ts,
		ExpiresAt:        expiresAt.UTC(),
	}
	return nil
}

func (s *wave65HandlerStore) ListActiveSessions(_ context.Context, userID string, now time.Time) ([]repository.SessionRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	var out []repository.SessionRow
	for _, row := range s.sessionMeta {
		mem, ok := s.multiAccountMemoryStore.sessions[row.TokenHash]
		if ok && mem.User.ID == userID && mem.RevokedAt == nil && mem.ExpiresAt.After(now) {
			out = append(out, row)
		}
	}
	return out, nil
}

func (s *wave65HandlerStore) RevokeSessionByID(_ context.Context, userID, sessionID string, now time.Time) (*repository.SessionRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	row, ok := s.sessionMeta[sessionID]
	if !ok {
		return nil, nil
	}
	mem, exists := s.multiAccountMemoryStore.sessions[row.TokenHash]
	if !exists || mem.User.ID != userID || mem.RevokedAt != nil {
		return nil, nil
	}
	ts := now.UTC()
	mem.RevokedAt = &ts
	s.multiAccountMemoryStore.sessions[row.TokenHash] = mem
	cp := row
	return &cp, nil
}

func (s *wave65HandlerStore) FindUserIdentity(_ context.Context, provider, providerSubject string) (*repository.UserIdentityRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, it := range s.identities {
		if it.Provider == provider && it.ProviderSubject == providerSubject {
			cp := it
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *wave65HandlerStore) ListUserIdentities(_ context.Context, userID string) ([]repository.UserIdentityRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []repository.UserIdentityRow
	for _, it := range s.identities {
		if it.UserID == userID {
			out = append(out, it)
		}
	}
	return out, nil
}

func (s *wave65HandlerStore) CreateUserIdentity(_ context.Context, row repository.UserIdentityRow) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.identities = append(s.identities, row)
	return nil
}

func (s *wave65HandlerStore) DeleteUserIdentity(_ context.Context, userID, provider string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, it := range s.identities {
		if it.UserID == userID && it.Provider == provider {
			s.identities = append(s.identities[:i], s.identities[i+1:]...)
			return true, nil
		}
	}
	return false, nil
}

func (s *wave65HandlerStore) HasPasswordCredential(_ context.Context, userID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hasPwd[userID], nil
}

func (s *wave65HandlerStore) DeleteUserCredentials(_ context.Context, userID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	had := s.hasPwd[userID]
	s.hasPwd[userID] = false
	for email, rec := range s.multiAccountMemoryStore.usersByMail {
		if rec.User.ID == userID {
			if rec.PasswordHash != "" {
				had = true
			}
			rec.PasswordHash = ""
			rec.PasswordSalt = ""
			rec.Iterations = 0
			s.multiAccountMemoryStore.usersByMail[email] = rec
		}
	}
	return had, nil
}

func (s *wave65HandlerStore) FindUserWithCredentialsByEmail(_ context.Context, lowerEmail string) (*repository.UserWithCredentials, error) {
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	rec, ok := s.multiAccountMemoryStore.usersByMail[lowerEmail]
	if !ok || rec.PasswordHash == "" {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (s *wave65HandlerStore) RevokeUserSessions(_ context.Context, userID, exceptTokenHash string, now time.Time) error {
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	ts := now.UTC()
	for h, row := range s.multiAccountMemoryStore.sessions {
		if row.User.ID == userID && row.RevokedAt == nil && (exceptTokenHash == "" || h != exceptTokenHash) {
			row.RevokedAt = &ts
		}
	}
	return nil
}

func (s *wave65HandlerStore) FindActiveUserByID(_ context.Context, userID string) (*auth.AuthUser, error) {
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	for _, rec := range s.multiAccountMemoryStore.usersByMail {
		if rec.User.ID == userID && rec.Status == "active" {
			cp := rec.User
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *wave65HandlerStore) FindActiveUserByEmail(_ context.Context, lowerEmail string) (*auth.AuthUser, error) {
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	rec, ok := s.multiAccountMemoryStore.usersByMail[lowerEmail]
	if !ok || rec.Status != "active" {
		return nil, nil
	}
	cp := rec.User
	return &cp, nil
}

func (s *wave65HandlerStore) EmailExists(_ context.Context, lowerEmail string) (bool, error) {
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	_, ok := s.multiAccountMemoryStore.usersByMail[lowerEmail]
	return ok, nil
}

func (s *wave65HandlerStore) EnsureDefaultSchool(_ context.Context) (string, error) {
	return "sch_01", nil
}

func (s *wave65HandlerStore) CreateUserWithCredentials(_ context.Context, user auth.AuthUser, _ string, cred auth.PasswordHashResult) error {
	s.mu.Lock()
	s.hasPwd[user.ID] = true
	s.mu.Unlock()
	s.multiAccountMemoryStore.mu.Lock()
	defer s.multiAccountMemoryStore.mu.Unlock()
	s.multiAccountMemoryStore.usersByMail[user.Email] = &repository.UserWithCredentials{
		User:         user,
		Status:       "active",
		PasswordHash: cred.Hash,
		PasswordSalt: cred.Salt,
		Iterations:   cred.Iterations,
	}
	return nil
}

func TestHandler_SingleSessionRevocationAndOAuthEndpoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := newWave65HandlerStore()
	teacher := auth.AuthUser{
		ID: "usr_h_teacher", SchoolID: "sch_01", Email: "ht@school.edu",
		DisplayName: "高老师", Role: "teacher",
	}
	store.seedUser(teacher, "Password123!")
	store.hasPwd[teacher.ID] = true

	mockIdP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`))
			payload, _ := json.Marshal(map[string]any{
				"sub":            "google-h-1",
				"email":          "ht@school.edu",
				"email_verified": true,
				"name":           "高老师",
			})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "tok-1",
				"id_token":     header + "." + base64.RawURLEncoding.EncodeToString(payload) + ".sig",
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":            "google-h-1",
				"email":          "ht@school.edu",
				"email_verified": true,
				"name":           "高老师",
			})
		}
	}))
	defer mockIdP.Close()

	authSvc := service.NewAuthServiceWithStores(store, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, store)
	reg := oauth.NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "http://127.0.0.1:8787",
		Google: config.OAuthProviderConfig{
			ClientID:     "cid",
			ClientSecret: "csec",
			AuthURL:      mockIdP.URL + "/auth",
			TokenURL:     mockIdP.URL + "/token",
			UserInfoURL:  mockIdP.URL + "/userinfo",
		},
	}, mockIdP.Client())
	oauthSvc := service.NewOAuthService(reg, oauth.NewStateStore(5*time.Minute), store, authSvc)

	h := NewAuthHandler(authSvc, authenticator, false, nil, "http://127.0.0.1:8787", nil)
	h.SetOAuthService(oauthSvc)

	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		ctx := service.WithAuditRequestMeta(c.Request.Context(), service.AuditRequestMeta{
			IPAddress: c.ClientIP(),
			UserAgent: c.Request.UserAgent(),
		})
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	h.RegisterRoutes(engine.Group("/api"))

	// 1. GET /api/auth/oauth/providers returns google
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/providers", nil)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"google"`) {
		t.Fatalf("expected google provider, got status=%d body=%s", w.Code, w.Body.String())
	}

	// 2. Issue two sessions for teacher and verify GET /api/auth/sessions returns metadata
	ctxA := service.WithAuditRequestMeta(context.Background(), service.AuditRequestMeta{
		IPAddress: "192.168.1.50",
		UserAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36",
	})
	tokA, _ := authSvc.IssueSessionForUser(ctxA, teacher.ID)
	tokB, _ := authSvc.IssueSessionForUser(ctxA, teacher.ID)

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/sessions", nil)
	req.Header.Set("Authorization", "Bearer "+tokA)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/sessions failed: status=%d body=%s", w.Code, w.Body.String())
	}
	var sessResp service.ActiveSessionsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &sessResp); err != nil {
		t.Fatalf("decode sessions failed: %v", err)
	}
	if len(sessResp.Sessions) != 2 {
		t.Fatalf("expected 2 sessions, got %d", len(sessResp.Sessions))
	}
	var currentID, otherID string
	for _, s := range sessResp.Sessions {
		if s.IsCurrent {
			currentID = s.ID
		} else {
			otherID = s.ID
		}
	}

	// 3. DELETE /api/auth/sessions/:otherID revokes other session without clearing current cookie
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodDelete, "/api/auth/sessions/"+otherID, nil)
	req.Header.Set("Authorization", "Bearer "+tokA)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("DELETE other session failed: status=%d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Header().Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("did not expect current session cookie to be cleared when revoking other device")
	}

	// Verify tokB is now invalidated immediately
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+tokB)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected revoked session tokB to get 401, got %d", w.Code)
	}

	// 4. DELETE /api/auth/sessions/:currentID clears session cookie
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodDelete, "/api/auth/sessions/"+currentID, nil)
	req.Header.Set("Authorization", "Bearer "+tokA)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("DELETE current session failed: status=%d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Header().Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("expected current session cookie to be cleared, got Set-Cookie=%q", w.Header().Get("Set-Cookie"))
	}
}

func findCookieByName(resp *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, ck := range resp.Result().Cookies() {
		if ck.Name == name {
			return ck
		}
	}
	return nil
}

func findSetCookieHeader(resp *httptest.ResponseRecorder, name string) string {
	for _, raw := range resp.Header().Values("Set-Cookie") {
		if strings.HasPrefix(raw, name+"=") {
			return raw
		}
	}
	return ""
}

func TestHandler_OAuthSecurity_CSRFBinding_BindHijack_AndAutoLinkCleanup(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := newWave65HandlerStore()
	userA := auth.AuthUser{
		ID: "usr_sec_a", SchoolID: "sch_01", Email: "usera@school.edu",
		DisplayName: "用户A", Role: "student",
	}
	userB := auth.AuthUser{
		ID: "usr_sec_b", SchoolID: "sch_01", Email: "userb@school.edu",
		DisplayName: "用户B", Role: "student",
	}
	store.seedUser(userA, "PasswordA123!")
	store.seedUser(userB, "PasswordB123!")
	store.hasPwd[userA.ID] = true
	store.hasPwd[userB.ID] = true

	var (
		idpSub           = "google-sec-sub-1"
		idpEmail         = "usera@school.edu"
		idpEmailVerified = true
		idpNonce         = ""
	)
	mockIdP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`))
			payload, _ := json.Marshal(map[string]any{
				"sub":            idpSub,
				"email":          idpEmail,
				"email_verified": idpEmailVerified,
				"name":           "OAuth User",
				"nonce":          idpNonce,
			})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "tok-sec",
				"id_token":     header + "." + base64.RawURLEncoding.EncodeToString(payload) + ".sig",
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":            idpSub,
				"email":          idpEmail,
				"email_verified": idpEmailVerified,
				"name":           "OAuth User",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockIdP.Close()

	authSvc := service.NewAuthServiceWithStores(store, nil)
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, store)
	reg := oauth.NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "https://eduos.example.com",
		Google: config.OAuthProviderConfig{
			ClientID:     "cid",
			ClientSecret: "csec",
			AuthURL:      mockIdP.URL + "/auth",
			TokenURL:     mockIdP.URL + "/token",
			UserInfoURL:  mockIdP.URL + "/userinfo",
		},
	}, mockIdP.Client())
	oauthSvc := service.NewOAuthService(reg, oauth.NewStateStore(5*time.Minute), store, authSvc)

	h := NewAuthHandler(authSvc, authenticator, false, nil, "https://eduos.example.com", nil)
	h.SetOAuthService(oauthSvc)

	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		ctx := service.WithAuditRequestMeta(c.Request.Context(), service.AuditRequestMeta{
			IPAddress: c.ClientIP(),
			UserAgent: c.Request.UserAgent(),
		})
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	h.RegisterRoutes(engine.Group("/api"))

	tokA, _ := authSvc.IssueSessionForUser(context.Background(), userA.ID)
	tokB, _ := authSvc.IssueSessionForUser(context.Background(), userB.ID)

	// 1. StartOAuth sets HttpOnly SameSite=Lax Secure (under HTTPS) Path=/api/auth/oauth cookie and hides token from JSON
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?format=json&returnTo=/overview", nil)
	req.Header.Set("X-Forwarded-Proto", "https")
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("StartOAuth failed: status=%d body=%s", w.Code, w.Body.String())
	}
	rawSetCookie := findSetCookieHeader(w, auth.DefaultOAuthStateCookieName)
	for _, want := range []string{"HttpOnly", "SameSite=Lax", "Path=/api/auth/oauth", "Max-Age=300", "Secure"} {
		if !strings.Contains(rawSetCookie, want) {
			t.Fatalf("expected %q in StartOAuth Set-Cookie %q", want, rawSetCookie)
		}
	}
	stateCookie := findCookieByName(w, auth.DefaultOAuthStateCookieName)
	if stateCookie == nil || stateCookie.Value == "" {
		t.Fatalf("expected non-empty oauth state cookie")
	}
	if strings.Contains(w.Body.String(), stateCookie.Value) {
		t.Fatalf("StartOAuth JSON response must not leak binding token plaintext")
	}
	var startResp struct {
		AuthURL string `json:"authUrl"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &startResp); err != nil {
		t.Fatalf("decode StartOAuth response failed: %v", err)
	}
	parsedAuthURL, err := url.Parse(startResp.AuthURL)
	if err != nil {
		t.Fatalf("parse authUrl failed: %v", err)
	}
	loginState := parsedAuthURL.Query().Get("state")
	idpNonce = parsedAuthURL.Query().Get("nonce")

	// 2. Cross-browser login CSRF (missing cookie) MUST fail, clear state cookie, and NOT touch session/vault cookies
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?code=code-csrf&state="+url.QueryEscape(loginState), nil)
	req.AddCookie(&http.Cookie{Name: auth.DefaultSessionCookieName, Value: tokB})
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusFound || !strings.Contains(w.Header().Get("Location"), "oauth_error=OAUTH_STATE_INVALID") {
		t.Fatalf("expected redirect with OAUTH_STATE_INVALID on missing CSRF cookie, got status=%d loc=%q", w.Code, w.Header().Get("Location"))
	}
	if findSetCookieHeader(w, auth.DefaultSessionCookieName) != "" || findSetCookieHeader(w, auth.DefaultAccountVaultCookieName) != "" {
		t.Fatalf("CSRF-rejected callback must not modify session or vault cookies, got Set-Cookie=%v", w.Header().Values("Set-Cookie"))
	}
	if !strings.Contains(findSetCookieHeader(w, auth.DefaultOAuthStateCookieName), "Max-Age=0") {
		t.Fatalf("expected failed callback to clear oauth state cookie, got Set-Cookie=%v", w.Header().Values("Set-Cookie"))
	}

	// 3. Wrong CSRF cookie on login callback MUST also fail (JSON mode)
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?format=json", nil)
	engine.ServeHTTP(w, req)
	_ = json.Unmarshal(w.Body.Bytes(), &startResp)
	parsedAuthURL, _ = url.Parse(startResp.AuthURL)
	loginState2 := parsedAuthURL.Query().Get("state")

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?format=json&code=code-wrong&state="+url.QueryEscape(loginState2), nil)
	req.AddCookie(&http.Cookie{Name: auth.DefaultOAuthStateCookieName, Value: "wrong-cookie-value"})
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "OAUTH_STATE_INVALID") {
		t.Fatalf("expected 400 OAUTH_STATE_INVALID on wrong CSRF cookie, got status=%d body=%s", w.Code, w.Body.String())
	}
	if findSetCookieHeader(w, auth.DefaultSessionCookieName) != "" {
		t.Fatalf("wrong CSRF cookie callback must not set session cookie")
	}

	// 4. Account bind hijacking: User A starts bind, User B triggers callback -> rejected, no user_identities created
	startBind := func() (string, *http.Cookie, string) {
		bw := httptest.NewRecorder()
		breq := httptest.NewRequest(http.MethodPost, "/api/auth/identities/google/bind/start?returnTo=/settings", nil)
		breq.AddCookie(&http.Cookie{Name: auth.DefaultSessionCookieName, Value: tokA})
		engine.ServeHTTP(bw, breq)
		if bw.Code != http.StatusOK {
			t.Fatalf("StartOAuthBind failed: status=%d body=%s", bw.Code, bw.Body.String())
		}
		bCookie := findCookieByName(bw, auth.DefaultOAuthStateCookieName)
		if bCookie == nil || bCookie.Value == "" {
			t.Fatalf("expected oauth state cookie from StartOAuthBind")
		}
		if strings.Contains(bw.Body.String(), bCookie.Value) {
			t.Fatalf("StartOAuthBind JSON must not leak binding token")
		}
		var bResp struct {
			AuthURL string `json:"authUrl"`
		}
		_ = json.Unmarshal(bw.Body.Bytes(), &bResp)
		u, _ := url.Parse(bResp.AuthURL)
		return u.Query().Get("state"), bCookie, u.Query().Get("nonce")
	}

	// 4a. Unauthenticated browser triggers bind callback -> 401 OAUTH_BIND_SESSION_REQUIRED
	bindState1, bindCookie1, bindNonce1 := startBind()
	idpNonce = bindNonce1
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?format=json&code=bind-unauth&state="+url.QueryEscape(bindState1), nil)
	req.AddCookie(bindCookie1)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "OAUTH_BIND_SESSION_REQUIRED") {
		t.Fatalf("expected 401 OAUTH_BIND_SESSION_REQUIRED for unauthenticated bind callback, got status=%d body=%s", w.Code, w.Body.String())
	}

	// 4b. User B browser triggers bind callback -> 403 OAUTH_BIND_USER_MISMATCH
	bindState2, bindCookie2, bindNonce2 := startBind()
	idpNonce = bindNonce2
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?format=json&code=bind-userb&state="+url.QueryEscape(bindState2), nil)
	req.AddCookie(bindCookie2)
	req.AddCookie(&http.Cookie{Name: auth.DefaultSessionCookieName, Value: tokB})
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "OAUTH_BIND_USER_MISMATCH") {
		t.Fatalf("expected 403 OAUTH_BIND_USER_MISMATCH when user B triggers user A bind callback, got status=%d body=%s", w.Code, w.Body.String())
	}
	if idents, _ := store.ListUserIdentities(context.Background(), userA.ID); len(idents) != 0 {
		t.Fatalf("expected no user_identities after blocked bind attempts, got %+v", idents)
	}

	// 4c. Same browser as User A completes bind flow normally -> 302 /settings?oauth_bound=google
	bindState3, bindCookie3, bindNonce3 := startBind()
	idpNonce = bindNonce3
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?code=bind-ok&state="+url.QueryEscape(bindState3), nil)
	req.AddCookie(bindCookie3)
	req.AddCookie(&http.Cookie{Name: auth.DefaultSessionCookieName, Value: tokA})
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/settings?oauth_bound=google" {
		t.Fatalf("expected successful bind redirect to /settings?oauth_bound=google, got status=%d loc=%q", w.Code, w.Header().Get("Location"))
	}
	if !strings.Contains(findSetCookieHeader(w, auth.DefaultOAuthStateCookieName), "Max-Age=0") {
		t.Fatalf("expected successful bind callback to clear oauth state cookie")
	}
	if idents, _ := store.ListUserIdentities(context.Background(), userA.ID); len(idents) != 1 {
		t.Fatalf("expected 1 bound identity for userA, got %+v", idents)
	}

	// 5. Pre-registered unverified student account auto-linked via verified OAuth:
	// prior registration session MUST return 401 and old password MUST fail login.
	regBody := `{"email":"prereg.student@school.edu","password":"AttackerPassword123!","displayName":"预注册学生","role":"student"}`
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewBufferString(regBody))
	req.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("POST /api/auth/register failed: status=%d body=%s", w.Code, w.Body.String())
	}
	preRegSessionCookie := findCookieByName(w, auth.DefaultSessionCookieName)
	if preRegSessionCookie == nil || preRegSessionCookie.Value == "" {
		t.Fatalf("expected session cookie from register")
	}

	// Sanity check: pre-registered session works before OAuth auto-link
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.AddCookie(preRegSessionCookie)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected pre-reg session to access /api/auth/me before OAuth login, got %d", w.Code)
	}

	// Real email owner logs in via verified Google OAuth
	idpSub = "google-real-owner-sub"
	idpEmail = "prereg.student@school.edu"
	idpEmailVerified = true

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?format=json&returnTo=/student", nil)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("StartOAuth for real owner failed: status=%d", w.Code)
	}
	ownerStateCookie := findCookieByName(w, auth.DefaultOAuthStateCookieName)
	_ = json.Unmarshal(w.Body.Bytes(), &startResp)
	parsedAuthURL, _ = url.Parse(startResp.AuthURL)
	ownerState := parsedAuthURL.Query().Get("state")
	idpNonce = parsedAuthURL.Query().Get("nonce")

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/callback?code=real-owner-code&state="+url.QueryEscape(ownerState), nil)
	req.AddCookie(ownerStateCookie)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/student" {
		t.Fatalf("expected real owner OAuth login redirect to /student, got status=%d loc=%q", w.Code, w.Header().Get("Location"))
	}
	newOwnerSessionCookie := findCookieByName(w, auth.DefaultSessionCookieName)
	if newOwnerSessionCookie == nil || newOwnerSessionCookie.Value == "" {
		t.Fatalf("expected new session cookie for real owner after OAuth login")
	}

	// New OAuth session works
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.AddCookie(newOwnerSessionCookie)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected new OAuth session to access /api/auth/me, got %d", w.Code)
	}

	// Prior registration session MUST immediately return 401 Unauthorized
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.AddCookie(preRegSessionCookie)
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected prior registration session to be revoked (401), got %d body=%s", w.Code, w.Body.String())
	}

	// Original registration password MUST NOT work for login anymore
	loginBody := `{"email":"prereg.student@school.edu","password":"AttackerPassword123!"}`
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(loginBody))
	req.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected old pre-registered password login to fail with 401, got %d body=%s", w.Code, w.Body.String())
	}
}
