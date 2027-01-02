package service

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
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

func (s *stubBillingStore) GetBillingOrderByID(_ context.Context, orderID string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok {
		return nil, nil
	}
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) ListCorporatePOOrdersForReview(_ context.Context, filter repository.CorporatePOReviewFilter) ([]repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for _, o := range s.orders {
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
	}
	return out, nil
}

func (s *stubBillingStore) SubmitOrderPaymentProof(_ context.Context, schoolID, orderID, proofRef, proofNote, submittedBy string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	o.PaymentProofRef = proofRef
	o.PaymentProofNote = proofNote
	if submittedBy != "" {
		sb := submittedBy
		o.ProofSubmittedBy = &sb
	}
	now := time.Now().UTC().Format(time.RFC3339)
	o.ProofSubmittedAt = &now
	o.ProofRejectionReason = ""
	o.Status = "proof_submitted"
	s.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) RejectOrderPaymentProof(_ context.Context, in repository.RejectOrderPaymentProofInput) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID || o.Status != "proof_submitted" {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "invalid state")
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
	s.orders[in.OrderID] = o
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
	if in.ConfirmedBy != "" {
		cb := in.ConfirmedBy
		o.ConfirmedBy = &cb
	}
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
	nowUTC := now.UTC()
	var out []repository.AppliedScheduledPlanChange
	for sid, p := range s.plans {
		if p.Status != "active" || (!p.CancelAtPeriodEnd && p.ScheduledPlanTier == nil) || p.CurrentPeriodEnd == nil {
			continue
		}
		endT, err := time.Parse(time.RFC3339, *p.CurrentPeriodEnd)
		if err != nil || endT.After(nowUTC) {
			continue
		}
		fromCode := p.PlanCode
		targetTier := "free"
		if p.ScheduledPlanTier != nil && strings.TrimSpace(*p.ScheduledPlanTier) != "" {
			targetTier = strings.TrimSpace(*p.ScheduledPlanTier)
		}

		outcome := "downgraded_to_free"
		var renewalOrderID, renewalOrderNo, renewalPlanCode, renewalCycle, rejectionReason string
		var renewalSeats, renewalTotalCents int

		if targetTier != "free" {
			effectiveSeats, effectiveCycle, verr := repository.ValidateScheduledPaidDowngrade(
				p.PlanCode, p.MaxSeats, p.BillingCycle,
				targetTier, p.ScheduledSeatLimit, p.ScheduledBillingCycle,
			)
			if verr != nil {
				outcome = "invalid_schedule_rejected"
				rejectionReason = verr.Code + ": " + verr.Message
			} else if pricing, ok := repository.CalculateScheduledRenewalPricing(targetTier, effectiveCycle, effectiveSeats); !ok {
				outcome = "invalid_schedule_rejected"
				rejectionReason = "INVALID_RENEWAL_PRICING"
			} else {
				s.seq++
				orderID := fmt.Sprintf("ord_ren_%d", s.seq)
				orderNo := fmt.Sprintf("REN-%s-%04d", nowUTC.Format("20060102"), s.seq)
				quoteNo := fmt.Sprintf("QT-%s-%04d", nowUTC.Format("20060102"), s.seq)
				pStartStr := nowUTC.Format(time.RFC3339)
				pEndT := nowUTC.AddDate(0, 1, 0)
				if pricing.BillingCycle == "annual" {
					pEndT = nowUTC.AddDate(1, 0, 0)
				}
				pEndStr := pEndT.Format(time.RFC3339)
				nowStr := nowUTC.Format(time.RFC3339)
				s.orders[orderID] = repository.SchoolBillingOrder{
					ID:              orderID,
					SchoolID:        sid,
					OrderNo:         orderNo,
					PlanCode:        pricing.PlanCode,
					PlanName:        pricing.PlanName,
					BillingCycle:    pricing.BillingCycle,
					SeatCount:       pricing.SeatCount,
					DailyTokenLimit: pricing.DailyTokenLimit,
					UnitPriceCents:  pricing.UnitPriceCents,
					SubtotalCents:   pricing.SubtotalCents,
					DiscountCents:   pricing.DiscountCents,
					TotalCents:      pricing.TotalCents,
					Currency:        pricing.Currency,
					PaymentMethod:   "corporate_po",
					PaymentProvider: "bank_transfer",
					Status:          "quote_issued",
					QuoteNo:         quoteNo,
					BuyerUserID:     p.ScheduledChangeRequestedBy,
					BuyerName:       "系统到期续费单",
					PeriodStart:     &pStartStr,
					PeriodEnd:       &pEndStr,
					CreatedAt:       nowStr,
					UpdatedAt:       nowStr,
				}
				outcome = "pending_renewal_order_created"
				renewalOrderID = orderID
				renewalOrderNo = orderNo
				renewalPlanCode = pricing.PlanCode
				renewalSeats = pricing.SeatCount
				renewalCycle = pricing.BillingCycle
				renewalTotalCents = pricing.TotalCents
			}
		}

		p.PlanCode = "free"
		p.PlanName = "校园免费版"
		p.MaxSeats = 60
		p.DefaultDailyTokenLimit = 150000
		p.Status = "active"
		p.BillingCycle = "monthly"
		p.CurrentPeriodStart = nil
		p.CurrentPeriodEnd = nil
		p.UnitPriceCents = 0
		p.CancelAtPeriodEnd = false
		p.ScheduledPlanTier = nil
		p.ScheduledSeatLimit = nil
		p.ScheduledBillingCycle = nil
		p.ScheduledChangeRequestedAt = nil
		p.ScheduledChangeRequestedBy = nil
		s.plans[sid] = p

		out = append(out, repository.AppliedScheduledPlanChange{
			SchoolID:            sid,
			FromPlanCode:        fromCode,
			ToPlanCode:          "free",
			MaxSeats:            60,
			Outcome:             outcome,
			RenewalOrderID:      renewalOrderID,
			RenewalOrderNo:      renewalOrderNo,
			RenewalPlanCode:     renewalPlanCode,
			RenewalSeatCount:    renewalSeats,
			RenewalBillingCycle: renewalCycle,
			RenewalTotalCents:   renewalTotalCents,
			RejectionReason:     rejectionReason,
		})
	}
	return out, nil
}

func (s *stubBillingStore) SanitizeInvalidScheduledPlanChanges(_ context.Context) ([]repository.SanitizedScheduledPlanChange, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []repository.SanitizedScheduledPlanChange
	for sid, p := range s.plans {
		if p.ScheduledPlanTier == nil {
			continue
		}
		tgt := strings.TrimSpace(*p.ScheduledPlanTier)
		if tgt == "free" {
			continue
		}
		_, _, verr := repository.ValidateScheduledPaidDowngrade(
			p.PlanCode, p.MaxSeats, p.BillingCycle,
			tgt, p.ScheduledSeatLimit, p.ScheduledBillingCycle,
		)
		if verr == nil {
			continue
		}
		invalidSeats := p.ScheduledSeatLimit
		invalidCycle := p.ScheduledBillingCycle
		p.CancelAtPeriodEnd = false
		p.ScheduledPlanTier = nil
		p.ScheduledSeatLimit = nil
		p.ScheduledBillingCycle = nil
		p.ScheduledChangeRequestedAt = nil
		p.ScheduledChangeRequestedBy = nil
		s.plans[sid] = p
		out = append(out, repository.SanitizedScheduledPlanChange{
			SchoolID:              sid,
			CurrentPlanCode:       p.PlanCode,
			CurrentMaxSeats:       p.MaxSeats,
			CurrentBillingCycle:   p.BillingCycle,
			InvalidTargetPlanCode: tgt,
			InvalidTargetSeats:    invalidSeats,
			InvalidTargetCycle:    invalidCycle,
			Reason:                verr.Code + ": " + verr.Message,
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

func (s *stubBillingStore) BeginBillingOrderRefund(_ context.Context, in repository.BeginBillingOrderRefundInput) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	switch o.Status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "already refunded")
	case "refund_pending":
		return nil, apierror.Conflict("ORDER_REFUND_IN_PROGRESS", "refund in progress")
	case "paid":
	default:
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "not allowed")
	}
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if in.RefundWindow > 0 && o.PaidAt != nil {
		if paidAt, err := time.Parse(time.RFC3339, *o.PaidAt); err == nil && now.Sub(paidAt) > in.RefundWindow {
			return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "该订单已超过退款窗口")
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
	s.orders[in.OrderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) CompleteBillingOrderRefund(_ context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	if o.Status == "refunded" {
		p := s.plans[in.SchoolID]
		cpo := o
		return &repository.RefundBillingOrderResult{Order: &cpo, Plan: &p}, nil
	}
	if o.Status != "refund_pending" {
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "not refund_pending")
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
	s.orders[in.OrderID] = o

	for i := range s.vouchers[in.OrderID] {
		s.vouchers[in.OrderID][i].Status = "void"
	}
	var plan *repository.SchoolPlan
	if in.RollbackToFree {
		p := repository.SchoolPlan{
			SchoolID: in.SchoolID,
			PlanCode: "free",
			PlanName: "校园免费版",
			MaxSeats: 60,
			Status:   "active",
		}
		s.plans[in.SchoolID] = p
		plan = &p
	}
	cpo := o
	return &repository.RefundBillingOrderResult{Order: &cpo, Plan: plan}, nil
}

func (s *stubBillingStore) RollbackBillingOrderRefundPending(_ context.Context, schoolID, orderID string) (*repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[orderID]
	if !ok || o.SchoolID != schoolID || o.Status != "refund_pending" {
		return nil, nil
	}
	o.Status = "paid"
	o.RefundedBy = nil
	o.RefundAmountCents = 0
	o.RefundReason = ""
	o.RefundIdempotencyKey = ""
	o.RefundRequestedAt = nil
	s.orders[orderID] = o
	cp := o
	return &cp, nil
}

func (s *stubBillingStore) ListStaleRefundPendingOrders(_ context.Context, olderThan time.Time, limit int) ([]repository.SchoolBillingOrder, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.SchoolBillingOrder, 0)
	for _, o := range s.orders {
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

func (s *stubBillingStore) RefundBillingOrderAndRollbackPlan(_ context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[in.OrderID]
	if !ok || o.SchoolID != in.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	if o.Status == "refunded" {
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "already refunded")
	}
	if o.Status != "paid" {
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "not paid")
	}
	if in.RefundWindow > 0 && o.PaidAt != nil {
		if paidAt, err := time.Parse(time.RFC3339, *o.PaidAt); err == nil && in.RefundedAt.UTC().Sub(paidAt) > in.RefundWindow {
			return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "该订单已超过退款窗口")
		}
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
			if p.Status != "pending" {
				return nil, apierror.Conflict("FAMILY_PACK_STATE_INVALID", "status not pending")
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

func (s *stubBillingStore) CancelFamilyAIPack(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[packID]
	if !ok || p.SchoolID != schoolID || p.ParentUserID != parentUserID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭 AI 加量包订单不存在")
	}
	if p.Status != "pending" {
		if p.Status == "active" {
			return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "该家庭 AI 加量包订单已支付生效，无法取消")
		}
		return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待支付状态的家庭 AI 加量包订单允许取消")
	}
	p.Status = "cancelled"
	p.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.familyPacks[packID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) BeginFamilyAIPackRefund(_ context.Context, in repository.BeginFamilyAIPackRefundInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[in.PackID]
	if !ok || p.SchoolID != in.SchoolID || p.ParentUserID != in.ParentUserID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	switch p.Status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "already refunded")
	case "refund_pending":
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_IN_PROGRESS", "refund in progress")
	case "active":
	default:
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "not active")
	}
	if p.UsedTokens > 0 {
		return nil, apierror.Conflict("FAMILY_PACK_ALREADY_USED", "该家庭 AI 加量包已开始消耗额度，不支持原路退款")
	}
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if in.RefundWindow > 0 && p.PaidAt != nil {
		if paidAt, err := time.Parse(time.RFC3339, *p.PaidAt); err == nil && now.Sub(paidAt) > in.RefundWindow {
			return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "已超过退款窗口，无法自助退款")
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
	s.familyPacks[in.PackID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) CompleteFamilyAIPackRefund(_ context.Context, in repository.RefundFamilyAIPackInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[in.PackID]
	if !ok || p.SchoolID != in.SchoolID || p.ParentUserID != in.ParentUserID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	if p.Status == "refunded" {
		cp := p
		return &cp, nil
	}
	if p.Status != "refund_pending" {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "not refund_pending")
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
	s.familyPacks[in.PackID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) RollbackFamilyAIPackRefundPending(_ context.Context, schoolID, parentUserID, packID string) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.familyPacks[packID]
	if !ok || p.SchoolID != schoolID || p.ParentUserID != parentUserID || p.Status != "refund_pending" {
		return nil, nil
	}
	p.Status = "active"
	p.RefundReason = ""
	p.RefundIdempotencyKey = ""
	p.RefundRequestedAt = nil
	s.familyPacks[packID] = p
	cp := p
	return &cp, nil
}

func (s *stubBillingStore) ListStaleRefundPendingFamilyAIPacks(_ context.Context, olderThan time.Time, limit int) ([]repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.FamilyAIPack, 0)
	for _, p := range s.familyPacks {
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

func (s *stubBillingStore) DispatchBillingNotifications(_ context.Context, _ []repository.NotificationInput) {
}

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

	// 推进时钟至周期到期后：严禁免费延长付费周期，应回退免费版并生成待支付续费订单
	svc.now = func() time.Time { return now.Add(48 * time.Hour) }
	appliedDue, err := svc.ProcessDueScheduledPlanChanges(context.Background())
	if err != nil || len(appliedDue) != 1 ||
		appliedDue[0].Outcome != "pending_renewal_order_created" ||
		appliedDue[0].ToPlanCode != "free" ||
		appliedDue[0].MaxSeats != 60 ||
		appliedDue[0].RenewalPlanCode != "campus_standard" ||
		appliedDue[0].RenewalSeatCount != 500 ||
		appliedDue[0].RenewalOrderID == "" {
		t.Fatalf("expected 1 due scheduled paid downgrade to create pending renewal order and fallback to free, got %+v err=%v", appliedDue, err)
	}
	planAfterDue, _ := store.GetSchoolPlanForBilling(context.Background(), "sch_1")
	if planAfterDue == nil || planAfterDue.PlanCode != "free" || planAfterDue.MaxSeats != 60 || planAfterDue.CurrentPeriodEnd != nil {
		t.Fatalf("expected unpaid school to fallback to free without extending current_period_end, got %+v", planAfterDue)
	}
	renewalOrder, _ := store.GetBillingOrder(context.Background(), "sch_1", appliedDue[0].RenewalOrderID)
	if renewalOrder == nil || renewalOrder.Status != "quote_issued" || renewalOrder.PlanCode != "campus_standard" || renewalOrder.SeatCount != 500 || renewalOrder.TotalCents != 500*1200 {
		t.Fatalf("unexpected generated renewal order: %+v", renewalOrder)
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
	refundRes, err := stripeGW.RefundPayment(context.Background(), "ORD-STRIPE-1", "cs_test_123", 9900, "test", "rfnd_ord_ORD-STRIPE-1")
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
	aliRefund, err := alipayGW.RefundPayment(context.Background(), "ORD-ALI-1", "2026061600001", 12800, "test", "rfnd_ord_ORD-ALI-1")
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

func TestCorporatePOFinanceReviewSeparationOfDutiesAndRejectionFlow(t *testing.T) {
	store := newStubBillingStore()
	gw := NewMockSignedPaymentGateway("fin-secret")
	svc := NewBillingService(store, gw)
	svc.SetPlatformFinancePolicy(true, true, []string{"finance-allow@platform.edu"}, nil)

	schoolAdmin := &auth.AuthUser{ID: "adm_school_1", SchoolID: "sch_1", Role: "admin", Email: "admin@sch1.edu", DisplayName: "张校长"}
	financeReviewer := &auth.AuthUser{ID: "fin_platform_1", SchoolID: "", Role: auth.RolePlatformFinance, Email: "fin@platform.edu", DisplayName: "李财务"}
	dualRoleUser := &auth.AuthUser{ID: "adm_school_1", SchoolID: "sch_1", Role: auth.RolePlatformFinance, Email: "finance-allow@platform.edu", DisplayName: "同人账号"}

	// 1. 学校管理员创建对公采购单并上传回单
	poRes, err := svc.CreateCorporatePOOrder(context.Background(), schoolAdmin, CreateCorporatePOInput{
		PlanCode:     "campus_pro",
		BillingCycle: "annual",
		SeatCount:    2000,
	})
	if err != nil {
		t.Fatalf("CreateCorporatePOOrder failed: %v", err)
	}
	submitted, err := svc.SubmitCorporatePaymentProof(context.Background(), schoolAdmin, poRes.Order.ID, SubmitCorporateProofInput{
		ProofRef:  "ICBC-ERR-001",
		ProofNote: "首次上传回单",
	})
	if err != nil || submitted.Status != "proof_submitted" {
		t.Fatalf("SubmitCorporatePaymentProof failed: err=%v order=%+v", err, submitted)
	}

	// 2. 普通租户学校 admin 调用 ConfirmCorporateOrder 或 ConfirmCorporateOrderSandbox 一律返回 403
	var appErr *apierror.AppError
	if _, err := svc.ConfirmCorporateOrder(context.Background(), schoolAdmin, poRes.Order.ID, ConfirmBillingOrderInput{BankTransactionNo: "BANK-1"}); err == nil {
		t.Fatalf("expected 403 when school admin calls ConfirmCorporateOrder")
	} else if !errors.As(err, &appErr) || appErr.Status != 403 || appErr.Code != "PLATFORM_FINANCE_FORBIDDEN" {
		t.Fatalf("expected 403 PLATFORM_FINANCE_FORBIDDEN, got %v", err)
	}
	// 生产环境即使传入 allowSandboxCorporateConfirm=true 也必须强制禁止自确认
	appErr = nil
	if _, err := svc.ConfirmCorporateOrderSandbox(context.Background(), schoolAdmin, poRes.Order.ID, ConfirmBillingOrderInput{}); err == nil {
		t.Fatalf("expected 403 when school admin calls ConfirmCorporateOrderSandbox in prod")
	} else if !errors.As(err, &appErr) || appErr.Status != 403 || appErr.Code != "CORPORATE_PO_FINANCE_REVIEW_REQUIRED" {
		t.Fatalf("expected 403 CORPORATE_PO_FINANCE_REVIEW_REQUIRED, got %v", err)
	}

	// 3. 职责分离校验：同一用户（同时为下单人/回单提交人）即使具备 platform_finance 角色也不得自审
	appErr = nil
	if _, err := svc.ConfirmCorporateOrder(context.Background(), dualRoleUser, poRes.Order.ID, ConfirmBillingOrderInput{BankTransactionNo: "BANK-2"}); err == nil {
		t.Fatalf("expected 409 SEPARATION_OF_DUTIES_VIOLATION when reviewer == buyer/submitter")
	} else if !errors.As(err, &appErr) || appErr.Status != 409 || appErr.Code != "SEPARATION_OF_DUTIES_VIOLATION" {
		t.Fatalf("expected 409 SEPARATION_OF_DUTIES_VIOLATION, got %v", err)
	}

	// 4. 独立平台财务缺少银行入账流水号时返回 400
	appErr = nil
	if _, err := svc.ConfirmCorporateOrder(context.Background(), financeReviewer, poRes.Order.ID, ConfirmBillingOrderInput{}); err == nil {
		t.Fatalf("expected 400 BANK_TRANSACTION_NO_REQUIRED when bankTransactionNo is empty")
	} else if !errors.As(err, &appErr) || appErr.Status != 400 || appErr.Code != "BANK_TRANSACTION_NO_REQUIRED" {
		t.Fatalf("expected 400 BANK_TRANSACTION_NO_REQUIRED, got %v", err)
	}

	// 5. 平台财务驳回无效回单 -> 状态退回 proof_rejected 并记录原因与历史
	rejected, err := svc.RejectCorporatePaymentProof(context.Background(), financeReviewer, poRes.Order.ID, RejectCorporateProofInput{
		Reason: "到账金额与采购单应付金额不一致，请补充银行电子回单",
	})
	if err != nil || rejected.Status != "proof_rejected" || rejected.ProofRejectionReason == "" || len(rejected.ProofRejectionHistory) != 1 {
		t.Fatalf("RejectCorporatePaymentProof failed: err=%v order=%+v", err, rejected)
	}

	// 6. 学校管理员重新上传有效回单 -> 状态重新进入 proof_submitted
	resubmitted, err := svc.SubmitCorporatePaymentProof(context.Background(), schoolAdmin, poRes.Order.ID, SubmitCorporateProofInput{
		ProofRef:  "ICBC-OK-20261229-8899",
		ProofNote: "已补齐差额并重传回单",
	})
	if err != nil || resubmitted.Status != "proof_submitted" || resubmitted.ProofRejectionReason != "" || len(resubmitted.ProofRejectionHistory) != 1 {
		t.Fatalf("resubmit proof failed: err=%v order=%+v", err, resubmitted)
	}

	// 7. 独立平台财务核验银行入账流水并确认生效
	completed, err := svc.ConfirmCorporateOrder(context.Background(), financeReviewer, poRes.Order.ID, ConfirmBillingOrderInput{
		BankTransactionNo: "BANK-ICBC-20261229-778899",
		ReviewNote:        "已核对企业网银实收全额到账",
	})
	if err != nil {
		t.Fatalf("ConfirmCorporateOrder failed: %v", err)
	}
	if completed.Order.Status != "paid" || completed.Order.BankTransactionNo != "BANK-ICBC-20261229-778899" {
		t.Fatalf("unexpected completed order: %+v", completed.Order)
	}
	if completed.Order.FinanceReviewedBy == nil || *completed.Order.FinanceReviewedBy != "fin_platform_1" {
		t.Fatalf("expected financeReviewedBy=fin_platform_1, got %+v", completed.Order.FinanceReviewedBy)
	}
	if completed.Plan == nil || completed.Plan.PlanCode != "campus_pro" || completed.Plan.MaxSeats != 2000 {
		t.Fatalf("expected activated campus_pro 2000 seats, got %+v", completed.Plan)
	}

	// 8. 非生产显式开启沙盒开关时允许受控模拟确认
	devSvc := NewBillingService(store, gw)
	devSvc.SetPlatformFinancePolicy(false, true, nil, nil)
	po2, err := devSvc.CreateCorporatePOOrder(context.Background(), schoolAdmin, CreateCorporatePOInput{
		PlanCode:     "campus_standard",
		BillingCycle: "monthly",
		SeatCount:    200,
	})
	if err != nil {
		t.Fatalf("CreateCorporatePOOrder po2 failed: %v", err)
	}
	if _, err := devSvc.SubmitCorporatePaymentProof(context.Background(), schoolAdmin, po2.Order.ID, SubmitCorporateProofInput{ProofRef: "SBX-REF-1"}); err != nil {
		t.Fatalf("SubmitCorporatePaymentProof po2 failed: %v", err)
	}
	sbxDone, err := devSvc.ConfirmCorporateOrderSandbox(context.Background(), schoolAdmin, po2.Order.ID, ConfirmBillingOrderInput{})
	if err != nil || sbxDone.Order.Status != "paid" {
		t.Fatalf("expected non-prod explicit sandbox corporate confirm to succeed, got err=%v res=%+v", err, sbxDone)
	}
}

func TestSchedulePlanChangeBlocksBillingBypassVectors(t *testing.T) {
	store := newStubBillingStore()
	now := time.Date(2026, 8, 1, 12, 0, 0, 0, time.UTC)
	pStart := now.AddDate(0, -1, 0).Format(time.RFC3339)
	pEnd := now.AddDate(0, 0, 15).Format(time.RFC3339)
	store.plans["sch_std"] = repository.SchoolPlan{
		SchoolID:           "sch_std",
		PlanCode:           "campus_standard",
		PlanName:           "智慧校园标准版",
		MaxSeats:           300,
		Status:             "active",
		BillingCycle:       "monthly",
		CurrentPeriodStart: &pStart,
		CurrentPeriodEnd:   &pEnd,
	}
	store.plans["sch_pro"] = repository.SchoolPlan{
		SchoolID:           "sch_pro",
		PlanCode:           "campus_pro",
		PlanName:           "智慧校园旗舰版",
		MaxSeats:           500,
		Status:             "active",
		BillingCycle:       "monthly",
		CurrentPeriodStart: &pStart,
		CurrentPeriodEnd:   &pEnd,
	}

	svc := NewBillingService(store, NewMockSignedPaymentGateway("sec"))
	svc.now = func() time.Time { return now }
	adminStd := &auth.AuthUser{ID: "adm_std", SchoolID: "sch_std", Role: "admin"}
	adminPro := &auth.AuthUser{ID: "adm_pro", SchoolID: "sch_pro", Role: "admin"}

	strPtr := func(v string) *string { return &v }
	intPtr := func(v int) *int { return &v }

	cases := []struct {
		name     string
		admin    *auth.AuthUser
		req      SchedulePlanChangeRequest
		wantCode string
	}{
		{
			name:  "same tier same seat same cycle renewal blocked",
			admin: adminStd,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd:  true,
				TargetPlanCode:     strPtr("campus_standard"),
				TargetSeatLimit:    intPtr(300),
				TargetBillingCycle: strPtr("monthly"),
			},
			wantCode: "SCHEDULED_SAME_PLAN_RENEWAL_FORBIDDEN",
		},
		{
			name:  "same tier omitted seat and cycle renewal blocked",
			admin: adminStd,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd: true,
				TargetPlanCode:    strPtr("campus_standard"),
			},
			wantCode: "SCHEDULED_SAME_PLAN_RENEWAL_FORBIDDEN",
		},
		{
			name:  "same tier seat expansion to 5000 blocked",
			admin: adminStd,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd: true,
				TargetPlanCode:    strPtr("campus_standard"),
				TargetSeatLimit:   intPtr(5000),
			},
			wantCode: "SCHEDULED_SEAT_EXPANSION_FORBIDDEN",
		},
		{
			name:  "downgrade tier with seat expansion blocked",
			admin: adminPro,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd: true,
				TargetPlanCode:    strPtr("campus_standard"),
				TargetSeatLimit:   intPtr(800),
			},
			wantCode: "SCHEDULED_SEAT_EXPANSION_FORBIDDEN",
		},
		{
			name:  "monthly to annual cycle extension same tier blocked",
			admin: adminStd,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd:  true,
				TargetPlanCode:     strPtr("campus_standard"),
				TargetSeatLimit:    intPtr(200),
				TargetBillingCycle: strPtr("annual"),
			},
			wantCode: "SCHEDULED_CYCLE_EXTENSION_FORBIDDEN",
		},
		{
			name:  "monthly to annual cycle extension on tier downgrade blocked",
			admin: adminPro,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd:  true,
				TargetPlanCode:     strPtr("campus_standard"),
				TargetSeatLimit:    intPtr(300),
				TargetBillingCycle: strPtr("annual"),
			},
			wantCode: "SCHEDULED_CYCLE_EXTENSION_FORBIDDEN",
		},
		{
			name:  "tier upgrade blocked",
			admin: adminStd,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd: true,
				TargetPlanCode:    strPtr("campus_pro"),
				TargetSeatLimit:   intPtr(300),
			},
			wantCode: "PLAN_UPGRADE_REQUIRES_CHECKOUT",
		},
		{
			name:  "invalid billing cycle blocked",
			admin: adminPro,
			req: SchedulePlanChangeRequest{
				CancelAtPeriodEnd:  true,
				TargetPlanCode:     strPtr("campus_standard"),
				TargetSeatLimit:    intPtr(300),
				TargetBillingCycle: strPtr("quarterly"),
			},
			wantCode: "INVALID_BILLING_CYCLE",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.SchedulePlanChange(context.Background(), tc.admin, tc.req)
			var appErr *apierror.AppError
			if !errors.As(err, &appErr) {
				t.Fatalf("expected *apierror.AppError, got %v", err)
			}
			if appErr.Status != http.StatusBadRequest || appErr.Code != tc.wantCode {
				t.Fatalf("got status=%d code=%s msg=%q, want status=400 code=%s", appErr.Status, appErr.Code, appErr.Message, tc.wantCode)
			}
		})
	}
}

func TestScheduledFreeDowngradePaidRenewalOrderAndLegacyInvalidDefense(t *testing.T) {
	store := newStubBillingStore()
	now := time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)
	pStart := now.AddDate(0, -1, 0).Format(time.RFC3339)
	pEndDue := now.Add(-time.Hour).Format(time.RFC3339)
	pEndFuture := now.AddDate(0, 0, 20).Format(time.RFC3339)

	strPtr := func(v string) *string { return &v }
	intPtr := func(v int) *int { return &v }

	// 1. 预约降级至 free：到期直接回退 60 席位免费版，不生成订单
	store.plans["sch_free"] = repository.SchoolPlan{
		SchoolID:           "sch_free",
		PlanCode:           "campus_standard",
		PlanName:           "智慧校园标准版",
		MaxSeats:           400,
		Status:             "active",
		BillingCycle:       "monthly",
		CurrentPeriodStart: &pStart,
		CurrentPeriodEnd:   &pEndFuture,
	}

	// 2. 合法付费降级（campus_pro 1000 年付 -> campus_standard 400 月付）：到期生成待付续单并先回退免费版，支付后激活
	store.plans["sch_downgrade"] = repository.SchoolPlan{
		SchoolID:           "sch_downgrade",
		PlanCode:           "campus_pro",
		PlanName:           "智慧校园旗舰版",
		MaxSeats:           1000,
		Status:             "active",
		BillingCycle:       "annual",
		CurrentPeriodStart: &pStart,
		CurrentPeriodEnd:   &pEndFuture,
	}

	// 3. 存量非法到期预约（同档位席位扩容至 50000 + 月转年）：到期结算二次断言拦截并回退免费版，不生成续单也不延长周期
	store.plans["sch_dirty_due"] = repository.SchoolPlan{
		SchoolID:              "sch_dirty_due",
		PlanCode:              "campus_pro",
		PlanName:              "智慧校园旗舰版",
		MaxSeats:              300,
		Status:                "active",
		BillingCycle:          "monthly",
		CurrentPeriodStart:    &pStart,
		CurrentPeriodEnd:      &pEndDue,
		CancelAtPeriodEnd:     true,
		ScheduledPlanTier:     strPtr("campus_pro"),
		ScheduledSeatLimit:    intPtr(50000),
		ScheduledBillingCycle: strPtr("annual"),
	}

	// 4. 存量非法未到期预约（同档位同席位续期）：启动清理仅清空预约字段，不削减当前已付费周期权益
	store.plans["sch_dirty_future"] = repository.SchoolPlan{
		SchoolID:              "sch_dirty_future",
		PlanCode:              "campus_standard",
		PlanName:              "智慧校园标准版",
		MaxSeats:              500,
		Status:                "active",
		BillingCycle:          "monthly",
		CurrentPeriodStart:    &pStart,
		CurrentPeriodEnd:      &pEndFuture,
		CancelAtPeriodEnd:     true,
		ScheduledPlanTier:     strPtr("campus_standard"),
		ScheduledSeatLimit:    intPtr(500),
		ScheduledBillingCycle: strPtr("monthly"),
	}

	gw := NewMockSignedPaymentGateway("renewal-secret")
	svc := NewBillingService(store, gw)
	svc.SetPlatformFinancePolicy(true, false, nil, nil)
	svc.now = func() time.Time { return now }

	// 管理员提交合法预约
	adminFree := &auth.AuthUser{ID: "adm_free", SchoolID: "sch_free", Role: "admin"}
	if _, err := svc.SchedulePlanChange(context.Background(), adminFree, SchedulePlanChangeRequest{
		CancelAtPeriodEnd: true,
		TargetPlanCode:    strPtr("free"),
	}); err != nil {
		t.Fatalf("schedule free failed: %v", err)
	}

	adminDown := &auth.AuthUser{ID: "adm_down", SchoolID: "sch_downgrade", Role: "admin"}
	schedDown, err := svc.SchedulePlanChange(context.Background(), adminDown, SchedulePlanChangeRequest{
		CancelAtPeriodEnd:  true,
		TargetPlanCode:     strPtr("campus_standard"),
		TargetSeatLimit:    intPtr(400),
		TargetBillingCycle: strPtr("monthly"),
	})
	if err != nil || schedDown.ScheduledPlanTier == nil || *schedDown.ScheduledPlanTier != "campus_standard" || schedDown.ScheduledSeatLimit == nil || *schedDown.ScheduledSeatLimit != 400 {
		t.Fatalf("schedule paid downgrade failed: err=%v plan=%+v", err, schedDown)
	}

	// 验证到期前 RevokeScheduledPlanChange 正常撤销且不提前削减权益
	revoked, err := svc.RevokeScheduledPlanChange(context.Background(), adminDown, "sch_downgrade")
	if err != nil || revoked.CancelAtPeriodEnd || revoked.ScheduledPlanTier != nil || revoked.MaxSeats != 1000 || revoked.PlanCode != "campus_pro" {
		t.Fatalf("revoke should clear schedule without reducing active entitlements: err=%v plan=%+v", err, revoked)
	}
	// 重新预约合法降级
	if _, err := svc.SchedulePlanChange(context.Background(), adminDown, SchedulePlanChangeRequest{
		CancelAtPeriodEnd:  true,
		TargetPlanCode:     strPtr("campus_standard"),
		TargetSeatLimit:    intPtr(400),
		TargetBillingCycle: strPtr("monthly"),
	}); err != nil {
		t.Fatalf("re-schedule paid downgrade failed: %v", err)
	}

	// 先运行到期结算，验证 sch_dirty_due 被二次断言拦截（不生成订单、回退 free）
	appliedDirty, err := svc.ProcessDueScheduledPlanChanges(context.Background())
	if err != nil || len(appliedDirty) != 1 {
		t.Fatalf("expected 1 due dirty record processed, got %+v err=%v", appliedDirty, err)
	}
	if appliedDirty[0].SchoolID != "sch_dirty_due" || appliedDirty[0].Outcome != "invalid_schedule_rejected" || appliedDirty[0].RenewalOrderID != "" || appliedDirty[0].ToPlanCode != "free" || appliedDirty[0].MaxSeats != 60 {
		t.Fatalf("expected dirty due record rejected & rolled back to free without order, got %+v", appliedDirty[0])
	}
	dirtyDuePlan, _ := store.GetSchoolPlanForBilling(context.Background(), "sch_dirty_due")
	if dirtyDuePlan.PlanCode != "free" || dirtyDuePlan.MaxSeats != 60 || dirtyDuePlan.CurrentPeriodEnd != nil {
		t.Fatalf("expected dirty due plan rolled back to free with nil period end, got %+v", dirtyDuePlan)
	}

	// 运行存量非法预约清理，验证 sch_dirty_future 的非法预约被清理但当前 500 席位标准版权益保留
	sanitized, err := svc.SanitizeInvalidScheduledPlanChanges(context.Background())
	if err != nil || len(sanitized) != 1 || sanitized[0].SchoolID != "sch_dirty_future" {
		t.Fatalf("expected 1 legacy invalid schedule sanitized, got %+v err=%v", sanitized, err)
	}
	dirtyFuturePlan, _ := store.GetSchoolPlanForBilling(context.Background(), "sch_dirty_future")
	if dirtyFuturePlan.PlanCode != "campus_standard" || dirtyFuturePlan.MaxSeats != 500 || dirtyFuturePlan.ScheduledPlanTier != nil || dirtyFuturePlan.CurrentPeriodEnd == nil {
		t.Fatalf("expected sanitized school to keep active paid plan intact, got %+v", dirtyFuturePlan)
	}

	// 推进时钟超过 pEndFuture，执行到期结算
	settleTime := now.AddDate(0, 0, 25)
	svc.now = func() time.Time { return settleTime }
	appliedAll, err := svc.ProcessDueScheduledPlanChanges(context.Background())
	if err != nil || len(appliedAll) != 2 {
		t.Fatalf("expected 2 due records (sch_free + sch_downgrade), got %+v err=%v", appliedAll, err)
	}

	bySchool := make(map[string]repository.AppliedScheduledPlanChange, len(appliedAll))
	for _, item := range appliedAll {
		bySchool[item.SchoolID] = item
	}

	// 验证 sch_free 回退 60 席位免费版且无订单
	freeItem := bySchool["sch_free"]
	if freeItem.Outcome != "downgraded_to_free" || freeItem.ToPlanCode != "free" || freeItem.MaxSeats != 60 || freeItem.RenewalOrderID != "" {
		t.Fatalf("unexpected sch_free settlement: %+v", freeItem)
	}
	if orders, _ := store.ListSchoolBillingOrders(context.Background(), "sch_free", 10); len(orders) != 0 {
		t.Fatalf("expected 0 orders for free downgrade, got %d", len(orders))
	}

	// 验证 sch_downgrade 先回退免费版并生成待支付续费订单，付款后才激活 campus_standard 400 席位
	downItem := bySchool["sch_downgrade"]
	if downItem.Outcome != "pending_renewal_order_created" || downItem.ToPlanCode != "free" || downItem.MaxSeats != 60 || downItem.RenewalOrderID == "" || downItem.RenewalTotalCents != 400*1200 {
		t.Fatalf("unexpected sch_downgrade settlement: %+v", downItem)
	}
	downPlanBeforePay, _ := store.GetSchoolPlanForBilling(context.Background(), "sch_downgrade")
	if downPlanBeforePay.PlanCode != "free" || downPlanBeforePay.MaxSeats != 60 || downPlanBeforePay.CurrentPeriodEnd != nil {
		t.Fatalf("expected sch_downgrade unpaid plan to remain free before payment, got %+v", downPlanBeforePay)
	}

	// 通过对公提交回单 + 独立平台财务核验到账完成续费订单 -> 激活 campus_standard 400 席位与新周期
	if _, err := svc.SubmitCorporatePaymentProof(context.Background(), adminDown, downItem.RenewalOrderID, SubmitCorporateProofInput{
		ProofRef: "BANK-REN-20260926-001",
	}); err != nil {
		t.Fatalf("SubmitCorporatePaymentProof for renewal order failed: %v", err)
	}
	financeReviewer := &auth.AuthUser{ID: "fin_1", Role: auth.RolePlatformFinance, Email: "fin@platform.edu"}
	completed, err := svc.ConfirmCorporateOrder(context.Background(), financeReviewer, downItem.RenewalOrderID, ConfirmBillingOrderInput{
		BankTransactionNo: "TXN-REN-001",
	})
	if err != nil {
		t.Fatalf("ConfirmCorporateOrder for renewal order failed: %v", err)
	}
	if completed.Order.Status != "paid" || completed.Plan == nil || completed.Plan.PlanCode != "campus_standard" || completed.Plan.MaxSeats != 400 || completed.Plan.BillingCycle != "monthly" || completed.Plan.CurrentPeriodEnd == nil {
		t.Fatalf("expected renewal order payment to activate campus_standard 400 monthly, got order=%+v plan=%+v", completed.Order, completed.Plan)
	}
}

func TestCancelFamilyAIPackServiceRoleAuditAndConflict(t *testing.T) {
	store := newStubBillingStore()
	gw := NewMockSignedPaymentGateway("cancel-secret")
	svc := NewBillingService(store, gw)

	parent := &auth.AuthUser{ID: "par_cancel_1", SchoolID: "sch_cancel_1", Role: "parent"}
	student := &auth.AuthUser{ID: "stu_cancel_1", SchoolID: "sch_cancel_1", Role: "student"}
	teacher := &auth.AuthUser{ID: "tch_cancel_1", SchoolID: "sch_cancel_1", Role: "teacher"}

	// 创建待支付加量包
	res, err := svc.PurchaseFamilyAIPack(context.Background(), parent, PurchaseFamilyPackInput{
		PackCode: "family_boost_200k",
	})
	if err != nil || res == nil || res.Pack == nil || res.Pack.Status != "pending" {
		t.Fatalf("PurchaseFamilyAIPack failed: res=%+v err=%v", res, err)
	}

	// 非家长角色必须被 MINOR_PAYMENT_FORBIDDEN 拦截
	for _, actor := range []*auth.AuthUser{student, teacher} {
		_, err := svc.CancelFamilyAIPack(context.Background(), actor, res.Pack.ID)
		if appErr, ok := err.(*apierror.AppError); !ok || appErr.Code != "MINOR_PAYMENT_FORBIDDEN" {
			t.Fatalf("expected MINOR_PAYMENT_FORBIDDEN for role %s, got %v", actor.Role, err)
		}
	}

	// 家长取消 pending 订单成功
	cancelled, err := svc.CancelFamilyAIPack(context.Background(), parent, res.Pack.ID)
	if err != nil || cancelled == nil || cancelled.Status != "cancelled" {
		t.Fatalf("expected cancelled pack, got pack=%+v err=%v", cancelled, err)
	}

	// 已激活订单拒绝取消（409 ORDER_CANCEL_NOT_ALLOWED）
	res2, err := svc.PurchaseFamilyAIPack(context.Background(), parent, PurchaseFamilyPackInput{
		PackCode: "family_boost_600k",
	})
	if err != nil {
		t.Fatalf("second PurchaseFamilyAIPack failed: %v", err)
	}
	if _, err := svc.ConfirmSandboxFamilyAIPack(context.Background(), parent, res2.Pack.ID); err != nil {
		t.Fatalf("ConfirmSandboxFamilyAIPack failed: %v", err)
	}
	_, err = svc.CancelFamilyAIPack(context.Background(), parent, res2.Pack.ID)
	if appErr, ok := err.(*apierror.AppError); !ok || appErr.Code != "ORDER_CANCEL_NOT_ALLOWED" {
		t.Fatalf("expected ORDER_CANCEL_NOT_ALLOWED for active pack, got %v", err)
	}
}
