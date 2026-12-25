package auth

import (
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
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func init() {
	gin.SetMode(gin.TestMode)
}

type stubSessionStore struct {
	tokens map[string]*AuthUser
}

func (s *stubSessionStore) ResolveSession(_ context.Context, rawToken string) (*AuthUser, error) {
	if s == nil {
		return nil, nil
	}
	return s.tokens[rawToken], nil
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
	store := &stubSessionStore{
		tokens: map[string]*AuthUser{
			"opaque-active-token": {
				ID:              "usr_teacher_01",
				SchoolID:        "sch_triedu_01",
				Email:           "lin.mei@trieduos.edu",
				DisplayName:     "林梅老师",
				DisplayNameEn:   "Ms. Mei Lin",
				Role:            "teacher",
				PreferredLocale: "zh-CN",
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

	// Active opaque session via cookie -> 200
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/me", nil)
	req.AddCookie(&http.Cookie{Name: DefaultSessionCookieName, Value: "opaque-active-token"})
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("active session cookie: expected 200, got %d (%s)", w.Code, w.Body.String())
	}

	// Unknown opaque session -> 401
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/me", nil)
	req.Header.Set("Authorization", "Bearer unknown-session-token")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unknown session: expected 401, got %d", w.Code)
	}

	// OptionalAuth without token -> 200 with authenticated=false
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/optional", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("optional auth without token: expected 200, got %d", w.Code)
	}
}

// TestAuthMiddlewarePostgresSessions validates PostgresSessionStore against a real PostgreSQL 16 instance
// when TEST_DATABASE_URL is configured; otherwise gracefully skips.
func TestAuthMiddlewarePostgresSessions(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL session integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin): %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_auth_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   4,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s): %v", schemaName, err)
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

	// Insert sessions referencing seeded demo teacher usr_teacher_01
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

	// OptionalAuth without token -> 200 with authenticated=false
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/optional", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("optional auth without token: expected 200, got %d", w.Code)
	}
}
