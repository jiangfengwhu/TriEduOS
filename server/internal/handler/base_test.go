package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func newTestGinContext(method, target, body string) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, target, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, target, nil)
	}
	c.Request = req
	return c, w
}

func TestBaseHandler_CurrentUser(t *testing.T) {
	b := newBaseHandler(nil, false)

	c, _ := newTestGinContext(http.MethodGet, "/test", "")
	if got := b.currentUser(c); got != nil {
		t.Fatalf("expected nil user when unauthenticated, got %+v", got)
	}

	expected := &auth.AuthUser{ID: "u-1", Role: "teacher", SchoolID: "s-1"}
	c.Set(auth.ContextUserKey, expected)
	if got := b.currentUser(c); got != expected {
		t.Fatalf("expected %+v, got %+v", expected, got)
	}
}

func TestBaseHandler_WriteError_ProductionVsNonProduction(t *testing.T) {
	rawErr := errors.New("pq: sensitive database connection details")

	t.Run("non-production exposes raw error message", func(t *testing.T) {
		b := newBaseHandler(nil, false)
		c, w := newTestGinContext(http.MethodGet, "/test", "")
		b.writeError(c, rawErr)

		if w.Code != http.StatusInternalServerError {
			t.Fatalf("expected status 500, got %d", w.Code)
		}
		var resp struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if resp.Error.Code != "INTERNAL_ERROR" {
			t.Fatalf("expected INTERNAL_ERROR, got %q", resp.Error.Code)
		}
		if resp.Error.Message != rawErr.Error() {
			t.Fatalf("expected raw error %q, got %q", rawErr.Error(), resp.Error.Message)
		}
	})

	t.Run("production masks raw error message", func(t *testing.T) {
		b := newBaseHandler(nil, true)
		c, w := newTestGinContext(http.MethodGet, "/test", "")
		b.writeError(c, rawErr)

		if w.Code != http.StatusInternalServerError {
			t.Fatalf("expected status 500, got %d", w.Code)
		}
		var resp struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if resp.Error.Code != "INTERNAL_ERROR" {
			t.Fatalf("expected INTERNAL_ERROR, got %q", resp.Error.Code)
		}
		if resp.Error.Message != "Internal server error" {
			t.Fatalf("expected masked message, got %q", resp.Error.Message)
		}
	})

	t.Run("structured AppError preserves status code and details", func(t *testing.T) {
		b := newBaseHandler(nil, true)
		c, w := newTestGinContext(http.MethodGet, "/test", "")
		b.writeError(c, apierror.WithDetails(http.StatusBadRequest, "VALIDATION_ERROR", "invalid field", map[string]any{"field": "name"}))

		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400, got %d", w.Code)
		}
		var resp struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
				Field   string `json:"field"`
			} `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if resp.Error.Code != "VALIDATION_ERROR" || resp.Error.Message != "invalid field" || resp.Error.Field != "name" {
			t.Fatalf("unexpected error payload: %+v", resp.Error)
		}
	})
}

func TestBaseHandler_BindJSON(t *testing.T) {
	type payload struct {
		Name string `json:"name"`
	}
	b := newBaseHandler(nil, false)

	t.Run("valid JSON succeeds", func(t *testing.T) {
		c, w := newTestGinContext(http.MethodPost, "/test", `{"name":"alice"}`)
		var dst payload
		if ok := b.bindJSON(c, &dst, false); !ok {
			t.Fatalf("expected bindJSON to succeed, status=%d body=%s", w.Code, w.Body.String())
		}
		if dst.Name != "alice" {
			t.Fatalf("expected name=alice, got %q", dst.Name)
		}
	})

	t.Run("empty body with optional true succeeds", func(t *testing.T) {
		c, _ := newTestGinContext(http.MethodPost, "/test", "")
		var dst payload
		if ok := b.bindJSON(c, &dst, true); !ok {
			t.Fatalf("expected optional empty body to succeed")
		}
		if dst.Name != "" {
			t.Fatalf("expected empty name, got %q", dst.Name)
		}
	})

	t.Run("empty body with optional false writes 400 INVALID_JSON", func(t *testing.T) {
		c, w := newTestGinContext(http.MethodPost, "/test", "")
		var dst payload
		if ok := b.bindJSON(c, &dst, false); ok {
			t.Fatalf("expected required empty body to fail")
		}
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400, got %d", w.Code)
		}
		if !strings.Contains(w.Body.String(), "INVALID_JSON") {
			t.Fatalf("expected INVALID_JSON in body, got %s", w.Body.String())
		}
	})

	t.Run("malformed JSON writes 400 INVALID_JSON", func(t *testing.T) {
		c, w := newTestGinContext(http.MethodPost, "/test", `{"name":`)
		var dst payload
		if ok := b.bindJSON(c, &dst, true); ok {
			t.Fatalf("expected malformed JSON to fail even when optional=true")
		}
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400, got %d", w.Code)
		}
		if !strings.Contains(w.Body.String(), "INVALID_JSON") {
			t.Fatalf("expected INVALID_JSON in body, got %s", w.Body.String())
		}
	})

	t.Run("bindJSONWithLimit rejects oversized body with 413", func(t *testing.T) {
		large := `{"name":"` + strings.Repeat("a", 64) + `"}`
		c, w := newTestGinContext(http.MethodPost, "/test", large)
		var dst payload
		if ok := b.bindJSONWithLimit(c, &dst, false, 16); ok {
			t.Fatalf("expected oversized body to fail")
		}
		if w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected status 413, got %d", w.Code)
		}
		if !strings.Contains(w.Body.String(), "PAYLOAD_TOO_LARGE") {
			t.Fatalf("expected PAYLOAD_TOO_LARGE in body, got %s", w.Body.String())
		}
	})
}

func TestBaseHandler_WriteJSON(t *testing.T) {
	b := newBaseHandler(nil, true)

	t.Run("writes status and payload on nil error", func(t *testing.T) {
		c, w := newTestGinContext(http.MethodPost, "/test", "")
		b.writeJSON(c, http.StatusCreated, gin.H{"ok": true}, nil)

		if w.Code != http.StatusCreated {
			t.Fatalf("expected status 201, got %d", w.Code)
		}
		if !strings.Contains(w.Body.String(), `"ok":true`) {
			t.Fatalf("unexpected body: %s", w.Body.String())
		}
	})

	t.Run("writes error envelope on non-nil error", func(t *testing.T) {
		c, w := newTestGinContext(http.MethodGet, "/test", "")
		b.writeJSON(c, http.StatusOK, gin.H{"ok": true}, apierror.NotFound("NOT_FOUND", "missing item"))

		if w.Code != http.StatusNotFound {
			t.Fatalf("expected status 404, got %d", w.Code)
		}
		if !strings.Contains(w.Body.String(), "NOT_FOUND") {
			t.Fatalf("expected NOT_FOUND in body, got %s", w.Body.String())
		}
	})
}

func TestParseIntQueryHelpers(t *testing.T) {
	tests := []struct {
		name        string
		query       string
		fallback    int
		wantInt     int
		wantPos     int
		wantNonNeg  int
	}{
		{name: "missing", query: "", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
		{name: "empty value", query: "?n=", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
		{name: "whitespace only", query: "?n=%20%20", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
		{name: "invalid string", query: "?n=abc", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
		{name: "float string", query: "?n=12.5", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
		{name: "zero", query: "?n=0", fallback: 20, wantInt: 0, wantPos: 20, wantNonNeg: 0},
		{name: "negative", query: "?n=-5", fallback: 20, wantInt: -5, wantPos: 20, wantNonNeg: 20},
		{name: "positive", query: "?n=42", fallback: 20, wantInt: 42, wantPos: 42, wantNonNeg: 42},
		{name: "trimmed positive", query: "?n=%2015%20", fallback: 20, wantInt: 15, wantPos: 15, wantNonNeg: 15},
		{name: "overflow", query: "?n=99999999999999999999999999", fallback: 20, wantInt: 20, wantPos: 20, wantNonNeg: 20},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c, _ := newTestGinContext(http.MethodGet, "/test"+tc.query, "")

			if got := parseIntQuery(c, "n", tc.fallback); got != tc.wantInt {
				t.Errorf("parseIntQuery = %d, want %d", got, tc.wantInt)
			}
			if got := parsePositiveIntQuery(c, "n", tc.fallback); got != tc.wantPos {
				t.Errorf("parsePositiveIntQuery = %d, want %d", got, tc.wantPos)
			}
			if got := parseNonNegativeIntQuery(c, "n", tc.fallback); got != tc.wantNonNeg {
				t.Errorf("parseNonNegativeIntQuery = %d, want %d", got, tc.wantNonNeg)
			}
		})
	}

	t.Run("parseIntQuery with fallback 0 preserves strconv.Atoi zero semantics", func(t *testing.T) {
		for _, q := range []string{"", "?limit=", "?limit=invalid"} {
			c, _ := newTestGinContext(http.MethodGet, "/test"+q, "")
			if got := parseIntQuery(c, "limit", 0); got != 0 {
				t.Errorf("query %q: expected 0, got %d", q, got)
			}
		}
	})
}
