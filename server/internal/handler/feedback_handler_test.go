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
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type feedbackTestSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *feedbackTestSessionStore) ResolveSession(_ context.Context, token string) (*auth.AuthUser, error) {
	if u, ok := s.users[token]; ok {
		return u, nil
	}
	return nil, nil
}

func setupFeedbackTestEngine(t *testing.T, limiter *middleware.BoundedRateLimiter) (*gin.Engine, *repository.MemoryFeedbackStore) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	sessions := &feedbackTestSessionStore{
		users: map[string]*auth.AuthUser{
			"tok_teacher_a": {ID: "u_t_a", SchoolID: "sch_a", Role: "teacher", DisplayName: "张老师"},
			"tok_student_a": {ID: "u_s_a", SchoolID: "sch_a", Role: "student", DisplayName: "小明"},
			"tok_parent_a":  {ID: "u_p_a", SchoolID: "sch_a", Role: "parent", DisplayName: "小明妈妈"},
			"tok_admin_a":   {ID: "u_adm_a", SchoolID: "sch_a", Role: "admin", DisplayName: "A校管理员"},
			"tok_teacher_b": {ID: "u_t_b", SchoolID: "sch_b", Role: "teacher", DisplayName: "李老师"},
			"tok_admin_b":   {ID: "u_adm_b", SchoolID: "sch_b", Role: "admin", DisplayName: "B校管理员"},
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", sessions)
	store := repository.NewMemoryFeedbackStore()
	svc := service.NewFeedbackService(store)
	h := NewFeedbackHandler(svc, authenticator, false)
	if limiter != nil {
		h.SetSubmitRateLimiter(limiter)
	}
	h.SetIdempotencyMiddleware(middleware.IdempotencyMiddleware(repository.NewMemoryIdempotencyStore(), time.Hour))

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)
	return engine, store
}

func TestFeedbackHandler_SubmitRedactsSensitiveFieldsAndIsolatesSchools(t *testing.T) {
	engine, _ := setupFeedbackTestEngine(t, nil)

	// 1. Teacher in School A submits feedback with mixed allowed + disallowed diagnostic keys and sensitive text
	payload := map[string]any{
		"category":    "network_sync",
		"description": "教室断网后提交批改，请联系 test@example.com 或 13812345678",
		"diagnostics": map[string]any{
			"route":             "/teacher/assignments",
			"activeTab":         "assignments",
			"role":              "teacher",
			"browserSummary":    "Chrome 130",
			"isOnline":          false,
			"offlineQueueCount": 2,
			"lastRequestId":     "req_abc123",
			"cookie":            "session=super_secret_cookie",
			"apiKey":            "sk-secret-key-1234567890",
			"studentNo":         "20260001",
		},
	}
	body, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer tok_teacher_a")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", w.Code, w.Body.String())
	}

	var submitResp struct {
		ReceiptCode string                        `json:"receiptCode"`
		Feedback    repository.UserFeedbackTicket `json:"feedback"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &submitResp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if !strings.HasPrefix(submitResp.ReceiptCode, "FB-") {
		t.Fatalf("expected receiptCode starting with FB-, got %q", submitResp.ReceiptCode)
	}
	if strings.Contains(submitResp.Feedback.Description, "test@example.com") || strings.Contains(submitResp.Feedback.Description, "13812345678") {
		t.Fatalf("expected PII to be redacted from description, got %q", submitResp.Feedback.Description)
	}
	if _, leaked := submitResp.Feedback.Diagnostics["cookie"]; leaked {
		t.Fatalf("disallowed diagnostic key 'cookie' was not stripped")
	}
	if _, leaked := submitResp.Feedback.Diagnostics["apiKey"]; leaked {
		t.Fatalf("disallowed diagnostic key 'apiKey' was not stripped")
	}
	if _, leaked := submitResp.Feedback.Diagnostics["studentNo"]; leaked {
		t.Fatalf("disallowed diagnostic key 'studentNo' was not stripped")
	}
	if submitResp.Feedback.Diagnostics["lastRequestId"] != "req_abc123" {
		t.Fatalf("expected allowed diagnostic key lastRequestId preserved, got %#v", submitResp.Feedback.Diagnostics)
	}

	// 2. Teacher in School B submits another feedback
	bodyB := []byte(`{"category":"bug","description":"B校作业页面反馈"}`)
	reqB := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewReader(bodyB))
	reqB.Header.Set("Authorization", "Bearer tok_teacher_b")
	reqB.Header.Set("Content-Type", "application/json")
	wB := httptest.NewRecorder()
	engine.ServeHTTP(wB, reqB)
	if wB.Code != http.StatusCreated {
		t.Fatalf("expected 201 for school B, got %d", wB.Code)
	}
	var respB struct {
		Feedback repository.UserFeedbackTicket `json:"feedback"`
	}
	_ = json.Unmarshal(wB.Body.Bytes(), &respB)

	// 3. School A admin lists feedback -> MUST only see School A ticket
	reqListA := httptest.NewRequest(http.MethodGet, "/api/v1/observability/feedback", nil)
	reqListA.Header.Set("Authorization", "Bearer tok_admin_a")
	wListA := httptest.NewRecorder()
	engine.ServeHTTP(wListA, reqListA)
	if wListA.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin A, got %d: %s", wListA.Code, wListA.Body.String())
	}
	var listRespA struct {
		Items []repository.UserFeedbackTicket `json:"items"`
		Total int64                           `json:"total"`
	}
	_ = json.Unmarshal(wListA.Body.Bytes(), &listRespA)
	if listRespA.Total != 1 || len(listRespA.Items) != 1 || listRespA.Items[0].SchoolID != "sch_a" {
		t.Fatalf("expected only 1 school A ticket, got total=%d items=%+v", listRespA.Total, listRespA.Items)
	}

	// 4. School A admin tries to update School B ticket -> MUST fail with 404 (no cross-tenant access)
	patchCross := httptest.NewRequest(
		http.MethodPatch,
		"/api/v1/observability/feedback/"+respB.Feedback.ID,
		strings.NewReader(`{"status":"resolved","resolutionNote":"越权尝试"}`),
	)
	patchCross.Header.Set("Authorization", "Bearer tok_admin_a")
	patchCross.Header.Set("Content-Type", "application/json")
	wCross := httptest.NewRecorder()
	engine.ServeHTTP(wCross, patchCross)
	if wCross.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on cross-school update, got %d: %s", wCross.Code, wCross.Body.String())
	}

	// 5. Non-admin teacher cannot list feedback -> 403
	reqTeacherList := httptest.NewRequest(http.MethodGet, "/api/v1/observability/feedback", nil)
	reqTeacherList.Header.Set("Authorization", "Bearer tok_teacher_a")
	wTeacherList := httptest.NewRecorder()
	engine.ServeHTTP(wTeacherList, reqTeacherList)
	if wTeacherList.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for teacher listing admin feedback, got %d", wTeacherList.Code)
	}

	// 6. School A admin transitions School A ticket to resolved
	patchOwn := httptest.NewRequest(
		http.MethodPatch,
		"/api/v1/observability/feedback/"+submitResp.Feedback.ID,
		strings.NewReader(`{"status":"resolved","resolutionNote":"已协助排查并修复"}`),
	)
	patchOwn.Header.Set("Authorization", "Bearer tok_admin_a")
	patchOwn.Header.Set("Content-Type", "application/json")
	wOwn := httptest.NewRecorder()
	engine.ServeHTTP(wOwn, patchOwn)
	if wOwn.Code != http.StatusOK {
		t.Fatalf("expected 200 updating own school ticket, got %d: %s", wOwn.Code, wOwn.Body.String())
	}
	var updatedResp struct {
		Feedback repository.UserFeedbackTicket `json:"feedback"`
	}
	_ = json.Unmarshal(wOwn.Body.Bytes(), &updatedResp)
	if updatedResp.Feedback.Status != repository.FeedbackStatusResolved || updatedResp.Feedback.ResolvedBy != "u_adm_a" {
		t.Fatalf("unexpected updated ticket: %+v", updatedResp.Feedback)
	}
}

func TestFeedbackHandler_PayloadLimitAndRateLimit(t *testing.T) {
	limiter := middleware.NewBoundedRateLimiter(2, time.Minute, 100)
	engine, _ := setupFeedbackTestEngine(t, limiter)

	// Oversized payload > 16 KiB
	oversized := `{"category":"suggestion","description":"` + strings.Repeat("a", maxFeedbackBodyBytes+100) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", strings.NewReader(oversized))
	reqBig.Header.Set("Authorization", "Bearer tok_student_a")
	reqBig.Header.Set("Content-Type", "application/json")
	wBig := httptest.NewRecorder()
	engine.ServeHTTP(wBig, reqBig)
	if wBig.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized payload, got %d", wBig.Code)
	}

	// Rate limit check (2 allowed, 3rd rejected with 429)
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", strings.NewReader(`{"category":"suggestion","description":"体验建议"}`))
		req.Header.Set("Authorization", "Bearer tok_parent_a")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		if w.Code != http.StatusCreated {
			t.Fatalf("request %d expected 201, got %d", i+1, w.Code)
		}
	}
	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", strings.NewReader(`{"category":"suggestion","description":"第3次请求"}`))
	req3.Header.Set("Authorization", "Bearer tok_parent_a")
	req3.Header.Set("Content-Type", "application/json")
	w3 := httptest.NewRecorder()
	engine.ServeHTTP(w3, req3)
	if w3.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on rate limited request, got %d", w3.Code)
	}
}
