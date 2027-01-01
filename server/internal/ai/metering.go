package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const (
	KeySourcePlatform   = "platform"
	KeySourceBYOK       = "byok"
	KeySourceMock       = "mock"
	ErrCodeBYOKRequired = "AI_DAILY_QUOTA_EXCEEDED"
)

// ErrBYOKRequired is returned by ai.Registry when a request bypassed daily quota via the
// X-AI-BYOK declaration header but failed to supply a non-empty caller apiKey.
var ErrBYOKRequired = errors.New("AI_DAILY_QUOTA_EXCEEDED: caller apiKey is required when bypassing daily quota with BYOK header")

// CallMeta carries business-level observability metadata through context.Context
// so ai.Registry can emit uniform metering events across all AI and Agent entry points.
type CallMeta struct {
	SchoolID                string
	UserID                  string
	Role                    string
	Endpoint                string
	AgentRunID              string
	SessionID               string
	Title                   string
	Locale                  string
	IsDemo                  bool
	FamilyPackBilled        bool
	FamilyPackReservationID string
}

type callMetaContextKey struct{}
type skipUsageEmitContextKey struct{}
type requireBYOKContextKey struct{}
type forceMockContextKey struct{}

// WithForceMock 标记当前请求必须强制路由至本地 Mock 提供商（用于演示账号成本隔离）。
func WithForceMock(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, forceMockContextKey{}, true)
}

// IsForceMock 返回当前上下文是否要求强制降级为本地 Mock 提供商。
func IsForceMock(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	v, _ := ctx.Value(forceMockContextKey{}).(bool)
	return v
}

// WithRequireBYOK marks ctx as having bypassed daily quota via a BYOK header declaration.
// Downstream ai.Registry calls MUST reject empty caller apiKey instead of falling back
// to platform or school-managed keys.
func WithRequireBYOK(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, requireBYOKContextKey{}, true)
}

// IsRequireBYOK reports whether ctx requires an explicit caller-supplied apiKey.
func IsRequireBYOK(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	req, _ := ctx.Value(requireBYOKContextKey{}).(bool)
	return req
}

// WithCallMeta attaches (or merges non-empty fields into) CallMeta on ctx.
func WithCallMeta(ctx context.Context, meta CallMeta) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	existing := CallMetaFromContext(ctx)
	merged := existing
	if v := strings.TrimSpace(meta.SchoolID); v != "" {
		merged.SchoolID = v
	}
	if v := strings.TrimSpace(meta.UserID); v != "" {
		merged.UserID = v
	}
	if v := strings.TrimSpace(meta.Role); v != "" {
		merged.Role = v
	}
	if v := strings.TrimSpace(meta.Endpoint); v != "" {
		merged.Endpoint = v
	}
	if v := strings.TrimSpace(meta.AgentRunID); v != "" {
		merged.AgentRunID = v
	}
	if v := strings.TrimSpace(meta.SessionID); v != "" {
		merged.SessionID = v
	}
	if v := strings.TrimSpace(meta.Title); v != "" {
		merged.Title = v
	}
	if v := strings.TrimSpace(meta.Locale); v != "" {
		merged.Locale = v
	}
	if meta.IsDemo {
		merged.IsDemo = true
	}
	if meta.FamilyPackBilled {
		merged.FamilyPackBilled = true
	}
	if v := strings.TrimSpace(meta.FamilyPackReservationID); v != "" {
		merged.FamilyPackReservationID = v
	}
	return context.WithValue(ctx, callMetaContextKey{}, merged)
}

// CallMetaFromContext extracts CallMeta from ctx (zero value if unset).
func CallMetaFromContext(ctx context.Context) CallMeta {
	if ctx == nil {
		return CallMeta{}
	}
	meta, _ := ctx.Value(callMetaContextKey{}).(CallMeta)
	return meta
}

func withSkipUsageEmit(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, skipUsageEmitContextKey{}, true)
}

func shouldSkipUsageEmit(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	skip, _ := ctx.Value(skipUsageEmitContextKey{}).(bool)
	return skip
}

// ResolveKeySource classifies whether an invocation used the platform default key,
// a caller-supplied BYOK key, or the local mock fallback.
func ResolveKeySource(provider ProviderID, reqAPIKey string) string {
	if provider == ProviderMock {
		return KeySourceMock
	}
	if strings.TrimSpace(reqAPIKey) != "" {
		return KeySourceBYOK
	}
	return KeySourcePlatform
}

// UsageEvent is the normalized observability and billing record emitted by ai.Registry
// for every Chat, ChatStream, ChatWithToolsStream, and TestConnection invocation.
type UsageEvent struct {
	SessionID         string
	SchoolID          string
	UserID            string
	Role              string
	Endpoint          string
	Provider          ProviderID
	RequestedProvider ProviderID
	Model             string
	Locale            string
	Title             string
	KeySource               string // "platform" | "byok" | "mock"
	AgentRunID              string
	FamilyPackBilled        bool
	FamilyPackReservationID string
	PromptTokens        int
	CompletionTokens    int
	TotalTokens         int
	CachedTokens        int
	CacheCreationTokens int
	ReasoningTokens     int
	EstimatedCostMicros int64
	TTFTMs              int64
	UpstreamTTFTMs      int64
	ClientTTFTMs        int64
	LatencyMs           int64
	IsEstimated       bool
	UsedFallback      bool
	Status            string // "success" | "fallback" | "error"
	ErrorCode         string
	ErrorMessage      string
	LLMCallsCount     int
	CreatedAt         time.Time
}

// UsageHook receives normalized UsageEvent records from ai.Registry.
type UsageHook func(ctx context.Context, ev UsageEvent)

// ClassifyErrorCode derives a stable, non-sensitive error code for AI metering logs.
func ClassifyErrorCode(ctx context.Context, err error) string {
	return classifyAIErrorCode(ctx, err)
}

// classifyAIErrorCode derives a stable, non-sensitive error code for metering logs.
func classifyAIErrorCode(ctx context.Context, err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, ErrInvalidBaseURL) {
		return ErrCodeInvalidBaseURL
	}
	if errors.Is(err, ErrCustomEndpointRequiresAPIKey) {
		return ErrCodeCustomEndpointRequiresAPIKey
	}
	if timeoutErr, ok := errors.AsType[*UpstreamTimeoutError](err); ok && timeoutErr != nil {
		switch timeoutErr.Kind {
		case TimeoutKindStreamIdle:
			return "STREAM_IDLE_TIMEOUT"
		case TimeoutKindStreamTotal:
			return "STREAM_TOTAL_TIMEOUT"
		default:
			return "UPSTREAM_TIMEOUT"
		}
	}
	if errors.Is(err, context.Canceled) || (ctx != nil && errors.Is(ctx.Err(), context.Canceled)) {
		return "CONTEXT_CANCELED"
	}
	if errors.Is(err, context.DeadlineExceeded) || (ctx != nil && errors.Is(ctx.Err(), context.DeadlineExceeded)) {
		return "DEADLINE_EXCEEDED"
	}
	if httpErr, ok := errors.AsType[*UpstreamHTTPError](err); ok && httpErr != nil {
		switch {
		case httpErr.StatusCode == http.StatusBadRequest:
			return "UPSTREAM_400"
		case httpErr.StatusCode == http.StatusUnauthorized || httpErr.StatusCode == http.StatusForbidden:
			return "UPSTREAM_AUTH_ERROR"
		case httpErr.StatusCode == http.StatusTooManyRequests:
			return "UPSTREAM_429"
		case httpErr.StatusCode >= 500:
			return "UPSTREAM_5XX"
		default:
			return fmt.Sprintf("UPSTREAM_%d", httpErr.StatusCode)
		}
	}
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "circuit breaker"):
		return "CIRCUIT_BREAKER_OPEN"
	case strings.Contains(msg, "not configured"):
		return "PROVIDER_NOT_CONFIGURED"
	case strings.Contains(msg, "unknown ai provider"):
		return "UNKNOWN_PROVIDER"
	case IsContextLengthExceededError(err):
		return "CONTEXT_LENGTH_EXCEEDED"
	default:
		return "AI_UPSTREAM_ERROR"
	}
}

func elapsedTTFTMs(startedAt time.Time) int64 {
	ms := time.Since(startedAt).Milliseconds()
	if ms < 1 {
		return 1
	}
	return ms
}
