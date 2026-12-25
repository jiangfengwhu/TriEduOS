package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type memAIMeteringStore struct {
	mu       sync.Mutex
	events   []ai.UsageEvent
	policies map[string]*repository.AIQuotaPolicy // key: schoolID + ":" + role
}

func newMemAIMeteringStore() *memAIMeteringStore {
	return &memAIMeteringStore{
		policies: make(map[string]*repository.AIQuotaPolicy),
	}
}

func (m *memAIMeteringStore) RecordUsageEvent(_ context.Context, ev ai.UsageEvent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.events = append(m.events, ev)
	return nil
}

func (m *memAIMeteringStore) QueryUsageReport(_ context.Context, filter repository.AIUsageFilter) (*repository.AIUsageReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	rep := &repository.AIUsageReport{
		ByEndpoint:  []repository.AIUsageEndpointBreakdown{},
		ByModel:     []repository.AIUsageModelBreakdown{},
		ByRole:      []repository.AIUsageRoleBreakdown{},
		ByKeySource: []repository.AIUsageKeySourceBreakdown{},
		DailyTrend:  []repository.AIUsageDailyPoint{},
	}
	for _, ev := range m.events {
		if filter.SchoolID != "" && ev.SchoolID != filter.SchoolID {
			continue
		}
		if filter.Role != "" && ev.Role != filter.Role {
			continue
		}
		rep.Summary.TotalRequests++
		rep.Summary.TotalTokens += int64(ev.TotalTokens)
		if ev.KeySource == ai.KeySourceBYOK {
			rep.Summary.BYOKTokens += int64(ev.TotalTokens)
		} else if ev.KeySource == ai.KeySourcePlatform {
			rep.Summary.PlatformTokens += int64(ev.TotalTokens)
		}
		if ev.Status == "error" {
			rep.Summary.ErrorCount++
		} else {
			rep.Summary.SuccessCount++
		}
	}
	return rep, nil
}

func (m *memAIMeteringStore) ListQuotaPolicies(_ context.Context, schoolID string) ([]repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.AIQuotaPolicy, 0)
	for _, p := range m.policies {
		if p.SchoolID == schoolID {
			out = append(out, *p)
		}
	}
	return out, nil
}

func (m *memAIMeteringStore) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p, ok := m.policies[schoolID+":"+role]; ok && p.Enabled {
		cp := *p
		return &cp, nil
	}
	if p, ok := m.policies[schoolID+":*"]; ok && p.Enabled {
		cp := *p
		return &cp, nil
	}
	return nil, nil
}

func (m *memAIMeteringStore) UpsertQuotaPolicy(_ context.Context, in repository.UpsertAIQuotaPolicyInput) (*repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339)
	updatedBy := in.UpdatedBy
	p := &repository.AIQuotaPolicy{
		ID:              "qp_" + in.SchoolID + "_" + in.Role,
		SchoolID:        in.SchoolID,
		Role:            in.Role,
		DailyTokenLimit: in.DailyTokenLimit,
		RPMLimit:        in.RPMLimit,
		MaxConcurrent:   in.MaxConcurrent,
		Enabled:         in.Enabled,
		UpdatedBy:       &updatedBy,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	m.policies[in.SchoolID+":"+in.Role] = p
	cp := *p
	return &cp, nil
}

func (m *memAIMeteringStore) DeleteQuotaPolicy(_ context.Context, schoolID, role string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := schoolID + ":" + role
	if _, ok := m.policies[key]; !ok {
		return apierror.NotFound("AI_QUOTA_POLICY_NOT_FOUND", "配额策略不存在")
	}
	delete(m.policies, key)
	return nil
}

func (m *memAIMeteringStore) GetDailyPlatformTokens(_ context.Context, schoolID, _ string, _ time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var total int64
	for _, ev := range m.events {
		if ev.SchoolID == schoolID && ev.KeySource == ai.KeySourcePlatform {
			total += int64(ev.TotalTokens)
		}
	}
	return total, nil
}

type multiSchoolStubSessionStore struct{}

func (s *multiSchoolStubSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	// format: "ms:<userID>:<schoolID>:<role>"
	parts := strings.Split(rawToken, ":")
	if len(parts) != 4 || parts[0] != "ms" {
		return nil, nil
	}
	return &auth.AuthUser{
		ID:          parts[1],
		SchoolID:    parts[2],
		Role:        parts[3],
		DisplayName: parts[1],
		Email:       parts[1] + "@school.edu",
	}, nil
}

func setupAIAdminTestRouter(t *testing.T) (*gin.Engine, *memAIMeteringStore) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	store := newMemAIMeteringStore()
	_ = store.RecordUsageEvent(context.Background(), ai.UsageEvent{
		SchoolID:    "sch_a",
		UserID:      "usr_t1",
		Role:        "teacher",
		Endpoint:    "ai.chat",
		KeySource:   ai.KeySourcePlatform,
		TotalTokens: 1200,
		Status:      "success",
	})
	_ = store.RecordUsageEvent(context.Background(), ai.UsageEvent{
		SchoolID:    "sch_b",
		UserID:      "usr_t2",
		Role:        "teacher",
		Endpoint:    "ai.chat",
		KeySource:   ai.KeySourcePlatform,
		TotalTokens: 9999,
		Status:      "success",
	})

	svc := service.NewAIMeteringService(store)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = svc.Shutdown(ctx)
	})

	authenticator := auth.NewAuthenticator("unit-test-secret-key-32bytes-ok!!", auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})
	h := NewAIAdminHandler(svc, authenticator, false)

	r := gin.New()
	api := r.Group("/api")
	h.RegisterRoutes(api)
	return r, store
}

func msBearer(id, schoolID, role string) string {
	return "Bearer ms:" + id + ":" + schoolID + ":" + role
}

func TestAIAdminHandlerUsageSummaryAndQuotaCRUD(t *testing.T) {
	r, _ := setupAIAdminTestRouter(t)
	adminAToken := msBearer("adm_a", "sch_a", "admin")

	// 1. Usage summary only includes sch_a (1200 tokens, not sch_b's 9999)
	req := httptest.NewRequest(http.MethodGet, "/api/admin/ai/usage/summary", nil)
	req.Header.Set("Authorization", adminAToken)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin usage summary, got %d body=%s", w.Code, w.Body.String())
	}
	var report repository.AIUsageReport
	if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode report failed: %v", err)
	}
	if report.Summary.TotalTokens != 1200 || report.Summary.TotalRequests != 1 {
		t.Fatalf("expected sch_a isolated report (1200 tokens, 1 req), got %+v", report.Summary)
	}

	// 2. Upsert quota policy
	putBody := `{"role":"student","dailyTokenLimit":50000,"rpmLimit":15,"maxConcurrent":2,"enabled":true}`
	reqPut := httptest.NewRequest(http.MethodPut, "/api/admin/ai/quotas", bytes.NewBufferString(putBody))
	reqPut.Header.Set("Content-Type", "application/json")
	reqPut.Header.Set("Authorization", adminAToken)
	wPut := httptest.NewRecorder()
	r.ServeHTTP(wPut, reqPut)
	if wPut.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT /api/admin/ai/quotas, got %d body=%s", wPut.Code, wPut.Body.String())
	}

	// 3. List quota policies
	reqList := httptest.NewRequest(http.MethodGet, "/api/admin/ai/quotas", nil)
	reqList.Header.Set("Authorization", adminAToken)
	wList := httptest.NewRecorder()
	r.ServeHTTP(wList, reqList)
	if wList.Code != http.StatusOK || !strings.Contains(wList.Body.String(), `"dailyTokenLimit":50000`) {
		t.Fatalf("expected listed policy with dailyTokenLimit=50000, got %d body=%s", wList.Code, wList.Body.String())
	}

	// 4. Delete quota policy
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/admin/ai/quotas/student", nil)
	reqDel.Header.Set("Authorization", adminAToken)
	wDel := httptest.NewRecorder()
	r.ServeHTTP(wDel, reqDel)
	if wDel.Code != http.StatusOK {
		t.Fatalf("expected 200 on DELETE /api/admin/ai/quotas/student, got %d body=%s", wDel.Code, wDel.Body.String())
	}
}

func TestAIAdminHandlerMultiTenantIsolationAndRBAC(t *testing.T) {
	r, _ := setupAIAdminTestRouter(t)
	adminAToken := msBearer("adm_a", "sch_a", "admin")
	teacherAToken := msBearer("tch_a", "sch_a", "teacher")
	studentAToken := msBearer("stu_a", "sch_a", "student")

	// Unauthenticated -> 401
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/admin/ai/usage/summary", nil)
	wUnauth := httptest.NewRecorder()
	r.ServeHTTP(wUnauth, reqUnauth)
	if wUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated admin summary, got %d", wUnauth.Code)
	}

	// Teacher / Student -> 403
	for _, tok := range []string{teacherAToken, studentAToken} {
		req := httptest.NewRequest(http.MethodGet, "/api/admin/ai/usage/summary", nil)
		req.Header.Set("Authorization", tok)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for non-admin role, got %d", w.Code)
		}
	}

	// Cross-school query by admin A for school B -> 403
	crossCases := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/admin/ai/usage/summary?schoolId=sch_b", ""},
		{http.MethodGet, "/api/admin/ai/quotas?schoolId=sch_b", ""},
		{http.MethodPut, "/api/admin/ai/quotas", `{"schoolId":"sch_b","role":"*","dailyTokenLimit":1000}`},
		{http.MethodDelete, "/api/admin/ai/quotas/student?schoolId=sch_b", ""},
	}
	for _, tc := range crossCases {
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", adminAToken)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for cross-school %s %s, got %d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}

func TestAIServicePrepareChatForbidsAnonymousDefaultKey(t *testing.T) {
	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-server-default-key",
	}, nil)
	svc := service.NewAIService(reg, repository.NewAIRepository(nil), nil, nil, nil)

	// 1. Explicit allowFallback=false -> rejected with 401 UNAUTHORIZED
	_, err := svc.PrepareChat(context.Background(), nil, ai.ChatRequest{
		Provider:      ai.ProviderOpenAI,
		AllowFallback: ai.BoolPtr(false),
		Messages:      []ai.Message{{Role: "user", Content: "anonymous trying to burn platform key"}},
	})
	if err == nil {
		t.Fatalf("expected PrepareChat to reject anonymous request without apiKey when allowFallback=false")
	}
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusUnauthorized {
		t.Fatalf("expected 401 AppError, got %v", err)
	}

	// 2. Default allowFallback -> forcibly downgraded to ProviderMock, never using server OpenAI key
	prepared, err := svc.PrepareChat(context.Background(), nil, ai.ChatRequest{
		Provider: ai.ProviderOpenAI,
		Messages: []ai.Message{{Role: "user", Content: "anonymous fallback check"}},
	})
	if err != nil {
		t.Fatalf("expected anonymous fallback downgrade to succeed, got %v", err)
	}
	if prepared.Request.Provider != ai.ProviderMock {
		t.Fatalf("expected anonymous request without apiKey to be forced to ProviderMock, got %s", prepared.Request.Provider)
	}
}

func TestVisionRouteAcceptsOver1MiBWhileChatRouteRejectsWith413(t *testing.T) {
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	svc := service.NewAIService(reg, repository.NewAIRepository(nil), nil, nil, nil)
	authenticator := auth.NewAuthenticator("unit-test-secret-key-32bytes-ok!!", auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})
	h := NewAIHandler(svc, authenticator, false)

	r := gin.New()
	api := r.Group("/api")
	h.RegisterRoutes(api)

	studentToken := msBearer("stu_01", "sch_01", "student")

	// 1. /api/ai/chat rejects >1 MiB JSON with 413
	bigChatBody, _ := json.Marshal(map[string]any{
		"provider": "mock",
		"message":  strings.Repeat("x", int(apierror.DefaultMaxJSONBodyBytes+2048)),
	})
	reqChat := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewReader(bigChatBody))
	reqChat.Header.Set("Content-Type", "application/json")
	reqChat.Header.Set("Authorization", studentToken)
	wChat := httptest.NewRecorder()
	r.ServeHTTP(wChat, reqChat)
	if wChat.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >1 MiB payload on /api/ai/chat, got %d body=%s", wChat.Code, wChat.Body.String())
	}

	// 2. /api/student/mistakes/recognize-photo accepts 1.5 MiB Base64 JSON (does NOT return 413)
	bigPhotoBody, _ := json.Marshal(map[string]any{
		"imageBase64": strings.Repeat("A", (1536 << 10)),
		"subject":     "数学",
	})
	reqPhoto := httptest.NewRequest(http.MethodPost, "/api/student/mistakes/recognize-photo", bytes.NewReader(bigPhotoBody))
	reqPhoto.Header.Set("Content-Type", "application/json")
	reqPhoto.Header.Set("Authorization", studentToken)
	wPhoto := httptest.NewRecorder()
	r.ServeHTTP(wPhoto, reqPhoto)
	if wPhoto.Code == http.StatusRequestEntityTooLarge {
		t.Fatalf("expected /api/student/mistakes/recognize-photo to allow 1.5 MiB Base64 payload (10 MiB limit), got 413")
	}
}
