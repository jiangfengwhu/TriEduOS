package handler

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type mistakeTestSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *mistakeTestSessionStore) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	if u, ok := s.users[token]; ok {
		return u, nil
	}
	return nil, nil
}

func TestMistakeHandler_IdempotencyMiddlewareAttachedToReviewAndCreate(t *testing.T) {
	gin.SetMode(gin.TestMode)

	sessions := &mistakeTestSessionStore{
		users: map[string]*auth.AuthUser{
			"tok_stu_1": {ID: "stu_1", SchoolID: "sch_1", Role: "student", DisplayName: "张宇涵"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", sessions)
	repo := repository.NewMistakeRepository(nil)
	svc := service.NewMistakeService(repo, nil, nil)
	h := NewMistakeHandler(svc, authenticator, false)

	store := repository.NewMemoryIdempotencyStore()
	h.SetIdempotencyMiddleware(middleware.IdempotencyMiddleware(store, time.Hour))

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	send := func(path, body, idemKey string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer tok_stu_1")
		req.Header.Set("Idempotency-Key", idemKey)
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		return w
	}

	// 1. POST /api/student/mistakes/:id/review enforces Idempotency-Key replay & conflict protection
	w1 := send("/api/student/mistakes/mst_1/review", `{"rating":99}`, "idem-review-001")
	w2 := send("/api/student/mistakes/mst_1/review", `{"rating":99}`, "idem-review-001")
	w3 := send("/api/student/mistakes/mst_1/review", `{"rating":0}`, "idem-review-001")
	if w1.Code != http.StatusBadRequest || w2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for validation error review requests, got %d and %d", w1.Code, w2.Code)
	}
	if w1.Header().Get(middleware.IdempotentReplayedHeader) != "" {
		t.Fatalf("expected first review request not replayed, got %q", w1.Header().Get(middleware.IdempotentReplayedHeader))
	}
	if w2.Header().Get(middleware.IdempotentReplayedHeader) != "true" {
		t.Fatalf("expected %s=true on review retry, got %q", middleware.IdempotentReplayedHeader, w2.Header().Get(middleware.IdempotentReplayedHeader))
	}
	if w1.Body.String() != w2.Body.String() {
		t.Fatalf("expected identical replayed response body for review retry, got %q vs %q", w1.Body.String(), w2.Body.String())
	}
	if w3.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict when reusing review Idempotency-Key with different payload, got %d", w3.Code)
	}

	// 2. POST /api/student/mistakes enforces Idempotency-Key replay & conflict protection
	c1 := send("/api/student/mistakes", `{"subject":"","knowledgePoint":"","questionText":""}`, "idem-create-001")
	c2 := send("/api/student/mistakes", `{"subject":"","knowledgePoint":"","questionText":""}`, "idem-create-001")
	c3 := send("/api/student/mistakes", `{"subject":"数学","knowledgePoint":"","questionText":""}`, "idem-create-001")
	if c1.Code != http.StatusBadRequest || c2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for validation error create requests, got %d and %d", c1.Code, c2.Code)
	}
	if c2.Header().Get(middleware.IdempotentReplayedHeader) != "true" {
		t.Fatalf("expected %s=true on create retry, got %q", middleware.IdempotentReplayedHeader, c2.Header().Get(middleware.IdempotentReplayedHeader))
	}
	if c1.Body.String() != c2.Body.String() {
		t.Fatalf("expected identical replayed response body for create retry, got %q vs %q", c1.Body.String(), c2.Body.String())
	}
	if c3.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict when reusing create Idempotency-Key with different payload, got %d", c3.Code)
	}
}
