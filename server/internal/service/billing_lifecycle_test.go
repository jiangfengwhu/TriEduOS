package service

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubBillingStore struct {
	mu          sync.Mutex
	plans       map[string]repository.SchoolPlan
	orders      map[string]repository.SchoolBillingOrder
	vouchers    map[string][]repository.SchoolBillingVoucher
	profiles    map[string]repository.SchoolInvoiceProfile
	familyPacks map[string]repository.FamilyAIPack
	seq         int
	completions int
}

func newStubBillingStore() *stubBillingStore {
	return &stubBillingStore{
		plans:       make(map[string]repository.SchoolPlan),
		orders:      make(map[string]repository.SchoolBillingOrder),
		vouchers:    make(map[string][]repository.SchoolBillingVoucher),
		profiles:    make(map[string]repository.SchoolInvoiceProfile),
		familyPacks: make(map[string]repository.FamilyAIPack),
	}
}

func (s *stubBillingStore) CreateBillingOrder(_ context.Context, in repository.CreateBillingOrderInput) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	id := fmt.Sprintf("ord_%d", s.seq)
	now := time.Now().UTC().Format(time.RFC3339)
	var pStart, pEnd *string
	if in.PeriodStart != nil {
		ts := in.PeriodStart.UTC().Format(time.RFC3339)
		pStart = &ts
	}
	if in.PeriodEnd != nil {
		ts := in.PeriodEnd.UTC().Format(time.RFC3339)
		pEnd = &ts
	}
	o := repository.SchoolBillingOrder{
		ID:                     id,
		SchoolID:               in.SchoolID,
		OrderNo:                in.OrderNo,
		PlanCode:               in.PlanCode,
		PlanName:               in.PlanName,
		BillingCycle:           in.BillingCycle,
		SeatCount:              in.SeatCount,
		DailyTokenLimit:        in.DailyTokenLimit,
		UnitPriceCents:         in.UnitPriceCents,
		SubtotalCents:          in.SubtotalCents,
		DiscountCents:          in.DiscountCents,
		ProrationCreditCents:   in.ProrationCreditCents,
		ProrationRemainingDays: in.ProrationRemainingDays,
		ProrationDetail:        in.ProrationDetail,
		TotalCents:             in.TotalCents,
		Currency:               in.Currency,
		PaymentMethod:          in.PaymentMethod,
		PaymentProvider:        in.PaymentProvider,
		ProviderTradeNo:        in.ProviderTradeNo,
		CheckoutURL:            in.CheckoutURL,
		Status:                 in.Status,
		QuoteNo:                in.QuoteNo,
		PeriodStart:            pStart,
		PeriodEnd:              pEnd,
		CreatedAt:              now,
		UpdatedAt:              now,
	}
	s.orders[id] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) GetBillingOrder(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, nil
	}
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) GetBillingOrderByNo(_ context.Context, orderNo string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, o := range s.orders {
		if o.OrderNo == orderNo {
			cp := o
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *stubBillingStore) ListSchoolBillingOrders(_ context.Context, schoolID string, _ int) ([]repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for _, o := range s.orders {
		if o.SchoolID == schoolID {
			out = append(out, o)
		}
	}
	return out, nil
}

func (s *stubBillingStore) SubmitOrderPaymentProof(_ context.Context, schoolID, orderID, proofRef, proofNote string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	o.PaymentProofRef = proofRef
	o.PaymentProofNote = proofNote
	o.Status = "proof_submitted"
	s.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) CompleteBillingOrderAndApplyPlan(_ context.Context, in repository.CompleteBillingOrderInput) (*repository.CompleteBillingOrderResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	// Idempotent if already paid
	if o.Status == "paid" {
		plan := s.plans[in.SchoolID]
		var v *repository.SchoolBillingVoucher
		if list := s.vouchers[o.ID]; len(list) > 0 {
			cpv := list[len(list)-1]
			v = &cpv
		}
		cpo := o
		cpp := plan
		return &repository.CompleteBillingOrderResult{Order: &cpo, Plan: &cpp, Voucher: v}, nil
	}
	s.completions++
	paidAt := in.PaidAt.UTC().Format(time.RFC3339)
	pStart := in.PeriodStart.UTC().Format(time.RFC3339)
	pEnd := in.PeriodEnd.UTC().Format(time.RFC3339)
	o.Status = "paid"
	o.ProviderTradeNo = in.ProviderTradeNo
	o.PaidAt = &paidAt
	o.PeriodStart = &pStart
	o.PeriodEnd = &pEnd
	s.orders[in.OrderID] = o

	plan := repository.SchoolPlan{
		SchoolID:               in.SchoolID,
		PlanCode:               o.PlanCode,
		PlanName:               o.PlanName,
		MaxSeats:               o.SeatCount,
		DefaultDailyTokenLimit: o.DailyTokenLimit,
		Status:                 "active",
		BillingCycle:           o.BillingCycle,
		CurrentPeriodStart:     &pStart,
		CurrentPeriodEnd:       &pEnd,
		UnitPriceCents:         o.UnitPriceCents,
		Currency:               o.Currency,
		CancelAtPeriodEnd:      false,
	}
	s.plans[in.SchoolID] = plan

	v := repository.SchoolBillingVoucher{
		ID:          "vch_" + o.ID,
		SchoolID:    in.SchoolID,
		OrderID:     o.ID,
		VoucherNo:   in.VoucherNo,
		VoucherType: "receipt",
		AmountCents: o.TotalCents,
		Currency:    o.Currency,
		Status:      "issued",
		IssuedAt:    paidAt,
	}
	s.vouchers[o.ID] = append(s.vouchers[o.ID], v)
	cpo := o
	cpp := plan
	cpv := v
	return &repository.CompleteBillingOrderResult{Order: &cpo, Plan: &cpp, Voucher: &cpv}, nil
}

func (s *stubBillingStore) GetSchoolPlanForBilling(_ context.Context, schoolID string) (*repository.SchoolPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.plans[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) ScheduleSchoolPlanChange(_ context.Context, in repository.SchedulePlanChangeInput) (*repository.SchoolPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.plans[in.SchoolID]
	if !ok {
		return nil, apierror.NotFound("PLAN_NOT_FOUND", "not found")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	reqBy := in.RequestedBy
	p.CancelAtPeriodEnd = in.CancelAtPeriodEnd
	p.ScheduledPlanTier = in.ScheduledPlanTier
	p.ScheduledSeatLimit = in.ScheduledSeatLimit
	p.ScheduledBillingCycle = in.ScheduledBillingCycle
	p.ScheduledChangeRequestedAt = &now
	p.ScheduledChangeRequestedBy = &reqBy
	s.plans[in.SchoolID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) RevokeSchoolPlanChange(_ context.Context, schoolID, _ string) (*repository.SchoolPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.plans[schoolID]
	if !ok {
		return nil, apierror.NotFound("PLAN_NOT_FOUND", "not found")
	}
	p.CancelAtPeriodEnd = false
	p.ScheduledPlanTier = nil
	p.ScheduledSeatLimit = nil
	p.ScheduledBillingCycle = nil
	p.ScheduledChangeRequestedAt = nil
	p.ScheduledChangeRequestedBy = nil
	s.plans[schoolID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) ApplyDueScheduledPlanChanges(_ context.Context, now time.Time) ([]repository.AppliedScheduledPlanChange, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []repository.AppliedScheduledPlanChange
	for sid, p := range s.plans {
		if (!p.CancelAtPeriodEnd && p.ScheduledPlanTier == nil) || p.CurrentPeriodEnd == nil {
			continue
		}
		endT, err := time.Parse(time.RFC3339, *p.CurrentPeriodEnd)
		if err != nil || endT.After(now) {
			continue
		}
		fromCode := p.PlanCode
		toCode := "free"
		toSeats := 100
		if p.ScheduledPlanTier != nil && *p.ScheduledPlanTier != "" {
			toCode = *p.ScheduledPlanTier
		}
		if p.ScheduledSeatLimit != nil && *p.ScheduledSeatLimit > 0 {
			toSeats = *p.ScheduledSeatLimit
		}
		p.PlanCode = toCode
		p.MaxSeats = toSeats
		p.CancelAtPeriodEnd = false
		p.ScheduledPlanTier = nil
		p.ScheduledSeatLimit = nil
		p.ScheduledBillingCycle = nil
		s.plans[sid] = p
		out = append(out, repository.AppliedScheduledPlanChange{
			SchoolID:     sid,
			FromPlanCode: fromCode,
			ToPlanCode:   toCode,
			MaxSeats:     toSeats,
		})
	}
	return out, nil
}

func (s *stubBillingStore) UpdateOrderCheckoutSession(_ context.Context, schoolID, orderID, provider, tradeNo, checkoutURL string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, nil
	}
	o.PaymentProvider = provider
	o.ProviderTradeNo = tradeNo
	o.CheckoutURL = checkoutURL
	s.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) CancelBillingOrder(_ context.Context, schoolID, orderID, cancelledBy, reason string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	cb := cancelledBy
	o.Status = "cancelled"
	o.CancelledAt = &now
	o.CancelledBy = &cb
	o.CancelReason = reason
	s.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) RefundBillingOrderAndRollbackPlan(_ context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	refAt := in.RefundedAt.UTC().Format(time.RFC3339)
	rb := in.RefundedBy
	o.Status = "refunded"
	o.RefundedAt = &refAt
	o.RefundedBy = &rb
	o.RefundAmountCents = in.RefundAmountCents
	o.RefundReason = in.RefundReason
	o.GatewayRefundID = in.GatewayRefundID
	s.orders[in.OrderID] = o

	for i := range s.vouchers[in.OrderID] {
		s.vouchers[in.OrderID][i].Status = "voided"
	}
	var plan *repository.SchoolPlan
	if in.RollbackToFree {
		p := repository.SchoolPlan{
			SchoolID: in.SchoolID,
			PlanCode: "free",
			PlanName: "基础免费版",
			MaxSeats: 100,
			Status:   "active",
		}
		s.plans[in.SchoolID] = p
		plan = &p
	}
	cpo := o
	return &repository.RefundBillingOrderResult{Order: &cpo, Plan: plan}, nil
}

func (s *stubBillingStore) GetSchoolInvoiceProfile(_ context.Context, schoolID string) (*repository.SchoolInvoiceProfile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.profiles[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) UpsertSchoolInvoiceProfile(_ context.Context, in repository.UpsertSchoolInvoiceProfileInput) (*repository.SchoolInvoiceProfile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := repository.SchoolInvoiceProfile{SchoolID: in.SchoolID, Title: in.Title, TaxID: in.TaxID}
	s.profiles[in.SchoolID] = p
	return &p, nil
}

func (s *stubBillingStore) CreateBillingVoucher(_ context.Context, in repository.CreateBillingVoucherInput) (*repository.SchoolBillingVoucher, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := repository.SchoolBillingVoucher{ID: "vch_q_" + in.OrderID, SchoolID: in.SchoolID, OrderID: in.OrderID, VoucherNo: in.VoucherNo, Status: "issued"}
	s.vouchers[in.OrderID] = append(s.vouchers[in.OrderID], v)
	return &v, nil
}

func (s *stubBillingStore) GetLatestBillingVoucherByOrder(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingVoucher, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.vouchers[orderID]
	if len(list) == 0 {
		return nil, nil
	}
	cp := list[len(list)-1]
	return &cp, nil
}

func (s *stubBillingStore) ListSchoolBillingVouchers(_ context.Context, _ string, _ int) ([]repository.SchoolBillingVoucher, error) {
	return nil, nil
}

func (s *stubBillingStore) CreateFamilyAIPack(_ context.Context, in repository.CreateFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	id := fmt.Sprintf("fpk_%d", s.seq)
	p := repository.FamilyAIPack{
		ID:              id,
		SchoolID:        in.SchoolID,
		ParentUserID:    in.ParentUserID,
		StudentUserID:   in.StudentUserID,
		OrderNo:         in.OrderNo,
		PackCode:        in.PackCode,
		PackName:        in.PackName,
		TotalTokens:     in.TotalTokens,
		RemainingTokens: in.TotalTokens,
		PriceCents:      in.PriceCents,
		Currency:        in.Currency,
		PaymentProvider: in.PaymentProvider,
		ProviderTradeNo: in.ProviderTradeNo,
		CheckoutURL:     in.CheckoutURL,
		Status:          in.Status,
		ExpiresAt:       in.ExpiresAt.UTC().Format(time.RFC3339),
	}
	s.familyPacks[id] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) GetFamilyAIPackByID(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[packID]
	if !ok || p.SchoolID != schoolID || p.ParentUserID != parentUserID {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) GetFamilyAIPackByNo(_ context.Context, orderNo string) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.familyPacks {
		if p.OrderNo == orderNo {
			cp := p
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *stubBillingStore) ActivateFamilyAIPack(_ context.Context, in repository.ActivateFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, p := range s.familyPacks {
		if p.OrderNo == in.OrderNo {
			if p.Status == "active" {
				cp := p
				return &cp, nil
			}
			paidAt := in.PaidAt.UTC().Format(time.RFC3339)
			p.Status = "active"
			p.ProviderTradeNo = in.ProviderTradeNo
			p.PaidAt = &paidAt
			p.ExpiresAt = in.ExpiresAt.UTC().Format(time.RFC3339)
			s.familyPacks[id] = p
			cp := p
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
}

func (s *stubBillingStore) RefundFamilyAIPack(_ context.Context, in repository.RefundFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[in.PackID]
	if !ok || p.SchoolID != in.SchoolID || p.ParentUserID != in.ParentUserID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	refAt := in.RefundedAt.UTC().Format(time.RFC3339)
	p.Status = "refunded"
	p.RefundedAt = &refAt
	p.RefundReason = in.RefundReason
	p.GatewayRefundID = in.GatewayRefundID
	p.RemainingTokens = 0
	s.familyPacks[in.PackID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) ReserveFamilyAIPackTokens(_ context.Context, _ repository.ReserveFamilyAIPackInput) (string, bool, error) {
	return "", false, nil
}

func (s *stubBillingStore) ReleaseFamilyAIPackReservation(_ context.Context, _ string) error {
	return nil
}

func (s *stubBillingStore) DeductFamilyAIPackTokens(_ context.Context, _ repository.DeductFamilyAIPackInput) (int64, error) {
	return 0, nil
}

func (s *stubBillingStore) ListParentFamilyAIPacks(_ context.Context, _, _ string, _ int) ([]repository.FamilyAIPack, error) {
	return nil, nil
}

func (s *stubBillingStore) GetUserActiveFamilyPackSummary(_ context.Context, _, _, _ string, _ time.Time) (int64, int, error) {
	return 0, 0, nil
}

func (s *stubBillingStore) IsParentLinkedToStudentInSchool(_ context.Context, _, _, _ string) (bool, error) {
	return true, nil
}

func (s *stubBillingStore) ListStudentLinkedParentIDs(_ context.Context, _, _ string) ([]string, error) {
	return []string{"par_1"}, nil
}

func (s *stubBillingStore) DispatchBillingNotifications(_ context.Context, _ []repository.NotificationInput) {}

func TestBillingProrationSameCycleAndCycleSwitch(t *testing.T) {
	store := newStubBillingStore()
	now := time.Date(2026, 6, 16, 0, 0, 0, 0, time.UTC)
	periodStart := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	periodEnd := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	store.plans["sch_1"] = repository.SchoolPlan{
		SchoolID:           "sch_1",
		PlanCode:           "campus_standard",
		PlanName:           "智慧校园标准版",
		MaxSeats:           500,
		Status:             "active",
		BillingCycle:       "monthly",
		CurrentPeriodStart: &periodStart,
		CurrentPeriodEnd:   &periodEnd,
		UnitPriceCents:     1200,
		Currency:           "CNY",
	}

	svc := NewBillingService(store, NewMockSignedPaymentGateway("sec"))
	svc.now = func() time.Time { return now }
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin", DisplayName: "王校长"}

	// 1. 同周期（月付）升档至旗舰版 500 席位（剩余 15/30 天）
	previewSame, err := svc.PreviewSchoolOrder(context.Background(), admin, SchoolOrderPreviewInput{
		PlanCode:     "campus_pro",
		BillingCycle: "monthly",
		SeatCount:    500,
	})
	if err != nil {
		t.Fatalf("PreviewSchoolOrder same cycle failed: %v", err)
	}
	if !previewSame.KeepPeriodEnd {
		t.Fatalf("expected KeepPeriodEnd=true for same-cycle upgrade")
	}
	if previewSame.ProrationRemainingDays != 15 {
		t.Fatalf("expected 15 remaining days, got %d", previewSame.ProrationRemainingDays)
	}
	// 旧套餐月费 500*1200=600000 分，剩余 15/30 = 300000 分；新套餐 500*2400=1200000 分，剩余 15/30 = 600000 分，应付差价 = 300000 分
	if previewSame.ProrationCreditCents != 300000 || previewSame.TotalCents != 300000 {
		t.Fatalf("unexpected same-cycle proration: credit=%d total=%d", previewSame.ProrationCreditCents, previewSame.TotalCents)
	}

	// 2. 月付切换年付：抵扣剩余 15 天残值 300000 分，开启新一年周期（KeepPeriodEnd=false）
	previewAnnual, err := svc.PreviewSchoolOrder(context.Background(), admin, SchoolOrderPreviewInput{
		PlanCode:     "campus_standard",
		BillingCycle: "annual",
		SeatCount:    500,
	})
	if err != nil {
		t.Fatalf("PreviewSchoolOrder monthly->annual failed: %v", err)
	}
	if previewAnnual.KeepPeriodEnd {
		t.Fatalf("expected KeepPeriodEnd=false for monthly->annual switch")
	}
	// 年付 500*1200*12 = 7200000 分，8折优惠 1440000 分，净价 5760000 分，再抵扣 300000 分 = 5460000 分
	if previewAnnual.ProrationCreditCents != 300000 || previewAnnual.TotalCents != 5460000 {
		t.Fatalf("unexpected monthly->annual proration: credit=%d total=%d", previewAnnual.ProrationCreditCents, previewAnnual.TotalCents)
	}
}

func TestScheduledDowngradeSettlementAndRefundWindows(t *testing.T) {
	store := newStubBillingStore()
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	periodStart := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC).Format(time.RFC3339)
	periodEnd := time.Date(2026, 6, 2, 12, 0, 0, 0, time.UTC).Format(time.RFC3339)
	store.plans["sch_1"] = repository.SchoolPlan{
		SchoolID:           "sch_1",
		PlanCode:           "campus_pro",
		PlanName:           "校园旗舰版",
		MaxSeats:           1000,
		Status:             "active",
		BillingCycle:       "monthly",
		CurrentPeriodStart: &periodStart,
		CurrentPeriodEnd:   &periodEnd,
	}

	svc := NewBillingService(store, NewMockSignedPaymentGateway("sec"))
	svc.now = func() time.Time { return now }
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin"}

	targetTier := "campus_standard"
	targetSeats := 500
	schedPlan, err := svc.SchedulePlanChange(context.Background(), admin, SchedulePlanChangeRequest{
		CancelAtPeriodEnd: true,
		TargetPlanCode:    &targetTier,
		TargetSeatLimit:   &targetSeats,
	})
	if err != nil || !schedPlan.CancelAtPeriodEnd {
		t.Fatalf("SchedulePlanChange failed: err=%v plan=%+v", err, schedPlan)
	}

	// 到期前执行结算：不应提前降级
	appliedEarly, err := svc.ProcessDueScheduledPlanChanges(context.Background())
	if err != nil || len(appliedEarly) != 0 {
		t.Fatalf("expected 0 early applied changes, got %d err=%v", len(appliedEarly), err)
	}

	// 推进时钟至周期到期后：自动结算降级
	svc.now = func() time.Time { return now.Add(48 * time.Hour) }
	appliedDue, err := svc.ProcessDueScheduledPlanChanges(context.Background())
	if err != nil || len(appliedDue) != 1 || appliedDue[0].ToPlanCode != "campus_standard" || appliedDue[0].MaxSeats != 500 {
		t.Fatalf("expected 1 due scheduled downgrade applied, got %+v err=%v", appliedDue, err)
	}

	// 退款窗口超期校验 & 家庭加量包已使用拒绝退款校验
	paidAtOld := now.Add(-10 * 24 * time.Hour).Format(time.RFC3339)
	store.orders["ord_old"] = repository.SchoolBillingOrder{
		ID:            "ord_old",
		SchoolID:      "sch_1",
		OrderNo:       "ORD-OLD-1",
		PaymentMethod: "online",
		TotalCents:    10000,
		Status:        "paid",
		PaidAt:        &paidAtOld,
	}
	_, err = svc.RefundBillingOrder(context.Background(), admin, "ord_old", RefundBillingOrderRequest{Reason: "超期退款测试"})
	if err == nil || !strings.Contains(err.Error(), "退款窗口") {
		t.Fatalf("expected REFUND_WINDOW_EXPIRED error, got %v", err)
	}

	paidAtNow := now.Format(time.RFC3339)
	store.familyPacks["fpk_used"] = repository.FamilyAIPack{
		ID:           "fpk_used",
		SchoolID:     "sch_1",
		ParentUserID: "par_1",
		OrderNo:      "FAM-USED-1",
		TotalTokens:  200000,
		UsedTokens:   5000,
		PriceCents:   1990,
		Status:       "active",
		PaidAt:       &paidAtNow,
	}
	parent := &auth.AuthUser{ID: "par_1", SchoolID: "sch_1", Role: "parent"}
	_, err = svc.RefundFamilyAIPack(context.Background(), parent, "fpk_used", RefundFamilyPackRequest{Reason: "已使用退款测试"})
	if err == nil || !strings.Contains(err.Error(), "已开始消耗") {
		t.Fatalf("expected FAMILY_PACK_ALREADY_USED error, got %v", err)
	}
}

func TestProductionUnconfiguredGatewayRefusesOnlineCheckoutButAllowsPO(t *testing.T) {
	gw := NewPaymentGatewayFromConfig(config.BillingConfig{
		Provider:            "",
		AllowSandboxGateway: false,
	}, "jwt-secret", true)
	if gw.IsConfigured() || gw.IsSandbox() {
		t.Fatalf("expected unconfigured non-sandbox production gateway, got configured=%v sandbox=%v provider=%s", gw.IsConfigured(), gw.IsSandbox(), gw.ProviderName())
	}

	store := newStubBillingStore()
	svc := NewBillingService(store, gw)
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin", DisplayName: "李主任"}

	if _, err := svc.CreateOnlineCheckoutOrder(context.Background(), admin, CreateSchoolCheckoutInput{
		PlanCode:     "campus_standard",
		BillingCycle: "annual",
		SeatCount:    300,
	}); err == nil || !strings.Contains(err.Error(), "对公采购报价单") {
		t.Fatalf("expected ONLINE_PAYMENT_UNAVAILABLE in production without keys, got %v", err)
	}

	poRes, err := svc.CreateCorporatePOOrder(context.Background(), admin, CreateCorporatePOInput{
		PlanCode:     "campus_standard",
		BillingCycle: "annual",
		SeatCount:    300,
	})
	if err != nil || poRes.Order == nil || poRes.Order.Status != "quote_issued" {
		t.Fatalf("expected corporate PO to remain available when online gateway unconfigured, err=%v res=%+v", err, poRes)
	}
}

func TestStripeAndAlipayAdaptersWithHTTPTest(t *testing.T) {
	// 1. Stripe Adapter
	stripeSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/checkout/sessions":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":  "cs_test_123",
				"url": "https://checkout.stripe.com/c/pay/cs_test_123",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/checkout/sessions/cs_test_123":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":             "cs_test_123",
				"payment_status": "paid",
				"amount_total":   9900,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/refunds":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "re_test_456",
				"status": "succeeded",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer stripeSrv.Close()

	stripeGW := NewStripePaymentGateway(StripeGatewayConfig{
		SecretKey:     "sk_test_mock",
		WebhookSecret: "whsec_mock",
		APIBaseURL:    stripeSrv.URL,
		ReturnBaseURL: "https://app.trieduos.local",
	})
	sess, err := stripeGW.CreateCheckout(context.Background(), "ORD-STRIPE-1", 9900, "CNY", "校园标准版")
	if err != nil || sess.ProviderTradeNo != "cs_test_123" || !strings.Contains(sess.CheckoutURL, "checkout.stripe.com") {
		t.Fatalf("Stripe CreateCheckout failed: err=%v sess=%+v", err, sess)
	}
	sig := stripeGW.SignWebhook("ORD-STRIPE-1", "cs_test_123", 9900)
	if !stripeGW.VerifyWebhookSignature("ORD-STRIPE-1", "cs_test_123", 9900, sig) {
		t.Fatalf("Stripe VerifyWebhookSignature failed")
	}
	status, err := stripeGW.QueryOrderStatus(context.Background(), "ORD-STRIPE-1", "cs_test_123")
	if err != nil || status.Status != "paid" {
		t.Fatalf("Stripe QueryOrderStatus failed: err=%v status=%+v", err, status)
	}
	refundRes, err := stripeGW.RefundPayment(context.Background(), "ORD-STRIPE-1", "cs_test_123", 9900, "test")
	if err != nil || refundRes.GatewayRefundID != "re_test_456" {
		t.Fatalf("Stripe RefundPayment failed: err=%v res=%+v", err, refundRes)
	}

	// 2. Alipay Adapter (RSA2 keypair)
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey failed: %v", err)
	}
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(privKey)})
	pubBytes, _ := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	pubPEM := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubBytes})

	alipaySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		method := r.FormValue("method")
		switch method {
		case "alipay.trade.refund":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"alipay_trade_refund_response": map[string]any{
					"code":     "10000",
					"msg":      "Success",
					"trade_no": "2026061600001",
				},
			})
		case "alipay.trade.query":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"alipay_trade_query_response": map[string]any{
					"code":         "10000",
					"trade_status": "TRADE_SUCCESS",
					"trade_no":     "2026061600001",
				},
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer alipaySrv.Close()

	alipayGW := NewAlipayPaymentGateway(AlipayGatewayConfig{
		AppID:         "2021000000000001",
		PrivateKey:    string(privPEM),
		PublicKey:     string(pubPEM),
		GatewayURL:    alipaySrv.URL,
		ReturnBaseURL: "https://app.trieduos.local",
	})
	aliSess, err := alipayGW.CreateCheckout(context.Background(), "ORD-ALI-1", 12800, "CNY", "校园标准版")
	if err != nil || !strings.Contains(aliSess.CheckoutURL, "alipay.trade.page.pay") || !strings.Contains(aliSess.CheckoutURL, "sign=") {
		t.Fatalf("Alipay CreateCheckout failed: err=%v sess=%+v", err, aliSess)
	}
	aliSig := alipayGW.SignWebhook("ORD-ALI-1", "2026061600001", 12800)
	if !alipayGW.VerifyWebhookSignature("ORD-ALI-1", "2026061600001", 12800, aliSig) {
		t.Fatalf("Alipay VerifyWebhookSignature failed")
	}
	aliStatus, err := alipayGW.QueryOrderStatus(context.Background(), "ORD-ALI-1", "2026061600001")
	if err != nil || aliStatus.Status != "paid" {
		t.Fatalf("Alipay QueryOrderStatus failed: err=%v status=%+v", err, aliStatus)
	}
	aliRefund, err := alipayGW.RefundPayment(context.Background(), "ORD-ALI-1", "2026061600001", 12800, "test")
	if err != nil || aliRefund.Status != "succeeded" {
		t.Fatalf("Alipay RefundPayment failed: err=%v res=%+v", err, aliRefund)
	}
}

func TestConcurrentWebhookIdempotency(t *testing.T) {
	store := newStubBillingStore()
	gw := NewMockSignedPaymentGateway("race-secret")
	svc := NewBillingService(store, gw)
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin", DisplayName: "陈校长"}

	checkout, err := svc.CreateOnlineCheckoutOrder(context.Background(), admin, CreateSchoolCheckoutInput{
		PlanCode:     "campus_standard",
		BillingCycle: "annual",
		SeatCount:    300,
	})
	if err != nil {
		t.Fatalf("CreateOnlineCheckoutOrder failed: %v", err)
	}

	const concurrency = 10
	var wg sync.WaitGroup
	errCh := make(chan error, concurrency)
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, wErr := svc.HandlePaymentWebhook(context.Background(), gw.ProviderName(), PaymentWebhookInput{
				OrderNo:         checkout.Order.OrderNo,
				ProviderTradeNo: checkout.Session.ProviderTradeNo,
				AmountCents:     checkout.Order.TotalCents,
				Signature:       checkout.Session.Signature,
			})
			if wErr != nil {
				errCh <- wErr
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for e := range errCh {
		t.Fatalf("concurrent webhook failed: %v", e)
	}
	if store.completions != 1 {
		t.Fatalf("expected exactly 1 atomic order completion under concurrency, got %d", store.completions)
	}
}
