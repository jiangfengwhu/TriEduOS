package router

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestSessionRefresh_PostgresIntegration_SlidingExpiryRevocationAndAbsoluteCap(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	jar := make(map[string]*http.Cookie)
	doJSON := func(method, path string, payload any) *httptest.ResponseRecorder {
		var body []byte
		if payload != nil {
			body, _ = json.Marshal(payload)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for _, ck := range jar {
			req.AddCookie(ck)
		}
		rec := httptest.NewRecorder()
		env.engine.ServeHTTP(rec, req)
		for _, ck := range rec.Result().Cookies() {
			if ck.MaxAge < 0 || (ck.MaxAge == 0 && ck.Value == "") {
				delete(jar, ck.Name)
			} else {
				jar[ck.Name] = ck
			}
		}
		return rec
	}

	env.seedUserWithCredentials(auth.DefaultSchoolID, "sliding.teacher@trieduos.edu", "TeacherPass123!", "李老师", "Ms. Li", "teacher", "zh-CN")
	rec := doJSON(http.MethodPost, "/api/auth/login", map[string]string{
		"email":    "sliding.teacher@trieduos.edu",
		"password": "TeacherPass123!",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
	}
	var loginResp struct {
		User  auth.AuthUser `json:"user"`
		Token string        `json:"token"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("unmarshal loginResp: %v", err)
	}

	// Simulate session nearing expiry (2 hours remaining, created 5 days ago)
	tokenHash := auth.HashSessionToken(loginResp.Token)
	if _, err := env.pool.Exec(ctx, `
		UPDATE user_sessions
		SET created_at = NOW() - INTERVAL '5 days',
		    expires_at = NOW() + INTERVAL '2 hours'
		WHERE token_hash = $1
	`, tokenHash); err != nil {
		t.Fatalf("update session expiry failed: %v", err)
	}

	// 1. POST /api/auth/refresh extends expires_at and refreshes session + vault cookies
	rec = doJSON(http.MethodPost, "/api/auth/refresh", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on POST /api/auth/refresh, got %d %s", rec.Code, rec.Body.String())
	}
	setCookies := rec.Header().Values("Set-Cookie")
	var sawSessionCookie, sawVaultCookie bool
	for _, sc := range setCookies {
		if strings.HasPrefix(sc, auth.DefaultSessionCookieName+"=") {
			sawSessionCookie = true
		}
		if strings.HasPrefix(sc, auth.DefaultAccountVaultCookieName+"=") {
			sawVaultCookie = true
		}
	}
	if !sawSessionCookie || !sawVaultCookie {
		t.Fatalf("expected both session and vault Set-Cookie headers, got %v", setCookies)
	}

	var refreshedExpiresAt time.Time
	if err := env.pool.QueryRow(ctx, `SELECT expires_at FROM user_sessions WHERE token_hash = $1`, tokenHash).Scan(&refreshedExpiresAt); err != nil {
		t.Fatalf("query refreshed expires_at failed: %v", err)
	}
	if time.Until(refreshedExpiresAt) < 6*24*time.Hour {
		t.Fatalf("expected expires_at extended to ~7 days, got %v", refreshedExpiresAt)
	}

	// 2. Session exceeding 30-day absolute cap from created_at must be rejected with 401
	if _, err := env.pool.Exec(ctx, `
		UPDATE user_sessions
		SET created_at = NOW() - INTERVAL '31 days',
		    expires_at = NOW() + INTERVAL '1 hour'
		WHERE token_hash = $1
	`, tokenHash); err != nil {
		t.Fatalf("update session created_at failed: %v", err)
	}
	rec = doJSON(http.MethodPost, "/api/auth/refresh", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when session exceeds 30d absolute lifetime, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. Revoked session must never be refreshed
	if _, err := env.pool.Exec(ctx, `
		UPDATE user_sessions
		SET created_at = NOW() - INTERVAL '1 day',
		    expires_at = NOW() + INTERVAL '5 days',
		    revoked_at = NOW()
		WHERE token_hash = $1
	`, tokenHash); err != nil {
		t.Fatalf("revoke session failed: %v", err)
	}
	rec = doJSON(http.MethodPost, "/api/auth/refresh", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for revoked session refresh, got %d %s", rec.Code, rec.Body.String())
	}
}
