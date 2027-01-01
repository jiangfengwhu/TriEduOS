package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
	groups map[string]repository.ObservabilityErrorGroup
	events []repository.ObservabilityErrorEvent
}

func (s *stubObsStore) RecordError(_ context.Context, in repository.RecordErrorInput) (repository.RecordErrorResult, error) {
	if s.groups == nil {
		s.groups = make(map[string]repository.ObservabilityErrorGroup)
	}
	gid := "egrp_" + in.SchoolID + "_" + in.Fingerprint[:6]
	g, ok := s.groups[gid]
	isNew := !ok
	reopened := false
	if !ok {
		g = repository.ObservabilityErrorGroup{
			ID:              gid,
			SchoolID:        in.SchoolID,
			Fingerprint:     in.Fingerprint,
			Source:          in.Source,
			ErrorType:       in.ErrorType,
			ReleaseVersion:  in.ReleaseVersion,
			OccurrenceCount: 1,
			Status:          repository.ErrorGroupStatusOpen,
			FirstSeenAt:     repository.FormatISO(in.OccurredAt),
			LastSeenAt:      repository.FormatISO(in.OccurredAt),
		}
	} else {
		g.OccurrenceCount++
		if in.ReleaseVersion != "" {
			g.ReleaseVersion = in.ReleaseVersion
		}
		g.LastSeenAt = repository.FormatISO(in.OccurredAt)
		if g.Status == repository.ErrorGroupStatusResolved &&
			(g.ResolvedInRelease == "" || in.ReleaseVersion == "" || in.ReleaseVersion != g.ResolvedInRelease) {
			g.Status = repository.ErrorGroupStatusOpen
			g.ResolvedAt = ""
			g.ResolvedBy = ""
			g.ResolvedInRelease = ""
			reopened = true
		}
	}
	s.groups[gid] = g
	s.events = append(s.events, repository.ObservabilityErrorEvent{
		ID:             "eevt_" + string(rune('a'+len(s.events))),
		SchoolID:       in.SchoolID,
		GroupID:        gid,
		EventID:        in.EventID,
		RequestID:      in.RequestID,
		Source:         in.Source,
		ErrorType:      in.ErrorType,
		Message:        in.Message,
		Route:          in.Route,
		ReleaseVersion: in.ReleaseVersion,
		Role:           in.Role,
		Metadata:       in.Metadata,
		CreatedAt:      repository.FormatISO(in.OccurredAt),
	})
	return repository.RecordErrorResult{GroupID: gid, IsNew: isNew, Reopened: reopened}, nil
}

func matchesStubScope(recordSchoolID, filterSchoolID, scope string) bool {
	switch strings.ToLower(strings.TrimSpace(scope)) {
	case repository.ErrorScopeSystem:
		return recordSchoolID == ""
	case repository.ErrorScopeAll:
		if filterSchoolID != "" {
			return recordSchoolID == filterSchoolID || recordSchoolID == ""
		}
		return true
	default:
		if filterSchoolID != "" {
			return recordSchoolID == filterSchoolID
		}
		return true
	}
}

func (s *stubObsStore) ListErrorGroups(_ context.Context, filter repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	out := make([]repository.ObservabilityErrorGroup, 0, len(s.groups))
	for _, g := range s.groups {
		if !matchesStubScope(g.SchoolID, filter.SchoolID, filter.Scope) {
			continue
		}
		if filter.Status != "" && filter.Status != "all" && g.Status != filter.Status {
			continue
		}
		out = append(out, g)
	}
	return out, int64(len(out)), nil
}

func (s *stubObsStore) SummarizeErrorGroups(_ context.Context, filter repository.ErrorGroupFilter) (repository.ErrorGroupSummary, error) {
	var summary repository.ErrorGroupSummary
	for _, g := range s.groups {
		if !matchesStubScope(g.SchoolID, filter.SchoolID, filter.Scope) {
			continue
		}
		if filter.Status != "" && filter.Status != "all" && g.Status != filter.Status {
			continue
		}
		summary.TotalGroups++
		summary.TotalOccurrences += g.OccurrenceCount
		if strings.EqualFold(g.Source, "frontend") || strings.EqualFold(g.Source, "client") {
			summary.FrontendGroups++
		} else if g.Source != "" {
			summary.BackendGroups++
		}
		if g.ReleaseVersion != "" && summary.LatestRelease == "" {
			summary.LatestRelease = g.ReleaseVersion
		}
	}
	return summary, nil
}

func (s *stubObsStore) GetErrorGroupByID(_ context.Context, groupID string) (*repository.ObservabilityErrorGroup, error) {
	g, ok := s.groups[groupID]
	if !ok {
		return nil, nil
	}
	cp := g
	return &cp, nil
}

func (s *stubObsStore) UpdateErrorGroupStatus(_ context.Context, groupID, status, resolvedBy, resolvedInRelease string, resolvedAt *time.Time) (*repository.ObservabilityErrorGroup, error) {
	g, ok := s.groups[groupID]
	if !ok {
		return nil, nil
	}
	g.Status = status
	g.ResolvedBy = resolvedBy
	g.ResolvedInRelease = resolvedInRelease
	if resolvedAt != nil {
		g.ResolvedAt = repository.FormatISO(*resolvedAt)
	} else {
		g.ResolvedAt = ""
	}
	s.groups[groupID] = g
	cp := g
	return &cp, nil
}

func (s *stubObsStore) ListErrorEvents(_ context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	out := make([]repository.ObservabilityErrorEvent, 0, len(s.events))
	for _, ev := range s.events {
		if !matchesStubScope(ev.SchoolID, filter.SchoolID, filter.Scope) {
			continue
		}
		if filter.GroupID != "" && ev.GroupID != filter.GroupID {
			continue
		}
		if filter.EventID != "" && ev.EventID != filter.EventID {
			continue
		}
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

	obsSessions := &handlerTestSessionStore{
		users: map[string]*auth.AuthUser{
			auth.HashSessionToken("obs-teacher-tok"):       {ID: "usr_t1", Role: "teacher", SchoolID: "sch_1"},
			auth.HashSessionToken("obs-teacher2-tok"):      {ID: "usr_t2", Role: "teacher", SchoolID: "sch_2"},
			auth.HashSessionToken("obs-regular-admin-tok"): {ID: "usr_regular_admin_1", Email: "school-admin@sch1.example.com", Role: "admin", SchoolID: "sch_1"},
			auth.HashSessionToken("obs-admin-tok"):         {ID: "usr_admin_1", Email: "ops@eduos.example.com", Role: "admin", SchoolID: "sch_1"},
			auth.HashSessionToken("obs-admin2-tok"):        {ID: "usr_admin_2", Role: "admin", SchoolID: "sch_2"},
			auth.HashSessionToken("obs-admin-nosch"):       {ID: "usr_admin_3", Role: "admin", SchoolID: ""},
		},
	}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, obsSessions)
	h := NewObservabilityHandler(svc, authenticator, true)
	h.SetSystemScopeAccess(false, []string{"ops@eduos.example.com"}, nil)

	r := gin.New()
	if err := r.SetTrustedProxies([]string{"127.0.0.1", "::1"}); err != nil {
		t.Fatalf("SetTrustedProxies: %v", err)
	}
	r.Use(observability.RequestIDMiddleware())
	api := r.Group("/api")
	h.RegisterRoutes(api)

	// 1. Valid client error ingestion (authenticated teacher in sch_1 via loopback proxy with X-Forwarded-For) -> 202
	// Event omits requestId intentionally to verify it is NOT mis-filled with X-Request-ID.
	payload := `{"events":[{"eventId":"evt_1","errorType":"TypeError","message":"boom","route":"/dashboard","releaseVersion":"abc123456789"}]}`
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(payload))
	req1.RemoteAddr = "127.0.0.1:54321"
	req1.Header.Set("X-Forwarded-For", "203.0.113.10")
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("Authorization", "Bearer obs-teacher-tok")
	req1.Header.Set("X-Request-ID", "client-trace-001")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d body=%s", w1.Code, w1.Body.String())
	}

	// 1b. Client error ingestion from sch_2 with a different forwarded IP has its own rate limit bucket -> 202
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(payload))
	req2.RemoteAddr = "127.0.0.1:54322"
	req2.Header.Set("X-Forwarded-For", "203.0.113.20")
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Authorization", "Bearer obs-teacher2-tok")
	req2.Header.Set("X-Request-ID", "client-trace-002")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusAccepted {
		t.Fatalf("expected 202 for second forwarded IP, got %d body=%s", w2.Code, w2.Body.String())
	}

	// 2. Oversized payload (> 32 KiB) from authenticated teacher -> 400 (consumes 2nd token of usr_t1)
	bigPayload := `{"errorType":"Big","message":"` + strings.Repeat("x", 35*1024) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(bigPayload))
	reqBig.RemoteAddr = "127.0.0.1:54323"
	reqBig.Header.Set("X-Forwarded-For", "203.0.113.10")
	reqBig.Header.Set("Content-Type", "application/json")
	reqBig.Header.Set("Authorization", "Bearer obs-teacher-tok")
	wBig := httptest.NewRecorder()
	r.ServeHTTP(wBig, reqBig)
	if wBig.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >32KiB payload, got %d", wBig.Code)
	}

	// 3. 3rd request from usr_t1 exceeds UserPerMinute=2 -> 429, while anonymous/other users remain isolated
	reqRate := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewBufferString(payload))
	reqRate.RemoteAddr = "127.0.0.1:54324"
	reqRate.Header.Set("X-Forwarded-For", "203.0.113.10")
	reqRate.Header.Set("Content-Type", "application/json")
	reqRate.Header.Set("Authorization", "Bearer obs-teacher-tok")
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
	reqTeacher := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil)
	reqTeacher.Header.Set("Authorization", "Bearer obs-teacher-tok")
	wTeacher := httptest.NewRecorder()
	r.ServeHTTP(wTeacher, reqTeacher)
	if wTeacher.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for teacher role, got %d", wTeacher.Code)
	}

	// 5b. Non-whitelisted school admin (with school_id) -> 403 PLATFORM_OPS_FORBIDDEN
	reqRegularAdmin := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil)
	reqRegularAdmin.Header.Set("Authorization", "Bearer obs-regular-admin-tok")
	wRegularAdmin := httptest.NewRecorder()
	r.ServeHTTP(wRegularAdmin, reqRegularAdmin)
	if wRegularAdmin.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-whitelisted school admin, got %d body=%s", wRegularAdmin.Code, wRegularAdmin.Body.String())
	}

	// 5c. Non-whitelisted school admin querying events -> 403
	reqRegularEvents := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?eventId=evt_1", nil)
	reqRegularEvents.Header.Set("Authorization", "Bearer obs-regular-admin-tok")
	wRegularEvents := httptest.NewRecorder()
	r.ServeHTTP(wRegularEvents, reqRegularEvents)
	if wRegularEvents.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-whitelisted school admin querying events, got %d body=%s", wRegularEvents.Code, wRegularEvents.Body.String())
	}

	// 5d. Non-whitelisted admin without school_id -> 403
	reqNoSch := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil)
	reqNoSch.Header.Set("Authorization", "Bearer obs-admin-nosch")
	wNoSch := httptest.NewRecorder()
	r.ServeHTTP(wNoSch, reqNoSch)
	if wNoSch.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for admin without school_id, got %d", wNoSch.Code)
	}

	// 6. Admin of sch_1 -> 200 and finds sch_1 event via eventId (requestId must stay empty, not filled with ingest X-Request-ID)
	reqAdmin := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?eventId=evt_1", nil)
	reqAdmin.Header.Set("Authorization", "Bearer obs-admin-tok")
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
	if evResp.Total != 1 || len(evResp.Events) != 1 || evResp.Events[0].EventID != "evt_1" || evResp.Events[0].RequestID != "" {
		t.Fatalf("expected 1 matching sch_1 event for evt_1 with empty requestId, got %+v", evResp)
	}

	// 6b. Querying by ingest X-Request-ID must NOT falsely match the render error event
	reqMisFill := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?requestId=client-trace-001", nil)
	reqMisFill.Header.Set("Authorization", "Bearer obs-admin-tok")
	wMisFill := httptest.NewRecorder()
	r.ServeHTTP(wMisFill, reqMisFill)
	var misFillResp struct {
		Total int64 `json:"total"`
	}
	_ = json.Unmarshal(wMisFill.Body.Bytes(), &misFillResp)
	if misFillResp.Total != 0 {
		t.Fatalf("expected 0 events matching ingest X-Request-ID when client payload omitted requestId, got %+v", misFillResp)
	}

	// 7. Admin of sch_1 querying sch_2's eventId sees only sch_1 (never sch_2)
	reqCrossEv := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?requestId=client-trace-002", nil)
	reqCrossEv.Header.Set("Authorization", "Bearer obs-admin-tok")
	wCrossEv := httptest.NewRecorder()
	r.ServeHTTP(wCrossEv, reqCrossEv)
	if wCrossEv.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", wCrossEv.Code)
	}
	var crossEvResp struct {
		Events []repository.ObservabilityErrorEvent `json:"events"`
		Total  int64                                `json:"total"`
	}
	_ = json.Unmarshal(wCrossEv.Body.Bytes(), &crossEvResp)
	if crossEvResp.Total != 0 {
		t.Fatalf("expected 0 cross-school events for sch_1 admin, got %+v", crossEvResp)
	}

	// 8. Admin of sch_1 requesting sch_2's groupId detail -> 404
	var sch2GroupID string
	for gid, g := range store.groups {
		if g.SchoolID == "sch_2" {
			sch2GroupID = gid
		}
	}
	if sch2GroupID == "" {
		t.Fatal("expected sch_2 group to exist in stub store")
	}
	reqCrossDetail := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups/"+sch2GroupID, nil)
	reqCrossDetail.Header.Set("Authorization", "Bearer obs-admin-tok")
	wCrossDetail := httptest.NewRecorder()
	r.ServeHTTP(wCrossDetail, reqCrossDetail)
	if wCrossDetail.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for cross-school group detail, got %d body=%s", wCrossDetail.Code, wCrossDetail.Body.String())
	}
}

func TestObservabilityHandlerSystemScopeAuthorizationAndTriageLifecycle(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &stubObsStore{}
	svc := service.NewObservabilityService(store, service.ObservabilityOptions{
		IPPerMinute: 100,
		FPPerMinute: 100,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	obsSessions := &handlerTestSessionStore{
		users: map[string]*auth.AuthUser{
			auth.HashSessionToken("sys-admin-tok"): {
				ID:       "usr_sys_admin",
				Email:    "ops@eduos.example.com",
				Role:     "admin",
				SchoolID: "sch_1",
			},
			auth.HashSessionToken("regular-admin-tok"): {
				ID:       "usr_regular_admin",
				Email:    "admin@sch1.example.com",
				Role:     "admin",
				SchoolID: "sch_1",
			},
			auth.HashSessionToken("sch2-admin-tok"): {
				ID:       "usr_sch2_admin",
				Email:    "admin@sch2.example.com",
				Role:     "admin",
				SchoolID: "sch_2",
			},
		},
	}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, obsSessions)
	h := NewObservabilityHandler(svc, authenticator, true)
	h.SetSystemScopeAccess(false, []string{"ops@eduos.example.com"}, nil)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware())
	h.RegisterRoutes(r.Group("/api"))

	// Seed 3 groups: system (school_id=""), sch_1, sch_2
	sysRes, _ := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "", Fingerprint: "fp_sys_login_001", Source: "frontend", ErrorType: "LoginRenderError",
		Message: "login crash", Route: "/login", ReleaseVersion: "rel_100", Role: "anonymous",
		EventID: "evt_login_crash", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	sysGroupID := sysRes.GroupID
	sch1Res, _ := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "sch_1", Fingerprint: "fp_sch1_001", Source: "backend", ErrorType: "DBError",
		Message: "db error", Route: "/api/classes", ReleaseVersion: "rel_100", Role: "teacher",
		RequestID: "req_sch1_500", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	sch1GroupID := sch1Res.GroupID
	sch2Res, _ := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "sch_2", Fingerprint: "fp_sch2_001", Source: "backend", ErrorType: "OtherSchoolError",
		Message: "other school error", Route: "/api/classes", ReleaseVersion: "rel_100", Role: "teacher",
		RequestID: "req_sch2_500", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	sch2GroupID := sch2Res.GroupID

	// 1. Unauthorized school admin requesting any scope (school / system / all) -> 403
	for _, scope := range []string{"", "school", "system", "all"} {
		targetURL := "/api/v1/observability/errors/groups"
		if scope != "" {
			targetURL += "?scope=" + scope
		}
		req := httptest.NewRequest(http.MethodGet, targetURL, nil)
		req.Header.Set("Authorization", "Bearer regular-admin-tok")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for unauthorized school admin scope=%q, got %d body=%s", scope, w.Code, w.Body.String())
		}
	}

	// 2. Unauthorized school admin requesting detail or PATCH (even for own school group) -> 403
	for _, gid := range []string{sysGroupID, sch1GroupID} {
		reqUnauthDetail := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups/"+gid, nil)
		reqUnauthDetail.Header.Set("Authorization", "Bearer regular-admin-tok")
		wUnauthDetail := httptest.NewRecorder()
		r.ServeHTTP(wUnauthDetail, reqUnauthDetail)
		if wUnauthDetail.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for unauthorized school admin accessing group detail %s, got %d", gid, wUnauthDetail.Code)
		}

		reqUnauthPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+gid, strings.NewReader(`{"status":"resolved"}`))
		reqUnauthPatch.Header.Set("Content-Type", "application/json")
		reqUnauthPatch.Header.Set("Authorization", "Bearer regular-admin-tok")
		wUnauthPatch := httptest.NewRecorder()
		r.ServeHTTP(wUnauthPatch, reqUnauthPatch)
		if wUnauthPatch.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for unauthorized school admin patching group %s, got %d", gid, wUnauthPatch.Code)
		}
	}

	// 3. Authorized admin requesting scope=all -> sees sch_1 + system, NEVER sch_2, with full summary
	reqAll := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?scope=all", nil)
	reqAll.Header.Set("Authorization", "Bearer sys-admin-tok")
	wAll := httptest.NewRecorder()
	r.ServeHTTP(wAll, reqAll)
	if wAll.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized admin scope=all, got %d body=%s", wAll.Code, wAll.Body.String())
	}
	var listResp struct {
		Groups               []repository.ObservabilityErrorGroup `json:"groups"`
		Total                int64                                `json:"total"`
		Summary              repository.ErrorGroupSummary         `json:"summary"`
		CanAccessSystemScope bool                                 `json:"canAccessSystemScope"`
	}
	if err := json.Unmarshal(wAll.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal scope=all response: %v", err)
	}
	if listResp.Total != 2 || !listResp.CanAccessSystemScope || listResp.Summary.TotalGroups != 2 || listResp.Summary.FrontendGroups != 1 || listResp.Summary.BackendGroups != 1 {
		t.Fatalf("unexpected scope=all response: %+v", listResp)
	}
	for _, g := range listResp.Groups {
		if g.SchoolID == "sch_2" {
			t.Fatalf("cross-school data leaked into scope=all: %+v", g)
		}
	}

	// 4. Authorized admin can search system event by eventId with scope=system
	reqSysEv := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?scope=system&eventId=evt_login_crash", nil)
	reqSysEv.Header.Set("Authorization", "Bearer sys-admin-tok")
	wSysEv := httptest.NewRecorder()
	r.ServeHTTP(wSysEv, reqSysEv)
	if wSysEv.Code != http.StatusOK {
		t.Fatalf("expected 200 for scope=system eventId query, got %d body=%s", wSysEv.Code, wSysEv.Body.String())
	}
	var sysEvResp struct {
		Events []repository.ObservabilityErrorEvent `json:"events"`
		Total  int64                                `json:"total"`
	}
	_ = json.Unmarshal(wSysEv.Body.Bytes(), &sysEvResp)
	if sysEvResp.Total != 1 || len(sysEvResp.Events) != 1 || sysEvResp.Events[0].EventID != "evt_login_crash" {
		t.Fatalf("expected evt_login_crash in scope=system, got %+v", sysEvResp)
	}

	// 5. PATCH status lifecycle: whitelisted platform ops admin resolves sch_1 group -> 200 -> cross-school PATCH returns 404
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+sch1GroupID, strings.NewReader(`{"status":"resolved"}`))
	reqPatch.Header.Set("Content-Type", "application/json")
	reqPatch.Header.Set("Authorization", "Bearer sys-admin-tok")
	wPatch := httptest.NewRecorder()
	r.ServeHTTP(wPatch, reqPatch)
	if wPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 for PATCH resolve, got %d body=%s", wPatch.Code, wPatch.Body.String())
	}
	var patchResp struct {
		Group repository.ObservabilityErrorGroup `json:"group"`
	}
	_ = json.Unmarshal(wPatch.Body.Bytes(), &patchResp)
	if patchResp.Group.Status != repository.ErrorGroupStatusResolved || patchResp.Group.ResolvedBy != "usr_sys_admin" || patchResp.Group.ResolvedInRelease != "rel_100" {
		t.Fatalf("unexpected patched group: %+v", patchResp.Group)
	}

	// Cross-school PATCH must return 404
	reqCrossPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+sch2GroupID, strings.NewReader(`{"status":"ignored"}`))
	reqCrossPatch.Header.Set("Content-Type", "application/json")
	reqCrossPatch.Header.Set("Authorization", "Bearer sys-admin-tok")
	wCrossPatch := httptest.NewRecorder()
	r.ServeHTTP(wCrossPatch, reqCrossPatch)
	if wCrossPatch.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for cross-school PATCH, got %d body=%s", wCrossPatch.Code, wCrossPatch.Body.String())
	}

	// Authorized admin can ignore system group
	reqSysPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+sysGroupID, strings.NewReader(`{"status":"ignored"}`))
	reqSysPatch.Header.Set("Content-Type", "application/json")
	reqSysPatch.Header.Set("Authorization", "Bearer sys-admin-tok")
	wSysPatch := httptest.NewRecorder()
	r.ServeHTTP(wSysPatch, reqSysPatch)
	if wSysPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized PATCH on system group, got %d body=%s", wSysPatch.Code, wSysPatch.Body.String())
	}
}

func TestObservabilityHandlerBatchValidationVsRateLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &stubObsStore{}
	svc := service.NewObservabilityService(store, service.ObservabilityOptions{
		IPPerMinute: 100,
		FPPerMinute: 1,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &handlerTestSessionStore{})
	h := NewObservabilityHandler(svc, authenticator, true)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware())
	api := r.Group("/api")
	h.RegisterRoutes(api)

	// 1. All-invalid batch must return 400 INVALID_TELEMETRY_PAYLOAD (not 429)
	reqInvalid := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"events":[{},{"errorType":" ","message":""}]}`))
	reqInvalid.Header.Set("Content-Type", "application/json")
	reqInvalid.Header.Set("X-Request-ID", "req-invalid-batch-001")
	wInvalid := httptest.NewRecorder()
	r.ServeHTTP(wInvalid, reqInvalid)
	if wInvalid.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for all-invalid batch, got %d body=%s", wInvalid.Code, wInvalid.Body.String())
	}
	var errResp struct {
		Error struct {
			Code      string `json:"code"`
			RequestID string `json:"requestId"`
		} `json:"error"`
	}
	if err := json.Unmarshal(wInvalid.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("invalid error JSON: %v", err)
	}
	if errResp.Error.Code != "INVALID_TELEMETRY_PAYLOAD" || errResp.Error.RequestID != "req-invalid-batch-001" {
		t.Fatalf("unexpected 400 error payload: %+v", errResp.Error)
	}

	// 2. Exhaust fingerprint bucket with first event (202), then second identical batch hits 429 TELEMETRY_RATE_LIMITED
	validPayload := `{"events":[{"errorType":"TypeError","message":"boom"}]}`
	reqFirst := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(validPayload))
	reqFirst.Header.Set("Content-Type", "application/json")
	wFirst := httptest.NewRecorder()
	r.ServeHTTP(wFirst, reqFirst)
	if wFirst.Code != http.StatusAccepted {
		t.Fatalf("expected 202 for first valid batch, got %d body=%s", wFirst.Code, wFirst.Body.String())
	}

	reqLimited := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(validPayload))
	reqLimited.Header.Set("Content-Type", "application/json")
	reqLimited.Header.Set("X-Request-ID", "req-ratelimit-batch-002")
	wLimited := httptest.NewRecorder()
	r.ServeHTTP(wLimited, reqLimited)
	if wLimited.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 for rate-limited batch, got %d body=%s", wLimited.Code, wLimited.Body.String())
	}
	var rlResp struct {
		Error struct {
			Code      string `json:"code"`
			RequestID string `json:"requestId"`
		} `json:"error"`
	}
	if err := json.Unmarshal(wLimited.Body.Bytes(), &rlResp); err != nil {
		t.Fatalf("invalid 429 JSON: %v", err)
	}
	if rlResp.Error.Code != "TELEMETRY_RATE_LIMITED" || rlResp.Error.RequestID != "req-ratelimit-batch-002" {
		t.Fatalf("unexpected 429 error payload: %+v", rlResp.Error)
	}
}

type failingBatchHandlerObsStore struct {
	stubObsStore
	batchErr error
}

func (f *failingBatchHandlerObsStore) RecordErrorBatch(_ context.Context, _ []repository.RecordErrorInput) ([]repository.RecordErrorResult, error) {
	return nil, f.batchErr
}

func TestObservabilityHandlerNATMultiUserAndStorageFailureStatusCodes(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("NAT shared IP allows distinct authenticated users while limiting anonymous IP", func(t *testing.T) {
		store := &stubObsStore{}
		svc := service.NewObservabilityService(store, service.ObservabilityOptions{
			IPPerMinute:     1,
			UserPerMinute:   1,
			SchoolPerMinute: 10,
			FPPerMinute:     1,
		})
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

		sessions := &handlerTestSessionStore{
			users: map[string]*auth.AuthUser{
				auth.HashSessionToken("nat-u1"): {ID: "usr_nat_1", Role: "student", SchoolID: "sch_nat"},
				auth.HashSessionToken("nat-u2"): {ID: "usr_nat_2", Role: "teacher", SchoolID: "sch_nat"},
			},
		}
		authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
		h := NewObservabilityHandler(svc, authenticator, true)

		r := gin.New()
		_ = r.SetTrustedProxies([]string{"127.0.0.1", "::1"})
		r.Use(observability.RequestIDMiddleware())
		h.RegisterRoutes(r.Group("/api"))

		payload := `{"events":[{"errorType":"TypeError","message":"shared nat error","route":"/student/hub"}]}`
		sharedNATIP := "198.51.100.42"

		// Both authenticated users behind the same NAT IP succeed
		for _, tok := range []string{"nat-u1", "nat-u2"} {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(payload))
			req.RemoteAddr = "127.0.0.1:40001"
			req.Header.Set("X-Forwarded-For", sharedNATIP)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+tok)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != http.StatusAccepted {
				t.Fatalf("expected 202 for authenticated %s on shared NAT IP, got %d body=%s", tok, w.Code, w.Body.String())
			}
		}

		// Anonymous requests on the same NAT IP: 1st succeeds, 2nd hits 429
		for i, want := range []int{http.StatusAccepted, http.StatusTooManyRequests} {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(payload))
			req.RemoteAddr = "127.0.0.1:40002"
			req.Header.Set("X-Forwarded-For", sharedNATIP)
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != want {
				t.Fatalf("anonymous req %d expected %d, got %d body=%s", i, want, w.Code, w.Body.String())
			}
		}
	})

	t.Run("batch storage failure returns 503/500 instead of 202", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			err        error
			wantStatus int
			wantCode   string
		}{
			{
				name:       "timeout returns 503",
				err:        context.DeadlineExceeded,
				wantStatus: http.StatusServiceUnavailable,
				wantCode:   "TELEMETRY_STORAGE_UNAVAILABLE",
			},
			{
				name:       "db write error returns 500",
				err:        errors.New("insert failed"),
				wantStatus: http.StatusInternalServerError,
				wantCode:   "INTERNAL_ERROR",
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				store := &failingBatchHandlerObsStore{batchErr: tc.err}
				svc := service.NewObservabilityService(store, service.ObservabilityOptions{
					IPPerMinute: 100,
					FPPerMinute: 100,
				})
				t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

				authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &handlerTestSessionStore{})
				h := NewObservabilityHandler(svc, authenticator, true)

				r := gin.New()
				r.Use(observability.RequestIDMiddleware())
				h.RegisterRoutes(r.Group("/api"))

				req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"events":[{"errorType":"TypeError","message":"db down"}]}`))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("X-Request-ID", "req-store-fail-001")
				w := httptest.NewRecorder()
				r.ServeHTTP(w, req)

				if w.Code != tc.wantStatus {
					t.Fatalf("expected HTTP %d, got %d body=%s", tc.wantStatus, w.Code, w.Body.String())
				}
				var errResp struct {
					Error struct {
						Code      string `json:"code"`
						RequestID string `json:"requestId"`
					} `json:"error"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &errResp); err != nil {
					t.Fatalf("unmarshal error body: %v", err)
				}
				if errResp.Error.Code != tc.wantCode || errResp.Error.RequestID != "req-store-fail-001" {
					t.Fatalf("unexpected error payload: %+v", errResp.Error)
				}
			})
		}
	})
}

func TestObservabilityHandlerPurePlatformSuperAdminSystemScope(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := &stubObsStore{}
	svc := service.NewObservabilityService(store, service.ObservabilityOptions{
		IPPerMinute: 100,
		FPPerMinute: 100,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	sessions := &handlerTestSessionStore{
		users: map[string]*auth.AuthUser{
			auth.HashSessionToken("platform-super-tok"): {
				ID:       "usr_platform_super",
				Email:    "platform-ops@eduos.example.com",
				Role:     "admin",
				SchoolID: "",
			},
			auth.HashSessionToken("nosch-unauth-tok"): {
				ID:       "usr_nosch_unauth",
				Email:    "nobody@eduos.example.com",
				Role:     "admin",
				SchoolID: "",
			},
		},
	}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
	h := NewObservabilityHandler(svc, authenticator, true)
	h.SetSystemScopeAccess(false, []string{"platform-ops@eduos.example.com"}, nil)

	r := gin.New()
	r.Use(observability.RequestIDMiddleware())
	h.RegisterRoutes(r.Group("/api"))

	sysRes, _ := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "", Fingerprint: "fp_sys_preauth_001", Source: "frontend", ErrorType: "PreAuthError",
		Message: "login page crash", Route: "/login", ReleaseVersion: "rel_200", Role: "anonymous",
		EventID: "evt_sys_preauth", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	sysGroupID := sysRes.GroupID
	sch1Res, _ := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "sch_1", Fingerprint: "fp_sch1_tenant_001", Source: "backend", ErrorType: "TenantError",
		Message: "school 1 error", Route: "/api/classes", ReleaseVersion: "rel_200", Role: "teacher",
		RequestID: "req_sch1_tenant", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	sch1GroupID := sch1Res.GroupID

	// 1. Whitelisted school-less platform admin omitting scope defaults to scope=system -> 200 (only system group)
	reqDefault := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups", nil)
	reqDefault.Header.Set("Authorization", "Bearer platform-super-tok")
	wDefault := httptest.NewRecorder()
	r.ServeHTTP(wDefault, reqDefault)
	if wDefault.Code != http.StatusOK {
		t.Fatalf("expected 200 for whitelisted platform admin default scope, got %d body=%s", wDefault.Code, wDefault.Body.String())
	}
	var listResp struct {
		Groups               []repository.ObservabilityErrorGroup `json:"groups"`
		Total                int64                                `json:"total"`
		CanAccessSystemScope bool                                 `json:"canAccessSystemScope"`
	}
	if err := json.Unmarshal(wDefault.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if listResp.Total != 1 || !listResp.CanAccessSystemScope || len(listResp.Groups) != 1 || listResp.Groups[0].ID != sysGroupID {
		t.Fatalf("expected only system group %q, got %+v", sysGroupID, listResp)
	}

	// 2. Explicit scope=system -> 200
	reqSys := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?scope=system", nil)
	reqSys.Header.Set("Authorization", "Bearer platform-super-tok")
	wSys := httptest.NewRecorder()
	r.ServeHTTP(wSys, reqSys)
	if wSys.Code != http.StatusOK {
		t.Fatalf("expected 200 for platform admin scope=system, got %d body=%s", wSys.Code, wSys.Body.String())
	}

	// 2b. Explicit scope=all for school-less platform admin -> 200 with both system and school groups + hasBoundSchool=false
	reqAll := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?scope=all", nil)
	reqAll.Header.Set("Authorization", "Bearer platform-super-tok")
	wAll := httptest.NewRecorder()
	r.ServeHTTP(wAll, reqAll)
	if wAll.Code != http.StatusOK {
		t.Fatalf("expected 200 for platform admin scope=all, got %d body=%s", wAll.Code, wAll.Body.String())
	}
	var allResp struct {
		Groups         []repository.ObservabilityErrorGroup `json:"groups"`
		Total          int64                                `json:"total"`
		Scope          string                               `json:"scope"`
		HasBoundSchool bool                                 `json:"hasBoundSchool"`
	}
	if err := json.Unmarshal(wAll.Body.Bytes(), &allResp); err != nil {
		t.Fatalf("unmarshal scope=all response: %v", err)
	}
	if allResp.Total != 2 || len(allResp.Groups) != 2 || allResp.Scope != repository.ErrorScopeAll || allResp.HasBoundSchool {
		t.Fatalf("expected 2 cross-school+system groups with scope=all and hasBoundSchool=false, got %+v", allResp)
	}

	reqAllEvents := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?scope=all", nil)
	reqAllEvents.Header.Set("Authorization", "Bearer platform-super-tok")
	wAllEvents := httptest.NewRecorder()
	r.ServeHTTP(wAllEvents, reqAllEvents)
	if wAllEvents.Code != http.StatusOK {
		t.Fatalf("expected 200 for platform admin events scope=all, got %d body=%s", wAllEvents.Code, wAllEvents.Body.String())
	}
	var allEventsResp struct {
		Events         []repository.ObservabilityErrorEvent `json:"events"`
		Total          int64                                `json:"total"`
		Scope          string                               `json:"scope"`
		HasBoundSchool bool                                 `json:"hasBoundSchool"`
	}
	if err := json.Unmarshal(wAllEvents.Body.Bytes(), &allEventsResp); err != nil {
		t.Fatalf("unmarshal events scope=all response: %v", err)
	}
	if allEventsResp.Total != 2 || len(allEventsResp.Events) != 2 || allEventsResp.Scope != repository.ErrorScopeAll || allEventsResp.HasBoundSchool {
		t.Fatalf("expected 2 cross-school+system events with scope=all and hasBoundSchool=false, got %+v", allEventsResp)
	}

	// 3. Explicit scope=school for school-less platform admin -> 403 SCHOOL_SCOPE_REQUIRED
	reqSchool := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?scope=school", nil)
	reqSchool.Header.Set("Authorization", "Bearer platform-super-tok")
	wSchool := httptest.NewRecorder()
	r.ServeHTTP(wSchool, reqSchool)
	if wSchool.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for school-less platform admin requesting scope=school, got %d body=%s", wSchool.Code, wSchool.Body.String())
	}

	// 4. Platform admin can inspect & patch system group -> 200
	reqSysDetail := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups/"+sysGroupID, nil)
	reqSysDetail.Header.Set("Authorization", "Bearer platform-super-tok")
	wSysDetail := httptest.NewRecorder()
	r.ServeHTTP(wSysDetail, reqSysDetail)
	if wSysDetail.Code != http.StatusOK {
		t.Fatalf("expected 200 for platform admin system group detail, got %d body=%s", wSysDetail.Code, wSysDetail.Body.String())
	}

	reqSysPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+sysGroupID, strings.NewReader(`{"status":"resolved","resolvedInRelease":"rel_201"}`))
	reqSysPatch.Header.Set("Content-Type", "application/json")
	reqSysPatch.Header.Set("Authorization", "Bearer platform-super-tok")
	wSysPatch := httptest.NewRecorder()
	r.ServeHTTP(wSysPatch, reqSysPatch)
	if wSysPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 for platform admin PATCH system group, got %d body=%s", wSysPatch.Code, wSysPatch.Body.String())
	}

	// 5. Pure whitelisted platform super-admin can inspect and patch tenant school group -> 200
	reqTenantDetail := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups/"+sch1GroupID, nil)
	reqTenantDetail.Header.Set("Authorization", "Bearer platform-super-tok")
	wTenantDetail := httptest.NewRecorder()
	r.ServeHTTP(wTenantDetail, reqTenantDetail)
	if wTenantDetail.Code != http.StatusOK {
		t.Fatalf("expected 200 for whitelisted school-less platform admin accessing tenant group detail, got %d body=%s", wTenantDetail.Code, wTenantDetail.Body.String())
	}

	reqTenantPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/errors/groups/"+sch1GroupID, strings.NewReader(`{"status":"ignored"}`))
	reqTenantPatch.Header.Set("Content-Type", "application/json")
	reqTenantPatch.Header.Set("Authorization", "Bearer platform-super-tok")
	wTenantPatch := httptest.NewRecorder()
	r.ServeHTTP(wTenantPatch, reqTenantPatch)
	if wTenantPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 for whitelisted school-less platform admin patching tenant group, got %d body=%s", wTenantPatch.Code, wTenantPatch.Body.String())
	}

	// 6. Non-whitelisted school-less admin still receives 403
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?scope=system", nil)
	reqUnauth.Header.Set("Authorization", "Bearer nosch-unauth-tok")
	wUnauth := httptest.NewRecorder()
	r.ServeHTTP(wUnauth, reqUnauth)
	if wUnauth.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-whitelisted school-less admin, got %d body=%s", wUnauth.Code, wUnauth.Body.String())
	}
}

func TestObservabilityHandlerAnonymousTightenedRateLimitAndBatchQuota(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("anonymous oversized batch returns 429 TELEMETRY_RATE_LIMITED while authenticated user allows up to 20", func(t *testing.T) {
		store := &stubObsStore{}
		svc := service.NewObservabilityService(store, service.ObservabilityOptions{})
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

		sessions := &handlerTestSessionStore{
			users: map[string]*auth.AuthUser{
				auth.HashSessionToken("quota-teacher-tok"): {ID: "usr_q1", Role: "teacher", SchoolID: "sch_1"},
			},
		}
		authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
		h := NewObservabilityHandler(svc, authenticator, true)

		r := gin.New()
		_ = r.SetTrustedProxies([]string{"127.0.0.1", "::1"})
		r.Use(observability.RequestIDMiddleware())
		h.RegisterRoutes(r.Group("/api"))

		// 6-event batch exceeds default anonymous batch cap (5) -> 429 TELEMETRY_RATE_LIMITED
		batch6 := make([]service.ClientErrorPayload, 6)
		for i := range batch6 {
			batch6[i] = service.ClientErrorPayload{
				ErrorType: "TypeError",
				Message:   "anon large batch item " + string(rune('a'+i)),
				Route:     "/login",
			}
		}
		rawBatch6, _ := json.Marshal(map[string]any{"events": batch6})

		reqAnon := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewReader(rawBatch6))
		reqAnon.RemoteAddr = "127.0.0.1:41001"
		reqAnon.Header.Set("X-Forwarded-For", "198.51.100.80")
		reqAnon.Header.Set("Content-Type", "application/json")
		wAnon := httptest.NewRecorder()
		r.ServeHTTP(wAnon, reqAnon)
		if wAnon.Code != http.StatusTooManyRequests {
			t.Fatalf("expected 429 for oversized anonymous batch, got %d body=%s", wAnon.Code, wAnon.Body.String())
		}
		var errResp struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(wAnon.Body.Bytes(), &errResp); err != nil {
			t.Fatalf("unmarshal 429 response: %v", err)
		}
		if errResp.Error.Code != "TELEMETRY_RATE_LIMITED" {
			t.Fatalf("expected error code TELEMETRY_RATE_LIMITED, got %q", errResp.Error.Code)
		}

		// Same 6-event batch from authenticated teacher on the same NAT IP -> 202 Accepted
		reqAuth := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewReader(rawBatch6))
		reqAuth.RemoteAddr = "127.0.0.1:41002"
		reqAuth.Header.Set("X-Forwarded-For", "198.51.100.80")
		reqAuth.Header.Set("Content-Type", "application/json")
		reqAuth.Header.Set("Authorization", "Bearer quota-teacher-tok")
		wAuth := httptest.NewRecorder()
		r.ServeHTTP(wAuth, reqAuth)
		if wAuth.Code != http.StatusAccepted {
			t.Fatalf("expected 202 for authenticated user batch of 6, got %d body=%s", wAuth.Code, wAuth.Body.String())
		}
	})

	t.Run("anonymous high-frequency and cumulative event quota trigger 429 TELEMETRY_RATE_LIMITED without hurting NAT authenticated users", func(t *testing.T) {
		store := &stubObsStore{}
		svc := service.NewObservabilityService(store, service.ObservabilityOptions{})
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

		sessions := &handlerTestSessionStore{
			users: map[string]*auth.AuthUser{
				auth.HashSessionToken("nat-student-tok"): {ID: "usr_nat_s1", Role: "student", SchoolID: "sch_campus"},
			},
		}
		authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
		h := NewObservabilityHandler(svc, authenticator, true)

		r := gin.New()
		_ = r.SetTrustedProxies([]string{"127.0.0.1", "::1"})
		r.Use(observability.RequestIDMiddleware())
		h.RegisterRoutes(r.Group("/api"))

		// 1. Cumulative event quota on default config (30 events/min, 5 events/batch -> 6 batches OK, 7th hits 429)
		batch5 := make([]service.ClientErrorPayload, 5)
		for i := range batch5 {
			batch5[i] = service.ClientErrorPayload{
				ErrorType: "RenderError",
				Message:   "burst item " + string(rune('a'+i)),
				Route:     "/login",
			}
		}
		rawBatch5, _ := json.Marshal(map[string]any{"events": batch5})
		for i := range 6 {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewReader(rawBatch5))
			req.RemoteAddr = "127.0.0.1:42001"
			req.Header.Set("X-Forwarded-For", "198.51.100.81")
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != http.StatusAccepted {
				t.Fatalf("anonymous batch %d expected 202, got %d body=%s", i, w.Code, w.Body.String())
			}
		}
		reqOverQuota := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewReader(rawBatch5))
		reqOverQuota.RemoteAddr = "127.0.0.1:42002"
		reqOverQuota.Header.Set("X-Forwarded-For", "198.51.100.81")
		reqOverQuota.Header.Set("Content-Type", "application/json")
		wOverQuota := httptest.NewRecorder()
		r.ServeHTTP(wOverQuota, reqOverQuota)
		if wOverQuota.Code != http.StatusTooManyRequests || !strings.Contains(wOverQuota.Body.String(), "TELEMETRY_RATE_LIMITED") {
			t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED on 7th anonymous 5-event batch, got %d body=%s", wOverQuota.Code, wOverQuota.Body.String())
		}

		// 2. High-frequency single-event anonymous requests exceed tightened default IP limit (20 req/min) on 21st request
		for i := range 20 {
			body := `{"events":[{"errorType":"FreqError","message":"single error ` + string(rune('a'+(i%26))) + `"}]}`
			req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(body))
			req.RemoteAddr = "127.0.0.1:42003"
			req.Header.Set("X-Forwarded-For", "198.51.100.82")
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if w.Code != http.StatusAccepted {
				t.Fatalf("anonymous single req %d expected 202, got %d body=%s", i, w.Code, w.Body.String())
			}
		}
		req21 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"events":[{"errorType":"FreqError","message":"req 21"}]}`))
		req21.RemoteAddr = "127.0.0.1:42004"
		req21.Header.Set("X-Forwarded-For", "198.51.100.82")
		req21.Header.Set("Content-Type", "application/json")
		w21 := httptest.NewRecorder()
		r.ServeHTTP(w21, req21)
		if w21.Code != http.StatusTooManyRequests || !strings.Contains(w21.Body.String(), "TELEMETRY_RATE_LIMITED") {
			t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED on 21st anonymous request, got %d body=%s", w21.Code, w21.Body.String())
		}

		// 3. Authenticated user behind the exact same exhausted NAT IP still succeeds (campus NAT friendly)
		reqNATAuth := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"events":[{"errorType":"RenderError","message":"student behind nat"}]}`))
		reqNATAuth.RemoteAddr = "127.0.0.1:42005"
		reqNATAuth.Header.Set("X-Forwarded-For", "198.51.100.82")
		reqNATAuth.Header.Set("Content-Type", "application/json")
		reqNATAuth.Header.Set("Authorization", "Bearer nat-student-tok")
		wNATAuth := httptest.NewRecorder()
		r.ServeHTTP(wNATAuth, reqNATAuth)
		if wNATAuth.Code != http.StatusAccepted {
			t.Fatalf("expected 202 for authenticated user behind exhausted anonymous NAT IP, got %d body=%s", wNATAuth.Code, wNATAuth.Body.String())
		}
	})

	t.Run("empty ClientIP falls back to unknown-ip rate limit key", func(t *testing.T) {
		store := &stubObsStore{}
		svc := service.NewObservabilityService(store, service.ObservabilityOptions{
			IPPerMinute: 1,
			FPPerMinute: 10,
		})
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

		authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &handlerTestSessionStore{users: map[string]*auth.AuthUser{}})
		h := NewObservabilityHandler(svc, authenticator, false)
		r := gin.New()
		r.Use(observability.RequestIDMiddleware())
		h.RegisterRoutes(r.Group("/api"))

		// First request with empty RemoteAddr (ClientIP() == "") succeeds
		req1 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"errorType":"EmptyIPErr","message":"first"}`))
		req1.RemoteAddr = ""
		req1.Header.Set("Content-Type", "application/json")
		w1 := httptest.NewRecorder()
		r.ServeHTTP(w1, req1)
		if w1.Code != http.StatusAccepted {
			t.Fatalf("expected 202 on first empty-IP request, got %d body=%s", w1.Code, w1.Body.String())
		}

		// Second request with empty RemoteAddr must hit IP rate limit via "unknown-ip" fallback
		req2 := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", strings.NewReader(`{"errorType":"EmptyIPErr","message":"second"}`))
		req2.RemoteAddr = ""
		req2.Header.Set("Content-Type", "application/json")
		w2 := httptest.NewRecorder()
		r.ServeHTTP(w2, req2)
		if w2.Code != http.StatusTooManyRequests || !strings.Contains(w2.Body.String(), "TELEMETRY_RATE_LIMITED") {
			t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED on second empty-IP request, got %d body=%s", w2.Code, w2.Body.String())
		}
	})
}

