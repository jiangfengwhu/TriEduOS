package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
