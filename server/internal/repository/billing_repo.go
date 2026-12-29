package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// ==================== 学校账单订单、发票抬头、凭证与家庭 AI 加量包模型 ====================

type SchoolBillingOrder struct {
	ID                     string         `json:"id"`
	SchoolID               string         `json:"schoolId"`
	OrderNo                string         `json:"orderNo"`
	PlanCode               string         `json:"planCode"`
	PlanName               string         `json:"planName"`
	BillingCycle           string         `json:"billingCycle"` // "monthly" | "annual"
	SeatCount              int            `json:"seatCount"`
	DailyTokenLimit        int64          `json:"dailyTokenLimit"`
	UnitPriceCents         int            `json:"unitPriceCents"`
	SubtotalCents          int            `json:"subtotalCents"`
	DiscountCents          int            `json:"discountCents"`
	ProrationCreditCents   int            `json:"prorationCreditCents,omitempty"`
	ProrationRemainingDays int            `json:"prorationRemainingDays,omitempty"`
	ProrationDetail        map[string]any `json:"prorationDetail,omitempty"`
	TotalCents             int            `json:"totalCents"`
	Currency               string         `json:"currency"`
	PaymentMethod          string         `json:"paymentMethod"` // "online" | "corporate_po"
	PaymentProvider        string         `json:"paymentProvider"`
	ProviderTradeNo        string         `json:"providerTradeNo,omitempty"`
	CheckoutURL            string         `json:"checkoutUrl,omitempty"`
	Status                 string         `json:"status"` // "pending_payment" | "quote_issued" | "proof_submitted" | "paid" | "cancelled" | "refunded"
	QuoteNo                string         `json:"quoteNo,omitempty"`
	PaymentProofRef        string         `json:"paymentProofRef,omitempty"`
	PaymentProofNote       string         `json:"paymentProofNote,omitempty"`
	BuyerUserID            *string        `json:"buyerUserId,omitempty"`
	BuyerName              string         `json:"buyerName,omitempty"`
	ConfirmedBy            *string        `json:"confirmedBy,omitempty"`
	PaidAt                 *string        `json:"paidAt,omitempty"`
	PeriodStart            *string        `json:"periodStart,omitempty"`
	PeriodEnd              *string        `json:"periodEnd,omitempty"`
	CancelledAt            *string        `json:"cancelledAt,omitempty"`
	CancelledBy            *string        `json:"cancelledBy,omitempty"`
	CancelReason           string         `json:"cancelReason,omitempty"`
	RefundedAt             *string        `json:"refundedAt,omitempty"`
	RefundedBy             *string        `json:"refundedBy,omitempty"`
	RefundAmountCents      int            `json:"refundAmountCents,omitempty"`
	RefundReason           string         `json:"refundReason,omitempty"`
	GatewayRefundID        string         `json:"gatewayRefundId,omitempty"`
	CreatedAt              string         `json:"createdAt"`
	UpdatedAt              string         `json:"updatedAt"`
}

type CreateBillingOrderInput struct {
	SchoolID               string
	OrderNo                string
	PlanCode               string
	PlanName               string
	BillingCycle           string
	SeatCount              int
	DailyTokenLimit        int64
	UnitPriceCents         int
	SubtotalCents          int
	DiscountCents          int
	ProrationCreditCents   int
	ProrationRemainingDays int
	ProrationDetail        map[string]any
	TotalCents             int
	Currency               string
	PaymentMethod          string
	PaymentProvider        string
	ProviderTradeNo        string
	CheckoutURL            string
	Status                 string
	QuoteNo                string
	PeriodStart            *time.Time
	PeriodEnd              *time.Time
	BuyerUserID            string
	BuyerName              string
}

type SchedulePlanChangeInput struct {
	SchoolID              string
	CancelAtPeriodEnd     bool
	ScheduledPlanTier     *string
	ScheduledSeatLimit    *int
	ScheduledBillingCycle *string
	RequestedBy           string
}

type RefundBillingOrderInput struct {
	SchoolID          string
	OrderID           string
	RefundedBy        string
	RefundAmountCents int
	RefundReason      string
	GatewayRefundID   string
	RefundedAt        time.Time
	RollbackToFree    bool
}

type RefundBillingOrderResult struct {
	Order *SchoolBillingOrder `json:"order"`
	Plan  *SchoolPlan         `json:"plan,omitempty"`
}

type AppliedScheduledPlanChange struct {
	SchoolID     string
	FromPlanCode string
	ToPlanCode   string
	MaxSeats     int
}

type ActivateFamilyAIPackInput struct {
	OrderNo         string
	ProviderTradeNo string
	PaidAt          time.Time
	ExpiresAt       time.Time
}

type RefundFamilyAIPackInput struct {
	SchoolID        string
	ParentUserID    string
	PackID          string
	RefundReason    string
	GatewayRefundID string
	RefundedAt      time.Time
}

type SchoolInvoiceProfile struct {
	SchoolID       string  `json:"schoolId"`
	Title          string  `json:"title"`
	TaxID          string  `json:"taxId"`
	InvoiceType    string  `json:"invoiceType"` // "vat_normal" | "vat_special" | "electronic_receipt"
	BankName       string  `json:"bankName"`
	BankAccount    string  `json:"bankAccount"`
	AddressPhone   string  `json:"addressPhone"`
	RecipientEmail string  `json:"recipientEmail"`
	UpdatedBy      *string `json:"updatedBy,omitempty"`
	CreatedAt      string  `json:"createdAt,omitempty"`
	UpdatedAt      string  `json:"updatedAt,omitempty"`
}

type UpsertSchoolInvoiceProfileInput struct {
	SchoolID       string
	Title          string
	TaxID          string
	InvoiceType    string
	BankName       string
	BankAccount    string
	AddressPhone   string
	RecipientEmail string
	UpdatedBy      string
}

type SchoolBillingVoucher struct {
	ID           string         `json:"id"`
	SchoolID     string         `json:"schoolId"`
	OrderID      string         `json:"orderId"`
	VoucherNo    string         `json:"voucherNo"`
	VoucherType  string         `json:"voucherType"` // "receipt" | "invoice" | "quote"
	InvoiceTitle string         `json:"invoiceTitle"`
	TaxID        string         `json:"taxId"`
	AmountCents  int            `json:"amountCents"`
	Currency     string         `json:"currency"`
	Status       string         `json:"status"` // "issued" | "void"
	IssuedAt     string         `json:"issuedAt"`
	Payload      map[string]any `json:"payload,omitempty"`
	CreatedAt    string         `json:"createdAt"`
}

type CreateBillingVoucherInput struct {
	SchoolID     string
	OrderID      string
	VoucherNo    string
	VoucherType  string
	InvoiceTitle string
	TaxID        string
	AmountCents  int
	Currency     string
	Payload      map[string]any
}

type CompleteBillingOrderInput struct {
	SchoolID        string
	OrderID         string
	ProviderTradeNo string
	ConfirmedBy     string
	PaidAt          time.Time
	PeriodStart     time.Time
	PeriodEnd       time.Time
	VoucherNo       string
	VoucherType     string
}

type CompleteBillingOrderResult struct {
	Order   *SchoolBillingOrder   `json:"order"`
	Plan    *SchoolPlan           `json:"plan"`
	Voucher *SchoolBillingVoucher `json:"voucher"`
}

type FamilyAIPack struct {
	ID              string  `json:"id"`
	SchoolID        string  `json:"schoolId"`
	ParentUserID    string  `json:"parentUserId"`
	StudentUserID   *string `json:"studentUserId,omitempty"`
	OrderNo         string  `json:"orderNo"`
	PackCode        string  `json:"packCode"`
	PackName        string  `json:"packName"`
	TotalTokens     int64   `json:"totalTokens"`
	UsedTokens      int64   `json:"usedTokens"`
	RemainingTokens int64   `json:"remainingTokens"`
	PriceCents      int     `json:"priceCents"`
	Currency        string  `json:"currency"`
	PaymentProvider string  `json:"paymentProvider"`
	ProviderTradeNo string  `json:"providerTradeNo,omitempty"`
	CheckoutURL     string  `json:"checkoutUrl,omitempty"`
	Status          string  `json:"status"` // "pending" | "active" | "exhausted" | "expired" | "refunded"
	PaidAt          *string `json:"paidAt,omitempty"`
	RefundedAt      *string `json:"refundedAt,omitempty"`
	RefundReason    string  `json:"refundReason,omitempty"`
	GatewayRefundID string  `json:"gatewayRefundId,omitempty"`
	ExpiresAt       string  `json:"expiresAt"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
}

type CreateFamilyAIPackInput struct {
	SchoolID        string
	ParentUserID    string
	StudentUserID   *string
	OrderNo         string
	PackCode        string
	PackName        string
	TotalTokens     int64
	PriceCents      int
	Currency        string
	PaymentProvider string
	ProviderTradeNo string
	CheckoutURL     string
	Status          string
	PaidAt          *time.Time
	ExpiresAt       time.Time
}

// BillingStore 抽象校园账单订单、发票抬头、凭证及家庭 AI 加量包的持久化接口。
type BillingStore interface {
	GetSchoolPlanForBilling(ctx context.Context, schoolID string) (*SchoolPlan, error)
	ScheduleSchoolPlanChange(ctx context.Context, in SchedulePlanChangeInput) (*SchoolPlan, error)
	RevokeSchoolPlanChange(ctx context.Context, schoolID, actorID string) (*SchoolPlan, error)
	ApplyDueScheduledPlanChanges(ctx context.Context, now time.Time) ([]AppliedScheduledPlanChange, error)

	CreateBillingOrder(ctx context.Context, in CreateBillingOrderInput) (*SchoolBillingOrder, error)
	UpdateOrderCheckoutSession(ctx context.Context, schoolID, orderID, provider, tradeNo, checkoutURL string) (*SchoolBillingOrder, error)
	GetBillingOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error)
	GetBillingOrderByNo(ctx context.Context, orderNo string) (*SchoolBillingOrder, error)
	ListSchoolBillingOrders(ctx context.Context, schoolID string, limit int) ([]SchoolBillingOrder, error)
	SubmitOrderPaymentProof(ctx context.Context, schoolID, orderID, proofRef, proofNote string) (*SchoolBillingOrder, error)
	CompleteBillingOrderAndApplyPlan(ctx context.Context, in CompleteBillingOrderInput) (*CompleteBillingOrderResult, error)
	CancelBillingOrder(ctx context.Context, schoolID, orderID, actorID, reason string) (*SchoolBillingOrder, error)
	RefundBillingOrderAndRollbackPlan(ctx context.Context, in RefundBillingOrderInput) (*RefundBillingOrderResult, error)

	GetSchoolInvoiceProfile(ctx context.Context, schoolID string) (*SchoolInvoiceProfile, error)
	UpsertSchoolInvoiceProfile(ctx context.Context, in UpsertSchoolInvoiceProfileInput) (*SchoolInvoiceProfile, error)

	CreateBillingVoucher(ctx context.Context, in CreateBillingVoucherInput) (*SchoolBillingVoucher, error)
	GetLatestBillingVoucherByOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingVoucher, error)
	ListSchoolBillingVouchers(ctx context.Context, schoolID string, limit int) ([]SchoolBillingVoucher, error)

	CreateFamilyAIPack(ctx context.Context, in CreateFamilyAIPackInput) (*FamilyAIPack, error)
	GetFamilyAIPackByID(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error)
	GetFamilyAIPackByNo(ctx context.Context, orderNo string) (*FamilyAIPack, error)
	ActivateFamilyAIPack(ctx context.Context, in ActivateFamilyAIPackInput) (*FamilyAIPack, error)
	RefundFamilyAIPack(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error)
	ListParentFamilyAIPacks(ctx context.Context, schoolID, parentUserID string, limit int) ([]FamilyAIPack, error)
	GetUserActiveFamilyPackSummary(ctx context.Context, schoolID, userID, role string, now time.Time) (remainingTokens int64, activeCount int, err error)
	IsParentLinkedToStudentInSchool(ctx context.Context, schoolID, parentUserID, studentUserID string) (bool, error)
	ListStudentLinkedParentIDs(ctx context.Context, schoolID, studentUserID string) ([]string, error)
	DispatchBillingNotifications(ctx context.Context, items []NotificationInput)
}

type BillingRepository struct {
	pool *pgxpool.Pool
}

func NewBillingRepository(pool *pgxpool.Pool) *BillingRepository {
	return &BillingRepository{pool: pool}
}

var _ BillingStore = (*BillingRepository)(nil)

const billingOrderSelectColumns = `
	id, school_id, order_no, plan_code, plan_name, billing_cycle, seat_count,
	daily_token_limit, unit_price_cents, subtotal_cents, discount_cents,
	proration_credit_cents, proration_remaining_days, proration_detail_json,
	total_cents, currency, payment_method, payment_provider, provider_trade_no,
	checkout_url, status, quote_no, payment_proof_ref, payment_proof_note,
	buyer_user_id, buyer_name, confirmed_by, paid_at, period_start, period_end,
	cancelled_at, cancelled_by, cancel_reason, refunded_at, refunded_by,
	refund_amount_cents, refund_reason, gateway_refund_id, created_at, updated_at
`

func scanBillingOrder(row pgx.Row) (*SchoolBillingOrder, error) {
	var o SchoolBillingOrder
	var prorationRaw []byte
	var paidAt, periodStart, periodEnd, cancelledAt, refundedAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&o.ID, &o.SchoolID, &o.OrderNo, &o.PlanCode, &o.PlanName, &o.BillingCycle, &o.SeatCount,
		&o.DailyTokenLimit, &o.UnitPriceCents, &o.SubtotalCents, &o.DiscountCents,
		&o.ProrationCreditCents, &o.ProrationRemainingDays, &prorationRaw,
		&o.TotalCents, &o.Currency, &o.PaymentMethod, &o.PaymentProvider, &o.ProviderTradeNo,
		&o.CheckoutURL, &o.Status, &o.QuoteNo, &o.PaymentProofRef, &o.PaymentProofNote,
		&o.BuyerUserID, &o.BuyerName, &o.ConfirmedBy, &paidAt, &periodStart, &periodEnd,
		&cancelledAt, &o.CancelledBy, &o.CancelReason, &refundedAt, &o.RefundedBy,
		&o.RefundAmountCents, &o.RefundReason, &o.GatewayRefundID, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	if len(prorationRaw) > 0 {
		var m map[string]any
		if json.Unmarshal(prorationRaw, &m) == nil && len(m) > 0 {
			o.ProrationDetail = m
		}
	}
	if paidAt != nil {
		ts := paidAt.UTC().Format(time.RFC3339)
		o.PaidAt = &ts
	}
	if periodStart != nil {
		ts := periodStart.UTC().Format(time.RFC3339)
		o.PeriodStart = &ts
	}
	if periodEnd != nil {
		ts := periodEnd.UTC().Format(time.RFC3339)
		o.PeriodEnd = &ts
	}
	if cancelledAt != nil {
		ts := cancelledAt.UTC().Format(time.RFC3339)
		o.CancelledAt = &ts
	}
	if refundedAt != nil {
		ts := refundedAt.UTC().Format(time.RFC3339)
		o.RefundedAt = &ts
	}
	o.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	o.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &o, nil
}

const billingSchoolPlanSelectColumns = `
	school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
	trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
	unit_price_cents, currency, cancel_at_period_end, scheduled_plan_tier,
	scheduled_seat_limit, scheduled_billing_cycle, scheduled_change_requested_at,
	scheduled_change_requested_by, updated_by, created_at, updated_at
`

func scanBillingSchoolPlan(row pgx.Row) (*SchoolPlan, error) {
	var p SchoolPlan
	var trialEndsAt, periodStart, periodEnd, scheduledAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&p.SchoolID, &p.PlanCode, &p.PlanName, &p.MaxSeats, &p.DefaultDailyTokenLimit,
		&trialEndsAt, &p.Status, &p.BillingCycle, &periodStart, &periodEnd,
		&p.UnitPriceCents, &p.Currency, &p.CancelAtPeriodEnd, &p.ScheduledPlanTier,
		&p.ScheduledSeatLimit, &p.ScheduledBillingCycle, &scheduledAt,
		&p.ScheduledChangeRequestedBy, &p.UpdatedBy, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	if trialEndsAt != nil {
		ts := trialEndsAt.UTC().Format(time.RFC3339)
		p.TrialEndsAt = &ts
	}
	if periodStart != nil {
		ts := periodStart.UTC().Format(time.RFC3339)
		p.CurrentPeriodStart = &ts
	}
	if periodEnd != nil {
		ts := periodEnd.UTC().Format(time.RFC3339)
		p.CurrentPeriodEnd = &ts
	}
	if scheduledAt != nil {
		ts := scheduledAt.UTC().Format(time.RFC3339)
		p.ScheduledChangeRequestedAt = &ts
	}
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func (r *BillingRepository) GetSchoolPlanForBilling(ctx context.Context, schoolID string) (*SchoolPlan, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	p, err := scanBillingSchoolPlan(r.pool.QueryRow(ctx,
		`SELECT `+billingSchoolPlanSelectColumns+` FROM school_plans WHERE school_id = $1`,
		strings.TrimSpace(schoolID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询学校订阅套餐失败")
	}
	return p, nil
}

func (r *BillingRepository) ScheduleSchoolPlanChange(ctx context.Context, in SchedulePlanChangeInput) (*SchoolPlan, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法预约期末变更")
	}
	var reqBy *string
	if ub := strings.TrimSpace(in.RequestedBy); ub != "" {
		reqBy = &ub
	}
	p, err := scanBillingSchoolPlan(r.pool.QueryRow(ctx,
		`UPDATE school_plans
		 SET cancel_at_period_end = $2,
		     scheduled_plan_tier = $3,
		     scheduled_seat_limit = $4,
		     scheduled_billing_cycle = $5,
		     scheduled_change_requested_at = NOW(),
		     scheduled_change_requested_by = $6,
		     updated_by = COALESCE($6, updated_by),
		     updated_at = NOW()
		 WHERE school_id = $1 AND status = 'active'
		 RETURNING `+billingSchoolPlanSelectColumns,
		strings.TrimSpace(in.SchoolID),
		in.CancelAtPeriodEnd,
		in.ScheduledPlanTier,
		in.ScheduledSeatLimit,
		in.ScheduledBillingCycle,
		reqBy,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("PLAN_NOT_ACTIVE", "当前学校不存在生效中的付费订阅，无法预约期末变更")
	}
	if err != nil {
		return nil, apierror.Internal("保存期末订阅变更预约失败")
	}
	return p, nil
}

func (r *BillingRepository) RevokeSchoolPlanChange(ctx context.Context, schoolID, actorID string) (*SchoolPlan, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法撤销期末预约")
	}
	var reqBy *string
	if ub := strings.TrimSpace(actorID); ub != "" {
		reqBy = &ub
	}
	p, err := scanBillingSchoolPlan(r.pool.QueryRow(ctx,
		`UPDATE school_plans
		 SET cancel_at_period_end = FALSE,
		     scheduled_plan_tier = NULL,
		     scheduled_seat_limit = NULL,
		     scheduled_billing_cycle = NULL,
		     scheduled_change_requested_at = NULL,
		     scheduled_change_requested_by = NULL,
		     updated_by = COALESCE($2, updated_by),
		     updated_at = NOW()
		 WHERE school_id = $1
		 RETURNING `+billingSchoolPlanSelectColumns,
		strings.TrimSpace(schoolID),
		reqBy,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("PLAN_NOT_FOUND", "学校订阅记录不存在")
	}
	if err != nil {
		return nil, apierror.Internal("撤销期末订阅变更预约失败")
	}
	return p, nil
}

func (r *BillingRepository) ApplyDueScheduledPlanChanges(ctx context.Context, now time.Time) ([]AppliedScheduledPlanChange, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启到期订阅结算事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx,
		`SELECT school_id, plan_code, cancel_at_period_end, scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle
		 FROM school_plans
		 WHERE status = 'active'
		   AND current_period_end IS NOT NULL
		   AND current_period_end <= $1
		   AND (cancel_at_period_end = TRUE OR scheduled_plan_tier IS NOT NULL)
		 FOR UPDATE SKIP LOCKED`,
		now.UTC(),
	)
	if err != nil {
		return nil, apierror.Internal("扫描到期预约订阅失败")
	}

	type dueRow struct {
		schoolID       string
		fromPlan       string
		cancelAtEnd    bool
		scheduledTier  *string
		scheduledSeats *int
		scheduledCycle *string
	}
	dueList := make([]dueRow, 0)
	for rows.Next() {
		var d dueRow
		if err := rows.Scan(&d.schoolID, &d.fromPlan, &d.cancelAtEnd, &d.scheduledTier, &d.scheduledSeats, &d.scheduledCycle); err != nil {
			rows.Close()
			return nil, apierror.Internal("解析到期预约订阅失败")
		}
		dueList = append(dueList, d)
	}
	rows.Close()

	applied := make([]AppliedScheduledPlanChange, 0, len(dueList))
	for _, d := range dueList {
		targetTier := "free"
		if d.scheduledTier != nil && strings.TrimSpace(*d.scheduledTier) != "" {
			targetTier = strings.TrimSpace(*d.scheduledTier)
		}
		planName := "校园免费版"
		maxSeats := 60
		dailyLimit := int64(150000)
		unitPrice := 0
		cycle := "monthly"
		var newPeriodEnd *time.Time

		switch targetTier {
		case "campus_standard":
			planName = "智慧校园标准版"
			maxSeats = 600
			if d.scheduledSeats != nil && *d.scheduledSeats >= 100 {
				maxSeats = *d.scheduledSeats
			}
			dailyLimit = max(int64(1500000), int64(maxSeats)*2500)
			if d.scheduledCycle != nil && *d.scheduledCycle == "annual" {
				cycle = "annual"
				unitPrice = 960
				pe := now.UTC().AddDate(1, 0, 0)
				newPeriodEnd = &pe
			} else {
				cycle = "monthly"
				unitPrice = 1200
				pe := now.UTC().AddDate(0, 1, 0)
				newPeriodEnd = &pe
			}
		case "campus_pro":
			planName = "智慧校园旗舰版"
			maxSeats = 2000
			if d.scheduledSeats != nil && *d.scheduledSeats >= 300 {
				maxSeats = *d.scheduledSeats
			}
			dailyLimit = max(int64(5000000), int64(maxSeats)*3000)
			if d.scheduledCycle != nil && *d.scheduledCycle == "annual" {
				cycle = "annual"
				unitPrice = 1920
				pe := now.UTC().AddDate(1, 0, 0)
				newPeriodEnd = &pe
			} else {
				cycle = "monthly"
				unitPrice = 2400
				pe := now.UTC().AddDate(0, 1, 0)
				newPeriodEnd = &pe
			}
		default:
			targetTier = "free"
			planName = "校园免费版"
			maxSeats = 60
			dailyLimit = 150000
			unitPrice = 0
			cycle = "monthly"
			newPeriodEnd = nil
		}

		_, err := tx.Exec(ctx,
			`UPDATE school_plans
			 SET plan_code = $2,
			     plan_name = $3,
			     max_seats = $4,
			     default_daily_token_limit = $5,
			     status = 'active',
			     billing_cycle = $6,
			     current_period_start = CASE WHEN $7::timestamptz IS NOT NULL THEN $8 ELSE NULL END,
			     current_period_end = $7::timestamptz,
			     unit_price_cents = $9,
			     cancel_at_period_end = FALSE,
			     scheduled_plan_tier = NULL,
			     scheduled_seat_limit = NULL,
			     scheduled_billing_cycle = NULL,
			     scheduled_change_requested_at = NULL,
			     scheduled_change_requested_by = NULL,
			     updated_at = NOW()
			 WHERE school_id = $1`,
			d.schoolID, targetTier, planName, maxSeats, dailyLimit,
			cycle, newPeriodEnd, now.UTC(), unitPrice,
		)
		if err != nil {
			return nil, apierror.Internal("执行到期订阅切换失败")
		}
		applied = append(applied, AppliedScheduledPlanChange{
			SchoolID:     d.schoolID,
			FromPlanCode: d.fromPlan,
			ToPlanCode:   targetTier,
			MaxSeats:     maxSeats,
		})
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交到期订阅结算事务失败")
	}
	return applied, nil
}

func (r *BillingRepository) CreateBillingOrder(ctx context.Context, in CreateBillingOrderInput) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法创建账单订单")
	}
	id := "ord_" + ai.RandomHex(6)
	var buyerID *string
	if b := strings.TrimSpace(in.BuyerUserID); b != "" {
		buyerID = &b
	}
	prorationBytes, _ := json.Marshal(in.ProrationDetail)
	if len(prorationBytes) == 0 || string(prorationBytes) == "null" {
		prorationBytes = []byte("{}")
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`INSERT INTO school_billing_orders (
			id, school_id, order_no, plan_code, plan_name, billing_cycle, seat_count,
			daily_token_limit, unit_price_cents, subtotal_cents, discount_cents,
			proration_credit_cents, proration_remaining_days, proration_detail_json,
			total_cents, currency, payment_method, payment_provider, provider_trade_no,
			checkout_url, status, quote_no, period_start, period_end,
			buyer_user_id, buyer_name, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11,
			$12, $13, $14::jsonb,
			$15, $16, $17, $18, $19,
			$20, $21, $22, $23, $24,
			$25, $26, NOW(), NOW()
		)
		RETURNING `+billingOrderSelectColumns,
		id,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.OrderNo),
		strings.TrimSpace(in.PlanCode),
		strings.TrimSpace(in.PlanName),
		strings.TrimSpace(in.BillingCycle),
		in.SeatCount,
		in.DailyTokenLimit,
		in.UnitPriceCents,
		in.SubtotalCents,
		in.DiscountCents,
		in.ProrationCreditCents,
		in.ProrationRemainingDays,
		string(prorationBytes),
		in.TotalCents,
		strings.TrimSpace(in.Currency),
		strings.TrimSpace(in.PaymentMethod),
		strings.TrimSpace(in.PaymentProvider),
		strings.TrimSpace(in.ProviderTradeNo),
		strings.TrimSpace(in.CheckoutURL),
		strings.TrimSpace(in.Status),
		strings.TrimSpace(in.QuoteNo),
		in.PeriodStart,
		in.PeriodEnd,
		buyerID,
		strings.TrimSpace(in.BuyerName),
	))
	if err != nil {
		return nil, apierror.Internal("创建校园账单订单失败")
	}
	return o, nil
}

func (r *BillingRepository) UpdateOrderCheckoutSession(ctx context.Context, schoolID, orderID, provider, tradeNo, checkoutURL string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪")
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET payment_provider = CASE WHEN $3 <> '' THEN $3 ELSE payment_provider END,
		     provider_trade_no = CASE WHEN $4 <> '' THEN $4 ELSE provider_trade_no END,
		     checkout_url = CASE WHEN $5 <> '' THEN $5 ELSE checkout_url END,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2
		 RETURNING `+billingOrderSelectColumns,
		strings.TrimSpace(schoolID),
		strings.TrimSpace(orderID),
		strings.TrimSpace(provider),
		strings.TrimSpace(tradeNo),
		strings.TrimSpace(checkoutURL),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if err != nil {
		return nil, apierror.Internal("更新收银台会话失败")
	}
	return o, nil
}

func (r *BillingRepository) GetBillingOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE school_id = $1 AND id = $2`,
		strings.TrimSpace(schoolID), strings.TrimSpace(orderID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询账单订单失败")
	}
	return o, nil
}

func (r *BillingRepository) GetBillingOrderByNo(ctx context.Context, orderNo string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE order_no = $1`,
		strings.TrimSpace(orderNo),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("按订单号查询账单失败")
	}
	return o, nil
}

func (r *BillingRepository) ListSchoolBillingOrders(ctx context.Context, schoolID string, limit int) ([]SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return []SchoolBillingOrder{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE school_id = $1
		 ORDER BY created_at DESC
		 LIMIT $2`,
		strings.TrimSpace(schoolID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询历史账单列表失败")
	}
	defer rows.Close()

	res := make([]SchoolBillingOrder, 0)
	for rows.Next() {
		o, err := scanBillingOrder(rows)
		if err != nil {
			return nil, apierror.Internal("解析历史账单记录失败")
		}
		res = append(res, *o)
	}
	return res, nil
}

func (r *BillingRepository) SubmitOrderPaymentProof(ctx context.Context, schoolID, orderID, proofRef, proofNote string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法提交付款凭证")
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET payment_proof_ref = $3,
		     payment_proof_note = $4,
		     status = 'proof_submitted',
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status IN ('quote_issued', 'pending_payment', 'proof_submitted')
		 RETURNING `+billingOrderSelectColumns,
		strings.TrimSpace(schoolID),
		strings.TrimSpace(orderID),
		strings.TrimSpace(proofRef),
		strings.TrimSpace(proofNote),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或当前状态不允许上传付款凭证")
	}
	if err != nil {
		return nil, apierror.Internal("保存对公付款凭证失败")
	}
	return o, nil
}

// CompleteBillingOrderAndApplyPlan 在单个 PostgreSQL 事务中原子完成：
// 1. 锁定并更新账单订单状态为 paid
// 2. 更新学校套餐表 school_plans（档位、席位上限、日配额、计费周期、生效周期、状态 active）
// 3. 生成对应账单收据/发票凭证记录 school_billing_vouchers
func (r *BillingRepository) CompleteBillingOrderAndApplyPlan(ctx context.Context, in CompleteBillingOrderInput) (*CompleteBillingOrderResult, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法完成账单生效")
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启账单生效事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sid := strings.TrimSpace(in.SchoolID)
	oid := strings.TrimSpace(in.OrderID)
	var confirmedBy *string
	if cb := strings.TrimSpace(in.ConfirmedBy); cb != "" {
		confirmedBy = &cb
	}

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'paid',
		     provider_trade_no = CASE WHEN $3 <> '' THEN $3 ELSE provider_trade_no END,
		     confirmed_by = COALESCE($4, confirmed_by),
		     paid_at = $5,
		     period_start = $6,
		     period_end = $7,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status IN ('pending_payment', 'quote_issued', 'proof_submitted')
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, strings.TrimSpace(in.ProviderTradeNo), confirmedBy,
		in.PaidAt.UTC(), in.PeriodStart.UTC(), in.PeriodEnd.UTC(),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		// 幂等检查：若同订单号与同流水号已支付，返回当前已生效结果
		existing, gErr := scanBillingOrder(tx.QueryRow(ctx,
			`SELECT `+billingOrderSelectColumns+` FROM school_billing_orders WHERE school_id = $1 AND id = $2`,
			sid, oid,
		))
		if gErr == nil && existing != nil && existing.Status == "paid" &&
			(strings.TrimSpace(in.ProviderTradeNo) == "" || existing.ProviderTradeNo == strings.TrimSpace(in.ProviderTradeNo)) {
			existingPlan, _ := scanBillingSchoolPlan(tx.QueryRow(ctx,
				`SELECT `+billingSchoolPlanSelectColumns+` FROM school_plans WHERE school_id = $1`, sid,
			))
			existingVoucher, _ := scanBillingVoucher(tx.QueryRow(ctx,
				`SELECT id, school_id, order_id, voucher_no, voucher_type,
				        invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at
				 FROM school_billing_vouchers WHERE school_id = $1 AND order_id = $2 ORDER BY created_at DESC LIMIT 1`,
				sid, oid,
			))
			return &CompleteBillingOrderResult{
				Order:   existing,
				Plan:    existingPlan,
				Voucher: existingVoucher,
			}, nil
		}
		return nil, apierror.Conflict("ORDER_ALREADY_COMPLETED", "该订单不存在或已完成支付/已取消")
	}
	if err != nil {
		return nil, apierror.Internal("更新账单支付状态失败")
	}

	plan, err := scanBillingSchoolPlan(tx.QueryRow(ctx,
		`INSERT INTO school_plans (
			school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
			trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
			unit_price_cents, currency, cancel_at_period_end, scheduled_plan_tier,
			scheduled_seat_limit, scheduled_billing_cycle, scheduled_change_requested_at,
			scheduled_change_requested_by, updated_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, NULL, 'active', $6, $7, $8, $9, $10, FALSE, NULL, NULL, NULL, NULL, NULL, $11, NOW(), NOW())
		ON CONFLICT (school_id) DO UPDATE SET
			plan_code = EXCLUDED.plan_code,
			plan_name = EXCLUDED.plan_name,
			max_seats = EXCLUDED.max_seats,
			default_daily_token_limit = EXCLUDED.default_daily_token_limit,
			trial_ends_at = NULL,
			status = 'active',
			billing_cycle = EXCLUDED.billing_cycle,
			current_period_start = EXCLUDED.current_period_start,
			current_period_end = EXCLUDED.current_period_end,
			unit_price_cents = EXCLUDED.unit_price_cents,
			currency = EXCLUDED.currency,
			cancel_at_period_end = FALSE,
			scheduled_plan_tier = NULL,
			scheduled_seat_limit = NULL,
			scheduled_billing_cycle = NULL,
			scheduled_change_requested_at = NULL,
			scheduled_change_requested_by = NULL,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
		RETURNING `+billingSchoolPlanSelectColumns,
		sid, order.PlanCode, order.PlanName, order.SeatCount, order.DailyTokenLimit,
		order.BillingCycle, in.PeriodStart.UTC(), in.PeriodEnd.UTC(),
		order.UnitPriceCents, order.Currency, confirmedBy,
	))
	if err != nil {
		return nil, apierror.Internal("事务内同步学校套餐失败")
	}

	// 读取学校发票抬头（若未配置则使用默认学校名称占位）
	var invTitle, invTaxID string
	_ = tx.QueryRow(ctx,
		`SELECT title, tax_id FROM school_invoice_profiles WHERE school_id = $1`,
		sid,
	).Scan(&invTitle, &invTaxID)

	voucherType := strings.TrimSpace(in.VoucherType)
	if voucherType == "" {
		if strings.TrimSpace(invTitle) != "" {
			voucherType = "invoice"
		} else {
			voucherType = "receipt"
		}
	}
	voucherPayload, _ := json.Marshal(map[string]any{
		"orderNo":       order.OrderNo,
		"planCode":      order.PlanCode,
		"planName":      order.PlanName,
		"billingCycle":  order.BillingCycle,
		"seatCount":     order.SeatCount,
		"paymentMethod": order.PaymentMethod,
		"periodStart":   in.PeriodStart.UTC().Format(time.RFC3339),
		"periodEnd":     in.PeriodEnd.UTC().Format(time.RFC3339),
	})

	voucherID := "vch_" + ai.RandomHex(6)
	voucher, err := scanBillingVoucher(tx.QueryRow(ctx,
		`INSERT INTO school_billing_vouchers (
			id, school_id, order_id, voucher_no, voucher_type,
			invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'issued', NOW(), $10::jsonb, NOW())
		RETURNING id, school_id, order_id, voucher_no, voucher_type,
		          invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at`,
		voucherID, sid, order.ID, strings.TrimSpace(in.VoucherNo), voucherType,
		invTitle, invTaxID, order.TotalCents, order.Currency, string(voucherPayload),
	))
	if err != nil {
		return nil, apierror.Internal("生成账单凭证失败")
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交账单生效事务失败")
	}

	return &CompleteBillingOrderResult{
		Order:   order,
		Plan:    plan,
		Voucher: voucher,
	}, nil
}

// CancelBillingOrder 取消 pending_payment 或 quote_issued 状态的学校订单并作废关联报价凭证。
func (r *BillingRepository) CancelBillingOrder(ctx context.Context, schoolID, orderID, actorID, reason string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法取消订单")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启取消订单事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sid := strings.TrimSpace(schoolID)
	oid := strings.TrimSpace(orderID)
	var cancelledBy *string
	if cb := strings.TrimSpace(actorID); cb != "" {
		cancelledBy = &cb
	}

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'cancelled',
		     cancelled_at = NOW(),
		     cancelled_by = $3,
		     cancel_reason = $4,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status IN ('pending_payment', 'quote_issued')
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, cancelledBy, strings.TrimSpace(reason),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待支付或已发报价单状态的订单允许取消")
	}
	if err != nil {
		return nil, apierror.Internal("取消订单失败")
	}

	_, _ = tx.Exec(ctx,
		`UPDATE school_billing_vouchers SET status = 'void' WHERE school_id = $1 AND order_id = $2 AND status = 'issued'`,
		sid, oid,
	)

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交取消订单事务失败")
	}
	return order, nil
}

// RefundBillingOrderAndRollbackPlan 原子标记已支付学校订单为 refunded、作废关联电子凭证并按需回退套餐。
func (r *BillingRepository) RefundBillingOrderAndRollbackPlan(ctx context.Context, in RefundBillingOrderInput) (*RefundBillingOrderResult, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法处理退款")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启订单退款事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sid := strings.TrimSpace(in.SchoolID)
	oid := strings.TrimSpace(in.OrderID)
	var refundedBy *string
	if rb := strings.TrimSpace(in.RefundedBy); rb != "" {
		refundedBy = &rb
	}

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'refunded',
		     refunded_at = $3,
		     refunded_by = $4,
		     refund_amount_cents = $5,
		     refund_reason = $6,
		     gateway_refund_id = $7,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status = 'paid'
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, in.RefundedAt.UTC(), refundedBy, in.RefundAmountCents,
		strings.TrimSpace(in.RefundReason), strings.TrimSpace(in.GatewayRefundID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不存在或当前状态不允许发起退款")
	}
	if err != nil {
		return nil, apierror.Internal("更新订单退款状态失败")
	}

	// 作废该订单关联的所有已开具电子收据/发票凭证
	_, err = tx.Exec(ctx,
		`UPDATE school_billing_vouchers SET status = 'void' WHERE school_id = $1 AND order_id = $2 AND status = 'issued'`,
		sid, oid,
	)
	if err != nil {
		return nil, apierror.Internal("作废订单关联电子凭证失败")
	}

	var plan *SchoolPlan
	if in.RollbackToFree {
		plan, err = scanBillingSchoolPlan(tx.QueryRow(ctx,
			`UPDATE school_plans
			 SET plan_code = 'free',
			     plan_name = '校园免费版',
			     max_seats = 60,
			     default_daily_token_limit = 150000,
			     status = 'active',
			     billing_cycle = 'monthly',
			     current_period_start = NULL,
			     current_period_end = NULL,
			     unit_price_cents = 0,
			     cancel_at_period_end = FALSE,
			     scheduled_plan_tier = NULL,
			     scheduled_seat_limit = NULL,
			     scheduled_billing_cycle = NULL,
			     scheduled_change_requested_at = NULL,
			     scheduled_change_requested_by = NULL,
			     updated_by = COALESCE($2, updated_by),
			     updated_at = NOW()
			 WHERE school_id = $1
			 RETURNING `+billingSchoolPlanSelectColumns,
			sid, refundedBy,
		))
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.Internal("退款回退学校套餐失败")
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交订单退款事务失败")
	}
	return &RefundBillingOrderResult{
		Order: order,
		Plan:  plan,
	}, nil
}

func (r *BillingRepository) GetSchoolInvoiceProfile(ctx context.Context, schoolID string) (*SchoolInvoiceProfile, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var p SchoolInvoiceProfile
	var createdAt, updatedAt time.Time
	err := r.pool.QueryRow(ctx,
		`SELECT school_id, title, tax_id, invoice_type, bank_name, bank_account,
		        address_phone, recipient_email, updated_by, created_at, updated_at
		 FROM school_invoice_profiles
		 WHERE school_id = $1`,
		strings.TrimSpace(schoolID),
	).Scan(
		&p.SchoolID, &p.Title, &p.TaxID, &p.InvoiceType, &p.BankName, &p.BankAccount,
		&p.AddressPhone, &p.RecipientEmail, &p.UpdatedBy, &createdAt, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询发票抬头配置失败")
	}
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func (r *BillingRepository) UpsertSchoolInvoiceProfile(ctx context.Context, in UpsertSchoolInvoiceProfileInput) (*SchoolInvoiceProfile, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法保存发票抬头")
	}
	var updatedBy *string
	if u := strings.TrimSpace(in.UpdatedBy); u != "" {
		updatedBy = &u
	}
	invType := strings.TrimSpace(in.InvoiceType)
	switch invType {
	case "vat_normal", "vat_special", "electronic_receipt":
	default:
		invType = "vat_normal"
	}

	var p SchoolInvoiceProfile
	var createdAt, updatedAt time.Time
	err := r.pool.QueryRow(ctx,
		`INSERT INTO school_invoice_profiles (
			school_id, title, tax_id, invoice_type, bank_name, bank_account,
			address_phone, recipient_email, updated_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
		ON CONFLICT (school_id) DO UPDATE SET
			title = EXCLUDED.title,
			tax_id = EXCLUDED.tax_id,
			invoice_type = EXCLUDED.invoice_type,
			bank_name = EXCLUDED.bank_name,
			bank_account = EXCLUDED.bank_account,
			address_phone = EXCLUDED.address_phone,
			recipient_email = EXCLUDED.recipient_email,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
		RETURNING school_id, title, tax_id, invoice_type, bank_name, bank_account,
		          address_phone, recipient_email, updated_by, created_at, updated_at`,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.Title),
		strings.TrimSpace(in.TaxID),
		invType,
		strings.TrimSpace(in.BankName),
		strings.TrimSpace(in.BankAccount),
		strings.TrimSpace(in.AddressPhone),
		strings.TrimSpace(in.RecipientEmail),
		updatedBy,
	).Scan(
		&p.SchoolID, &p.Title, &p.TaxID, &p.InvoiceType, &p.BankName, &p.BankAccount,
		&p.AddressPhone, &p.RecipientEmail, &p.UpdatedBy, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, apierror.Internal("保存发票抬头配置失败")
	}
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func scanBillingVoucher(row pgx.Row) (*SchoolBillingVoucher, error) {
	var v SchoolBillingVoucher
	var issuedAt, createdAt time.Time
	var payloadRaw []byte
	err := row.Scan(
		&v.ID, &v.SchoolID, &v.OrderID, &v.VoucherNo, &v.VoucherType,
		&v.InvoiceTitle, &v.TaxID, &v.AmountCents, &v.Currency, &v.Status,
		&issuedAt, &payloadRaw, &createdAt,
	)
	if err != nil {
		return nil, err
	}
	v.IssuedAt = issuedAt.UTC().Format(time.RFC3339)
	v.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	if len(payloadRaw) > 0 {
		var m map[string]any
		if json.Unmarshal(payloadRaw, &m) == nil {
			v.Payload = m
		}
	}
	return &v, nil
}

func (r *BillingRepository) CreateBillingVoucher(ctx context.Context, in CreateBillingVoucherInput) (*SchoolBillingVoucher, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法创建账单凭证")
	}
	id := "vch_" + ai.RandomHex(6)
	payloadBytes, _ := json.Marshal(in.Payload)
	if len(payloadBytes) == 0 {
		payloadBytes = []byte("{}")
	}
	v, err := scanBillingVoucher(r.pool.QueryRow(ctx,
		`INSERT INTO school_billing_vouchers (
			id, school_id, order_id, voucher_no, voucher_type,
			invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'issued', NOW(), $10::jsonb, NOW())
		RETURNING id, school_id, order_id, voucher_no, voucher_type,
		          invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at`,
		id,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.OrderID),
		strings.TrimSpace(in.VoucherNo),
		strings.TrimSpace(in.VoucherType),
		strings.TrimSpace(in.InvoiceTitle),
		strings.TrimSpace(in.TaxID),
		in.AmountCents,
		strings.TrimSpace(in.Currency),
		string(payloadBytes),
	))
	if err != nil {
		return nil, apierror.Internal("创建账单凭证失败")
	}
	return v, nil
}

func (r *BillingRepository) GetLatestBillingVoucherByOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingVoucher, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	v, err := scanBillingVoucher(r.pool.QueryRow(ctx,
		`SELECT id, school_id, order_id, voucher_no, voucher_type,
		        invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at
		 FROM school_billing_vouchers
		 WHERE school_id = $1 AND order_id = $2
		 ORDER BY created_at DESC
		 LIMIT 1`,
		strings.TrimSpace(schoolID), strings.TrimSpace(orderID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询账单凭证失败")
	}
	return v, nil
}

func (r *BillingRepository) ListSchoolBillingVouchers(ctx context.Context, schoolID string, limit int) ([]SchoolBillingVoucher, error) {
	if r == nil || r.pool == nil {
		return []SchoolBillingVoucher{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id, school_id, order_id, voucher_no, voucher_type,
		        invoice_title, tax_id, amount_cents, currency, status, issued_at, payload_json, created_at
		 FROM school_billing_vouchers
		 WHERE school_id = $1
		 ORDER BY created_at DESC
		 LIMIT $2`,
		strings.TrimSpace(schoolID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询账单凭证列表失败")
	}
	defer rows.Close()

	res := make([]SchoolBillingVoucher, 0)
	for rows.Next() {
		v, err := scanBillingVoucher(rows)
		if err != nil {
			return nil, apierror.Internal("解析账单凭证记录失败")
		}
		res = append(res, *v)
	}
	return res, nil
}

// ==================== 家庭 AI 加量包仓储方法 ====================

const familyAIPackSelectColumns = `
	id, school_id, parent_user_id, student_user_id, order_no, pack_code, pack_name,
	total_tokens, used_tokens, price_cents, currency, payment_provider, provider_trade_no,
	checkout_url, status, paid_at, refunded_at, refund_reason, gateway_refund_id,
	expires_at, created_at, updated_at
`

func scanFamilyAIPack(row pgx.Row) (*FamilyAIPack, error) {
	var p FamilyAIPack
	var paidAt, refundedAt *time.Time
	var expiresAt, createdAt, updatedAt time.Time
	err := row.Scan(
		&p.ID, &p.SchoolID, &p.ParentUserID, &p.StudentUserID, &p.OrderNo, &p.PackCode, &p.PackName,
		&p.TotalTokens, &p.UsedTokens, &p.PriceCents, &p.Currency, &p.PaymentProvider, &p.ProviderTradeNo,
		&p.CheckoutURL, &p.Status, &paidAt, &refundedAt, &p.RefundReason, &p.GatewayRefundID,
		&expiresAt, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	p.RemainingTokens = max(p.TotalTokens-p.UsedTokens, 0)
	if paidAt != nil {
		ts := paidAt.UTC().Format(time.RFC3339)
		p.PaidAt = &ts
	}
	if refundedAt != nil {
		ts := refundedAt.UTC().Format(time.RFC3339)
		p.RefundedAt = &ts
	}
	p.ExpiresAt = expiresAt.UTC().Format(time.RFC3339)
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &p, nil
}

func (r *BillingRepository) CreateFamilyAIPack(ctx context.Context, in CreateFamilyAIPackInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法创建家庭 AI 加量包")
	}
	id := "fpk_" + ai.RandomHex(6)
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`INSERT INTO family_ai_packs (
			id, school_id, parent_user_id, student_user_id, order_no, pack_code, pack_name,
			total_tokens, used_tokens, price_cents, currency, payment_provider, provider_trade_no,
			checkout_url, status, paid_at, expires_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, 0, $9, $10, $11, $12,
			$13, $14, $15, $16, NOW(), NOW()
		)
		RETURNING `+familyAIPackSelectColumns,
		id,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.ParentUserID),
		in.StudentUserID,
		strings.TrimSpace(in.OrderNo),
		strings.TrimSpace(in.PackCode),
		strings.TrimSpace(in.PackName),
		in.TotalTokens,
		in.PriceCents,
		strings.TrimSpace(in.Currency),
		strings.TrimSpace(in.PaymentProvider),
		strings.TrimSpace(in.ProviderTradeNo),
		strings.TrimSpace(in.CheckoutURL),
		strings.TrimSpace(in.Status),
		in.PaidAt,
		in.ExpiresAt.UTC(),
	))
	if err != nil {
		return nil, apierror.Internal("创建家庭 AI 加量包失败")
	}
	return p, nil
}

func (r *BillingRepository) GetFamilyAIPackByID(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`SELECT `+familyAIPackSelectColumns+`
		 FROM family_ai_packs
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3`,
		strings.TrimSpace(schoolID), strings.TrimSpace(parentUserID), strings.TrimSpace(packID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("查询家庭 AI 加量包失败")
	}
	return p, nil
}

func (r *BillingRepository) GetFamilyAIPackByNo(ctx context.Context, orderNo string) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`SELECT `+familyAIPackSelectColumns+`
		 FROM family_ai_packs
		 WHERE order_no = $1`,
		strings.TrimSpace(orderNo),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("按订单号查询家庭 AI 加量包失败")
	}
	return p, nil
}

func (r *BillingRepository) ActivateFamilyAIPack(ctx context.Context, in ActivateFamilyAIPackInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法激活家庭 AI 加量包")
	}
	orderNo := strings.TrimSpace(in.OrderNo)
	tradeNo := strings.TrimSpace(in.ProviderTradeNo)
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'active',
		     provider_trade_no = CASE WHEN $2 <> '' THEN $2 ELSE provider_trade_no END,
		     paid_at = $3,
		     expires_at = $4,
		     updated_at = NOW()
		 WHERE order_no = $1 AND status = 'pending'
		 RETURNING `+familyAIPackSelectColumns,
		orderNo, tradeNo, in.PaidAt.UTC(), in.ExpiresAt.UTC(),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		// 幂等检查：若已激活且流水号一致则直接返回
		existing, gErr := r.GetFamilyAIPackByNo(ctx, orderNo)
		if gErr == nil && existing != nil && existing.Status == "active" &&
			(tradeNo == "" || existing.ProviderTradeNo == tradeNo) {
			return existing, nil
		}
		return nil, apierror.Conflict("FAMILY_PACK_STATE_INVALID", "家庭 AI 加量包不存在或状态不允许激活")
	}
	if err != nil {
		return nil, apierror.Internal("激活家庭 AI 加量包失败")
	}
	return p, nil
}

func (r *BillingRepository) RefundFamilyAIPack(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法退款家庭 AI 加量包")
	}
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'refunded',
		     refunded_at = $4,
		     refund_reason = $5,
		     gateway_refund_id = $6,
		     updated_at = NOW()
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3 AND status = 'active' AND used_tokens = 0
		 RETURNING `+familyAIPackSelectColumns,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.ParentUserID),
		strings.TrimSpace(in.PackID),
		in.RefundedAt.UTC(),
		strings.TrimSpace(in.RefundReason),
		strings.TrimSpace(in.GatewayRefundID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅未消耗额度且处于生效中的家庭 AI 加量包支持原路退款")
	}
	if err != nil {
		return nil, apierror.Internal("退款家庭 AI 加量包失败")
	}
	return p, nil
}

func (r *BillingRepository) ListParentFamilyAIPacks(ctx context.Context, schoolID, parentUserID string, limit int) ([]FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return []FamilyAIPack{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(ctx,
		`SELECT `+familyAIPackSelectColumns+`
		 FROM family_ai_packs
		 WHERE school_id = $1 AND parent_user_id = $2
		 ORDER BY created_at DESC
		 LIMIT $3`,
		strings.TrimSpace(schoolID), strings.TrimSpace(parentUserID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询家庭 AI 加量包记录失败")
	}
	defer rows.Close()

	res := make([]FamilyAIPack, 0)
	for rows.Next() {
		p, err := scanFamilyAIPack(rows)
		if err != nil {
			return nil, apierror.Internal("解析家庭 AI 加量包记录失败")
		}
		res = append(res, *p)
	}
	return res, nil
}

// GetUserActiveFamilyPackSummary 聚合家长本人或同校绑定学生当前有效且未过期的家庭 AI 加量包剩余额度。
func (r *BillingRepository) GetUserActiveFamilyPackSummary(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, int, error) {
	if r == nil || r.pool == nil {
		return 0, 0, nil
	}
	sid := strings.TrimSpace(schoolID)
	uid := strings.TrimSpace(userID)
	if sid == "" || uid == "" {
		return 0, 0, nil
	}
	var remaining int64
	var activeCount int
	switch strings.TrimSpace(role) {
	case "parent":
		err := r.pool.QueryRow(ctx,
			`SELECT COALESCE(SUM(GREATEST(total_tokens - used_tokens, 0)), 0), COUNT(*)::int
			 FROM family_ai_packs
			 WHERE school_id = $1
			   AND parent_user_id = $2
			   AND status = 'active'
			   AND expires_at > $3
			   AND total_tokens > used_tokens`,
			sid, uid, now.UTC(),
		).Scan(&remaining, &activeCount)
		if err != nil {
			return 0, 0, apierror.Internal("查询家长家庭 AI 加量包余额失败")
		}
	case "student":
		err := r.pool.QueryRow(ctx,
			`SELECT COALESCE(SUM(GREATEST(fp.total_tokens - fp.used_tokens, 0)), 0), COUNT(*)::int
			 FROM family_ai_packs fp
			 WHERE fp.school_id = $1
			   AND fp.status = 'active'
			   AND fp.expires_at > $3
			   AND fp.total_tokens > fp.used_tokens
			   AND (
			     fp.student_user_id = $2
			     OR (
			       fp.student_user_id IS NULL
			       AND EXISTS (
			         SELECT 1 FROM parent_student_links psl
			         WHERE psl.parent_user_id = fp.parent_user_id
			           AND psl.student_user_id = $2
			       )
			     )
			   )`,
			sid, uid, now.UTC(),
		).Scan(&remaining, &activeCount)
		if err != nil {
			return 0, 0, apierror.Internal("查询学生家庭 AI 加量包余额失败")
		}
	default:
		return 0, 0, nil
	}
	return remaining, activeCount, nil
}

func (r *BillingRepository) IsParentLinkedToStudentInSchool(ctx context.Context, schoolID, parentUserID, studentUserID string) (bool, error) {
	if r == nil || r.pool == nil {
		return false, nil
	}
	var linked bool
	err := r.pool.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1
			FROM parent_student_links psl
			JOIN users su ON su.id = psl.student_user_id
			WHERE psl.parent_user_id = $1
			  AND psl.student_user_id = $2
			  AND su.school_id = $3
		)`,
		strings.TrimSpace(parentUserID),
		strings.TrimSpace(studentUserID),
		strings.TrimSpace(schoolID),
	).Scan(&linked)
	if err != nil {
		return false, apierror.Internal("校验亲子绑定关系失败")
	}
	return linked, nil
}

func (r *BillingRepository) ListStudentLinkedParentIDs(ctx context.Context, schoolID, studentUserID string) ([]string, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	rows, err := r.pool.Query(ctx,
		`SELECT psl.parent_user_id
		 FROM parent_student_links psl
		 JOIN users pu ON pu.id = psl.parent_user_id
		 WHERE psl.student_user_id = $1 AND pu.school_id = $2`,
		strings.TrimSpace(studentUserID), strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, apierror.Internal("查询绑定家长列表失败")
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && strings.TrimSpace(id) != "" {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func (r *BillingRepository) DispatchBillingNotifications(ctx context.Context, items []NotificationInput) {
	if r == nil || r.pool == nil || len(items) == 0 {
		return
	}
	DispatchNotifications(ctx, r.pool, items)
}
