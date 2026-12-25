package observability

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestRedactStringAndMap(t *testing.T) {
	raw := "Authorization: Bearer super_secret_token_12345 email=teacher@school.edu.cn phone=13812345678 idcard=11010519900101123X apiKey=sk-proj-abc1234567890xyz jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSJ9.abcdef123456"
	redacted := RedactString(raw, 0)

	for _, forbidden := range []string{
		"super_secret_token_12345",
		"teacher@school.edu.cn",
		"13812345678",
		"11010519900101123X",
		"sk-proj-abc1234567890xyz",
		"eyJhbGciOiJIUzI1NiJ9",
	} {
		if strings.Contains(redacted, forbidden) {
			t.Fatalf("expected %q to be redacted, got: %s", forbidden, redacted)
		}
	}

	m := RedactMap(map[string]any{
		"password":      "MySecretPass!",
		"Authorization": "Bearer abcdef",
		"apiKey":        "sk-1234567890abcdef",
		"safeField":     "contact parent@example.com or 13900001111",
		"nested": map[string]any{
			"resetToken": "tok_99999",
			"route":      "/api/classes",
		},
	}, 4)

	if m["password"] != RedactedPlaceholder {
		t.Fatalf("expected password masked, got %v", m["password"])
	}
	if m["Authorization"] != RedactedPlaceholder {
		t.Fatalf("expected Authorization masked, got %v", m["Authorization"])
	}
	if m["apiKey"] != RedactedPlaceholder {
		t.Fatalf("expected apiKey masked, got %v", m["apiKey"])
	}
	safeVal, _ := m["safeField"].(string)
	if strings.Contains(safeVal, "parent@example.com") || strings.Contains(safeVal, "13900001111") {
		t.Fatalf("expected PII redacted in safeField, got %q", safeVal)
	}
	nested := m["nested"].(map[string]any)
	if nested["resetToken"] != RedactedPlaceholder {
		t.Fatalf("expected nested resetToken masked, got %v", nested["resetToken"])
	}
	if nested["route"] != "/api/classes" {
		t.Fatalf("expected nested route preserved, got %v", nested["route"])
	}
}

func TestRedactingHandlerJSONOutput(t *testing.T) {
	var buf bytes.Buffer
	logger := InitLogger("production", "info", &buf)

	logger.Error("login failed for alice@demo.com",
		slog.String("password", "Secret123!"),
		slog.String("api_key", "sk-1234567890abcdef"),
		slog.String("note", "Bearer my-jwt-token-value"),
		slog.Group("headers",
			slog.String("Cookie", "trieduos_session=rawcookie"),
			slog.String("User-Agent", "Mozilla/5.0"),
		),
	)

	line := strings.TrimSpace(buf.String())
	if line == "" {
		t.Fatalf("expected JSON log line")
	}
	for _, secret := range []string{"alice@demo.com", "Secret123!", "sk-1234567890abcdef", "my-jwt-token-value", "rawcookie"} {
		if strings.Contains(line, secret) {
			t.Fatalf("secret %q leaked into slog JSON output: %s", secret, line)
		}
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("slog output is not valid JSON: %v (raw=%s)", err, line)
	}
	if parsed["password"] != RedactedPlaceholder {
		t.Fatalf("expected password=%s, got %v", RedactedPlaceholder, parsed["password"])
	}
}

func TestSanitizeRequestID(t *testing.T) {
	validCases := []string{"req_1234", "abcd-1234_XYZ", "a1b2c3d4e5f60718293a4b5c6d7e8f90"}
	for _, tc := range validCases {
		got, ok := SanitizeRequestID(tc)
		if !ok || got != tc {
			t.Fatalf("expected %q valid, got ok=%v val=%q", tc, ok, got)
		}
	}

	invalidCases := []string{"", "ab", "bad\r\ninjected", "has space", "invalid/slash", strings.Repeat("a", 129)}
	for _, tc := range invalidCases {
		if _, ok := SanitizeRequestID(tc); ok {
			t.Fatalf("expected %q to be rejected", tc)
		}
	}
}

func TestRateLimiter(t *testing.T) {
	now := time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)
	rl := NewRateLimiter(60, 2)
	rl.now = func() time.Time { return now }

	if !rl.Allow("ip:1.2.3.4") || !rl.Allow("ip:1.2.3.4") {
		t.Fatalf("expected first 2 requests allowed within burst")
	}
	if rl.Allow("ip:1.2.3.4") {
		t.Fatalf("expected 3rd immediate request denied")
	}
	// Advance 2 seconds (at 1 token/sec, refills 2 tokens)
	now = now.Add(2 * time.Second)
	if !rl.Allow("ip:1.2.3.4") {
		t.Fatalf("expected token refill after advancing clock")
	}
}

type captureRecorder struct {
	records []ServerErrorRecord
}

func (c *captureRecorder) RecordBackendError(_ context.Context, rec ServerErrorRecord) {
	c.records = append(c.records, rec)
}

func TestMiddlewaresRequestIDAndPanicRecovery(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var logBuf bytes.Buffer
	InitLogger("production", "info", &logBuf)

	rec := &captureRecorder{}
	r := gin.New()
	r.Use(RequestIDMiddleware(), AccessLogMiddleware(), RecoveryMiddleware(true, rec))
	r.GET("/api/ok", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"requestId": RequestIDFromGin(c)})
	})
	r.GET("/api/panic", func(c *gin.Context) {
		panic("boom with secret sk-1234567890abcdef and alice@demo.com")
	})

	// 1. Valid upstream X-Request-ID is preserved
	req := httptest.NewRequest(http.MethodGet, "/api/ok", nil)
	req.Header.Set("X-Request-ID", "upstream-req-9988")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Header().Get("X-Request-ID") != "upstream-req-9988" {
		t.Fatalf("expected upstream X-Request-ID echoed, got %q", w.Header().Get("X-Request-ID"))
	}

	// 2. Invalid upstream X-Request-ID is replaced with generated ID
	reqBad := httptest.NewRequest(http.MethodGet, "/api/ok", nil)
	reqBad.Header.Set("X-Request-ID", "bad\r\nheader")
	wBad := httptest.NewRecorder()
	r.ServeHTTP(wBad, reqBad)
	genID := wBad.Header().Get("X-Request-ID")
	if genID == "" || strings.Contains(genID, "bad") {
		t.Fatalf("expected fresh generated X-Request-ID, got %q", genID)
	}

	// 3. Panic recovery returns 500 JSON with requestId, logs redacted stack, and records error
	reqPanic := httptest.NewRequest(http.MethodGet, "/api/panic", nil)
	reqPanic.Header.Set("X-Request-ID", "panic-trace-1234")
	wPanic := httptest.NewRecorder()
	r.ServeHTTP(wPanic, reqPanic)
	if wPanic.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on panic, got %d", wPanic.Code)
	}
	var body struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"requestId"`
		} `json:"error"`
	}
	if err := json.Unmarshal(wPanic.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid 500 JSON: %v", err)
	}
	if body.Error.RequestID != "panic-trace-1234" {
		t.Fatalf("expected requestId=panic-trace-1234 in 500 JSON, got %q", body.Error.RequestID)
	}
	if body.Error.Message != "Internal server error" {
		t.Fatalf("production panic response must not leak panic details, got %q", body.Error.Message)
	}
	if len(rec.records) != 1 || rec.records[0].RequestID != "panic-trace-1234" {
		t.Fatalf("expected ErrorRecorder called with panic-trace-1234, got %+v", rec.records)
	}
	if strings.Contains(logBuf.String(), "sk-1234567890abcdef") || strings.Contains(logBuf.String(), "alice@demo.com") {
		t.Fatalf("panic log leaked sensitive values: %s", logBuf.String())
	}
}
