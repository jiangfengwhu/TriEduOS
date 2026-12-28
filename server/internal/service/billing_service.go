package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// ==================== 透明定价目录（学校套餐 & 家庭 AI 加量包） ====================

type SchoolPlanPricingTier struct {
	PlanCode                   string   `json:"planCode"`
	PlanName                   string   `json:"planName"`
	Tagline                    string   `json:"tagline"`
	MonthlyPricePerSeatCents   int      `json:"monthlyPricePerSeatCents"`
	AnnualPricePerSeatCents    int      `json:"annualPricePerSeatCents"` // 折合每月单价（分），年付享 8 折
	MinSeats                   int      `json:"minSeats"`
	DefaultSeats               int      `json:"defaultSeats"`
	MaxAllowedSeats            int      `json:"maxAllowedSeats"`
	IncludedDailyTokensPerSeat int64    `json:"includedDailyTokensPerSeat"`
	DefaultDailyTokenLimit     int64    `json:"defaultDailyTokenLimit"`
	Currency                   string   `json:"currency"`
	RequiresCheckout           bool     `json:"requiresCheckout"`
	Recommended                bool     `json:"recommended,omitempty"`
	Features                   []string `json:"features"`
}

type FamilyAIPackOffer struct {
	PackCode     string   `json:"packCode"`
	PackName     string   `json:"packName"`
	Description  string   `json:"description"`
	TotalTokens  int64    `json:"totalTokens"`
	PriceCents   int      `json:"priceCents"`
	Currency     string   `json:"currency"`
	ValidDays    int      `json:"validDays"`
	Recommended  bool     `json:"recommended,omitempty"`
	Highlights   []string `json:"highlights"`
}

func DefaultSchoolPricingCatalog() []SchoolPlanPricingTier {
	return []SchoolPlanPricingTier{
		{
			PlanCode:                   "free",
			PlanName:                   "校园免费版",
			Tagline:                    "适合小规模社团与体验班级",
			MonthlyPricePerSeatCents:   0,
			AnnualPricePerSeatCents:    0,
			MinSeats:                   1,
			DefaultSeats:               60,
			MaxAllowedSeats:            60,
			IncludedDailyTokensPerSeat: 2500,
			DefaultDailyTokenLimit:     150000,
			Currency:                   "CNY",
			RequiresCheckout:           false,
			Features: []string{
				"最多 60 个活跃师生席位",
				"每日 150,000 平台 AI Tokens",
				"基础班级作业与家校沟通",
				"支持随时升级至标准版或旗舰版",
			},
		},
		{
			PlanCode:                   "trial",
			PlanName:                   "校园试用版",
			Tagline:                    "全功能校园 30 天评估体验",
			MonthlyPricePerSeatCents:   0,
			AnnualPricePerSeatCents:    0,
			MinSeats:                   1,
			DefaultSeats:               200,
			MaxAllowedSeats:            200,
			IncludedDailyTokensPerSeat: 2500,
			DefaultDailyTokenLimit:     500000,
			Currency:                   "CNY",
			RequiresCheckout:           false,
			Features: []string{
				"最多 200 个活跃师生席位",
				"每日 500,000 平台 AI Tokens",
				"完整 AI 助教、苏格拉底辅导与批改",
				"试用期截止后存量师生可继续登录教学",
			},
		},
		{
			PlanCode:                   "campus_standard",
			PlanName:                   "智慧校园标准版",
			Tagline:                    "面向中小学年级的稳定教学主力方案",
			MonthlyPricePerSeatCents:   1200, // ¥12/席位/月
			AnnualPricePerSeatCents:    960,  // ¥9.6/席位/月（年付 8 折）
			MinSeats:                   100,
			DefaultSeats:               600,
			MaxAllowedSeats:            5000,
			IncludedDailyTokensPerSeat: 2500,
			DefaultDailyTokenLimit:     1500000,
			Currency:                   "CNY",
			RequiresCheckout:           true,
			Recommended:                true,
			Features: []string{
				"按席位弹性扩容（100 ~ 5,000 席位）",
				"高配每日 AI 额度 + 角色分级限流",
				"支持自助在线支付与对公采购单",
				"自动开具电子收据与增值税发票凭证",
			},
		},
		{
			PlanCode:                   "campus_pro",
			PlanName:                   "智慧校园旗舰版",
			Tagline:                    "全校级多校区与高并发 AI 教学保障",
			MonthlyPricePerSeatCents:   2400, // ¥24/席位/月
			AnnualPricePerSeatCents:    1920, // ¥19.2/席位/月（年付 8 折）
			MinSeats:                   300,
			DefaultSeats:               2000,
			MaxAllowedSeats:            50000,
			IncludedDailyTokensPerSeat: 3000,
			DefaultDailyTokenLimit:     5000000,
			Currency:                   "CNY",
			RequiresCheckout:           true,
			Features: []string{
				"全校级弹性席位（300 ~ 50,000 席位）",
				"专属高并发配额与安全审计日志",
				"支持校级 BYOK 加密密钥与专属 SLA",
				"对公财务专票、季度对账单与专属顾问",
			},
		},
	}
}

func DefaultFamilyAIPackCatalog() []FamilyAIPackOffer {
	return []FamilyAIPackOffer{
		{
			PackCode:    "family_boost_200k",
			PackName:    "家庭学习轻量加量包",
			Description: "适合晚间作业答疑与考前冲刺临时补充额度",
			TotalTokens: 200000,
			PriceCents:  990, // ¥9.90
			Currency:    "CNY",
			ValidDays:   30,
			Highlights: []string{
				"200,000 专属家庭 AI Tokens（30 天有效）",
				"家长与绑定孩子共享，即时恢复对话",
				"支持随时在账单记录中查看电子收据",
			},
		},
		{
			PackCode:    "family_boost_600k",
			PackName:    "家庭学习月度安心包",
			Description: "高频作业辅导、错题精讲与周报生成首选",
			TotalTokens: 600000,
			PriceCents:  2490, // ¥24.90
			Currency:    "CNY",
			ValidDays:   30,
			Recommended: true,
			Highlights: []string{
				"600,000 专属家庭 AI Tokens（30 天有效）",
				"单价立省 16%，覆盖整个月度学习周期",
				"仅限家长账号购买，保障未成年人支付合规",
			},
		},
		{
			PackCode:    "family_term_2m",
			PackName:    "家庭学期畅学包",
			Description: "整学期无忧陪伴，覆盖期中期末全周期",
			TotalTokens: 2000000,
			PriceCents:  6990, // ¥69.90
			Currency:    "CNY",
			ValidDays:   180,
			Highlights: []string{
				"2,000,000 专属家庭 AI Tokens（180 天有效）",
				"自动关联绑定子女账号，跨设备同步生效",
				"提供完整消费收据与用量明细",
			},
		},
	}
}

func findPricingTier(planCode string) (SchoolPlanPricingTier, bool) {
	code := strings.TrimSpace(planCode)
	for _, t := range DefaultSchoolPricingCatalog() {
		if t.PlanCode == code {
			return t, true
		}
	}
	return SchoolPlanPricingTier{}, false
}

func findFamilyPackOffer(packCode string) (FamilyAIPackOffer, bool) {
	code := strings.TrimSpace(packCode)
	for _, o := range DefaultFamilyAIPackCatalog() {
		if o.PackCode == code {
			return o, true
		}
	}
	return FamilyAIPackOffer{}, false
}

// ==================== 可插拔支付适配器接口与 HMAC 签名网关 ====================

type PaymentCheckoutSession struct {
	Provider        string `json:"provider"`
	ProviderTradeNo string `json:"providerTradeNo"`
	CheckoutURL     string `json:"checkoutUrl,omitempty"`
	Signature       string `json:"signature,omitempty"`
}

// PaymentGateway 抽象可插拔支付通道（默认内置 HMAC 签名适配器，可替换为微信/支付宝/Stripe）。
type PaymentGateway interface {
	ProviderName() string
	CreateCheckout(ctx context.Context, orderNo string, amountCents int, currency, subject string) (*PaymentCheckoutSession, error)
	VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool
	SignWebhook(orderNo, tradeNo string, amountCents int) string
}

type MockSignedPaymentGateway struct {
	provider string
	secret   string
}

func NewMockSignedPaymentGateway(secret string) *MockSignedPaymentGateway {
	sec := strings.TrimSpace(secret)
	if sec == "" {
		sec = "trieduos-billing-webhook-dev-secret"
	}
	return &MockSignedPaymentGateway{
		provider: "mock_gateway",
		secret:   sec,
	}
}

func (g *MockSignedPaymentGateway) ProviderName() string {
	return g.provider
}

func (g *MockSignedPaymentGateway) SignWebhook(orderNo, tradeNo string, amountCents int) string {
	mac := hmac.New(sha256.New, []byte(g.secret))
	_, _ = fmt.Fprintf(mac, "%s|%s|%d", strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
	return hex.EncodeToString(mac.Sum(nil))
}

func (g *MockSignedPaymentGateway) VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool {
	expected := g.SignWebhook(orderNo, tradeNo, amountCents)
	return hmac.Equal([]byte(expected), []byte(strings.TrimSpace(signature)))
}

func (g *MockSignedPaymentGateway) CreateCheckout(_ context.Context, orderNo string, amountCents int, _, _ string) (*PaymentCheckoutSession, error) {
	tradeNo := "trd_" + ai.RandomHex(6)
	return &PaymentCheckoutSession{
		Provider:        g.provider,
		ProviderTradeNo: tradeNo,
		Signature:       g.SignWebhook(orderNo, tradeNo, amountCents),
	}, nil
}

// ==================== BillingService 业务请求/响应模型 ====================

type CreateSchoolCheckoutInput struct {
	SchoolID      string `json:"schoolId,omitempty"`
	PlanCode      string `json:"planCode"`
	BillingCycle  string `json:"billingCycle"` // "monthly" | "annual"
	SeatCount     int    `json:"seatCount"`
	AutoComplete  *bool  `json:"autoComplete,omitempty"`
}

type SchoolCheckoutResponse struct {
	Order   *repository.SchoolBillingOrder   `json:"order"`
	Plan    *repository.SchoolPlan           `json:"plan,omitempty"`
	Voucher *repository.SchoolBillingVoucher `json:"voucher,omitempty"`
	Session *PaymentCheckoutSession          `json:"session,omitempty"`
}

type CreateCorporatePOInput struct {
	SchoolID     string `json:"schoolId,omitempty"`
	PlanCode     string `json:"planCode"`
	BillingCycle string `json:"billingCycle"` // "monthly" | "annual"
	SeatCount    int    `json:"seatCount"`
}

type SubmitCorporateProofInput struct {
	SchoolID  string `json:"schoolId,omitempty"`
	ProofRef  string `json:"proofRef"`
	ProofNote string `json:"proofNote,omitempty"`
}

type ConfirmBillingOrderInput struct {
	SchoolID        string `json:"schoolId,omitempty"`
	ProviderTradeNo string `json:"providerTradeNo,omitempty"`
}

type PaymentWebhookInput struct {
	OrderNo         string `json:"orderNo"`
	ProviderTradeNo string `json:"providerTradeNo"`
	AmountCents     int    `json:"amountCents"`
	Signature       string `json:"signature"`
}

type UpsertInvoiceProfileRequest struct {
	SchoolID       string `json:"schoolId,omitempty"`
	Title          string `json:"title"`
	TaxID          string `json:"taxId"`
	InvoiceType    string `json:"invoiceType"`
	BankName       string `json:"bankName,omitempty"`
	BankAccount    string `json:"bankAccount,omitempty"`
	AddressPhone   string `json:"addressPhone,omitempty"`
	RecipientEmail string `json:"recipientEmail,omitempty"`
}

type PurchaseFamilyPackInput struct {
	PackCode  string `json:"packCode"`
	StudentID string `json:"studentId,omitempty"`
}

type NotifyParentFamilyPackInput struct {
	Message string `json:"message,omitempty"`
}

type NotifyParentFamilyPackResponse struct {
	NotifiedCount int    `json:"notifiedCount"`
	Message       string `json:"message"`
}

// BillingService 负责校园双轨结账、发票凭证中心、安全审计及家庭 AI 加量包闭环。
type BillingService struct {
	store           repository.BillingStore
	gateway         PaymentGateway
	auditSvc        *AuditService
	onQuotaChanged  func(schoolID string)
	now             func() time.Time
}

func NewBillingService(store repository.BillingStore, gateway PaymentGateway) *BillingService {
	if gateway == nil {
		gateway = NewMockSignedPaymentGateway("")
	}
	return &BillingService{
		store:   store,
		gateway: gateway,
		now:     func() time.Time { return time.Now().UTC() },
	}
}

func (s *BillingService) SetAuditService(auditSvc *AuditService) {
	if s != nil {
		s.auditSvc = auditSvc
	}
}

func (s *BillingService) SetQuotaChangedCallback(fn func(schoolID string)) {
	if s != nil {
		s.onQuotaChanged = fn
	}
}

func (s *BillingService) SetClock(fn func() time.Time) {
	if s != nil && fn != nil {
		s.now = fn
	}
}

func (s *BillingService) Gateway() PaymentGateway {
	if s == nil {
		return nil
	}
	return s.gateway
}

func calculateSchoolOrderPricing(tier SchoolPlanPricingTier, billingCycle string, seatCount int) (cycle string, unitPrice, subtotal, discount, total int, dailyLimit int64, err error) {
	if !tier.RequiresCheckout {
		return "", 0, 0, 0, 0, 0, apierror.BadRequest("PLAN_NOT_PURCHASABLE", "免费版或试用版无需发起付费结账")
	}
	if seatCount < tier.MinSeats || seatCount > tier.MaxAllowedSeats {
		return "", 0, 0, 0, 0, 0, apierror.BadRequest(
			"INVALID_SEAT_COUNT",
			fmt.Sprintf("%s 席位数需在 %d 至 %d 之间", tier.PlanName, tier.MinSeats, tier.MaxAllowedSeats),
		)
	}
	cycle = strings.TrimSpace(billingCycle)
	if cycle != "annual" {
		cycle = "monthly"
	}
	if cycle == "annual" {
		unitPrice = tier.AnnualPricePerSeatCents
		subtotal = tier.MonthlyPricePerSeatCents * seatCount * 12
		total = tier.AnnualPricePerSeatCents * seatCount * 12
		discount = max(subtotal-total, 0)
	} else {
		unitPrice = tier.MonthlyPricePerSeatCents
		subtotal = tier.MonthlyPricePerSeatCents * seatCount
		total = subtotal
		discount = 0
	}
	dailyLimit = max(tier.DefaultDailyTokenLimit, int64(seatCount)*tier.IncludedDailyTokensPerSeat)
	return cycle, unitPrice, subtotal, discount, total, dailyLimit, nil
}

func (s *BillingService) CreateOnlineCheckoutOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	req CreateSchoolCheckoutInput,
) (*SchoolCheckoutResponse, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	tier, ok := findPricingTier(req.PlanCode)
	if !ok {
		return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持的学校套餐档位")
	}
	cycle, unitPrice, subtotal, discount, total, dailyLimit, err := calculateSchoolOrderPricing(tier, req.BillingCycle, req.SeatCount)
	if err != nil {
		return nil, err
	}

	orderNo := fmt.Sprintf("ORD-%s-%s", s.now().UTC().Format("20060102"), strings.ToUpper(ai.RandomHex(4)))
	order, err := s.store.CreateBillingOrder(ctx, repository.CreateBillingOrderInput{
		SchoolID:        schoolID,
		OrderNo:         orderNo,
		PlanCode:        tier.PlanCode,
		PlanName:        tier.PlanName,
		BillingCycle:    cycle,
		SeatCount:       req.SeatCount,
		DailyTokenLimit: dailyLimit,
		UnitPriceCents:  unitPrice,
		SubtotalCents:   subtotal,
		DiscountCents:   discount,
		TotalCents:      total,
		Currency:        tier.Currency,
		PaymentMethod:   "online",
		PaymentProvider: s.gateway.ProviderName(),
		Status:          "pending_payment",
		BuyerUserID:     admin.ID,
		BuyerName:       admin.DisplayName,
	})
	if err != nil {
		return nil, err
	}

	session, err := s.gateway.CreateCheckout(ctx, order.OrderNo, order.TotalCents, order.Currency, tier.PlanName)
	if err != nil {
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付通道初始化失败，请稍后重试")
	}

	// 支持自助结账一键完成（默认不自动完成，除非前端明确在测试/沙盒支付弹窗点击立即支付确认）
	if req.AutoComplete != nil && *req.AutoComplete {
		completed, err := s.completeOrder(ctx, schoolID, order.ID, session.ProviderTradeNo, admin.ID, admin.Role, "billing.online_checkout_paid")
		if err != nil {
			return nil, err
		}
		return &SchoolCheckoutResponse{
			Order:   completed.Order,
			Plan:    completed.Plan,
			Voucher: completed.Voucher,
			Session: session,
		}, nil
	}

	return &SchoolCheckoutResponse{
		Order:   order,
		Session: session,
	}, nil
}

func (s *BillingService) CompleteOnlineOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	orderID string,
	req ConfirmBillingOrderInput,
) (*repository.CompleteBillingOrderResult, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	order, err := s.store.GetBillingOrder(ctx, schoolID, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if order.PaymentMethod != "online" {
		return nil, apierror.Conflict("INVALID_PAYMENT_METHOD", "对公采购单请通过凭证审核确认流程完成")
	}
	tradeNo := strings.TrimSpace(req.ProviderTradeNo)
	if tradeNo == "" {
		tradeNo = "trd_" + ai.RandomHex(6)
	}
	return s.completeOrder(ctx, schoolID, order.ID, tradeNo, admin.ID, admin.Role, "billing.online_order_paid")
}

// HandlePaymentWebhook 校验支付通道 HMAC 签名与金额一致性后原子激活学校套餐。
func (s *BillingService) HandlePaymentWebhook(
	ctx context.Context,
	provider string,
	in PaymentWebhookInput,
) (*repository.CompleteBillingOrderResult, error) {
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("支付回调服务未就绪")
	}
	if strings.TrimSpace(provider) != "" && strings.TrimSpace(provider) != s.gateway.ProviderName() {
		return nil, apierror.BadRequest("INVALID_PROVIDER", "不支持的支付通道")
	}
	if !s.gateway.VerifyWebhookSignature(in.OrderNo, in.ProviderTradeNo, in.AmountCents, in.Signature) {
		return nil, apierror.Forbidden("INVALID_WEBHOOK_SIGNATURE", "支付回调签名验证失败")
	}
	order, err := s.store.GetBillingOrderByNo(ctx, in.OrderNo)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "回调对应的订单不存在")
	}
	if order.TotalCents != in.AmountCents {
		return nil, apierror.Conflict("AMOUNT_MISMATCH", "支付金额与订单金额不一致")
	}
	return s.completeOrder(ctx, order.SchoolID, order.ID, in.ProviderTradeNo, "payment_webhook", "system", "billing.webhook_paid")
}

func (s *BillingService) CreateCorporatePOOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	req CreateCorporatePOInput,
) (*SchoolCheckoutResponse, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	tier, ok := findPricingTier(req.PlanCode)
	if !ok {
		return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持的学校套餐档位")
	}
	cycle, unitPrice, subtotal, discount, total, dailyLimit, err := calculateSchoolOrderPricing(tier, req.BillingCycle, req.SeatCount)
	if err != nil {
		return nil, err
	}

	nowStr := s.now().UTC().Format("20060102")
	orderNo := fmt.Sprintf("PO-%s-%s", nowStr, strings.ToUpper(ai.RandomHex(4)))
	quoteNo := fmt.Sprintf("QT-%s-%s", nowStr, strings.ToUpper(ai.RandomHex(4)))

	order, err := s.store.CreateBillingOrder(ctx, repository.CreateBillingOrderInput{
		SchoolID:        schoolID,
		OrderNo:         orderNo,
		PlanCode:        tier.PlanCode,
		PlanName:        tier.PlanName,
		BillingCycle:    cycle,
		SeatCount:       req.SeatCount,
		DailyTokenLimit: dailyLimit,
		UnitPriceCents:  unitPrice,
		SubtotalCents:   subtotal,
		DiscountCents:   discount,
		TotalCents:      total,
		Currency:        tier.Currency,
		PaymentMethod:   "corporate_po",
		PaymentProvider: "bank_transfer",
		Status:          "quote_issued",
		QuoteNo:         quoteNo,
		BuyerUserID:     admin.ID,
		BuyerName:       admin.DisplayName,
	})
	if err != nil {
		return nil, err
	}

	var invTitle, invTaxID string
	if profile, pErr := s.store.GetSchoolInvoiceProfile(ctx, schoolID); pErr == nil && profile != nil {
		invTitle = profile.Title
		invTaxID = profile.TaxID
	}
	quoteVoucher, _ := s.store.CreateBillingVoucher(ctx, repository.CreateBillingVoucherInput{
		SchoolID:     schoolID,
		OrderID:      order.ID,
		VoucherNo:    quoteNo,
		VoucherType:  "quote",
		InvoiceTitle: invTitle,
		TaxID:        invTaxID,
		AmountCents:  order.TotalCents,
		Currency:     order.Currency,
		Payload: map[string]any{
			"orderNo":       order.OrderNo,
			"quoteNo":       quoteNo,
			"planName":      order.PlanName,
			"billingCycle":  order.BillingCycle,
			"seatCount":     order.SeatCount,
			"paymentMethod": "corporate_po",
		},
	})

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.corporate_po_created",
			ResourceType: "school_billing_order",
			ResourceID:   order.ID,
			AfterSnapshot: map[string]any{
				"orderNo":      order.OrderNo,
				"quoteNo":      quoteNo,
				"planCode":     order.PlanCode,
				"seatCount":    order.SeatCount,
				"totalCents":   order.TotalCents,
				"billingCycle": order.BillingCycle,
			},
		})
	}

	return &SchoolCheckoutResponse{
		Order:   order,
		Voucher: quoteVoucher,
	}, nil
}

func (s *BillingService) SubmitCorporatePaymentProof(
	ctx context.Context,
	admin *auth.AuthUser,
	orderID string,
	req SubmitCorporateProofInput,
) (*repository.SchoolBillingOrder, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	proofRef := strings.TrimSpace(req.ProofRef)
	if proofRef == "" {
		return nil, apierror.BadRequest("INVALID_PROOF", "请填写银行回单号或付款凭证编号")
	}
	if len([]rune(proofRef)) > 160 {
		return nil, apierror.BadRequest("INVALID_PROOF", "付款凭证编号长度不能超过 160 个字符")
	}
	order, err := s.store.SubmitOrderPaymentProof(ctx, schoolID, orderID, proofRef, strings.TrimSpace(req.ProofNote))
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.corporate_proof_submitted",
			ResourceType: "school_billing_order",
			ResourceID:   order.ID,
			AfterSnapshot: map[string]any{
				"orderNo":         order.OrderNo,
				"paymentProofRef": order.PaymentProofRef,
				"status":          order.Status,
			},
		})
	}
	return order, nil
}

func (s *BillingService) ConfirmCorporateOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	orderID string,
	req ConfirmBillingOrderInput,
) (*repository.CompleteBillingOrderResult, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	order, err := s.store.GetBillingOrder(ctx, schoolID, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if order.PaymentMethod != "corporate_po" {
		return nil, apierror.Conflict("INVALID_PAYMENT_METHOD", "该订单不是对公采购单")
	}
	if order.Status != "proof_submitted" {
		return nil, apierror.Conflict("PROOF_REQUIRED", "请先上传对公付款回单凭证后再确认生效")
	}
	tradeNo := strings.TrimSpace(req.ProviderTradeNo)
	if tradeNo == "" {
		tradeNo = order.PaymentProofRef
	}
	return s.completeOrder(ctx, schoolID, order.ID, tradeNo, admin.ID, admin.Role, "billing.corporate_po_confirmed")
}

func (s *BillingService) completeOrder(
	ctx context.Context,
	schoolID, orderID, tradeNo, actorID, actorRole, auditAction string,
) (*repository.CompleteBillingOrderResult, error) {
	order, err := s.store.GetBillingOrder(ctx, schoolID, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}

	now := s.now().UTC()
	periodEnd := now.AddDate(0, 1, 0)
	if order.BillingCycle == "annual" {
		periodEnd = now.AddDate(1, 0, 0)
	}
	voucherNo := fmt.Sprintf("VCH-%s-%s", now.Format("20060102"), strings.ToUpper(ai.RandomHex(4)))

	res, err := s.store.CompleteBillingOrderAndApplyPlan(ctx, repository.CompleteBillingOrderInput{
		SchoolID:        schoolID,
		OrderID:         orderID,
		ProviderTradeNo: tradeNo,
		ConfirmedBy:     actorID,
		PaidAt:          now,
		PeriodStart:     now,
		PeriodEnd:       periodEnd,
		VoucherNo:       voucherNo,
	})
	if err != nil {
		return nil, err
	}

	if s.onQuotaChanged != nil {
		s.onQuotaChanged(schoolID)
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      actorID,
			ActorRole:    actorRole,
			Action:       auditAction,
			ResourceType: "school_plan",
			ResourceID:   schoolID,
			AfterSnapshot: map[string]any{
				"orderId":        res.Order.ID,
				"orderNo":        res.Order.OrderNo,
				"planCode":       res.Plan.PlanCode,
				"maxSeats":       res.Plan.MaxSeats,
				"billingCycle":   res.Plan.BillingCycle,
				"totalCents":     res.Order.TotalCents,
				"voucherNo":      res.Voucher.VoucherNo,
				"currentPeriodEnd": res.Plan.CurrentPeriodEnd,
			},
		})
	}
	return res, nil
}

func (s *BillingService) ListSchoolBillingOrders(ctx context.Context, admin *auth.AuthUser, requestedSchoolID string) ([]repository.SchoolBillingOrder, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return []repository.SchoolBillingOrder{}, nil
	}
	return s.store.ListSchoolBillingOrders(ctx, schoolID, 50)
}

func (s *BillingService) GetInvoiceProfile(ctx context.Context, admin *auth.AuthUser, requestedSchoolID string) (*repository.SchoolInvoiceProfile, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, nil
	}
	return s.store.GetSchoolInvoiceProfile(ctx, schoolID)
}

func (s *BillingService) UpsertInvoiceProfile(ctx context.Context, admin *auth.AuthUser, req UpsertInvoiceProfileRequest) (*repository.SchoolInvoiceProfile, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		return nil, apierror.BadRequest("INVALID_INVOICE_TITLE", "发票抬头名称不能为空")
	}
	if len([]rune(title)) > 120 {
		return nil, apierror.BadRequest("INVALID_INVOICE_TITLE", "发票抬头长度不能超过 120 个字符")
	}
	profile, err := s.store.UpsertSchoolInvoiceProfile(ctx, repository.UpsertSchoolInvoiceProfileInput{
		SchoolID:       schoolID,
		Title:          title,
		TaxID:          strings.TrimSpace(req.TaxID),
		InvoiceType:    strings.TrimSpace(req.InvoiceType),
		BankName:       strings.TrimSpace(req.BankName),
		BankAccount:    strings.TrimSpace(req.BankAccount),
		AddressPhone:   strings.TrimSpace(req.AddressPhone),
		RecipientEmail: strings.TrimSpace(req.RecipientEmail),
		UpdatedBy:      admin.ID,
	})
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.invoice_profile_upsert",
			ResourceType: "school_invoice_profile",
			ResourceID:   schoolID,
			AfterSnapshot: map[string]any{
				"title":       profile.Title,
				"taxId":       profile.TaxID,
				"invoiceType": profile.InvoiceType,
			},
		})
	}
	return profile, nil
}

func (s *BillingService) GetOrderVoucher(ctx context.Context, admin *auth.AuthUser, requestedSchoolID, orderID string) (*repository.SchoolBillingVoucher, *repository.SchoolBillingOrder, *repository.SchoolInvoiceProfile, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, nil, nil, err
	}
	if s == nil || s.store == nil {
		return nil, nil, nil, apierror.Internal("账单服务存储未就绪")
	}
	order, err := s.store.GetBillingOrder(ctx, schoolID, orderID)
	if err != nil {
		return nil, nil, nil, err
	}
	if order == nil {
		return nil, nil, nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	voucher, err := s.store.GetLatestBillingVoucherByOrder(ctx, schoolID, order.ID)
	if err != nil {
		return nil, nil, nil, err
	}
	profile, _ := s.store.GetSchoolInvoiceProfile(ctx, schoolID)
	return voucher, order, profile, nil
}

// ==================== 家庭 AI 加量包（严格 K-12 未成年人支付合规） ====================

// PurchaseFamilyAIPack 严格仅允许家长角色购买，并校验绑定学生归属同校。
func (s *BillingService) PurchaseFamilyAIPack(
	ctx context.Context,
	user *auth.AuthUser,
	req PurchaseFamilyPackInput,
) (*repository.FamilyAIPack, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再购买家庭 AI 加量包")
	}
	if strings.TrimSpace(user.Role) != "parent" {
		return nil, apierror.Forbidden("MINOR_PAYMENT_FORBIDDEN", "依据 K-12 未成年人支付保护规范，仅限家长账号购买家庭 AI 加量包")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "当前家长账号未绑定学校")
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("家庭加量包存储未就绪")
	}

	offer, ok := findFamilyPackOffer(req.PackCode)
	if !ok {
		return nil, apierror.BadRequest("INVALID_PACK_CODE", "不支持的家庭 AI 加量包档位")
	}

	var studentIDPtr *string
	if sid := strings.TrimSpace(req.StudentID); sid != "" {
		linked, err := s.store.IsParentLinkedToStudentInSchool(ctx, schoolID, user.ID, sid)
		if err != nil {
			return nil, err
		}
		if !linked {
			return nil, apierror.Forbidden("STUDENT_NOT_LINKED", "仅可为同校已绑定的子女账号开通家庭 AI 加量包")
		}
		studentIDPtr = &sid
	}

	now := s.now().UTC()
	orderNo := fmt.Sprintf("FAM-%s-%s", now.Format("20060102"), strings.ToUpper(ai.RandomHex(4)))
	session, err := s.gateway.CreateCheckout(ctx, orderNo, offer.PriceCents, offer.Currency, offer.PackName)
	if err != nil {
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付通道暂不可用，请稍后重试")
	}

	expiresAt := now.AddDate(0, 0, offer.ValidDays)
	pack, err := s.store.CreateFamilyAIPack(ctx, repository.CreateFamilyAIPackInput{
		SchoolID:        schoolID,
		ParentUserID:    user.ID,
		StudentUserID:   studentIDPtr,
		OrderNo:         orderNo,
		PackCode:        offer.PackCode,
		PackName:        offer.PackName,
		TotalTokens:     offer.TotalTokens,
		PriceCents:      offer.PriceCents,
		Currency:        offer.Currency,
		PaymentProvider: session.Provider,
		ProviderTradeNo: session.ProviderTradeNo,
		Status:          "active",
		PaidAt:          &now,
		ExpiresAt:       expiresAt,
	})
	if err != nil {
		return nil, err
	}

	if s.onQuotaChanged != nil {
		s.onQuotaChanged(schoolID)
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "billing.family_ai_pack_purchased",
			ResourceType: "family_ai_pack",
			ResourceID:   pack.ID,
			AfterSnapshot: map[string]any{
				"orderNo":       pack.OrderNo,
				"packCode":      pack.PackCode,
				"totalTokens":   pack.TotalTokens,
				"priceCents":    pack.PriceCents,
				"studentUserId": pack.StudentUserID,
			},
		})
	}
	return pack, nil
}

func (s *BillingService) ListMyFamilyAIPacks(ctx context.Context, user *auth.AuthUser) ([]repository.FamilyAIPack, error) {
	if user == nil || strings.TrimSpace(user.Role) != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅家长账号可查看家庭 AI 加量包消费记录与收据")
	}
	if s == nil || s.store == nil {
		return []repository.FamilyAIPack{}, nil
	}
	return s.store.ListParentFamilyAIPacks(ctx, user.SchoolID, user.ID, 50)
}

func (s *BillingService) GetUserActiveFamilyPackSummary(ctx context.Context, schoolID, userID, role string, now time.Time) (int64, int, error) {
	if s == nil || s.store == nil {
		return 0, 0, nil
	}
	return s.store.GetUserActiveFamilyPackSummary(ctx, schoolID, userID, role, now)
}

// NotifyParentForFamilyPack 供学生角色在额度耗尽时合规通知绑定家长，严禁拉起学生支付。
func (s *BillingService) NotifyParentForFamilyPack(
	ctx context.Context,
	student *auth.AuthUser,
	req NotifyParentFamilyPackInput,
) (*NotifyParentFamilyPackResponse, error) {
	if student == nil || strings.TrimSpace(student.Role) != "student" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅学生账号可向家长发送家庭加量包开通提醒")
	}
	schoolID := strings.TrimSpace(student.SchoolID)
	if schoolID == "" || s == nil || s.store == nil {
		return &NotifyParentFamilyPackResponse{
			NotifiedCount: 0,
			Message:       "暂未检测到已绑定的家长账号，请联系家长在家长端绑定后开通家庭 AI 加量包。",
		}, nil
	}

	parentIDs, err := s.store.ListStudentLinkedParentIDs(ctx, schoolID, student.ID)
	if err != nil {
		return nil, err
	}
	if len(parentIDs) == 0 {
		return &NotifyParentFamilyPackResponse{
			NotifiedCount: 0,
			Message:       "当前账号尚未绑定家长，您可以邀请家长绑定后在家长端开通家庭 AI 加量包。",
		}, nil
	}

	note := strings.TrimSpace(req.Message)
	if note == "" {
		note = fmt.Sprintf("%s 今日学校 AI 学习额度已用完，邀请您前往家长端按需开通家庭 AI 加量包以继续作业辅导。", student.DisplayName)
	}
	studentID := student.ID
	notifs := make([]repository.NotificationInput, 0, len(parentIDs))
	for _, pid := range parentIDs {
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         pid,
			Role:           "parent",
			Category:       "system",
			Severity:       "info",
			Title:          "孩子邀请您开通家庭 AI 加量包",
			Body:           note,
			TargetView:     "parent",
			ChildStudentID: &studentID,
		})
	}
	s.store.DispatchBillingNotifications(ctx, notifs)

	return &NotifyParentFamilyPackResponse{
		NotifiedCount: len(notifs),
		Message:       fmt.Sprintf("已向 %d 位绑定家长发送提醒，家长可在家长端为您开通家庭 AI 加量包。", len(notifs)),
	}, nil
}
