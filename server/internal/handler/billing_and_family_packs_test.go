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
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type memBillingStore struct {
	mu            sync.Mutex
	planStore     *memSchoolPlanQuotaStore
	orders        map[string]repository.SchoolBillingOrder
	orderList     []string
	profiles      map[string]repository.SchoolInvoiceProfile
	vouchers      map[string][]repository.SchoolBillingVoucher
	familyPacks   []repository.FamilyAIPack
	parentLinks   map[string][]string // studentID -> []parentID
	notifications []repository.NotificationInput
	seq           int
}

func newMemBillingStore(planStore *memSchoolPlanQuotaStore) *memBillingStore {
	return &memBillingStore{
		planStore:   planStore,
		orders:      make(map[string]repository.SchoolBillingOrder),
		profiles:    make(map[string]repository.SchoolInvoiceProfile),
		vouchers:    make(map[string][]repository.SchoolBillingVoucher),
		parentLinks: map[string][]string{"stu_a1": {"par_a1"}},
	}
}

func (m *memBillingStore) CreateBillingOrder(_ context.Context, in repository.CreateBillingOrderInput) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	id := fmt.Sprintf("ord_mem_%d", m.seq)
	now := time.Now().UTC().Format(time.RFC3339)
	buyer := in.BuyerUserID
	o := repository.SchoolBillingOrder{
		ID:              id,
		SchoolID:        in.SchoolID,
		OrderNo:         in.OrderNo,
		PlanCode:        in.PlanCode,
		PlanName:        in.PlanName,
		BillingCycle:    in.BillingCycle,
		SeatCount:       in.SeatCount,
		DailyTokenLimit: in.DailyTokenLimit,
		UnitPriceCents:  in.UnitPriceCents,
		SubtotalCents:   in.SubtotalCents,
		DiscountCents:   in.DiscountCents,
		TotalCents:      in.TotalCents,
		Currency:        in.Currency,
		PaymentMethod:   in.PaymentMethod,
		PaymentProvider: in.PaymentProvider,
		Status:          in.Status,
		QuoteNo:         in.QuoteNo,
		BuyerUserID:     &buyer,
		BuyerName:       in.BuyerName,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	m.orders[id] = o
	m.orderList = append(m.orderList, id)
	return &o, nil
}

func (m *memBillingStore) GetBillingOrder(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, nil
	}
	cp := o
	return &cp, nil
}

func (m *memBillingStore) GetBillingOrderByNo(_ context.Context, orderNo string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, o := range m.orders {
		if o.OrderNo == orderNo {
			cp := o
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memBillingStore) ListSchoolBillingOrders(_ context.Context, schoolID string, limit int) ([]repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for i := len(m.orderList) - 1; i >= 0; i-- {
		o := m.orders[m.orderList[i]]
		if o.SchoolID == schoolID {
			out = append(out, o)
			if limit > 0 && len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func (m *memBillingStore) SubmitOrderPaymentProof(_ context.Context, schoolID, orderID, proofRef, proofNote string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或状态异常")
	}
	o.PaymentProofRef = proofRef
	o.PaymentProofNote = proofNote
	o.Status = "proof_submitted"
	o.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) CompleteBillingOrderAndApplyPlan(ctx context.Context, in repository.CompleteBillingOrderInput) (*repository.CompleteBillingOrderResult, error) {
	m.mu.Lock()
	o, ok := m.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID || o.Status == "paid" {
		m.mu.Unlock()
		return nil, apierror.Conflict("ORDER_ALREADY_COMPLETED", "订单已完成或不存在")
	}
	paidAt := in.PaidAt.UTC().Format(time.RFC3339)
	pStart := in.PeriodStart.UTC().Format(time.RFC3339)
	pEnd := in.PeriodEnd.UTC().Format(time.RFC3339)
	cb := in.ConfirmedBy
	o.Status = "paid"
	o.ProviderTradeNo = in.ProviderTradeNo
	o.ConfirmedBy = &cb
	o.PaidAt = &paidAt
	o.PeriodStart = &pStart
	o.PeriodEnd = &pEnd
	m.orders[in.OrderID] = o

	inv := m.profiles[in.SchoolID]
	vType := "receipt"
	if inv.Title != "" {
		vType = "invoice"
	}
	m.seq++
	v := repository.SchoolBillingVoucher{
		ID:           fmt.Sprintf("vch_mem_%d", m.seq),
		SchoolID:     in.SchoolID,
		OrderID:      o.ID,
		VoucherNo:    in.VoucherNo,
		VoucherType:  vType,
		InvoiceTitle: inv.Title,
		TaxID:        inv.TaxID,
		AmountCents:  o.TotalCents,
		Currency:     o.Currency,
		Status:       "issued",
		IssuedAt:     paidAt,
		CreatedAt:    paidAt,
	}
	m.vouchers[o.ID] = append(m.vouchers[o.ID], v)
	m.mu.Unlock()

	plan, err := m.planStore.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
		SchoolID:               in.SchoolID,
		PlanCode:               o.PlanCode,
		PlanName:               o.PlanName,
		MaxSeats:               o.SeatCount,
		DefaultDailyTokenLimit: o.DailyTokenLimit,
		Status:                 "active",
		BillingCycle:           o.BillingCycle,
		CurrentPeriodStart:     &in.PeriodStart,
		CurrentPeriodEnd:       &in.PeriodEnd,
		UnitPriceCents:         o.UnitPriceCents,
		Currency:               o.Currency,
		UpdatedBy:              in.ConfirmedBy,
	})
	if err != nil {
		return nil, err
	}
	return &repository.CompleteBillingOrderResult{
		Order:   &o,
		Plan:    plan,
		Voucher: &v,
	}, nil
}

func (m *memBillingStore) GetSchoolInvoiceProfile(_ context.Context, schoolID string) (*repository.SchoolInvoiceProfile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.profiles[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (m *memBillingStore) UpsertSchoolInvoiceProfile(_ context.Context, in repository.UpsertSchoolInvoiceProfileInput) (*repository.SchoolInvoiceProfile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339)
	ub := in.UpdatedBy
	p := repository.SchoolInvoiceProfile{
		SchoolID:       in.SchoolID,
		Title:          in.Title,
		TaxID:          in.TaxID,
		InvoiceType:    in.InvoiceType,
		BankName:       in.BankName,
		BankAccount:    in.BankAccount,
		AddressPhone:   in.AddressPhone,
		RecipientEmail: in.RecipientEmail,
		UpdatedBy:      &ub,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	m.profiles[in.SchoolID] = p
	return &p, nil
}

func (m *memBillingStore) CreateBillingVoucher(_ context.Context, in repository.CreateBillingVoucherInput) (*repository.SchoolBillingVoucher, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	now := time.Now().UTC().Format(time.RFC3339)
	v := repository.SchoolBillingVoucher{
		ID:           fmt.Sprintf("vch_mem_%d", m.seq),
		SchoolID:     in.SchoolID,
		OrderID:      in.OrderID,
		VoucherNo:    in.VoucherNo,
		VoucherType:  in.VoucherType,
		InvoiceTitle: in.InvoiceTitle,
		TaxID:        in.TaxID,
		AmountCents:  in.AmountCents,
		Currency:     in.Currency,
		Status:       "issued",
		IssuedAt:     now,
		Payload:      in.Payload,
		CreatedAt:    now,
	}
	m.vouchers[in.OrderID] = append(m.vouchers[in.OrderID], v)
	return &v, nil
}

func (m *memBillingStore) GetLatestBillingVoucherByOrder(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingVoucher, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	list := m.vouchers[orderID]
	for i := len(list) - 1; i >= 0; i-- {
		if list[i].SchoolID == schoolID {
			cp := list[i]
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memBillingStore) ListSchoolBillingVouchers(_ context.Context, schoolID string, _ int) ([]repository.SchoolBillingVoucher, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.SchoolBillingVoucher, 0)
	for _, list := range m.vouchers {
		for _, v := range list {
			if v.SchoolID == schoolID {
				out = append(out, v)
			}
		}
	}
	return out, nil
}

func (m *memBillingStore) CreateFamilyAIPack(_ context.Context, in repository.CreateFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	now := time.Now().UTC().Format(time.RFC3339)
	var paidAt *string
	if in.PaidAt != nil {
		ts := in.PaidAt.UTC().Format(time.RFC3339)
		paidAt = &ts
	}
	p := repository.FamilyAIPack{
		ID:              fmt.Sprintf("fpk_mem_%d", m.seq),
		SchoolID:        in.SchoolID,
		ParentUserID:    in.ParentUserID,
		StudentUserID:   in.StudentUserID,
		OrderNo:         in.OrderNo,
		PackCode:        in.PackCode,
		PackName:        in.PackName,
		TotalTokens:     in.TotalTokens,
		UsedTokens:      0,
		RemainingTokens: in.TotalTokens,
		PriceCents:      in.PriceCents,
		Currency:        in.Currency,
		PaymentProvider: in.PaymentProvider,
		ProviderTradeNo: in.ProviderTradeNo,
		Status:          in.Status,
		PaidAt:          paidAt,
		ExpiresAt:       in.ExpiresAt.UTC().Format(time.RFC3339),
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	m.familyPacks = append(m.familyPacks, p)
	return &p, nil
}

func (m *memBillingStore) ListParentFamilyAIPacks(_ context.Context, schoolID, parentUserID string, _ int) ([]repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.FamilyAIPack, 0)
	for i := len(m.familyPacks) - 1; i >= 0; i-- {
		p := m.familyPacks[i]
		if p.SchoolID == schoolID && p.ParentUserID == parentUserID {
			out = append(out, p)
		}
	}
	return out, nil
}

func (m *memBillingStore) GetUserActiveFamilyPackSummary(_ context.Context, schoolID, userID, role string, now time.Time) (int64, int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var total int64
	var cnt int
	for _, p := range m.familyPacks {
		if p.SchoolID != schoolID || p.Status != "active" {
			continue
		}
		if exp, err := time.Parse(time.RFC3339, p.ExpiresAt); err == nil && !exp.After(now) {
			continue
		}
		matched := false
		if role == "parent" && p.ParentUserID == userID {
			matched = true
		} else if role == "student" {
			if p.StudentUserID != nil && *p.StudentUserID == userID {
				matched = true
			} else if p.StudentUserID == nil {
				for _, pid := range m.parentLinks[userID] {
					if pid == p.ParentUserID {
						matched = true
						break
					}
				}
			}
		}
		if matched {
			total += p.RemainingTokens
			cnt++
		}
	}
	return total, cnt, nil
}

func (m *memBillingStore) IsParentLinkedToStudentInSchool(_ context.Context, _, parentUserID, studentUserID string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, pid := range m.parentLinks[studentUserID] {
		if pid == parentUserID {
			return true, nil
		}
	}
	return false, nil
}

func (m *memBillingStore) ListStudentLinkedParentIDs(_ context.Context, _, studentUserID string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.parentLinks[studentUserID]...), nil
}

func (m *memBillingStore) DispatchBillingNotifications(_ context.Context, items []repository.NotificationInput) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.notifications = append(m.notifications, items...)
}

func TestSchoolBillingDualTrackAndFamilyAIPacksClosedLoop(t *testing.T) {
	gin.SetMode(gin.TestMode)

	meteringStore := newQuotaMeStubStore()
	meteringStore.roleTokens["sch_a:parent"] = 50000
	_, _ = meteringStore.UpsertQuotaPolicy(context.Background(), repository.UpsertAIQuotaPolicyInput{
		SchoolID:        "sch_a",
		Role:            "parent",
		DailyTokenLimit: 50000,
		RPMLimit:        20,
		MaxConcurrent:   2,
		Enabled:         true,
		UpdatedBy:       "adm_a",
	})

	planStore := newMemSchoolPlanQuotaStore()
	billingStore := newMemBillingStore(planStore)
	gateway := service.NewMockSignedPaymentGateway("test-secret-key")
	billingSvc := service.NewBillingService(billingStore, gateway)

	meteringSvc := service.NewAIMeteringService(meteringStore)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()
	meteringSvc.SetPlanStore(planStore)

	governor := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider: meteringStore,
		FamilyBonusChecker: func(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, error) {
			rem, _, err := billingSvc.GetUserActiveFamilyPackSummary(ctx, schoolID, userID, role, now)
			return rem, err
		},
	})
	billingSvc.SetQuotaChangedCallback(governor.InvalidateQuotaPolicy)

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)

	aiHandler := NewAIHandler(aiSvc, authenticator, false)
	aiHandler.SetMeteringStore(meteringStore)
	aiHandler.SetMeteringService(meteringSvc)
	aiHandler.SetBillingService(billingSvc)
	aiHandler.SetGovernor(governor)

	adminHandler := NewAIAdminHandler(meteringSvc, authenticator, false)
	adminHandler.SetBillingService(billingSvc)

	r := gin.New()
	api := r.Group("/api")
	aiHandler.RegisterRoutes(api)
	adminHandler.RegisterRoutes(api)

	adminABearer := msBearer("adm_a", "sch_a", "admin")
	adminBBearer := msBearer("adm_b", "sch_b", "admin")
	parentABearer := msBearer("par_a1", "sch_a", "parent")
	studentABearer := msBearer("stu_a1", "sch_a", "student")

	// 1. 维护发票抬头
	reqInv := httptest.NewRequest(http.MethodPut, "/api/admin/ai/billing/invoice-profile", bytes.NewBufferString(`{"title":"星火实验中学","taxId":"91420100MA4K12345X","invoiceType":"vat_special","recipientEmail":"finance@school.edu.cn"}`))
	reqInv.Header.Set("Authorization", adminABearer)
	reqInv.Header.Set("Content-Type", "application/json")
	wInv := httptest.NewRecorder()
	r.ServeHTTP(wInv, reqInv)
	if wInv.Code != http.StatusOK {
		t.Fatalf("PUT invoice-profile status=%d body=%s", wInv.Code, wInv.Body.String())
	}

	// 2. 自助在线结账创建订单 + HMAC Webhook 验签激活
	reqCheckout := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/checkout", bytes.NewBufferString(`{"planCode":"campus_standard","billingCycle":"annual","seatCount":500}`))
	reqCheckout.Header.Set("Authorization", adminABearer)
	reqCheckout.Header.Set("Content-Type", "application/json")
	wCheckout := httptest.NewRecorder()
	r.ServeHTTP(wCheckout, reqCheckout)
	if wCheckout.Code != http.StatusCreated {
		t.Fatalf("POST checkout status=%d body=%s", wCheckout.Code, wCheckout.Body.String())
	}
	var checkoutResp service.SchoolCheckoutResponse
	_ = json.Unmarshal(wCheckout.Body.Bytes(), &checkoutResp)
	if checkoutResp.Order == nil || checkoutResp.Order.Status != "pending_payment" || checkoutResp.Session == nil {
		t.Fatalf("unexpected checkout response: %+v", checkoutResp)
	}

	// 伪造签名回调 -> 必须返回 403
	badWebhookBody, _ := json.Marshal(service.PaymentWebhookInput{
		OrderNo:         checkoutResp.Order.OrderNo,
		ProviderTradeNo: checkoutResp.Session.ProviderTradeNo,
		AmountCents:     checkoutResp.Order.TotalCents,
		Signature:       "forged_signature",
	})
	reqBadWh := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(badWebhookBody))
	reqBadWh.Header.Set("Content-Type", "application/json")
	wBadWh := httptest.NewRecorder()
	r.ServeHTTP(wBadWh, reqBadWh)
	if wBadWh.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on forged webhook signature, got %d body=%s", wBadWh.Code, wBadWh.Body.String())
	}

	// 合法 HMAC 签名回调 -> 原子更新 school_plans 并生成发票凭证
	goodWebhookBody, _ := json.Marshal(service.PaymentWebhookInput{
		OrderNo:         checkoutResp.Order.OrderNo,
		ProviderTradeNo: checkoutResp.Session.ProviderTradeNo,
		AmountCents:     checkoutResp.Order.TotalCents,
		Signature:       checkoutResp.Session.Signature,
	})
	reqGoodWh := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(goodWebhookBody))
	reqGoodWh.Header.Set("Content-Type", "application/json")
	wGoodWh := httptest.NewRecorder()
	r.ServeHTTP(wGoodWh, reqGoodWh)
	if wGoodWh.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid webhook, got %d body=%s", wGoodWh.Code, wGoodWh.Body.String())
	}
	planAfter, _ := planStore.GetSchoolPlan(context.Background(), "sch_a")
	if planAfter == nil || planAfter.PlanCode != "campus_standard" || planAfter.MaxSeats != 500 || planAfter.Status != "active" {
		t.Fatalf("expected school_plans upgraded atomically, got %+v", planAfter)
	}

	// 3. 查询发票凭证 + 跨校隔离校验
	reqVoucher := httptest.NewRequest(http.MethodGet, "/api/admin/ai/billing/orders/"+checkoutResp.Order.ID+"/voucher", nil)
	reqVoucher.Header.Set("Authorization", adminABearer)
	wVoucher := httptest.NewRecorder()
	r.ServeHTTP(wVoucher, reqVoucher)
	if wVoucher.Code != http.StatusOK || !bytes.Contains(wVoucher.Body.Bytes(), []byte("星火实验中学")) {
		t.Fatalf("expected 200 voucher with invoice title, got %d body=%s", wVoucher.Code, wVoucher.Body.String())
	}

	reqCrossVoucher := httptest.NewRequest(http.MethodGet, "/api/admin/ai/billing/orders/"+checkoutResp.Order.ID+"/voucher", nil)
	reqCrossVoucher.Header.Set("Authorization", adminBBearer)
	wCrossVoucher := httptest.NewRecorder()
	r.ServeHTTP(wCrossVoucher, reqCrossVoucher)
	if wCrossVoucher.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when adminB queries sch_a voucher, got %d", wCrossVoucher.Code)
	}

	// 4. 对公采购单全流程：创建报价单 -> 上传付款回单 -> 确认生效至旗舰版 1000 席位
	reqPO := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/po", bytes.NewBufferString(`{"planCode":"campus_pro","billingCycle":"annual","seatCount":1000}`))
	reqPO.Header.Set("Authorization", adminABearer)
	reqPO.Header.Set("Content-Type", "application/json")
	wPO := httptest.NewRecorder()
	r.ServeHTTP(wPO, reqPO)
	if wPO.Code != http.StatusCreated {
		t.Fatalf("POST po status=%d body=%s", wPO.Code, wPO.Body.String())
	}
	var poResp service.SchoolCheckoutResponse
	_ = json.Unmarshal(wPO.Body.Bytes(), &poResp)

	reqProof := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+poResp.Order.ID+"/proof", bytes.NewBufferString(`{"proofRef":"ICBC-20261228-9988","proofNote":"学校财务对公转账回单"}`))
	reqProof.Header.Set("Authorization", adminABearer)
	reqProof.Header.Set("Content-Type", "application/json")
	wProof := httptest.NewRecorder()
	r.ServeHTTP(wProof, reqProof)
	if wProof.Code != http.StatusOK {
		t.Fatalf("POST proof status=%d body=%s", wProof.Code, wProof.Body.String())
	}

	reqConfirmPO := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+poResp.Order.ID+"/confirm", bytes.NewBufferString(`{}`))
	reqConfirmPO.Header.Set("Authorization", adminABearer)
	reqConfirmPO.Header.Set("Content-Type", "application/json")
	wConfirmPO := httptest.NewRecorder()
	r.ServeHTTP(wConfirmPO, reqConfirmPO)
	if wConfirmPO.Code != http.StatusOK {
		t.Fatalf("POST confirm PO status=%d body=%s", wConfirmPO.Code, wConfirmPO.Body.String())
	}
	planPro, _ := planStore.GetSchoolPlan(context.Background(), "sch_a")
	if planPro == nil || planPro.PlanCode != "campus_pro" || planPro.MaxSeats != 1000 {
		t.Fatalf("expected campus_pro 1000 seats after PO confirm, got %+v", planPro)
	}

	// 5. K-12 合规校验：学生严禁直接调用家庭加量包购买接口 (403)
	reqStuBuy := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/purchase", bytes.NewBufferString(`{"packCode":"family_boost_200k"}`))
	reqStuBuy.Header.Set("Authorization", studentABearer)
	reqStuBuy.Header.Set("Content-Type", "application/json")
	wStuBuy := httptest.NewRecorder()
	r.ServeHTTP(wStuBuy, reqStuBuy)
	if wStuBuy.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when student tries to purchase family pack, got %d body=%s", wStuBuy.Code, wStuBuy.Body.String())
	}

	// 学生可以发起通知家长开通家庭加量包
	reqStuNotify := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/notify-parent", bytes.NewBufferString(`{"message":"晚上复习数学需要额外额度"}`))
	reqStuNotify.Header.Set("Authorization", studentABearer)
	reqStuNotify.Header.Set("Content-Type", "application/json")
	wStuNotify := httptest.NewRecorder()
	r.ServeHTTP(wStuNotify, reqStuNotify)
	if wStuNotify.Code != http.StatusOK || len(billingStore.notifications) != 1 {
		t.Fatalf("expected 200 and 1 parent notification, got %d notifs=%d body=%s", wStuNotify.Code, len(billingStore.notifications), wStuNotify.Body.String())
	}

	// 6. 家长在学校配额耗尽后（50000/50000）购买家庭 AI 加量包 -> 即时恢复额度且 AIGovernor 放行
	reqQuotaBefore := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqQuotaBefore.Header.Set("Authorization", parentABearer)
	wQuotaBefore := httptest.NewRecorder()
	r.ServeHTTP(wQuotaBefore, reqQuotaBefore)
	var qBefore MyAIQuotaResponse
	_ = json.Unmarshal(wQuotaBefore.Body.Bytes(), &qBefore)
	if !qBefore.Exceeded {
		t.Fatalf("expected parent quota exceeded before purchasing family pack, got %+v", qBefore)
	}

	reqParBuy := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/purchase", bytes.NewBufferString(`{"packCode":"family_boost_600k","studentId":"stu_a1"}`))
	reqParBuy.Header.Set("Authorization", parentABearer)
	reqParBuy.Header.Set("Content-Type", "application/json")
	wParBuy := httptest.NewRecorder()
	r.ServeHTTP(wParBuy, reqParBuy)
	if wParBuy.Code != http.StatusCreated {
		t.Fatalf("expected 201 when parent buys family pack, got %d body=%s", wParBuy.Code, wParBuy.Body.String())
	}

	reqQuotaAfter := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqQuotaAfter.Header.Set("Authorization", parentABearer)
	wQuotaAfter := httptest.NewRecorder()
	r.ServeHTTP(wQuotaAfter, reqQuotaAfter)
	var qAfter MyAIQuotaResponse
	_ = json.Unmarshal(wQuotaAfter.Body.Bytes(), &qAfter)
	if qAfter.Exceeded || qAfter.FamilyPackRemainingTokens != 600000 {
		t.Fatalf("expected parent quota restored with 600000 family tokens, got %+v", qAfter)
	}

	// 验证家长购买后 AIGovernor 放行 /api/ai/chat（不再返回 429）
	reqChat := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(`{"message":"请帮我讲一下二次函数顶点式"}`))
	reqChat.Header.Set("Authorization", parentABearer)
	reqChat.Header.Set("Content-Type", "application/json")
	wChat := httptest.NewRecorder()
	r.ServeHTTP(wChat, reqChat)
	if wChat.Code == http.StatusTooManyRequests {
		t.Fatalf("expected AIGovernor to allow parent request after purchasing family pack, got 429: %s", wChat.Body.String())
	}
}
