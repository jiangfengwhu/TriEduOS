package auth

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHashAndVerifyPassword(t *testing.T) {
	res, err := HashPassword("TriEduOS#2026")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	if res.Iterations != PBKDF2Iterations {
		t.Fatalf("expected %d iterations, got %d", PBKDF2Iterations, res.Iterations)
	}
	if len(res.Salt) != PBKDF2SaltLenBytes*2 {
		t.Fatalf("expected %d hex chars for salt, got %d", PBKDF2SaltLenBytes*2, len(res.Salt))
	}
	if len(res.Hash) != PBKDF2KeyLenBytes*2 {
		t.Fatalf("expected %d hex chars for hash, got %d", PBKDF2KeyLenBytes*2, len(res.Hash))
	}

	if !VerifyPassword("TriEduOS#2026", res.Hash, res.Salt, res.Iterations) {
		t.Fatalf("expected VerifyPassword to succeed for matching password")
	}
	if VerifyPassword("wrong-password", res.Hash, res.Salt, res.Iterations) {
		t.Fatalf("expected VerifyPassword to fail for wrong password")
	}
	if VerifyPassword("TriEduOS#2026", "not-valid-hex", res.Salt, res.Iterations) {
		t.Fatalf("expected VerifyPassword to fail for invalid hash hex")
	}
	if VerifyPassword("TriEduOS#2026", res.Hash, "not-valid-hex", res.Iterations) {
		t.Fatalf("expected VerifyPassword to fail for invalid salt hex")
	}
	if !VerifyPassword("TriEduOS#2026", res.Hash, res.Salt, 0) {
		t.Fatalf("expected VerifyPassword with iterations<=0 to default to PBKDF2Iterations")
	}
}

func TestGenerateSessionTokenAndShareCode(t *testing.T) {
	tok1, err := GenerateSessionToken()
	if err != nil {
		t.Fatalf("GenerateSessionToken failed: %v", err)
	}
	tok2, err := GenerateSessionToken()
	if err != nil {
		t.Fatalf("GenerateSessionToken(2) failed: %v", err)
	}
	if len(tok1) < 32 || tok1 == tok2 {
		t.Fatalf("expected distinct random session tokens, got %q and %q", tok1, tok2)
	}

	code, err := GenerateShareCode("CLS", 6)
	if err != nil {
		t.Fatalf("GenerateShareCode failed: %v", err)
	}
	if !strings.HasPrefix(code, "CLS-") || len(code) != len("CLS-")+6 {
		t.Fatalf("unexpected share code format: %q", code)
	}
	for _, ch := range code[4:] {
		if !strings.ContainsRune(shareCodeAlphabet, ch) {
			t.Fatalf("share code contains unexpected rune %q in %q", ch, code)
		}
	}

	id := NewID("cls", 12)
	if !strings.HasPrefix(id, "cls_") || len(id) != len("cls_")+12 {
		t.Fatalf("unexpected NewID format: %q", id)
	}
}

func TestBuildSessionCookies(t *testing.T) {
	httpReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/login", nil)
	cookie := BuildSessionCookie("", "tok_abc123", httpReq)
	if !strings.Contains(cookie, DefaultSessionCookieName+"=tok_abc123") {
		t.Fatalf("expected default cookie name and token, got %q", cookie)
	}
	if !strings.Contains(cookie, "HttpOnly") || !strings.Contains(cookie, "SameSite=Lax") {
		t.Fatalf("expected HttpOnly and SameSite=Lax, got %q", cookie)
	}
	if strings.Contains(cookie, "Secure") {
		t.Fatalf("did not expect Secure attribute on plain HTTP request: %q", cookie)
	}

	httpsProxyReq := httptest.NewRequest(http.MethodPost, "http://internal/api/auth/login", nil)
	httpsProxyReq.Header.Set("X-Forwarded-Proto", "https")
	secureCookie := BuildSessionCookie("custom_sid", "tok_xyz", httpsProxyReq)
	if !strings.Contains(secureCookie, "custom_sid=tok_xyz") || !strings.Contains(secureCookie, "Secure") {
		t.Fatalf("expected custom_sid and Secure for X-Forwarded-Proto=https, got %q", secureCookie)
	}

	tlsReq := httptest.NewRequest(http.MethodPost, "https://example.edu/api/auth/logout", nil)
	tlsReq.TLS = &tls.ConnectionState{}
	clearCookie := BuildClearSessionCookie("custom_sid", tlsReq)
	if !strings.Contains(clearCookie, "custom_sid=") || !strings.Contains(clearCookie, "Max-Age=0") || !strings.Contains(clearCookie, "Secure") {
		t.Fatalf("unexpected clear cookie: %q", clearCookie)
	}
}

func TestBuildOAuthStateCookies(t *testing.T) {
	httpReq := httptest.NewRequest(http.MethodGet, "http://localhost:8080/api/auth/oauth/google/start", nil)
	cookie := BuildOAuthStateCookie("bind_tok_123", 300, httpReq)
	for _, want := range []string{
		DefaultOAuthStateCookieName + "=bind_tok_123",
		"Path=" + OAuthCallbackCookiePath,
		"HttpOnly",
		"SameSite=Lax",
		"Max-Age=300",
	} {
		if !strings.Contains(cookie, want) {
			t.Fatalf("expected %q in oauth state cookie %q", want, cookie)
		}
	}
	if strings.Contains(cookie, "Secure") {
		t.Fatalf("did not expect Secure on plain HTTP: %q", cookie)
	}

	httpsReq := httptest.NewRequest(http.MethodPost, "http://internal/api/auth/identities/google/bind/start", nil)
	httpsReq.Header.Set("X-Forwarded-Proto", "https")
	secureCookie := BuildOAuthStateCookie("bind_tok_https", 600, httpsReq)
	if !strings.Contains(secureCookie, "Secure") || !strings.Contains(secureCookie, "Max-Age=600") {
		t.Fatalf("expected Secure and Max-Age=600, got %q", secureCookie)
	}

	clearCookie := BuildClearOAuthStateCookie(httpsReq)
	if !strings.Contains(clearCookie, DefaultOAuthStateCookieName+"=") || !strings.Contains(clearCookie, "Path="+OAuthCallbackCookiePath) || !strings.Contains(clearCookie, "Max-Age=0") || !strings.Contains(clearCookie, "Secure") {
		t.Fatalf("unexpected clear oauth cookie: %q", clearCookie)
	}

	cbReq := httptest.NewRequest(http.MethodGet, "https://example.edu/api/auth/oauth/google/callback", nil)
	cbReq.AddCookie(&http.Cookie{Name: DefaultOAuthStateCookieName, Value: "bind_tok_123"})
	if got := ReadOAuthStateCookie(cbReq); got != "bind_tok_123" {
		t.Fatalf("expected ReadOAuthStateCookie=bind_tok_123, got %q", got)
	}
}
