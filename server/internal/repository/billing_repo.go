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
	ID               string  `json:"id"`
	SchoolID         string  `json:"schoolId"`
	OrderNo          string  `json:"orderNo"`
	PlanCode         string  `json:"planCode"`
	PlanName         string  `json:"planName"`
	BillingCycle     string  `json:"billingCycle"` // "monthly" | "annual"
	SeatCount        int     `json:"seatCount"`
	DailyTokenLimit  int64   `json:"dailyTokenLimit"`
	UnitPriceCents   int     `json:"unitPriceCents"`
	SubtotalCents    int     `json:"subtotalCents"`
	DiscountCents    int     `json:"discountCents"`
	TotalCents       int     `json:"totalCents"`
	Currency         string  `json:"currency"`
	PaymentMethod    string  `json:"paymentMethod"` // "online" | "corporate_po"
	PaymentProvider  string  `json:"paymentProvider"`
	ProviderTradeNo  string  `json:"providerTradeNo,omitempty"`
	Status           string  `json:"status"` // "pending_payment" | "quote_issued" | "proof_submitted" | "paid" | "cancelled" | "refunded"
	QuoteNo          string  `json:"quoteNo,omitempty"`
	PaymentProofRef  string  `json:"paymentProofRef,omitempty"`
	PaymentProofNote string  `json:"paymentProofNote,omitempty"`
	BuyerUserID      *string `json:"buyerUserId,omitempty"`
	BuyerName        string  `json:"buyerName,omitempty"`
	ConfirmedBy      *string `json:"confirmedBy,omitempty"`
	PaidAt           *string `json:"paidAt,omitempty"`
	PeriodStart      *string `json:"periodStart,omitempty"`
	PeriodEnd        *string `json:"periodEnd,omitempty"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

type CreateBillingOrderInput struct {
	SchoolID        string
	OrderNo         string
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
	PaymentMethod   string
	PaymentProvider string
	Status          string
	QuoteNo         string
	BuyerUserID     string
	BuyerName       string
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
	Status          string  `json:"status"` // "pending" | "active" | "exhausted" | "expired" | "refunded"
	PaidAt          *string `json:"paidAt,omitempty"`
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
	Status          string
	PaidAt          *time.Time
	ExpiresAt       time.Time
}

// BillingStore 抽象校园账单订单、发票抬头、凭证及家庭 AI 加量包的持久化接口。
type BillingStore interface {
	CreateBillingOrder(ctx context.Context, in CreateBillingOrderInput) (*SchoolBillingOrder, error)
	GetBillingOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingOrder, error)
	GetBillingOrderByNo(ctx context.Context, orderNo string) (*SchoolBillingOrder, error)
	ListSchoolBillingOrders(ctx context.Context, schoolID string, limit int) ([]SchoolBillingOrder, error)
	SubmitOrderPaymentProof(ctx context.Context, schoolID, orderID, proofRef, proofNote string) (*SchoolBillingOrder, error)
	CompleteBillingOrderAndApplyPlan(ctx context.Context, in CompleteBillingOrderInput) (*CompleteBillingOrderResult, error)

	GetSchoolInvoiceProfile(ctx context.Context, schoolID string) (*SchoolInvoiceProfile, error)
	UpsertSchoolInvoiceProfile(ctx context.Context, in UpsertSchoolInvoiceProfileInput) (*SchoolInvoiceProfile, error)

	CreateBillingVoucher(ctx context.Context, in CreateBillingVoucherInput) (*SchoolBillingVoucher, error)
	GetLatestBillingVoucherByOrder(ctx context.Context, schoolID, orderID string) (*SchoolBillingVoucher, error)
	ListSchoolBillingVouchers(ctx context.Context, schoolID string, limit int) ([]SchoolBillingVoucher, error)

	CreateFamilyAIPack(ctx context.Context, in CreateFamilyAIPackInput) (*FamilyAIPack, error)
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
	daily_token_limit, unit_price_cents, subtotal_cents, discount_cents, total_cents,
	currency, payment_method, payment_provider, provider_trade_no, status,
	quote_no, payment_proof_ref, payment_proof_note, buyer_user_id, buyer_name,
	confirmed_by, paid_at, period_start, period_end, created_at, updated_at
`

func scanBillingOrder(row pgx.Row) (*SchoolBillingOrder, error) {
	var o SchoolBillingOrder
	var paidAt, periodStart, periodEnd *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&o.ID, &o.SchoolID, &o.OrderNo, &o.PlanCode, &o.PlanName, &o.BillingCycle, &o.SeatCount,
		&o.DailyTokenLimit, &o.UnitPriceCents, &o.SubtotalCents, &o.DiscountCents, &o.TotalCents,
		&o.Currency, &o.PaymentMethod, &o.PaymentProvider, &o.ProviderTradeNo, &o.Status,
		&o.QuoteNo, &o.PaymentProofRef, &o.PaymentProofNote, &o.BuyerUserID, &o.BuyerName,
		&o.ConfirmedBy, &paidAt, &periodStart, &periodEnd, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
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
	o.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	o.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return &o, nil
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
	o, err := scanBillingOrder(r.pool.QueryRow(ctx,
		`INSERT INTO school_billing_orders (
			id, school_id, order_no, plan_code, plan_name, billing_cycle, seat_count,
			daily_token_limit, unit_price_cents, subtotal_cents, discount_cents, total_cents,
			currency, payment_method, payment_provider, status, quote_no,
			buyer_user_id, buyer_name, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12,
			$13, $14, $15, $16, $17,
			$18, $19, NOW(), NOW()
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
		in.TotalCents,
		strings.TrimSpace(in.Currency),
		strings.TrimSpace(in.PaymentMethod),
		strings.TrimSpace(in.PaymentProvider),
		strings.TrimSpace(in.Status),
		strings.TrimSpace(in.QuoteNo),
		buyerID,
		strings.TrimSpace(in.BuyerName),
	))
	if err != nil {
		return nil, apierror.Internal("创建校园账单订单失败")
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
		return nil, apierror.Conflict("ORDER_ALREADY_COMPLETED", "该订单不存在或已完成支付/已取消")
	}
	if err != nil {
		return nil, apierror.Internal("更新账单支付状态失败")
	}

	var plan SchoolPlan
	var trialEndsAt, pStart, pEnd *time.Time
	var pCreatedAt, pUpdatedAt time.Time
	err = tx.QueryRow(ctx,
		`INSERT INTO school_plans (
			school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
			trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
			unit_price_cents, currency, updated_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, NULL, 'active', $6, $7, $8, $9, $10, $11, NOW(), NOW())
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
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()
		RETURNING school_id, plan_code, plan_name, max_seats, default_daily_token_limit,
		          trial_ends_at, status, billing_cycle, current_period_start, current_period_end,
		          unit_price_cents, currency, updated_by, created_at, updated_at`,
		sid, order.PlanCode, order.PlanName, order.SeatCount, order.DailyTokenLimit,
		order.BillingCycle, in.PeriodStart.UTC(), in.PeriodEnd.UTC(),
		order.UnitPriceCents, order.Currency, confirmedBy,
	).Scan(
		&plan.SchoolID, &plan.PlanCode, &plan.PlanName, &plan.MaxSeats, &plan.DefaultDailyTokenLimit,
		&trialEndsAt, &plan.Status, &plan.BillingCycle, &pStart, &pEnd,
		&plan.UnitPriceCents, &plan.Currency, &plan.UpdatedBy, &pCreatedAt, &pUpdatedAt,
	)
	if err != nil {
		return nil, apierror.Internal("事务内同步学校套餐失败")
	}
	if trialEndsAt != nil {
		ts := trialEndsAt.UTC().Format(time.RFC3339)
		plan.TrialEndsAt = &ts
	}
	if pStart != nil {
		ts := pStart.UTC().Format(time.RFC3339)
		plan.CurrentPeriodStart = &ts
	}
	if pEnd != nil {
		ts := pEnd.UTC().Format(time.RFC3339)
		plan.CurrentPeriodEnd = &ts
	}
	plan.CreatedAt = pCreatedAt.UTC().Format(time.RFC3339)
	plan.UpdatedAt = pUpdatedAt.UTC().Format(time.RFC3339)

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
		Plan:    &plan,
		Voucher: voucher,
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
	status, paid_at, expires_at, created_at, updated_at
`

func scanFamilyAIPack(row pgx.Row) (*FamilyAIPack, error) {
	var p FamilyAIPack
	var paidAt *time.Time
	var expiresAt, createdAt, updatedAt time.Time
	err := row.Scan(
		&p.ID, &p.SchoolID, &p.ParentUserID, &p.StudentUserID, &p.OrderNo, &p.PackCode, &p.PackName,
		&p.TotalTokens, &p.UsedTokens, &p.PriceCents, &p.Currency, &p.PaymentProvider, &p.ProviderTradeNo,
		&p.Status, &paidAt, &expiresAt, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	p.RemainingTokens = max(p.TotalTokens-p.UsedTokens, 0)
	if paidAt != nil {
		ts := paidAt.UTC().Format(time.RFC3339)
		p.PaidAt = &ts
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
			status, paid_at, expires_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, 0, $9, $10, $11, $12,
			$13, $14, $15, NOW(), NOW()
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
		strings.TrimSpace(in.Status),
		in.PaidAt,
		in.ExpiresAt.UTC(),
	))
	if err != nil {
		return nil, apierror.Internal("创建家庭 AI 加量包失败")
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
