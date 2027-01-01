package handler

import (
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	defaultBillingWebhookIPRateLimit       = 30
	defaultBillingWebhookProviderRateLimit = 120
	defaultBillingWebhookRateWindow        = time.Minute
)

// AIAdminHandler exposes school-isolated AI cost analytics and quota policy management APIs for administrators.
type AIAdminHandler struct {
	baseHandler
	svc                    *service.AIMeteringService
	billingSvc             *service.BillingService
	webhookIPLimiter       *middleware.BoundedRateLimiter
	webhookProviderLimiter *middleware.BoundedRateLimiter
}

func NewAIAdminHandler(svc *service.AIMeteringService, authenticator *auth.Authenticator, isProd bool) *AIAdminHandler {
	return &AIAdminHandler{
		baseHandler:            newBaseHandler(authenticator, isProd),
		svc:                    svc,
		webhookIPLimiter:       middleware.NewBoundedRateLimiter(defaultBillingWebhookIPRateLimit, defaultBillingWebhookRateWindow, middleware.DefaultMaxRateLimitEntries),
		webhookProviderLimiter: middleware.NewBoundedRateLimiter(defaultBillingWebhookProviderRateLimit, defaultBillingWebhookRateWindow, middleware.DefaultMaxRateLimitEntries),
	}
}

// SetWebhookRateLimiters 允许测试或外部装配自定义支付回调限流器（按客户端 IP 与 provider 维度）。
func (h *AIAdminHandler) SetWebhookRateLimiters(ipLimiter, providerLimiter *middleware.BoundedRateLimiter) {
	if h == nil {
		return
	}
	if ipLimiter != nil {
		h.webhookIPLimiter = ipLimiter
	}
	if providerLimiter != nil {
		h.webhookProviderLimiter = providerLimiter
	}
}

func (h *AIAdminHandler) SetBillingService(billingSvc *service.BillingService) {
	if h != nil {
		h.billingSvc = billingSvc
	}
}

func (h *AIAdminHandler) RegisterRoutes(api *gin.RouterGroup) {
	adminOnly := h.authenticator.RequireAuth("admin")
	g := api.Group("/admin/ai", adminOnly)
	{
		g.GET("/usage/summary", h.getUsageSummary)
		g.GET("/quotas", h.listQuotas)
		g.PUT("/quotas", h.upsertQuota)
		g.DELETE("/quotas/:role", h.deleteQuota)
		g.GET("/plan", h.getSchoolPlan)
		g.PUT("/plan", h.upsertSchoolPlan)
		g.POST("/plan/schedule-change", h.schedulePlanChange)
		g.DELETE("/plan/schedule-change", h.revokeScheduledPlanChange)
		g.GET("/quota-requests", h.listQuotaExpansionRequests)
		g.PATCH("/quota-requests/:id", h.reviewQuotaExpansionRequest)

		// 校园透明定价、双轨结账、生命周期变档/取消/退款、发票抬头与凭证中心
		g.GET("/billing/catalog", h.getBillingCatalog)
		g.POST("/billing/preview", h.previewSchoolOrder)
		g.GET("/billing/orders", h.listBillingOrders)
		g.GET("/billing/orders/:id", h.getBillingOrder)
		g.POST("/billing/checkout", h.createOnlineCheckout)
		g.POST("/billing/orders/:id/pay", h.completeOnlineOrder)
		g.POST("/billing/orders/:id/cancel", h.cancelBillingOrder)
		g.POST("/billing/orders/:id/refund", h.refundBillingOrder)
		g.POST("/billing/po", h.createCorporatePO)
		g.POST("/billing/orders/:id/proof", h.submitCorporateProof)
		// 生产环境与默认配置下严格返回 403 并写入安全审计日志；仅非生产显式沙盒开关允许受控模拟
		g.POST("/billing/orders/:id/confirm", h.confirmCorporateOrderSandbox)
		g.GET("/billing/orders/:id/voucher", h.getOrderVoucher)
		g.GET("/billing/invoice-profile", h.getInvoiceProfile)
		g.PUT("/billing/invoice-profile", h.upsertInvoiceProfile)
	}

	// 独立平台财务审核路由组：仅平台财务角色（platform_finance）或显式财务白名单可访问，严禁普通学校 admin 访问
	platformFinanceOnly := h.authenticator.RequirePlatformFinance(func(c *gin.Context, user *auth.AuthUser) {
		if h != nil && h.billingSvc != nil {
			h.billingSvc.RecordSecurityAudit(c.Request.Context(), user, "billing.platform_finance_access_denied", "school_billing_order", strings.TrimSpace(c.Param("id")), map[string]any{
				"method": c.Request.Method,
				"path":   c.FullPath(),
			})
		}
	})
	pf := api.Group("/platform/finance/billing", platformFinanceOnly)
	{
		pf.GET("/corporate-orders", h.listPlatformFinanceCorporateOrders)
		pf.POST("/corporate-orders/:id/confirm", h.confirmPlatformFinanceCorporateOrder)
		pf.POST("/corporate-orders/:id/reject-proof", h.rejectPlatformFinanceCorporateProof)
	}

	// 可插拔支付通道签名回调（按客户端 IP + provider 维度限流，防高频探测与重放）
	api.POST("/billing/webhook/:provider", h.paymentWebhookRateLimitMiddleware(), h.handlePaymentWebhook)
}

func (h *AIAdminHandler) paymentWebhookRateLimitMiddleware() gin.HandlerFunc {
	return middleware.RateLimitMiddleware(middleware.RateLimitConfig{
		Scope:         "billing-webhook",
		IPLimiter:     h.webhookIPLimiter,
		TargetLimiter: h.webhookProviderLimiter,
		TargetKey: func(c *gin.Context) string {
			return strings.ToLower(strings.TrimSpace(c.Param("provider")))
		},
		Message: "支付回调请求过于频繁，请稍后再试",
	})
}

func parseOptionalTimeOrDate(raw string, endOfDay bool) (*time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if t, err := time.Parse(time.RFC3339, trimmed); err == nil {
		u := t.UTC()
		return &u, nil
	}
	if t, err := time.Parse("2006-01-02", trimmed); err == nil {
		u := t.UTC()
		if endOfDay {
			u = u.Add(24*time.Hour - time.Nanosecond)
		}
		return &u, nil
	}
	return nil, apierror.BadRequest("INVALID_TIME_RANGE", "时间格式无效，请使用 RFC3339 或 YYYY-MM-DD 格式")
}

func firstNonEmptyQuery(c *gin.Context, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(c.Query(k)); v != "" {
			return v
		}
	}
	return ""
}

func (h *AIAdminHandler) getUsageSummary(c *gin.Context) {
	admin := h.currentUser(c)

	fromTime, err := parseOptionalTimeOrDate(c.Query("from"), false)
	if err != nil {
		h.writeError(c, err)
		return
	}
	toTime, err := parseOptionalTimeOrDate(c.Query("to"), true)
	if err != nil {
		h.writeError(c, err)
		return
	}

	filter := repository.AIUsageFilter{
		SchoolID:  firstNonEmptyQuery(c, "schoolId", "school_id"),
		UserID:    firstNonEmptyQuery(c, "userId", "user_id"),
		Role:      strings.TrimSpace(c.Query("role")),
		Endpoint:  strings.TrimSpace(c.Query("endpoint")),
		Provider:  strings.TrimSpace(c.Query("provider")),
		Model:     strings.TrimSpace(c.Query("model")),
		KeySource: firstNonEmptyQuery(c, "keySource", "key_source"),
		From:      fromTime,
		To:        toTime,
	}

	report, err := h.svc.QueryUsageReport(c.Request.Context(), admin, filter)
	h.writeJSON(c, http.StatusOK, report, err)
}

func (h *AIAdminHandler) listQuotas(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	res, err := h.svc.ListQuotaPolicies(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) upsertQuota(c *gin.Context) {
	admin := h.currentUser(c)
	var in service.UpsertQuotaPolicyRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	policy, err := h.svc.UpsertQuotaPolicy(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"policy": policy}, err)
}

func (h *AIAdminHandler) deleteQuota(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	role := strings.TrimSpace(c.Param("role"))
	err := h.svc.DeleteQuotaPolicy(c.Request.Context(), admin, reqSchool, role)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true, "role": role}, err)
}

func (h *AIAdminHandler) getSchoolPlan(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	res, err := h.svc.GetSchoolPlanOverview(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) upsertSchoolPlan(c *gin.Context) {
	admin := h.currentUser(c)
	var in service.UpsertSchoolPlanRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	plan, err := h.svc.UpsertSchoolPlan(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"plan": plan}, err)
}

func (h *AIAdminHandler) listQuotaExpansionRequests(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	status := strings.TrimSpace(c.Query("status"))
	items, err := h.svc.ListSchoolQuotaExpansionRequests(c.Request.Context(), admin, reqSchool, status)
	h.writeJSON(c, http.StatusOK, gin.H{"requests": items}, err)
}

func (h *AIAdminHandler) reviewQuotaExpansionRequest(c *gin.Context) {
	admin := h.currentUser(c)
	requestID := strings.TrimSpace(c.Param("id"))
	var in service.ReviewQuotaExpansionRequestInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.ReviewQuotaExpansionRequest(c.Request.Context(), admin, requestID, in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) requireBillingSvc(c *gin.Context) bool {
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "校园账单服务暂未启用"))
		return false
	}
	return true
}

func (h *AIAdminHandler) getBillingCatalog(c *gin.Context) {
	payload := gin.H{
		"tiers":    service.DefaultSchoolPricingCatalog(),
		"currency": "CNY",
	}
	if h != nil && h.billingSvc != nil {
		payload["gateway"] = h.billingSvc.GatewayMeta()
	}
	c.JSON(http.StatusOK, payload)
}

func (h *AIAdminHandler) previewSchoolOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.SchoolOrderPreviewInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	preview, err := h.billingSvc.PreviewSchoolOrder(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"preview": preview}, err)
}

func (h *AIAdminHandler) getBillingOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	order, err := h.billingSvc.GetSchoolBillingOrder(c.Request.Context(), admin, reqSchool, strings.TrimSpace(c.Param("id")))
	h.writeJSON(c, http.StatusOK, gin.H{"order": order}, err)
}

func (h *AIAdminHandler) cancelBillingOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.CancelBillingOrderInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	order, err := h.billingSvc.CancelBillingOrder(c.Request.Context(), admin, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, gin.H{"order": order}, err)
}

func (h *AIAdminHandler) refundBillingOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.RefundBillingOrderRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.billingSvc.RefundBillingOrder(c.Request.Context(), admin, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) schedulePlanChange(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.SchedulePlanChangeRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	plan, err := h.billingSvc.SchedulePlanChange(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"plan": plan}, err)
}

func (h *AIAdminHandler) revokeScheduledPlanChange(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	plan, err := h.billingSvc.RevokeScheduledPlanChange(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, gin.H{"plan": plan}, err)
}

func (h *AIAdminHandler) listBillingOrders(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	orders, err := h.billingSvc.ListSchoolBillingOrders(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, gin.H{"orders": orders}, err)
}

func (h *AIAdminHandler) createOnlineCheckout(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.CreateSchoolCheckoutInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.billingSvc.CreateOnlineCheckoutOrder(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *AIAdminHandler) completeOnlineOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.ConfirmBillingOrderInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.billingSvc.CompleteOnlineOrder(c.Request.Context(), admin, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) createCorporatePO(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.CreateCorporatePOInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.billingSvc.CreateCorporatePOOrder(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *AIAdminHandler) submitCorporateProof(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.SubmitCorporateProofInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	order, err := h.billingSvc.SubmitCorporatePaymentProof(c.Request.Context(), admin, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, gin.H{"order": order}, err)
}

func (h *AIAdminHandler) confirmCorporateOrderSandbox(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.ConfirmBillingOrderInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.billingSvc.ConfirmCorporateOrderSandbox(c.Request.Context(), admin, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) listPlatformFinanceCorporateOrders(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	actor := h.currentUser(c)
	filter := service.ListCorporatePOReviewFilter{
		SchoolID: firstNonEmptyQuery(c, "schoolId", "school_id"),
		Status:   strings.TrimSpace(c.Query("status")),
		Limit:    parsePositiveIntQuery(c, "limit", 50),
	}
	orders, err := h.billingSvc.ListPlatformFinanceCorporateOrders(c.Request.Context(), actor, filter)
	h.writeJSON(c, http.StatusOK, gin.H{"orders": orders}, err)
}

func (h *AIAdminHandler) confirmPlatformFinanceCorporateOrder(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	actor := h.currentUser(c)
	var in service.ConfirmBillingOrderInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.billingSvc.ConfirmCorporateOrder(c.Request.Context(), actor, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) rejectPlatformFinanceCorporateProof(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	actor := h.currentUser(c)
	var in service.RejectCorporateProofInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	order, err := h.billingSvc.RejectCorporatePaymentProof(c.Request.Context(), actor, strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, gin.H{"order": order}, err)
}

func (h *AIAdminHandler) getOrderVoucher(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	voucher, order, profile, err := h.billingSvc.GetOrderVoucher(c.Request.Context(), admin, reqSchool, strings.TrimSpace(c.Param("id")))
	h.writeJSON(c, http.StatusOK, gin.H{
		"voucher":        voucher,
		"order":          order,
		"invoiceProfile": profile,
	}, err)
}

func (h *AIAdminHandler) getInvoiceProfile(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	profile, err := h.billingSvc.GetInvoiceProfile(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, gin.H{"invoiceProfile": profile}, err)
}

func (h *AIAdminHandler) upsertInvoiceProfile(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	admin := h.currentUser(c)
	var in service.UpsertInvoiceProfileRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	profile, err := h.billingSvc.UpsertInvoiceProfile(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"invoiceProfile": profile}, err)
}

func firstNonEmptyHeader(c *gin.Context, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(c.GetHeader(k)); v != "" {
			return v
		}
	}
	return ""
}

func (h *AIAdminHandler) handlePaymentWebhook(c *gin.Context) {
	if !h.requireBillingSvc(c) {
		return
	}
	var in service.PaymentWebhookInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	if strings.TrimSpace(in.Signature) == "" {
		in.Signature = firstNonEmptyHeader(c, "Stripe-Signature", "X-Webhook-Signature")
	}
	if strings.TrimSpace(in.Timestamp) == "" {
		in.Timestamp = firstNonEmptyHeader(c, "X-Webhook-Timestamp")
	}
	res, err := h.billingSvc.HandlePaymentWebhook(c.Request.Context(), strings.TrimSpace(c.Param("provider")), in)
	h.writeJSON(c, http.StatusOK, res, err)
}
