package apierror

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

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

func ServiceUnavailable(code, message string) *AppError {
	return New(http.StatusServiceUnavailable, code, message)
}

func Internal(message string) *AppError {
	return New(http.StatusInternalServerError, "INTERNAL_ERROR", message)
}

// WriteError writes a unified JSON error envelope compatible with src/worker/index.ts.
func WriteError(c *gin.Context, err error, isProduction bool) {
	if err == nil {
		return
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
		c.AbortWithStatusJSON(appErr.Status, gin.H{"error": payload})
		return
	}

	msg := "Internal server error"
	if !isProduction {
		msg = err.Error()
	}
	c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{
		"error": gin.H{
			"code":    "INTERNAL_ERROR",
			"message": msg,
		},
	})
}

// BindJSON decodes the request body into dst, returning a 400 INVALID_JSON AppError on failure.
// When optional is true, an empty request body is accepted without error.
func BindJSON(c *gin.Context, dst any, optional bool) error {
	if c.Request == nil || c.Request.Body == nil {
		if optional {
			return nil
		}
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
	}

	raw, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return BadRequest("INVALID_JSON", "Request body must be valid JSON")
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
