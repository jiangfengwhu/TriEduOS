package observability

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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

func TestRedactBasicAuthAndClaimCode(t *testing.T) {
	// 1. Authorization: Basic <base64> must be completely redacted (not truncated at space)
	rawBasic := "upstream error: Authorization: Basic dXNlcjpwYXNz, proxy-authorization=Basic YWRtaW46c2VjcmV0, Basic usage note"
	redactedBasic := RedactString(rawBasic, 0)
	for _, forbidden := range []string{"dXNlcjpwYXNz", "YWRtaW46c2VjcmV0"} {
		if strings.Contains(redactedBasic, forbidden) {
			t.Fatalf("expected Basic auth credential %q to be redacted, got: %s", forbidden, redactedBasic)
		}
	}
	if !strings.Contains(redactedBasic, "Basic usage note") {
		t.Fatalf("expected non-auth 'Basic usage note' text to remain intact, got: %s", redactedBasic)
	}

	// 2. claim_code / claim-code / claimcode across JSON, KV, Map, and URL query strings
	rawClaim := `{"claim_code":"CLM-JSON-111","claim-code":"CLM-JSON-222","claimcode":"CLM-JSON-333"} claim_code=CLM-KV-111 claim-code:CLM-KV-222 claimcode=CLM-KV-333`
	redactedClaim := RedactString(rawClaim, 0)
	for _, forbidden := range []string{"CLM-JSON-111", "CLM-JSON-222", "CLM-JSON-333", "CLM-KV-111", "CLM-KV-222", "CLM-KV-333"} {
		if strings.Contains(redactedClaim, forbidden) {
			t.Fatalf("expected claim code %q to be redacted, got: %s", forbidden, redactedClaim)
		}
	}

	for _, key := range []string{"claim_code", "claim-code", "claimcode", "CLAIM_CODE"} {
		if !IsSensitiveKey(key) {
			t.Fatalf("expected IsSensitiveKey(%q) to be true", key)
		}
	}

	redactedURL := RedactURL("https://eduos.example.com/claim?claim_code=URL-111&claim-code=URL-222&claimcode=URL-333&page=1", 0)
	for _, forbidden := range []string{"URL-111", "URL-222", "URL-333"} {
		if strings.Contains(redactedURL, forbidden) {
			t.Fatalf("expected URL claim code %q to be redacted, got: %s", forbidden, redactedURL)
		}
	}
	if !strings.Contains(redactedURL, "page=1") {
		t.Fatalf("expected non-sensitive query param page=1 preserved, got: %s", redactedURL)
	}

	m := RedactMap(map[string]any{
		"claim_code":        "MAP-111",
		"claim-code":        "MAP-222",
		"claimcode":         "MAP-333",
		"prompt_tokens":     120,
		"total_tokens":      350,
		"max_tokens":        1024,
		"student_no_masked": "2026***89",
	}, 4)
	for _, key := range []string{"claim_code", "claim-code", "claimcode"} {
		if m[key] != RedactedPlaceholder {
			t.Fatalf("expected map key %q masked to %s, got %v", key, RedactedPlaceholder, m[key])
		}
	}
	// Verify nonSensitiveTokenMetricKeys whitelist behavior remains intact
	if m["prompt_tokens"] != 120 || m["total_tokens"] != 350 || m["max_tokens"] != 1024 || m["student_no_masked"] != "2026***89" {
		t.Fatalf("expected nonSensitiveTokenMetricKeys to remain unredacted, got: %+v", m)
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
	mu      sync.Mutex
	records []ServerErrorRecord
	notify  chan struct{}
}

func (c *captureRecorder) RecordBackendError(_ context.Context, rec ServerErrorRecord) {
	c.mu.Lock()
	c.records = append(c.records, rec)
	c.mu.Unlock()
	if c.notify != nil {
		select {
		case c.notify <- struct{}{}:
		default:
		}
	}
}

func (c *captureRecorder) snapshot() []ServerErrorRecord {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]ServerErrorRecord, len(c.records))
	copy(out, c.records)
	return out
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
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
	reqBad.Header.Set("X-Request-ID", "invalid\r\nheader")
	wBad := httptest.NewRecorder()
	r.ServeHTTP(wBad, reqBad)
	genID := wBad.Header().Get("X-Request-ID")
	if genID == "" || strings.Contains(genID, "invalid") || strings.Contains(genID, "header") || strings.ContainsAny(genID, "\r\n") {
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
	if rec.records[0].ReleaseVersion == "" {
		t.Fatalf("expected non-empty ReleaseVersion on recovered panic record, got %+v", rec.records[0])
	}
	if strings.Contains(logBuf.String(), "sk-1234567890abcdef") || strings.Contains(logBuf.String(), "alice@demo.com") {
		t.Fatalf("panic log leaked sensitive values: %s", logBuf.String())
	}
}

func TestRateLimiterLRUHardCap(t *testing.T) {
	now := time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)
	rl := NewRateLimiter(60, 5)
	rl.now = func() time.Time { return now }

	// Inject 20,500 non-expired unique keys within the same second
	for i := range 20500 {
		key := "fp:10.0.0.1:" + strings.Repeat("a", 4) + string(rune('0'+i%10)) + "_" + time.Duration(i).String()
		_ = rl.Allow(key)
	}
	if got := rl.Len(); got > rl.maxEntries {
		t.Fatalf("expected buckets length <= %d, got %d", rl.maxEntries, got)
	}
	if got := rl.Len(); got != rl.maxEntries {
		t.Fatalf("expected buckets length capped at %d, got %d", rl.maxEntries, got)
	}
}

func TestRedactJSONSecretsAndK12PII(t *testing.T) {
	raw := `payload={"password":"MyJsonPass!","api_key":"raw_key_999","student_name":"张小明","parent_name":"张大明","student_no":"20260108"} 学号：20260109 考号：EX20260088 Student ID: S-20260110 学生姓名：李小红 家长姓名：李建国`
	redacted := RedactString(raw, 0)

	for _, forbidden := range []string{
		"MyJsonPass!",
		"raw_key_999",
		"张小明",
		"张大明",
		"20260108",
		"20260109",
		"EX20260088",
		"S-20260110",
		"李小红",
		"李建国",
	} {
		if strings.Contains(redacted, forbidden) {
			t.Fatalf("expected %q to be redacted, got: %s", forbidden, redacted)
		}
	}

	m := RedactMap(map[string]any{
		"student_name":  "王小虎",
		"parentName":    "王大力",
		"guardian_name": "王奶奶",
		"real_name":     "陈同学",
		"full_name":     "Chen Xiaoming",
		"student_no":    "20260999",
		"exam_no":       "EX998877",
		"route":         "/api/v1/classes",
	}, 4)
	for _, k := range []string{"student_name", "parentName", "guardian_name", "real_name", "full_name", "student_no", "exam_no"} {
		if m[k] != RedactedPlaceholder {
			t.Fatalf("expected key %q masked as %s, got %v", k, RedactedPlaceholder, m[k])
		}
	}
	if m["route"] != "/api/v1/classes" {
		t.Fatalf("expected safe route preserved, got %v", m["route"])
	}
}

func TestRedactingHandlerContextTracePropagationNoDuplicates(t *testing.T) {
	var buf bytes.Buffer
	logger := InitLogger("production", "info", &buf)

	ctx := WithRequestID(context.Background(), "req-ctx-98765")

	// 1. Plain InfoContext automatically injects request_id and trace_id
	logger.InfoContext(ctx, "service_event", slog.String("action", "submit"))
	line1 := strings.TrimSpace(buf.String())
	if strings.Count(line1, `"request_id"`) != 1 || strings.Count(line1, `"trace_id"`) != 1 {
		t.Fatalf("expected exactly one request_id and trace_id, got: %s", line1)
	}
	var parsed1 map[string]any
	if err := json.Unmarshal([]byte(line1), &parsed1); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if parsed1["request_id"] != "req-ctx-98765" || parsed1["trace_id"] != "req-ctx-98765" {
		t.Fatalf("expected req-ctx-98765 propagated, got %+v", parsed1)
	}

	// 2. Explicit request_id / trace_id in record attrs must not produce duplicate keys
	buf.Reset()
	logger.LogAttrs(ctx, slog.LevelInfo, "explicit_event",
		slog.String("request_id", "req-ctx-98765"),
		slog.String("trace_id", "req-ctx-98765"),
	)
	line2 := strings.TrimSpace(buf.String())
	if strings.Count(line2, `"request_id"`) != 1 || strings.Count(line2, `"trace_id"`) != 1 {
		t.Fatalf("expected no duplicate request_id/trace_id keys, got: %s", line2)
	}

	// 3. Pre-bound WithAttrs must not produce duplicate keys
	buf.Reset()
	child := logger.With(slog.String("request_id", "req-bound-1"), slog.String("trace_id", "req-bound-1"))
	child.InfoContext(ctx, "bound_event")
	line3 := strings.TrimSpace(buf.String())
	if strings.Count(line3, `"request_id"`) != 1 || strings.Count(line3, `"trace_id"`) != 1 {
		t.Fatalf("expected no duplicate keys with WithAttrs, got: %s", line3)
	}
}

func TestBuildVersionAndCurrentReleaseVersion(t *testing.T) {
	orig := BuildVersion
	t.Cleanup(func() { BuildVersion = orig })

	BuildVersion = "dev"
	t.Setenv("RELEASE_VERSION", "")
	if got := CurrentReleaseVersion(); got != "dev" {
		t.Fatalf("expected dev fallback, got %q", got)
	}

	t.Setenv("RELEASE_VERSION", "v2026.12.25")
	if got := CurrentReleaseVersion(); got != "v2026.12.25" {
		t.Fatalf("expected RELEASE_VERSION env fallback, got %q", got)
	}

	BuildVersion = "abc123def456"
	if got := CurrentReleaseVersion(); got != "abc123def456" {
		t.Fatalf("expected compile-time BuildVersion to take precedence, got %q", got)
	}
}

func TestSafeGoRecoversPanicAndRunsInnerDefers(t *testing.T) {
	buf := &syncBuffer{}
	InitLogger("production", "info", buf)

	rec := &captureRecorder{notify: make(chan struct{}, 1)}
	done := make(chan struct{})
	ctx := WithRequestID(context.Background(), "req-safego-001")

	SafeGo(ctx, "test_worker", rec, func() {
		defer close(done)
		panic("boom with secret sk-1234567890abcdef and student_name=张小明")
	})

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("expected inner defer close(done) to execute on panic")
	}

	select {
	case <-rec.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("expected SafeGo to record panic via ErrorRecorder")
	}

	records := rec.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 recorded backend error, got %d", len(records))
	}
	if records[0].RequestID != "req-safego-001" || records[0].ReleaseVersion == "" {
		t.Fatalf("unexpected recorded error: %+v", records[0])
	}
	logged := buf.String()
	if strings.Contains(logged, "sk-1234567890abcdef") || strings.Contains(logged, "张小明") {
		t.Fatalf("SafeGo log leaked secret/PII: %s", logged)
	}
}

func TestSafeGroupRecoversPanicCancelsContextAndRecordsError(t *testing.T) {
	buf := &syncBuffer{}
	InitLogger("production", "info", buf)

	rec := &captureRecorder{notify: make(chan struct{}, 2)}
	ctx := WithRequestID(context.Background(), "req-safegroup-001")
	g, gctx := SafeGroupWithContext(ctx, "gradebook_agg")
	g.SetRecorder(rec)
	g.SetLimit(2)

	siblingCanceled := make(chan struct{})
	g.Go(func() error {
		<-gctx.Done()
		close(siblingCanceled)
		return gctx.Err()
	})
	g.Go(func() error {
		panic("boom secret sk-1234567890abcdef student_name=张小明")
	})

	err := g.Wait()
	if err == nil {
		t.Fatal("expected SafeGroup.Wait() to return error when subtask panics")
	}
	if strings.Contains(err.Error(), "sk-1234567890abcdef") || strings.Contains(err.Error(), "张小明") {
		t.Fatalf("SafeGroup error leaked secret/PII: %v", err)
	}

	select {
	case <-siblingCanceled:
	case <-time.After(2 * time.Second):
		t.Fatal("expected sibling goroutine context to be canceled when panic occurs")
	}

	records := rec.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 recorded backend error, got %d", len(records))
	}
	if records[0].ErrorType != "SafeGroupPanic" || records[0].RequestID != "req-safegroup-001" {
		t.Fatalf("unexpected SafeGroup error record: %+v", records[0])
	}
	if strings.Contains(records[0].Message, "sk-1234567890abcdef") || strings.Contains(records[0].Message, "张小明") {
		t.Fatalf("SafeGroup recorded message leaked secret/PII: %+v", records[0])
	}
	logged := buf.String()
	if !strings.Contains(logged, `"msg":"safegroup_panic_recovered"`) || !strings.Contains(logged, `"level":"ERROR"`) {
		t.Fatalf("expected safegroup_panic_recovered ERROR log, got: %s", logged)
	}
	if strings.Contains(logged, "sk-1234567890abcdef") || strings.Contains(logged, "张小明") {
		t.Fatalf("SafeGroup log leaked secret/PII: %s", logged)
	}
}

func TestSafeGroupZeroValueAndDefaultErrorRecorder(t *testing.T) {
	buf := &syncBuffer{}
	InitLogger("production", "info", buf)

	rec := &captureRecorder{}
	prev := DefaultErrorRecorder()
	SetDefaultErrorRecorder(rec)
	t.Cleanup(func() { SetDefaultErrorRecorder(prev) })

	var zeroGroup SafeGroup
	zeroGroup.SetLimit(2)
	for i := range 4 {
		idx := i
		zeroGroup.Go(func() error {
			if idx == 2 {
				panic("zero-value group panic")
			}
			return nil
		})
	}
	if err := zeroGroup.Wait(); err == nil || !strings.Contains(err.Error(), "zero-value group panic") {
		t.Fatalf("expected recovered panic error from zero-value SafeGroup, got: %v", err)
	}
	if len(rec.snapshot()) != 1 {
		t.Fatalf("expected DefaultErrorRecorder to capture 1 panic, got %d", len(rec.snapshot()))
	}

	// NewSafeGroup without context cancellation
	ng := NewSafeGroup(WithRequestID(context.Background(), "req-ng-1"), "student_hub")
	ng.Go(func() error {
		panic("non-canceling group panic")
	})
	if err := ng.Wait(); err == nil || !strings.Contains(err.Error(), "student_hub") {
		t.Fatalf("expected NewSafeGroup panic error, got: %v", err)
	}
	records := rec.snapshot()
	if len(records) != 2 || records[1].RequestID != "req-ng-1" {
		t.Fatalf("expected second panic recorded with req-ng-1, got %+v", records)
	}
}

func TestAccessLogMiddlewareElevatesStreamErrorToErrorLevel(t *testing.T) {
	gin.SetMode(gin.TestMode)
	buf := &syncBuffer{}
	InitLogger("production", "info", buf)

	r := gin.New()
	r.Use(RequestIDMiddleware(), AccessLogMiddleware())
	r.POST("/api/ai/chat", func(c *gin.Context) {
		c.Header("Content-Type", "text/event-stream; charset=utf-8")
		c.Status(http.StatusOK)
		_, _ = c.Writer.WriteString("event: error\ndata: {}\n\n")
		MarkStreamError(c, "AI_ERROR", "upstream timeout with sk-1234567890abcdef")
	})

	req := httptest.NewRequest(http.MethodPost, "/api/ai/chat", nil)
	req.Header.Set("X-Request-ID", "req-sse-elevate-1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 SSE status, got %d", w.Code)
	}
	line := strings.TrimSpace(buf.String())
	if line == "" {
		t.Fatal("expected access log line")
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON access log: %v (raw=%s)", err, line)
	}
	if parsed["level"] != "ERROR" {
		t.Fatalf("expected access log level ERROR for stream_error, got %v (line=%s)", parsed["level"], line)
	}
	if parsed["stream_error"] != true {
		t.Fatalf("expected stream_error=true in access log, got %+v", parsed)
	}
	if strings.Contains(line, "sk-1234567890abcdef") {
		t.Fatalf("access log leaked API key: %s", line)
	}
}

func TestRedactingHandlerWithGroupTopLevelTracePropagation(t *testing.T) {
	ctx := WithRequestID(context.Background(), "req-group-trace-001")

	t.Run("single level WithGroup keeps request_id and trace_id at top level", func(t *testing.T) {
		var buf bytes.Buffer
		logger := InitLogger("production", "info", &buf)

		grouped := logger.WithGroup("auth").With(slog.String("password", "TopSecret!"), slog.String("stage", "verify"))
		grouped.InfoContext(ctx, "login_check", slog.String("user_id", "usr_1"))

		line := strings.TrimSpace(buf.String())
		if strings.Contains(line, "TopSecret!") {
			t.Fatalf("secret leaked in grouped log: %s", line)
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(line), &parsed); err != nil {
			t.Fatalf("invalid JSON: %v (raw=%s)", err, line)
		}
		if parsed["request_id"] != "req-group-trace-001" || parsed["trace_id"] != "req-group-trace-001" {
			t.Fatalf("expected top-level request_id/trace_id, got %+v", parsed)
		}
		authGroup, ok := parsed["auth"].(map[string]any)
		if !ok {
			t.Fatalf("expected nested auth group, got %+v", parsed)
		}
		if authGroup["password"] != RedactedPlaceholder || authGroup["stage"] != "verify" || authGroup["user_id"] != "usr_1" {
			t.Fatalf("unexpected auth group attrs: %+v", authGroup)
		}
		if _, leaked := authGroup["request_id"]; leaked {
			t.Fatalf("request_id must not be nested inside auth group: %+v", authGroup)
		}
	})

	t.Run("multi-level WithGroup preserves root attrs and nests grouped attrs", func(t *testing.T) {
		var buf bytes.Buffer
		logger := InitLogger("production", "info", &buf)

		nested := logger.
			With(slog.String("service", "edu")).
			WithGroup("outer").
			With(slog.String("outer_k", "outer_v")).
			WithGroup("inner")
		nested.InfoContext(ctx, "nested_event", slog.Int("count", 3), slog.String("api_key", "sk-secret1234567890"))

		line := strings.TrimSpace(buf.String())
		if strings.Contains(line, "sk-secret1234567890") {
			t.Fatalf("secret leaked in nested group log: %s", line)
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(line), &parsed); err != nil {
			t.Fatalf("invalid JSON: %v (raw=%s)", err, line)
		}
		if parsed["request_id"] != "req-group-trace-001" || parsed["trace_id"] != "req-group-trace-001" {
			t.Fatalf("expected top-level request_id/trace_id, got %+v", parsed)
		}
		if parsed["service"] != "edu" {
			t.Fatalf("expected root attr service=edu, got %+v", parsed)
		}
		outer, ok := parsed["outer"].(map[string]any)
		if !ok || outer["outer_k"] != "outer_v" {
			t.Fatalf("expected outer group with outer_k=outer_v, got %+v", parsed)
		}
		inner, ok := outer["inner"].(map[string]any)
		if !ok || inner["count"] != float64(3) || inner["api_key"] != RedactedPlaceholder {
			t.Fatalf("expected inner group with count=3 and redacted api_key, got %+v", outer)
		}
	})

	t.Run("explicit root request_id is not duplicated under WithGroup", func(t *testing.T) {
		var buf bytes.Buffer
		logger := InitLogger("production", "info", &buf)

		grouped := logger.With(slog.String("request_id", "req-root-explicit")).WithGroup("mod")
		grouped.InfoContext(ctx, "explicit_root_req", slog.String("op", "sync"))

		line := strings.TrimSpace(buf.String())
		if strings.Count(line, `"request_id"`) != 1 || strings.Count(line, `"trace_id"`) != 1 {
			t.Fatalf("expected exactly one request_id and trace_id, got: %s", line)
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(line), &parsed); err != nil {
			t.Fatalf("invalid JSON: %v", err)
		}
		if parsed["request_id"] != "req-root-explicit" || parsed["trace_id"] != "req-group-trace-001" {
			t.Fatalf("unexpected top-level IDs: %+v", parsed)
		}
	})
}

func TestRedactingHandlerCompositeTypesRecursiveRedaction(t *testing.T) {
	type nestedCred struct {
		DSN          string `json:"dsn"`
		SystemPrompt string `json:"system_prompt"`
		Note         string `json:"note"`
	}
	type payloadStruct struct {
		Password string      `json:"password"`
		APIKey   string      `json:"x-api-key"`
		Owner    string      `json:"owner"`
		Cred     *nestedCred `json:"cred"`
		Hidden   string      `json:"-"`
	}
	type cyclicNode struct {
		Name string      `json:"name"`
		Next *cyclicNode `json:"next"`
	}

	var buf bytes.Buffer
	logger := InitLogger("production", "info", &buf)

	cycle := &cyclicNode{Name: "contact admin@school.edu"}
	cycle.Next = cycle

	oversizedSlice := make([]string, 35)
	for i := range oversizedSlice {
		oversizedSlice[i] = "phone=13812345678"
	}

	var typedNilErr *time.ParseError

	logger.Info("composite_redaction",
		slog.Any("str_slice", []string{"ok", "Bearer my_secret_bearer_token", "alice@school.edu"}),
		slog.Any("any_slice", []any{"x-api-key: raw_hyphen_key_99", map[string]any{"prompt": "student secret prompt"}}),
		slog.Any("raw_bytes", []byte("postgres://admin:SuperDbPass@10.0.0.5:5432/eduos")),
		slog.Any("struct_val", &payloadStruct{
			Password: "PlainPassword123",
			APIKey:   "raw_struct_api_key",
			Owner:    "teacher@school.edu",
			Cred: &nestedCred{
				DSN:          "postgres://u:p@db.local:5432/app",
				SystemPrompt: "internal system prompt",
				Note:         "trieduos_session=a1b2c3d4e5f60718293a4b5c",
			},
			Hidden: "must_not_appear",
		}),
		slog.Any("cycle", cycle),
		slog.Any("big_slice", oversizedSlice),
		slog.Any("nil_err", typedNilErr),
	)

	line := strings.TrimSpace(buf.String())
	for _, forbidden := range []string{
		"my_secret_bearer_token",
		"alice@school.edu",
		"raw_hyphen_key_99",
		"student secret prompt",
		"SuperDbPass",
		"PlainPassword123",
		"raw_struct_api_key",
		"teacher@school.edu",
		"postgres://u:p@",
		"internal system prompt",
		"a1b2c3d4e5f60718293a4b5c",
		"must_not_appear",
		"admin@school.edu",
		"13812345678",
	} {
		if strings.Contains(line, forbidden) {
			t.Fatalf("sensitive value %q leaked in composite log: %s", forbidden, line)
		}
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON: %v (raw=%s)", err, line)
	}
	bigSlice, ok := parsed["big_slice"].([]any)
	if !ok || len(bigSlice) != maxRedactSliceItems {
		t.Fatalf("expected big_slice capped at %d items, got %T len=%d", maxRedactSliceItems, parsed["big_slice"], len(bigSlice))
	}
	sv, ok := parsed["struct_val"].(map[string]any)
	if !ok {
		t.Fatalf("expected struct_val serialized as map, got %T", parsed["struct_val"])
	}
	if sv["password"] != RedactedPlaceholder || sv["x-api-key"] != RedactedPlaceholder {
		t.Fatalf("expected sensitive struct fields redacted, got %+v", sv)
	}
	cred, ok := sv["cred"].(map[string]any)
	if !ok || cred["dsn"] != RedactedPlaceholder || cred["system_prompt"] != RedactedPlaceholder {
		t.Fatalf("expected nested struct sensitive fields redacted, got %+v", sv["cred"])
	}
}

func TestRedactStringDSNHyphenatedKeysSessionAndSensitiveKeys(t *testing.T) {
	raw := `connect postgres://trieduos:DbSecret99!@127.0.0.1:5432/trieduos_db?sslmode=disable x-api-key: key_dash_12345 api-key=key_dash_67890 access-token=tok_dash_abcde trieduos_session=a1b2c3d4e5f60718293a4b5c6d7e8f90 {"x-api-key":"json_dash_key"}`
	redacted := RedactString(raw, 0)

	for _, forbidden := range []string{
		"DbSecret99!",
		"key_dash_12345",
		"key_dash_67890",
		"tok_dash_abcde",
		"a1b2c3d4e5f60718293a4b5c6d7e8f90",
		"json_dash_key",
	} {
		if strings.Contains(redacted, forbidden) {
			t.Fatalf("expected %q to be redacted, got: %s", forbidden, redacted)
		}
	}
	if !strings.Contains(redacted, "postgres://[REDACTED]@127.0.0.1:5432/trieduos_db") {
		t.Fatalf("expected DSN credentials replaced with placeholder, got: %s", redacted)
	}

	m := RedactMap(map[string]any{
		"prompt":        "explain quadratic equations",
		"system_prompt": "you are a K12 tutor",
		"messages":      []any{"hi", "secret"},
		"dsn":           "postgres://u:p@h/db",
		"database_url":  "postgres://u:p@h/db",
		"route":         "/api/v1/health",
	}, 4)
	for _, k := range []string{"prompt", "system_prompt", "messages", "dsn", "database_url"} {
		if m[k] != RedactedPlaceholder {
			t.Fatalf("expected sensitive key %q redacted, got %v", k, m[k])
		}
	}
	if m["route"] != "/api/v1/health" {
		t.Fatalf("expected safe key route preserved, got %v", m["route"])
	}
}

func TestIsSensitiveKey_TokenCountWhitelistPreservesMetricsAndRedactsSecrets(t *testing.T) {
	allowedTokenMetrics := []string{
		"prompt_tokens",
		"completion_tokens",
		"total_tokens",
		"cached_tokens",
		"cache_creation_tokens",
		"reasoning_tokens",
		"input_tokens",
		"output_tokens",
		"token_count",
		"PromptTokens",
		"CompletionTokens",
		"TotalTokens",
		"prompt-tokens",
	}
	for _, k := range allowedTokenMetrics {
		if IsSensitiveKey(k) {
			t.Fatalf("expected token metric key %q to be non-sensitive, got true", k)
		}
	}

	mustRemainSensitive := []string{
		"access_token",
		"refresh_token",
		"reset_token",
		"session_token",
		"token",
		"prompt",
		"system_prompt",
		"user_prompt",
		"api_key",
		"password",
		"secret",
		"authorization",
	}
	for _, k := range mustRemainSensitive {
		if !IsSensitiveKey(k) {
			t.Fatalf("expected sensitive key %q to remain sensitive, got false", k)
		}
	}

	var buf bytes.Buffer
	logger := InitLogger("production", "info", &buf)
	logger.Info("ai_usage_metrics",
		slog.Int("prompt_tokens", 1200),
		slog.Int("completion_tokens", 350),
		slog.Int("total_tokens", 1550),
		slog.Int("token_count", 1550),
		slog.String("access_token", "tok_secret_abc"),
		slog.String("refresh_token", "ref_secret_xyz"),
		slog.String("prompt", "student private essay"),
		slog.String("system_prompt", "internal system instructions"),
	)

	var parsed map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(buf.String())), &parsed); err != nil {
		t.Fatalf("invalid JSON log output: %v", err)
	}
	if parsed["prompt_tokens"] != float64(1200) || parsed["completion_tokens"] != float64(350) ||
		parsed["total_tokens"] != float64(1550) || parsed["token_count"] != float64(1550) {
		t.Fatalf("expected token count fields preserved as numbers, got %+v", parsed)
	}
	for _, k := range []string{"access_token", "refresh_token", "prompt", "system_prompt"} {
		if parsed[k] != RedactedPlaceholder {
			t.Fatalf("expected %q to be redacted, got %v", k, parsed[k])
		}
	}
}

func TestRedactAdjacentPhoneIDCardNewPatternsAndStudentNoMasked(t *testing.T) {
	t.Run("adjacent CN mobile numbers separated by single delimiter", func(t *testing.T) {
		got := RedactString("phones=13800138000,13900139000/13700137000", 0)
		for _, raw := range []string{"13800138000", "13900139000", "13700137000"} {
			if strings.Contains(got, raw) {
				t.Fatalf("expected phone %q to be redacted, got %q", raw, got)
			}
		}
		if got != "phones=[REDACTED_PHONE],[REDACTED_PHONE]/[REDACTED_PHONE]" {
			t.Fatalf("unexpected redacted phones output: %q", got)
		}
	})

	t.Run("adjacent CN ID cards separated by single delimiter", func(t *testing.T) {
		got := RedactString("ids=110101201001011234/110101201001015678,11010120100101999X", 0)
		for _, raw := range []string{"110101201001011234", "110101201001015678", "11010120100101999X"} {
			if strings.Contains(got, raw) {
				t.Fatalf("expected ID card %q to be redacted, got %q", raw, got)
			}
		}
		if got != "ids=[REDACTED_IDCARD]/[REDACTED_IDCARD],[REDACTED_IDCARD]" {
			t.Fatalf("unexpected redacted ID cards output: %q", got)
		}
	})

	t.Run("labeled Chinese and English person names", func(t *testing.T) {
		raw := "姓名:张三, 学生:李四, student_name=John Doe role=student"
		got := RedactString(raw, 0)
		for _, forbidden := range []string{"张三", "李四", "John", "Doe"} {
			if strings.Contains(got, forbidden) {
				t.Fatalf("expected name %q to be redacted, got %q", forbidden, got)
			}
		}
		if !strings.Contains(got, "role=student") {
			t.Fatalf("expected trailing non-name attribute preserved, got %q", got)
		}
	})

	t.Run("extended API key prefixes", func(t *testing.T) {
		raw := "gh=ghp_1234567890abcdef pat=github_pat_1234567890abcdef aws=AKIAIOSFODNN7EXAMPLE slack=xoxb-123456789012-abcdef"
		got := RedactString(raw, 0)
		for _, forbidden := range []string{
			"ghp_1234567890abcdef",
			"github_pat_1234567890abcdef",
			"AKIAIOSFODNN7EXAMPLE",
			"xoxb-123456789012-abcdef",
		} {
			if strings.Contains(got, forbidden) {
				t.Fatalf("expected key %q to be redacted, got %q", forbidden, got)
			}
		}
	})

	t.Run("new sensitive keys and student_no_masked whitelist", func(t *testing.T) {
		for _, sensitive := range []string{"session_id", "invite_code", "verification_code", "parent_bind_code", "student_no"} {
			if !IsSensitiveKey(sensitive) {
				t.Fatalf("expected IsSensitiveKey(%q) == true", sensitive)
			}
		}
		for _, allowed := range []string{"student_no_masked", "student-no-masked", "studentNoMasked"} {
			if IsSensitiveKey(allowed) {
				t.Fatalf("expected IsSensitiveKey(%q) == false", allowed)
			}
		}

		m := RedactMap(map[string]any{
			"invite_code":       "INV-998877",
			"session_id":        "sess_123456",
			"verification_code": "654321",
			"parent_bind_code":  "BIND-1122",
			"student_no_masked": "2026****01",
		}, 4)
		for _, k := range []string{"invite_code", "session_id", "verification_code", "parent_bind_code"} {
			if m[k] != RedactedPlaceholder {
				t.Fatalf("expected %q masked in RedactMap, got %v", k, m[k])
			}
		}
		if m["student_no_masked"] != "2026****01" {
			t.Fatalf("expected student_no_masked preserved, got %v", m["student_no_masked"])
		}
	})
}
