package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type memSchoolPlanQuotaStore struct {
	mu            sync.Mutex
	plans         map[string]repository.SchoolPlan
	seats         map[string]int64
	adminIDs      map[string][]string
	requests      map[string]repository.QuotaExpansionRequest
	reqOrder      []string
	notifications []repository.NotificationInput
	seq           int
}

func newMemSchoolPlanQuotaStore() *memSchoolPlanQuotaStore {
	return &memSchoolPlanQuotaStore{
		plans:    make(map[string]repository.SchoolPlan),
		seats:    map[string]int64{"sch_a": 128, "sch_b": 42},
		adminIDs: map[string][]string{"sch_a": {"adm_a"}, "sch_b": {"adm_b"}},
		requests: make(map[string]repository.QuotaExpansionRequest),
	}
}

func (m *memSchoolPlanQuotaStore) GetSchoolPlan(_ context.Context, schoolID string) (*repository.SchoolPlan, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.plans[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (m *memSchoolPlanQuotaStore) UpsertSchoolPlan(_ context.Context, in repository.UpsertSchoolPlanInput) (*repository.SchoolPlan, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339)
	var trialStr *string
	if in.TrialEndsAt != nil {
		s := in.TrialEndsAt.UTC().Format(time.RFC3339)
		trialStr = &s
	}
	ub := in.UpdatedBy
	p := repository.SchoolPlan{
		SchoolID:               in.SchoolID,
		PlanCode:               in.PlanCode,
		PlanName:               in.PlanName,
		MaxSeats:               in.MaxSeats,
		DefaultDailyTokenLimit: in.DefaultDailyTokenLimit,
		TrialEndsAt:            trialStr,
		Status:                 in.Status,
		UpdatedBy:              &ub,
		CreatedAt:              now,
		UpdatedAt:              now,
	}
	m.plans[in.SchoolID] = p
	return &p, nil
}

func (m *memSchoolPlanQuotaStore) CountSchoolActiveSeats(_ context.Context, schoolID string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.seats[schoolID], nil
}

func (m *memSchoolPlanQuotaStore) FindPendingQuotaExpansionRequestForDay(
	_ context.Context,
	schoolID, requesterID string,
	day time.Time,
) (*repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	dayStr := day.UTC().Format("2006-01-02")
	for i := len(m.reqOrder) - 1; i >= 0; i-- {
		r := m.requests[m.reqOrder[i]]
		if r.SchoolID == schoolID && r.RequesterID == requesterID && r.RequestDay == dayStr && r.Status == "pending" {
			cp := r
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memSchoolPlanQuotaStore) CreateQuotaExpansionRequest(
	_ context.Context,
	in repository.CreateQuotaExpansionRequestInput,
) (*repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	dayStr := in.RequestDay.UTC().Format("2006-01-02")
	for _, r := range m.requests {
		if r.SchoolID == in.SchoolID && r.RequesterID == in.RequesterID && r.RequestDay == dayStr && r.Status == "pending" {
			return nil, repository.ErrPendingQuotaRequestExists
		}
	}
	m.seq++
	id := fmt.Sprintf("qer_test_%d", m.seq)
	now := time.Now().UTC().Format(time.RFC3339)
	item := repository.QuotaExpansionRequest{
		ID:                   id,
		SchoolID:             in.SchoolID,
		RequesterID:          in.RequesterID,
		RequesterName:        in.RequesterName,
		RequesterRole:        in.RequesterRole,
		TargetRole:           in.TargetRole,
		CurrentDailyLimit:    in.CurrentDailyLimit,
		RequestedExtraTokens: in.RequestedExtraTokens,
		Reason:               in.Reason,
		Status:               "pending",
		RequestDay:           dayStr,
		CreatedAt:            now,
		UpdatedAt:            now,
	}
	m.requests[id] = item
	m.reqOrder = append(m.reqOrder, id)
	return &item, nil
}

func (m *memSchoolPlanQuotaStore) ListMyQuotaExpansionRequests(
	_ context.Context,
	schoolID, requesterID string,
	limit int,
) ([]repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.QuotaExpansionRequest, 0)
	for i := len(m.reqOrder) - 1; i >= 0; i-- {
		r := m.requests[m.reqOrder[i]]
		if r.SchoolID == schoolID && r.RequesterID == requesterID {
			out = append(out, r)
			if limit > 0 && len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func (m *memSchoolPlanQuotaStore) ListSchoolQuotaExpansionRequests(
	_ context.Context,
	schoolID, status string,
	limit int,
) ([]repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.QuotaExpansionRequest, 0)
	for i := len(m.reqOrder) - 1; i >= 0; i-- {
		r := m.requests[m.reqOrder[i]]
		if r.SchoolID != schoolID {
			continue
		}
		if status != "" && status != "all" && r.Status != status {
			continue
		}
		out = append(out, r)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (m *memSchoolPlanQuotaStore) GetQuotaExpansionRequest(
	_ context.Context,
	schoolID, requestID string,
) (*repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[requestID]
	if !ok || r.SchoolID != schoolID {
		return nil, nil
	}
	cp := r
	return &cp, nil
}

func (m *memSchoolPlanQuotaStore) ReviewQuotaExpansionRequest(
	_ context.Context,
	in repository.ReviewQuotaExpansionRequestInput,
) (*repository.QuotaExpansionRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[in.RequestID]
	if !ok || r.SchoolID != in.SchoolID || r.Status != "pending" {
		return nil, repository.ErrPendingQuotaRequestExists
	}
	now := time.Now().UTC().Format(time.RFC3339)
	rev := in.ReviewerID
	r.Status = in.Status
	r.ApprovedDailyLimit = in.ApprovedDailyLimit
	r.ReviewerID = &rev
	r.ReviewerNote = in.ReviewerNote
	r.ReviewedAt = &now
	r.UpdatedAt = now
	m.requests[in.RequestID] = r
	cp := r
	return &cp, nil
}

func (m *memSchoolPlanQuotaStore) ListSchoolAdminUserIDs(_ context.Context, schoolID string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.adminIDs[schoolID]...), nil
}

func (m *memSchoolPlanQuotaStore) DispatchQuotaNotifications(_ context.Context, items []repository.NotificationInput) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.notifications = append(m.notifications, items...)
}

func TestSchoolPlanAndQuotaExpansionClosedLoop(t *testing.T) {
	gin.SetMode(gin.TestMode)

	meteringStore := newQuotaMeStubStore()
	meteringStore.roleTokens["sch_a:*"] = 80000
	meteringStore.roleTokens["sch_a:student"] = 50000
	_, _ = meteringStore.UpsertQuotaPolicy(context.Background(), repository.UpsertAIQuotaPolicyInput{
		SchoolID:        "sch_a",
		Role:            "student",
		DailyTokenLimit: 50000,
		RPMLimit:        20,
		MaxConcurrent:   2,
		Enabled:         true,
		UpdatedBy:       "adm_a",
	})

	planStore := newMemSchoolPlanQuotaStore()
	meteringSvc := service.NewAIMeteringService(meteringStore)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()
	meteringSvc.SetPlanStore(planStore)

	var invalidatedSchools []string
	var invMu sync.Mutex
	meteringSvc.SetGovernanceCallbacks(func(schoolID string) {
		invMu.Lock()
		invalidatedSchools = append(invalidatedSchools, schoolID)
		invMu.Unlock()
	}, nil, nil)

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)

	aiHandler := NewAIHandler(aiSvc, authenticator, false)
	aiHandler.SetMeteringStore(meteringStore)
	aiHandler.SetMeteringService(meteringSvc)
	adminHandler := NewAIAdminHandler(meteringSvc, authenticator, false)

	r := gin.New()
	api := r.Group("/api")
	aiHandler.RegisterRoutes(api)
	adminHandler.RegisterRoutes(api)

	studentABearer := msBearer("stu_a1", "sch_a", "student")
	adminABearer := msBearer("adm_a", "sch_a", "admin")
	adminBBearer := msBearer("adm_b", "sch_b", "admin")

	// 1. 学生查询 GET /api/ai/quota/me -> 返回默认学校套餐摘要且 canUsePersonalByok=false
	reqQuota := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqQuota.Header.Set("Authorization", studentABearer)
	wQuota := httptest.NewRecorder()
	r.ServeHTTP(wQuota, reqQuota)
	if wQuota.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/quota/me status=%d body=%s", wQuota.Code, wQuota.Body.String())
	}
	var quotaResp MyAIQuotaResponse
	if err := json.Unmarshal(wQuota.Body.Bytes(), &quotaResp); err != nil {
		t.Fatalf("unmarshal quotaResp: %v", err)
	}
	if quotaResp.CanUsePersonalBYOK {
		t.Fatalf("expected student canUsePersonalByok=false")
	}
	if quotaResp.SchoolPlan == nil || quotaResp.SchoolPlan.PlanCode != "trial" || !quotaResp.SchoolPlan.IsDefault {
		t.Fatalf("expected default trial school plan summary, got %+v", quotaResp.SchoolPlan)
	}

	// 2. 学生提交扩容申请 -> 201 Created + 通知同校管理员
	reqSubmit1 := httptest.NewRequest(http.MethodPost, "/api/ai/quota/requests", bytes.NewBufferString(`{"requestedExtraTokens":100000,"reason":"期末复习需要更多数学答疑额度"}`))
	reqSubmit1.Header.Set("Authorization", studentABearer)
	reqSubmit1.Header.Set("Content-Type", "application/json")
	wSubmit1 := httptest.NewRecorder()
	r.ServeHTTP(wSubmit1, reqSubmit1)
	if wSubmit1.Code != http.StatusCreated {
		t.Fatalf("expected 201 on first expansion request, got %d body=%s", wSubmit1.Code, wSubmit1.Body.String())
	}
	var submitResp1 service.SubmitQuotaExpansionResponse
	if err := json.Unmarshal(wSubmit1.Body.Bytes(), &submitResp1); err != nil {
		t.Fatalf("unmarshal submitResp1: %v", err)
	}
	if submitResp1.Deduplicated || submitResp1.NotifiedCount != 1 {
		t.Fatalf("expected deduplicated=false notifiedCount=1, got %+v", submitResp1)
	}
	requestID := submitResp1.Request.ID

	// 3. 同一学生同 UTC 自然日重复提交 -> 200 OK 且 deduplicated=true，不产生重复通知
	reqSubmit2 := httptest.NewRequest(http.MethodPost, "/api/ai/quota/requests", bytes.NewBufferString(`{"requestedExtraTokens":200000,"reason":"再次点击"}`))
	reqSubmit2.Header.Set("Authorization", studentABearer)
	reqSubmit2.Header.Set("Content-Type", "application/json")
	wSubmit2 := httptest.NewRecorder()
	r.ServeHTTP(wSubmit2, reqSubmit2)
	if wSubmit2.Code != http.StatusOK {
		t.Fatalf("expected 200 on duplicate same-day request, got %d body=%s", wSubmit2.Code, wSubmit2.Body.String())
	}
	var submitResp2 service.SubmitQuotaExpansionResponse
	_ = json.Unmarshal(wSubmit2.Body.Bytes(), &submitResp2)
	if !submitResp2.Deduplicated || submitResp2.Request.ID != requestID || submitResp2.NotifiedCount != 0 {
		t.Fatalf("expected deduplicated existing request %s with 0 new notifications, got %+v", requestID, submitResp2)
	}

	// 4. 跨校管理员尝试查询/修改 sch_a 套餐或审批 sch_a 的扩容申请 -> 严格拒绝
	reqCrossPlan := httptest.NewRequest(http.MethodGet, "/api/admin/ai/plan?schoolId=sch_a", nil)
	reqCrossPlan.Header.Set("Authorization", adminBBearer)
	wCrossPlan := httptest.NewRecorder()
	r.ServeHTTP(wCrossPlan, reqCrossPlan)
	if wCrossPlan.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-school GET /plan, got %d", wCrossPlan.Code)
	}

	reqCrossReview := httptest.NewRequest(http.MethodPatch, "/api/admin/ai/quota-requests/"+requestID, bytes.NewBufferString(`{"status":"approved"}`))
	reqCrossReview.Header.Set("Authorization", adminBBearer)
	reqCrossReview.Header.Set("Content-Type", "application/json")
	wCrossReview := httptest.NewRecorder()
	r.ServeHTTP(wCrossReview, reqCrossReview)
	if wCrossReview.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when adminB tries to review sch_a request, got %d body=%s", wCrossReview.Code, wCrossReview.Body.String())
	}

	// 5. 同校管理员企图通过 PUT /api/admin/ai/plan 直接越权提档至付费版 -> 严格拒绝 (403 PLAN_UPGRADE_REQUIRES_CHECKOUT)
	reqIllegalUpgrade := httptest.NewRequest(http.MethodPut, "/api/admin/ai/plan", bytes.NewBufferString(`{"planCode":"campus_standard","maxSeats":600,"defaultDailyTokenLimit":1500000,"status":"active"}`))
	reqIllegalUpgrade.Header.Set("Authorization", adminABearer)
	reqIllegalUpgrade.Header.Set("Content-Type", "application/json")
	wIllegalUpgrade := httptest.NewRecorder()
	r.ServeHTTP(wIllegalUpgrade, reqIllegalUpgrade)
	if wIllegalUpgrade.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when bypassing checkout via PUT /api/admin/ai/plan, got %d body=%s", wIllegalUpgrade.Code, wIllegalUpgrade.Body.String())
	}

	// 同校管理员在当前已购席位与档位内微调校内默认日配额 -> 允许 (200 OK)
	reqUpsertPlan := httptest.NewRequest(http.MethodPut, "/api/admin/ai/plan", bytes.NewBufferString(`{"planCode":"trial","maxSeats":200,"defaultDailyTokenLimit":600000}`))
	reqUpsertPlan.Header.Set("Authorization", adminABearer)
	reqUpsertPlan.Header.Set("Content-Type", "application/json")
	wUpsertPlan := httptest.NewRecorder()
	r.ServeHTTP(wUpsertPlan, reqUpsertPlan)
	if wUpsertPlan.Code != http.StatusOK {
		t.Fatalf("expected 200 on in-plan PUT /api/admin/ai/plan, got %d body=%s", wUpsertPlan.Code, wUpsertPlan.Body.String())
	}

	reqGetPlan := httptest.NewRequest(http.MethodGet, "/api/admin/ai/plan", nil)
	reqGetPlan.Header.Set("Authorization", adminABearer)
	wGetPlan := httptest.NewRecorder()
	r.ServeHTTP(wGetPlan, reqGetPlan)
	if wGetPlan.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /api/admin/ai/plan, got %d body=%s", wGetPlan.Code, wGetPlan.Body.String())
	}
	var planOverview service.SchoolPlanOverviewResponse
	_ = json.Unmarshal(wGetPlan.Body.Bytes(), &planOverview)
	if planOverview.Plan.PlanCode != "trial" || planOverview.Plan.DefaultDailyTokenLimit != 600000 || planOverview.ActiveSeats != 128 || planOverview.PendingRequestsCount != 1 {
		t.Fatalf("unexpected planOverview: %+v", planOverview)
	}

	// 6. 同校管理员一键批准扩容申请 -> 自动更新 student 配额策略 + 失效 AIGovernor 缓存 + 回执通知学生
	reqApprove := httptest.NewRequest(http.MethodPatch, "/api/admin/ai/quota-requests/"+requestID, bytes.NewBufferString(`{"status":"approved","applyQuotaUpdate":true,"reviewerNote":"期末备考阶段临时提额"}`))
	reqApprove.Header.Set("Authorization", adminABearer)
	reqApprove.Header.Set("Content-Type", "application/json")
	wApprove := httptest.NewRecorder()
	r.ServeHTTP(wApprove, reqApprove)
	if wApprove.Code != http.StatusOK {
		t.Fatalf("expected 200 on PATCH approve, got %d body=%s", wApprove.Code, wApprove.Body.String())
	}
	var reviewResp service.ReviewQuotaExpansionResponse
	_ = json.Unmarshal(wApprove.Body.Bytes(), &reviewResp)
	if reviewResp.Request.Status != "approved" {
		t.Fatalf("expected approved status, got %s", reviewResp.Request.Status)
	}
	if reviewResp.UpdatedPolicy == nil || reviewResp.UpdatedPolicy.DailyTokenLimit != 150000 {
		t.Fatalf("expected updated student policy dailyTokenLimit=150000 (50000+100000), got %+v", reviewResp.UpdatedPolicy)
	}

	invMu.Lock()
	invCount := len(invalidatedSchools)
	invMu.Unlock()
	if invCount == 0 || invalidatedSchools[0] != "sch_a" {
		t.Fatalf("expected AIGovernor policy cache invalidation callback for sch_a, got %v", invalidatedSchools)
	}

	// 验证通知总数：1 条给管理员 + 1 条审批通过回执给学生
	planStore.mu.Lock()
	notifCount := len(planStore.notifications)
	planStore.mu.Unlock()
	if notifCount != 2 {
		t.Fatalf("expected 2 notifications (1 admin alert + 1 student approval receipt), got %d", notifCount)
	}

	// 7. 重复审批已处理申请 -> 409 Conflict
	reqApproveAgain := httptest.NewRequest(http.MethodPatch, "/api/admin/ai/quota-requests/"+requestID, bytes.NewBufferString(`{"status":"rejected"}`))
	reqApproveAgain.Header.Set("Authorization", adminABearer)
	reqApproveAgain.Header.Set("Content-Type", "application/json")
	wApproveAgain := httptest.NewRecorder()
	r.ServeHTTP(wApproveAgain, reqApproveAgain)
	if wApproveAgain.Code != http.StatusConflict {
		t.Fatalf("expected 409 on re-reviewing processed request, got %d body=%s", wApproveAgain.Code, wApproveAgain.Body.String())
	}
}
