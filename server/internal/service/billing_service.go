package service

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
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

// ==================== BillingService 业务请求/响应模型 ====================

type SchoolOrderPreviewInput struct {
	SchoolID     string `json:"schoolId,omitempty"`
	PlanCode     string `json:"planCode"`
	BillingCycle string `json:"billingCycle"` // "monthly" | "annual"
	SeatCount    int    `json:"seatCount"`
}

type SchoolOrderPreview struct {
	PlanCode               string  `json:"planCode"`
	PlanName               string  `json:"planName"`
	BillingCycle           string  `json:"billingCycle"`
	SeatCount              int     `json:"seatCount"`
	DailyTokenLimit        int64   `json:"dailyTokenLimit"`
	UnitPriceCents         int     `json:"unitPriceCents"`
	SubtotalCents          int     `json:"subtotalCents"`
	DiscountCents          int     `json:"discountCents"`
	ProrationApplied       bool    `json:"prorationApplied"`
	ProrationMode          string  `json:"prorationMode"` // "none" | "same_cycle_prorate" | "cycle_switch_credit"
	ProrationCreditCents   int     `json:"prorationCreditCents"`
	ProrationRemainingDays int     `json:"prorationRemainingDays"`
	ProrationTotalDays     int     `json:"prorationTotalDays"`
	CurrentPlanCode        string  `json:"currentPlanCode,omitempty"`
	CurrentSeatCount       int     `json:"currentSeatCount,omitempty"`
	CurrentPeriodEnd       *string `json:"currentPeriodEnd,omitempty"`
	KeepPeriodEnd          bool    `json:"keepPeriodEnd"`
	EstimatedPeriodStart   string  `json:"estimatedPeriodStart"`
	EstimatedPeriodEnd     string  `json:"estimatedPeriodEnd"`
	TotalCents             int     `json:"totalCents"`
	Currency               string  `json:"currency"`
	IsDowngradeHint        bool    `json:"isDowngradeHint,omitempty"`
}

type SchedulePlanChangeRequest struct {
	SchoolID           string  `json:"schoolId,omitempty"`
	CancelAtPeriodEnd  bool    `json:"cancelAtPeriodEnd"`
	TargetPlanCode     *string `json:"targetPlanCode,omitempty"`
	TargetSeatLimit    *int    `json:"targetSeatLimit,omitempty"`
	TargetBillingCycle *string `json:"targetBillingCycle,omitempty"`
}

type CancelBillingOrderInput struct {
	SchoolID string `json:"schoolId,omitempty"`
	Reason   string `json:"reason,omitempty"`
}

type RefundBillingOrderRequest struct {
	SchoolID string `json:"schoolId,omitempty"`
	Reason   string `json:"reason,omitempty"`
}

type RefundFamilyPackRequest struct {
	Reason string `json:"reason,omitempty"`
}

type FamilyAIPackCheckoutResponse struct {
	Pack    *repository.FamilyAIPack `json:"pack"`
	Session *PaymentCheckoutSession  `json:"session,omitempty"`
}

type WebhookProcessResult struct {
	Order      *repository.SchoolBillingOrder   `json:"order,omitempty"`
	Plan       *repository.SchoolPlan           `json:"plan,omitempty"`
	Voucher    *repository.SchoolBillingVoucher `json:"voucher,omitempty"`
	FamilyPack *repository.FamilyAIPack         `json:"familyPack,omitempty"`
}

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
	SchoolID          string `json:"schoolId,omitempty"`
	ProviderTradeNo   string `json:"providerTradeNo,omitempty"`
	BankTransactionNo string `json:"bankTransactionNo,omitempty"`
	ReviewNote        string `json:"reviewNote,omitempty"`
}

type RejectCorporateProofInput struct {
	SchoolID string `json:"schoolId,omitempty"`
	Reason   string `json:"reason"`
}

type ListCorporatePOReviewFilter struct {
	SchoolID string
	Status   string
	Limit    int
}

type PaymentWebhookInput struct {
	OrderNo         string `json:"orderNo"`
	ProviderTradeNo string `json:"providerTradeNo"`
	AmountCents     int    `json:"amountCents"`
	Timestamp       string `json:"timestamp,omitempty"`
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

// BillingService 负责校园双轨结账、按日折算、订阅周期变更、退款闭环及家庭 AI 加量包。
type BillingService struct {
	store                        repository.BillingStore
	gateway                      PaymentGateway
	auditSvc                     *AuditService
	onQuotaChanged               func(schoolID string)
	now                          func() time.Time
	schoolRefundWindowDays       int
	familyPackRefundWindowDays   int
	refundPendingStaleAfter      time.Duration
	isProd                       bool
	allowSandboxCorporateConfirm bool
	platformFinanceEmails        map[string]struct{}
	platformFinanceUserIDs       map[string]struct{}

	errorRecorderMu sync.RWMutex
	errorRecorder   observability.ErrorRecorder

	loopMu     sync.Mutex
	loopCancel context.CancelFunc
	loopDone   chan struct{}
}

// SetErrorRecorder 注册后台结算协程异常观测记录器。
func (s *BillingService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.errorRecorderMu.Lock()
	s.errorRecorder = r
	s.errorRecorderMu.Unlock()
}

func (s *BillingService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.errorRecorderMu.RLock()
		rec := s.errorRecorder
		s.errorRecorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func NewBillingService(store repository.BillingStore, gateway PaymentGateway) *BillingService {
	if gateway == nil {
		gateway = NewMockSignedPaymentGateway("")
	}
	return &BillingService{
		store:                      store,
		gateway:                    gateway,
		now:                        func() time.Time { return time.Now().UTC() },
		schoolRefundWindowDays:     7,
		familyPackRefundWindowDays: 7,
		refundPendingStaleAfter:    2 * time.Minute,
	}
}

// SetRefundPendingStaleAfter 配置后台定时任务扫描超时 refund_pending 记录的阈值（默认 2 分钟）。
func (s *BillingService) SetRefundPendingStaleAfter(d time.Duration) {
	if s != nil && d >= 0 {
		s.refundPendingStaleAfter = d
	}
}

func (s *BillingService) SetRefundWindowDays(schoolDays, familyPackDays int) {
	if s == nil {
		return
	}
	if schoolDays > 0 {
		s.schoolRefundWindowDays = schoolDays
	}
	if familyPackDays > 0 {
		s.familyPackRefundWindowDays = familyPackDays
	}
}

// SetPlatformFinancePolicy 配置平台财务审核白名单与非生产沙盒测试开关。
// 生产环境（isProd == true）强制关闭租户侧沙盒自确认开关，严禁任何普通租户校管绕过平台财务审核。
func (s *BillingService) SetPlatformFinancePolicy(isProd, allowSandboxCorporateConfirm bool, emails, userIDs []string) {
	if s == nil {
		return
	}
	s.isProd = isProd
	s.allowSandboxCorporateConfirm = !isProd && allowSandboxCorporateConfirm
	if len(emails) > 0 {
		s.platformFinanceEmails = make(map[string]struct{}, len(emails))
		for _, raw := range emails {
			if normalized := strings.ToLower(strings.TrimSpace(raw)); normalized != "" {
				s.platformFinanceEmails[normalized] = struct{}{}
			}
		}
	} else {
		s.platformFinanceEmails = nil
	}
	if len(userIDs) > 0 {
		s.platformFinanceUserIDs = make(map[string]struct{}, len(userIDs))
		for _, raw := range userIDs {
			if normalized := strings.TrimSpace(raw); normalized != "" {
				s.platformFinanceUserIDs[normalized] = struct{}{}
			}
		}
	} else {
		s.platformFinanceUserIDs = nil
	}
}

// RecordSecurityAudit 写入计费权限拒绝或安全越权审计日志（供路由鉴权与服务层共用）。
func (s *BillingService) RecordSecurityAudit(
	ctx context.Context,
	actor *auth.AuthUser,
	action, resourceType, resourceID string,
	detail map[string]any,
) {
	if s == nil || s.auditSvc == nil {
		return
	}
	schoolID := ""
	actorID := "anonymous"
	actorRole := "anonymous"
	if actor != nil {
		schoolID = strings.TrimSpace(actor.SchoolID)
		if id := strings.TrimSpace(actor.ID); id != "" {
			actorID = id
		}
		if role := strings.TrimSpace(actor.Role); role != "" {
			actorRole = role
		}
	}
	_ = s.auditSvc.Record(ctx, AuditRecordInput{
		SchoolID:      schoolID,
		ActorID:       actorID,
		ActorRole:     actorRole,
		Action:        action,
		ResourceType:  resourceType,
		ResourceID:    strings.TrimSpace(resourceID),
		AfterSnapshot: detail,
	})
}

func (s *BillingService) validatePlatformFinanceActor(actor *auth.AuthUser) error {
	if actor == nil || actor.IsSandbox {
		return apierror.Forbidden("PLATFORM_FINANCE_FORBIDDEN", "仅平台财务审核员可执行对公采购审核操作")
	}
	if auth.IsPlatformFinanceRole(actor.Role) || actor.IsPlatformFinance {
		return nil
	}
	if s != nil {
		if id := strings.TrimSpace(actor.ID); id != "" && len(s.platformFinanceUserIDs) > 0 {
			if _, ok := s.platformFinanceUserIDs[id]; ok {
				return nil
			}
		}
		if email := strings.ToLower(strings.TrimSpace(actor.Email)); email != "" && len(s.platformFinanceEmails) > 0 {
			if _, ok := s.platformFinanceEmails[email]; ok {
				return nil
			}
		}
	}
	return apierror.Forbidden("PLATFORM_FINANCE_FORBIDDEN", "仅平台财务审核员可执行对公采购审核操作，普通租户学校管理员无权审批")
}

func (s *BillingService) GatewayMeta() PaymentGatewayMeta {
	if s == nil || s.gateway == nil {
		return PaymentGatewayMeta{
			Provider:              "unconfigured",
			IsSandbox:             false,
			OnlineCheckoutEnabled: false,
		}
	}
	return PaymentGatewayMeta{
		Provider:              s.gateway.ProviderName(),
		IsSandbox:             s.gateway.IsSandbox(),
		OnlineCheckoutEnabled: s.gateway.IsConfigured(),
	}
}

// StartScheduledPlanSettlementLoop 启动周期到期预约变更结算定时任务。
func (s *BillingService) StartScheduledPlanSettlementLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.store == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	s.loopMu.Lock()
	if s.loopCancel != nil {
		s.loopMu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	s.loopCancel = cancel
	s.loopDone = done
	s.loopMu.Unlock()

	observability.SafeGo(loopCtx, "billing_scheduled_plan_settlement_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer close(done)
		if _, err := s.SanitizeInvalidScheduledPlanChanges(loopCtx); err != nil {
			slog.WarnContext(loopCtx, "billing_invalid_scheduled_plan_sanitize_failed", slog.String("error", err.Error()))
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				if _, err := s.ProcessDueScheduledPlanChanges(loopCtx); err != nil {
					slog.WarnContext(loopCtx, "billing_scheduled_plan_settlement_failed", slog.String("error", err.Error()))
				}
				if _, err := s.ProcessStalePendingRefunds(loopCtx); err != nil {
					slog.WarnContext(loopCtx, "billing_pending_refund_reconcile_failed", slog.String("error", err.Error()))
				}
			}
		}
	})
}

// Shutdown 优雅停止周期到期结算任务。
func (s *BillingService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.loopMu.Lock()
	cancel := s.loopCancel
	done := s.loopDone
	s.loopCancel = nil
	s.loopDone = nil
	s.loopMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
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

type calculatedSchoolOrder struct {
	preview     SchoolOrderPreview
	periodStart time.Time
	periodEnd   time.Time
	detail      map[string]any
}

func (s *BillingService) computeSchoolOrderWithProration(
	ctx context.Context,
	schoolID string,
	tier SchoolPlanPricingTier,
	billingCycle string,
	seatCount int,
	now time.Time,
) (*calculatedSchoolOrder, error) {
	cycle, unitPrice, subtotal, discount, fullPeriodTotal, dailyLimit, err := calculateSchoolOrderPricing(tier, billingCycle, seatCount)
	if err != nil {
		return nil, err
	}

	now = now.UTC()
	estStart := now
	estEnd := now.AddDate(0, 1, 0)
	if cycle == "annual" {
		estEnd = now.AddDate(1, 0, 0)
	}

	preview := SchoolOrderPreview{
		PlanCode:             tier.PlanCode,
		PlanName:             tier.PlanName,
		BillingCycle:         cycle,
		SeatCount:            seatCount,
		DailyTokenLimit:      dailyLimit,
		UnitPriceCents:       unitPrice,
		SubtotalCents:        subtotal,
		DiscountCents:        discount,
		ProrationApplied:     false,
		ProrationMode:        "none",
		KeepPeriodEnd:        false,
		EstimatedPeriodStart: estStart.Format(time.RFC3339),
		EstimatedPeriodEnd:   estEnd.Format(time.RFC3339),
		TotalCents:           fullPeriodTotal,
		Currency:             tier.Currency,
	}

	var currentPlan *repository.SchoolPlan
	if s != nil && s.store != nil {
		if cp, err := s.store.GetSchoolPlanForBilling(ctx, schoolID); err == nil && cp != nil {
			currentPlan = cp
		}
	}

	detail := map[string]any{
		"prorationApplied": false,
		"prorationMode":    "none",
		"keepPeriodEnd":    false,
	}

	if currentPlan != nil &&
		currentPlan.Status == "active" &&
		(currentPlan.PlanCode == "campus_standard" || currentPlan.PlanCode == "campus_pro") &&
		currentPlan.CurrentPeriodStart != nil &&
		currentPlan.CurrentPeriodEnd != nil {
		pStart, errS := time.Parse(time.RFC3339, *currentPlan.CurrentPeriodStart)
		pEnd, errE := time.Parse(time.RFC3339, *currentPlan.CurrentPeriodEnd)
		if errS == nil && errE == nil && pEnd.After(now) && pEnd.After(pStart) {
			totalDays := max(1, int(math.Ceil(pEnd.Sub(pStart).Hours()/24.0)))
			remDays := int(math.Ceil(pEnd.Sub(now).Hours() / 24.0))
			if remDays < 0 {
				remDays = 0
			}
			if remDays > totalDays {
				remDays = totalDays
			}

			curCycle := strings.TrimSpace(currentPlan.BillingCycle)
			if curCycle != "annual" {
				curCycle = "monthly"
			}
			curMonths := 1
			if curCycle == "annual" {
				curMonths = 12
			}
			curUnit := currentPlan.UnitPriceCents
			if curUnit <= 0 {
				if curTier, ok := findPricingTier(currentPlan.PlanCode); ok {
					if curCycle == "annual" {
						curUnit = curTier.AnnualPricePerSeatCents
					} else {
						curUnit = curTier.MonthlyPricePerSeatCents
					}
				}
			}
			curPeriodTotal := curUnit * currentPlan.MaxSeats * curMonths
			creditCents := int(math.Round(float64(curPeriodTotal) * float64(remDays) / float64(totalDays)))
			if creditCents < 0 {
				creditCents = 0
			}

			pEndStr := pEnd.UTC().Format(time.RFC3339)
			preview.CurrentPlanCode = currentPlan.PlanCode
			preview.CurrentSeatCount = currentPlan.MaxSeats
			preview.CurrentPeriodEnd = &pEndStr
			preview.ProrationRemainingDays = remDays
			preview.ProrationTotalDays = totalDays

			targetRank := planTierRank(tier.PlanCode)
			currentRank := planTierRank(currentPlan.PlanCode)

			if remDays > 0 && creditCents > 0 {
				if curCycle == cycle {
					// 同周期升档或增购席位：保持原到期日，按剩余天数比例计算新旧差价
					if targetRank < currentRank || (targetRank == currentRank && seatCount <= currentPlan.MaxSeats) {
						preview.IsDowngradeHint = true
					}
					proratedNewGross := int(math.Round(float64(fullPeriodTotal) * float64(remDays) / float64(totalDays)))
					netPayable := max(0, proratedNewGross-creditCents)

					preview.ProrationApplied = true
					preview.ProrationMode = "same_cycle_prorate"
					preview.ProrationCreditCents = creditCents
					preview.KeepPeriodEnd = true
					estEnd = pEnd.UTC()
					preview.EstimatedPeriodEnd = estEnd.Format(time.RFC3339)
					preview.SubtotalCents = proratedNewGross
					preview.DiscountCents = 0
					preview.TotalCents = netPayable
				} else if curCycle == "monthly" && cycle == "annual" {
					// 月付转年付：开启新 12 个月年付周期，原月付剩余残值全额抵扣新周期费用
					appliedCredit := min(creditCents, fullPeriodTotal)
					netPayable := max(0, fullPeriodTotal-appliedCredit)

					preview.ProrationApplied = true
					preview.ProrationMode = "cycle_switch_credit"
					preview.ProrationCreditCents = appliedCredit
					preview.KeepPeriodEnd = false
					preview.TotalCents = netPayable
				} else {
					// 年付转月付：建议预约期末切换，但若立即下单则抵扣残值
					preview.IsDowngradeHint = true
					appliedCredit := min(creditCents, fullPeriodTotal)
					preview.ProrationApplied = true
					preview.ProrationMode = "cycle_switch_credit"
					preview.ProrationCreditCents = appliedCredit
					preview.KeepPeriodEnd = false
					preview.TotalCents = max(0, fullPeriodTotal-appliedCredit)
				}

				detail = map[string]any{
					"prorationApplied":       preview.ProrationApplied,
					"prorationMode":          preview.ProrationMode,
					"keepPeriodEnd":          preview.KeepPeriodEnd,
					"prorationCreditCents":   preview.ProrationCreditCents,
					"prorationRemainingDays": preview.ProrationRemainingDays,
					"prorationTotalDays":     preview.ProrationTotalDays,
					"currentPlanCode":        currentPlan.PlanCode,
					"currentSeatCount":       currentPlan.MaxSeats,
					"currentPeriodEnd":       pEndStr,
				}
			}
		}
	}

	return &calculatedSchoolOrder{
		preview:     preview,
		periodStart: estStart,
		periodEnd:   estEnd,
		detail:      detail,
	}, nil
}

// PreviewSchoolOrder 供管理员实时预览按日折算残值抵扣、剩余天数与应付实付金额（权威服务端计算）。
func (s *BillingService) PreviewSchoolOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	req SchoolOrderPreviewInput,
) (*SchoolOrderPreview, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	tier, ok := findPricingTier(req.PlanCode)
	if !ok {
		return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持的学校套餐档位")
	}
	calc, err := s.computeSchoolOrderWithProration(ctx, schoolID, tier, req.BillingCycle, req.SeatCount, s.now())
	if err != nil {
		return nil, err
	}
	return &calc.preview, nil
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
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	if !s.gateway.IsConfigured() {
		return nil, apierror.ServiceUnavailable(
			"ONLINE_PAYMENT_UNAVAILABLE",
			"生产环境尚未配置在线支付通道密钥，已拒绝自动成单；请使用「对公采购报价单」流程完成采购。",
		)
	}
	tier, ok := findPricingTier(req.PlanCode)
	if !ok {
		return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持的学校套餐档位")
	}
	calc, err := s.computeSchoolOrderWithProration(ctx, schoolID, tier, req.BillingCycle, req.SeatCount, s.now())
	if err != nil {
		return nil, err
	}

	orderNo := fmt.Sprintf("ORD-%s-%s", s.now().UTC().Format("20060102"), strings.ToUpper(ai.RandomHex(4)))
	session, err := s.gateway.CreateCheckout(ctx, orderNo, calc.preview.TotalCents, tier.Currency, tier.PlanName)
	if err != nil {
		if apiErr, ok := err.(*apierror.AppError); ok {
			return nil, apiErr
		}
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付通道初始化失败，请稍后重试或改用对公采购单")
	}

	order, err := s.store.CreateBillingOrder(ctx, repository.CreateBillingOrderInput{
		SchoolID:               schoolID,
		OrderNo:                orderNo,
		PlanCode:               tier.PlanCode,
		PlanName:               tier.PlanName,
		BillingCycle:           calc.preview.BillingCycle,
		SeatCount:              req.SeatCount,
		DailyTokenLimit:        calc.preview.DailyTokenLimit,
		UnitPriceCents:         calc.preview.UnitPriceCents,
		SubtotalCents:          calc.preview.SubtotalCents,
		DiscountCents:          calc.preview.DiscountCents,
		ProrationCreditCents:   calc.preview.ProrationCreditCents,
		ProrationRemainingDays: calc.preview.ProrationRemainingDays,
		ProrationDetail:        calc.detail,
		TotalCents:             calc.preview.TotalCents,
		Currency:               tier.Currency,
		PaymentMethod:          "online",
		PaymentProvider:        session.Provider,
		ProviderTradeNo:        session.ProviderTradeNo,
		CheckoutURL:            session.CheckoutURL,
		Status:                 "pending_payment",
		PeriodStart:            &calc.periodStart,
		PeriodEnd:              &calc.periodEnd,
		BuyerUserID:            admin.ID,
		BuyerName:              admin.DisplayName,
	})
	if err != nil {
		return nil, err
	}

	// 仅在开发/测试沙盒网关下才允许显式 autoComplete；生产/真实支付网关严禁绕过托管收银台与 Webhook 验签
	if req.AutoComplete != nil && *req.AutoComplete && s.gateway.IsSandbox() {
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
	if s == nil || s.store == nil || s.gateway == nil {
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
	if !s.gateway.IsSandbox() {
		// 真实支付网关必须向支付商核验已支付状态，严禁直接人工置为 paid
		gwStatus, qErr := s.gateway.QueryOrderStatus(ctx, order.OrderNo, order.ProviderTradeNo)
		if qErr != nil || gwStatus == nil || gwStatus.Status != "paid" {
			return nil, apierror.Conflict("PAYMENT_NOT_CONFIRMED", "支付网关尚未确认该订单已支付，请完成托管收银台付款并等待异步回调")
		}
		if gwStatus.ProviderTradeNo != "" {
			tradeNo = gwStatus.ProviderTradeNo
		}
	}
	if tradeNo == "" {
		tradeNo = order.ProviderTradeNo
	}
	if tradeNo == "" {
		tradeNo = "trd_" + ai.RandomHex(6)
	}
	return s.completeOrder(ctx, schoolID, order.ID, tradeNo, admin.ID, admin.Role, "billing.online_order_paid")
}

// normalizeWebhookSignature 将独立的 timestamp 字段/请求头与签名规范化为带时间戳签名格式。
// 若签名中已包含 t= 且与显式 timestamp 不一致，直接拒绝以防止时间戳篡改。
func normalizeWebhookSignature(signature, timestamp string) (string, bool) {
	sig := strings.TrimSpace(signature)
	if sig == "" {
		return "", false
	}
	ts := strings.TrimSpace(timestamp)
	if ts == "" {
		return sig, true
	}
	if strings.Contains(sig, "v1=") || strings.Contains(sig, "t=") {
		tsRaw, _, _, ok := parseTimestampedSignature(sig)
		if ok {
			if tsRaw != ts {
				return "", false
			}
			return sig, true
		}
		if strings.Contains(sig, "v1=") && !strings.Contains(sig, "t=") {
			return fmt.Sprintf("t=%s,%s", ts, sig), true
		}
		return "", false
	}
	return fmt.Sprintf("t=%s,v1=%s", ts, sig), true
}

// HandlePaymentWebhook 校验支付通道签名与金额一致性后幂等激活学校套餐或家庭 AI 加量包。
func (s *BillingService) HandlePaymentWebhook(
	ctx context.Context,
	provider string,
	in PaymentWebhookInput,
) (*WebhookProcessResult, error) {
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("支付回调服务未就绪")
	}
	if strings.TrimSpace(provider) != "" && strings.TrimSpace(provider) != s.gateway.ProviderName() {
		return nil, apierror.BadRequest("INVALID_PROVIDER", "不支持的支付通道")
	}
	normalizedSig, sigOK := normalizeWebhookSignature(in.Signature, in.Timestamp)
	if !sigOK || !s.gateway.VerifyWebhookSignature(in.OrderNo, in.ProviderTradeNo, in.AmountCents, normalizedSig) {
		return nil, apierror.Forbidden("INVALID_WEBHOOK_SIGNATURE", "支付回调签名验证失败")
	}

	// 1. 家庭 AI 加量包订单（FAM- 前缀）
	if strings.HasPrefix(strings.TrimSpace(in.OrderNo), "FAM-") {
		pack, err := s.store.GetFamilyAIPackByNo(ctx, in.OrderNo)
		if err != nil {
			return nil, err
		}
		if pack == nil {
			return nil, apierror.NotFound("ORDER_NOT_FOUND", "回调对应的家庭 AI 加量包订单不存在")
		}
		if pack.PriceCents != in.AmountCents {
			return nil, apierror.Conflict("AMOUNT_MISMATCH", "支付金额与家庭加量包金额不一致")
		}
		validDays := 30
		if offer, ok := findFamilyPackOffer(pack.PackCode); ok && offer.ValidDays > 0 {
			validDays = offer.ValidDays
		}
		now := s.now().UTC()
		activated, err := s.store.ActivateFamilyAIPack(ctx, repository.ActivateFamilyAIPackInput{
			OrderNo:         pack.OrderNo,
			ProviderTradeNo: strings.TrimSpace(in.ProviderTradeNo),
			PaidAt:          now,
			ExpiresAt:       now.AddDate(0, 0, validDays),
		})
		if err != nil {
			return nil, err
		}
		if s.onQuotaChanged != nil {
			s.onQuotaChanged(activated.SchoolID)
		}
		if s.auditSvc != nil {
			_ = s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:     activated.SchoolID,
				ActorID:      "payment_webhook",
				ActorRole:    "system",
				Action:       "billing.family_ai_pack_activated",
				ResourceType: "family_ai_pack",
				ResourceID:   activated.ID,
				AfterSnapshot: map[string]any{
					"orderNo":         activated.OrderNo,
					"providerTradeNo": activated.ProviderTradeNo,
					"status":          activated.Status,
					"totalTokens":     activated.TotalTokens,
				},
			})
		}
		return &WebhookProcessResult{FamilyPack: activated}, nil
	}

	// 2. 学校订阅账单订单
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
	completed, err := s.completeOrder(ctx, order.SchoolID, order.ID, in.ProviderTradeNo, "payment_webhook", "system", "billing.webhook_paid")
	if err != nil {
		return nil, err
	}
	return &WebhookProcessResult{
		Order:   completed.Order,
		Plan:    completed.Plan,
		Voucher: completed.Voucher,
	}, nil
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
	calc, err := s.computeSchoolOrderWithProration(ctx, schoolID, tier, req.BillingCycle, req.SeatCount, s.now())
	if err != nil {
		return nil, err
	}

	nowStr := s.now().UTC().Format("20060102")
	orderNo := fmt.Sprintf("PO-%s-%s", nowStr, strings.ToUpper(ai.RandomHex(4)))
	quoteNo := fmt.Sprintf("QT-%s-%s", nowStr, strings.ToUpper(ai.RandomHex(4)))

	order, err := s.store.CreateBillingOrder(ctx, repository.CreateBillingOrderInput{
		SchoolID:               schoolID,
		OrderNo:                orderNo,
		PlanCode:               tier.PlanCode,
		PlanName:               tier.PlanName,
		BillingCycle:           calc.preview.BillingCycle,
		SeatCount:              req.SeatCount,
		DailyTokenLimit:        calc.preview.DailyTokenLimit,
		UnitPriceCents:         calc.preview.UnitPriceCents,
		SubtotalCents:          calc.preview.SubtotalCents,
		DiscountCents:          calc.preview.DiscountCents,
		ProrationCreditCents:   calc.preview.ProrationCreditCents,
		ProrationRemainingDays: calc.preview.ProrationRemainingDays,
		ProrationDetail:        calc.detail,
		TotalCents:             calc.preview.TotalCents,
		Currency:               tier.Currency,
		PaymentMethod:          "corporate_po",
		PaymentProvider:        "bank_transfer",
		Status:                 "quote_issued",
		QuoteNo:                quoteNo,
		PeriodStart:            &calc.periodStart,
		PeriodEnd:              &calc.periodEnd,
		BuyerUserID:            admin.ID,
		BuyerName:              admin.DisplayName,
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
	order, err := s.store.SubmitOrderPaymentProof(ctx, schoolID, orderID, proofRef, strings.TrimSpace(req.ProofNote), admin.ID)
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
				"orderNo":          order.OrderNo,
				"paymentProofRef":  order.PaymentProofRef,
				"proofSubmittedBy": admin.ID,
				"status":           order.Status,
			},
		})
	}
	return order, nil
}

// ListPlatformFinanceCorporateOrders 供平台财务审核员跨学校检索对公采购单审核队列。
func (s *BillingService) ListPlatformFinanceCorporateOrders(
	ctx context.Context,
	actor *auth.AuthUser,
	filter ListCorporatePOReviewFilter,
) ([]repository.SchoolBillingOrder, error) {
	if err := s.validatePlatformFinanceActor(actor); err != nil {
		s.RecordSecurityAudit(ctx, actor, "billing.corporate_po_queue_denied", "school_billing_order", filter.SchoolID, map[string]any{
			"requestedSchoolId": strings.TrimSpace(filter.SchoolID),
			"requestedStatus":   strings.TrimSpace(filter.Status),
		})
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	status := strings.TrimSpace(filter.Status)
	if status != "" {
		switch status {
		case "quote_issued", "proof_submitted", "proof_rejected", "paid", "cancelled", "refunded":
		default:
			return nil, apierror.BadRequest("INVALID_STATUS", "不支持的对公采购单状态筛选值")
		}
	}
	orders, err := s.store.ListCorporatePOOrdersForReview(ctx, repository.CorporatePOReviewFilter{
		SchoolID: strings.TrimSpace(filter.SchoolID),
		Status:   status,
		Limit:    filter.Limit,
	})
	if err != nil {
		return nil, err
	}
	if orders == nil {
		orders = []repository.SchoolBillingOrder{}
	}
	return orders, nil
}

// ConfirmCorporateOrder 供独立平台财务审核员核验银行入账流水后确认对公采购单生效。
// 强制执行：
// 1. 独立平台财务角色/权限校验（严禁普通租户学校 admin 通过）
// 2. 职责分离校验（审核人不得与下单人或回单提交人为同一用户）
// 3. 核验后的银行入账流水号必填校验
func (s *BillingService) ConfirmCorporateOrder(
	ctx context.Context,
	actor *auth.AuthUser,
	orderID string,
	req ConfirmBillingOrderInput,
) (*repository.CompleteBillingOrderResult, error) {
	if err := s.validatePlatformFinanceActor(actor); err != nil {
		s.RecordSecurityAudit(ctx, actor, "billing.corporate_po_confirm_denied", "school_billing_order", orderID, map[string]any{
			"reason": "not_platform_finance",
		})
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	order, err := s.store.GetBillingOrderByID(ctx, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if reqSchool := strings.TrimSpace(req.SchoolID); reqSchool != "" && reqSchool != order.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "指定学校下不存在该对公采购单")
	}
	if order.PaymentMethod != "corporate_po" {
		return nil, apierror.Conflict("INVALID_PAYMENT_METHOD", "该订单不是对公采购单")
	}
	if order.Status != "proof_submitted" {
		return nil, apierror.Conflict("PROOF_REQUIRED", "仅待财务核验（proof_submitted）状态的对公采购单允许确认到账")
	}

	actorID := strings.TrimSpace(actor.ID)
	if order.BuyerUserID != nil && strings.TrimSpace(*order.BuyerUserID) != "" && strings.TrimSpace(*order.BuyerUserID) == actorID {
		s.RecordSecurityAudit(ctx, actor, "billing.corporate_po_sod_violation", "school_billing_order", order.ID, map[string]any{
			"orderNo":     order.OrderNo,
			"schoolId":    order.SchoolID,
			"conflict":    "reviewer_matches_buyer",
			"buyerUserId": *order.BuyerUserID,
		})
		return nil, apierror.Conflict("SEPARATION_OF_DUTIES_VIOLATION", "职责分离冲突：对公采购单审核人不得与下单人为同一用户")
	}
	if order.ProofSubmittedBy != nil && strings.TrimSpace(*order.ProofSubmittedBy) != "" && strings.TrimSpace(*order.ProofSubmittedBy) == actorID {
		s.RecordSecurityAudit(ctx, actor, "billing.corporate_po_sod_violation", "school_billing_order", order.ID, map[string]any{
			"orderNo":          order.OrderNo,
			"schoolId":         order.SchoolID,
			"conflict":         "reviewer_matches_proof_submitter",
			"proofSubmittedBy": *order.ProofSubmittedBy,
		})
		return nil, apierror.Conflict("SEPARATION_OF_DUTIES_VIOLATION", "职责分离冲突：对公采购单审核人不得与回单提交人为同一用户")
	}

	bankTxnNo := strings.TrimSpace(req.BankTransactionNo)
	if bankTxnNo == "" {
		bankTxnNo = strings.TrimSpace(req.ProviderTradeNo)
	}
	if bankTxnNo == "" {
		return nil, apierror.BadRequest("BANK_TRANSACTION_NO_REQUIRED", "确认对公到账必须填写核验后的银行入账流水号")
	}
	if len([]rune(bankTxnNo)) > 160 {
		return nil, apierror.BadRequest("BANK_TRANSACTION_NO_REQUIRED", "银行入账流水号长度不能超过 160 个字符")
	}

	reviewedAt := s.now().UTC()
	return s.completeOrderWithOptions(ctx, completeOrderOptions{
		SchoolID:          order.SchoolID,
		OrderID:           order.ID,
		TradeNo:           bankTxnNo,
		ActorID:           actorID,
		ActorRole:         actor.Role,
		AuditAction:       "billing.corporate_po_confirmed",
		FinanceReviewedBy: actorID,
		FinanceReviewedAt: &reviewedAt,
		BankTransactionNo: bankTxnNo,
		FinanceReviewNote: strings.TrimSpace(req.ReviewNote),
	})
}

// ConfirmCorporateOrderSandbox 仅在非生产环境且显式开启沙盒测试开关时允许受控模拟对公确认。
// 生产环境与默认配置下一律拒绝租户学校 admin 自确认并写入安全审计日志。
func (s *BillingService) ConfirmCorporateOrderSandbox(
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
	if s.isProd || !s.allowSandboxCorporateConfirm || s.gateway == nil || !s.gateway.IsSandbox() {
		s.RecordSecurityAudit(ctx, admin, "billing.corporate_po_self_confirm_blocked", "school_billing_order", orderID, map[string]any{
			"schoolId":                     schoolID,
			"isProd":                       s.isProd,
			"allowSandboxCorporateConfirm": s.allowSandboxCorporateConfirm,
		})
		return nil, apierror.Forbidden("CORPORATE_PO_FINANCE_REVIEW_REQUIRED", "对公采购单必须由平台财务审核员核验到账后确认，禁止租户学校管理员自行确认")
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
		return nil, apierror.Conflict("PROOF_REQUIRED", "请先上传对公付款回单凭证后再执行沙盒确认")
	}
	bankTxnNo := strings.TrimSpace(req.BankTransactionNo)
	if bankTxnNo == "" {
		bankTxnNo = strings.TrimSpace(req.ProviderTradeNo)
	}
	if bankTxnNo == "" {
		bankTxnNo = "SBX-BANK-" + strings.ToUpper(ai.RandomHex(4))
	}
	reviewedAt := s.now().UTC()
	return s.completeOrderWithOptions(ctx, completeOrderOptions{
		SchoolID:          schoolID,
		OrderID:           order.ID,
		TradeNo:           bankTxnNo,
		ActorID:           admin.ID,
		ActorRole:         admin.Role,
		AuditAction:       "billing.corporate_po_sandbox_confirmed",
		FinanceReviewedBy: admin.ID,
		FinanceReviewedAt: &reviewedAt,
		BankTransactionNo: bankTxnNo,
		FinanceReviewNote: "sandbox_test_override",
	})
}

// RejectCorporatePaymentProof 供平台财务审核员驳回无效对公付款回单，回退状态为 proof_rejected 并记录驳回原因与历史。
func (s *BillingService) RejectCorporatePaymentProof(
	ctx context.Context,
	actor *auth.AuthUser,
	orderID string,
	req RejectCorporateProofInput,
) (*repository.SchoolBillingOrder, error) {
	if err := s.validatePlatformFinanceActor(actor); err != nil {
		s.RecordSecurityAudit(ctx, actor, "billing.corporate_proof_reject_denied", "school_billing_order", orderID, map[string]any{
			"reason": "not_platform_finance",
		})
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		return nil, apierror.BadRequest("INVALID_REJECTION_REASON", "驳回对公付款回单必须填写明确原因")
	}
	if len([]rune(reason)) > 500 {
		return nil, apierror.BadRequest("INVALID_REJECTION_REASON", "回单驳回原因长度不能超过 500 个字符")
	}
	order, err := s.store.GetBillingOrderByID(ctx, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}
	if reqSchool := strings.TrimSpace(req.SchoolID); reqSchool != "" && reqSchool != order.SchoolID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "指定学校下不存在该对公采购单")
	}
	if order.PaymentMethod != "corporate_po" {
		return nil, apierror.Conflict("INVALID_PAYMENT_METHOD", "该订单不是对公采购单")
	}
	if order.Status != "proof_submitted" {
		return nil, apierror.Conflict("ORDER_STATE_INVALID", "仅待财务核验（proof_submitted）状态的对公采购单允许驳回回单")
	}

	rejectedAt := s.now().UTC()
	rejectedOrder, err := s.store.RejectOrderPaymentProof(ctx, repository.RejectOrderPaymentProofInput{
		SchoolID:       order.SchoolID,
		OrderID:        order.ID,
		RejectedBy:     strings.TrimSpace(actor.ID),
		RejectedByName: strings.TrimSpace(actor.DisplayName),
		Reason:         reason,
		RejectedAt:     rejectedAt,
	})
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     order.SchoolID,
			ActorID:      strings.TrimSpace(actor.ID),
			ActorRole:    actor.Role,
			Action:       "billing.corporate_proof_rejected",
			ResourceType: "school_billing_order",
			ResourceID:   order.ID,
			AfterSnapshot: map[string]any{
				"orderNo":          order.OrderNo,
				"rejectedBy":       strings.TrimSpace(actor.ID),
				"rejectedAt":       rejectedAt.Format(time.RFC3339),
				"rejectionReason":  reason,
				"rejectedProofRef": order.PaymentProofRef,
				"status":           rejectedOrder.Status,
			},
		})
	}
	return rejectedOrder, nil
}

type completeOrderOptions struct {
	SchoolID          string
	OrderID           string
	TradeNo           string
	ActorID           string
	ActorRole         string
	AuditAction       string
	FinanceReviewedBy string
	FinanceReviewedAt *time.Time
	BankTransactionNo string
	FinanceReviewNote string
}

func (s *BillingService) completeOrder(
	ctx context.Context,
	schoolID, orderID, tradeNo, actorID, actorRole, auditAction string,
) (*repository.CompleteBillingOrderResult, error) {
	return s.completeOrderWithOptions(ctx, completeOrderOptions{
		SchoolID:    schoolID,
		OrderID:     orderID,
		TradeNo:     tradeNo,
		ActorID:     actorID,
		ActorRole:   actorRole,
		AuditAction: auditAction,
	})
}

func (s *BillingService) completeOrderWithOptions(
	ctx context.Context,
	opts completeOrderOptions,
) (*repository.CompleteBillingOrderResult, error) {
	schoolID := opts.SchoolID
	orderID := opts.OrderID
	order, err := s.store.GetBillingOrder(ctx, schoolID, orderID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "账单订单不存在")
	}

	now := s.now().UTC()
	periodStart := now
	periodEnd := now.AddDate(0, 1, 0)
	if order.BillingCycle == "annual" {
		periodEnd = now.AddDate(1, 0, 0)
	}
	// 同周期升档/增席折算订单：保持原订阅到期日连续，不覆盖已付剩余周期
	if keep, ok := order.ProrationDetail["keepPeriodEnd"].(bool); ok && keep && order.PeriodEnd != nil {
		if parsedEnd, pErr := time.Parse(time.RFC3339, *order.PeriodEnd); pErr == nil && parsedEnd.After(now) {
			periodEnd = parsedEnd.UTC()
		}
	}
	voucherNo := fmt.Sprintf("VCH-%s-%s", now.Format("20060102"), strings.ToUpper(ai.RandomHex(4)))

	res, err := s.store.CompleteBillingOrderAndApplyPlan(ctx, repository.CompleteBillingOrderInput{
		SchoolID:          schoolID,
		OrderID:           orderID,
		ProviderTradeNo:   opts.TradeNo,
		ConfirmedBy:       opts.ActorID,
		FinanceReviewedBy: opts.FinanceReviewedBy,
		FinanceReviewedAt: opts.FinanceReviewedAt,
		BankTransactionNo: opts.BankTransactionNo,
		FinanceReviewNote: opts.FinanceReviewNote,
		PaidAt:            now,
		PeriodStart:       periodStart,
		PeriodEnd:         periodEnd,
		VoucherNo:         voucherNo,
	})
	if err != nil {
		return nil, err
	}

	if s.onQuotaChanged != nil {
		s.onQuotaChanged(schoolID)
	}
	if s.auditSvc != nil {
		snapshot := map[string]any{
			"orderId":          res.Order.ID,
			"orderNo":          res.Order.OrderNo,
			"planCode":         res.Plan.PlanCode,
			"maxSeats":         res.Plan.MaxSeats,
			"billingCycle":     res.Plan.BillingCycle,
			"totalCents":       res.Order.TotalCents,
			"voucherNo":        res.Voucher.VoucherNo,
			"currentPeriodEnd": res.Plan.CurrentPeriodEnd,
		}
		if opts.FinanceReviewedBy != "" {
			snapshot["financeReviewedBy"] = opts.FinanceReviewedBy
		}
		if opts.FinanceReviewedAt != nil {
			snapshot["financeReviewedAt"] = opts.FinanceReviewedAt.UTC().Format(time.RFC3339)
		}
		if opts.BankTransactionNo != "" {
			snapshot["bankTransactionNo"] = opts.BankTransactionNo
		}
		if order.PaymentProofRef != "" {
			snapshot["paymentProofRef"] = order.PaymentProofRef
		}
		if order.BuyerUserID != nil {
			snapshot["buyerUserId"] = *order.BuyerUserID
		}
		if order.ProofSubmittedBy != nil {
			snapshot["proofSubmittedBy"] = *order.ProofSubmittedBy
		}
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:      schoolID,
			ActorID:       opts.ActorID,
			ActorRole:     opts.ActorRole,
			Action:        opts.AuditAction,
			ResourceType:  "school_plan",
			ResourceID:    schoolID,
			AfterSnapshot: snapshot,
		})
	}
	return res, nil
}

func (s *BillingService) GetSchoolBillingOrder(ctx context.Context, admin *auth.AuthUser, requestedSchoolID, orderID string) (*repository.SchoolBillingOrder, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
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
	return order, nil
}

// SchedulePlanChange 预约在当前付费周期结束时降级档位/席位或停止自动续费。
func (s *BillingService) SchedulePlanChange(
	ctx context.Context,
	admin *auth.AuthUser,
	req SchedulePlanChangeRequest,
) (*repository.SchoolPlan, error) {
	schoolID, err := validateAdminSchoolScope(admin, req.SchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	currentPlan, err := s.store.GetSchoolPlanForBilling(ctx, schoolID)
	if err != nil {
		return nil, err
	}
	if currentPlan == nil || currentPlan.Status != "active" ||
		(currentPlan.PlanCode != "campus_standard" && currentPlan.PlanCode != "campus_pro") {
		return nil, apierror.Conflict("PLAN_NOT_ACTIVE", "仅生效中的付费订阅支持预约期末降级或取消续费")
	}

	var targetTierPtr *string
	var targetSeatPtr *int
	var targetCyclePtr *string

	if req.TargetPlanCode != nil && strings.TrimSpace(*req.TargetPlanCode) != "" {
		code := strings.TrimSpace(*req.TargetPlanCode)
		if code == "trial" {
			return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持预约切换至试用版")
		}
		tier, ok := findPricingTier(code)
		if !ok {
			return nil, apierror.BadRequest("INVALID_PLAN_CODE", "不支持的目标套餐档位")
		}
		targetTierPtr = &code
		if code == "free" {
			freeSeats := tier.MaxAllowedSeats
			targetSeatPtr = &freeSeats
		} else {
			effectiveSeats, effectiveCycle, verr := repository.ValidateScheduledPaidDowngrade(
				currentPlan.PlanCode,
				currentPlan.MaxSeats,
				currentPlan.BillingCycle,
				code,
				req.TargetSeatLimit,
				req.TargetBillingCycle,
			)
			if verr != nil {
				return nil, apierror.BadRequest(verr.Code, verr.Message)
			}
			targetSeatPtr = &effectiveSeats
			targetCyclePtr = &effectiveCycle
		}
	}

	cancelAtEnd := req.CancelAtPeriodEnd
	if !cancelAtEnd && targetTierPtr == nil {
		cancelAtEnd = true
	}

	updated, err := s.store.ScheduleSchoolPlanChange(ctx, repository.SchedulePlanChangeInput{
		SchoolID:              schoolID,
		CancelAtPeriodEnd:     cancelAtEnd,
		ScheduledPlanTier:     targetTierPtr,
		ScheduledSeatLimit:    targetSeatPtr,
		ScheduledBillingCycle: targetCyclePtr,
		RequestedBy:           admin.ID,
	})
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.plan_change_scheduled",
			ResourceType: "school_plan",
			ResourceID:   schoolID,
			AfterSnapshot: map[string]any{
				"cancelAtPeriodEnd":     updated.CancelAtPeriodEnd,
				"scheduledPlanTier":     updated.ScheduledPlanTier,
				"scheduledSeatLimit":    updated.ScheduledSeatLimit,
				"scheduledBillingCycle": updated.ScheduledBillingCycle,
				"currentPeriodEnd":      updated.CurrentPeriodEnd,
			},
		})
	}
	return updated, nil
}

// RevokeScheduledPlanChange 在周期到期前撤销已预约的期末降级或取消续费。
func (s *BillingService) RevokeScheduledPlanChange(
	ctx context.Context,
	admin *auth.AuthUser,
	requestedSchoolID string,
) (*repository.SchoolPlan, error) {
	schoolID, err := validateAdminSchoolScope(admin, requestedSchoolID)
	if err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("账单服务存储未就绪")
	}
	updated, err := s.store.RevokeSchoolPlanChange(ctx, schoolID, admin.ID)
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.plan_change_revoked",
			ResourceType: "school_plan",
			ResourceID:   schoolID,
			AfterSnapshot: map[string]any{
				"cancelAtPeriodEnd": false,
			},
		})
	}
	return updated, nil
}

// SanitizeInvalidScheduledPlanChanges 清理存量非法预约变更记录（保留当前已付费周期权益）并写入审计日志。
func (s *BillingService) SanitizeInvalidScheduledPlanChanges(ctx context.Context) ([]repository.SanitizedScheduledPlanChange, error) {
	if s == nil || s.store == nil {
		return nil, nil
	}
	sanitized, err := s.store.SanitizeInvalidScheduledPlanChanges(ctx)
	if err != nil {
		return nil, err
	}
	for _, item := range sanitized {
		if s.auditSvc != nil {
			_ = s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:     item.SchoolID,
				ActorID:      "billing_scheduler",
				ActorRole:    "system",
				Action:       "billing.invalid_scheduled_plan_change_cleared",
				ResourceType: "school_plan",
				ResourceID:   item.SchoolID,
				AfterSnapshot: map[string]any{
					"currentPlanCode":       item.CurrentPlanCode,
					"currentMaxSeats":       item.CurrentMaxSeats,
					"currentBillingCycle":   item.CurrentBillingCycle,
					"invalidTargetPlanCode": item.InvalidTargetPlanCode,
					"invalidTargetSeats":    item.InvalidTargetSeats,
					"invalidTargetCycle":    item.InvalidTargetCycle,
					"reason":                item.Reason,
				},
			})
		}
	}
	return sanitized, nil
}

// ProcessDueScheduledPlanChanges 执行到期预约变更结算（降级后不破坏存量师生登录与只读教学，严禁无订单免费续期）。
func (s *BillingService) ProcessDueScheduledPlanChanges(ctx context.Context) ([]repository.AppliedScheduledPlanChange, error) {
	if s == nil || s.store == nil {
		return nil, nil
	}
	applied, err := s.store.ApplyDueScheduledPlanChanges(ctx, s.now().UTC())
	if err != nil {
		return nil, err
	}
	for _, item := range applied {
		if s.onQuotaChanged != nil {
			s.onQuotaChanged(item.SchoolID)
		}
		if s.auditSvc != nil {
			action := "billing.scheduled_plan_change_applied"
			switch item.Outcome {
			case "pending_renewal_order_created":
				action = "billing.scheduled_plan_renewal_order_created"
			case "invalid_schedule_rejected":
				action = "billing.scheduled_plan_invalid_rejected"
			}
			snapshot := map[string]any{
				"fromPlanCode": item.FromPlanCode,
				"toPlanCode":   item.ToPlanCode,
				"maxSeats":     item.MaxSeats,
				"outcome":      item.Outcome,
			}
			if item.RenewalOrderID != "" {
				snapshot["renewalOrderId"] = item.RenewalOrderID
				snapshot["renewalOrderNo"] = item.RenewalOrderNo
				snapshot["renewalPlanCode"] = item.RenewalPlanCode
				snapshot["renewalSeatCount"] = item.RenewalSeatCount
				snapshot["renewalBillingCycle"] = item.RenewalBillingCycle
				snapshot["renewalTotalCents"] = item.RenewalTotalCents
			}
			if item.RejectionReason != "" {
				snapshot["rejectionReason"] = item.RejectionReason
			}
			_ = s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:      item.SchoolID,
				ActorID:       "billing_scheduler",
				ActorRole:     "system",
				Action:        action,
				ResourceType:  "school_plan",
				ResourceID:    item.SchoolID,
				AfterSnapshot: snapshot,
			})
		}
	}
	return applied, nil
}

// CancelBillingOrder 取消 pending_payment 或 quote_issued 状态的学校账单订单。
func (s *BillingService) CancelBillingOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	orderID string,
	req CancelBillingOrderInput,
) (*repository.SchoolBillingOrder, error) {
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
	if order.Status != "pending_payment" && order.Status != "quote_issued" {
		return nil, apierror.Conflict("ORDER_CANCEL_NOT_ALLOWED", "仅待在线支付或待对公打款（报价单）状态的订单允许取消")
	}
	cancelled, err := s.store.CancelBillingOrder(ctx, schoolID, order.ID, admin.ID, strings.TrimSpace(req.Reason))
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.order_cancelled",
			ResourceType: "school_billing_order",
			ResourceID:   cancelled.ID,
			AfterSnapshot: map[string]any{
				"orderNo":      cancelled.OrderNo,
				"status":       cancelled.Status,
				"cancelReason": cancelled.CancelReason,
			},
		})
	}
	return cancelled, nil
}

// RefundReconcileSummary 记录单轮后台超时 refund_pending 收敛统计。
type RefundReconcileSummary struct {
	CompletedOrders  int
	RolledBackOrders int
	CompletedPacks   int
	RolledBackPacks  int
	FailedAttempts   int
}

func deterministicOrderRefundIdempotencyKey(orderNo string) string {
	return "rfnd_ord_" + strings.TrimSpace(orderNo)
}

func deterministicFamilyPackRefundIdempotencyKey(orderNo string) string {
	return "rfnd_fpk_" + strings.TrimSpace(orderNo)
}

// ProcessStalePendingRefunds 扫描超时的 refund_pending 学校订单与家庭 AI 加量包，
// 复用持久化后的确定性 refund_idempotency_key 幂等重试网关并收敛终态（成功提交 refunded / 明确 4xx 回滚原态）。
func (s *BillingService) ProcessStalePendingRefunds(ctx context.Context) (RefundReconcileSummary, error) {
	var summary RefundReconcileSummary
	if s == nil || s.store == nil || s.gateway == nil || !s.gateway.IsConfigured() {
		return summary, nil
	}
	now := s.now().UTC()
	staleAfter := s.refundPendingStaleAfter
	if staleAfter < 0 {
		staleAfter = 2 * time.Minute
	}
	cutoff := now.Add(-staleAfter)

	// 1. 收敛超时 refund_pending 的学校订阅订单
	staleOrders, err := s.store.ListStaleRefundPendingOrders(ctx, cutoff, 50)
	if err != nil {
		return summary, err
	}
	for _, order := range staleOrders {
		if order.PaymentMethod != "online" {
			continue
		}
		idemKey := strings.TrimSpace(order.RefundIdempotencyKey)
		if idemKey == "" {
			idemKey = deterministicOrderRefundIdempotencyKey(order.OrderNo)
		}
		reason := strings.TrimSpace(order.RefundReason)
		if reason == "" {
			reason = "学校管理员申请原路退款"
		}
		refundAmount := order.RefundAmountCents
		if refundAmount <= 0 {
			refundAmount = order.TotalCents
		}
		refundRes, rErr := s.gateway.RefundPayment(ctx, order.OrderNo, order.ProviderTradeNo, refundAmount, reason, idemKey)
		if rErr != nil {
			if IsNonRetryableGatewayRejection(rErr) {
				if _, rbErr := s.store.RollbackBillingOrderRefundPending(ctx, order.SchoolID, order.ID); rbErr != nil {
					slog.WarnContext(ctx, "billing_order_refund_reconcile_rollback_failed",
						slog.String("order_id", order.ID),
						slog.String("error", rbErr.Error()),
					)
					summary.FailedAttempts++
					continue
				}
				summary.RolledBackOrders++
				if s.auditSvc != nil {
					_ = s.auditSvc.Record(ctx, AuditRecordInput{
						SchoolID:     order.SchoolID,
						ActorID:      "billing_scheduler",
						ActorRole:    "system",
						Action:       "billing.order_refund_rejected",
						ResourceType: "school_billing_order",
						ResourceID:   order.ID,
						AfterSnapshot: map[string]any{
							"orderNo":              order.OrderNo,
							"refundIdempotencyKey": idemKey,
							"gatewayError":         rErr.Error(),
							"status":               "paid",
						},
					})
				}
			} else {
				slog.WarnContext(ctx, "billing_order_refund_reconcile_gateway_retryable_error",
					slog.String("order_id", order.ID),
					slog.String("error", rErr.Error()),
				)
				summary.FailedAttempts++
			}
			continue
		}

		refundedBy := "billing_scheduler"
		if order.RefundedBy != nil && strings.TrimSpace(*order.RefundedBy) != "" {
			refundedBy = strings.TrimSpace(*order.RefundedBy)
		}
		res, cErr := s.store.CompleteBillingOrderRefund(ctx, repository.RefundBillingOrderInput{
			SchoolID:          order.SchoolID,
			OrderID:           order.ID,
			RefundedBy:        refundedBy,
			RefundAmountCents: refundAmount,
			RefundReason:      reason,
			GatewayRefundID:   refundRes.GatewayRefundID,
			RefundedAt:        now,
			RollbackToFree:    true,
		})
		if cErr != nil {
			slog.WarnContext(ctx, "billing_order_refund_reconcile_commit_failed",
				slog.String("order_id", order.ID),
				slog.String("error", cErr.Error()),
			)
			summary.FailedAttempts++
			continue
		}
		summary.CompletedOrders++
		if s.onQuotaChanged != nil {
			s.onQuotaChanged(order.SchoolID)
		}
		if s.auditSvc != nil && res != nil && res.Order != nil {
			_ = s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:     order.SchoolID,
				ActorID:      "billing_scheduler",
				ActorRole:    "system",
				Action:       "billing.order_refund_reconciled",
				ResourceType: "school_billing_order",
				ResourceID:   res.Order.ID,
				AfterSnapshot: map[string]any{
					"orderNo":              res.Order.OrderNo,
					"refundAmountCents":    res.Order.RefundAmountCents,
					"gatewayRefundId":      res.Order.GatewayRefundID,
					"refundIdempotencyKey": idemKey,
					"refundReason":         res.Order.RefundReason,
				},
			})
		}
	}

	// 2. 收敛超时 refund_pending 的家庭 AI 加量包
	stalePacks, err := s.store.ListStaleRefundPendingFamilyAIPacks(ctx, cutoff, 50)
	if err != nil {
		return summary, err
	}
	for _, pack := range stalePacks {
		idemKey := strings.TrimSpace(pack.RefundIdempotencyKey)
		if idemKey == "" {
			idemKey = deterministicFamilyPackRefundIdempotencyKey(pack.OrderNo)
		}
		reason := strings.TrimSpace(pack.RefundReason)
		if reason == "" {
			reason = "家长申请未消耗家庭 AI 加量包原路退款"
		}
		refundRes, rErr := s.gateway.RefundPayment(ctx, pack.OrderNo, pack.ProviderTradeNo, pack.PriceCents, reason, idemKey)
		if rErr != nil {
			if IsNonRetryableGatewayRejection(rErr) {
				if _, rbErr := s.store.RollbackFamilyAIPackRefundPending(ctx, pack.SchoolID, pack.ParentUserID, pack.ID); rbErr != nil {
					slog.WarnContext(ctx, "family_pack_refund_reconcile_rollback_failed",
						slog.String("pack_id", pack.ID),
						slog.String("error", rbErr.Error()),
					)
					summary.FailedAttempts++
					continue
				}
				summary.RolledBackPacks++
				if s.auditSvc != nil {
					_ = s.auditSvc.Record(ctx, AuditRecordInput{
						SchoolID:     pack.SchoolID,
						ActorID:      "billing_scheduler",
						ActorRole:    "system",
						Action:       "billing.family_ai_pack_refund_rejected",
						ResourceType: "family_ai_pack",
						ResourceID:   pack.ID,
						AfterSnapshot: map[string]any{
							"orderNo":              pack.OrderNo,
							"refundIdempotencyKey": idemKey,
							"gatewayError":         rErr.Error(),
							"status":               "active",
						},
					})
				}
			} else {
				slog.WarnContext(ctx, "family_pack_refund_reconcile_gateway_retryable_error",
					slog.String("pack_id", pack.ID),
					slog.String("error", rErr.Error()),
				)
				summary.FailedAttempts++
			}
			continue
		}

		refunded, cErr := s.store.CompleteFamilyAIPackRefund(ctx, repository.RefundFamilyAIPackInput{
			SchoolID:        pack.SchoolID,
			ParentUserID:    pack.ParentUserID,
			PackID:          pack.ID,
			RefundReason:    reason,
			GatewayRefundID: refundRes.GatewayRefundID,
			RefundedAt:      now,
		})
		if cErr != nil {
			slog.WarnContext(ctx, "family_pack_refund_reconcile_commit_failed",
				slog.String("pack_id", pack.ID),
				slog.String("error", cErr.Error()),
			)
			summary.FailedAttempts++
			continue
		}
		summary.CompletedPacks++
		if s.onQuotaChanged != nil {
			s.onQuotaChanged(pack.SchoolID)
		}
		if s.auditSvc != nil && refunded != nil {
			_ = s.auditSvc.Record(ctx, AuditRecordInput{
				SchoolID:     pack.SchoolID,
				ActorID:      "billing_scheduler",
				ActorRole:    "system",
				Action:       "billing.family_ai_pack_refund_reconciled",
				ResourceType: "family_ai_pack",
				ResourceID:   refunded.ID,
				AfterSnapshot: map[string]any{
					"orderNo":              refunded.OrderNo,
					"gatewayRefundId":      refunded.GatewayRefundID,
					"refundIdempotencyKey": idemKey,
					"refundReason":         refunded.RefundReason,
				},
			})
		}
	}

	return summary, nil
}

// RefundBillingOrder 对符合退款窗口的已支付学校订单发起原路退款、作废关联电子凭证并回退套餐。
// 在线订单采用两阶段状态机：先在数据库事务内加 FOR UPDATE 锁冻结为 refund_pending 并持久化幂等键，
// 释放行锁后再调用外部支付网关，最后按网关结果原子提交 refunded 或 4xx 补偿回滚至 paid。
// 对公采购单无外部网关调用，直接在单事务内完成校验、作废凭证与套餐回退。
func (s *BillingService) RefundBillingOrder(
	ctx context.Context,
	admin *auth.AuthUser,
	orderID string,
	req RefundBillingOrderRequest,
) (*repository.RefundBillingOrderResult, error) {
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

	now := s.now().UTC()
	windowDays := s.schoolRefundWindowDays
	if windowDays <= 0 {
		windowDays = 7
	}
	refundWindow := time.Duration(windowDays) * 24 * time.Hour

	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "学校管理员申请原路退款"
	}

	// 对公采购单无外部支付网关调用：在单事务内直接加锁校验并完成退款、作废凭证与套餐回退
	if order.PaymentMethod != "online" {
		res, err := s.store.RefundBillingOrderAndRollbackPlan(ctx, repository.RefundBillingOrderInput{
			SchoolID:          schoolID,
			OrderID:           order.ID,
			RefundedBy:        admin.ID,
			RefundAmountCents: order.TotalCents,
			RefundReason:      reason,
			GatewayRefundID:   "rfnd_po_" + ai.RandomHex(6),
			RefundedAt:        now,
			RollbackToFree:    true,
			RefundWindow:      refundWindow,
		})
		if err != nil {
			return nil, err
		}
		s.notifyAndAuditOrderRefunded(ctx, schoolID, admin, res)
		return res, nil
	}

	// 在线支付订单：先确认支付网关就绪，避免在网关未配置时进入 refund_pending
	if s.gateway == nil || !s.gateway.IsConfigured() {
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付网关未就绪，无法发起原路退款")
	}

	// 阶段一（预锁定冻结）：在数据库事务内 FOR UPDATE 校验状态与窗口，推进至 refund_pending 并提交释放行锁
	idemKey := deterministicOrderRefundIdempotencyKey(order.OrderNo)
	pendingOrder, err := s.store.BeginBillingOrderRefund(ctx, repository.BeginBillingOrderRefundInput{
		SchoolID:             schoolID,
		OrderID:              order.ID,
		RefundedBy:           admin.ID,
		RefundAmountCents:    order.TotalCents,
		RefundReason:         reason,
		RefundIdempotencyKey: idemKey,
		RequestedAt:          now,
		RefundWindow:         refundWindow,
	})
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(pendingOrder.RefundIdempotencyKey) != "" {
		idemKey = strings.TrimSpace(pendingOrder.RefundIdempotencyKey)
	}

	// 阶段二（无锁外部退款）：严禁在持有数据库事务/行锁期间发起外部 HTTP 请求
	refundRes, rErr := s.gateway.RefundPayment(
		ctx,
		pendingOrder.OrderNo,
		pendingOrder.ProviderTradeNo,
		pendingOrder.TotalCents,
		reason,
		idemKey,
	)
	if rErr != nil {
		if IsNonRetryableGatewayRejection(rErr) {
			// 阶段三（明确不可重试业务拒绝补偿回滚）：恢复为 paid，避免残留僵尸中间态
			if _, rbErr := s.store.RollbackBillingOrderRefundPending(ctx, schoolID, pendingOrder.ID); rbErr != nil {
				slog.WarnContext(ctx, "billing_order_refund_rollback_failed",
					slog.String("order_id", pendingOrder.ID),
					slog.String("error", rbErr.Error()),
				)
			}
			if s.auditSvc != nil {
				_ = s.auditSvc.Record(ctx, AuditRecordInput{
					SchoolID:     schoolID,
					ActorID:      admin.ID,
					ActorRole:    admin.Role,
					Action:       "billing.order_refund_rejected",
					ResourceType: "school_billing_order",
					ResourceID:   pendingOrder.ID,
					AfterSnapshot: map[string]any{
						"orderNo":              pendingOrder.OrderNo,
						"refundIdempotencyKey": idemKey,
						"gatewayError":         rErr.Error(),
						"status":               "paid",
					},
				})
			}
			return nil, apierror.BadRequest("PAYMENT_GATEWAY_REFUND_REJECTED", "支付通道拒绝原路退款，订单已恢复为已支付状态")
		}
		// 网络超时或 5xx 瞬时异常：保留 refund_pending 与确定性幂等键，由后台补偿任务收敛
		if apiErr, ok := rErr.(*apierror.AppError); ok {
			return nil, apiErr
		}
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付通道原路退款暂未确认，系统将在后台自动核验并完成退款")
	}

	// 阶段三（终态提交）：网关明确成功后提交 refunded、作废凭证并回退套餐；
	// 若终态落库瞬时失败，保留 refund_pending 由后台定时补偿任务幂等收敛。
	res, err := s.store.CompleteBillingOrderRefund(ctx, repository.RefundBillingOrderInput{
		SchoolID:          schoolID,
		OrderID:           pendingOrder.ID,
		RefundedBy:        admin.ID,
		RefundAmountCents: pendingOrder.TotalCents,
		RefundReason:      reason,
		GatewayRefundID:   refundRes.GatewayRefundID,
		RefundedAt:        s.now().UTC(),
		RollbackToFree:    true,
	})
	if err != nil {
		slog.WarnContext(ctx, "billing_order_refund_commit_failed_pending_reconcile",
			slog.String("order_id", pendingOrder.ID),
			slog.String("refund_idempotency_key", idemKey),
			slog.String("gateway_refund_id", refundRes.GatewayRefundID),
			slog.String("error", err.Error()),
		)
		return nil, err
	}

	s.notifyAndAuditOrderRefunded(ctx, schoolID, admin, res)
	return res, nil
}

func (s *BillingService) notifyAndAuditOrderRefunded(
	ctx context.Context,
	schoolID string,
	admin *auth.AuthUser,
	res *repository.RefundBillingOrderResult,
) {
	if s.onQuotaChanged != nil {
		s.onQuotaChanged(schoolID)
	}
	if s.auditSvc != nil && res != nil && res.Order != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      admin.ID,
			ActorRole:    admin.Role,
			Action:       "billing.order_refunded",
			ResourceType: "school_billing_order",
			ResourceID:   res.Order.ID,
			AfterSnapshot: map[string]any{
				"orderNo":           res.Order.OrderNo,
				"refundAmountCents": res.Order.RefundAmountCents,
				"gatewayRefundId":   res.Order.GatewayRefundID,
				"refundReason":      res.Order.RefundReason,
			},
		})
	}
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
// 下单后创建 pending 记录并返回托管收银台会话，仅在异步验签 Webhook 通过后变为 active。
func (s *BillingService) PurchaseFamilyAIPack(
	ctx context.Context,
	user *auth.AuthUser,
	req PurchaseFamilyPackInput,
) (*FamilyAIPackCheckoutResponse, error) {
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
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("家庭加量包存储未就绪")
	}
	if !s.gateway.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "当前环境尚未配置在线支付通道，暂不支持购买家庭 AI 加量包")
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
		if apiErr, ok := err.(*apierror.AppError); ok {
			return nil, apiErr
		}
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
		CheckoutURL:     session.CheckoutURL,
		Status:          "pending",
		PaidAt:          nil,
		ExpiresAt:       expiresAt,
	})
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "billing.family_ai_pack_order_created",
			ResourceType: "family_ai_pack",
			ResourceID:   pack.ID,
			AfterSnapshot: map[string]any{
				"orderNo":       pack.OrderNo,
				"packCode":      pack.PackCode,
				"totalTokens":   pack.TotalTokens,
				"priceCents":    pack.PriceCents,
				"studentUserId": pack.StudentUserID,
				"status":        pack.Status,
			},
		})
	}
	return &FamilyAIPackCheckoutResponse{
		Pack:    pack,
		Session: session,
	}, nil
}

// ConfirmSandboxFamilyAIPack 仅在沙盒网关模式下允许家长确认模拟支付，内部严格走 Webhook 签名验证与幂等激活。
func (s *BillingService) ConfirmSandboxFamilyAIPack(
	ctx context.Context,
	user *auth.AuthUser,
	packID string,
) (*repository.FamilyAIPack, error) {
	if user == nil || strings.TrimSpace(user.Role) != "parent" {
		return nil, apierror.Forbidden("MINOR_PAYMENT_FORBIDDEN", "依据 K-12 未成年人支付保护规范，仅限家长账号操作家庭 AI 加量包")
	}
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("家庭加量包服务未就绪")
	}
	if !s.gateway.IsSandbox() {
		return nil, apierror.Forbidden("SANDBOX_ONLY", "生产环境仅支持通过托管收银台异步回调激活家庭 AI 加量包")
	}
	pack, err := s.store.GetFamilyAIPackByID(ctx, user.SchoolID, user.ID, packID)
	if err != nil {
		return nil, err
	}
	if pack == nil {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "家庭 AI 加量包订单不存在")
	}
	tradeNo := pack.ProviderTradeNo
	if tradeNo == "" {
		tradeNo = "trd_" + ai.RandomHex(6)
	}
	sig := s.gateway.SignWebhook(pack.OrderNo, tradeNo, pack.PriceCents)
	res, err := s.HandlePaymentWebhook(ctx, s.gateway.ProviderName(), PaymentWebhookInput{
		OrderNo:         pack.OrderNo,
		ProviderTradeNo: tradeNo,
		AmountCents:     pack.PriceCents,
		Signature:       sig,
	})
	if err != nil {
		return nil, err
	}
	return res.FamilyPack, nil
}

// CancelFamilyAIPack 严格仅允许家长角色取消归属当前学校与自身的待支付家庭 AI 加量包订单，
// 通过仓储条件更新防止与异步支付成功 Webhook 竞态覆写，并写入审计日志。
func (s *BillingService) CancelFamilyAIPack(
	ctx context.Context,
	user *auth.AuthUser,
	packID string,
) (*repository.FamilyAIPack, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再操作")
	}
	if strings.TrimSpace(user.Role) != "parent" {
		return nil, apierror.Forbidden("MINOR_PAYMENT_FORBIDDEN", "依据 K-12 未成年人支付保护规范，仅限家长账号取消家庭 AI 加量包订单")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "当前家长账号未绑定学校")
	}
	pid := strings.TrimSpace(packID)
	if pid == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "家庭 AI 加量包订单 ID 不能为空")
	}
	if s == nil || s.store == nil {
		return nil, apierror.Internal("家庭加量包服务未就绪")
	}

	cancelled, err := s.store.CancelFamilyAIPack(ctx, schoolID, user.ID, pid)
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "billing.family_ai_pack_order_cancelled",
			ResourceType: "family_ai_pack",
			ResourceID:   cancelled.ID,
			AfterSnapshot: map[string]any{
				"orderNo":    cancelled.OrderNo,
				"packCode":   cancelled.PackCode,
				"priceCents": cancelled.PriceCents,
				"status":     cancelled.Status,
			},
		})
	}
	return cancelled, nil
}

// RefundFamilyAIPack 仅限绑定家长对未使用（used_tokens == 0）且在退款窗口内的生效加量包发起原路退款。
// 采用两阶段状态机：先在数据库事务内 FOR UPDATE 锁定并校验状态、消耗量、在途预占与窗口，
// 原子推进至 refund_pending 冻结额度并释放行锁，再携带持久化幂等键调用外部网关，
// 最终按网关结果原子提交 refunded 或在明确不可重试拒绝时补偿回滚至 active。
func (s *BillingService) RefundFamilyAIPack(
	ctx context.Context,
	user *auth.AuthUser,
	packID string,
	req RefundFamilyPackRequest,
) (*repository.FamilyAIPack, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再操作")
	}
	if strings.TrimSpace(user.Role) != "parent" {
		return nil, apierror.Forbidden("MINOR_PAYMENT_FORBIDDEN", "依据 K-12 未成年人支付保护规范，仅限家长账号申请家庭 AI 加量包退款")
	}
	if s == nil || s.store == nil || s.gateway == nil {
		return nil, apierror.Internal("家庭加量包服务未就绪")
	}
	if !s.gateway.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "当前环境尚未配置在线支付通道，无法发起原路退款")
	}

	now := s.now().UTC()
	windowDays := s.familyPackRefundWindowDays
	if windowDays <= 0 {
		windowDays = 7
	}
	refundWindow := time.Duration(windowDays) * 24 * time.Hour

	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "家长申请未消耗家庭 AI 加量包原路退款"
	}

	// 阶段一（预锁定冻结）：在事务内 FOR UPDATE 校验状态、used_tokens == 0、无活跃预占与退款窗口，
	// 推进至 refund_pending 并持久化确定性 refund_idempotency_key 后提交释放行锁。
	pendingPack, err := s.store.BeginFamilyAIPackRefund(ctx, repository.BeginFamilyAIPackRefundInput{
		SchoolID:     user.SchoolID,
		ParentUserID: user.ID,
		PackID:       packID,
		RefundReason: reason,
		RequestedAt:  now,
		RefundWindow: refundWindow,
	})
	if err != nil {
		return nil, err
	}
	idemKey := strings.TrimSpace(pendingPack.RefundIdempotencyKey)
	if idemKey == "" {
		idemKey = deterministicFamilyPackRefundIdempotencyKey(pendingPack.OrderNo)
	}

	// 阶段二（无锁外部退款）：严禁在持有数据库事务/行锁期间发起外部 HTTP 请求
	refundRes, rErr := s.gateway.RefundPayment(
		ctx,
		pendingPack.OrderNo,
		pendingPack.ProviderTradeNo,
		pendingPack.PriceCents,
		reason,
		idemKey,
	)
	if rErr != nil {
		if IsNonRetryableGatewayRejection(rErr) {
			// 阶段三（明确不可重试业务拒绝补偿回滚）：恢复为 active，避免残留僵尸中间态
			if _, rbErr := s.store.RollbackFamilyAIPackRefundPending(ctx, user.SchoolID, user.ID, pendingPack.ID); rbErr != nil {
				slog.WarnContext(ctx, "family_pack_refund_rollback_failed",
					slog.String("pack_id", pendingPack.ID),
					slog.String("error", rbErr.Error()),
				)
			}
			if s.auditSvc != nil {
				_ = s.auditSvc.Record(ctx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "billing.family_ai_pack_refund_rejected",
					ResourceType: "family_ai_pack",
					ResourceID:   pendingPack.ID,
					AfterSnapshot: map[string]any{
						"orderNo":              pendingPack.OrderNo,
						"refundIdempotencyKey": idemKey,
						"gatewayError":         rErr.Error(),
						"status":               "active",
					},
				})
			}
			return nil, apierror.BadRequest("PAYMENT_GATEWAY_REFUND_REJECTED", "支付通道拒绝原路退款，家庭 AI 加量包已恢复为生效状态")
		}
		// 网络超时或 5xx 瞬时异常：保留 refund_pending 由后台定时补偿任务收敛
		if apiErr, ok := rErr.(*apierror.AppError); ok {
			return nil, apiErr
		}
		return nil, apierror.ServiceUnavailable("PAYMENT_GATEWAY_ERROR", "支付通道原路退款暂未确认，系统将在后台自动核验并完成退款")
	}

	// 阶段三（终态提交）：网关明确成功后提交 refunded；若落库瞬时失败，保留 refund_pending 由后台补偿收敛
	refunded, err := s.store.CompleteFamilyAIPackRefund(ctx, repository.RefundFamilyAIPackInput{
		SchoolID:        user.SchoolID,
		ParentUserID:    user.ID,
		PackID:          pendingPack.ID,
		RefundReason:    reason,
		GatewayRefundID: refundRes.GatewayRefundID,
		RefundedAt:      s.now().UTC(),
	})
	if err != nil {
		slog.WarnContext(ctx, "family_pack_refund_commit_failed_pending_reconcile",
			slog.String("pack_id", pendingPack.ID),
			slog.String("refund_idempotency_key", idemKey),
			slog.String("gateway_refund_id", refundRes.GatewayRefundID),
			slog.String("error", err.Error()),
		)
		return nil, err
	}

	if s.onQuotaChanged != nil {
		s.onQuotaChanged(user.SchoolID)
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "billing.family_ai_pack_refunded",
			ResourceType: "family_ai_pack",
			ResourceID:   refunded.ID,
			AfterSnapshot: map[string]any{
				"orderNo":         refunded.OrderNo,
				"gatewayRefundId": refunded.GatewayRefundID,
				"refundReason":    refunded.RefundReason,
			},
		})
	}
	return refunded, nil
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

func (s *BillingService) ReserveFamilyAIPackTokens(
	ctx context.Context,
	schoolID, userID, role, requestID string,
	estimatedTokens int64,
	ttl time.Duration,
	now time.Time,
) (string, bool, error) {
	if s == nil || s.store == nil {
		return "", false, nil
	}
	return s.store.ReserveFamilyAIPackTokens(ctx, repository.ReserveFamilyAIPackInput{
		SchoolID:        schoolID,
		UserID:          userID,
		UserRole:        role,
		RequestID:       requestID,
		EstimatedTokens: estimatedTokens,
		TTL:             ttl,
		Now:             now,
	})
}

func (s *BillingService) ReleaseFamilyAIPackReservation(ctx context.Context, reservationID string) error {
	if s == nil || s.store == nil {
		return nil
	}
	return s.store.ReleaseFamilyAIPackReservation(ctx, reservationID)
}

func (s *BillingService) DeductFamilyAIPackTokens(ctx context.Context, in repository.DeductFamilyAIPackInput) (int64, error) {
	if s == nil || s.store == nil {
		return 0, nil
	}
	return s.store.DeductFamilyAIPackTokens(ctx, in)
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
