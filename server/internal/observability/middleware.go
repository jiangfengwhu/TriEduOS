package observability

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// ServerErrorRecord is a normalized backend error/panic payload passed to an optional ErrorRecorder.
type ServerErrorRecord struct {
	SchoolID       string
	RequestID      string
	ErrorType      string
	Message        string
	Stack          string
	Route          string
	Role           string
	HTTPStatus     int
	ReleaseVersion string
	Metadata       map[string]any
}

// ErrorRecorder persists backend 5xx and panic events into the observability store.
type ErrorRecorder interface {
	RecordBackendError(ctx context.Context, rec ServerErrorRecord)
}

// RequestIDMiddleware extracts a valid upstream X-Request-ID or generates a fresh one,
// storing it in Gin context, request context, and the X-Request-ID response header.
func RequestIDMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		reqID, ok := SanitizeRequestID(c.GetHeader(RequestIDHeader))
		if !ok {
			reqID = GenerateRequestID()
		}
		c.Set(GinRequestIDKey, reqID)
		c.Set(GinTraceIDKey, reqID)
		c.Header(RequestIDHeader, reqID)
		if c.Request != nil {
			c.Request = c.Request.WithContext(WithRequestID(c.Request.Context(), reqID))
		}
		c.Next()
	}
}

const (
	// GinStreamErrorKey flags that a streaming response (e.g. SSE) failed after
	// HTTP 200 headers were already flushed to the client.
	GinStreamErrorKey = "observability_stream_error"
	// GinStreamErrorSummaryKey stores a redacted summary of the streaming error.
	GinStreamErrorSummaryKey = "observability_stream_error_summary"
)

// MarkStreamError marks a Gin context as having encountered a post-header streaming error
// so AccessLogMiddleware elevates the HTTP 200 access log level to ERROR.
func MarkStreamError(c *gin.Context, code, summary string) {
	if c == nil {
		return
	}
	c.Set(GinStreamErrorKey, true)
	cleanCode := strings.TrimSpace(code)
	cleanSummary := RedactString(strings.TrimSpace(summary), 512)
	combined := cleanSummary
	if cleanCode != "" && cleanSummary != "" {
		combined = cleanCode + ": " + cleanSummary
	} else if cleanCode != "" {
		combined = cleanCode
	}
	if combined != "" {
		c.Set(GinStreamErrorSummaryKey, TruncateUTF8(combined, 512))
	}
}

// AccessLogMiddleware emits a single structured JSON access log per HTTP request.
// Healthy /api/health checks are logged at DEBUG level to avoid journald noise.
func AccessLogMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()

		latencyMs := float64(time.Since(start).Microseconds()) / 1000.0
		status := c.Writer.Status()
		route := c.FullPath()
		if route == "" && c.Request != nil && c.Request.URL != nil {
			route = RedactURL(c.Request.URL.Path, 256)
		}
		method := ""
		if c.Request != nil {
			method = c.Request.Method
		}
		reqID := RequestIDFromGin(c)

		attrs := []slog.Attr{
			slog.String("request_id", reqID),
			slog.String("trace_id", reqID),
			slog.String("method", method),
			slog.String("route", route),
			slog.Int("status", status),
			slog.Float64("latency_ms", latencyMs),
			slog.String("client_ip", c.ClientIP()),
			slog.Int("bytes_out", max(0, c.Writer.Size())),
		}

		if user, ok := auth.CurrentUser(c); ok && user != nil {
			attrs = append(attrs,
				slog.String("user_id", user.ID),
				slog.String("user_role", user.Role),
				slog.String("school_id", user.SchoolID),
			)
		}

		streamErrFlag, _ := c.Get(GinStreamErrorKey)
		hasStreamErr, _ := streamErrFlag.(bool)
		streamErrSummary := ""
		if hasStreamErr {
			attrs = append(attrs, slog.Bool("stream_error", true))
			if rawSummary, ok := c.Get(GinStreamErrorSummaryKey); ok {
				if s, ok := rawSummary.(string); ok && strings.TrimSpace(s) != "" {
					streamErrSummary = RedactString(s, 512)
					attrs = append(attrs, slog.String("stream_error_summary", streamErrSummary))
				}
			}
		}

		if len(c.Errors) > 0 {
			attrs = append(attrs, slog.String("error_summary", RedactString(c.Errors.String(), 512)))
		} else if streamErrSummary != "" {
			attrs = append(attrs, slog.String("error_summary", streamErrSummary))
		}

		level := slog.LevelInfo
		if status >= 500 || hasStreamErr {
			level = slog.LevelError
		} else if status >= 400 {
			level = slog.LevelWarn
		} else if route == "/api/health" && status == http.StatusOK {
			level = slog.LevelDebug
		}

		ctx := context.Background()
		if c.Request != nil {
			ctx = c.Request.Context()
		}
		slog.Default().LogAttrs(ctx, level, "http_request", attrs...)
	}
}

// RecoveryMiddleware catches panics during HTTP handling, emits a structured ERROR log
// with a redacted stack trace and request_id, forwards to ErrorRecorder, and returns a 500 JSON envelope.
func RecoveryMiddleware(isProduction bool, recorder ErrorRecorder) gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			r := recover()
			if r == nil {
				return
			}

			reqID := RequestIDFromGin(c)
			route := c.FullPath()
			if route == "" && c.Request != nil && c.Request.URL != nil {
				route = RedactURL(c.Request.URL.Path, 256)
			}
			method := ""
			if c.Request != nil {
				method = c.Request.Method
			}

			userRole := "anonymous"
			schoolID := ""
			if user, ok := auth.CurrentUser(c); ok && user != nil {
				userRole = user.Role
				schoolID = user.SchoolID
			}

			panicMsg := RedactString(fmt.Sprintf("%v", r), DefaultMaxMsgBytes)
			stack := RedactStack(debug.Stack(), DefaultMaxStackByte)

			ctx := context.Background()
			if c.Request != nil {
				ctx = c.Request.Context()
			}
			slog.Default().LogAttrs(ctx, slog.LevelError, "http_panic_recovered",
				slog.String("request_id", reqID),
				slog.String("trace_id", reqID),
				slog.String("method", method),
				slog.String("route", route),
				slog.String("user_role", userRole),
				slog.String("school_id", schoolID),
				slog.String("panic", panicMsg),
				slog.String("stack", stack),
			)

			if recorder != nil {
				recorder.RecordBackendError(ctx, ServerErrorRecord{
					SchoolID:       schoolID,
					RequestID:      reqID,
					ErrorType:      "HTTPPanic",
					Message:        panicMsg,
					Stack:          stack,
					Route:          route,
					Role:           userRole,
					HTTPStatus:     http.StatusInternalServerError,
					ReleaseVersion: CurrentReleaseVersion(),
					Metadata: map[string]any{
						"method": method,
					},
				})
			}

			if !c.Writer.Written() {
				msg := "Internal server error"
				if !isProduction && strings.TrimSpace(panicMsg) != "" {
					msg = "panic: " + panicMsg
				}
				errPayload := gin.H{
					"code":    "INTERNAL_ERROR",
					"message": msg,
				}
				if reqID != "" {
					errPayload["requestId"] = reqID
				}
				c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": errPayload})
			} else {
				c.Abort()
			}
		}()
		c.Next()
	}
}
