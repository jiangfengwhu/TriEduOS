package oauth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func buildTestJWT(payload map[string]any) string {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	raw, _ := json.Marshal(payload)
	body := base64.RawURLEncoding.EncodeToString(raw)
	return header + "." + body + ".sig"
}

func TestStateStore_OneTimeAndTTLAndSanitize(t *testing.T) {
	store := NewStateStore(5 * time.Minute)
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }

	issued, err := store.Issue("google", ModeLogin, "", "/dashboard")
	if err != nil {
		t.Fatalf("Issue failed: %v", err)
	}
	if issued.Entry.State == "" || issued.Entry.Nonce == "" || issued.Entry.CodeVerifier == "" || issued.CodeChallenge == "" {
		t.Fatalf("expected non-empty state, nonce, code_verifier, and code_challenge")
	}
	if issued.BindingToken == "" || issued.Entry.BindingTokenHash == "" || issued.MaxAgeSeconds != 300 {
		t.Fatalf("expected non-empty binding token, hash, and 300s max age, got tokenLen=%d hashLen=%d maxAge=%d", len(issued.BindingToken), len(issued.Entry.BindingTokenHash), issued.MaxAgeSeconds)
	}
	if issued.Entry.BindingTokenHash == issued.BindingToken {
		t.Fatalf("expected binding token to be stored as digest, not plaintext")
	}
	if ComputePKCEChallenge(issued.Entry.CodeVerifier) != issued.CodeChallenge {
		t.Fatalf("PKCE S256 challenge mismatch")
	}

	// Wrong provider must fail (and state was consumed so replay fails too)
	issued2, _ := store.Issue("google", ModeLogin, "", "//evil.example.com")
	if issued2.Entry.ReturnTo != "/" {
		t.Fatalf("expected protocol-relative returnTo sanitized to '/', got %q", issued2.Entry.ReturnTo)
	}
	if _, err := store.Consume(issued2.Entry.State, "microsoft", issued2.BindingToken); !errors.Is(err, ErrStateMismatch) {
		t.Fatalf("expected ErrStateMismatch, got %v", err)
	}

	// Missing browser binding token must fail and consume state
	issuedMissingCookie, _ := store.Issue("google", ModeLogin, "", "/dashboard")
	if _, err := store.Consume(issuedMissingCookie.Entry.State, "google", ""); !errors.Is(err, ErrStateBindingMismatch) {
		t.Fatalf("expected ErrStateBindingMismatch on empty binding token, got %v", err)
	}
	if _, err := store.Consume(issuedMissingCookie.Entry.State, "google", issuedMissingCookie.BindingToken); !errors.Is(err, ErrStateInvalid) {
		t.Fatalf("expected state to be consumed after failed binding check, got %v", err)
	}

	// Wrong browser binding token must fail and consume state
	issuedWrongCookie, _ := store.Issue("google", ModeBind, "usr_a", "/settings")
	if _, err := store.Consume(issuedWrongCookie.Entry.State, "google", "forged-browser-token"); !errors.Is(err, ErrStateBindingMismatch) {
		t.Fatalf("expected ErrStateBindingMismatch on wrong binding token, got %v", err)
	}
	if _, err := store.Consume(issuedWrongCookie.Entry.State, "google", issuedWrongCookie.BindingToken); !errors.Is(err, ErrStateInvalid) {
		t.Fatalf("expected state to be consumed after wrong binding token, got %v", err)
	}

	// Valid consume succeeds once, replay fails
	entry, err := store.Consume(issued.Entry.State, "google", issued.BindingToken)
	if err != nil {
		t.Fatalf("Consume failed: %v", err)
	}
	if entry.ReturnTo != "/dashboard" {
		t.Fatalf("unexpected ReturnTo %q", entry.ReturnTo)
	}
	if _, err := store.Consume(issued.Entry.State, "google", issued.BindingToken); !errors.Is(err, ErrStateInvalid) {
		t.Fatalf("expected replay to fail with ErrStateInvalid, got %v", err)
	}

	// Expired state fails
	issued3, _ := store.Issue("wechat", ModeBind, "usr_teacher_01", "/")
	now = now.Add(6 * time.Minute)
	if _, err := store.Consume(issued3.Entry.State, "wechat", issued3.BindingToken); !errors.Is(err, ErrStateExpired) {
		t.Fatalf("expected ErrStateExpired, got %v", err)
	}
}

func TestGoogleOIDCProvider_PKCEAndNonceVerification(t *testing.T) {
	var seenVerifier string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			_ = r.ParseForm()
			seenVerifier = r.FormValue("code_verifier")
			idTok := buildTestJWT(map[string]any{
				"sub":            "google-sub-123",
				"email":          "Teacher@School.EDU",
				"email_verified": true,
				"name":           "张老师",
				"nonce":          "expected-nonce-abc",
			})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "acc-123",
				"id_token":     idTok,
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":            "google-sub-123",
				"email":          "teacher@school.edu",
				"email_verified": true,
				"name":           "张老师",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	reg := NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "https://eduos.example.com",
		Google: config.OAuthProviderConfig{
			ClientID:     "g-client",
			ClientSecret: "g-secret",
			AuthURL:      srv.URL + "/auth",
			TokenURL:     srv.URL + "/token",
			UserInfoURL:  srv.URL + "/userinfo",
		},
	}, srv.Client())

	enabled := reg.ListEnabled()
	if len(enabled) != 1 || enabled[0].ID != ProviderGoogle || enabled[0].Protocol != ProtocolOIDC {
		t.Fatalf("unexpected enabled providers: %+v", enabled)
	}

	p, ok := reg.Get(ProviderGoogle)
	if !ok {
		t.Fatalf("expected google provider registered")
	}
	authURL := p.BuildAuthURL("st-1", "expected-nonce-abc", "chal-1", p.RedirectURL(reg.CallbackBaseURL()))
	parsed, err := url.Parse(authURL)
	if err != nil {
		t.Fatalf("parse authURL failed: %v", err)
	}
	if parsed.Query().Get("code_challenge_method") != "S256" || parsed.Query().Get("nonce") != "expected-nonce-abc" {
		t.Fatalf("expected PKCE S256 & nonce in authURL, got %s", authURL)
	}

	ident, err := p.ExchangeAndFetchIdentity(context.Background(), "code-1", "verifier-xyz", "expected-nonce-abc", p.RedirectURL(reg.CallbackBaseURL()))
	if err != nil {
		t.Fatalf("ExchangeAndFetchIdentity failed: %v", err)
	}
	if seenVerifier != "verifier-xyz" {
		t.Fatalf("expected code_verifier sent to token endpoint, got %q", seenVerifier)
	}
	if ident.Subject != "google-sub-123" || ident.Email != "teacher@school.edu" || !ident.EmailVerified {
		t.Fatalf("unexpected identity: %+v", ident)
	}

	// Nonce mismatch must be rejected
	if _, err := p.ExchangeAndFetchIdentity(context.Background(), "code-1", "verifier-xyz", "wrong-nonce", p.RedirectURL(reg.CallbackBaseURL())); !errors.Is(err, ErrNonceMismatch) {
		t.Fatalf("expected ErrNonceMismatch, got %v", err)
	}
}

func TestWeChatAndDingTalkOAuth2Providers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/wx/token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "wx-acc",
				"openid":       "wx-open-1",
				"unionid":      "wx-union-1",
			})
		case "/wx/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"openid":   "wx-open-1",
				"unionid":  "wx-union-1",
				"nickname": "王家长",
			})
		case "/dt/token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"accessToken": "dt-acc",
			})
		case "/dt/me":
			if r.Header.Get("x-acs-dingtalk-access-token") != "dt-acc" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"unionId":       "dt-union-9",
				"openId":        "dt-open-9",
				"nick":          "李老师",
				"email":         "li@school.edu",
				"emailVerified": false,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	reg := NewRegistry(config.OAuthConfig{
		CallbackBaseURL: "https://eduos.example.com",
		WeChat: config.OAuthProviderConfig{
			ClientID:     "wx-id",
			ClientSecret: "wx-sec",
			AuthURL:      srv.URL + "/wx/auth",
			TokenURL:     srv.URL + "/wx/token",
			UserInfoURL:  srv.URL + "/wx/userinfo",
		},
		DingTalk: config.OAuthProviderConfig{
			ClientID:     "dt-id",
			ClientSecret: "dt-sec",
			AuthURL:      srv.URL + "/dt/auth",
			TokenURL:     srv.URL + "/dt/token",
			UserInfoURL:  srv.URL + "/dt/me",
		},
	}, srv.Client())

	wx, _ := reg.Get(ProviderWeChat)
	wxIdent, err := wx.ExchangeAndFetchIdentity(context.Background(), "wx-code", "", "", wx.RedirectURL(reg.CallbackBaseURL()))
	if err != nil {
		t.Fatalf("wechat exchange failed: %v", err)
	}
	if wxIdent.Subject != "wx-union-1" || wxIdent.DisplayName != "王家长" || wxIdent.EmailVerified {
		t.Fatalf("unexpected wechat identity: %+v", wxIdent)
	}

	dt, _ := reg.Get(ProviderDingTalk)
	dtIdent, err := dt.ExchangeAndFetchIdentity(context.Background(), "dt-code", "", "", dt.RedirectURL(reg.CallbackBaseURL()))
	if err != nil {
		t.Fatalf("dingtalk exchange failed: %v", err)
	}
	if dtIdent.Subject != "dt-union-9" || dtIdent.DisplayName != "李老师" || dtIdent.EmailVerified {
		t.Fatalf("unexpected dingtalk identity: %+v", dtIdent)
	}
	if !strings.Contains(wx.BuildAuthURL("s1", "", "", "https://cb"), "#wechat_redirect") {
		t.Fatalf("expected wechat auth URL fragment")
	}
}
