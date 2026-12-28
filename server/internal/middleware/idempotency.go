package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	IdempotencyKeyHeader     = "Idempotency-Key"
	IdempotentReplayedHeader = "X-Idempotent-Replayed"
	maxIdempotencyKeyLen     = 128
	maxIdempotencyBodyBytes  = 256 * 1024 // 256 KiB
	DefaultIdempotencyTTL    = 7 * 24 * time.Hour
)

type responseCaptureWriter struct {
	gin.ResponseWriter
	body bytes.Buffer
}

func (w *responseCaptureWriter) Write(b []byte) (int, error) {
	if w.body.Len() < maxIdempotencyBodyBytes {
		remain := maxIdempotencyBodyBytes - w.body.Len()
		if len(b) <= remain {
			w.body.Write(b)
		} else {
			w.body.Write(b[:remain])
		}
	}
	return w.ResponseWriter.Write(b)
}

func (w *responseCaptureWriter) WriteString(s string) (int, error) {
	if w.body.Len() < maxIdempotencyBodyBytes {
		remain := maxIdempotencyBodyBytes - w.body.Len()
		if len(s) <= remain {
			w.body.WriteString(s)
		} else {
			w.body.WriteString(s[:remain])
		}
	}
	return w.ResponseWriter.WriteString(s)
}

func isValidIdempotencyKey(key string) bool {
	if len(key) == 0 || len(key) > maxIdempotencyKeyLen {
		return false
	}
	for i := 0; i < len(key); i++ {
		ch := key[i]
		if ch < 0x21 || ch > 0x7E {
			return false
		}
	}
	return true
}

// IdempotencyMiddleware enforces Idempotency-Key replay protection on authenticated mutating routes.
// Requests without an Idempotency-Key header pass through transparently for backward compatibility.
func IdempotencyMiddleware(store repository.IdempotencyStore, ttl time.Duration) gin.HandlerFunc {
	if ttl <= 0 {
		ttl = DefaultIdempotencyTTL
	}
	return func(c *gin.Context) {
		if store == nil || c == nil || c.Request == nil {
			c.Next()
			return
		}
		rawKey := strings.TrimSpace(c.GetHeader(IdempotencyKeyHeader))
		if rawKey == "" {
			c.Next()
			return
		}
		if !isValidIdempotencyKey(rawKey) {
			apierror.WriteError(c, apierror.BadRequest(
				"INVALID_IDEMPOTENCY_KEY",
				"Idempotency-Key 请求头格式无效（长度须为 1-128 位可见 ASCII 字符）",
			), false)
			c.Abort()
			return
		}

		user, ok := auth.CurrentUser(c)
		if !ok || user == nil || strings.TrimSpace(user.ID) == "" {
			c.Next()
			return
		}

		var bodyBytes []byte
		if c.Request.Body != nil {
			raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxIdempotencyBodyBytes+1))
			if err != nil {
				apierror.WriteError(c, apierror.BadRequest("INVALID_REQUEST_BODY", "读取请求内容失败"), false)
				c.Abort()
				return
			}
			// Always restore body for downstream handlers
			c.Request.Body = io.NopCloser(bytes.NewReader(raw))
			if len(raw) > maxIdempotencyBodyBytes {
				// Payload too large to cache idempotently; pass through cleanly
				c.Next()
				return
			}
			bodyBytes = raw
		}

		sum := sha256.Sum256(bodyBytes)
		requestHash := hex.EncodeToString(sum[:])

		scopeKey := strings.TrimSpace(user.SchoolID) + ":" + strings.TrimSpace(user.ID) + ":" + c.Request.Method + ":" + c.Request.URL.Path

		claimRes, err := store.Claim(c.Request.Context(), scopeKey, rawKey, requestHash, ttl)
		if err != nil {
			slog.WarnContext(c.Request.Context(), "idempotency_claim_failed",
				slog.String("scope_key", scopeKey),
				slog.String("error", err.Error()),
			)
			// Fail open on unexpected store error so legitimate traffic isn't blocked.
			c.Next()
			return
		}

		switch claimRes.Outcome {
		case repository.IdempotencyOutcomeReplay:
			rec := claimRes.Record
			status := rec.ResponseStatus
			if status <= 0 {
				status = http.StatusOK
			}
			contentType := rec.ResponseContentType
			if contentType == "" {
				contentType = "application/json; charset=utf-8"
			}
			c.Header(IdempotentReplayedHeader, "true")
			c.Data(status, contentType, []byte(rec.ResponseBody))
			c.Abort()
			return

		case repository.IdempotencyOutcomeHashConflict:
			apierror.WriteError(c, apierror.Conflict(
				"IDEMPOTENCY_KEY_CONFLICT",
				"相同的幂等键被用于不同的请求内容，请刷新页面后重新提交",
			), false)
			c.Abort()
			return

		case repository.IdempotencyOutcomeInProgress:
			apierror.WriteError(c, apierror.Conflict(
				"IDEMPOTENCY_IN_PROGRESS",
				"相同请求正在处理中，请稍候自动重试",
			), false)
			c.Abort()
			return
		}

		// Outcome == Acquired: capture response and persist or release on transient error.
		origWriter := c.Writer
		capture := &responseCaptureWriter{ResponseWriter: origWriter}
		c.Writer = capture

		c.Next()

		status := capture.Status()
		// Release key on server errors or retryable auth/timeout/rate-limit errors so clients can retry.
		if status >= 500 || status == http.StatusUnauthorized || status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status == 0 {
			_ = store.Release(c.Request.Context(), scopeKey, rawKey)
			return
		}

		contentType := capture.Header().Get("Content-Type")
		if contentType == "" {
			contentType = "application/json; charset=utf-8"
		}
		if err := store.Complete(c.Request.Context(), scopeKey, rawKey, status, contentType, capture.body.String()); err != nil {
			slog.WarnContext(c.Request.Context(), "idempotency_complete_failed",
				slog.String("scope_key", scopeKey),
				slog.String("error", err.Error()),
			)
		}
	}
}
