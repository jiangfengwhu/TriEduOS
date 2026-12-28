package middleware

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func setupIdempotencyTestRouter(store repository.IdempotencyStore, handlerFn gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/api/test-write", func(c *gin.Context) {
		userID := c.GetHeader("X-Test-User")
		schoolID := c.GetHeader("X-Test-School")
		if userID != "" {
			c.Set(auth.ContextUserKey, &auth.AuthUser{
				ID:       userID,
				SchoolID: schoolID,
				Role:     "teacher",
			})
		}
		c.Next()
	}, IdempotencyMiddleware(store, time.Hour), handlerFn)
	return r
}

func TestIdempotencyMiddleware_ReplaysSameKeyAndPreventsDuplicateWrite(t *testing.T) {
	store := repository.NewMemoryIdempotencyStore()
	var calls atomic.Int32
	r := setupIdempotencyTestRouter(store, func(c *gin.Context) {
		n := calls.Add(1)
		c.JSON(http.StatusCreated, gin.H{"ok": true, "callCount": n})
	})

	body := []byte(`{"score":95,"feedback":"完成得很棒"}`)

	// First request executes handler
	req1 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Test-User", "u_teacher_1")
	req1.Header.Set("X-Test-School", "sch_1")
	req1.Header.Set(IdempotencyKeyHeader, "idem-grade-001")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)

	if w1.Code != http.StatusCreated {
		t.Fatalf("first request expected 201, got %d", w1.Code)
	}
	if w1.Header().Get(IdempotentReplayedHeader) != "" {
		t.Fatalf("first request must not be marked replayed")
	}

	// Second request with identical key + payload replays cached response without re-running handler
	req2 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Test-User", "u_teacher_1")
	req2.Header.Set("X-Test-School", "sch_1")
	req2.Header.Set(IdempotencyKeyHeader, "idem-grade-001")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)

	if w2.Code != http.StatusCreated {
		t.Fatalf("replay request expected 201, got %d", w2.Code)
	}
	if w2.Header().Get(IdempotentReplayedHeader) != "true" {
		t.Fatalf("expected X-Idempotent-Replayed: true on replay")
	}
	if w2.Body.String() != w1.Body.String() {
		t.Fatalf("expected identical body on replay: want %q got %q", w1.Body.String(), w2.Body.String())
	}
	if calls.Load() != 1 {
		t.Fatalf("handler should only execute once, got %d", calls.Load())
	}

	// Third request with same key but different payload -> 409 Conflict
	req3 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader([]byte(`{"score":88}`)))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("X-Test-User", "u_teacher_1")
	req3.Header.Set("X-Test-School", "sch_1")
	req3.Header.Set(IdempotencyKeyHeader, "idem-grade-001")
	w3 := httptest.NewRecorder()
	r.ServeHTTP(w3, req3)

	if w3.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on payload mismatch, got %d: %s", w3.Code, w3.Body.String())
	}

	// Fourth request from a different user/school with same key -> isolated, executes fresh!
	req4 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader(body))
	req4.Header.Set("Content-Type", "application/json")
	req4.Header.Set("X-Test-User", "u_teacher_2")
	req4.Header.Set("X-Test-School", "sch_2")
	req4.Header.Set(IdempotencyKeyHeader, "idem-grade-001")
	w4 := httptest.NewRecorder()
	r.ServeHTTP(w4, req4)

	if w4.Code != http.StatusCreated {
		t.Fatalf("isolated user request expected 201, got %d", w4.Code)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected isolated user to execute handler once, total calls=%d", calls.Load())
	}
}

func TestIdempotencyMiddleware_ReleasesKeyOnServerError(t *testing.T) {
	store := repository.NewMemoryIdempotencyStore()
	var calls atomic.Int32
	r := setupIdempotencyTestRouter(store, func(c *gin.Context) {
		n := calls.Add(1)
		if n == 1 {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "transient"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "attempt": n})
	})

	body := []byte(`{"body":"家校留言"}`)

	req1 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Test-User", "u_parent_1")
	req1.Header.Set("X-Test-School", "sch_1")
	req1.Header.Set(IdempotencyKeyHeader, "idem-msg-500")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on first attempt, got %d", w1.Code)
	}

	// Retry with same key succeeds because 500 released the lock
	req2 := httptest.NewRequest(http.MethodPost, "/api/test-write", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Test-User", "u_parent_1")
	req2.Header.Set("X-Test-School", "sch_1")
	req2.Header.Set(IdempotencyKeyHeader, "idem-msg-500")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusOK {
		t.Fatalf("expected 200 on retry after 500, got %d: %s", w2.Code, w2.Body.String())
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 calls, got %d", calls.Load())
	}
}
