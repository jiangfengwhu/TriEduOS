package ai

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const (
	ErrCodeInvalidBaseURL               = "INVALID_BASE_URL"
	ErrCodeCustomEndpointRequiresAPIKey = "CUSTOM_ENDPOINT_REQUIRES_API_KEY"
)

var (
	// ErrInvalidBaseURL indicates that a supplied AI provider baseUrl failed static URL/SSRF validation.
	ErrInvalidBaseURL = errors.New(ErrCodeInvalidBaseURL + ": baseUrl must be a valid public HTTP(S) URL without credentials or restricted hosts")

	// ErrCustomEndpointRequiresAPIKey indicates that a custom baseUrl was supplied without a caller-provided apiKey.
	ErrCustomEndpointRequiresAPIKey = errors.New(ErrCodeCustomEndpointRequiresAPIKey + ": custom baseUrl requires an explicit apiKey")

	// ErrRedirectBlocked indicates that an outbound AI HTTP request attempted an automatic redirect.
	ErrRedirectBlocked = errors.New("outbound AI HTTP redirects are not allowed")
)

// BaseURLValidationOptions controls static baseUrl validation behavior.
type BaseURLValidationOptions struct {
	IsProd               bool
	AllowLoopbackForTest bool
}

// loopbackTestAllowCount is an explicit in-process switch for non-production unit tests
// using local httptest.Server instances. It is ALWAYS ignored when APP_ENV=production.
var loopbackTestAllowCount atomic.Int32

// EnableLoopbackForTest temporarily allows loopback targets (127.0.0.1 / ::1 / localhost)
// in non-production environments for local httptest.Server unit tests.
// Returns a cleanup function that restores the previous state.
func EnableLoopbackForTest() func() {
	loopbackTestAllowCount.Add(1)
	var once atomic.Bool
	return func() {
		if once.CompareAndSwap(false, true) {
			loopbackTestAllowCount.Add(-1)
		}
	}
}

func isProductionEnv() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production")
}

func isLoopbackTestBypassEnabled() bool {
	if isProductionEnv() {
		return false
	}
	if loopbackTestAllowCount.Load() > 0 {
		return true
	}
	v := strings.TrimSpace(os.Getenv("AI_ALLOW_LOOPBACK_FOR_TEST"))
	return strings.EqualFold(v, "true") || v == "1"
}

var blockedIPPrefixes = mustParsePrefixes(
	"0.0.0.0/8",       // "This network" (RFC 1122)
	"10.0.0.0/8",      // RFC 1918 private
	"100.64.0.0/10",   // CGNAT / Shared Address Space (RFC 6598)
	"127.0.0.0/8",     // IPv4 loopback
	"169.254.0.0/16",  // IPv4 link-local & cloud metadata (169.254.169.254)
	"172.16.0.0/12",   // RFC 1918 private
	"192.0.0.0/24",    // IETF protocol assignments
	"192.0.2.0/24",    // TEST-NET-1
	"192.168.0.0/16",  // RFC 1918 private
	"198.18.0.0/15",   // Benchmarking
	"198.51.100.0/24", // TEST-NET-2
	"203.0.113.0/24",  // TEST-NET-3
	"224.0.0.0/4",     // Multicast
	"240.0.0.0/4",     // Reserved / broadcast
	"::/128",          // IPv6 unspecified
	"::1/128",         // IPv6 loopback
	"64:ff9b::/96",    // NAT64 well-known prefix
	"64:ff9b:1::/48",  // NAT64 local-use prefix
	"100::/64",        // Discard-only
	"2001:10::/28",    // ORCHID
	"2001:20::/28",    // ORCHIDv2
	"2001:db8::/32",   // Documentation
	"fc00::/7",        // IPv6 unique local (ULA)
	"fe80::/10",       // IPv6 link-local
	"fec0::/10",       // Deprecated site-local
	"ff00::/8",        // IPv6 multicast
)

func mustParsePrefixes(cidrs ...string) []netip.Prefix {
	out := make([]netip.Prefix, 0, len(cidrs))
	for _, c := range cidrs {
		out = append(out, netip.MustParsePrefix(c))
	}
	return out
}

// isBlockedIP returns true if addr is invalid, non-public, loopback (unless allowLoopback is true),
// private, link-local, cloud metadata, CGNAT, multicast, unspecified, or reserved.
// IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1, ::ffff:169.254.169.254) are unmapped first.
func isBlockedIP(addr netip.Addr, allowLoopback bool) bool {
	if !addr.IsValid() {
		return true
	}
	if addr.Zone() != "" {
		return true
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return !allowLoopback
	}
	if addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsInterfaceLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		!addr.IsGlobalUnicast() {
		return true
	}
	for _, prefix := range blockedIPPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func isRestrictedHostname(host string, allowLoopback bool) bool {
	lower := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if lower == "" {
		return true
	}
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return !allowLoopback
	}
	if lower == "metadata.google.internal" ||
		lower == "metadata.goog" ||
		lower == "metadata" ||
		strings.HasSuffix(lower, ".local") ||
		strings.HasSuffix(lower, ".internal") ||
		strings.HasSuffix(lower, ".localdomain") {
		return true
	}
	return false
}

// looksLikeObfuscatedNumericIP detects integer/octal/hex IPv4 representations such as
// 2130706433, 0x7f000001, 0177.0.0.1, or 127.1 that netip.ParseAddr does not parse directly.
func looksLikeObfuscatedNumericIP(host string) bool {
	h := strings.TrimSpace(host)
	if h == "" {
		return false
	}
	parts := strings.Split(h, ".")
	if len(parts) < 1 || len(parts) > 4 {
		return false
	}
	for _, part := range parts {
		if part == "" {
			return false
		}
		if _, err := strconv.ParseUint(part, 0, 64); err != nil {
			return false
		}
	}
	return true
}

// ValidateBaseURL validates a provider baseUrl against SSRF and URL hygiene rules.
// In production (isProd=true), HTTPS is strictly required. In all environments, embedded
// userinfo, loopback, RFC1918 private networks, link-local / cloud metadata, CGNAT,
// multicast, unspecified, and IPv4-mapped IPv6 restricted literals are rejected.
func ValidateBaseURL(raw string, isProd bool) (string, error) {
	return ValidateBaseURLWithOptions(raw, BaseURLValidationOptions{
		IsProd:               isProd,
		AllowLoopbackForTest: !isProd && isLoopbackTestBypassEnabled(),
	})
}

// ValidateBaseURLWithOptions validates a provider baseUrl with explicit environment options.
// When opts.IsProd is true, AllowLoopbackForTest is forcibly ignored.
func ValidateBaseURLWithOptions(raw string, opts BaseURLValidationOptions) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: baseUrl is empty", ErrInvalidBaseURL)
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("%w: control characters are not allowed", ErrInvalidBaseURL)
		}
	}

	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: malformed URL", ErrInvalidBaseURL)
	}

	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	if opts.IsProd {
		if scheme != "https" {
			return "", fmt.Errorf("%w: https scheme is required in production", ErrInvalidBaseURL)
		}
	} else {
		if scheme != "https" && scheme != "http" {
			return "", fmt.Errorf("%w: unsupported URL scheme", ErrInvalidBaseURL)
		}
	}

	if u.User != nil {
		return "", fmt.Errorf("%w: userinfo in URL is not allowed", ErrInvalidBaseURL)
	}

	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return "", fmt.Errorf("%w: host is required", ErrInvalidBaseURL)
	}

	if portStr := u.Port(); portStr != "" {
		portNum, convErr := strconv.Atoi(portStr)
		if convErr != nil || portNum < 1 || portNum > 65535 {
			return "", fmt.Errorf("%w: invalid port", ErrInvalidBaseURL)
		}
	}

	allowLoopback := !opts.IsProd && opts.AllowLoopbackForTest

	if addr, parseErr := netip.ParseAddr(host); parseErr == nil {
		if isBlockedIP(addr, allowLoopback) {
			return "", fmt.Errorf("%w: restricted IP address", ErrInvalidBaseURL)
		}
	} else {
		if looksLikeObfuscatedNumericIP(host) {
			return "", fmt.Errorf("%w: non-standard numeric IP host is not allowed", ErrInvalidBaseURL)
		}
		if isRestrictedHostname(host, allowLoopback) {
			return "", fmt.Errorf("%w: restricted hostname", ErrInvalidBaseURL)
		}
	}

	return NormalizeBaseURL(trimmed), nil
}

// canonicalizeBaseURLForCompare normalizes a base URL for equality comparison between
// a request override and the server's configured default base URL.
func canonicalizeBaseURLForCompare(raw string) string {
	norm := NormalizeBaseURL(raw)
	if norm == "" {
		return ""
	}
	u, err := url.Parse(norm)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return norm
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	return strings.TrimRight(u.String(), "/")
}

// isCustomBaseURL returns true when reqBaseURL is non-empty and differs from the
// server's configured defaultBaseURL after canonical normalization.
func isCustomBaseURL(reqBaseURL, defaultBaseURL string) bool {
	reqNorm := canonicalizeBaseURLForCompare(reqBaseURL)
	if reqNorm == "" {
		return false
	}
	defNorm := canonicalizeBaseURLForCompare(defaultBaseURL)
	if defNorm == "" {
		return true
	}
	return reqNorm != defNorm
}

type ipLookupResolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

func newSafeDialContext(dialer *net.Dialer, resolver ipLookupResolver) func(ctx context.Context, network, addr string) (net.Conn, error) {
	if dialer == nil {
		dialer = &net.Dialer{
			Timeout:   30 * time.Second,
			KeepAlive: 30 * time.Second,
		}
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}

	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid target address", ErrInvalidBaseURL)
		}

		allowLoopback := !isProductionEnv() && isLoopbackTestBypassEnabled()

		if ip, parseErr := netip.ParseAddr(host); parseErr == nil {
			if isBlockedIP(ip, allowLoopback) {
				return nil, fmt.Errorf("%w: target IP address is restricted", ErrInvalidBaseURL)
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
		}

		if isRestrictedHostname(host, allowLoopback) {
			return nil, fmt.Errorf("%w: target hostname is restricted", ErrInvalidBaseURL)
		}

		addrs, err := resolver.LookupNetIP(ctx, "ip", host)
		if err != nil || len(addrs) == 0 {
			return nil, fmt.Errorf("failed to resolve upstream host")
		}

		validated := make([]netip.Addr, 0, len(addrs))
		for _, ip := range addrs {
			if isBlockedIP(ip, allowLoopback) {
				return nil, fmt.Errorf("%w: upstream host resolved to a restricted network address", ErrInvalidBaseURL)
			}
			validated = append(validated, ip.Unmap())
		}

		var lastErr error
		for _, ip := range validated {
			conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		if lastErr != nil {
			return nil, fmt.Errorf("upstream connection failed")
		}
		return nil, fmt.Errorf("upstream connection failed")
	}
}

func safeCheckRedirect(_ *http.Request, _ []*http.Request) error {
	return ErrRedirectBlocked
}

// NewSafeHTTPClient constructs an *http.Client protected by safe outbound dialing
// and strict redirect blocking.
func NewSafeHTTPClient() *http.Client {
	return defaultHTTPClient()
}

func newSafeHTTPClientWithResolver(resolver ipLookupResolver) *http.Client {
	tr := defaultHTTPTransport()
	tr.DialContext = newSafeDialContext(&net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
	}, resolver)
	return &http.Client{
		Transport:     tr,
		CheckRedirect: safeCheckRedirect,
	}
}
