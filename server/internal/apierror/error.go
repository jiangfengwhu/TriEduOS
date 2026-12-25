package apierror

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
)

// ServerErrorEvent carries structured metadata for 5xx/unwrapped server errors emitted via WriteError.
type ServerErrorEvent struct {
	RequestID string
	Method    string
	Route     string
	Status    int
	Code      string
	Message   string
	Err       error
}

var (
	serverErrorObserverMu sync.RWMutex
	serverErrorObserver   func(c *gin.Context, ev ServerErrorEvent)
)

// SetServerErrorObserver registers an optional hook invoked whenever WriteError handles a 5xx error.
func SetServerErrorObserver(fn func(c *gin.Context, ev ServerErrorEvent)) {
	serverErrorObserverMu.Lock()
	serverErrorObserver = fn
	serverErrorObserverMu.Unlock()
}

func notifyServerErrorObserver(c *gin.Context, ev ServerErrorEvent) {
	serverErrorObserverMu.RLock()
	fn := serverErrorObserver
	serverErrorObserverMu.RUnlock()
	if fn != nil {
		fn(c, ev)
	}
}

func extractRequestID(c *gin.Context) string {
	if c == nil {
		return ""
	}
	if id := strings.TrimSpace(c.GetString("request_id")); id != "" {
		return id
	}
	if c.Writer != nil {
		if id := strings.TrimSpace(c.Writer.Header().Get("X-Request-ID")); id != "" {
			return id
		}
	}
	return ""
}

// AppError represents a structured HTTP API error matching TriEduOS's
// `{ "error": { "code": "...", "message": "...", ...details } }` contract.
type AppError struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
}

func (e *AppError) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("%s (%d): %s", e.Code, e.Status, e.Message)
}

func New(status int, code, message string) *AppError {
	return &AppError{
		Status:  status,
		Code:    code,
		Message: message,
	}
}

func WithDetails(status int, code, message string, details map[string]any) *AppError {
	return &AppError{
		Status:  status,
		Code:    code,
		Message: message,
		Details: details,
	}
}

func BadRequest(code, message string) *AppError {
	return New(http.StatusBadRequest, code, message)
}

func Unauthorized(code, message string) *AppError {
	return New(http.StatusUnauthorized, code, message)
}

func Forbidden(code, message string) *AppError {
	return New(http.StatusForbidden, code, message)
}

func NotFound(code, message string) *AppError {
	return New(http.StatusNotFound, code, message)
}

func Conflict(code, message string) *AppError {
	return New(http.StatusConflict, code, message)
}

func Gone(code, message string) *AppError {
	return New(http.StatusGone, code, message)
}

func TooManyRequests(code, message string) *AppError {
	return New(http.StatusTooManyRequests, code, message)
}

func PayloadTooLarge(code, message string) *AppError {
	return New(http.StatusRequestEntityTooLarge, code, message)
}

func ServiceUnavailable(code, message string) *AppError {
	return New(http.StatusServiceUnavailable, code, message)
}

func Internal(message string) *AppError {
	return New(http.StatusInternalServerError, "INTERNAL_ERROR", message)
}

// WriteError writes a unified JSON error envelope compatible with TriEduOS API contracts,
// includes requestId when available, and ensures 5xx/unwrapped errors are logged via slog.
func WriteError(c *gin.Context, err error, isProduction bool) {
	if err == nil {
		return
	}

	reqID := extractRequestID(c)
	route := ""
	method := ""
	ctx := context.Background()
	if c != nil {
		route = c.FullPath()
		if route == "" && c.Request != nil && c.Request.URL != nil {
			route = c.Request.URL.Path
		}
		if c.Request != nil {
			method = c.Request.Method
			ctx = c.Request.Context()
		}
	}

	var appErr *AppError
	if errors.As(err, &appErr) {
		payload := gin.H{
			"code":    appErr.Code,
			"message": appErr.Message,
		}
		for k, v := range appErr.Details {
			payload[k] = v
		}
		if reqID != "" {
			payload["requestId"] = reqID
		}
		if appErr.Status >= http.StatusInternalServerError {
			slog.Default().LogAttrs(ctx, slog.LevelError, "api_server_error",
				slog.String("request_id", reqID),
				slog.String("trace_id", reqID),
				slog.String("method", method),
				slog.String("route", route),
				slog.Int("status", appErr.Status),
				slog.String("error_code", appErr.Code),
				slog.String("error", err.Error()),
			)
			notifyServerErrorObserver(c, ServerErrorEvent{
				RequestID: reqID,
				Method:    method,
				Route:     route,
				Status:    appErr.Status,
				Code:      appErr.Code,
				Message:   appErr.Message,
				Err:       err,
			})
		}
		c.AbortWithStatusJSON(appErr.Status, gin.H{"error": payload})
		return
	}

	slog.Default().LogAttrs(ctx, slog.LevelError, "api_internal_error",
		slog.String("request_id", reqID),
		slog.String("trace_id", reqID),
		slog.String("method", method),
		slog.String("route", route),
		slog.Int("status", http.StatusInternalServerError),
		slog.String("error_code", "INTERNAL_ERROR"),
		slog.String("error", err.Error()),
	)
	notifyServerErrorObserver(c, ServerErrorEvent{
		RequestID: reqID,
		Method:    method,
		Route:     route,
		Status:    http.StatusInternalServerError,
		Code:      "INTERNAL_ERROR",
		Message:   err.Error(),
		Err:       err,
	})

	msg := "Internal server error"
	if !isProduction {
		msg = err.Error()
	}
	payload := gin.H{
		"code":    "INTERNAL_ERROR",
		"message": msg,
	}
	if reqID != "" {
		payload["requestId"] = reqID
	}
	c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": payload})
}

// DefaultMaxJSONBodyBytes is the default maximum JSON request body size accepted by BindJSON (1 MiB).
const DefaultMaxJSONBodyBytes int64 = 1 << 20

// LargePayloadMaxJSONBodyBytes is the elevated maximum JSON request body size for
// vision/OCR Base64 image upload endpoints (10 MiB).
const LargePayloadMaxJSONBodyBytes int64 = 10 << 20

// BindJSON decodes the request body into dst with the default 1 MiB body limit,
// returning 413 PAYLOAD_TOO_LARGE if exceeded or 400 INVALID_JSON on malformed JSON.
// When optional is true, an empty request body is accepted without error.
func BindJSON(c *gin.Context, dst any, optional bool) error {
	return BindJSONWithLimit(c, dst, optional, DefaultMaxJSONBodyBytes)
}

// BindJSONWithLimit decodes the request body into dst enforcing a hard byte limit
// via http.MaxBytesReader so oversized payloads are rejected with HTTP 413 while keeping memory bounded.
func BindJSONWithLimit(c *gin.Context, dst any, optional bool, maxBytes int64) error {
	if c == nil || c.Request == nil || c.Request.Body == nil {
		if optional {
			return nil
		}
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxJSONBodyBytes
	}

	var reader io.Reader
	if c.Writer != nil {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
		reader = c.Request.Body
	} else {
		reader = io.LimitReader(c.Request.Body, maxBytes+1)
	}

	raw, err := io.ReadAll(reader)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			return PayloadTooLarge("PAYLOAD_TOO_LARGE", fmt.Sprintf("请求体大小超出限制（最大允许 %d 字节）", maxBytesErr.Limit))
		}
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
	}
	if int64(len(raw)) > maxBytes {
		return PayloadTooLarge("PAYLOAD_TOO_LARGE", fmt.Sprintf("请求体大小超出限制（最大允许 %d 字节）", maxBytes))
	}

	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		if optional {
			return nil
		}
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
	}

	if err := json.Unmarshal(trimmed, dst); err != nil {
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
	}
	return nil
}

// OptionalString distinguishes omitted JSON fields from explicit null or string values.
type OptionalString struct {
	Set   bool
	Null  bool
	Value string
}

func (o *OptionalString) UnmarshalJSON(data []byte) error {
	o.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" {
		o.Null = true
		o.Value = ""
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	o.Null = false
	o.Value = s
	return nil
}

// OptionalInt distinguishes omitted JSON fields from explicit null or integer values.
type OptionalInt struct {
	Set   bool
	Null  bool
	Value int
}

func (o *OptionalInt) UnmarshalJSON(data []byte) error {
	o.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" {
		o.Null = true
		o.Value = 0
		return nil
	}
	var n int
	if err := json.Unmarshal(data, &n); err != nil {
		return err
	}
	o.Null = false
	o.Value = n
	return nil
}
