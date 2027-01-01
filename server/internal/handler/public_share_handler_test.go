package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type stubPublicShareStore struct {
	mu        sync.Mutex
	links     []repository.PublicShareLink
	meta      map[string]*repository.PublicShareResourceMeta
	listCalls int
}

func (s *stubPublicShareStore) CreateShareLink(_ context.Context, link repository.PublicShareLink) (*repository.PublicShareLink, error) {
	return &link, nil
}
func (s *stubPublicShareStore) FindByToken(_ context.Context, _ string) (*repository.PublicShareLink, error) {
	return nil, nil
}
func (s *stubPublicShareStore) FindByID(_ context.Context, _ string) (*repository.PublicShareLink, error) {
	return nil, nil
}
func (s *stubPublicShareStore) ListShareLinks(_ context.Context, schoolID, resourceType, resourceID, creatorID string, includeRevoked bool) ([]repository.PublicShareLink, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.listCalls++
	out := make([]repository.PublicShareLink, 0)
	for _, l := range s.links {
		if l.SchoolID != schoolID {
			continue
		}
		if resourceType != "" && l.ResourceType != resourceType {
			continue
		}
		if resourceID != "" && l.ResourceID != resourceID {
			continue
		}
		if creatorID != "" && l.CreatedBy != creatorID {
			continue
		}
		if !includeRevoked && l.RevokedAt != nil {
			continue
		}
		out = append(out, l)
	}
	return out, nil
}
func (s *stubPublicShareStore) RevokeShareLink(_ context.Context, _ string, _ time.Time) error {
	return nil
}
func (s *stubPublicShareStore) LoadResourceMeta(_ context.Context, resourceType, resourceID string) (*repository.PublicShareResourceMeta, error) {
	return s.meta[resourceType+":"+resourceID], nil
}
func (s *stubPublicShareStore) LoadSchoolAndClassNames(_ context.Context, _ string, _ *string) (string, string, error) {
	return "三元实验中学", "八年级(1)班", nil
}
func (s *stubPublicShareStore) LoadPublicAnnouncement(_ context.Context, _ string) (*repository.PublicShareAnnouncementPayload, int, error) {
	return nil, 0, nil
}
func (s *stubPublicShareStore) LoadPublicAssignment(_ context.Context, _ string) (*repository.PublicShareAssignmentPayload, error) {
	return nil, nil
}
func (s *stubPublicShareStore) LoadPublicWeeklyReport(_ context.Context, _ string) (*repository.PublicShareWeeklyReportPayload, error) {
	return nil, nil
}
func (s *stubPublicShareStore) UpsertPublicAnnouncementReceipt(_ context.Context, _, _, _, _, _, _, _ string, _ time.Time) (string, bool, error) {
	return "", false, nil
}

type stubShareClassChecker struct {
	ownsMap    map[string]bool
	teachesMap map[string]bool
}

func (c stubShareClassChecker) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	return c.ownsMap[user.ID+":"+classID], nil
}
func (c stubShareClassChecker) IsTeacherOfStudent(_ context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	return c.teachesMap[user.ID+":"+studentID], nil
}

type stubShareParentChecker struct {
	linkedMap map[string]bool
}

func (c stubShareParentChecker) IsParentLinkedToStudent(_ context.Context, parentUserID, studentUserID string) (bool, error) {
	return c.linkedMap[parentUserID+":"+studentUserID], nil
}

type stubShareSessionResolver struct {
	users map[string]*auth.AuthUser
}

func (r *stubShareSessionResolver) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	return r.users[token], nil
}

func TestPublicShareHandler_ListShareLinksAuthAndValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	clsA := "cls_a"
	clsB := "cls_b"
	expires := time.Now().UTC().Add(7 * 24 * time.Hour)

	store := &stubPublicShareStore{
		links: []repository.PublicShareLink{
			{
				ID:           "shl_ann_a",
				Token:        "tok_ann_a",
				ResourceType: repository.ShareResourceAnnouncement,
				ResourceID:   "ann_a",
				SchoolID:     "sch_1",
				ClassID:      &clsA,
				CreatedBy:    "usr_teacher_a",
				ExpiresAt:    expires,
			},
			{
				ID:           "shl_ann_b",
				Token:        "tok_ann_b",
				ResourceType: repository.ShareResourceAnnouncement,
				ResourceID:   "ann_b",
				SchoolID:     "sch_1",
				ClassID:      &clsB,
				CreatedBy:    "usr_teacher_b",
				ExpiresAt:    expires,
			},
			{
				ID:           "shl_pwr_a",
				Token:        "tok_pwr_a",
				ResourceType: repository.ShareResourceWeeklyReport,
				ResourceID:   "pwr_a",
				SchoolID:     "sch_1",
				CreatedBy:    "usr_parent_a",
				ExpiresAt:    expires,
			},
			{
				ID:           "shl_pwr_b",
				Token:        "tok_pwr_b",
				ResourceType: repository.ShareResourceWeeklyReport,
				ResourceID:   "pwr_b",
				SchoolID:     "sch_1",
				CreatedBy:    "usr_parent_b",
				ExpiresAt:    expires,
			},
		},
		meta: map[string]*repository.PublicShareResourceMeta{
			"announcement:ann_a": {
				ResourceType: repository.ShareResourceAnnouncement,
				ResourceID:   "ann_a",
				SchoolID:     "sch_1",
				ClassID:      &clsA,
			},
			"announcement:ann_b": {
				ResourceType: repository.ShareResourceAnnouncement,
				ResourceID:   "ann_b",
				SchoolID:     "sch_1",
				ClassID:      &clsB,
			},
			"weekly_report:pwr_a": {
				ResourceType:  repository.ShareResourceWeeklyReport,
				ResourceID:    "pwr_a",
				SchoolID:      "sch_1",
				StudentUserID: "usr_stu_a",
				ParentUserID:  "usr_parent_a",
			},
			"weekly_report:pwr_b": {
				ResourceType:  repository.ShareResourceWeeklyReport,
				ResourceID:    "pwr_b",
				SchoolID:      "sch_1",
				StudentUserID: "usr_stu_b",
				ParentUserID:  "usr_parent_b",
			},
		},
	}

	svc := service.NewPublicShareService(
		store,
		stubShareClassChecker{
			ownsMap: map[string]bool{
				"usr_teacher_a:cls_a": true,
				"usr_teacher_b:cls_b": true,
			},
			teachesMap: map[string]bool{
				"usr_teacher_a:usr_stu_a": true,
			},
		},
		stubShareParentChecker{
			linkedMap: map[string]bool{
				"usr_parent_a:usr_stu_a": true,
				"usr_parent_b:usr_stu_b": true,
			},
		},
	)
	resolver := &stubShareSessionResolver{
		users: map[string]*auth.AuthUser{
			"tok-teacher-a": {ID: "usr_teacher_a", Role: "teacher", SchoolID: "sch_1"},
			"tok-parent-a":  {ID: "usr_parent_a", Role: "parent", SchoolID: "sch_1"},
			"tok-admin":     {ID: "usr_admin", Role: "admin", SchoolID: "sch_1"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", resolver)
	h := NewPublicShareHandler(svc, authenticator, false)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	doGet := func(path, token string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		engine.ServeHTTP(rec, req)
		return rec
	}

	// 1. Omitting resourceType with resourceId -> 400 and never hits store
	for _, tc := range []struct {
		token string
		path  string
	}{
		{"tok-teacher-a", "/api/share-links?resourceId=ann_b"},
		{"tok-parent-a", "/api/share-links?resourceId=pwr_b"},
		{"tok-admin", "/api/share-links?resourceId=ann_b"},
	} {
		rec := doGet(tc.path, tc.token)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("GET %s (%s): expected 400, got %d body=%s", tc.path, tc.token, rec.Code, rec.Body.String())
		}
	}

	// 2. Invalid resourceType (with or without resourceId) -> 400 INVALID_RESOURCE_TYPE and never hits store
	for _, path := range []string{
		"/api/share-links?resourceType=invalid&resourceId=ann_b",
		"/api/share-links?resourceType=invalid",
	} {
		rec := doGet(path, "tok-teacher-a")
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("GET %s: expected 400, got %d body=%s", path, rec.Code, rec.Body.String())
		}
		var errResp struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
			t.Fatalf("failed to decode error JSON: %v", err)
		}
		if errResp.Error.Code != "INVALID_RESOURCE_TYPE" {
			t.Fatalf("GET %s: expected INVALID_RESOURCE_TYPE, got %q", path, errResp.Error.Code)
		}
	}
	if store.listCalls != 0 {
		t.Fatalf("expected invalid query params to be rejected before hitting store, got %d listCalls", store.listCalls)
	}

	// 3. Cross-class teacher & cross-child parent paired queries -> 403 FORBIDDEN
	rec := doGet("/api/share-links?resourceType=announcement&resourceId=ann_b", "tok-teacher-a")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-class teacher, got %d body=%s", rec.Code, rec.Body.String())
	}
	rec = doGet("/api/share-links?resourceType=weekly_report&resourceId=pwr_b", "tok-parent-a")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-child parent, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 4. Unfiltered non-admin query -> only own links
	rec = doGet("/api/share-links", "tok-teacher-a")
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for teacher own links, got %d body=%s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		ShareLinks []service.ShareLinkDTO `json:"shareLinks"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("failed to decode shareLinks JSON: %v", err)
	}
	if len(listResp.ShareLinks) != 1 || listResp.ShareLinks[0].ID != "shl_ann_a" {
		t.Fatalf("expected only teacherA's link shl_ann_a, got %+v", listResp.ShareLinks)
	}

	// 5. Authorized paired queries -> 200 OK
	rec = doGet("/api/share-links?resourceType=announcement&resourceId=ann_a", "tok-teacher-a")
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized teacher paired query, got %d body=%s", rec.Code, rec.Body.String())
	}
	rec = doGet("/api/share-links?resourceType=weekly_report&resourceId=pwr_a", "tok-parent-a")
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized parent paired query, got %d body=%s", rec.Code, rec.Body.String())
	}
}
