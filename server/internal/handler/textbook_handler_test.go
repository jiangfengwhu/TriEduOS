package handler

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestParseDocumentDetailOptions(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("default empty query leaves IncludeChunks nil and zero filters", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/documents/doc_1", nil)

		opts, err := parseDocumentDetailOptions(c)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if opts.IncludeChunks != nil {
			t.Fatalf("expected nil IncludeChunks for default query, got %v", *opts.IncludeChunks)
		}
		if opts.Page != 0 || opts.PageStart != 0 || opts.PageEnd != 0 || opts.Limit != 0 || opts.Offset != 0 {
			t.Fatalf("expected zero filters, got %+v", opts)
		}
	})

	t.Run("parses include_chunks=false and page range/pagination params", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/documents/doc_1?include_chunks=false&pageStart=3&pageEnd=9&limit=20&offset=5", nil)

		opts, err := parseDocumentDetailOptions(c)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if opts.IncludeChunks == nil || *opts.IncludeChunks {
			t.Fatalf("expected IncludeChunks=false")
		}
		if opts.PageStart != 3 || opts.PageEnd != 9 || opts.Limit != 20 || opts.Offset != 5 {
			t.Fatalf("unexpected parsed options: %+v", opts)
		}
	})

	t.Run("rejects invalid include_chunks or negative page", func(t *testing.T) {
		for _, rawURL := range []string{
			"/api/documents/doc_1?include_chunks=maybe",
			"/api/documents/doc_1?page=-1",
			"/api/documents/doc_1?limit=abc",
		} {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodGet, rawURL, nil)
			if _, err := parseDocumentDetailOptions(c); err == nil {
				t.Fatalf("expected validation error for %s", rawURL)
			}
		}
	})
}

func TestTextbookHandlerUpdateAnnotationValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewTextbookHandler(&service.TextbookService{}, nil, false)

	t.Run("rejects malformed JSON body", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Params = gin.Params{
			{Key: "id", Value: "doc_1"},
			{Key: "annotationId", Value: "ann_1"},
		}
		c.Set("auth_user", &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"})
		c.Request = httptest.NewRequest(http.MethodPatch, "/api/documents/doc_1/annotations/ann_1", bytes.NewBufferString("{bad"))
		c.Request.Header.Set("Content-Type", "application/json")

		h.updateAnnotation(c)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for malformed json, got %d (%s)", w.Code, w.Body.String())
		}
	})

	t.Run("rejects invalid color in PATCH body", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Params = gin.Params{
			{Key: "id", Value: "doc_1"},
			{Key: "annotationId", Value: "ann_1"},
		}
		c.Set("auth_user", &auth.AuthUser{ID: "stu_1", SchoolID: "sch_1", Role: "student"})
		c.Request = httptest.NewRequest(http.MethodPatch, "/api/documents/doc_1/annotations/ann_1", bytes.NewBufferString(`{"color":"neon"}`))
		c.Request.Header.Set("Content-Type", "application/json")

		h.updateAnnotation(c)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid color, got %d (%s)", w.Code, w.Body.String())
		}
	})
}

