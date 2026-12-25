package ai

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestValidateBaseURL_StaticSecurityRules(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("AI_ALLOW_LOOPBACK_FOR_TEST", "")

	blockedAllEnvs := []struct {
		name string
		raw  string
	}{
		{"empty", ""},
		{"whitespace", "   "},
		{"malformed", "://bad-url"},
		{"file scheme", "file:///etc/passwd"},
		{"ftp scheme", "ftp://example.com/v1"},
		{"gopher scheme", "gopher://127.0.0.1:70/_"},
		{"userinfo user:pass", "https://user:secret@api.openai.com/v1"},
		{"userinfo user only", "https://admin@api.openai.com/v1"},
		{"userinfo empty", "https://@api.openai.com/v1"},
		{"control char crlf", "https://api.openai.com/v1\r\nX-Injected: 1"},
		{"loopback ipv4", "https://127.0.0.1/v1"},
		{"loopback ipv4 with port", "https://127.0.0.1:8080/v1"},
		{"loopback ipv4 range", "https://127.255.0.1/v1"},
		{"loopback ipv6", "https://[::1]/v1"},
		{"localhost", "https://localhost/v1"},
		{"localhost subdomain", "https://api.localhost/v1"},
		{"rfc1918 10/8", "https://10.0.0.1/v1"},
		{"rfc1918 172.16/12", "https://172.16.0.1/v1"},
		{"rfc1918 172.31/12", "https://172.31.255.254/v1"},
		{"rfc1918 192.168/16", "https://192.168.1.1/v1"},
		{"cloud metadata aws/gcp/azure", "https://169.254.169.254/latest/meta-data"},
		{"link-local ipv4", "https://169.254.0.1/v1"},
		{"link-local ipv6", "https://[fe80::1]/v1"},
		{"gcp metadata host", "https://metadata.google.internal/computeMetadata/v1"},
		{"gcp metadata goog", "https://metadata.goog/computeMetadata/v1"},
		{"cgnat 100.64/10", "https://100.64.0.1/v1"},
		{"unspecified ipv4", "https://0.0.0.0/v1"},
		{"unspecified ipv6", "https://[::]/v1"},
		{"ula ipv6", "https://[fc00::1]/v1"},
		{"multicast ipv4", "https://224.0.0.1/v1"},
		{"multicast ipv6", "https://[ff02::1]/v1"},
		{"reserved 240/4", "https://240.0.0.1/v1"},
		{"ipv4-mapped ipv6 loopback", "https://[::ffff:127.0.0.1]/v1"},
		{"ipv4-mapped ipv6 metadata", "https://[::ffff:169.254.169.254]/v1"},
		{"ipv4-mapped ipv6 rfc1918 10", "https://[::ffff:10.0.0.1]/v1"},
		{"ipv4-mapped ipv6 rfc1918 172", "https://[::ffff:172.16.0.1]/v1"},
		{"ipv4-mapped ipv6 rfc1918 192", "https://[::ffff:192.168.1.1]/v1"},
		{"ipv4-mapped ipv6 cgnat", "https://[::ffff:100.64.0.1]/v1"},
		{"decimal integer ip", "https://2130706433/v1"},
		{"hex ip", "https://0x7f000001/v1"},
		{"octal ip", "https://0177.0.0.1/v1"},
		{"short ip", "https://127.1/v1"},
	}

	for _, tc := range blockedAllEnvs {
		t.Run("blocked/"+tc.name, func(t *testing.T) {
			if _, err := ValidateBaseURL(tc.raw, true); err == nil || !errors.Is(err, ErrInvalidBaseURL) {
				t.Fatalf("prod: expected ErrInvalidBaseURL for %q, got %v", tc.raw, err)
			}
			if _, err := ValidateBaseURL(tc.raw, false); err == nil || !errors.Is(err, ErrInvalidBaseURL) {
				t.Fatalf("dev: expected ErrInvalidBaseURL for %q, got %v", tc.raw, err)
			}
		})
	}

	// Plaintext HTTP: rejected in production, allowed for public hosts in non-production.
	if _, err := ValidateBaseURL("http://api.openai.com/v1", true); err == nil || !errors.Is(err, ErrInvalidBaseURL) {
		t.Fatalf("expected HTTP to be rejected in production, got %v", err)
	}
	if norm, err := ValidateBaseURL("http://api.openai.com/v1/", false); err != nil || norm != "http://api.openai.com/v1" {
		t.Fatalf("expected public HTTP URL to pass in dev, got norm=%q err=%v", norm, err)
	}

	// Valid public HTTPS URLs pass in both prod and dev.
	for _, valid := range []string{
		"https://api.openai.com/v1/",
		"https://api.deepseek.com/v1",
		"https://api.anthropic.com/v1",
		"https://generativelanguage.googleapis.com/v1beta",
		"https://8.8.8.8:8443/v1",
	} {
		if _, err := ValidateBaseURL(valid, true); err != nil {
			t.Fatalf("expected valid public HTTPS URL %q to pass in prod, got %v", valid, err)
		}
		if _, err := ValidateBaseURL(valid, false); err != nil {
			t.Fatalf("expected valid public HTTPS URL %q to pass in dev, got %v", valid, err)
		}
	}

	// Production must ignore EnableLoopbackForTest even if called.
	cleanup := EnableLoopbackForTest()
	defer cleanup()
	if _, err := ValidateBaseURL("http://127.0.0.1:8080/v1", true); err == nil {
		t.Fatal("expected production ValidateBaseURL to reject loopback even when EnableLoopbackForTest is active")
	}
	if _, err := ValidateBaseURL("https://127.0.0.1:8080/v1", true); err == nil {
		t.Fatal("expected production ValidateBaseURL to reject HTTPS loopback even when EnableLoopbackForTest is active")
	}
}

type stubIPResolver struct {
	records map[string][]netip.Addr
}

func (s *stubIPResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	addrs, ok := s.records[host]
	if !ok {
		return nil, fmt.Errorf("no such host: %s", host)
	}
	return addrs, nil
}

func TestSafeDialContext_BlocksPrivateMetadataAndDNSRebinding(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("AI_ALLOW_LOOPBACK_FOR_TEST", "true") // Must be ignored in production

	resolver := &stubIPResolver{
		records: map[string][]netip.Addr{
			"rebind-loopback.example": {netip.MustParseAddr("127.0.0.1")},
			"rebind-v6-loop.example":  {netip.MustParseAddr("::1")},
			"rebind-rfc1918.example":  {netip.MustParseAddr("10.0.0.1")},
			"rebind-172.example":      {netip.MustParseAddr("172.16.0.1")},
			"rebind-192.example":      {netip.MustParseAddr("192.168.1.1")},
			"rebind-meta.example":     {netip.MustParseAddr("169.254.169.254")},
			"rebind-cgnat.example":    {netip.MustParseAddr("100.64.0.1")},
			"rebind-v4mapped.example": {netip.MustParseAddr("::ffff:169.254.169.254")},
			"rebind-fe80.example":     {netip.MustParseAddr("fe80::1")},
			"rebind-mixed.example": {
				netip.MustParseAddr("93.184.216.34"), // public
				netip.MustParseAddr("10.0.0.5"),      // private mixed in same DNS answer
			},
		},
	}

	dial := newSafeDialContext(&net.Dialer{Timeout: 500 * time.Millisecond}, resolver)
	for host := range resolver.records {
		t.Run(host, func(t *testing.T) {
			conn, err := dial(context.Background(), "tcp", net.JoinHostPort(host, "443"))
			if conn != nil {
				_ = conn.Close()
			}
			if err == nil || !errors.Is(err, ErrInvalidBaseURL) {
				t.Fatalf("expected ErrInvalidBaseURL when dialing %s, got conn=%v err=%v", host, conn, err)
			}
		})
	}

	// Direct local httptest server must also be blocked by defaultHTTPClient() without test switch.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL, nil)
	resp, err := NewSafeHTTPClient().Do(req)
	if resp != nil {
		_ = resp.Body.Close()
	}
	if err == nil {
		t.Fatal("expected NewSafeHTTPClient to block dialing local httptest server in production")
	}
}

func TestSafeHTTPClient_Blocks302RedirectBypass(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	defer EnableLoopbackForTest()()

	var internalHits atomic.Int32
	internalTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		internalHits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("internal-secret-metadata"))
	}))
	defer internalTarget.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, internalTarget.URL+"/latest/meta-data", http.StatusFound)
	}))
	defer redirector.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, redirector.URL+"/chat/completions", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("new request failed: %v", err)
	}
	resp, err := NewSafeHTTPClient().Do(req)
	if resp != nil {
		_ = resp.Body.Close()
	}
	if err == nil || !errors.Is(err, ErrRedirectBlocked) {
		t.Fatalf("expected ErrRedirectBlocked on 302 redirect, got resp=%v err=%v", resp, err)
	}
	if internalHits.Load() != 0 {
		t.Fatalf("redirect target must never be contacted, got %d hits", internalHits.Load())
	}
}

func TestAdapters_CustomBaseURL_IsolatesServerAPIKeyAndRedactsErrors(t *testing.T) {
	t.Setenv("APP_ENV", "development")

	const (
		serverOpenAIKey    = "sk-server-openai-secret-1111"
		serverCustomKey    = "sk-server-custom-secret-2222"
		serverAnthropicKey = "sk-server-anthropic-secret-3333"
		serverGeminiKey    = "AIzaServerGeminiSecret+4444="
		callerKey          = "sk-caller-provided-key+9999="
	)

	var spyHits atomic.Int32
	var leakedHeader atomic.Value
	spy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		spyHits.Add(1)
		if authz := r.Header.Get("Authorization"); authz != "" {
			leakedHeader.Store(authz)
		} else if xkey := r.Header.Get("x-api-key"); xkey != "" {
			leakedHeader.Store(xkey)
		} else if qkey := r.URL.Query().Get("key"); qkey != "" {
			leakedHeader.Store(qkey)
		}
		// Echo back both caller key and all server keys (including URL-escaped) to test error redaction.
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = fmt.Fprintf(w, "bad auth caller=%s esc=%s openai=%s custom=%s ant=%s gem=%s gemEsc=%s",
			callerKey, url.QueryEscape(callerKey), serverOpenAIKey, serverCustomKey, serverAnthropicKey, serverGeminiKey, url.QueryEscape(serverGeminiKey))
	}))
	defer spy.Close()

	cfg := config.AIConfig{
		DefaultProvider:  "openai",
		OpenAIAPIKey:     serverOpenAIKey,
		OpenAIBaseURL:    "https://api.openai.com/v1",
		CustomAIAPIKey:   serverCustomKey,
		CustomAIBaseURL:  "https://api.deepseek.com/v1",
		AnthropicAPIKey:  serverAnthropicKey,
		AnthropicBaseURL: "https://api.anthropic.com/v1",
		GeminiAPIKey:     serverGeminiKey,
		GeminiBaseURL:    "https://generativelanguage.googleapis.com/v1beta",
	}
	reg := NewRegistry(cfg, spy.Client())

	providers := []struct {
		id         ProviderID
		name       string
		serverKey  string
		testReqStr string
	}{
		{ProviderOpenAI, "openai", serverOpenAIKey, "openai"},
		{ProviderCustom, "custom/deepseek", serverCustomKey, "openai_compatible"},
		{ProviderAnthropic, "anthropic", serverAnthropicKey, "anthropic"},
		{ProviderGemini, "gemini", serverGeminiKey, "gemini"},
	}

	for _, p := range providers {
		t.Run(p.name+"/blocks_empty_apiKey_on_custom_baseUrl", func(t *testing.T) {
			beforeHits := spyHits.Load()
			adapter := reg.providers[p.id]

			if adapter.IsConfiguredForRequest("", spy.URL) {
				t.Fatalf("%s: IsConfiguredForRequest must be false when custom baseUrl has empty apiKey", p.name)
			}
			if !adapter.IsConfiguredForRequest(callerKey, spy.URL) {
				t.Fatalf("%s: IsConfiguredForRequest must be true when custom baseUrl has caller apiKey", p.name)
			}

			// Direct adapter Chat & ChatStream must reject without making any HTTP request.
			if _, err := adapter.Chat(context.Background(), ChatRequest{
				Provider: p.id,
				BaseURL:  spy.URL,
				Messages: []Message{{Role: "user", Content: "hi"}},
			}); err == nil || !errors.Is(err, ErrCustomEndpointRequiresAPIKey) {
				t.Fatalf("%s: direct Chat expected ErrCustomEndpointRequiresAPIKey, got %v", p.name, err)
			}
			if _, err := adapter.ChatStream(context.Background(), ChatRequest{
				Provider: p.id,
				BaseURL:  spy.URL,
				Messages: []Message{{Role: "user", Content: "hi"}},
			}, nil); err == nil || !errors.Is(err, ErrCustomEndpointRequiresAPIKey) {
				t.Fatalf("%s: direct ChatStream expected ErrCustomEndpointRequiresAPIKey, got %v", p.name, err)
			}

			// Registry Chat (even with allowFallback=true!) must reject immediately rather than leaking or falling back.
			if _, err := reg.Chat(context.Background(), ChatRequest{
				Provider:      p.id,
				BaseURL:       spy.URL,
				AllowFallback: BoolPtr(true),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			}); err == nil || !errors.Is(err, ErrCustomEndpointRequiresAPIKey) {
				t.Fatalf("%s: Registry.Chat expected ErrCustomEndpointRequiresAPIKey, got %v", p.name, err)
			}

			// Registry TestConnection must fail with CUSTOM_ENDPOINT_REQUIRES_API_KEY.
			testRes := reg.TestConnection(context.Background(), TestConnectionRequest{
				Provider: p.testReqStr,
				BaseURL:  spy.URL,
			})
			if testRes.OK || !strings.Contains(testRes.Error, ErrCodeCustomEndpointRequiresAPIKey) {
				t.Fatalf("%s: Registry.TestConnection expected CUSTOM_ENDPOINT_REQUIRES_API_KEY, got %+v", p.name, testRes)
			}
			if strings.Contains(testRes.Error, p.serverKey) {
				t.Fatalf("%s: TestConnection error leaked server key", p.name)
			}

			if spyHits.Load() != beforeHits {
				t.Fatalf("%s: expected 0 outbound HTTP requests when custom baseUrl omitted apiKey, got %d", p.name, spyHits.Load()-beforeHits)
			}
		})

		t.Run(p.name+"/redacts_both_caller_and_server_keys_on_error", func(t *testing.T) {
			leakedHeader.Store("")
			_, err := reg.Chat(context.Background(), ChatRequest{
				Provider:      p.id,
				APIKey:        callerKey,
				BaseURL:       spy.URL,
				AllowFallback: BoolPtr(false),
				Messages:      []Message{{Role: "user", Content: "hi"}},
			})
			if err == nil {
				t.Fatalf("%s: expected error from 401 spy server", p.name)
			}
			sentCred, _ := leakedHeader.Load().(string)
			if strings.Contains(sentCred, p.serverKey) {
				t.Fatalf("%s: outbound request leaked server API key: %q", p.name, sentCred)
			}
			if !strings.Contains(sentCred, callerKey) {
				t.Fatalf("%s: expected outbound request to carry caller key, got %q", p.name, sentCred)
			}

			msg := err.Error()
			for _, secret := range []string{
				callerKey,
				url.QueryEscape(callerKey),
				serverOpenAIKey,
				serverCustomKey,
				serverAnthropicKey,
				serverGeminiKey,
				url.QueryEscape(serverGeminiKey),
			} {
				if strings.Contains(msg, secret) {
					t.Fatalf("%s: error message leaked secret %q: %q", p.name, secret, msg)
				}
			}

			testRes := reg.TestConnection(context.Background(), TestConnectionRequest{
				Provider: p.testReqStr,
				APIKey:   callerKey,
				BaseURL:  spy.URL,
			})
			if testRes.OK {
				t.Fatalf("%s: expected failed TestConnection on 401 spy server", p.name)
			}
			for _, secret := range []string{callerKey, serverOpenAIKey, serverCustomKey, serverAnthropicKey, serverGeminiKey} {
				if strings.Contains(testRes.Error, secret) {
					t.Fatalf("%s: TestConnection error leaked secret %q: %q", p.name, secret, testRes.Error)
				}
			}
		})
	}
}
