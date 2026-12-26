package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubSearchStore struct {
	calls      int
	lastUser   *auth.AuthUser
	lastParams repository.SearchParams
	fn         func(ctx context.Context, user *auth.AuthUser, params repository.SearchParams) (*repository.SearchResponse, error)
}

func (s *stubSearchStore) Search(
	ctx context.Context,
	user *auth.AuthUser,
	params repository.SearchParams,
) (*repository.SearchResponse, error) {
	s.calls++
	s.lastUser = user
	s.lastParams = params
	if s.fn != nil {
		return s.fn(ctx, user, params)
	}
	return &repository.SearchResponse{
		Query:  params.Query,
		Limit:  params.Limit,
		Total:  0,
		Groups: []repository.SearchResultGroup{},
		Items:  []repository.SearchResultItem{},
	}, nil
}

type stubSearchSessionResolver struct {
	users map[string]*auth.AuthUser
}

func (r *stubSearchSessionResolver) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	return r.users[token], nil
}

func TestSearchHandlerAuthValidationAndRoleTenantIsolation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	store := &stubSearchStore{
		fn: func(_ context.Context, user *auth.AuthUser, params repository.SearchParams) (*repository.SearchResponse, error) {
			// 模拟不同学校与角色返回各自隔离的数据
			if user.SchoolID != "sch_alpha" {
				return &repository.SearchResponse{
					Query:  params.Query,
					Limit:  params.Limit,
					Total:  0,
					Groups: []repository.SearchResultGroup{},
					Items:  []repository.SearchResultItem{},
				}, nil
			}
			switch user.Role {
			case "teacher":
				item := repository.SearchResultItem{
					EntityType: repository.SearchEntityAssignment,
					ID:         "asg_01",
					Title:      "一次函数测验",
					Subtitle:   "初二(1)班",
					TargetTab:  "grading",
					ClassID:    "cls_mid_8a",
				}
				return &repository.SearchResponse{
					Query: params.Query,
					Limit: params.Limit,
					Total: 1,
					Groups: []repository.SearchResultGroup{
						{EntityType: repository.SearchEntityAssignment, Items: []repository.SearchResultItem{item}},
					},
					Items: []repository.SearchResultItem{item},
				}, nil
			case "student":
				item := repository.SearchResultItem{
					EntityType: repository.SearchEntityMistake,
					ID:         "mst_01",
					Title:      "一次函数斜率判断",
					Subtitle:   "数学",
					TargetTab:  "mistakes",
				}
				return &repository.SearchResponse{
					Query: params.Query,
					Limit: params.Limit,
					Total: 1,
					Groups: []repository.SearchResultGroup{
						{EntityType: repository.SearchEntityMistake, Items: []repository.SearchResultItem{item}},
					},
					Items: []repository.SearchResultItem{item},
				}, nil
			case "parent":
				item := repository.SearchResultItem{
					EntityType:     repository.SearchEntityAnnouncement,
					ID:             "ann_01",
					Title:          "期中家长会通知",
					Subtitle:       "important",
					TargetTab:      "attendance",
					ChildStudentID: "usr_student_1",
				}
				return &repository.SearchResponse{
					Query: params.Query,
					Limit: params.Limit,
					Total: 1,
					Groups: []repository.SearchResultGroup{
						{EntityType: repository.SearchEntityAnnouncement, Items: []repository.SearchResultItem{item}},
					},
					Items: []repository.SearchResultItem{item},
				}, nil
			default:
				return &repository.SearchResponse{
					Query:  params.Query,
					Limit:  params.Limit,
					Total:  0,
					Groups: []repository.SearchResultGroup{},
					Items:  []repository.SearchResultItem{},
				}, nil
			}
		},
	}

	resolver := &stubSearchSessionResolver{
		users: map[string]*auth.AuthUser{
			"tok-teacher-a": {ID: "usr_teacher_1", Role: "teacher", SchoolID: "sch_alpha"},
			"tok-teacher-b": {ID: "usr_teacher_2", Role: "teacher", SchoolID: "sch_beta"},
			"tok-student-a": {ID: "usr_student_1", Role: "student", SchoolID: "sch_alpha"},
			"tok-parent-a":  {ID: "usr_parent_1", Role: "parent", SchoolID: "sch_alpha"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", resolver)
	h := NewSearchHandler(store, authenticator, false)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	t.Run("unauthenticated request returns 401", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=函数", nil)
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", rec.Code)
		}
	})

	t.Run("empty or whitespace query returns empty groups without calling store", func(t *testing.T) {
		callsBefore := store.calls
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=%20%20&limit=99", nil)
		req.Header.Set("Authorization", "Bearer tok-teacher-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
		}
		if store.calls != callsBefore {
			t.Fatalf("expected store not to be called for blank query, calls=%d", store.calls)
		}
		var payload repository.SearchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if payload.Total != 0 || len(payload.Groups) != 0 || payload.Limit != repository.MaxSearchLimit {
			t.Fatalf("unexpected empty payload: %+v", payload)
		}
	})

	t.Run("overly long query returns 400", func(t *testing.T) {
		longQuery := strings.Repeat("数", repository.MaxSearchQueryLength+1)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q="+longQuery, nil)
		req.Header.Set("Authorization", "Bearer tok-teacher-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for overly long query, got %d", rec.Code)
		}
	})

	t.Run("invalid entity type filter returns 400", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=数学&types=assignment,unknown_entity", nil)
		req.Header.Set("Authorization", "Bearer tok-teacher-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for unsupported types, got %d", rec.Code)
		}
	})

	t.Run("teacher receives grouped results with clamped limit and valid types", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=%20一次函数%20&limit=999&types=assignment,textbook", nil)
		req.Header.Set("Authorization", "Bearer tok-teacher-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
		}
		if store.lastParams.Query != "一次函数" {
			t.Fatalf("expected trimmed query '一次函数', got %q", store.lastParams.Query)
		}
		if store.lastParams.Limit != repository.MaxSearchLimit {
			t.Fatalf("expected clamped limit %d, got %d", repository.MaxSearchLimit, store.lastParams.Limit)
		}
		if store.lastUser == nil || store.lastUser.SchoolID != "sch_alpha" || store.lastUser.Role != "teacher" {
			t.Fatalf("unexpected user context passed to store: %+v", store.lastUser)
		}
		var payload repository.SearchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("unmarshal teacher response: %v", err)
		}
		if payload.Total != 1 || len(payload.Groups) != 1 || payload.Groups[0].EntityType != repository.SearchEntityAssignment {
			t.Fatalf("unexpected teacher grouped response: %+v", payload)
		}
	})

	t.Run("different school tenant is isolated", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=一次函数", nil)
		req.Header.Set("Authorization", "Bearer tok-teacher-b")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if store.lastUser == nil || store.lastUser.SchoolID != "sch_beta" {
			t.Fatalf("expected sch_beta user context, got %+v", store.lastUser)
		}
		var payload repository.SearchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("unmarshal tenant response: %v", err)
		}
		if payload.Total != 0 || len(payload.Groups) != 0 {
			t.Fatalf("expected 0 results for isolated tenant, got %+v", payload)
		}
	})

	t.Run("student and parent receive role-specific target tabs", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=一次函数", nil)
		req.Header.Set("Authorization", "Bearer tok-student-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for student, got %d", rec.Code)
		}
		var stuPayload repository.SearchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &stuPayload); err != nil {
			t.Fatalf("unmarshal student response: %v", err)
		}
		if stuPayload.Total != 1 || stuPayload.Items[0].TargetTab != "mistakes" {
			t.Fatalf("expected student mistake result, got %+v", stuPayload)
		}

		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, "/api/search?q=家长会", nil)
		req.Header.Set("Authorization", "Bearer tok-parent-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for parent, got %d", rec.Code)
		}
		var parentPayload repository.SearchResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &parentPayload); err != nil {
			t.Fatalf("unmarshal parent response: %v", err)
		}
		if parentPayload.Total != 1 || parentPayload.Items[0].TargetTab != "attendance" || parentPayload.Items[0].ChildStudentID != "usr_student_1" {
			t.Fatalf("expected parent announcement result, got %+v", parentPayload)
		}
		if store.lastParams.StudentID != "" {
			t.Fatalf("expected empty StudentID when omitted, got %q", store.lastParams.StudentID)
		}
	})

	t.Run("forwards trimmed studentId query parameter to store for parent child scoping", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/search?q=家长会&studentId=%20usr_student_1%20", nil)
		req.Header.Set("Authorization", "Bearer tok-parent-a")
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for parent with studentId, got %d body=%s", rec.Code, rec.Body.String())
		}
		if store.lastParams.StudentID != "usr_student_1" {
			t.Fatalf("expected trimmed StudentID 'usr_student_1', got %q", store.lastParams.StudentID)
		}
	})
}
