package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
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

type feedbackTestHarness struct {
	engine *gin.Engine
	store  *repository.MemoryFeedbackStore
	svc    *service.FeedbackService
}

func setupFeedbackTestHarness(t *testing.T, limiter *middleware.BoundedRateLimiter) *feedbackTestHarness {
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
	localStorage, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}
	storageSvc := service.NewStorageService(localStorage, nil, nil)
	svc := service.NewFeedbackService(store)
	svc.SetStorageService(storageSvc)
	h := NewFeedbackHandler(svc, authenticator, false)
	if limiter != nil {
		h.SetSubmitRateLimiter(limiter)
	}
	h.SetIdempotencyMiddleware(middleware.IdempotencyMiddleware(repository.NewMemoryIdempotencyStore(), time.Hour))

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)
	return &feedbackTestHarness{
		engine: engine,
		store:  store,
		svc:    svc,
	}
}

func makeValidPNGBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	img.Set(0, 0, color.RGBA{R: 45, G: 110, B: 200, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png failed: %v", err)
	}
	return buf.Bytes()
}

func uploadFeedbackFileRequest(t *testing.T, token, filename, contentType string, content []byte) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="file"; filename="`+filename+`"`)
	h.Set("Content-Type", contentType)
	part, err := writer.CreatePart(h)
	if err != nil {
		t.Fatalf("create multipart part failed: %v", err)
	}
	if _, err := part.Write(content); err != nil {
		t.Fatalf("write multipart content failed: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close multipart writer failed: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback/attachments", &body)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req
}

func TestFeedbackHandler_SubmitRedactsSensitiveFieldsAndIsolatesSchools(t *testing.T) {
	harness := setupFeedbackTestHarness(t, nil)
	engine := harness.engine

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

	// 5. Non-admin teacher cannot list admin feedback -> 403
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
	harness := setupFeedbackTestHarness(t, limiter)
	engine := harness.engine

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

func TestFeedbackHandler_ListMineIsolationAndPaginationCap(t *testing.T) {
	harness := setupFeedbackTestHarness(t, nil)
	engine := harness.engine

	// Teacher A submits 2 tickets; Student A submits 1 ticket; Teacher B submits 1 ticket.
	submit := func(tok, desc string) string {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", strings.NewReader(`{"category":"bug","description":"`+desc+`"}`))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		if w.Code != http.StatusCreated {
			t.Fatalf("submit failed for %s: %d %s", tok, w.Code, w.Body.String())
		}
		var out struct {
			Feedback repository.UserFeedbackTicket `json:"feedback"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return out.Feedback.ID
	}

	t1 := submit("tok_teacher_a", "张老师工单1")
	_ = submit("tok_teacher_a", "张老师工单2")
	_ = submit("tok_student_a", "小明工单1")
	_ = submit("tok_teacher_b", "李老师工单1")

	// Resolve t1 so status filter can be tested
	patch := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/feedback/"+t1, strings.NewReader(`{"status":"resolved","resolutionNote":"已完成修复"}`))
	patch.Header.Set("Authorization", "Bearer tok_admin_a")
	patch.Header.Set("Content-Type", "application/json")
	wPatch := httptest.NewRecorder()
	engine.ServeHTTP(wPatch, patch)
	if wPatch.Code != http.StatusOK {
		t.Fatalf("resolve failed: %d %s", wPatch.Code, wPatch.Body.String())
	}

	// Teacher A queries /v1/feedback/mine?limit=200 -> capped at 50, only sees own 2 tickets
	reqMine := httptest.NewRequest(http.MethodGet, "/api/v1/feedback/mine?limit=200", nil)
	reqMine.Header.Set("Authorization", "Bearer tok_teacher_a")
	wMine := httptest.NewRecorder()
	engine.ServeHTTP(wMine, reqMine)
	if wMine.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", wMine.Code, wMine.Body.String())
	}
	var mineResp struct {
		Items   []repository.UserFeedbackTicket `json:"items"`
		Total   int64                           `json:"total"`
		Limit   int                             `json:"limit"`
		Summary repository.FeedbackSummary      `json:"summary"`
	}
	if err := json.Unmarshal(wMine.Body.Bytes(), &mineResp); err != nil {
		t.Fatalf("unmarshal mineResp failed: %v", err)
	}
	if mineResp.Limit != 50 {
		t.Fatalf("expected limit capped at 50, got %d", mineResp.Limit)
	}
	if mineResp.Total != 2 || len(mineResp.Items) != 2 {
		t.Fatalf("expected 2 tickets for teacher A, got total=%d len=%d", mineResp.Total, len(mineResp.Items))
	}
	if mineResp.Summary.Open != 1 || mineResp.Summary.Resolved != 1 {
		t.Fatalf("unexpected summary: %+v", mineResp.Summary)
	}

	// Status filter: status=resolved returns only 1 ticket with resolutionNote
	reqResolved := httptest.NewRequest(http.MethodGet, "/api/v1/feedback/mine?status=resolved", nil)
	reqResolved.Header.Set("Authorization", "Bearer tok_teacher_a")
	wResolved := httptest.NewRecorder()
	engine.ServeHTTP(wResolved, reqResolved)
	if wResolved.Code != http.StatusOK {
		t.Fatalf("expected 200 for status filter, got %d", wResolved.Code)
	}
	var resolvedResp struct {
		Items []repository.UserFeedbackTicket `json:"items"`
		Total int64                           `json:"total"`
	}
	_ = json.Unmarshal(wResolved.Body.Bytes(), &resolvedResp)
	if resolvedResp.Total != 1 || len(resolvedResp.Items) != 1 || resolvedResp.Items[0].ResolutionNote != "已完成修复" {
		t.Fatalf("unexpected resolved items: %+v", resolvedResp)
	}

	// Student A only sees own 1 ticket
	reqStu := httptest.NewRequest(http.MethodGet, "/api/v1/feedback/mine", nil)
	reqStu.Header.Set("Authorization", "Bearer tok_student_a")
	wStu := httptest.NewRecorder()
	engine.ServeHTTP(wStu, reqStu)
	var stuResp struct {
		Items []repository.UserFeedbackTicket `json:"items"`
		Total int64                           `json:"total"`
	}
	_ = json.Unmarshal(wStu.Body.Bytes(), &stuResp)
	if stuResp.Total != 1 || len(stuResp.Items) != 1 || stuResp.Items[0].UserID != "u_s_a" {
		t.Fatalf("expected student A to see only own ticket, got %+v", stuResp)
	}
}

func TestFeedbackHandler_AttachmentsValidationAssociationAndRBAC(t *testing.T) {
	harness := setupFeedbackTestHarness(t, nil)
	engine := harness.engine

	// 1. Reject SVG upload
	svgReq := uploadFeedbackFileRequest(t, "tok_teacher_a", "xss.svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
	wSVG := httptest.NewRecorder()
	engine.ServeHTTP(wSVG, svgReq)
	if wSVG.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting SVG, got %d: %s", wSVG.Code, wSVG.Body.String())
	}

	// 2. Reject oversized > 5 MiB file
	bigPayload := make([]byte, (5<<20)+1024)
	copy(bigPayload, makeValidPNGBytes(t))
	bigReq := uploadFeedbackFileRequest(t, "tok_teacher_a", "huge.png", "image/png", bigPayload)
	wBig := httptest.NewRecorder()
	engine.ServeHTTP(wBig, bigReq)
	if wBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 rejecting >5MiB image, got %d: %s", wBig.Code, wBig.Body.String())
	}

	// 3. Upload 4 valid PNGs for Teacher A
	pngBytes := makeValidPNGBytes(t)
	attIDs := make([]string, 0, 4)
	for i := 0; i < 4; i++ {
		req := uploadFeedbackFileRequest(t, "tok_teacher_a", "screen.png", "image/png", pngBytes)
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		if w.Code != http.StatusCreated {
			t.Fatalf("upload %d failed: %d %s", i+1, w.Code, w.Body.String())
		}
		var out struct {
			Attachment repository.FeedbackAttachment `json:"attachment"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal upload response: %v", err)
		}
		if !strings.HasPrefix(out.Attachment.ID, "fba_") || !strings.HasPrefix(out.Attachment.URL, "/api/v1/feedback/attachments/") {
			t.Fatalf("unexpected attachment response: %+v", out.Attachment)
		}
		attIDs = append(attIDs, out.Attachment.ID)
	}

	// 4. Reject > 3 attachments on submit
	tooManyBody, _ := json.Marshal(map[string]any{
		"category":      "bug",
		"description":   "超过3张截图",
		"attachmentIds": attIDs,
	})
	reqTooMany := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewReader(tooManyBody))
	reqTooMany.Header.Set("Authorization", "Bearer tok_teacher_a")
	reqTooMany.Header.Set("Content-Type", "application/json")
	wTooMany := httptest.NewRecorder()
	engine.ServeHTTP(wTooMany, reqTooMany)
	if wTooMany.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >3 attachments, got %d: %s", wTooMany.Code, wTooMany.Body.String())
	}

	// 5. Another user cannot attach Teacher A's attachment
	stealBody, _ := json.Marshal(map[string]any{
		"category":      "bug",
		"description":   "越权关联他人截图",
		"attachmentIds": []string{attIDs[0]},
	})
	reqSteal := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewReader(stealBody))
	reqSteal.Header.Set("Authorization", "Bearer tok_student_a")
	reqSteal.Header.Set("Content-Type", "application/json")
	wSteal := httptest.NewRecorder()
	engine.ServeHTTP(wSteal, reqSteal)
	if wSteal.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when attaching another user's screenshot, got %d: %s", wSteal.Code, wSteal.Body.String())
	}

	// 6. Teacher A submits with 2 attachments -> succeeds and appears in mine + admin views
	validBody, _ := json.Marshal(map[string]any{
		"category":      "bug",
		"description":   "批改页面显示异常，附截图",
		"attachmentIds": attIDs[:2],
	})
	reqSubmit := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewReader(validBody))
	reqSubmit.Header.Set("Authorization", "Bearer tok_teacher_a")
	reqSubmit.Header.Set("Content-Type", "application/json")
	wSubmit := httptest.NewRecorder()
	engine.ServeHTTP(wSubmit, reqSubmit)
	if wSubmit.Code != http.StatusCreated {
		t.Fatalf("expected 201 submitting with 2 attachments, got %d: %s", wSubmit.Code, wSubmit.Body.String())
	}
	var submitOut struct {
		Feedback repository.UserFeedbackTicket `json:"feedback"`
	}
	_ = json.Unmarshal(wSubmit.Body.Bytes(), &submitOut)
	if len(submitOut.Feedback.Attachments) != 2 {
		t.Fatalf("expected 2 attachments on ticket, got %+v", submitOut.Feedback.Attachments)
	}

	// 7. Attachment preview RBAC
	attURL := "/api/v1/feedback/attachments/" + attIDs[0]

	// Owner can read inline
	reqOwner := httptest.NewRequest(http.MethodGet, attURL, nil)
	reqOwner.Header.Set("Authorization", "Bearer tok_teacher_a")
	wOwner := httptest.NewRecorder()
	engine.ServeHTTP(wOwner, reqOwner)
	if wOwner.Code != http.StatusOK {
		t.Fatalf("owner expected 200, got %d: %s", wOwner.Code, wOwner.Body.String())
	}
	if wOwner.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options=nosniff, got %q", wOwner.Header().Get("X-Content-Type-Options"))
	}

	// Same-school admin can read inline
	reqAdminA := httptest.NewRequest(http.MethodGet, attURL, nil)
	reqAdminA.Header.Set("Authorization", "Bearer tok_admin_a")
	wAdminA := httptest.NewRecorder()
	engine.ServeHTTP(wAdminA, reqAdminA)
	if wAdminA.Code != http.StatusOK {
		t.Fatalf("same-school admin expected 200, got %d: %s", wAdminA.Code, wAdminA.Body.String())
	}

	// Different user in same school -> 403
	reqOther := httptest.NewRequest(http.MethodGet, attURL, nil)
	reqOther.Header.Set("Authorization", "Bearer tok_student_a")
	wOther := httptest.NewRecorder()
	engine.ServeHTTP(wOther, reqOther)
	if wOther.Code != http.StatusForbidden {
		t.Fatalf("different user expected 403, got %d", wOther.Code)
	}

	// Admin in another school -> 403
	reqAdminB := httptest.NewRequest(http.MethodGet, attURL, nil)
	reqAdminB.Header.Set("Authorization", "Bearer tok_admin_b")
	wAdminB := httptest.NewRecorder()
	engine.ServeHTTP(wAdminB, reqAdminB)
	if wAdminB.Code != http.StatusForbidden {
		t.Fatalf("other-school admin expected 403, got %d", wAdminB.Code)
	}
}

func TestFeedbackHandler_StatusUpdateNotificationsAndNonBlockingFailure(t *testing.T) {
	harness := setupFeedbackTestHarness(t, nil)
	engine := harness.engine

	var mu sync.Mutex
	var dispatched []repository.NotificationInput
	var failNext bool

	harness.svc.SetNotifier(func(_ context.Context, items []repository.NotificationInput) error {
		mu.Lock()
		defer mu.Unlock()
		if failNext {
			return errors.New("simulated notification service outage")
		}
		dispatched = append(dispatched, items...)
		return nil
	})

	// Teacher A submits a ticket
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", strings.NewReader(`{"category":"bug","description":"页面导出按钮无响应"}`))
	req.Header.Set("Authorization", "Bearer tok_teacher_a")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("submit failed: %d", w.Code)
	}
	var created struct {
		ReceiptCode string                        `json:"receiptCode"`
		Feedback    repository.UserFeedbackTicket `json:"feedback"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &created)

	// 1. Transition open -> in_progress -> triggers 1 notification
	patch1 := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/feedback/"+created.Feedback.ID, strings.NewReader(`{"status":"in_progress","resolutionNote":"正在定位，请联系 ops@example.com"}`))
	patch1.Header.Set("Authorization", "Bearer tok_admin_a")
	patch1.Header.Set("Content-Type", "application/json")
	w1 := httptest.NewRecorder()
	engine.ServeHTTP(w1, patch1)
	if w1.Code != http.StatusOK {
		t.Fatalf("patch1 failed: %d %s", w1.Code, w1.Body.String())
	}
	harness.svc.WaitPendingNotifications()

	mu.Lock()
	if len(dispatched) != 1 {
		mu.Unlock()
		t.Fatalf("expected 1 notification after in_progress, got %d", len(dispatched))
	}
	n1 := dispatched[0]
	mu.Unlock()

	if n1.UserID != "u_t_a" || n1.SchoolID != "sch_a" || n1.TargetView != "feedback" {
		t.Fatalf("unexpected notification target: %+v", n1)
	}
	if !strings.Contains(n1.Body, created.ReceiptCode) || strings.Contains(n1.Body, "ops@example.com") {
		t.Fatalf("expected receiptCode and redacted note in body, got %q", n1.Body)
	}

	// 2. Repeating same status and same note -> should NOT dispatch duplicate notification
	patchDup := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/feedback/"+created.Feedback.ID, strings.NewReader(`{"status":"in_progress","resolutionNote":"正在定位，请联系 ops@example.com"}`))
	patchDup.Header.Set("Authorization", "Bearer tok_admin_a")
	patchDup.Header.Set("Content-Type", "application/json")
	wDup := httptest.NewRecorder()
	engine.ServeHTTP(wDup, patchDup)
	if wDup.Code != http.StatusOK {
		t.Fatalf("patchDup failed: %d", wDup.Code)
	}
	harness.svc.WaitPendingNotifications()

	mu.Lock()
	if len(dispatched) != 1 {
		mu.Unlock()
		t.Fatalf("expected no duplicate notification when status and note unchanged, got %d", len(dispatched))
	}
	failNext = true
	mu.Unlock()

	// 3. Transition to resolved while notifier fails -> main PATCH still succeeds with 200 OK
	patchFail := httptest.NewRequest(http.MethodPatch, "/api/v1/observability/feedback/"+created.Feedback.ID, strings.NewReader(`{"status":"resolved","resolutionNote":"已发布修复补丁"}`))
	patchFail.Header.Set("Authorization", "Bearer tok_admin_a")
	patchFail.Header.Set("Content-Type", "application/json")
	wFail := httptest.NewRecorder()
	engine.ServeHTTP(wFail, patchFail)
	if wFail.Code != http.StatusOK {
		t.Fatalf("expected 200 even when notification service fails, got %d: %s", wFail.Code, wFail.Body.String())
	}
	harness.svc.WaitPendingNotifications()
}
