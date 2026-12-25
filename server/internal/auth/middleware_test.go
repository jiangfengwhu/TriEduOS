package auth

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func init() {
	gin.SetMode(gin.TestMode)
}

type memorySessionStore struct {
	sessions map[string]*AuthUser
}

func (m *memorySessionStore) ResolveSession(_ context.Context, rawToken string) (*AuthUser, error) {
	if u, ok := m.sessions[HashSessionToken(rawToken)]; ok {
		return u, nil
	}
	return nil, nil
}

func TestAuthMiddlewareJWT(t *testing.T) {
	const secret = "unit-test-jwt-secret"
	authenticator := NewAuthenticator(secret, DefaultSessionCookieName, nil)

	r := gin.New()
	r.GET("/protected", authenticator.RequireAuth(), func(c *gin.Context) {
		user, ok := CurrentUser(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "missing user"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"userId": user.ID, "role": user.Role})
	})
	r.GET("/teacher-only", authenticator.RequireAuth("teacher"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 1. Missing token -> 401
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/protected", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("missing token: expected 401, got %d", w.Code)
	}

	// 2. Valid JWT via Authorization Bearer -> 200
	validToken, err := SignJWT(JWTClaims{
		Subject:     "usr_student_01",
		SchoolID:    "sch_triedu_01",
		Email:       "zhang.yuhan@trieduos.edu",
		DisplayName: "张宇涵",
		Role:        "student",
		IssuedAt:    time.Now().UTC().Unix(),
		ExpiresAt:   time.Now().UTC().Add(time.Hour).Unix(),
	}, secret)
	if err != nil {
		t.Fatalf("SignJWT: %v", err)
	}

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/protected", nil)
	req.Header.Set("Authorization", "Bearer "+validToken)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("valid Bearer JWT: expected 200, got %d (%s)", w.Code, w.Body.String())
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["userId"] != "usr_student_01" || body["role"] != "student" {
		t.Fatalf("unexpected response body: %s", w.Body.String())
	}

	// 3. Valid JWT via Cookie -> 200
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/protected", nil)
	req.AddCookie(&http.Cookie{Name: DefaultSessionCookieName, Value: validToken})
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("valid Cookie JWT: expected 200, got %d", w.Code)
	}

	// 4. Role forbidden (student accessing teacher-only) -> 403
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/teacher-only", nil)
	req.Header.Set("Authorization", "Bearer "+validToken)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("forbidden role: expected 403, got %d (%s)", w.Code, w.Body.String())
	}

	// 5. Invalid/tampered JWT -> 401
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/protected", nil)
	req.Header.Set("Authorization", "Bearer "+validToken+"tampered")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("tampered JWT: expected 401, got %d", w.Code)
	}

	// 6. Expired JWT -> 401
	expiredToken, err := SignJWT(JWTClaims{
		Subject:   "usr_student_01",
		Role:      "student",
		IssuedAt:  time.Now().UTC().Add(-2 * time.Hour).Unix(),
		ExpiresAt: time.Now().UTC().Add(-time.Hour).Unix(),
	}, secret)
	if err != nil {
		t.Fatalf("SignJWT expired: %v", err)
	}
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/protected", nil)
	req.Header.Set("Authorization", "Bearer "+expiredToken)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expired JWT: expected 401, got %d", w.Code)
	}
}

func TestAuthMiddlewareSessionResolverUnit(t *testing.T) {
	activeToken := "opaque-session-token-active-123"
	store := &memorySessionStore{
		sessions: map[string]*AuthUser{
			HashSessionToken(activeToken): {
				ID:          "usr_teacher_01",
				SchoolID:    "sch_triedu_01",
				Email:       "lin.mei@trieduos.edu",
				DisplayName: "林梅老师",
				Role:        "teacher",
			},
		},
	}

	authenticator := NewAuthenticator("jwt-secret", DefaultSessionCookieName, store)
	r := gin.New()
	r.GET("/me", authenticator.RequireAuth("teacher"), func(c *gin.Context) {
		user, _ := CurrentUser(c)
		c.JSON(http.StatusOK, user)
	})
	r.GET("/optional", authenticator.OptionalAuth(), func(c *gin.Context) {
		user, ok := CurrentUser(c)
		c.JSON(http.StatusOK, gin.H{"authenticated": ok, "user": user})
	})

	// Active session via cookie -> 200
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/me", nil)
	req.AddCookie(&http.Cookie{Name: DefaultSessionCookieName, Value: activeToken})
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("active session cookie: expected 200, got %d (%s)", w.Code, w.Body.String())
	}

	// Unknown session -> 401
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/me", nil)
	req.Header.Set("Authorization", "Bearer unknown-opaque-token")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unknown session: expected 401, got %d", w.Code)
	}

	// OptionalAuth without token -> 200
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/optional", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("optional auth without token: expected 200, got %d", w.Code)
	}
}

func TestAuthMiddlewarePostgresSessionsIntegration(t *testing.T) {
	baseURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if baseURL == "" {
		t.Skip("skipping PostgreSQL session integration test: TEST_DATABASE_URL is not set")
	}

	ctx := context.Background()
	adminPool, err := db.OpenPostgres(ctx, baseURL, db.PoolOptions{MaxConns: 2, MinConns: 0})
	if err != nil {
		t.Fatalf("OpenPostgres admin: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_auth_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = adminPool.Exec(dropCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	u, err := url.Parse(baseURL)
	if err != nil {
		t.Fatalf("parse TEST_DATABASE_URL: %v", err)
	}
	q := u.Query()
	q.Set("search_path", schemaName)
	u.RawQuery = q.Encode()

	pool, err := db.OpenPostgres(ctx, u.String(), db.PoolOptions{MaxConns: 4, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres scoped: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	sessionStore := NewPostgresSessionStore(pool)

	activeToken := "opaque-session-token-active-123"
	expiredToken := "opaque-session-token-expired-456"
	revokedToken := "opaque-session-token-revoked-789"

	futureTime := time.Now().UTC().Add(24 * time.Hour)
	pastTime := time.Now().UTC().Add(-24 * time.Hour)
	nowTime := time.Now().UTC()

	_, err = pool.Exec(ctx, `
INSERT INTO user_sessions (id, user_id, token_hash, expires_at, revoked_at) VALUES
  ('sess_active', 'usr_teacher_01', $1, $2, NULL),
  ('sess_expired', 'usr_teacher_01', $3, $4, NULL),
  ('sess_revoked', 'usr_teacher_01', $5, $6, $7)
`,
		HashSessionToken(activeToken), futureTime,
		HashSessionToken(expiredToken), pastTime,
		HashSessionToken(revokedToken), futureTime, nowTime,
	)
	if err != nil {
		t.Fatalf("insert test sessions: %v", err)
	}

	authenticator := NewAuthenticator("jwt-secret", DefaultSessionCookieName, sessionStore)
	r := gin.New()
	r.GET("/me", authenticator.RequireAuth("teacher"), func(c *gin.Context) {
		user, _ := CurrentUser(c)
		c.JSON(http.StatusOK, user)
	})

	// Active session via cookie -> 200
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/me", nil)
	req.AddCookie(&http.Cookie{Name: DefaultSessionCookieName, Value: activeToken})
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("active session cookie: expected 200, got %d (%s)", w.Code, w.Body.String())
	}

	// Expired session -> 401
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/me", nil)
	req.Header.Set("Authorization", "Bearer "+expiredToken)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expired session: expected 401, got %d", w.Code)
	}

	// Revoked session -> 401
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/me", nil)
	req.Header.Set("Authorization", "Bearer "+revokedToken)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked session: expected 401, got %d", w.Code)
	}
}
