package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubObsStore struct {
	events []repository.ObservabilityErrorEvent
}

func (s *stubObsStore) RecordError(_ context.Context, in repository.RecordErrorInput) (string, error) {
	s.events = append(s.events, repository.ObservabilityErrorEvent{
		ID:             "eevt_1",
		GroupID:        "egrp_1",
		EventID:        in.EventID,
		RequestID:      in.RequestID,
		Source:         in.Source,
		ErrorType:      in.ErrorType,
		Message:        in.Message,
		Route:          in.Route,
		ReleaseVersion: in.ReleaseVersion,
		Role:           in.Role,
		CreatedAt:      repository.FormatISO(in.OccurredAt),
	})
	return "egrp_1", nil
}

func (s *stubObsStore) ListErrorGroups(_ context.Context, _ repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	return []repository.ObservabilityErrorGroup{{ID: "egrp_1", Fingerprint: "fp1", Source: "frontend", ErrorType: "TypeError", OccurrenceCount: 1}}, 1, nil
}

func (s *stubObsStore) GetErrorGroupByID(_ context.Context, groupID string) (*repository.ObservabilityErrorGroup, error) {
	if groupID != "egrp_1" {
		return nil, nil
	}
	return &repository.ObservabilityErrorGroup{ID: "egrp_1", Fingerprint: "fp1", Source: "frontend", ErrorType: "TypeError", OccurrenceCount: 1}, nil
}

func (s *stubObsStore) ListErrorEvents(_ context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	out := make([]repository.ObservabilityErrorEvent, 0, len(s.events))
	for _, ev := range s.events {
		if filter.RequestID != "" && ev.RequestID != filter.RequestID {
			continue
		}
		out = append(out, ev)
	}
	return out, int64(len(out)), nil
}

func (s *stubObsStore) CleanupExpired(_ context.Context, _, _ time.Time, _ int) (repository.CleanupResult, error) {
	return repository.CleanupResult{}, nil
}

func TestObservabilityHandlerIngestAndAdminRBAC(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &stubObsStore{}
	svc := service.NewObservabilityService(store, service.ObservabilityOptions{
		IPPerMinute: 2,
		FPPerMinute: 10,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	jwtSecret := "test-observability-jwt-secret"
	authenticator := auth.NewAuthenticator(jwtSecret, auth.DefaultSessionCookieName, nil)
	h := NewObservabilityHandler(svc, authenticator, true)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware())
	api := r.Group("/api")
	h.RegisterRoutes(api)

	// 1. Valid client error ingestion (anonymous) -> 202
	payload := `{"events":[{"eventId":"evt_1","errorType":"TypeError","message":"boom","route":"/dashboard","releaseVersion":"abc1234"}]}`
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(payload))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("X-Request-ID", "client-trace-001")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d body=%s", w1.Code, w1.Body.String())
	}

	// 2. Oversized payload (> 32 KiB) -> 400
	bigPayload := `{"errorType":"Big","message":"` + strings.Repeat("x", 35*1024) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(bigPayload))
	reqBig.Header.Set("Content-Type", "application/json")
	wBig := httptest.NewRecorder()
	r.ServeHTTP(wBig, reqBig)
	if wBig.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >32KiB payload, got %d", wBig.Code)
	}

	// 3. 3rd request from same IP exceeds IPPerMinute=2 -> 429
	reqRate := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewBufferString(payload))
	reqRate.Header.Set("Content-Type", "application/json")
	wRate := httptest.NewRecorder()
	r.ServeHTTP(wRate, reqRate)
	if wRate.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when rate limited, got %d body=%s", wRate.Code, wRate.Body.String())
	}

	// 4. Admin diagnostic API RBAC: unauthenticated -> 401
	wUnauth := httptest.NewRecorder()
	r.ServeHTTP(wUnauth, httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil))
	if wUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated admin query, got %d", wUnauth.Code)
	}

	// 5. Teacher role -> 403
	teacherToken, err := auth.SignJWT(auth.JWTClaims{
		Subject:   "usr_t1",
		Role:      "teacher",
		SchoolID:  "sch_1",
		ExpiresAt: time.Now().Add(time.Hour).Unix(),
	}, jwtSecret)
	if err != nil {
		t.Fatalf("SignJWT teacher: %v", err)
	}
	reqTeacher := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil)
	reqTeacher.Header.Set("Authorization", "Bearer "+teacherToken)
	wTeacher := httptest.NewRecorder()
	r.ServeHTTP(wTeacher, reqTeacher)
	if wTeacher.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for teacher role, got %d", wTeacher.Code)
	}

	// 6. Admin role -> 200 and can filter events by requestId
	adminToken, err := auth.SignJWT(auth.JWTClaims{
		Subject:   "usr_admin_1",
		Role:      "admin",
		SchoolID:  "sch_1",
		ExpiresAt: time.Now().Add(time.Hour).Unix(),
	}, jwtSecret)
	if err != nil {
		t.Fatalf("SignJWT admin: %v", err)
	}
	reqAdmin := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?requestId=client-trace-001", nil)
	reqAdmin.Header.Set("Authorization", "Bearer "+adminToken)
	wAdmin := httptest.NewRecorder()
	r.ServeHTTP(wAdmin, reqAdmin)
	if wAdmin.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin query, got %d body=%s", wAdmin.Code, wAdmin.Body.String())
	}
	var evResp struct {
		Events []repository.ObservabilityErrorEvent `json:"events"`
		Total  int64                                `json:"total"`
	}
	if err := json.Unmarshal(wAdmin.Body.Bytes(), &evResp); err != nil {
		t.Fatalf("unmarshal admin response: %v", err)
	}
	if evResp.Total != 1 || len(evResp.Events) != 1 || evResp.Events[0].RequestID != "client-trace-001" {
		t.Fatalf("expected 1 matching event for client-trace-001, got %+v", evResp)
	}
}
