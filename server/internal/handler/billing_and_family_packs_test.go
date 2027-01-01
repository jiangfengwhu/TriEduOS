package handler

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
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
	var periodStart, periodEnd *string
	if in.PeriodStart != nil {
		ts := in.PeriodStart.UTC().Format(time.RFC3339)
		periodStart = &ts
	}
	if in.PeriodEnd != nil {
		ts := in.PeriodEnd.UTC().Format(time.RFC3339)
		periodEnd = &ts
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
		PeriodStart:            periodStart,
		PeriodEnd:              periodEnd,
		BuyerUserID:            &buyer,
		BuyerName:              in.BuyerName,
		CreatedAt:              now,
		UpdatedAt:              now,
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

func (m *memBillingStore) GetBillingOrderByID(_ context.Context, orderID string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok {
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

func (m *memBillingStore) ListCorporatePOOrdersForReview(_ context.Context, filter repository.CorporatePOReviewFilter) ([]repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for i := len(m.orderList) - 1; i >= 0; i-- {
		o := m.orders[m.orderList[i]]
		if o.PaymentMethod != "corporate_po" {
			continue
		}
		if filter.SchoolID != "" && o.SchoolID != filter.SchoolID {
			continue
		}
		if filter.Status != "" && o.Status != filter.Status {
			continue
		}
		out = append(out, o)
		if filter.Limit > 0 && len(out) >= filter.Limit {
			break
		}
	}
	return out, nil
}

func (m *memBillingStore) SubmitOrderPaymentProof(_ context.Context, schoolID, orderID, proofRef, proofNote, submittedBy string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或状态异常")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	o.PaymentProofRef = proofRef
	o.PaymentProofNote = proofNote
	if submittedBy != "" {
		sb := submittedBy
		o.ProofSubmittedBy = &sb
	}
	o.ProofSubmittedAt = &now
	o.ProofRejectionReason = ""
	o.Status = "proof_submitted"
	o.UpdatedAt = now
	m.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) RejectOrderPaymentProof(_ context.Context, in repository.RejectOrderPaymentProofInput) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID || o.Status != "proof_submitted" {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或当前不处于待财务核验状态")
	}
	ts := in.RejectedAt.UTC().Format(time.RFC3339)
	rb := in.RejectedBy
	o.Status = "proof_rejected"
	o.ProofRejectedAt = &ts
	o.ProofRejectedBy = &rb
	o.ProofRejectionReason = in.Reason
	o.FinanceReviewedBy = &rb
	o.FinanceReviewedAt = &ts
	o.ProofRejectionHistory = append(o.ProofRejectionHistory, repository.CorporateProofRejectionRecord{
		RejectedAt:       ts,
		RejectedBy:       in.RejectedBy,
		RejectedByName:   in.RejectedByName,
		Reason:           in.Reason,
		RejectedProofRef: o.PaymentProofRef,
	})
	o.UpdatedAt = ts
	m.orders[in.OrderID] = o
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
	if in.FinanceReviewedBy != "" {
		frb := in.FinanceReviewedBy
		o.FinanceReviewedBy = &frb
	}
	if in.FinanceReviewedAt != nil && !in.FinanceReviewedAt.IsZero() {
		fra := in.FinanceReviewedAt.UTC().Format(time.RFC3339)
		o.FinanceReviewedAt = &fra
	}
	if in.BankTransactionNo != "" {
		o.BankTransactionNo = in.BankTransactionNo
	}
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
	vPayload := map[string]any{
		"orderNo":       o.OrderNo,
		"paymentMethod": o.PaymentMethod,
	}
	if in.FinanceReviewedBy != "" {
		vPayload["financeReviewedBy"] = in.FinanceReviewedBy
	}
	if in.BankTransactionNo != "" {
		vPayload["bankTransactionNo"] = in.BankTransactionNo
	}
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
		Payload:      vPayload,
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

func (m *memBillingStore) GetSchoolPlanForBilling(ctx context.Context, schoolID string) (*repository.SchoolPlan, error) {
	return m.planStore.GetSchoolPlan(ctx, schoolID)
}

func (m *memBillingStore) ScheduleSchoolPlanChange(ctx context.Context, in repository.SchedulePlanChangeInput) (*repository.SchoolPlan, error) {
	plan, err := m.planStore.GetSchoolPlan(ctx, in.SchoolID)
	if err != nil {
		return nil, err
	}
	if plan == nil {
		return nil, apierror.NotFound("PLAN_NOT_FOUND", "学校套餐不存在")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	reqBy := in.RequestedBy
	plan.CancelAtPeriodEnd = in.CancelAtPeriodEnd
	plan.ScheduledPlanTier = in.ScheduledPlanTier
	plan.ScheduledSeatLimit = in.ScheduledSeatLimit
	plan.ScheduledBillingCycle = in.ScheduledBillingCycle
	plan.ScheduledChangeRequestedAt = &now
	plan.ScheduledChangeRequestedBy = &reqBy
	m.planStore.mu.Lock()
	m.planStore.plans[in.SchoolID] = *plan
	m.planStore.mu.Unlock()
	cp := *plan
	return &cp, nil
}

func (m *memBillingStore) RevokeSchoolPlanChange(ctx context.Context, schoolID, _ string) (*repository.SchoolPlan, error) {
	plan, err := m.planStore.GetSchoolPlan(ctx, schoolID)
	if err != nil {
		return nil, err
	}
	if plan == nil {
		return nil, apierror.NotFound("PLAN_NOT_FOUND", "学校套餐不存在")
	}
	plan.CancelAtPeriodEnd = false
	plan.ScheduledPlanTier = nil
	plan.ScheduledSeatLimit = nil
	plan.ScheduledBillingCycle = nil
	plan.ScheduledChangeRequestedAt = nil
	plan.ScheduledChangeRequestedBy = nil
	m.planStore.mu.Lock()
	m.planStore.plans[schoolID] = *plan
	m.planStore.mu.Unlock()
	cp := *plan
	return &cp, nil
}

func (m *memBillingStore) ApplyDueScheduledPlanChanges(_ context.Context, now time.Time) ([]repository.AppliedScheduledPlanChange, error) {
	m.planStore.mu.Lock()
	defer m.planStore.mu.Unlock()
	applied := make([]repository.AppliedScheduledPlanChange, 0)
	for sid, p := range m.planStore.plans {
		if !p.CancelAtPeriodEnd && p.ScheduledPlanTier == nil {
			continue
		}
		if p.CurrentPeriodEnd == nil {
			continue
		}
		endTime, err := time.Parse(time.RFC3339, *p.CurrentPeriodEnd)
		if err != nil || endTime.After(now) {
			continue
		}
		fromCode := p.PlanCode
		toCode := "free"
		toName := "基础免费版"
		toSeats := 100
		if p.ScheduledPlanTier != nil && *p.ScheduledPlanTier != "" {
			toCode = *p.ScheduledPlanTier
			if toCode == "campus_standard" {
				toName = "校园标准版"
				toSeats = 300
			}
		}
		if p.ScheduledSeatLimit != nil && *p.ScheduledSeatLimit > 0 {
			toSeats = *p.ScheduledSeatLimit
		}
		p.PlanCode = toCode
		p.PlanName = toName
		p.MaxSeats = toSeats
		p.CancelAtPeriodEnd = false
		p.ScheduledPlanTier = nil
		p.ScheduledSeatLimit = nil
		p.ScheduledBillingCycle = nil
		p.ScheduledChangeRequestedAt = nil
		p.ScheduledChangeRequestedBy = nil
		m.planStore.plans[sid] = p
		applied = append(applied, repository.AppliedScheduledPlanChange{
			SchoolID:     sid,
			FromPlanCode: fromCode,
			ToPlanCode:   toCode,
			MaxSeats:     toSeats,
		})
	}
	return applied, nil
}

func (m *memBillingStore) SanitizeInvalidScheduledPlanChanges(_ context.Context) ([]repository.SanitizedScheduledPlanChange, error) {
	return nil, nil
}

func (m *memBillingStore) UpdateOrderCheckoutSession(_ context.Context, schoolID, orderID, provider, providerTradeNo, checkoutURL string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, nil
	}
	o.PaymentProvider = provider
	o.ProviderTradeNo = providerTradeNo
	o.CheckoutURL = checkoutURL
	m.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) CancelBillingOrder(_ context.Context, schoolID, orderID, cancelledBy, reason string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if o.Status != "pending_payment" && o.Status != "quote_issued" {
		return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "当前状态不允许取消")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	cb := cancelledBy
	o.Status = "cancelled"
	o.CancelledAt = &now
	o.CancelledBy = &cb
	o.CancelReason = reason
	o.UpdatedAt = now
	m.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) BeginBillingOrderRefund(_ context.Context, in repository.BeginBillingOrderRefundInput) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	switch o.Status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "该订单已完成退款，请勿重复操作")
	case "refund_pending":
		return nil, apierror.Conflict("ORDER_REFUND_IN_PROGRESS", "该订单退款正在处理中")
	case "paid":
	default:
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不是已支付状态")
	}
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if in.RefundWindow > 0 && o.PaidAt != nil {
		if paidAt, err := time.Parse(time.RFC3339, *o.PaidAt); err == nil && now.Sub(paidAt) > in.RefundWindow {
			return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "超过退款窗口")
		}
	}
	idemKey := strings.TrimSpace(o.RefundIdempotencyKey)
	if idemKey == "" {
		idemKey = strings.TrimSpace(in.RefundIdempotencyKey)
	}
	if idemKey == "" {
		idemKey = "rfnd_ord_" + strings.TrimSpace(o.OrderNo)
	}
	reqAt := now.Format(time.RFC3339)
	rb := in.RefundedBy
	o.Status = "refund_pending"
	o.RefundedBy = &rb
	if in.RefundAmountCents > 0 {
		o.RefundAmountCents = in.RefundAmountCents
	} else {
		o.RefundAmountCents = o.TotalCents
	}
	o.RefundReason = in.RefundReason
	o.RefundIdempotencyKey = idemKey
	o.RefundRequestedAt = &reqAt
	o.UpdatedAt = reqAt
	m.orders[in.OrderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) CompleteBillingOrderRefund(ctx context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	m.mu.Lock()
	o, ok := m.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		m.mu.Unlock()
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if o.Status == "refunded" {
		m.mu.Unlock()
		plan, _ := m.planStore.GetSchoolPlan(ctx, in.SchoolID)
		cp := o
		return &repository.RefundBillingOrderResult{Order: &cp, Plan: plan}, nil
	}
	if o.Status != "refund_pending" {
		m.mu.Unlock()
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不处于退款处理中状态")
	}
	refAt := in.RefundedAt.UTC().Format(time.RFC3339)
	if in.RefundedBy != "" {
		rb := in.RefundedBy
		o.RefundedBy = &rb
	}
	o.Status = "refunded"
	o.RefundedAt = &refAt
	if in.RefundAmountCents > 0 {
		o.RefundAmountCents = in.RefundAmountCents
	}
	if in.RefundReason != "" {
		o.RefundReason = in.RefundReason
	}
	if in.GatewayRefundID != "" {
		o.GatewayRefundID = in.GatewayRefundID
	}
	o.UpdatedAt = refAt
	m.orders[in.OrderID] = o

	for i := range m.vouchers[in.OrderID] {
		m.vouchers[in.OrderID][i].Status = "void"
	}
	m.mu.Unlock()

	var plan *repository.SchoolPlan
	if in.RollbackToFree {
		plan, _ = m.planStore.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
			SchoolID:               in.SchoolID,
			PlanCode:               "free",
			PlanName:               "校园免费版",
			MaxSeats:               60,
			DefaultDailyTokenLimit: 150000,
			Status:                 "active",
			BillingCycle:           "monthly",
			Currency:               "CNY",
			UpdatedBy:              in.RefundedBy,
		})
	}
	cp := o
	return &repository.RefundBillingOrderResult{Order: &cp, Plan: plan}, nil
}

func (m *memBillingStore) RollbackBillingOrderRefundPending(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.orders[orderID]
	if !ok || o.SchoolID != schoolID || o.Status != "refund_pending" {
		return nil, nil
	}
	o.Status = "paid"
	o.RefundedBy = nil
	o.RefundAmountCents = 0
	o.RefundReason = ""
	o.RefundIdempotencyKey = ""
	o.RefundRequestedAt = nil
	m.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (m *memBillingStore) ListStaleRefundPendingOrders(_ context.Context, olderThan time.Time, limit int) ([]repository.SchoolBillingOrder, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for _, o := range m.orders {
		if o.Status != "refund_pending" {
			continue
		}
		if o.RefundRequestedAt != nil {
			if ts, err := time.Parse(time.RFC3339, *o.RefundRequestedAt); err == nil && ts.After(olderThan.UTC()) {
				continue
			}
		}
		out = append(out, o)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (m *memBillingStore) RefundBillingOrderAndRollbackPlan(ctx context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	m.mu.Lock()
	o, ok := m.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		m.mu.Unlock()
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if o.Status != "paid" {
		m.mu.Unlock()
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不是已支付状态")
	}
	refAt := in.RefundedAt.UTC().Format(time.RFC3339)
	rb := in.RefundedBy
	o.Status = "refunded"
	o.RefundedAt = &refAt
	o.RefundedBy = &rb
	o.RefundAmountCents = in.RefundAmountCents
	o.RefundReason = in.RefundReason
	o.GatewayRefundID = in.GatewayRefundID
	o.UpdatedAt = refAt
	m.orders[in.OrderID] = o

	for i := range m.vouchers[in.OrderID] {
		m.vouchers[in.OrderID][i].Status = "voided"
	}
	m.mu.Unlock()

	var plan *repository.SchoolPlan
	if in.RollbackToFree {
		plan, _ = m.planStore.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
			SchoolID:               in.SchoolID,
			PlanCode:               "free",
			PlanName:               "基础免费版",
			MaxSeats:               100,
			DefaultDailyTokenLimit: 20000,
			Status:                 "active",
			BillingCycle:           "monthly",
			Currency:               "CNY",
			UpdatedBy:              in.RefundedBy,
		})
	}
	cp := o
	return &repository.RefundBillingOrderResult{Order: &cp, Plan: plan}, nil
}

func (m *memBillingStore) GetFamilyAIPackByID(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.familyPacks {
		if p.ID == packID && p.SchoolID == schoolID && p.ParentUserID == parentUserID {
			cp := p
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memBillingStore) GetFamilyAIPackByNo(_ context.Context, orderNo string) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.familyPacks {
		if p.OrderNo == orderNo {
			cp := p
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memBillingStore) ActivateFamilyAIPack(_ context.Context, in repository.ActivateFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		if m.familyPacks[i].OrderNo == in.OrderNo {
			if m.familyPacks[i].Status == "active" {
				cp := m.familyPacks[i]
				return &cp, nil
			}
			if m.familyPacks[i].Status != "pending" {
				return nil, apierror.Conflict("FAMILY_PACK_STATE_INVALID", "家庭 AI 加量包状态不允许激活")
			}
			paidAt := in.PaidAt.UTC().Format(time.RFC3339)
			m.familyPacks[i].Status = "active"
			m.familyPacks[i].ProviderTradeNo = in.ProviderTradeNo
			m.familyPacks[i].PaidAt = &paidAt
			m.familyPacks[i].ExpiresAt = in.ExpiresAt.UTC().Format(time.RFC3339)
			cp := m.familyPacks[i]
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭加量包不存在")
}

func (m *memBillingStore) CancelFamilyAIPack(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.ID == packID && p.SchoolID == schoolID && p.ParentUserID == parentUserID {
			if p.Status != "pending" {
				if p.Status == "active" {
					return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "该家庭 AI 加量包订单已支付生效，无法取消")
				}
				return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待支付状态的家庭 AI 加量包订单允许取消")
			}
			p.Status = "cancelled"
			p.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			cp := *p
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭 AI 加量包订单不存在")
}

func (m *memBillingStore) BeginFamilyAIPackRefund(_ context.Context, in repository.BeginFamilyAIPackRefundInput) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.ID == in.PackID && p.SchoolID == in.SchoolID && p.ParentUserID == in.ParentUserID {
			switch p.Status {
			case "refunded":
				return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "已完成退款")
			case "refund_pending":
				return nil, apierror.Conflict("FAMILY_PACK_REFUND_IN_PROGRESS", "退款处理中")
			case "active":
			default:
				return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "非生效状态")
			}
			if p.UsedTokens > 0 {
				return nil, apierror.Conflict("FAMILY_PACK_ALREADY_USED", "家庭加量包已使用")
			}
			now := in.RequestedAt.UTC()
			if now.IsZero() {
				now = time.Now().UTC()
			}
			if in.RefundWindow > 0 && p.PaidAt != nil {
				if paidAt, err := time.Parse(time.RFC3339, *p.PaidAt); err == nil && now.Sub(paidAt) > in.RefundWindow {
					return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "超过退款窗口")
				}
			}
			idemKey := strings.TrimSpace(p.RefundIdempotencyKey)
			if idemKey == "" {
				idemKey = strings.TrimSpace(in.RefundIdempotencyKey)
			}
			if idemKey == "" {
				idemKey = "rfnd_fpk_" + strings.TrimSpace(p.OrderNo)
			}
			reqAt := now.Format(time.RFC3339)
			p.Status = "refund_pending"
			p.RefundReason = in.RefundReason
			p.RefundIdempotencyKey = idemKey
			p.RefundRequestedAt = &reqAt
			cp := *p
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭加量包不存在")
}

func (m *memBillingStore) CompleteFamilyAIPackRefund(_ context.Context, in repository.RefundFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.ID == in.PackID && p.SchoolID == in.SchoolID && p.ParentUserID == in.ParentUserID {
			if p.Status == "refunded" {
				cp := *p
				return &cp, nil
			}
			if p.Status != "refund_pending" {
				return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "不处于退款处理中状态")
			}
			refAt := in.RefundedAt.UTC().Format(time.RFC3339)
			p.Status = "refunded"
			p.RefundedAt = &refAt
			if in.RefundReason != "" {
				p.RefundReason = in.RefundReason
			}
			if in.GatewayRefundID != "" {
				p.GatewayRefundID = in.GatewayRefundID
			}
			p.RemainingTokens = 0
			cp := *p
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭加量包不存在")
}

func (m *memBillingStore) RollbackFamilyAIPackRefundPending(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.ID == packID && p.SchoolID == schoolID && p.ParentUserID == parentUserID && p.Status == "refund_pending" {
			p.Status = "active"
			p.RefundReason = ""
			p.RefundIdempotencyKey = ""
			p.RefundRequestedAt = nil
			cp := *p
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memBillingStore) ListStaleRefundPendingFamilyAIPacks(_ context.Context, olderThan time.Time, limit int) ([]repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.FamilyAIPack, 0)
	for _, p := range m.familyPacks {
		if p.Status != "refund_pending" {
			continue
		}
		if p.RefundRequestedAt != nil {
			if ts, err := time.Parse(time.RFC3339, *p.RefundRequestedAt); err == nil && ts.After(olderThan.UTC()) {
				continue
			}
		}
		out = append(out, p)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (m *memBillingStore) RefundFamilyAIPack(_ context.Context, in repository.RefundFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.ID == in.PackID && p.SchoolID == in.SchoolID && p.ParentUserID == in.ParentUserID {
			if p.UsedTokens > 0 {
				return nil, apierror.Conflict("FAMILY_PACK_ALREADY_USED", "家庭加量包已使用")
			}
			refAt := in.RefundedAt.UTC().Format(time.RFC3339)
			p.Status = "refunded"
			p.RefundedAt = &refAt
			p.RefundReason = in.RefundReason
			p.GatewayRefundID = in.GatewayRefundID
			p.RemainingTokens = 0
			cp := *p
			return &cp, nil
		}
	}
	return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭加量包不存在")
}

func (m *memBillingStore) ReserveFamilyAIPackTokens(_ context.Context, in repository.ReserveFamilyAIPackInput) (string, bool, error) {
	rem, _, err := m.GetUserActiveFamilyPackSummary(context.Background(), in.SchoolID, in.UserID, in.UserRole, in.Now)
	if err != nil || rem <= 0 {
		return "", false, err
	}
	return "fpres_mem_" + in.RequestID, true, nil
}

func (m *memBillingStore) ReleaseFamilyAIPackReservation(_ context.Context, _ string) error {
	return nil
}

func (m *memBillingStore) DeductFamilyAIPackTokens(_ context.Context, in repository.DeductFamilyAIPackInput) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if in.Tokens <= 0 {
		return 0, nil
	}
	remaining := in.Tokens
	var deducted int64
	for i := range m.familyPacks {
		p := &m.familyPacks[i]
		if p.SchoolID != in.SchoolID || p.Status != "active" || p.RemainingTokens <= 0 {
			continue
		}
		matched := false
		if in.UserRole == "parent" && p.ParentUserID == in.UserID {
			matched = true
		} else if in.UserRole == "student" {
			if p.StudentUserID != nil && *p.StudentUserID == in.UserID {
				matched = true
			} else if p.StudentUserID == nil {
				for _, pid := range m.parentLinks[in.UserID] {
					if pid == p.ParentUserID {
						matched = true
						break
					}
				}
			}
		}
		if !matched {
			continue
		}
		take := min(remaining, p.RemainingTokens)
		p.UsedTokens += take
		p.RemainingTokens = max(p.TotalTokens-p.UsedTokens, 0)
		if p.UsedTokens >= p.TotalTokens {
			p.Status = "exhausted"
		}
		deducted += take
		remaining -= take
		if remaining <= 0 {
			break
		}
	}
	return deducted, nil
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

	// 4. 对公采购单全流程：创建报价单 -> 上传付款回单 -> 拦截校管自确认(403) -> 平台财务驳回 -> 校管重提 -> 平台财务确认生效至旗舰版 1000 席位
	platformFinanceBearer := msBearer("fin_platform_01", "", auth.RolePlatformFinance)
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

	reqProof := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+poResp.Order.ID+"/proof", bytes.NewBufferString(`{"proofRef":"ICBC-BAD-001","proofNote":"首次上传回单"}`))
	reqProof.Header.Set("Authorization", adminABearer)
	reqProof.Header.Set("Content-Type", "application/json")
	wProof := httptest.NewRecorder()
	r.ServeHTTP(wProof, reqProof)
	if wProof.Code != http.StatusOK {
		t.Fatalf("POST proof status=%d body=%s", wProof.Code, wProof.Body.String())
	}

	// 4a. 普通租户学校 admin 调用原确认接口与新平台财务接口一律返回 403，且不变更套餐
	reqSelfConfirm := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+poResp.Order.ID+"/confirm", bytes.NewBufferString(`{}`))
	reqSelfConfirm.Header.Set("Authorization", adminABearer)
	reqSelfConfirm.Header.Set("Content-Type", "application/json")
	wSelfConfirm := httptest.NewRecorder()
	r.ServeHTTP(wSelfConfirm, reqSelfConfirm)
	if wSelfConfirm.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when school admin self-confirms PO via legacy endpoint, got %d body=%s", wSelfConfirm.Code, wSelfConfirm.Body.String())
	}

	reqAdminHitPF := httptest.NewRequest(http.MethodPost, "/api/platform/finance/billing/corporate-orders/"+poResp.Order.ID+"/confirm", bytes.NewBufferString(`{"bankTransactionNo":"BANK-FAKE-1"}`))
	reqAdminHitPF.Header.Set("Authorization", adminABearer)
	reqAdminHitPF.Header.Set("Content-Type", "application/json")
	wAdminHitPF := httptest.NewRecorder()
	r.ServeHTTP(wAdminHitPF, reqAdminHitPF)
	if wAdminHitPF.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when school admin calls platform finance confirm endpoint, got %d body=%s", wAdminHitPF.Code, wAdminHitPF.Body.String())
	}

	reqAdminQueue := httptest.NewRequest(http.MethodGet, "/api/platform/finance/billing/corporate-orders", nil)
	reqAdminQueue.Header.Set("Authorization", adminABearer)
	wAdminQueue := httptest.NewRecorder()
	r.ServeHTTP(wAdminQueue, reqAdminQueue)
	if wAdminQueue.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when school admin queries platform finance queue, got %d body=%s", wAdminQueue.Code, wAdminQueue.Body.String())
	}

	// 4b. 独立平台财务查看审核队列并驳回无效回单
	reqPFQueue := httptest.NewRequest(http.MethodGet, "/api/platform/finance/billing/corporate-orders?status=proof_submitted", nil)
	reqPFQueue.Header.Set("Authorization", platformFinanceBearer)
	wPFQueue := httptest.NewRecorder()
	r.ServeHTTP(wPFQueue, reqPFQueue)
	if wPFQueue.Code != http.StatusOK || !bytes.Contains(wPFQueue.Body.Bytes(), []byte(poResp.Order.ID)) {
		t.Fatalf("expected 200 platform finance queue containing PO, got %d body=%s", wPFQueue.Code, wPFQueue.Body.String())
	}

	reqReject := httptest.NewRequest(http.MethodPost, "/api/platform/finance/billing/corporate-orders/"+poResp.Order.ID+"/reject-proof", bytes.NewBufferString(`{"reason":"回单号模糊，请重新上传银行电子回单"}`))
	reqReject.Header.Set("Authorization", platformFinanceBearer)
	reqReject.Header.Set("Content-Type", "application/json")
	wReject := httptest.NewRecorder()
	r.ServeHTTP(wReject, reqReject)
	if wReject.Code != http.StatusOK || !bytes.Contains(wReject.Body.Bytes(), []byte("proof_rejected")) {
		t.Fatalf("POST reject-proof status=%d body=%s", wReject.Code, wReject.Body.String())
	}

	// 4c. 学校管理员重新上传有效回单，独立平台财务填写核验银行流水号确认生效
	reqReProof := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+poResp.Order.ID+"/proof", bytes.NewBufferString(`{"proofRef":"ICBC-20261228-9988","proofNote":"学校财务对公转账回单（重传）"}`))
	reqReProof.Header.Set("Authorization", adminABearer)
	reqReProof.Header.Set("Content-Type", "application/json")
	wReProof := httptest.NewRecorder()
	r.ServeHTTP(wReProof, reqReProof)
	if wReProof.Code != http.StatusOK {
		t.Fatalf("POST resubmit proof status=%d body=%s", wReProof.Code, wReProof.Body.String())
	}

	reqConfirmPO := httptest.NewRequest(http.MethodPost, "/api/platform/finance/billing/corporate-orders/"+poResp.Order.ID+"/confirm", bytes.NewBufferString(`{"bankTransactionNo":"ICBC-TXN-20261228-998811","reviewNote":"已核对企业网银到账"}`))
	reqConfirmPO.Header.Set("Authorization", platformFinanceBearer)
	reqConfirmPO.Header.Set("Content-Type", "application/json")
	wConfirmPO := httptest.NewRecorder()
	r.ServeHTTP(wConfirmPO, reqConfirmPO)
	if wConfirmPO.Code != http.StatusOK {
		t.Fatalf("POST platform finance confirm PO status=%d body=%s", wConfirmPO.Code, wConfirmPO.Body.String())
	}
	if !bytes.Contains(wConfirmPO.Body.Bytes(), []byte("fin_platform_01")) || !bytes.Contains(wConfirmPO.Body.Bytes(), []byte("ICBC-TXN-20261228-998811")) {
		t.Fatalf("expected finance reviewer and bankTransactionNo in confirm response, got %s", wConfirmPO.Body.String())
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
	var parBuyResp service.FamilyAIPackCheckoutResponse
	_ = json.Unmarshal(wParBuy.Body.Bytes(), &parBuyResp)
	if parBuyResp.Pack == nil || parBuyResp.Pack.Status != "pending" || parBuyResp.Session == nil {
		t.Fatalf("expected pending family pack with checkout session before webhook, got %+v", parBuyResp)
	}

	// 未经过 Webhook 验签前，pending 状态的家庭加量包不应生效
	reqQuotaPending := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqQuotaPending.Header.Set("Authorization", parentABearer)
	wQuotaPending := httptest.NewRecorder()
	r.ServeHTTP(wQuotaPending, reqQuotaPending)
	var qPending MyAIQuotaResponse
	_ = json.Unmarshal(wQuotaPending.Body.Bytes(), &qPending)
	if !qPending.Exceeded || qPending.FamilyPackRemainingTokens != 0 {
		t.Fatalf("expected pending family pack not to grant tokens before webhook, got %+v", qPending)
	}

	// 通过签名 Webhook 激活家庭 AI 加量包
	famWebhookBody, _ := json.Marshal(service.PaymentWebhookInput{
		OrderNo:         parBuyResp.Pack.OrderNo,
		ProviderTradeNo: parBuyResp.Session.ProviderTradeNo,
		AmountCents:     parBuyResp.Pack.PriceCents,
		Signature:       parBuyResp.Session.Signature,
	})
	reqFamWh := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(famWebhookBody))
	reqFamWh.Header.Set("Content-Type", "application/json")
	wFamWh := httptest.NewRecorder()
	r.ServeHTTP(wFamWh, reqFamWh)
	if wFamWh.Code != http.StatusOK {
		t.Fatalf("expected 200 on family pack webhook activation, got %d body=%s", wFamWh.Code, wFamWh.Body.String())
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

	// 7. 生命周期接口闭环：变档预览、预约期末降级/撤销、取消未支付订单、退款学校订单与未使用家庭加量包
	reqPreview := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/preview", bytes.NewBufferString(`{"planCode":"campus_pro","billingCycle":"annual","seatCount":1200}`))
	reqPreview.Header.Set("Authorization", adminABearer)
	reqPreview.Header.Set("Content-Type", "application/json")
	wPreview := httptest.NewRecorder()
	r.ServeHTTP(wPreview, reqPreview)
	if wPreview.Code != http.StatusOK || !bytes.Contains(wPreview.Body.Bytes(), []byte("prorationCreditCents")) {
		t.Fatalf("POST preview status=%d body=%s", wPreview.Code, wPreview.Body.String())
	}

	// 预约期末变更拦截非法扩容与同档位免费续期（400）
	for _, payload := range []string{
		`{"cancelAtPeriodEnd":true,"targetPlanCode":"campus_pro","targetSeatLimit":50000}`,
		`{"cancelAtPeriodEnd":true,"targetPlanCode":"campus_pro","targetSeatLimit":1000}`,
	} {
		reqBad := httptest.NewRequest(http.MethodPost, "/api/admin/ai/plan/schedule-change", bytes.NewBufferString(payload))
		reqBad.Header.Set("Authorization", adminABearer)
		reqBad.Header.Set("Content-Type", "application/json")
		wBad := httptest.NewRecorder()
		r.ServeHTTP(wBad, reqBad)
		if wBad.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid schedule-change payload %s, got status=%d body=%s", payload, wBad.Code, wBad.Body.String())
		}
	}

	// 预约期末降级 + 撤销
	reqSched := httptest.NewRequest(http.MethodPost, "/api/admin/ai/plan/schedule-change", bytes.NewBufferString(`{"cancelAtPeriodEnd":true,"targetPlanCode":"campus_standard","targetSeatLimit":500}`))
	reqSched.Header.Set("Authorization", adminABearer)
	reqSched.Header.Set("Content-Type", "application/json")
	wSched := httptest.NewRecorder()
	r.ServeHTTP(wSched, reqSched)
	if wSched.Code != http.StatusOK || !bytes.Contains(wSched.Body.Bytes(), []byte(`"cancelAtPeriodEnd":true`)) {
		t.Fatalf("POST schedule-change status=%d body=%s", wSched.Code, wSched.Body.String())
	}

	reqRevoke := httptest.NewRequest(http.MethodDelete, "/api/admin/ai/plan/schedule-change", nil)
	reqRevoke.Header.Set("Authorization", adminABearer)
	wRevoke := httptest.NewRecorder()
	r.ServeHTTP(wRevoke, reqRevoke)
	var revokeResp struct {
		Plan repository.SchoolPlan `json:"plan"`
	}
	_ = json.Unmarshal(wRevoke.Body.Bytes(), &revokeResp)
	if wRevoke.Code != http.StatusOK || revokeResp.Plan.CancelAtPeriodEnd || revokeResp.Plan.ScheduledPlanTier != nil {
		t.Fatalf("DELETE schedule-change status=%d body=%s", wRevoke.Code, wRevoke.Body.String())
	}

	// 创建待支付订单后取消
	reqPendingOrd := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/checkout", bytes.NewBufferString(`{"planCode":"campus_pro","billingCycle":"monthly","seatCount":1000}`))
	reqPendingOrd.Header.Set("Authorization", adminABearer)
	reqPendingOrd.Header.Set("Content-Type", "application/json")
	wPendingOrd := httptest.NewRecorder()
	r.ServeHTTP(wPendingOrd, reqPendingOrd)
	var pendingOrdResp service.SchoolCheckoutResponse
	_ = json.Unmarshal(wPendingOrd.Body.Bytes(), &pendingOrdResp)

	reqCancel := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+pendingOrdResp.Order.ID+"/cancel", bytes.NewBufferString(`{"reason":"改用对公采购"}`))
	reqCancel.Header.Set("Authorization", adminABearer)
	reqCancel.Header.Set("Content-Type", "application/json")
	wCancel := httptest.NewRecorder()
	r.ServeHTTP(wCancel, reqCancel)
	if wCancel.Code != http.StatusOK || !bytes.Contains(wCancel.Body.Bytes(), []byte(`"status":"cancelled"`)) {
		t.Fatalf("POST cancel status=%d body=%s", wCancel.Code, wCancel.Body.String())
	}

	// 退款已支付学校订单 -> 凭证作废、套餐回退基础版
	reqRefund := httptest.NewRequest(http.MethodPost, "/api/admin/ai/billing/orders/"+checkoutResp.Order.ID+"/refund", bytes.NewBufferString(`{"reason":"7天内无忧退款"}`))
	reqRefund.Header.Set("Authorization", adminABearer)
	reqRefund.Header.Set("Content-Type", "application/json")
	wRefund := httptest.NewRecorder()
	r.ServeHTTP(wRefund, reqRefund)
	if wRefund.Code != http.StatusOK || !bytes.Contains(wRefund.Body.Bytes(), []byte(`"status":"refunded"`)) {
		t.Fatalf("POST refund status=%d body=%s", wRefund.Code, wRefund.Body.String())
	}

	// 家长对未使用的家庭加量包发起退款；学生严禁调用退款接口 (403)
	reqStuRefund := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+parBuyResp.Pack.ID+"/refund", bytes.NewBufferString(`{"reason":"误购"}`))
	reqStuRefund.Header.Set("Authorization", studentABearer)
	reqStuRefund.Header.Set("Content-Type", "application/json")
	wStuRefund := httptest.NewRecorder()
	r.ServeHTTP(wStuRefund, reqStuRefund)
	if wStuRefund.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when student calls family pack refund, got %d", wStuRefund.Code)
	}

	reqParRefund := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+parBuyResp.Pack.ID+"/refund", bytes.NewBufferString(`{"reason":"暂不需要"}`))
	reqParRefund.Header.Set("Authorization", parentABearer)
	reqParRefund.Header.Set("Content-Type", "application/json")
	wParRefund := httptest.NewRecorder()
	r.ServeHTTP(wParRefund, reqParRefund)
	if wParRefund.Code != http.StatusOK || !bytes.Contains(wParRefund.Body.Bytes(), []byte(`"status":"refunded"`)) {
		t.Fatalf("POST parent family pack refund status=%d body=%s", wParRefund.Code, wParRefund.Body.String())
	}
}

func TestPaymentWebhookRateLimitingByIPAndProvider(t *testing.T) {
	gin.SetMode(gin.TestMode)

	planStore := newMemSchoolPlanQuotaStore()
	billingStore := newMemBillingStore(planStore)
	gateway := service.NewMockSignedPaymentGateway("webhook-rl-secret")
	billingSvc := service.NewBillingService(billingStore, gateway)

	meteringStore := newQuotaMeStubStore()
	meteringSvc := service.NewAIMeteringService(meteringStore)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})

	// 1. 验证客户端 IP 维度限流（2 req/min）触发 429 RATE_LIMITED 并返回 Retry-After
	adminHandler := NewAIAdminHandler(meteringSvc, authenticator, false)
	adminHandler.SetBillingService(billingSvc)
	adminHandler.SetWebhookRateLimiters(
		middleware.NewBoundedRateLimiter(2, time.Minute, 100),
		middleware.NewBoundedRateLimiter(10, time.Minute, 100),
	)

	r := gin.New()
	adminHandler.RegisterRoutes(r.Group("/api"))

	body := []byte(`{"orderNo":"ORD-RL-1","providerTradeNo":"trd_rl_1","amountCents":100,"signature":"bad"}`)
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(body))
		req.RemoteAddr = "203.0.113.10:12345"
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("request %d expected 403 before rate limit, got %d body=%s", i+1, w.Code, w.Body.String())
		}
	}

	reqLimited := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(body))
	reqLimited.RemoteAddr = "203.0.113.10:12345"
	reqLimited.Header.Set("Content-Type", "application/json")
	wLimited := httptest.NewRecorder()
	r.ServeHTTP(wLimited, reqLimited)
	if wLimited.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 RATE_LIMITED on 3rd request from same IP, got %d body=%s", wLimited.Code, wLimited.Body.String())
	}
	if !bytes.Contains(wLimited.Body.Bytes(), []byte("RATE_LIMITED")) {
		t.Fatalf("expected RATE_LIMITED error code in response body, got %s", wLimited.Body.String())
	}
	if wLimited.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429 response")
	}

	// 不同客户端 IP 不应被前一个 IP 的限流桶拦截
	reqOtherIP := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/mock_gateway", bytes.NewReader(body))
	reqOtherIP.RemoteAddr = "203.0.113.11:12345"
	reqOtherIP.Header.Set("Content-Type", "application/json")
	wOtherIP := httptest.NewRecorder()
	r.ServeHTTP(wOtherIP, reqOtherIP)
	if wOtherIP.Code != http.StatusForbidden {
		t.Fatalf("expected different IP to bypass first IP bucket (403 invalid sig), got %d body=%s", wOtherIP.Code, wOtherIP.Body.String())
	}

	// 2. 验证 provider 维度独立限流（2 req/min）
	adminHandler2 := NewAIAdminHandler(meteringSvc, authenticator, false)
	adminHandler2.SetBillingService(billingSvc)
	adminHandler2.SetWebhookRateLimiters(
		middleware.NewBoundedRateLimiter(10, time.Minute, 100),
		middleware.NewBoundedRateLimiter(2, time.Minute, 100),
	)
	r2 := gin.New()
	adminHandler2.RegisterRoutes(r2.Group("/api"))

	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/stripe", bytes.NewReader(body))
		req.RemoteAddr = fmt.Sprintf("198.51.100.%d:12345", i+1)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r2.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			t.Fatalf("provider request %d unexpectedly rate limited: %s", i+1, w.Body.String())
		}
	}
	reqProvLimited := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/stripe", bytes.NewReader(body))
	reqProvLimited.RemoteAddr = "198.51.100.99:12345"
	reqProvLimited.Header.Set("Content-Type", "application/json")
	wProvLimited := httptest.NewRecorder()
	r2.ServeHTTP(wProvLimited, reqProvLimited)
	if wProvLimited.Code != http.StatusTooManyRequests || wProvLimited.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 RATE_LIMITED with Retry-After for stripe provider bucket, got %d retry=%q body=%s",
			wProvLimited.Code, wProvLimited.Header().Get("Retry-After"), wProvLimited.Body.String())
	}

	// 另一支付通道（alipay）不受 stripe 限流桶影响
	reqOtherProv := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/alipay", bytes.NewReader(body))
	reqOtherProv.RemoteAddr = "198.51.100.100:12345"
	reqOtherProv.Header.Set("Content-Type", "application/json")
	wOtherProv := httptest.NewRecorder()
	r2.ServeHTTP(wOtherProv, reqOtherProv)
	if wOtherProv.Code == http.StatusTooManyRequests {
		t.Fatalf("expected alipay provider bucket to remain independent of stripe, got 429")
	}
}

func TestStripeWebhookRouteRejectsExpiredAndStaticSignaturesAndAcceptsValidTimestampedHeader(t *testing.T) {
	gin.SetMode(gin.TestMode)

	baseTime := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	currentTime := baseTime

	planStore := newMemSchoolPlanQuotaStore()
	billingStore := newMemBillingStore(planStore)
	_, err := billingStore.CreateBillingOrder(context.Background(), repository.CreateBillingOrderInput{
		SchoolID:        "sch_stripe",
		OrderNo:         "ORD-STRIPE-HTTP-1",
		PlanCode:        "campus_standard",
		PlanName:        "校园标准版",
		BillingCycle:    "annual",
		SeatCount:       500,
		DailyTokenLimit: 1000000,
		TotalCents:      9900,
		Currency:        "CNY",
		PaymentMethod:   "online",
		PaymentProvider: "stripe",
		ProviderTradeNo: "cs_http_1",
		Status:          "pending_payment",
		BuyerUserID:     "adm_s",
		BuyerName:       "王校长",
	})
	if err != nil {
		t.Fatalf("CreateBillingOrder failed: %v", err)
	}

	stripeGW := service.NewStripePaymentGateway(service.StripeGatewayConfig{
		SecretKey:        "sk_test_http",
		WebhookSecret:    "whsec_http_strict",
		WebhookTolerance: 5 * time.Minute,
		Now:              func() time.Time { return currentTime },
	})
	billingSvc := service.NewBillingService(billingStore, stripeGW)

	meteringStore := newQuotaMeStubStore()
	meteringSvc := service.NewAIMeteringService(meteringStore)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})

	adminHandler := NewAIAdminHandler(meteringSvc, authenticator, false)
	adminHandler.SetBillingService(billingSvc)

	r := gin.New()
	adminHandler.RegisterRoutes(r.Group("/api"))

	// 1. 无时间戳静态 HMAC -> 403 INVALID_WEBHOOK_SIGNATURE
	mac := hmac.New(sha256.New, []byte("whsec_http_strict"))
	_, _ = mac.Write([]byte("ORD-STRIPE-HTTP-1|cs_http_1|9900"))
	staticSig := hex.EncodeToString(mac.Sum(nil))
	staticBody, _ := json.Marshal(service.PaymentWebhookInput{
		OrderNo:         "ORD-STRIPE-HTTP-1",
		ProviderTradeNo: "cs_http_1",
		AmountCents:     9900,
		Signature:       staticSig,
	})
	reqStatic := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/stripe", bytes.NewReader(staticBody))
	reqStatic.Header.Set("Content-Type", "application/json")
	wStatic := httptest.NewRecorder()
	r.ServeHTTP(wStatic, reqStatic)
	if wStatic.Code != http.StatusForbidden || !bytes.Contains(wStatic.Body.Bytes(), []byte("INVALID_WEBHOOK_SIGNATURE")) {
		t.Fatalf("expected 403 INVALID_WEBHOOK_SIGNATURE for static Stripe HMAC, got %d body=%s", wStatic.Code, wStatic.Body.String())
	}

	// 2. 超过 5 分钟时间窗的过期 t=...,v1=... 签名 -> 403 INVALID_WEBHOOK_SIGNATURE
	validSigAtBase := stripeGW.SignWebhook("ORD-STRIPE-HTTP-1", "cs_http_1", 9900)
	currentTime = baseTime.Add(6 * time.Minute)
	expiredBody, _ := json.Marshal(service.PaymentWebhookInput{
		OrderNo:         "ORD-STRIPE-HTTP-1",
		ProviderTradeNo: "cs_http_1",
		AmountCents:     9900,
	})
	reqExpired := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/stripe", bytes.NewReader(expiredBody))
	reqExpired.Header.Set("Content-Type", "application/json")
	reqExpired.Header.Set("Stripe-Signature", validSigAtBase)
	wExpired := httptest.NewRecorder()
	r.ServeHTTP(wExpired, reqExpired)
	if wExpired.Code != http.StatusForbidden || !bytes.Contains(wExpired.Body.Bytes(), []byte("INVALID_WEBHOOK_SIGNATURE")) {
		t.Fatalf("expected 403 INVALID_WEBHOOK_SIGNATURE for expired Stripe signature, got %d body=%s", wExpired.Code, wExpired.Body.String())
	}

	// 3. 合法时间窗内的 Stripe-Signature 头 -> 200 OK 并激活学校套餐
	currentTime = baseTime.Add(2 * time.Minute)
	reqValid := httptest.NewRequest(http.MethodPost, "/api/billing/webhook/stripe", bytes.NewReader(expiredBody))
	reqValid.Header.Set("Content-Type", "application/json")
	reqValid.Header.Set("Stripe-Signature", validSigAtBase)
	wValid := httptest.NewRecorder()
	r.ServeHTTP(wValid, reqValid)
	if wValid.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for valid timestamped Stripe webhook, got %d body=%s", wValid.Code, wValid.Body.String())
	}
	planAfter, _ := planStore.GetSchoolPlan(context.Background(), "sch_stripe")
	if planAfter == nil || planAfter.PlanCode != "campus_standard" || planAfter.Status != "active" {
		t.Fatalf("expected school plan activated after valid Stripe webhook, got %+v", planAfter)
	}
}

func TestCancelFamilyAIPackRouteAuthAndConflict(t *testing.T) {
	gin.SetMode(gin.TestMode)

	planStore := newMemSchoolPlanQuotaStore()
	billingStore := newMemBillingStore(planStore)
	gateway := service.NewMockSignedPaymentGateway("family-cancel-secret")
	billingSvc := service.NewBillingService(billingStore, gateway)

	meteringStore := newQuotaMeStubStore()
	meteringSvc := service.NewAIMeteringService(meteringStore)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()

	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})

	aiHandler := NewAIHandler(nil, authenticator, false)
	aiHandler.SetBillingService(billingSvc)

	r := gin.New()
	aiHandler.RegisterRoutes(r.Group("/api"))

	parentToken := "ms:par_a1:sch_a:parent"
	studentToken := "ms:stu_a1:sch_a:student"
	teacherToken := "ms:tch_a1:sch_a:teacher"
	adminToken := "ms:adm_a1:sch_a:admin"

	// 家长创建两笔待支付加量包订单
	createPending := func(code string) repository.FamilyAIPack {
		req := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/purchase", bytes.NewBufferString(`{"packCode":"`+code+`"}`))
		req.Header.Set("Authorization", "Bearer "+parentToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusCreated {
			t.Fatalf("purchase family pack failed: status=%d body=%s", w.Code, w.Body.String())
		}
		var resp service.FamilyAIPackCheckoutResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || resp.Pack == nil {
			t.Fatalf("decode purchase response failed: err=%v body=%s", err, w.Body.String())
		}
		return *resp.Pack
	}

	packToCancel := createPending("family_boost_200k")
	packToActivate := createPending("family_boost_600k")

	// 1. 未登录返回 401 UNAUTHORIZED
	reqNoAuth := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+packToCancel.ID+"/cancel", bytes.NewBufferString(`{}`))
	wNoAuth := httptest.NewRecorder()
	r.ServeHTTP(wNoAuth, reqNoAuth)
	if wNoAuth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated cancel, got %d body=%s", wNoAuth.Code, wNoAuth.Body.String())
	}

	// 2. 非家长角色（student/teacher/admin）必须返回 403 MINOR_PAYMENT_FORBIDDEN
	for _, tok := range []string{studentToken, teacherToken, adminToken} {
		req := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+packToCancel.ID+"/cancel", bytes.NewBufferString(`{}`))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden || !bytes.Contains(w.Body.Bytes(), []byte("MINOR_PAYMENT_FORBIDDEN")) {
			t.Fatalf("expected 403 MINOR_PAYMENT_FORBIDDEN for token %s, got %d body=%s", tok, w.Code, w.Body.String())
		}
	}

	// 3. 家长取消待支付订单成功 -> 200 OK 且状态为 cancelled
	reqCancel := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+packToCancel.ID+"/cancel", bytes.NewBufferString(`{}`))
	reqCancel.Header.Set("Authorization", "Bearer "+parentToken)
	reqCancel.Header.Set("Content-Type", "application/json")
	wCancel := httptest.NewRecorder()
	r.ServeHTTP(wCancel, reqCancel)
	if wCancel.Code != http.StatusOK || !bytes.Contains(wCancel.Body.Bytes(), []byte(`"status":"cancelled"`)) {
		t.Fatalf("expected 200 with status=cancelled, got %d body=%s", wCancel.Code, wCancel.Body.String())
	}

	// 4. 已激活订单拒绝取消 -> 409 ORDER_CANCEL_NOT_ALLOWED
	reqConfirm := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+packToActivate.ID+"/confirm-sandbox", bytes.NewBufferString(`{}`))
	reqConfirm.Header.Set("Authorization", "Bearer "+parentToken)
	reqConfirm.Header.Set("Content-Type", "application/json")
	wConfirm := httptest.NewRecorder()
	r.ServeHTTP(wConfirm, reqConfirm)
	if wConfirm.Code != http.StatusOK {
		t.Fatalf("confirm-sandbox failed: %d body=%s", wConfirm.Code, wConfirm.Body.String())
	}

	reqCancelActive := httptest.NewRequest(http.MethodPost, "/api/ai/family-packs/"+packToActivate.ID+"/cancel", bytes.NewBufferString(`{}`))
	reqCancelActive.Header.Set("Authorization", "Bearer "+parentToken)
	reqCancelActive.Header.Set("Content-Type", "application/json")
	wCancelActive := httptest.NewRecorder()
	r.ServeHTTP(wCancelActive, reqCancelActive)
	if wCancelActive.Code != http.StatusConflict || !bytes.Contains(wCancelActive.Body.Bytes(), []byte("ORDER_CANCEL_NOT_ALLOWED")) {
		t.Fatalf("expected 409 ORDER_CANCEL_NOT_ALLOWED for active pack, got %d body=%s", wCancelActive.Code, wCancelActive.Body.String())
	}
}

