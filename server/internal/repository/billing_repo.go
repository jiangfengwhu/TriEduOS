package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// ==================== 学校账单订单、发票抬头、凭证与家庭 AI 加量包模型 ====================

type CorporateProofRejectionRecord struct {
	RejectedAt       string `json:"rejectedAt"`
	RejectedBy       string `json:"rejectedBy"`
	RejectedByName   string `json:"rejectedByName,omitempty"`
	Reason           string `json:"reason"`
	RejectedProofRef string `json:"rejectedProofRef,omitempty"`
}

type SchoolBillingOrder struct {
	ID                     string                          `json:"id"`
	SchoolID               string                          `json:"schoolId"`
	OrderNo                string                          `json:"orderNo"`
	PlanCode               string                          `json:"planCode"`
	PlanName               string                          `json:"planName"`
	BillingCycle           string                          `json:"billingCycle"` // "monthly" | "annual"
	SeatCount              int                             `json:"seatCount"`
	DailyTokenLimit        int64                           `json:"dailyTokenLimit"`
	UnitPriceCents         int                             `json:"unitPriceCents"`
	SubtotalCents          int                             `json:"subtotalCents"`
	DiscountCents          int                             `json:"discountCents"`
	ProrationCreditCents   int                             `json:"prorationCreditCents,omitempty"`
	ProrationRemainingDays int                             `json:"prorationRemainingDays,omitempty"`
	ProrationDetail        map[string]any                  `json:"prorationDetail,omitempty"`
	TotalCents             int                             `json:"totalCents"`
	Currency               string                          `json:"currency"`
	PaymentMethod          string                          `json:"paymentMethod"` // "online" | "corporate_po"
	PaymentProvider        string                          `json:"paymentProvider"`
	ProviderTradeNo        string                          `json:"providerTradeNo,omitempty"`
	CheckoutURL            string                          `json:"checkoutUrl,omitempty"`
	Status                 string                          `json:"status"` // "pending_payment" | "quote_issued" | "proof_submitted" | "proof_rejected" | "paid" | "refund_pending" | "cancelled" | "refunded"
	QuoteNo                string                          `json:"quoteNo,omitempty"`
	PaymentProofRef        string                          `json:"paymentProofRef,omitempty"`
	PaymentProofNote       string                          `json:"paymentProofNote,omitempty"`
	ProofSubmittedBy       *string                         `json:"proofSubmittedBy,omitempty"`
	ProofSubmittedAt       *string                         `json:"proofSubmittedAt,omitempty"`
	BuyerUserID            *string                         `json:"buyerUserId,omitempty"`
	BuyerName              string                          `json:"buyerName,omitempty"`
	ConfirmedBy            *string                         `json:"confirmedBy,omitempty"`
	FinanceReviewedBy      *string                         `json:"financeReviewedBy,omitempty"`
	FinanceReviewedAt      *string                         `json:"financeReviewedAt,omitempty"`
	BankTransactionNo      string                          `json:"bankTransactionNo,omitempty"`
	ProofRejectedAt        *string                         `json:"proofRejectedAt,omitempty"`
	ProofRejectedBy        *string                         `json:"proofRejectedBy,omitempty"`
	ProofRejectionReason   string                          `json:"proofRejectionReason,omitempty"`
	ProofRejectionHistory  []CorporateProofRejectionRecord `json:"proofRejectionHistory,omitempty"`
	PaidAt                 *string                         `json:"paidAt,omitempty"`
	PeriodStart            *string                         `json:"periodStart,omitempty"`
	PeriodEnd              *string                         `json:"periodEnd,omitempty"`
	CancelledAt            *string                         `json:"cancelledAt,omitempty"`
	CancelledBy            *string                         `json:"cancelledBy,omitempty"`
	CancelReason           string                          `json:"cancelReason,omitempty"`
	RefundedAt             *string                         `json:"refundedAt,omitempty"`
	RefundedBy             *string                         `json:"refundedBy,omitempty"`
	RefundAmountCents      int                             `json:"refundAmountCents,omitempty"`
	RefundReason           string                          `json:"refundReason,omitempty"`
	GatewayRefundID        string                          `json:"gatewayRefundId,omitempty"`
	RefundIdempotencyKey   string                          `json:"refundIdempotencyKey,omitempty"`
	RefundRequestedAt      *string                         `json:"refundRequestedAt,omitempty"`
	CreatedAt              string                          `json:"createdAt"`
	UpdatedAt              string                          `json:"updatedAt"`
}

type CorporatePOReviewFilter struct {
	SchoolID string
	Status   string
	Limit    int
}

type RejectOrderPaymentProofInput struct {
	SchoolID       string
	OrderID        string
	RejectedBy     string
	RejectedByName string
	Reason         string
	RejectedAt     time.Time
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

type BeginBillingOrderRefundInput struct {
	SchoolID             string
	OrderID              string
	RefundedBy           string
	RefundAmountCents    int
	RefundReason         string
	RefundIdempotencyKey string
	RequestedAt          time.Time
	RefundWindow         time.Duration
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
	RefundWindow      time.Duration
}

type RefundBillingOrderResult struct {
	Order *SchoolBillingOrder `json:"order"`
	Plan  *SchoolPlan         `json:"plan,omitempty"`
}

type AppliedScheduledPlanChange struct {
	SchoolID            string `json:"schoolId"`
	FromPlanCode        string `json:"fromPlanCode"`
	ToPlanCode          string `json:"toPlanCode"`
	MaxSeats            int    `json:"maxSeats"`
	Outcome             string `json:"outcome"` // "downgraded_to_free" | "pending_renewal_order_created" | "invalid_schedule_rejected"
	RenewalOrderID      string `json:"renewalOrderId,omitempty"`
	RenewalOrderNo      string `json:"renewalOrderNo,omitempty"`
	RenewalPlanCode     string `json:"renewalPlanCode,omitempty"`
	RenewalSeatCount    int    `json:"renewalSeatCount,omitempty"`
	RenewalBillingCycle string `json:"renewalBillingCycle,omitempty"`
	RenewalTotalCents   int    `json:"renewalTotalCents,omitempty"`
	RejectionReason     string `json:"rejectionReason,omitempty"`
}

type SanitizedScheduledPlanChange struct {
	SchoolID              string  `json:"schoolId"`
	CurrentPlanCode       string  `json:"currentPlanCode"`
	CurrentMaxSeats       int     `json:"currentMaxSeats"`
	CurrentBillingCycle   string  `json:"currentBillingCycle"`
	InvalidTargetPlanCode string  `json:"invalidTargetPlanCode"`
	InvalidTargetSeats    *int    `json:"invalidTargetSeats,omitempty"`
	InvalidTargetCycle    *string `json:"invalidTargetCycle,omitempty"`
	Reason                string  `json:"reason"`
}

type ScheduledPlanValidationError struct {
	Code    string
	Message string
}

func (e *ScheduledPlanValidationError) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}

type ScheduledRenewalPricing struct {
	PlanCode        string
	PlanName        string
	BillingCycle    string
	SeatCount       int
	DailyTokenLimit int64
	UnitPriceCents  int
	SubtotalCents   int
	DiscountCents   int
	TotalCents      int
	Currency        string
}

func scheduledPlanTierRank(code string) int {
	switch strings.TrimSpace(code) {
	case "free":
		return 0
	case "trial":
		return 1
	case "campus_standard":
		return 2
	case "campus_pro":
		return 3
	default:
		return -1
	}
}

func scheduledPaidTierSpec(code string) (planName string, minSeats, maxSeats int, monthlyUnitCents, annualUnitCents int, baseDailyLimit, perSeatDailyTokens int64, ok bool) {
	switch strings.TrimSpace(code) {
	case "campus_standard":
		return "智慧校园标准版", 100, 5000, 1200, 960, 1500000, 2500, true
	case "campus_pro":
		return "智慧校园旗舰版", 300, 50000, 2400, 1920, 5000000, 3000, true
	default:
		return "", 0, 0, 0, 0, 0, 0, false
	}
}

// ValidateScheduledPaidDowngrade 校验预约付费档位变更为严格期末降级（供入口校验、到期结算二次断言与存量清理共用）。
func ValidateScheduledPaidDowngrade(
	currentPlanCode string,
	currentMaxSeats int,
	currentCycle string,
	targetPlanCode string,
	targetSeats *int,
	targetCycle *string,
) (effectiveSeats int, effectiveCycle string, verr *ScheduledPlanValidationError) {
	curCode := strings.TrimSpace(currentPlanCode)
	tgtCode := strings.TrimSpace(targetPlanCode)
	if curCode != "campus_standard" && curCode != "campus_pro" {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "PLAN_NOT_ACTIVE",
			Message: "仅生效中的付费订阅支持预约期末降级或取消续费",
		}
	}
	if tgtCode == "trial" {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "INVALID_PLAN_CODE",
			Message: "不支持预约切换至试用版",
		}
	}
	planName, minSeats, maxAllowedSeats, _, _, _, _, ok := scheduledPaidTierSpec(tgtCode)
	if !ok {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "INVALID_PLAN_CODE",
			Message: "不支持的目标套餐档位",
		}
	}
	curRank := scheduledPlanTierRank(curCode)
	tgtRank := scheduledPlanTierRank(tgtCode)
	if tgtRank > curRank {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "PLAN_UPGRADE_REQUIRES_CHECKOUT",
			Message: "升级至更高档位请通过在线结账或对公采购流程付款生效",
		}
	}

	seats := currentMaxSeats
	if targetSeats != nil {
		seats = *targetSeats
	}
	if seats < minSeats || seats > maxAllowedSeats {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "INVALID_SEAT_COUNT",
			Message: fmt.Sprintf("%s 席位数需在 %d 至 %d 之间", planName, minSeats, maxAllowedSeats),
		}
	}
	if seats > currentMaxSeats {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "SCHEDULED_SEAT_EXPANSION_FORBIDDEN",
			Message: "期末预约变更不支持扩容席位，增购席位请通过在线结账或对公采购流程付款生效",
		}
	}

	normCurCycle := strings.TrimSpace(currentCycle)
	if normCurCycle != "annual" {
		normCurCycle = "monthly"
	}
	normTgtCycle := normCurCycle
	if targetCycle != nil && strings.TrimSpace(*targetCycle) != "" {
		raw := strings.TrimSpace(*targetCycle)
		if raw != "monthly" && raw != "annual" {
			return 0, "", &ScheduledPlanValidationError{
				Code:    "INVALID_BILLING_CYCLE",
				Message: "不支持的目标计费周期，仅支持 monthly 或 annual",
			}
		}
		normTgtCycle = raw
	}
	if normCurCycle == "monthly" && normTgtCycle == "annual" {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "SCHEDULED_CYCLE_EXTENSION_FORBIDDEN",
			Message: "期末预约变更不支持月付切换年付，切换年付请通过在线结账或对公采购流程付款生效",
		}
	}

	isSubstantiveDowngrade := tgtRank < curRank ||
		seats < currentMaxSeats ||
		(normCurCycle == "annual" && normTgtCycle == "monthly")
	if !isSubstantiveDowngrade {
		return 0, "", &ScheduledPlanValidationError{
			Code:    "SCHEDULED_SAME_PLAN_RENEWAL_FORBIDDEN",
			Message: "期末预约变更仅支持降级或期末停续，续订当前档位请通过在线结账或对公采购流程付款生效",
		}
	}
	return seats, normTgtCycle, nil
}

// CalculateScheduledRenewalPricing 计算到期付费降级续费订单的全周期应付价格与日配额。
func CalculateScheduledRenewalPricing(planCode, billingCycle string, seatCount int) (ScheduledRenewalPricing, bool) {
	planName, minSeats, maxAllowedSeats, monthlyUnit, annualUnit, baseDaily, perSeatDaily, ok := scheduledPaidTierSpec(planCode)
	if !ok || seatCount < minSeats || seatCount > maxAllowedSeats {
		return ScheduledRenewalPricing{}, false
	}
	cycle := strings.TrimSpace(billingCycle)
	if cycle != "annual" {
		cycle = "monthly"
	}
	var unitPrice, subtotal, discount, total int
	if cycle == "annual" {
		unitPrice = annualUnit
		subtotal = monthlyUnit * seatCount * 12
		total = annualUnit * seatCount * 12
		discount = max(subtotal-total, 0)
	} else {
		unitPrice = monthlyUnit
		subtotal = monthlyUnit * seatCount
		total = subtotal
		discount = 0
	}
	dailyLimit := max(baseDaily, int64(seatCount)*perSeatDaily)
	return ScheduledRenewalPricing{
		PlanCode:        strings.TrimSpace(planCode),
		PlanName:        planName,
		BillingCycle:    cycle,
		SeatCount:       seatCount,
		DailyTokenLimit: dailyLimit,
		UnitPriceCents:  unitPrice,
		SubtotalCents:   subtotal,
		DiscountCents:   discount,
		TotalCents:      total,
		Currency:        "CNY",
	}, true
}

type ActivateFamilyAIPackInput struct {
	OrderNo         string
	ProviderTradeNo string
	PaidAt          time.Time
	ExpiresAt       time.Time
}

type BeginFamilyAIPackRefundInput struct {
	SchoolID             string
	ParentUserID         string
	PackID               string
	RefundReason         string
	RefundIdempotencyKey string
	RequestedAt          time.Time
	RefundWindow         time.Duration
}

type RefundFamilyAIPackInput struct {
	SchoolID        string
	ParentUserID    string
	PackID          string
	RefundReason    string
	GatewayRefundID string
	RefundedAt      time.Time
}

type ReserveFamilyAIPackInput struct {
	SchoolID        string
	UserID          string
	UserRole        string
	RequestID       string
	EstimatedTokens int64
	TTL             time.Duration
	Now             time.Time
}

type DeductFamilyAIPackInput struct {
	SchoolID      string
	UserID        string
	UserRole      string
	RequestID     string
	Endpoint      string
	Tokens        int64
	ReservationID string
	Now           time.Time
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
	SchoolID          string
	OrderID           string
	ProviderTradeNo   string
	ConfirmedBy       string
	FinanceReviewedBy string
	FinanceReviewedAt *time.Time
	BankTransactionNo string
	FinanceReviewNote string
	PaidAt            time.Time
	PeriodStart       time.Time
	PeriodEnd         time.Time
	VoucherNo         string
	VoucherType       string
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
	StudentName     *string `json:"studentName,omitempty"`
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
	Status               string  `json:"status"` // "pending" | "active" | "exhausted" | "expired" | "refund_pending" | "refunded" | "cancelled"
	PaidAt               *string `json:"paidAt,omitempty"`
	RefundedAt           *string `json:"refundedAt,omitempty"`
	RefundReason         string  `json:"refundReason,omitempty"`
	GatewayRefundID      string  `json:"gatewayRefundId,omitempty"`
	RefundIdempotencyKey string  `json:"refundIdempotencyKey,omitempty"`
	RefundRequestedAt    *string `json:"refundRequestedAt,omitempty"`
	ExpiresAt            string  `json:"expiresAt"`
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
	SanitizeInvalidScheduledPlanChanges(ctx context.Context) ([]SanitizedScheduledPlanChange, error)

	CreateBillingOrder(ctx context.Context, in CreateBillingOrderInput) (*SchoolBillingOrder, error)
	UpdateOrderCheckoutSession(ctx context.Context, schoolID, orderID, provider, tradeNo, checkoutURL string) (*SchoolBillingOrder, error)
	GetBillingOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error)
	GetBillingOrderByID(ctx context.Context, orderID string) (*SchoolBillingOrder, error)
	GetBillingOrderByNo(ctx context.Context, orderNo string) (*SchoolBillingOrder, error)
	ListSchoolBillingOrders(ctx context.Context, schoolID string, limit int) ([]SchoolBillingOrder, error)
	ListCorporatePOOrdersForReview(ctx context.Context, filter CorporatePOReviewFilter) ([]SchoolBillingOrder, error)
	SubmitOrderPaymentProof(ctx context.Context, schoolID, orderID, proofRef, proofNote, submittedBy string) (*SchoolBillingOrder, error)
	RejectOrderPaymentProof(ctx context.Context, in RejectOrderPaymentProofInput) (*SchoolBillingOrder, error)
	CompleteBillingOrderAndApplyPlan(ctx context.Context, in CompleteBillingOrderInput) (*CompleteBillingOrderResult, error)
	CancelBillingOrder(ctx context.Context, schoolID, orderID, actorID, reason string) (*SchoolBillingOrder, error)
	BeginBillingOrderRefund(ctx context.Context, in BeginBillingOrderRefundInput) (*SchoolBillingOrder, error)
	CompleteBillingOrderRefund(ctx context.Context, in RefundBillingOrderInput) (*RefundBillingOrderResult, error)
	RollbackBillingOrderRefundPending(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error)
	ListStaleRefundPendingOrders(ctx context.Context, olderThan time.Time, limit int) ([]SchoolBillingOrder, error)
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
	CancelFamilyAIPack(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error)
	BeginFamilyAIPackRefund(ctx context.Context, in BeginFamilyAIPackRefundInput) (*FamilyAIPack, error)
	CompleteFamilyAIPackRefund(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error)
	RollbackFamilyAIPackRefundPending(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error)
	ListStaleRefundPendingFamilyAIPacks(ctx context.Context, olderThan time.Time, limit int) ([]FamilyAIPack, error)
	RefundFamilyAIPack(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error)
	ReserveFamilyAIPackTokens(ctx context.Context, in ReserveFamilyAIPackInput) (reservationID string, allowed bool, err error)
	ReleaseFamilyAIPackReservation(ctx context.Context, reservationID string) error
	DeductFamilyAIPackTokens(ctx context.Context, in DeductFamilyAIPackInput) (int64, error)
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
	proof_submitted_by, proof_submitted_at,
	buyer_user_id, buyer_name, confirmed_by,
	finance_reviewed_by, finance_reviewed_at, bank_transaction_no,
	proof_rejected_at, proof_rejected_by, proof_rejection_reason, proof_rejection_history_json,
	paid_at, period_start, period_end,
	cancelled_at, cancelled_by, cancel_reason, refunded_at, refunded_by,
	refund_amount_cents, refund_reason, gateway_refund_id,
	refund_idempotency_key, refund_requested_at, created_at, updated_at
`

func scanBillingOrder(row pgx.Row) (*SchoolBillingOrder, error) {
	var o SchoolBillingOrder
	var prorationRaw, rejectionHistoryRaw []byte
	var proofSubmittedAt, financeReviewedAt, proofRejectedAt *time.Time
	var paidAt, periodStart, periodEnd, cancelledAt, refundedAt, refundRequestedAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&o.ID, &o.SchoolID, &o.OrderNo, &o.PlanCode, &o.PlanName, &o.BillingCycle, &o.SeatCount,
		&o.DailyTokenLimit, &o.UnitPriceCents, &o.SubtotalCents, &o.DiscountCents,
		&o.ProrationCreditCents, &o.ProrationRemainingDays, &prorationRaw,
		&o.TotalCents, &o.Currency, &o.PaymentMethod, &o.PaymentProvider, &o.ProviderTradeNo,
		&o.CheckoutURL, &o.Status, &o.QuoteNo, &o.PaymentProofRef, &o.PaymentProofNote,
		&o.ProofSubmittedBy, &proofSubmittedAt,
		&o.BuyerUserID, &o.BuyerName, &o.ConfirmedBy,
		&o.FinanceReviewedBy, &financeReviewedAt, &o.BankTransactionNo,
		&proofRejectedAt, &o.ProofRejectedBy, &o.ProofRejectionReason, &rejectionHistoryRaw,
		&paidAt, &periodStart, &periodEnd,
		&cancelledAt, &o.CancelledBy, &o.CancelReason, &refundedAt, &o.RefundedBy,
		&o.RefundAmountCents, &o.RefundReason, &o.GatewayRefundID,
		&o.RefundIdempotencyKey, &refundRequestedAt, &createdAt, &updatedAt,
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
	if len(rejectionHistoryRaw) > 0 {
		var hist []CorporateProofRejectionRecord
		if json.Unmarshal(rejectionHistoryRaw, &hist) == nil && len(hist) > 0 {
			o.ProofRejectionHistory = hist
		}
	}
	o.ProofSubmittedAt = formatOptionalRFC3339(proofSubmittedAt)
	o.FinanceReviewedAt = formatOptionalRFC3339(financeReviewedAt)
	o.ProofRejectedAt = formatOptionalRFC3339(proofRejectedAt)
	o.PaidAt = formatOptionalRFC3339(paidAt)
	o.PeriodStart = formatOptionalRFC3339(periodStart)
	o.PeriodEnd = formatOptionalRFC3339(periodEnd)
	o.CancelledAt = formatOptionalRFC3339(cancelledAt)
	o.RefundedAt = formatOptionalRFC3339(refundedAt)
	o.RefundRequestedAt = formatOptionalRFC3339(refundRequestedAt)
	o.CreatedAt = formatRFC3339(createdAt)
	o.UpdatedAt = formatRFC3339(updatedAt)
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
	p.TrialEndsAt = formatOptionalRFC3339(trialEndsAt)
	p.CurrentPeriodStart = formatOptionalRFC3339(periodStart)
	p.CurrentPeriodEnd = formatOptionalRFC3339(periodEnd)
	p.ScheduledChangeRequestedAt = formatOptionalRFC3339(scheduledAt)
	p.CreatedAt = formatRFC3339(createdAt)
	p.UpdatedAt = formatRFC3339(updatedAt)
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

	nowUTC := now.UTC()
	rows, err := tx.Query(ctx,
		`SELECT school_id, plan_code, max_seats, billing_cycle, cancel_at_period_end,
		        scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle,
		        scheduled_change_requested_by
		 FROM school_plans
		 WHERE status = 'active'
		   AND current_period_end IS NOT NULL
		   AND current_period_end <= $1
		   AND (cancel_at_period_end = TRUE OR scheduled_plan_tier IS NOT NULL)
		 FOR UPDATE SKIP LOCKED`,
		nowUTC,
	)
	if err != nil {
		return nil, apierror.Internal("扫描到期预约订阅失败")
	}

	type dueRow struct {
		schoolID       string
		fromPlan       string
		fromMaxSeats   int
		fromCycle      string
		cancelAtEnd    bool
		scheduledTier  *string
		scheduledSeats *int
		scheduledCycle *string
		scheduledBy    *string
	}
	dueList := make([]dueRow, 0)
	for rows.Next() {
		var d dueRow
		if err := rows.Scan(
			&d.schoolID, &d.fromPlan, &d.fromMaxSeats, &d.fromCycle, &d.cancelAtEnd,
			&d.scheduledTier, &d.scheduledSeats, &d.scheduledCycle, &d.scheduledBy,
		); err != nil {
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

		// 安全不变量：定时结算严禁在无已支付订单支撑下为任何付费档位延长 current_period_end 或激活付费席位/配额。
		// 所有到期记录统一先回退至 60 席位校园免费版并清空预约字段；合法付费降级则同步生成待支付续费订单，待订单支付后激活。
		outcome := "downgraded_to_free"
		var renewalOrderID, renewalOrderNo, renewalPlanCode, renewalCycle, rejectionReason string
		var renewalSeats, renewalTotalCents int

		if targetTier != "free" {
			effectiveSeats, effectiveCycle, verr := ValidateScheduledPaidDowngrade(
				d.fromPlan, d.fromMaxSeats, d.fromCycle,
				targetTier, d.scheduledSeats, d.scheduledCycle,
			)
			if verr != nil {
				outcome = "invalid_schedule_rejected"
				rejectionReason = verr.Code + ": " + verr.Message
			} else if pricing, ok := CalculateScheduledRenewalPricing(targetTier, effectiveCycle, effectiveSeats); !ok {
				outcome = "invalid_schedule_rejected"
				rejectionReason = "INVALID_RENEWAL_PRICING: 无法计算目标付费档位续费价格"
			} else {
				orderID := "ord_" + ai.RandomHex(6)
				dateStr := nowUTC.Format("20060102")
				orderNo := fmt.Sprintf("REN-%s-%s", dateStr, strings.ToUpper(ai.RandomHex(4)))
				quoteNo := fmt.Sprintf("QT-%s-%s", dateStr, strings.ToUpper(ai.RandomHex(4)))
				estPeriodStart := nowUTC
				estPeriodEnd := nowUTC.AddDate(0, 1, 0)
				if pricing.BillingCycle == "annual" {
					estPeriodEnd = nowUTC.AddDate(1, 0, 0)
				}
				detailBytes, _ := json.Marshal(map[string]any{
					"prorationApplied": false,
					"prorationMode":    "none",
					"keepPeriodEnd":    false,
					"source":           "scheduled_plan_downgrade_renewal",
					"fromPlanCode":     d.fromPlan,
					"fromMaxSeats":     d.fromMaxSeats,
					"fromBillingCycle": d.fromCycle,
				})
				_, insErr := tx.Exec(ctx,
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
						0, 0, $12::jsonb,
						$13, $14, 'corporate_po', 'bank_transfer', '',
						'', 'quote_issued', $15, $16, $17,
						$18, '系统到期续费单', NOW(), NOW()
					)`,
					orderID, d.schoolID, orderNo, pricing.PlanCode, pricing.PlanName, pricing.BillingCycle, pricing.SeatCount,
					pricing.DailyTokenLimit, pricing.UnitPriceCents, pricing.SubtotalCents, pricing.DiscountCents,
					string(detailBytes),
					pricing.TotalCents, pricing.Currency, quoteNo, estPeriodStart, estPeriodEnd,
					d.scheduledBy,
				)
				if insErr != nil {
					return nil, apierror.Internal("生成到期付费降级待支付续费订单失败")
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

		_, err := tx.Exec(ctx,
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
			     updated_at = NOW()
			 WHERE school_id = $1`,
			d.schoolID,
		)
		if err != nil {
			return nil, apierror.Internal("执行到期订阅切换失败")
		}
		applied = append(applied, AppliedScheduledPlanChange{
			SchoolID:            d.schoolID,
			FromPlanCode:        d.fromPlan,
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

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交到期订阅结算事务失败")
	}
	return applied, nil
}

// SanitizeInvalidScheduledPlanChanges 扫描并清理存量非法预约变更记录（席位扩容、同档位续期、月转年、升档等），
// 同时严格保留学校当前已付费周期的档位、席位与到期日权益不被提前削减。
func (r *BillingRepository) SanitizeInvalidScheduledPlanChanges(ctx context.Context) ([]SanitizedScheduledPlanChange, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启存量非法预约清理事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx,
		`SELECT school_id, plan_code, max_seats, billing_cycle,
		        scheduled_plan_tier, scheduled_seat_limit, scheduled_billing_cycle
		 FROM school_plans
		 WHERE scheduled_plan_tier IS NOT NULL
		 FOR UPDATE SKIP LOCKED`,
	)
	if err != nil {
		return nil, apierror.Internal("扫描存量预约变更记录失败")
	}

	type candRow struct {
		schoolID       string
		planCode       string
		maxSeats       int
		billingCycle   string
		scheduledTier  string
		scheduledSeats *int
		scheduledCycle *string
	}
	candidates := make([]candRow, 0)
	for rows.Next() {
		var c candRow
		if err := rows.Scan(
			&c.schoolID, &c.planCode, &c.maxSeats, &c.billingCycle,
			&c.scheduledTier, &c.scheduledSeats, &c.scheduledCycle,
		); err != nil {
			rows.Close()
			return nil, apierror.Internal("解析存量预约变更记录失败")
		}
		candidates = append(candidates, c)
	}
	rows.Close()

	sanitized := make([]SanitizedScheduledPlanChange, 0)
	for _, c := range candidates {
		tgt := strings.TrimSpace(c.scheduledTier)
		if tgt == "free" {
			continue
		}
		_, _, verr := ValidateScheduledPaidDowngrade(
			c.planCode, c.maxSeats, c.billingCycle,
			tgt, c.scheduledSeats, c.scheduledCycle,
		)
		if verr == nil {
			continue
		}
		if _, err := tx.Exec(ctx,
			`UPDATE school_plans
			 SET cancel_at_period_end = FALSE,
			     scheduled_plan_tier = NULL,
			     scheduled_seat_limit = NULL,
			     scheduled_billing_cycle = NULL,
			     scheduled_change_requested_at = NULL,
			     scheduled_change_requested_by = NULL,
			     updated_at = NOW()
			 WHERE school_id = $1`,
			c.schoolID,
		); err != nil {
			return nil, apierror.Internal("清理存量非法预约变更记录失败")
		}
		sanitized = append(sanitized, SanitizedScheduledPlanChange{
			SchoolID:              c.schoolID,
			CurrentPlanCode:       c.planCode,
			CurrentMaxSeats:       c.maxSeats,
			CurrentBillingCycle:   c.billingCycle,
			InvalidTargetPlanCode: tgt,
			InvalidTargetSeats:    c.scheduledSeats,
			InvalidTargetCycle:    c.scheduledCycle,
			Reason:                verr.Code + ": " + verr.Message,
		})
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交存量非法预约清理事务失败")
	}
	return sanitized, nil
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

func (r *BillingRepository) GetBillingOrderByID(ctx context.Context, orderID string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE id = $1`,
		strings.TrimSpace(orderID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("按订单编号查询账单失败")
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

func (r *BillingRepository) ListCorporatePOOrdersForReview(ctx context.Context, filter CorporatePOReviewFilter) ([]SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return []SchoolBillingOrder{}, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	sid := strings.TrimSpace(filter.SchoolID)
	status := strings.TrimSpace(filter.Status)
	rows, err := r.pool.Query(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE payment_method = 'corporate_po'
		   AND ($1 = '' OR school_id = $1)
		   AND ($2 = '' OR status = $2)
		 ORDER BY created_at DESC
		 LIMIT $3`,
		sid, status, limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询平台财务对公审核列表失败")
	}
	defer rows.Close()

	res := make([]SchoolBillingOrder, 0)
	for rows.Next() {
		o, err := scanBillingOrder(rows)
		if err != nil {
			return nil, apierror.Internal("解析对公审核订单记录失败")
		}
		res = append(res, *o)
	}
	return res, nil
}

func (r *BillingRepository) SubmitOrderPaymentProof(ctx context.Context, schoolID, orderID, proofRef, proofNote, submittedBy string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法提交付款凭证")
	}
	var submittedByPtr *string
	if sb := strings.TrimSpace(submittedBy); sb != "" {
		submittedByPtr = &sb
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET payment_proof_ref = $3,
		     payment_proof_note = $4,
		     proof_submitted_by = COALESCE($5::text, proof_submitted_by),
		     proof_submitted_at = NOW(),
		     proof_rejection_reason = '',
		     status = 'proof_submitted',
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2
		   AND payment_method = 'corporate_po'
		   AND status IN ('quote_issued', 'pending_payment', 'proof_submitted', 'proof_rejected')
		 RETURNING `+billingOrderSelectColumns,
		strings.TrimSpace(schoolID),
		strings.TrimSpace(orderID),
		strings.TrimSpace(proofRef),
		strings.TrimSpace(proofNote),
		submittedByPtr,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或当前状态不允许上传付款凭证")
	}
	if err != nil {
		return nil, apierror.Internal("保存对公付款凭证失败")
	}
	return o, nil
}

func (r *BillingRepository) RejectOrderPaymentProof(ctx context.Context, in RejectOrderPaymentProofInput) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法驳回付款凭证")
	}
	rejectedAt := in.RejectedAt.UTC()
	if rejectedAt.IsZero() {
		rejectedAt = time.Now().UTC()
	}
	var rejectedByPtr *string
	if rb := strings.TrimSpace(in.RejectedBy); rb != "" {
		rejectedByPtr = &rb
	}
	reason := strings.TrimSpace(in.Reason)
	rejectedByName := strings.TrimSpace(in.RejectedByName)

	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'proof_rejected',
		     proof_rejected_at = $3,
		     proof_rejected_by = $4,
		     proof_rejection_reason = $5,
		     finance_reviewed_by = $4,
		     finance_reviewed_at = $3,
		     proof_rejection_history_json = COALESCE(proof_rejection_history_json, '[]'::jsonb) || jsonb_build_array(
		       jsonb_build_object(
		         'rejectedAt', to_char($3 AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
		         'rejectedBy', COALESCE($4::text, ''),
		         'rejectedByName', $6::text,
		         'reason', $5::text,
		         'rejectedProofRef', payment_proof_ref
		       )
		     ),
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2
		   AND payment_method = 'corporate_po'
		   AND status = 'proof_submitted'
		 RETURNING `+billingOrderSelectColumns,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.OrderID),
		rejectedAt,
		rejectedByPtr,
		reason,
		rejectedByName,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "订单不存在或当前不处于待财务核验状态，无法驳回回单")
	}
	if err != nil {
		return nil, apierror.Internal("保存回单驳回记录失败")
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
	var financeReviewedBy *string
	if frb := strings.TrimSpace(in.FinanceReviewedBy); frb != "" {
		financeReviewedBy = &frb
	}
	var financeReviewedAt *time.Time
	if in.FinanceReviewedAt != nil && !in.FinanceReviewedAt.IsZero() {
		ts := in.FinanceReviewedAt.UTC()
		financeReviewedAt = &ts
	}
	bankTxnNo := strings.TrimSpace(in.BankTransactionNo)

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'paid',
		     provider_trade_no = CASE WHEN $3 <> '' THEN $3 ELSE provider_trade_no END,
		     confirmed_by = COALESCE($4::text, confirmed_by),
		     finance_reviewed_by = COALESCE($8::text, finance_reviewed_by),
		     finance_reviewed_at = COALESCE($9::timestamptz, finance_reviewed_at),
		     bank_transaction_no = CASE WHEN $10 <> '' THEN $10 ELSE bank_transaction_no END,
		     paid_at = $5,
		     period_start = $6,
		     period_end = $7,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status IN ('pending_payment', 'quote_issued', 'proof_submitted')
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, strings.TrimSpace(in.ProviderTradeNo), confirmedBy,
		in.PaidAt.UTC(), in.PeriodStart.UTC(), in.PeriodEnd.UTC(),
		financeReviewedBy, financeReviewedAt, bankTxnNo,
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
	voucherPayloadMap := map[string]any{
		"orderNo":       order.OrderNo,
		"planCode":      order.PlanCode,
		"planName":      order.PlanName,
		"billingCycle":  order.BillingCycle,
		"seatCount":     order.SeatCount,
		"paymentMethod": order.PaymentMethod,
		"periodStart":   formatRFC3339(in.PeriodStart),
		"periodEnd":     formatRFC3339(in.PeriodEnd),
	}
	if financeReviewedBy != nil {
		voucherPayloadMap["financeReviewedBy"] = *financeReviewedBy
	}
	if financeReviewedAt != nil {
		voucherPayloadMap["financeReviewedAt"] = formatRFC3339(*financeReviewedAt)
	}
	if bankTxnNo != "" {
		voucherPayloadMap["bankTransactionNo"] = bankTxnNo
	}
	if strings.TrimSpace(order.PaymentProofRef) != "" {
		voucherPayloadMap["paymentProofRef"] = strings.TrimSpace(order.PaymentProofRef)
	}
	if note := strings.TrimSpace(in.FinanceReviewNote); note != "" {
		voucherPayloadMap["financeReviewNote"] = note
	}
	voucherPayload, _ := json.Marshal(voucherPayloadMap)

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
		 WHERE school_id = $1 AND id = $2 AND status IN ('pending_payment', 'quote_issued', 'proof_rejected')
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, cancelledBy, strings.TrimSpace(reason),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待支付、已发报价单或回单已驳回状态的订单允许取消")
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

// BeginBillingOrderRefund 两阶段退款阶段一（预锁定冻结）：
// 在事务内执行 FOR UPDATE 锁定学校账单订单，校验状态为 paid 且处于退款窗口内，
// 原子推进至 refund_pending 并持久化确定性 refund_idempotency_key 与 refund_requested_at，随即提交释放行锁。
func (r *BillingRepository) BeginBillingOrderRefund(ctx context.Context, in BeginBillingOrderRefundInput) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法锁定订单退款")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启订单退款预锁定事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sid := strings.TrimSpace(in.SchoolID)
	oid := strings.TrimSpace(in.OrderID)
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	var lockedID, orderNo, status, existingIdemKey string
	var totalCents int
	var paidAt *time.Time
	err = tx.QueryRow(ctx,
		`SELECT id, order_no, status, total_cents, paid_at, refund_idempotency_key
		 FROM school_billing_orders
		 WHERE school_id = $1 AND id = $2
		 FOR UPDATE`,
		sid, oid,
	).Scan(&lockedID, &orderNo, &status, &totalCents, &paidAt, &existingIdemKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if err != nil {
		return nil, apierror.Internal("锁定账单订单失败")
	}
	switch status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "该订单已完成退款，请勿重复操作")
	case "refund_pending":
		return nil, apierror.Conflict("ORDER_REFUND_IN_PROGRESS", "该订单退款正在处理中，请勿重复提交")
	case "paid":
	default:
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "仅已支付生效的订单可发起原路退款")
	}
	if in.RefundWindow > 0 && paidAt != nil && now.Sub(paidAt.UTC()) > in.RefundWindow {
		windowDays := int(in.RefundWindow / (24 * time.Hour))
		if windowDays <= 0 {
			windowDays = 7
		}
		return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", fmt.Sprintf("该订单已超过 %d 天无忧退款窗口，请联系专属客服处理", windowDays))
	}

	idemKey := strings.TrimSpace(existingIdemKey)
	if idemKey == "" {
		idemKey = strings.TrimSpace(in.RefundIdempotencyKey)
	}
	if idemKey == "" {
		idemKey = "rfnd_ord_" + strings.TrimSpace(orderNo)
	}
	refundAmount := in.RefundAmountCents
	if refundAmount <= 0 {
		refundAmount = totalCents
	}
	var refundedBy *string
	if rb := strings.TrimSpace(in.RefundedBy); rb != "" {
		refundedBy = &rb
	}

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'refund_pending',
		     refunded_by = COALESCE($3::text, refunded_by),
		     refund_amount_cents = $4,
		     refund_reason = $5,
		     refund_idempotency_key = $6,
		     refund_requested_at = $7,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status = 'paid'
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, refundedBy, refundAmount, strings.TrimSpace(in.RefundReason), idemKey, now,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单当前状态不允许发起退款")
	}
	if err != nil {
		return nil, apierror.Internal("冻结订单进入退款处理态失败")
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交订单退款预锁定事务失败")
	}
	return order, nil
}

// CompleteBillingOrderRefund 两阶段退款阶段三（终态提交）：
// 将处于 refund_pending 的订单原子提交为 refunded、写入 gateway_refund_id、作废关联电子凭证并回退学校套餐。
// 若订单已处于 refunded 终态，则幂等返回当前结果。
func (r *BillingRepository) CompleteBillingOrderRefund(ctx context.Context, in RefundBillingOrderInput) (*RefundBillingOrderResult, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法提交订单退款终态")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启订单退款终态提交事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sid := strings.TrimSpace(in.SchoolID)
	oid := strings.TrimSpace(in.OrderID)
	now := in.RefundedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var refundedBy *string
	if rb := strings.TrimSpace(in.RefundedBy); rb != "" {
		refundedBy = &rb
	}

	order, err := scanBillingOrder(tx.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'refunded',
		     refunded_at = $3,
		     refunded_by = COALESCE($4::text, refunded_by),
		     refund_amount_cents = CASE WHEN $5 > 0 THEN $5 ELSE refund_amount_cents END,
		     refund_reason = CASE WHEN $6 <> '' THEN $6 ELSE refund_reason END,
		     gateway_refund_id = CASE WHEN $7 <> '' THEN $7 ELSE gateway_refund_id END,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status = 'refund_pending'
		 RETURNING `+billingOrderSelectColumns,
		sid, oid, now, refundedBy, in.RefundAmountCents,
		strings.TrimSpace(in.RefundReason), strings.TrimSpace(in.GatewayRefundID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		existing, gErr := scanBillingOrder(tx.QueryRow(ctx,
			`SELECT `+billingOrderSelectColumns+` FROM school_billing_orders WHERE school_id = $1 AND id = $2`,
			sid, oid,
		))
		if gErr == nil && existing != nil && existing.Status == "refunded" {
			existingPlan, _ := scanBillingSchoolPlan(tx.QueryRow(ctx,
				`SELECT `+billingSchoolPlanSelectColumns+` FROM school_plans WHERE school_id = $1`, sid,
			))
			return &RefundBillingOrderResult{Order: existing, Plan: existingPlan}, nil
		}
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不存在或当前不处于退款处理中状态")
	}
	if err != nil {
		return nil, apierror.Internal("提交订单退款终态失败")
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
		plan, err = rollbackSchoolPlanToFreeTx(ctx, tx, sid, refundedBy)
		if err != nil {
			return nil, apierror.Internal("退款回退学校套餐失败")
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交订单退款终态事务失败")
	}
	return &RefundBillingOrderResult{
		Order: order,
		Plan:  plan,
	}, nil
}

// RollbackBillingOrderRefundPending 两阶段退款补偿回滚：
// 当支付网关明确返回不可重试业务拒绝（如 4xx）时，将 refund_pending 原子恢复为 paid。
func (r *BillingRepository) RollbackBillingOrderRefundPending(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法回滚退款处理态")
	}
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`UPDATE school_billing_orders
		 SET status = 'paid',
		     refunded_by = NULL,
		     refund_amount_cents = 0,
		     refund_reason = '',
		     refund_idempotency_key = '',
		     refund_requested_at = NULL,
		     updated_at = NOW()
		 WHERE school_id = $1 AND id = $2 AND status = 'refund_pending'
		 RETURNING `+billingOrderSelectColumns,
		strings.TrimSpace(schoolID), strings.TrimSpace(orderID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("回滚订单退款处理态失败")
	}
	return o, nil
}

// ListStaleRefundPendingOrders 扫描超过阈值仍停留在 refund_pending 的学校账单订单，供后台定时补偿任务收敛。
func (r *BillingRepository) ListStaleRefundPendingOrders(ctx context.Context, olderThan time.Time, limit int) ([]SchoolBillingOrder, error) {
	if r == nil || r.pool == nil {
		return []SchoolBillingOrder{}, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx,
		`SELECT `+billingOrderSelectColumns+`
		 FROM school_billing_orders
		 WHERE status = 'refund_pending'
		   AND (refund_requested_at IS NULL OR refund_requested_at <= $1)
		 ORDER BY refund_requested_at ASC NULLS FIRST
		 LIMIT $2`,
		olderThan.UTC(), limit,
	)
	if err != nil {
		return nil, apierror.Internal("扫描超时待收敛退款订单失败")
	}
	defer rows.Close()

	res := make([]SchoolBillingOrder, 0)
	for rows.Next() {
		o, err := scanBillingOrder(rows)
		if err != nil {
			return nil, apierror.Internal("解析待收敛退款订单失败")
		}
		res = append(res, *o)
	}
	return res, nil
}

func rollbackSchoolPlanToFreeTx(ctx context.Context, tx pgx.Tx, schoolID string, refundedBy *string) (*SchoolPlan, error) {
	plan, err := scanBillingSchoolPlan(tx.QueryRow(ctx,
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
		schoolID, refundedBy,
	))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	return plan, nil
}

// RefundBillingOrderAndRollbackPlan 单事务原子退款（适用于无外部网关调用的对公采购单）：
// 在事务内加 FOR UPDATE 锁校验状态与退款窗口，标记为 refunded、作废关联电子凭证并按需回退套餐。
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
	now := in.RefundedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var refundedBy *string
	if rb := strings.TrimSpace(in.RefundedBy); rb != "" {
		refundedBy = &rb
	}

	var status string
	var paidAt *time.Time
	err = tx.QueryRow(ctx,
		`SELECT status, paid_at
		 FROM school_billing_orders
		 WHERE school_id = $1 AND id = $2
		 FOR UPDATE`,
		sid, oid,
	).Scan(&status, &paidAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if err != nil {
		return nil, apierror.Internal("锁定账单订单失败")
	}
	if status == "refunded" {
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "该订单已完成退款，请勿重复操作")
	}
	if status != "paid" {
		return nil, apierror.Conflict("ORDER_REFUND_NOT_ALLOWED", "订单不存在或当前状态不允许发起退款")
	}
	if in.RefundWindow > 0 && paidAt != nil && now.Sub(paidAt.UTC()) > in.RefundWindow {
		windowDays := int(in.RefundWindow / (24 * time.Hour))
		if windowDays <= 0 {
			windowDays = 7
		}
		return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", fmt.Sprintf("该订单已超过 %d 天无忧退款窗口，请联系专属客服处理", windowDays))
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
		sid, oid, now, refundedBy, in.RefundAmountCents,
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
		plan, err = rollbackSchoolPlanToFreeTx(ctx, tx, sid, refundedBy)
		if err != nil {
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
	p.CreatedAt = formatRFC3339(createdAt)
	p.UpdatedAt = formatRFC3339(updatedAt)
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
	p.CreatedAt = formatRFC3339(createdAt)
	p.UpdatedAt = formatRFC3339(updatedAt)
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
	v.IssuedAt = formatRFC3339(issuedAt)
	v.CreatedAt = formatRFC3339(createdAt)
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
	refund_idempotency_key, refund_requested_at,
	expires_at, created_at, updated_at
`

func scanFamilyAIPack(row pgx.Row) (*FamilyAIPack, error) {
	var p FamilyAIPack
	var paidAt, refundedAt, refundRequestedAt *time.Time
	var expiresAt, createdAt, updatedAt time.Time
	err := row.Scan(
		&p.ID, &p.SchoolID, &p.ParentUserID, &p.StudentUserID, &p.OrderNo, &p.PackCode, &p.PackName,
		&p.TotalTokens, &p.UsedTokens, &p.PriceCents, &p.Currency, &p.PaymentProvider, &p.ProviderTradeNo,
		&p.CheckoutURL, &p.Status, &paidAt, &refundedAt, &p.RefundReason, &p.GatewayRefundID,
		&p.RefundIdempotencyKey, &refundRequestedAt,
		&expiresAt, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	p.RemainingTokens = max(p.TotalTokens-p.UsedTokens, 0)
	p.PaidAt = formatOptionalRFC3339(paidAt)
	p.RefundedAt = formatOptionalRFC3339(refundedAt)
	p.RefundRequestedAt = formatOptionalRFC3339(refundRequestedAt)
	p.ExpiresAt = formatRFC3339(expiresAt)
	p.CreatedAt = formatRFC3339(createdAt)
	p.UpdatedAt = formatRFC3339(updatedAt)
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

// CancelFamilyAIPack 仅允许家长对归属当前学校与自身的 pending 家庭 AI 加量包执行条件原子取消，
// 防止与异步支付成功 Webhook 产生竞态覆写。
func (r *BillingRepository) CancelFamilyAIPack(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法取消家庭 AI 加量包订单")
	}
	sid := strings.TrimSpace(schoolID)
	parentID := strings.TrimSpace(parentUserID)
	pid := strings.TrimSpace(packID)

	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'cancelled',
		     updated_at = NOW()
		 WHERE id = $1 AND school_id = $2 AND parent_user_id = $3 AND status = 'pending'
		 RETURNING `+familyAIPackSelectColumns,
		pid, sid, parentID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		existing, gErr := r.GetFamilyAIPackByID(ctx, sid, parentID, pid)
		if gErr != nil {
			return nil, gErr
		}
		if existing == nil {
			return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭 AI 加量包订单不存在")
		}
		switch existing.Status {
		case "active":
			return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "该家庭 AI 加量包订单已支付生效，无法取消")
		case "cancelled":
			return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "该家庭 AI 加量包订单已取消")
		default:
			return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待支付状态的家庭 AI 加量包订单允许取消")
		}
	}
	if err != nil {
		return nil, apierror.Internal("取消家庭 AI 加量包订单失败")
	}
	return p, nil
}

// BeginFamilyAIPackRefund 两阶段退款阶段一（预锁定冻结）：
// 在事务内执行 FOR UPDATE 锁定家庭 AI 加量包，严格校验 status = 'active'、used_tokens = 0、
// 无活跃 family_ai_pack_reservations 与退款窗口，原子推进至 refund_pending 并持久化
// 确定性 refund_idempotency_key 与 refund_requested_at，随即提交释放行锁。
func (r *BillingRepository) BeginFamilyAIPackRefund(ctx context.Context, in BeginFamilyAIPackRefundInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法锁定家庭 AI 加量包退款")
	}
	sid := strings.TrimSpace(in.SchoolID)
	parentID := strings.TrimSpace(in.ParentUserID)
	packID := strings.TrimSpace(in.PackID)
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启家庭 AI 加量包退款预锁定事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var lockedID, orderNo, status, existingIdemKey string
	var usedTokens int64
	var paidAt *time.Time
	err = tx.QueryRow(ctx,
		`SELECT id, order_no, status, used_tokens, paid_at, refund_idempotency_key
		 FROM family_ai_packs
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3
		 FOR UPDATE`,
		sid, parentID, packID,
	).Scan(&lockedID, &orderNo, &status, &usedTokens, &paidAt, &existingIdemKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭 AI 加量包记录不存在")
	}
	if err != nil {
		return nil, apierror.Internal("锁定家庭 AI 加量包失败")
	}
	switch status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "该家庭 AI 加量包已完成退款")
	case "refund_pending":
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_IN_PROGRESS", "该家庭 AI 加量包退款正在处理中，请勿重复提交")
	case "active":
	default:
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅已生效的家庭 AI 加量包可申请原路退款")
	}
	if usedTokens > 0 {
		return nil, apierror.Conflict("FAMILY_PACK_ALREADY_USED", "该家庭 AI 加量包已开始消耗额度，不支持原路退款")
	}
	if in.RefundWindow > 0 && paidAt != nil && now.Sub(paidAt.UTC()) > in.RefundWindow {
		windowDays := int(in.RefundWindow / (24 * time.Hour))
		if windowDays <= 0 {
			windowDays = 7
		}
		return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", fmt.Sprintf("已超过 %d 天退款窗口，无法自助退款", windowDays))
	}

	var hasActiveReservation bool
	err = tx.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1
			FROM family_ai_pack_reservations res
			WHERE res.school_id = $1
			  AND res.expires_at > $3
			  AND (
			    res.user_id = $2
			    OR EXISTS (
			      SELECT 1
			      FROM parent_student_links psl
			      WHERE psl.parent_user_id = $2
			        AND psl.student_user_id = res.user_id
			    )
			  )
		)`,
		sid, parentID, now,
	).Scan(&hasActiveReservation)
	if err != nil {
		return nil, apierror.Internal("校验家庭 AI 加量包在途预占失败")
	}
	if hasActiveReservation {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "当前存在进行中的 AI 对话额度预占，请稍后再申请原路退款")
	}

	idemKey := strings.TrimSpace(existingIdemKey)
	if idemKey == "" {
		idemKey = strings.TrimSpace(in.RefundIdempotencyKey)
	}
	if idemKey == "" {
		idemKey = "rfnd_fpk_" + strings.TrimSpace(orderNo)
	}

	p, err := scanFamilyAIPack(tx.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'refund_pending',
		     refund_reason = $4,
		     refund_idempotency_key = $5,
		     refund_requested_at = $6,
		     updated_at = NOW()
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3 AND status = 'active' AND used_tokens = 0
		 RETURNING `+familyAIPackSelectColumns,
		sid, parentID, packID, strings.TrimSpace(in.RefundReason), idemKey, now,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅未消耗额度且处于生效中的家庭 AI 加量包支持原路退款")
	}
	if err != nil {
		return nil, apierror.Internal("冻结家庭 AI 加量包进入退款处理态失败")
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交家庭 AI 加量包退款预锁定事务失败")
	}
	return p, nil
}

// CompleteFamilyAIPackRefund 两阶段退款阶段三（终态提交）：
// 将处于 refund_pending 的家庭 AI 加量包原子推进至 refunded 并写入 gateway_refund_id。
func (r *BillingRepository) CompleteFamilyAIPackRefund(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法提交家庭 AI 加量包退款终态")
	}
	sid := strings.TrimSpace(in.SchoolID)
	parentID := strings.TrimSpace(in.ParentUserID)
	packID := strings.TrimSpace(in.PackID)
	now := in.RefundedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'refunded',
		     refunded_at = $4,
		     refund_reason = CASE WHEN $5 <> '' THEN $5 ELSE refund_reason END,
		     gateway_refund_id = CASE WHEN $6 <> '' THEN $6 ELSE gateway_refund_id END,
		     updated_at = NOW()
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3 AND status = 'refund_pending'
		 RETURNING `+familyAIPackSelectColumns,
		sid, parentID, packID, now, strings.TrimSpace(in.RefundReason), strings.TrimSpace(in.GatewayRefundID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		existing, gErr := r.GetFamilyAIPackByID(ctx, sid, parentID, packID)
		if gErr == nil && existing != nil && existing.Status == "refunded" {
			return existing, nil
		}
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "家庭 AI 加量包不存在或当前不处于退款处理中状态")
	}
	if err != nil {
		return nil, apierror.Internal("提交家庭 AI 加量包退款终态失败")
	}
	return p, nil
}

// RollbackFamilyAIPackRefundPending 两阶段退款补偿回滚：
// 当支付网关明确返回不可重试业务拒绝（如 4xx）时，将 refund_pending 原子恢复为 active。
func (r *BillingRepository) RollbackFamilyAIPackRefundPending(ctx context.Context, schoolID, parentUserID, packID string) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法回滚家庭 AI 加量包退款状态")
	}
	p, err := scanFamilyAIPack(r.pool.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'active',
		     refund_reason = '',
		     refund_idempotency_key = '',
		     refund_requested_at = NULL,
		     updated_at = NOW()
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3 AND status = 'refund_pending'
		 RETURNING `+familyAIPackSelectColumns,
		strings.TrimSpace(schoolID), strings.TrimSpace(parentUserID), strings.TrimSpace(packID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("回滚家庭 AI 加量包退款状态失败")
	}
	return p, nil
}

// ListStaleRefundPendingFamilyAIPacks 扫描超过阈值仍停留在 refund_pending 的家庭 AI 加量包，供后台定时补偿任务收敛。
func (r *BillingRepository) ListStaleRefundPendingFamilyAIPacks(ctx context.Context, olderThan time.Time, limit int) ([]FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return []FamilyAIPack{}, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx,
		`SELECT `+familyAIPackSelectColumns+`
		 FROM family_ai_packs
		 WHERE status = 'refund_pending'
		   AND (refund_requested_at IS NULL OR refund_requested_at <= $1)
		 ORDER BY refund_requested_at ASC NULLS FIRST
		 LIMIT $2`,
		olderThan.UTC(), limit,
	)
	if err != nil {
		return nil, apierror.Internal("扫描超时待收敛家庭 AI 加量包失败")
	}
	defer rows.Close()

	res := make([]FamilyAIPack, 0)
	for rows.Next() {
		p, err := scanFamilyAIPack(rows)
		if err != nil {
			return nil, apierror.Internal("解析待收敛家庭 AI 加量包失败")
		}
		res = append(res, *p)
	}
	return res, nil
}

func (r *BillingRepository) RefundFamilyAIPack(ctx context.Context, in RefundFamilyAIPackInput) (*FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return nil, apierror.Internal("数据库未就绪，无法退款家庭 AI 加量包")
	}
	sid := strings.TrimSpace(in.SchoolID)
	parentID := strings.TrimSpace(in.ParentUserID)
	packID := strings.TrimSpace(in.PackID)
	now := in.RefundedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, apierror.Internal("开启家庭 AI 加量包退款事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var lockedID, status string
	var usedTokens int64
	err = tx.QueryRow(ctx,
		`SELECT id, status, used_tokens
		 FROM family_ai_packs
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3
		 FOR UPDATE`,
		sid, parentID, packID,
	).Scan(&lockedID, &status, &usedTokens)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅未消耗额度且处于生效中的家庭 AI 加量包支持原路退款")
	}
	if err != nil {
		return nil, apierror.Internal("锁定家庭 AI 加量包失败")
	}
	if status != "active" || usedTokens != 0 {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅未消耗额度且处于生效中的家庭 AI 加量包支持原路退款")
	}

	var hasActiveReservation bool
	err = tx.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1
			FROM family_ai_pack_reservations res
			WHERE res.school_id = $1
			  AND res.expires_at > $3
			  AND (
			    res.user_id = $2
			    OR EXISTS (
			      SELECT 1
			      FROM parent_student_links psl
			      WHERE psl.parent_user_id = $2
			        AND psl.student_user_id = res.user_id
			    )
			  )
		)`,
		sid, parentID, now,
	).Scan(&hasActiveReservation)
	if err != nil {
		return nil, apierror.Internal("校验家庭 AI 加量包在途预占失败")
	}
	if hasActiveReservation {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "当前存在进行中的 AI 对话额度预占，请稍后再申请原路退款")
	}

	p, err := scanFamilyAIPack(tx.QueryRow(ctx,
		`UPDATE family_ai_packs
		 SET status = 'refunded',
		     refunded_at = $4,
		     refund_reason = $5,
		     gateway_refund_id = $6,
		     updated_at = NOW()
		 WHERE school_id = $1 AND parent_user_id = $2 AND id = $3 AND status = 'active' AND used_tokens = 0
		 RETURNING `+familyAIPackSelectColumns,
		sid,
		parentID,
		packID,
		now,
		strings.TrimSpace(in.RefundReason),
		strings.TrimSpace(in.GatewayRefundID),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "仅未消耗额度且处于生效中的家庭 AI 加量包支持原路退款")
	}
	if err != nil {
		return nil, apierror.Internal("退款家庭 AI 加量包失败")
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, apierror.Internal("提交家庭 AI 加量包退款事务失败")
	}
	return p, nil
}

type lockedFamilyAIPackRow struct {
	id           string
	parentUserID string
	totalTokens  int64
	usedTokens   int64
}

func queryLockedActiveFamilyAIPacks(ctx context.Context, tx pgx.Tx, schoolID, userID, role string, now time.Time) ([]lockedFamilyAIPackRow, error) {
	var rows pgx.Rows
	var err error
	switch role {
	case "parent":
		rows, err = tx.Query(ctx,
			`SELECT id, parent_user_id, total_tokens, used_tokens
			 FROM family_ai_packs
			 WHERE school_id = $1
			   AND parent_user_id = $2
			   AND status = 'active'
			   AND expires_at > $3
			   AND total_tokens > used_tokens
			 ORDER BY expires_at ASC, created_at ASC, id ASC
			 FOR UPDATE`,
			schoolID, userID, now.UTC(),
		)
	case "student":
		rows, err = tx.Query(ctx,
			`SELECT fp.id, fp.parent_user_id, fp.total_tokens, fp.used_tokens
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
			   )
			 ORDER BY fp.expires_at ASC, fp.created_at ASC, fp.id ASC
			 FOR UPDATE`,
			schoolID, userID, now.UTC(),
		)
	default:
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	packs := make([]lockedFamilyAIPackRow, 0)
	for rows.Next() {
		var p lockedFamilyAIPackRow
		if scanErr := rows.Scan(&p.id, &p.parentUserID, &p.totalTokens, &p.usedTokens); scanErr != nil {
			return nil, scanErr
		}
		packs = append(packs, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return packs, nil
}

// ReserveFamilyAIPackTokens 在单事务内锁定有效家庭加量包，校验净可用余额并写入短 TTL 预占记录。
func (r *BillingRepository) ReserveFamilyAIPackTokens(ctx context.Context, in ReserveFamilyAIPackInput) (string, bool, error) {
	if r == nil || r.pool == nil {
		return "", false, nil
	}
	sid := strings.TrimSpace(in.SchoolID)
	uid := strings.TrimSpace(in.UserID)
	role := strings.TrimSpace(in.UserRole)
	if sid == "" || uid == "" || (role != "parent" && role != "student") {
		return "", false, nil
	}
	now := in.Now.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	ttl := in.TTL
	if ttl <= 0 {
		ttl = 3 * time.Minute
	}
	reqID := strings.TrimSpace(in.RequestID)
	if reqID == "" {
		reqID = "fpreq_" + ai.RandomHex(6)
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", false, apierror.Internal("开启家庭 AI 加量包预占事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	packs, err := queryLockedActiveFamilyAIPacks(ctx, tx, sid, uid, role, now)
	if err != nil {
		return "", false, apierror.Internal("锁定家庭 AI 加量包失败")
	}
	var totalRemaining int64
	parentSet := make(map[string]struct{}, len(packs))
	parentIDs := make([]string, 0, len(packs))
	for _, p := range packs {
		if rem := p.totalTokens - p.usedTokens; rem > 0 {
			totalRemaining += rem
		}
		if p.parentUserID != "" {
			if _, ok := parentSet[p.parentUserID]; !ok {
				parentSet[p.parentUserID] = struct{}{}
				parentIDs = append(parentIDs, p.parentUserID)
			}
		}
	}
	if totalRemaining <= 0 {
		return "", false, nil
	}

	var activeReserved int64
	err = tx.QueryRow(ctx,
		`SELECT COALESCE(SUM(res.reserved_tokens), 0)
		 FROM family_ai_pack_reservations res
		 WHERE res.school_id = $1
		   AND res.expires_at > $2
		   AND (
		     res.user_id = $3
		     OR res.user_id = ANY($4::text[])
		     OR EXISTS (
		       SELECT 1
		       FROM parent_student_links psl
		       WHERE psl.student_user_id = res.user_id
		         AND psl.parent_user_id = ANY($4::text[])
		     )
		   )`,
		sid, now, uid, parentIDs,
	).Scan(&activeReserved)
	if err != nil {
		return "", false, apierror.Internal("查询家庭 AI 加量包在途预占失败")
	}

	available := totalRemaining - activeReserved
	if available <= 0 {
		return "", false, nil
	}

	reserveTokens := in.EstimatedTokens
	if reserveTokens <= 0 {
		reserveTokens = 1
	}
	if reserveTokens > available {
		reserveTokens = available
	}

	resID := "fpres_" + ai.RandomHex(8)
	expiresAt := now.Add(ttl)
	if _, err := tx.Exec(ctx,
		`INSERT INTO family_ai_pack_reservations (
			id, school_id, user_id, user_role, request_id, reserved_tokens, expires_at, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
		resID, sid, uid, role, reqID, reserveTokens, expiresAt,
	); err != nil {
		return "", false, apierror.Internal("写入家庭 AI 加量包预占记录失败")
	}

	if err := tx.Commit(ctx); err != nil {
		return "", false, apierror.Internal("提交家庭 AI 加量包预占事务失败")
	}
	return resID, true, nil
}

// ReleaseFamilyAIPackReservation 删除指定在途预占记录。
func (r *BillingRepository) ReleaseFamilyAIPackReservation(ctx context.Context, reservationID string) error {
	if r == nil || r.pool == nil {
		return nil
	}
	resID := strings.TrimSpace(reservationID)
	if resID == "" {
		return nil
	}
	if _, err := r.pool.Exec(ctx, `DELETE FROM family_ai_pack_reservations WHERE id = $1`, resID); err != nil {
		return apierror.Internal("释放家庭 AI 加量包预占记录失败")
	}
	return nil
}

// DeductFamilyAIPackTokens 在单事务内按最早到期时间（FIFO）幂等扣减家庭 AI 加量包额度，耗尽自动置为 exhausted 并释放预占。
func (r *BillingRepository) DeductFamilyAIPackTokens(ctx context.Context, in DeductFamilyAIPackInput) (int64, error) {
	if r == nil || r.pool == nil {
		return 0, nil
	}
	sid := strings.TrimSpace(in.SchoolID)
	uid := strings.TrimSpace(in.UserID)
	role := strings.TrimSpace(in.UserRole)
	resID := strings.TrimSpace(in.ReservationID)
	if in.Tokens <= 0 {
		if resID != "" {
			_ = r.ReleaseFamilyAIPackReservation(ctx, resID)
		}
		return 0, nil
	}
	if sid == "" || uid == "" || (role != "parent" && role != "student") {
		if resID != "" {
			_ = r.ReleaseFamilyAIPackReservation(ctx, resID)
		}
		return 0, nil
	}
	now := in.Now.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	reqID := strings.TrimSpace(in.RequestID)
	if reqID == "" {
		if resID != "" {
			reqID = resID
		} else {
			reqID = "fpded_" + ai.RandomHex(8)
		}
	}
	endpoint := strings.TrimSpace(in.Endpoint)

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, apierror.Internal("开启家庭 AI 加量包扣减事务失败")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if resID != "" {
		if _, err := tx.Exec(ctx, `DELETE FROM family_ai_pack_reservations WHERE id = $1`, resID); err != nil {
			return 0, apierror.Internal("清理家庭 AI 加量包预占记录失败")
		}
	}

	packs, err := queryLockedActiveFamilyAIPacks(ctx, tx, sid, uid, role, now)
	if err != nil {
		return 0, apierror.Internal("锁定待扣减家庭 AI 加量包失败")
	}

	var alreadyDeducted int64
	if err := tx.QueryRow(ctx,
		`SELECT COALESCE(SUM(deducted_tokens), 0)
		 FROM family_ai_pack_deductions
		 WHERE request_id = $1`,
		reqID,
	).Scan(&alreadyDeducted); err != nil {
		return 0, apierror.Internal("校验家庭 AI 加量包扣减幂等流水失败")
	}
	if alreadyDeducted > 0 {
		if err := tx.Commit(ctx); err != nil {
			return 0, apierror.Internal("提交家庭 AI 加量包幂等事务失败")
		}
		return 0, nil
	}

	remaining := in.Tokens
	var totalDeducted int64
	for _, pack := range packs {
		if remaining <= 0 {
			break
		}
		avail := pack.totalTokens - pack.usedTokens
		if avail <= 0 {
			continue
		}
		take := min(remaining, avail)
		deductionID := "fpded_" + ai.RandomHex(8)
		tag, execErr := tx.Exec(ctx,
			`INSERT INTO family_ai_pack_deductions (
				id, pack_id, school_id, user_id, user_role, request_id, endpoint, deducted_tokens, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
			ON CONFLICT (request_id, pack_id) DO NOTHING`,
			deductionID, pack.id, sid, uid, role, reqID, endpoint, take,
		)
		if execErr != nil {
			return 0, apierror.Internal("写入家庭 AI 加量包扣减流水失败")
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		if _, updErr := tx.Exec(ctx,
			`UPDATE family_ai_packs
			 SET used_tokens = used_tokens + $2,
			     status = CASE WHEN used_tokens + $2 >= total_tokens THEN 'exhausted' ELSE status END,
			     updated_at = NOW()
			 WHERE id = $1`,
			pack.id, take,
		); updErr != nil {
			return 0, apierror.Internal("更新家庭 AI 加量包已用额度失败")
		}
		totalDeducted += take
		remaining -= take
	}

	if remaining > 0 {
		slog.WarnContext(ctx, "family_ai_pack_deduction_tail_shortfall",
			slog.String("school_id", sid),
			slog.String("user_id", uid),
			slog.String("user_role", role),
			slog.String("request_id", reqID),
			slog.String("endpoint", endpoint),
			slog.Int64("requested_tokens", in.Tokens),
			slog.Int64("deducted_tokens", totalDeducted),
			slog.Int64("shortfall_tokens", remaining),
		)
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, apierror.Internal("提交家庭 AI 加量包扣减事务失败")
	}
	return totalDeducted, nil
}

func (r *BillingRepository) ListParentFamilyAIPacks(ctx context.Context, schoolID, parentUserID string, limit int) ([]FamilyAIPack, error) {
	if r == nil || r.pool == nil {
		return []FamilyAIPack{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(ctx,
		`SELECT fap.id, fap.school_id, fap.parent_user_id, fap.student_user_id,
		        NULLIF(BTRIM(COALESCE(stu.display_name, '')), '') AS student_name,
		        fap.order_no, fap.pack_code, fap.pack_name,
		        fap.total_tokens, fap.used_tokens, fap.price_cents, fap.currency,
		        fap.payment_provider, fap.provider_trade_no, fap.checkout_url, fap.status,
		        fap.paid_at, fap.refunded_at, fap.refund_reason, fap.gateway_refund_id,
		        fap.refund_idempotency_key, fap.refund_requested_at,
		        fap.expires_at, fap.created_at, fap.updated_at
		 FROM family_ai_packs fap
		 LEFT JOIN users stu
		   ON stu.id = fap.student_user_id
		  AND stu.school_id = fap.school_id
		 WHERE fap.school_id = $1 AND fap.parent_user_id = $2
		 ORDER BY fap.created_at DESC
		 LIMIT $3`,
		strings.TrimSpace(schoolID), strings.TrimSpace(parentUserID), limit,
	)
	if err != nil {
		return nil, apierror.Internal("查询家庭 AI 加量包记录失败")
	}
	defer rows.Close()

	res := make([]FamilyAIPack, 0)
	for rows.Next() {
		var p FamilyAIPack
		var paidAt, refundedAt, refundRequestedAt *time.Time
		var expiresAt, createdAt, updatedAt time.Time
		err := rows.Scan(
			&p.ID, &p.SchoolID, &p.ParentUserID, &p.StudentUserID, &p.StudentName,
			&p.OrderNo, &p.PackCode, &p.PackName,
			&p.TotalTokens, &p.UsedTokens, &p.PriceCents, &p.Currency,
			&p.PaymentProvider, &p.ProviderTradeNo, &p.CheckoutURL, &p.Status,
			&paidAt, &refundedAt, &p.RefundReason, &p.GatewayRefundID,
			&p.RefundIdempotencyKey, &refundRequestedAt,
			&expiresAt, &createdAt, &updatedAt,
		)
		if err != nil {
			return nil, apierror.Internal("解析家庭 AI 加量包记录失败")
		}
		p.RemainingTokens = max(p.TotalTokens-p.UsedTokens, 0)
		p.PaidAt = formatOptionalRFC3339(paidAt)
		p.RefundedAt = formatOptionalRFC3339(refundedAt)
		p.RefundRequestedAt = formatOptionalRFC3339(refundRequestedAt)
		p.ExpiresAt = formatRFC3339(expiresAt)
		p.CreatedAt = formatRFC3339(createdAt)
		p.UpdatedAt = formatRFC3339(updatedAt)
		res = append(res, p)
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
