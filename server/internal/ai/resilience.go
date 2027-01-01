package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	DefaultRetryMaxRetries  = 2
	DefaultRetryBaseBackoff = 200 * time.Millisecond
	DefaultRetryMaxBackoff  = 5 * time.Second
)

// RetryPolicy configures bounded exponential backoff with full jitter for transient AI upstream failures.
type RetryPolicy struct {
	MaxRetries  int
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
}

// DefaultRetryPolicyFromEnv reads retry settings from environment variables with safe out-of-the-box defaults.
// Supported variables:
//   - AI_RETRY_MAX_RETRIES (non-negative integer, default 2)
//   - AI_RETRY_BASE_BACKOFF (Go duration, default 200ms)
//   - AI_RETRY_MAX_BACKOFF (Go duration, default 5s)
func DefaultRetryPolicyFromEnv() RetryPolicy {
	maxRetries := parseNonNegativeIntEnv("AI_RETRY_MAX_RETRIES", DefaultRetryMaxRetries)
	baseBackoff := parsePositiveDurationEnv("AI_RETRY_BASE_BACKOFF", DefaultRetryBaseBackoff)
	maxBackoff := max(parsePositiveDurationEnv("AI_RETRY_MAX_BACKOFF", DefaultRetryMaxBackoff), baseBackoff)
	return RetryPolicy{
		MaxRetries:  maxRetries,
		BaseBackoff: baseBackoff,
		MaxBackoff:  maxBackoff,
	}
}

// NormalizeRetryPolicy returns a sanitized RetryPolicy with safe defaults when p is nil or has non-positive durations.
func NormalizeRetryPolicy(p *RetryPolicy) RetryPolicy {
	return normalizeRetryPolicy(p)
}

func normalizeRetryPolicy(p *RetryPolicy) RetryPolicy {
	if p == nil {
		return DefaultRetryPolicyFromEnv()
	}
	out := *p
	if out.MaxRetries < 0 {
		out.MaxRetries = 0
	}
	if out.BaseBackoff <= 0 {
		out.BaseBackoff = DefaultRetryBaseBackoff
	}
	if out.MaxBackoff <= 0 {
		out.MaxBackoff = DefaultRetryMaxBackoff
	}
	if out.MaxBackoff < out.BaseBackoff {
		out.MaxBackoff = out.BaseBackoff
	}
	return out
}

// UpstreamHTTPError represents a sanitized non-2xx HTTP response from an external AI vendor.
type UpstreamHTTPError struct {
	Label         string
	StatusCode    int
	BodySnippet   string
	RetryAfter    time.Duration
	HasRetryAfter bool
}

func (e *UpstreamHTTPError) Error() string {
	return fmt.Sprintf("%s (%d): %s", e.Label, e.StatusCode, e.BodySnippet)
}

// IsRetryable reports whether this HTTP status code represents a transient upstream error.
func (e *UpstreamHTTPError) IsRetryable() bool {
	return e != nil && IsRetryableStatusCode(e.StatusCode)
}

// UpstreamTimeoutKind classifies internal upstream/stream timeouts (distinct from caller context cancellation).
type UpstreamTimeoutKind string

const (
	TimeoutKindUpstreamRequest UpstreamTimeoutKind = "upstream_timeout"
	TimeoutKindStreamIdle      UpstreamTimeoutKind = "stream_idle_timeout"
	TimeoutKindStreamTotal     UpstreamTimeoutKind = "stream_total_timeout"
)

// UpstreamTimeoutError represents an internal upstream request timeout, SSE idle timeout,
// or stream total timeout where the caller context was NOT canceled. It is retryable when
// safe (e.g. non-stream or before any streamed text is emitted) and always counts toward
// circuit-breaker failure accounting.
type UpstreamTimeoutError struct {
	Label     string
	Kind      UpstreamTimeoutKind
	Timeout   time.Duration
	Detail    string
	Retryable bool
}

func (e *UpstreamTimeoutError) Error() string {
	if e == nil {
		return ""
	}
	if e.Detail != "" {
		return fmt.Sprintf("%s: %s", e.Label, e.Detail)
	}
	if e.Timeout > 0 {
		return fmt.Sprintf("%s: %s after %v", e.Label, e.Kind, e.Timeout)
	}
	return fmt.Sprintf("%s: %s", e.Label, e.Kind)
}

// IsRetryable reports whether this internal timeout is eligible for automatic retry.
func (e *UpstreamTimeoutError) IsRetryable() bool {
	return e != nil && e.Retryable
}

// aiRequestError wraps a transport/request error with pre-sanitized message text and retry classification,
// exposing only context cancellation/deadline errors via Unwrap so secrets can never leak.
type aiRequestError struct {
	msg       string
	retryable bool
	ctxErr    error
}

func (e *aiRequestError) Error() string {
	return e.msg
}

func (e *aiRequestError) Unwrap() error {
	return e.ctxErr
}

// IsRetryableStatusCode returns true only for transient HTTP status codes (429, 500, 502, 503, 504).
// Client errors such as 400, 401, 403, 404, 422 are strictly non-retryable.
func IsRetryableStatusCode(statusCode int) bool {
	switch statusCode {
	case http.StatusTooManyRequests,
		http.StatusInternalServerError,
		http.StatusBadGateway,
		http.StatusServiceUnavailable,
		http.StatusGatewayTimeout:
		return true
	default:
		return false
	}
}

// IsRetryableError classifies whether err is a transient HTTP or network error eligible for retry
// and circuit-breaker failure accounting.
func IsRetryableError(err error) bool {
	if err == nil {
		return false
	}
	if timeoutErr, ok := errors.AsType[*UpstreamTimeoutError](err); ok {
		return timeoutErr.IsRetryable()
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	if errors.Is(err, ErrCustomEndpointRequiresAPIKey) ||
		errors.Is(err, ErrInvalidBaseURL) ||
		errors.Is(err, ErrRedirectBlocked) {
		return false
	}

	if httpErr, ok := errors.AsType[*UpstreamHTTPError](err); ok {
		return httpErr.IsRetryable()
	}

	if reqErr, ok := errors.AsType[*aiRequestError](err); ok {
		return reqErr.retryable
	}

	return isTransientTransportError(err)
}

func isTransientTransportError(err error) bool {
	if err == nil {
		return false
	}
	if timeoutErr, ok := errors.AsType[*UpstreamTimeoutError](err); ok {
		return timeoutErr.IsRetryable()
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	if errors.Is(err, ErrCustomEndpointRequiresAPIKey) ||
		errors.Is(err, ErrInvalidBaseURL) ||
		errors.Is(err, ErrRedirectBlocked) {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	if errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, syscall.EPIPE) ||
		errors.Is(err, syscall.ETIMEDOUT) ||
		errors.Is(err, syscall.ECONNABORTED) {
		return true
	}
	if netErr, ok := errors.AsType[net.Error](err); ok && netErr.Timeout() {
		return true
	}
	if urlErr, ok := errors.AsType[*url.Error](err); ok && urlErr.Err != nil {
		if errors.Is(urlErr.Err, context.Canceled) || errors.Is(urlErr.Err, context.DeadlineExceeded) {
			return false
		}
		if urlErr.Timeout() {
			return true
		}
		return isTransientTransportError(urlErr.Err)
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "connection reset") ||
		strings.Contains(lower, "broken pipe") ||
		strings.Contains(lower, "tls handshake timeout") ||
		strings.Contains(lower, "timeout awaiting response headers") ||
		strings.Contains(lower, "stream idle timeout") ||
		strings.Contains(lower, "stream total timeout") ||
		strings.Contains(lower, "upstream timeout") ||
		strings.Contains(lower, "unexpected eof") ||
		strings.Contains(lower, "connection refused")
}

// ParseRetryAfter parses an HTTP Retry-After header value in either delta-seconds or HTTP-date format.
func ParseRetryAfter(headerVal string, now time.Time) (time.Duration, bool) {
	trimmed := strings.TrimSpace(headerVal)
	if trimmed == "" {
		return 0, false
	}
	if secs, err := strconv.ParseFloat(trimmed, 64); err == nil && secs >= 0 {
		return time.Duration(secs * float64(time.Second)), true
	}
	if t, err := http.ParseTime(trimmed); err == nil {
		d := max(t.Sub(now), 0)
		return d, true
	}
	return 0, false
}

// ComputeRetryDelay computes the wait duration before the next retry attempt (0-indexed),
// respecting Retry-After (clamped to policy.MaxBackoff) or falling back to exponential backoff with Full Jitter.
func ComputeRetryDelay(attempt int, policy RetryPolicy, retryAfter time.Duration, hasRetryAfter bool) time.Duration {
	return computeRetryDelay(attempt, policy, retryAfter, hasRetryAfter)
}

// computeRetryDelay computes the wait duration before the next retry attempt (0-indexed).
// When Retry-After is provided by the upstream, it takes precedence (clamped to policy.MaxBackoff).
// Otherwise, exponential backoff with Full Jitter in [0, min(MaxBackoff, BaseBackoff * 2^attempt)] is used.
func computeRetryDelay(attempt int, policy RetryPolicy, retryAfter time.Duration, hasRetryAfter bool) time.Duration {
	if hasRetryAfter {
		d := max(retryAfter, 0)
		if policy.MaxBackoff > 0 && d > policy.MaxBackoff {
			d = policy.MaxBackoff
		}
		return d
	}

	exp := policy.BaseBackoff
	if attempt > 0 {
		for range attempt {
			if exp >= policy.MaxBackoff/2 {
				exp = policy.MaxBackoff
				break
			}
			exp *= 2
		}
	}
	if exp > policy.MaxBackoff {
		exp = policy.MaxBackoff
	}
	if exp <= 0 {
		return 0
	}
	// Full Jitter: uniform random duration in [0, exp].
	return time.Duration(rand.Int64N(int64(exp) + 1))
}

// SleepWithContext blocks for duration d or returns early if ctx is canceled or expires.
func SleepWithContext(ctx context.Context, d time.Duration) error {
	return sleepWithContext(ctx, d)
}

func sleepWithContext(ctx context.Context, d time.Duration) error {
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	if d <= 0 {
		return nil
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	if ctx == nil {
		<-timer.C
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func parsePositiveIntEnv(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

func parseNonNegativeIntEnv(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 0 {
		return fallback
	}
	return v
}

func parsePositiveDurationEnv(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return fallback
	}
	return d
}
