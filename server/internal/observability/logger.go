package observability

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	RequestIDHeader = "X-Request-ID"
	GinRequestIDKey = "request_id"
	GinTraceIDKey   = "trace_id"
)

type requestIDContextKey struct{}

// WithRequestID returns a derived context carrying requestID.
func WithRequestID(ctx context.Context, requestID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(requestID) == "" {
		return ctx
	}
	return context.WithValue(ctx, requestIDContextKey{}, strings.TrimSpace(requestID))
}

// RequestIDFromContext extracts the request ID stored on ctx, if any.
func RequestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if v, ok := ctx.Value(requestIDContextKey{}).(string); ok {
		return v
	}
	return ""
}

// RequestIDFromGin extracts the request ID from Gin context, request context, or response header.
func RequestIDFromGin(c *gin.Context) string {
	if c == nil {
		return ""
	}
	if id := strings.TrimSpace(c.GetString(GinRequestIDKey)); id != "" {
		return id
	}
	if c.Request != nil {
		if id := RequestIDFromContext(c.Request.Context()); id != "" {
			return id
		}
	}
	if c.Writer != nil {
		if id := strings.TrimSpace(c.Writer.Header().Get(RequestIDHeader)); id != "" {
			return id
		}
	}
	return ""
}

// LoggerFromContext returns slog.Default() enriched with request_id / trace_id if present in ctx.
func LoggerFromContext(ctx context.Context) *slog.Logger {
	logger := slog.Default()
	if reqID := RequestIDFromContext(ctx); reqID != "" {
		return logger.With("request_id", reqID, "trace_id", reqID)
	}
	return logger
}

// SanitizeRequestID validates an externally provided X-Request-ID against [A-Za-z0-9_-]{4,128}
// to prevent CRLF log injection and oversized headers.
func SanitizeRequestID(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) < 4 || len(trimmed) > 128 {
		return "", false
	}
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		isAlphaNum := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
		if !isAlphaNum && ch != '-' && ch != '_' {
			return "", false
		}
	}
	return trimmed, true
}

// GenerateRequestID creates a cryptographically random 32-character hex request ID.
func GenerateRequestID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "req_fallback_0000000000000000"
	}
	return hex.EncodeToString(buf)
}

// RedactingHandler wraps any slog.Handler to automatically mask sensitive keys and PII/tokens
// and inject request_id / trace_id from ctx before records are serialized.
type RedactingHandler struct {
	next         slog.Handler
	hasRequestID bool
	hasTraceID   bool
	inGroup      bool
}

// NewRedactingHandler wraps next with automatic redaction and context trace propagation.
func NewRedactingHandler(next slog.Handler) *RedactingHandler {
	return &RedactingHandler{next: next}
}

func (h *RedactingHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next.Enabled(ctx, level)
}

func (h *RedactingHandler) Handle(ctx context.Context, r slog.Record) error {
	clean := slog.NewRecord(r.Time, r.Level, RedactString(r.Message, DefaultMaxMsgBytes), r.PC)
	recHasReqID := h.hasRequestID
	recHasTraceID := h.hasTraceID

	r.Attrs(func(a slog.Attr) bool {
		if !h.inGroup {
			switch a.Key {
			case GinRequestIDKey:
				recHasReqID = true
			case GinTraceIDKey:
				recHasTraceID = true
			}
		}
		clean.AddAttrs(redactAttr(a))
		return true
	})

	if !h.inGroup {
		if reqID := RequestIDFromContext(ctx); reqID != "" {
			if !recHasReqID {
				clean.AddAttrs(slog.String(GinRequestIDKey, reqID))
			}
			if !recHasTraceID {
				clean.AddAttrs(slog.String(GinTraceIDKey, reqID))
			}
		}
	}

	return h.next.Handle(ctx, clean)
}

func (h *RedactingHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	redacted := make([]slog.Attr, 0, len(attrs))
	hasReqID := h.hasRequestID
	hasTraceID := h.hasTraceID
	for _, a := range attrs {
		if !h.inGroup {
			switch a.Key {
			case GinRequestIDKey:
				hasReqID = true
			case GinTraceIDKey:
				hasTraceID = true
			}
		}
		redacted = append(redacted, redactAttr(a))
	}
	return &RedactingHandler{
		next:         h.next.WithAttrs(redacted),
		hasRequestID: hasReqID,
		hasTraceID:   hasTraceID,
		inGroup:      h.inGroup,
	}
}

func (h *RedactingHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	return &RedactingHandler{
		next:         h.next.WithGroup(name),
		hasRequestID: h.hasRequestID,
		hasTraceID:   h.hasTraceID,
		inGroup:      true,
	}
}

func redactAttr(a slog.Attr) slog.Attr {
	a.Value = a.Value.Resolve()
	if IsSensitiveKey(a.Key) {
		return slog.String(a.Key, RedactedPlaceholder)
	}
	switch a.Value.Kind() {
	case slog.KindString:
		return slog.String(a.Key, RedactString(a.Value.String(), DefaultMaxStackByte))
	case slog.KindGroup:
		attrs := a.Value.Group()
		cleaned := make([]slog.Attr, 0, len(attrs))
		for _, sub := range attrs {
			cleaned = append(cleaned, redactAttr(sub))
		}
		return slog.Attr{Key: a.Key, Value: slog.GroupValue(cleaned...)}
	case slog.KindAny:
		anyVal := a.Value.Any()
		switch v := anyVal.(type) {
		case error:
			if v != nil {
				return slog.String(a.Key, RedactString(v.Error(), DefaultMaxMsgBytes))
			}
		case fmt.Stringer:
			if v != nil {
				return slog.String(a.Key, RedactString(v.String(), DefaultMaxMsgBytes))
			}
		case map[string]any:
			return slog.Any(a.Key, RedactMap(v, 4))
		}
	}
	return a
}

// ParseLogLevel parses LOG_LEVEL env values with sensible defaults based on APP_ENV.
func ParseLogLevel(raw, appEnv string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "info":
		return slog.LevelInfo
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		if strings.EqualFold(strings.TrimSpace(appEnv), "production") {
			return slog.LevelInfo
		}
		return slog.LevelDebug
	}
}

// InitLogger initializes and sets the global slog.Default() JSON logger with automatic redaction.
func InitLogger(appEnv, logLevel string, out io.Writer) *slog.Logger {
	if out == nil {
		out = os.Stdout
	}
	level := ParseLogLevel(logLevel, appEnv)
	jsonHandler := slog.NewJSONHandler(out, &slog.HandlerOptions{
		Level: level,
	})
	logger := slog.New(NewRedactingHandler(jsonHandler))
	slog.SetDefault(logger)
	return logger
}
