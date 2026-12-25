package apierror

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestWriteErrorIncludesRequestIDAndLogs5xx(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var buf bytes.Buffer
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() {
		slog.SetDefault(prevLogger)
		SetServerErrorObserver(nil)
	})

	var observed []ServerErrorEvent
	SetServerErrorObserver(func(_ *gin.Context, ev ServerErrorEvent) {
		observed = append(observed, ev)
	})

	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("request_id", "req-5xx-test-01")
		c.Header("X-Request-ID", "req-5xx-test-01")
		c.Next()
	})
	r.GET("/api/unwrapped", func(c *gin.Context) {
		WriteError(c, errors.New("pq: connection refused to db"), true)
	})
	r.GET("/api/badreq", func(c *gin.Context) {
		WriteError(c, BadRequest("BAD_INPUT", "Invalid field"), true)
	})

	// 1. Unwrapped 5xx error in production hides raw error in body, includes requestId, logs ERROR, notifies observer
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/unwrapped", nil))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}
	var res struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"requestId"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("unmarshal 500 response: %v", err)
	}
	if res.Error.Message != "Internal server error" {
		t.Fatalf("expected production-safe message, got %q", res.Error.Message)
	}
	if res.Error.RequestID != "req-5xx-test-01" {
		t.Fatalf("expected requestId=req-5xx-test-01, got %q", res.Error.RequestID)
	}
	if !strings.Contains(buf.String(), "pq: connection refused to db") || !strings.Contains(buf.String(), "req-5xx-test-01") {
		t.Fatalf("expected raw error and request_id in slog output, got: %s", buf.String())
	}
	if len(observed) != 1 || observed[0].Status != 500 || observed[0].RequestID != "req-5xx-test-01" {
		t.Fatalf("expected 1 observed 5xx event, got %+v", observed)
	}

	// 2. 4xx error includes requestId and does NOT trigger 5xx observer
	w400 := httptest.NewRecorder()
	r.ServeHTTP(w400, httptest.NewRequest(http.MethodGet, "/api/badreq", nil))
	if w400.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w400.Code)
	}
	if err := json.Unmarshal(w400.Body.Bytes(), &res); err != nil {
		t.Fatalf("unmarshal 400 response: %v", err)
	}
	if res.Error.RequestID != "req-5xx-test-01" {
		t.Fatalf("expected requestId on 400 response, got %q", res.Error.RequestID)
	}
	if len(observed) != 1 {
		t.Fatalf("expected 4xx not to trigger 5xx observer, got %d events", len(observed))
	}
}

func TestBindJSONWithLimitRejectsOversizedBodyWith413(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.POST("/small", func(c *gin.Context) {
		var dst map[string]any
		if err := BindJSONWithLimit(c, &dst, false, 32); err != nil {
			WriteError(c, err, true)
			return
		}
		c.JSON(http.StatusOK, dst)
	})

	// Within limit -> 200
	wOK := httptest.NewRecorder()
	reqOK := httptest.NewRequest(http.MethodPost, "/small", strings.NewReader(`{"ok":true}`))
	r.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for small JSON, got %d", wOK.Code)
	}

	// Exceeding limit -> 413 PAYLOAD_TOO_LARGE
	wBig := httptest.NewRecorder()
	reqBig := httptest.NewRequest(http.MethodPost, "/small", strings.NewReader(`{"data":"`+strings.Repeat("x", 64)+`"}`))
	r.ServeHTTP(wBig, reqBig)
	if wBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized JSON, got %d (%s)", wBig.Code, wBig.Body.String())
	}
	if !strings.Contains(wBig.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("expected PAYLOAD_TOO_LARGE code, got %s", wBig.Body.String())
	}
}
