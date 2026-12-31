package router

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestRouterObservabilityContractSmoke_Postgres(t *testing.T) {
	env := setupPhase2AEnvWithConfig(t, func(cfg *config.Config) {
		cfg.ObsSystemAdminEmails = []string{"obs-router-admin@school.edu"}
		cfg.ObsSystemAdminUserIDs = []string{"usr_obs_r_admin"}
	})
	ctx := context.Background()

	authRepo := repository.NewAuthRepository(env.pool)
	schoolID, err := authRepo.EnsureDefaultSchool(ctx)
	if err != nil {
		t.Fatalf("EnsureDefaultSchool failed: %v", err)
	}

	seedAndLogin := func(id, email, role, displayName string) string {
		t.Helper()
		cred, err := auth.HashPassword("ObsContractPass123!")
		if err != nil {
			t.Fatalf("HashPassword: %v", err)
		}
		u := auth.AuthUser{
			ID:              id,
			SchoolID:        schoolID,
			Email:           email,
			DisplayName:     displayName,
			DisplayNameEn:   displayName,
			Role:            role,
			PreferredLocale: "zh-CN",
		}
		if err := authRepo.CreateUserWithCredentials(ctx, u, "prf_"+id, cred); err != nil {
			t.Fatalf("CreateUserWithCredentials(%s): %v", email, err)
		}
		body, _ := json.Marshal(map[string]string{
			"email":    email,
			"password": "ObsContractPass123!",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		env.engine.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("login %s failed (%d): %s", email, w.Code, w.Body.String())
		}
		var resp struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || resp.Token == "" {
			t.Fatalf("decode login token for %s failed: err=%v body=%s", email, err, w.Body.String())
		}
		return resp.Token
	}

	teacherTok := seedAndLogin("usr_obs_r_teacher", "obs-router-teacher@school.edu", "teacher", "Router Teacher")
	studentTok := seedAndLogin("usr_obs_r_student", "obs-router-student@school.edu", "student", "Router Student")
	adminTok := seedAndLogin("usr_obs_r_admin", "obs-router-admin@school.edu", "admin", "Router Admin")

	doPostTelemetry := func(token, forwardedIP string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/telemetry/client-errors", bytes.NewReader(raw))
		req.RemoteAddr = "127.0.0.1:50000"
		req.Header.Set("Content-Type", "application/json")
		if forwardedIP != "" {
			req.Header.Set("X-Forwarded-For", forwardedIP)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		env.engine.ServeHTTP(w, req)
		return w
	}

	sharedCampusIP := "203.0.113.88"

	// 1. Dynamic route + ISO8601 + IPv4 + short numbers from two users behind the same campus NAT IP
	//    must converge into a single error group with occurrenceCount == 2 and both roles recorded.
	w1 := doPostTelemetry(teacherTok, sharedCampusIP, map[string]any{
		"events": []map[string]any{
			{
				"eventId":        "evt_router_dyn_1",
				"errorType":      "TypeError",
				"message":        "Failed at 2026-12-26T10:11:12.345Z from 10.0.1.5 on assignment_k9x2m8p1q step 2",
				"stack":          "TypeError: fail\n    at AssignmentView (https://eduos.example.com/assets/AssignmentView-a1b2c3d4.js:44:12)",
				"route":          "/teacher/assignments/550e8400-e29b-41d4-a716-446655440000/items/12?tab=overview&page=1",
				"releaseVersion": "v2026.12.26",
			},
		},
	})
	if w1.Code != http.StatusAccepted {
		t.Fatalf("teacher dynamic telemetry expected 202, got %d body=%s", w1.Code, w1.Body.String())
	}

	w2 := doPostTelemetry(studentTok, sharedCampusIP, map[string]any{
		"events": []map[string]any{
			{
				"eventId":        "evt_router_dyn_2",
				"errorType":      "TypeError",
				"message":        "Failed at 2026-12-27T01:02:03Z from 192.168.10.22 on submission_8z7y6x5w4 step 9",
				"stack":          "TypeError: fail\n    at AssignmentView (https://eduos.example.com/assets/AssignmentView-99887766.js:58:9)",
				"route":          "/teacher/assignments/11111111-2222-3333-4444-555555555555/items/99?tab=submissions&page=4",
				"releaseVersion": "v2026.12.26",
			},
		},
	})
	if w2.Code != http.StatusAccepted {
		t.Fatalf("student dynamic telemetry expected 202, got %d body=%s", w2.Code, w2.Body.String())
	}

	// 2. Same route + same generic message with a different stack top frame must create a distinct group.
	w3 := doPostTelemetry(teacherTok, sharedCampusIP, map[string]any{
		"events": []map[string]any{
			{
				"eventId":        "evt_router_frame_b",
				"errorType":      "TypeError",
				"message":        "Failed at 2026-12-26T10:11:12.345Z from 10.0.1.5 on assignment_k9x2m8p1q step 2",
				"stack":          "TypeError: fail\n    at RubricEditor (https://eduos.example.com/assets/RubricEditor-a1b2c3d4.js:18:5)",
				"route":          "/teacher/assignments/550e8400-e29b-41d4-a716-446655440000/items/12?tab=rubric",
				"releaseVersion": "v2026.12.26",
			},
		},
	})
	if w3.Code != http.StatusAccepted {
		t.Fatalf("distinct stack frame telemetry expected 202, got %d body=%s", w3.Code, w3.Body.String())
	}

	// 3. Admin queries /groups with route ILIKE & role filter and /events with route ILIKE
	reqGroups := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups?route=assignments&role=teacher", nil)
	reqGroups.Header.Set("Authorization", "Bearer "+adminTok)
	wGroups := httptest.NewRecorder()
	env.engine.ServeHTTP(wGroups, reqGroups)
	if wGroups.Code != http.StatusOK {
		t.Fatalf("GET /groups failed (%d): %s", wGroups.Code, wGroups.Body.String())
	}
	var groupsResp struct {
		Groups []repository.ObservabilityErrorGroup `json:"groups"`
		Total  int64                                `json:"total"`
	}
	if err := json.Unmarshal(wGroups.Body.Bytes(), &groupsResp); err != nil {
		t.Fatalf("unmarshal /groups: %v", err)
	}
	if groupsResp.Total != 2 || len(groupsResp.Groups) != 2 {
		t.Fatalf("expected exactly 2 groups (1 converged AssignmentView + 1 separate RubricEditor), got total=%d groups=%+v", groupsResp.Total, groupsResp.Groups)
	}

	var convergedGroup *repository.ObservabilityErrorGroup
	for i := range groupsResp.Groups {
		if strings.Contains(groupsResp.Groups[i].SampleStack, "AssignmentView") {
			convergedGroup = &groupsResp.Groups[i]
		}
	}
	if convergedGroup == nil {
		t.Fatalf("expected converged AssignmentView group in %+v", groupsResp.Groups)
	}
	if convergedGroup.OccurrenceCount != 2 {
		t.Fatalf("expected converged occurrenceCount=2, got %d", convergedGroup.OccurrenceCount)
	}
	if !slices.Contains(convergedGroup.AffectedRoles, "teacher") || !slices.Contains(convergedGroup.AffectedRoles, "student") {
		t.Fatalf("expected both teacher and student in affectedRoles, got %+v", convergedGroup.AffectedRoles)
	}

	reqEvents := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/events?route=assignments", nil)
	reqEvents.Header.Set("Authorization", "Bearer "+adminTok)
	wEvents := httptest.NewRecorder()
	env.engine.ServeHTTP(wEvents, reqEvents)
	if wEvents.Code != http.StatusOK {
		t.Fatalf("GET /events failed (%d): %s", wEvents.Code, wEvents.Body.String())
	}
	var eventsResp struct {
		Events []repository.ObservabilityErrorEvent `json:"events"`
		Total  int64                                `json:"total"`
	}
	if err := json.Unmarshal(wEvents.Body.Bytes(), &eventsResp); err != nil {
		t.Fatalf("unmarshal /events: %v", err)
	}
	if eventsResp.Total != 3 || len(eventsResp.Events) != 3 {
		t.Fatalf("expected 3 persisted events, got total=%d len=%d", eventsResp.Total, len(eventsResp.Events))
	}

	// 4. Inject Step-2 failure on observability_error_events INSERT -> endpoint must return 5xx (not 202)
	//    and transaction rollback must keep convergedGroup.OccurrenceCount == 2.
	if _, err := env.pool.Exec(ctx, `
		CREATE OR REPLACE FUNCTION fail_router_smoke_event() RETURNS trigger AS $$
		BEGIN
			IF NEW.event_id = 'evt_router_fail_step2' THEN
				RAISE EXCEPTION 'simulated step2 insert error';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;

		CREATE TRIGGER trg_fail_router_smoke_event
		BEFORE INSERT ON observability_error_events
		FOR EACH ROW EXECUTE FUNCTION fail_router_smoke_event();
	`); err != nil {
		t.Fatalf("install step-2 failure trigger: %v", err)
	}

	wFail := doPostTelemetry(teacherTok, sharedCampusIP, map[string]any{
		"events": []map[string]any{
			{
				"eventId":        "evt_router_ok_before_fail",
				"errorType":      "TypeError",
				"message":        "Failed at 2026-12-26T10:11:12.345Z from 10.0.1.5 on assignment_k9x2m8p1q step 2",
				"stack":          "TypeError: fail\n    at AssignmentView (https://eduos.example.com/assets/AssignmentView-a1b2c3d4.js:44:12)",
				"route":          "/teacher/assignments/550e8400-e29b-41d4-a716-446655440000/items/12",
				"releaseVersion": "v2026.12.26",
			},
			{
				"eventId":        "evt_router_fail_step2",
				"errorType":      "RangeError",
				"message":        "triggers step 2 rollback",
				"route":          "/teacher/assignments/99",
				"releaseVersion": "v2026.12.26",
			},
		},
	})
	if wFail.Code < http.StatusInternalServerError {
		t.Fatalf("expected 5xx on Step-2 DB failure (never 202), got %d body=%s", wFail.Code, wFail.Body.String())
	}

	// Re-fetch converged group and verify occurrenceCount remained 2 (atomic rollback)
	reqDetail := httptest.NewRequest(http.MethodGet, "/api/v1/observability/errors/groups/"+convergedGroup.ID, nil)
	reqDetail.Header.Set("Authorization", "Bearer "+adminTok)
	wDetail := httptest.NewRecorder()
	env.engine.ServeHTTP(wDetail, reqDetail)
	if wDetail.Code != http.StatusOK {
		t.Fatalf("GET /groups/%s failed (%d): %s", convergedGroup.ID, wDetail.Code, wDetail.Body.String())
	}
	var detailResp struct {
		Group repository.ObservabilityErrorGroup `json:"group"`
	}
	if err := json.Unmarshal(wDetail.Body.Bytes(), &detailResp); err != nil {
		t.Fatalf("unmarshal detail: %v", err)
	}
	if detailResp.Group.OccurrenceCount != 2 {
		t.Fatalf("expected occurrenceCount=2 after failed batch rollback, got %d", detailResp.Group.OccurrenceCount)
	}
}
