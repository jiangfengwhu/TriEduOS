package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubAuditStore struct {
	lastFilter repository.SecurityAuditLogFilter
	logs       []repository.SecurityAuditLog
	total      int64
}

func (s *stubAuditStore) Insert(context.Context, repository.SecurityAuditLogInput) error { return nil }
func (s *stubAuditStore) InsertTx(context.Context, pgx.Tx, repository.SecurityAuditLogInput) error {
	return nil
}
func (s *stubAuditStore) List(_ context.Context, filter repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	s.lastFilter = filter
	return s.logs, s.total, nil
}

type stubAuditSessionResolver struct {
	users map[string]*auth.AuthUser
}

func (r *stubAuditSessionResolver) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	return r.users[token], nil
}

func TestAuditHandlerAccessControlAndQueryValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	store := &stubAuditStore{
		logs: []repository.SecurityAuditLog{
			{
				ID:           "aud_1",
				SchoolID:     "sch_alpha",
				ActorID:      "usr_teacher_1",
				ActorRole:    "teacher",
				Action:       "assignment.grade_submission",
				ResourceType: "submission",
				ResourceID:   "sub_1",
			},
		},
		total: 1,
	}
	auditSvc := service.NewAuditService(store)
	resolver := &stubAuditSessionResolver{
		users: map[string]*auth.AuthUser{
			"tok-admin":   {ID: "usr_admin", Role: "admin", SchoolID: "sch_alpha"},
			"tok-teacher": {ID: "usr_teacher", Role: "teacher", SchoolID: "sch_alpha"},
			"tok-student": {ID: "usr_student", Role: "student", SchoolID: "sch_alpha"},
			"tok-parent":  {ID: "usr_parent", Role: "parent", SchoolID: "sch_alpha"},
		},
	}
	authenticator := auth.NewAuthenticator("test-secret", "trieduos_session", resolver)
	h := NewAuditHandler(auditSvc, authenticator, false)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	// 1. Unauthenticated -> 401
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/admin/audit-logs", nil)
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", rec.Code)
	}

	// 2. Non-admin roles -> 403
	for _, tok := range []string{"tok-teacher", "tok-student", "tok-parent"} {
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, "/api/admin/audit-logs", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %s, got %d body=%s", tok, rec.Code, rec.Body.String())
		}
	}

	// 3. Invalid time range -> 400
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/admin/audit-logs?from=not-a-timestamp", nil)
	req.Header.Set("Authorization", "Bearer tok-admin")
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid 'from', got %d", rec.Code)
	}

	// 4. Valid admin request with filters -> 200 and school_id forced to admin's school
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(
		http.MethodGet,
		"/api/admin/audit-logs?school_id=sch_other&action=assignment.grade_submission&actor_id=usr_teacher_1&resource_type=submission&resource_id=sub_1&limit=10&offset=0",
		nil,
	)
	req.Header.Set("Authorization", "Bearer tok-admin")
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin, got %d body=%s", rec.Code, rec.Body.String())
	}

	var payload struct {
		Logs   []repository.SecurityAuditLog `json:"logs"`
		Total  int64                         `json:"total"`
		Limit  int                           `json:"limit"`
		Offset int                           `json:"offset"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if payload.Total != 1 || len(payload.Logs) != 1 || payload.Limit != 10 {
		t.Fatalf("unexpected payload: %+v", payload)
	}
	if store.lastFilter.SchoolID != "sch_alpha" {
		t.Fatalf("expected tenant isolation school_id=sch_alpha, got %q", store.lastFilter.SchoolID)
	}
	if store.lastFilter.Action != "assignment.grade_submission" || store.lastFilter.ActorID != "usr_teacher_1" ||
		store.lastFilter.ResourceType != "submission" || store.lastFilter.ResourceID != "sub_1" {
		t.Fatalf("unexpected parsed filter: %+v", store.lastFilter)
	}

	// 5. No mutation/deletion endpoints exposed (read-only immutable boundary)
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/admin/audit-logs"},
		{http.MethodPut, "/api/admin/audit-logs/aud_1"},
		{http.MethodPatch, "/api/admin/audit-logs/aud_1"},
		{http.MethodDelete, "/api/admin/audit-logs/aud_1"},
	} {
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer tok-admin")
		engine.ServeHTTP(rec, req)
		if rec.Code == http.StatusOK || rec.Code == http.StatusCreated || rec.Code == http.StatusNoContent {
			t.Fatalf("expected %s %s to be disallowed, got %d", tc.method, tc.path, rec.Code)
		}
	}
}
