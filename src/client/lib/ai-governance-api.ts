import { requestJson } from "./api";

export const AI_QUOTA_ROLES = ["*", "teacher", "student", "parent", "admin"] as const;
export type AIQuotaRole = (typeof AI_QUOTA_ROLES)[number];

export type SchoolPlanCode = "free" | "trial" | "campus_standard" | "campus_pro";
export type SchoolPlanStatus = "active" | "trialing" | "expired" | "suspended";
export type QuotaExpansionStatus = "pending" | "approved" | "rejected";

export interface SchoolPlanSummary {
  planCode: SchoolPlanCode | string;
  planName: string;
  status: SchoolPlanStatus | string;
  maxSeats: number;
  defaultDailyTokenLimit: number;
  trialEndsAt?: string | null;
  isDefault?: boolean;
}

export interface SchoolPlanRecord extends SchoolPlanSummary {
  schoolId: string;
  billingCycle?: "monthly" | "annual" | string;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  unitPriceCents?: number;
  currency?: string;
  cancelAtPeriodEnd?: boolean;
  scheduledPlanTier?: SchoolPlanCode | string | null;
  scheduledSeatLimit?: number | null;
  scheduledBillingCycle?: BillingCycle | string | null;
  scheduledChangeRequestedAt?: string | null;
  scheduledChangeRequestedBy?: string | null;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PaymentGatewayMeta {
  provider: string;
  isSandbox: boolean;
  onlineCheckoutEnabled: boolean;
}

export interface SchoolOrderPreview {
  planCode: SchoolPlanCode | string;
  planName: string;
  billingCycle: BillingCycle;
  seatCount: number;
  dailyTokenLimit: number;
  unitPriceCents: number;
  subtotalCents: number;
  discountCents: number;
  prorationApplied: boolean;
  prorationMode: "none" | "same_cycle_prorate" | "cycle_switch_credit" | string;
  prorationCreditCents: number;
  prorationRemainingDays: number;
  prorationTotalDays: number;
  currentPlanCode?: string;
  currentSeatCount?: number;
  currentPeriodEnd?: string | null;
  keepPeriodEnd: boolean;
  estimatedPeriodStart: string;
  estimatedPeriodEnd: string;
  totalCents: number;
  currency: string;
  isDowngradeHint?: boolean;
}

export type BillingCycle = "monthly" | "annual";
export type BillingPaymentMethod = "online" | "corporate_po";
export type BillingOrderStatus =
  | "pending_payment"
  | "quote_issued"
  | "proof_submitted"
  | "paid"
  | "cancelled"
  | "refunded";
export type InvoiceType = "vat_normal" | "vat_special" | "electronic_receipt";

export interface SchoolPlanPricingTier {
  planCode: SchoolPlanCode;
  planName: string;
  tagline: string;
  monthlyPricePerSeatCents: number;
  annualPricePerSeatCents: number;
  minSeats: number;
  defaultSeats: number;
  maxAllowedSeats: number;
  includedDailyTokensPerSeat: number;
  defaultDailyTokenLimit: number;
  currency: string;
  requiresCheckout: boolean;
  recommended?: boolean;
  features: string[];
}

export interface SchoolBillingOrder {
  id: string;
  schoolId: string;
  orderNo: string;
  planCode: SchoolPlanCode | string;
  planName: string;
  billingCycle: BillingCycle;
  seatCount: number;
  dailyTokenLimit: number;
  unitPriceCents: number;
  subtotalCents: number;
  discountCents: number;
  prorationCreditCents?: number;
  prorationRemainingDays?: number;
  prorationDetail?: Record<string, unknown>;
  totalCents: number;
  currency: string;
  paymentMethod: BillingPaymentMethod;
  paymentProvider: string;
  providerTradeNo?: string;
  checkoutUrl?: string;
  status: BillingOrderStatus;
  quoteNo?: string;
  paymentProofRef?: string;
  paymentProofNote?: string;
  buyerUserId?: string | null;
  buyerName?: string;
  confirmedBy?: string | null;
  paidAt?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  cancelledAt?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string;
  refundedAt?: string | null;
  refundedBy?: string | null;
  refundAmountCents?: number;
  refundReason?: string;
  gatewayRefundId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolInvoiceProfile {
  schoolId: string;
  title: string;
  taxId: string;
  invoiceType: InvoiceType;
  bankName: string;
  bankAccount: string;
  addressPhone: string;
  recipientEmail: string;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface SchoolBillingVoucher {
  id: string;
  schoolId: string;
  orderId: string;
  voucherNo: string;
  voucherType: "receipt" | "invoice" | "quote";
  invoiceTitle: string;
  taxId: string;
  amountCents: number;
  currency: string;
  status: "issued" | "void" | "voided";
  issuedAt: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface SchoolCheckoutResponse {
  order: SchoolBillingOrder;
  plan?: SchoolPlanRecord | null;
  voucher?: SchoolBillingVoucher | null;
  session?: {
    provider: string;
    providerTradeNo: string;
    checkoutUrl?: string;
    signature?: string;
    mode?: "live" | "sandbox" | string;
  } | null;
}

export interface FamilyAIPackCheckoutResponse {
  pack: FamilyAIPackRecord;
  session?: {
    provider: string;
    providerTradeNo: string;
    checkoutUrl?: string;
    signature?: string;
    mode?: "live" | "sandbox" | string;
  } | null;
}

export interface FamilyAIPackOffer {
  packCode: "family_boost_200k" | "family_boost_600k" | "family_term_2m" | string;
  packName: string;
  description: string;
  totalTokens: number;
  priceCents: number;
  currency: string;
  validDays: number;
  recommended?: boolean;
  highlights: string[];
}

export interface FamilyAIPackRecord {
  id: string;
  schoolId: string;
  parentUserId: string;
  studentUserId?: string | null;
  orderNo: string;
  packCode: string;
  packName: string;
  totalTokens: number;
  usedTokens: number;
  remainingTokens: number;
  priceCents: number;
  currency: string;
  paymentProvider: string;
  providerTradeNo?: string;
  checkoutUrl?: string;
  status: "pending" | "active" | "exhausted" | "expired" | "refunded";
  paidAt?: string | null;
  expiresAt: string;
  refundedAt?: string | null;
  refundReason?: string;
  gatewayRefundId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolPlanOverviewResponse {
  plan: SchoolPlanRecord;
  activeSeats: number;
  todayPlatformTokens: number;
  pendingRequestsCount: number;
}

export interface UpsertSchoolPlanInput {
  planCode: SchoolPlanCode;
  planName?: string;
  maxSeats: number;
  defaultDailyTokenLimit: number;
  trialEndsAt?: string | null;
  status?: SchoolPlanStatus;
}

export interface QuotaExpansionRequestItem {
  id: string;
  schoolId: string;
  requesterId: string;
  requesterName: string;
  requesterRole: string;
  targetRole: string;
  currentDailyLimit: number;
  requestedExtraTokens: number;
  reason: string;
  status: QuotaExpansionStatus;
  requestDay: string;
  approvedDailyLimit?: number | null;
  reviewerId?: string | null;
  reviewerNote?: string;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubmitQuotaExpansionInput {
  targetRole?: AIQuotaRole;
  requestedExtraTokens?: number;
  reason?: string;
}

export interface SubmitQuotaExpansionResponse {
  request: QuotaExpansionRequestItem;
  deduplicated: boolean;
  notifiedCount: number;
}

export interface ReviewQuotaExpansionInput {
  status: "approved" | "rejected";
  applyQuotaUpdate?: boolean;
  newDailyTokenLimit?: number;
  reviewerNote?: string;
}

export interface ReviewQuotaExpansionResponse {
  request: QuotaExpansionRequestItem;
  updatedPolicy?: AIQuotaPolicy | null;
}

export interface MyAIQuotaResponse {
  role: string;
  policyRole: string;
  enabled: boolean;
  unlimited: boolean;
  dailyTokenLimit: number;
  todayPlatformTokens: number;
  remainingTokens: number | null;
  exceeded: boolean;
  rpmLimit: number;
  maxConcurrent: number;
  resetAt: string;
  degraded?: boolean;
  canUsePersonalByok?: boolean;
  schoolPlan?: SchoolPlanSummary | null;
  pendingExpansionRequest?: QuotaExpansionRequestItem | null;
  familyPackRemainingTokens?: number;
  familyPackActiveCount?: number;
}

export interface AIUsageFilterParams {
  from?: string;
  to?: string;
  role?: string;
  model?: string;
  keySource?: string;
  endpoint?: string;
  provider?: string;
}

export interface AIUsageSummary {
  totalRequests: number;
  successCount: number;
  fallbackCount: number;
  errorCount: number;
  errorRate: number;
  fallbackRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  cachedTokenRatio?: number;
  reasoningTokenRatio?: number;
  platformTokens: number;
  byokTokens: number;
  byokRatio: number;
  estimatedCostMicros?: number;
  platformEstimatedCostMicros?: number;
  byokEstimatedCostMicros?: number;
  unpricedRequests?: number;
  unpricedModels?: string[];
  estimatedCount: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  avgTtftMs: number;
  p95TtftMs: number;
}

export interface AIUsageEndpointBreakdown {
  endpoint: string;
  requests: number;
  errorCount: number;
  totalTokens: number;
  avgLatencyMs: number;
  avgTtftMs: number;
}

export interface AIUsageModelBreakdown {
  provider: string;
  model: string;
  requests: number;
  errorCount: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  estimatedCostMicros?: number;
  pricingConfigured?: boolean;
}

export interface AIUsageRoleBreakdown {
  role: string;
  requests: number;
  errorCount: number;
  totalTokens: number;
}

export interface AIUsageKeySourceBreakdown {
  keySource: string;
  requests: number;
  totalTokens: number;
}

export interface AIUsageDailyPoint {
  date: string;
  requests: number;
  errorCount: number;
  totalTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  platformTokens: number;
  byokTokens: number;
  estimatedCostMicros?: number;
  platformEstimatedCostMicros?: number;
  byokEstimatedCostMicros?: number;
}

export interface AIUsageReport {
  summary: AIUsageSummary;
  byEndpoint: AIUsageEndpointBreakdown[];
  byModel: AIUsageModelBreakdown[];
  byRole: AIUsageRoleBreakdown[];
  byKeySource: AIUsageKeySourceBreakdown[];
  dailyTrend: AIUsageDailyPoint[];
}

export interface AIQuotaPolicy {
  id: string;
  schoolId: string;
  role: AIQuotaRole;
  dailyTokenLimit: number;
  rpmLimit: number;
  maxConcurrent: number;
  enabled: boolean;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuotaPoliciesResponse {
  schoolId: string;
  todayPlatformTokens: number;
  policies: AIQuotaPolicy[];
}

export interface UpsertQuotaPolicyInput {
  role: AIQuotaRole;
  dailyTokenLimit: number;
  rpmLimit: number;
  maxConcurrent: number;
  enabled: boolean;
}

export type QuotaValidationErrorKey =
  | "validationInvalidRole"
  | "validationDailyTokenLimit"
  | "validationRpmLimit"
  | "validationMaxConcurrent";

/**
 * 提交前校验角色配额策略边界条件，与后端 AIMeteringService.UpsertQuotaPolicy 保持严格一致：
 * - role ∈ {"*", "teacher", "student", "parent", "admin"}
 * - dailyTokenLimit >= 0（整数，0 代表不限制）
 * - rpmLimit ∈ [1, 10000]（整数）
 * - maxConcurrent ∈ [1, 500]（整数）
 */
export function validateQuotaPolicyInput(input: {
  role: string;
  dailyTokenLimit: number;
  rpmLimit: number;
  maxConcurrent: number;
}): QuotaValidationErrorKey | null {
  if (!(AI_QUOTA_ROLES as readonly string[]).includes(input.role)) {
    return "validationInvalidRole";
  }
  if (!Number.isInteger(input.dailyTokenLimit) || input.dailyTokenLimit < 0) {
    return "validationDailyTokenLimit";
  }
  if (!Number.isInteger(input.rpmLimit) || input.rpmLimit < 1 || input.rpmLimit > 10000) {
    return "validationRpmLimit";
  }
  if (
    !Number.isInteger(input.maxConcurrent) ||
    input.maxConcurrent < 1 ||
    input.maxConcurrent > 500
  ) {
    return "validationMaxConcurrent";
  }
  return null;
}

/** 查询当前登录用户所属学校与自身角色生效的聚合平台配额状态。 */
export function fetchMyAIQuota(signal?: AbortSignal): Promise<MyAIQuotaResponse> {
  return requestJson<MyAIQuotaResponse>("/ai/quota/me", {
    method: "GET",
    signal,
  });
}

/** 管理员查询本校 AI 用量汇总报表（不传递 schoolId，严格依赖服务端同校隔离）。 */
export function fetchAdminAIUsageSummary(
  filter: AIUsageFilterParams = {},
  signal?: AbortSignal,
): Promise<AIUsageReport> {
  const params = new URLSearchParams();
  if (filter.from?.trim()) params.set("from", filter.from.trim());
  if (filter.to?.trim()) params.set("to", filter.to.trim());
  if (filter.role?.trim()) params.set("role", filter.role.trim());
  if (filter.model?.trim()) params.set("model", filter.model.trim());
  if (filter.keySource?.trim()) params.set("keySource", filter.keySource.trim());
  if (filter.endpoint?.trim()) params.set("endpoint", filter.endpoint.trim());
  if (filter.provider?.trim()) params.set("provider", filter.provider.trim());
  const qs = params.toString();
  return requestJson<AIUsageReport>(
    `/admin/ai/usage/summary${qs ? `?${qs}` : ""}`,
    { method: "GET", signal },
  );
}

/** 管理员获取本校角色配额策略列表与今日全校平台 Token 消耗。 */
export function fetchAdminAIQuotas(signal?: AbortSignal): Promise<QuotaPoliciesResponse> {
  return requestJson<QuotaPoliciesResponse>("/admin/ai/quotas", {
    method: "GET",
    signal,
  });
}

/** 管理员新增或更新角色配额策略（不传递 schoolId，严格依赖服务端同校隔离）。 */
export function upsertAdminAIQuota(
  input: UpsertQuotaPolicyInput,
): Promise<{ policy: AIQuotaPolicy }> {
  return requestJson<{ policy: AIQuotaPolicy }>("/admin/ai/quotas", {
    method: "PUT",
    body: JSON.stringify({
      role: input.role,
      dailyTokenLimit: input.dailyTokenLimit,
      rpmLimit: input.rpmLimit,
      maxConcurrent: input.maxConcurrent,
      enabled: input.enabled,
    }),
  });
}

/** 管理员删除指定角色的配额策略并恢复默认。 */
export function deleteAdminAIQuota(
  role: AIQuotaRole,
): Promise<{ deleted: boolean; role: string }> {
  return requestJson<{ deleted: boolean; role: string }>(
    `/admin/ai/quotas/${encodeURIComponent(role)}`,
    { method: "DELETE" },
  );
}

/** 校内成员一键提交 AI 配额扩容申请（同 UTC 自然日内自动幂等防重）。 */
export function submitQuotaExpansionRequest(
  input: SubmitQuotaExpansionInput = {},
): Promise<SubmitQuotaExpansionResponse> {
  return requestJson<SubmitQuotaExpansionResponse>("/ai/quota/requests", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 查询当前登录用户提交的扩容申请历史。 */
export function fetchMyQuotaExpansionRequests(
  signal?: AbortSignal,
): Promise<{ requests: QuotaExpansionRequestItem[] }> {
  return requestJson<{ requests: QuotaExpansionRequestItem[] }>("/ai/quota/requests/me", {
    method: "GET",
    signal,
  });
}

/** 管理员获取本校套餐档位、活跃席位、当日 AI 额度消耗及待审批申请数。 */
export function fetchAdminSchoolPlan(
  signal?: AbortSignal,
): Promise<SchoolPlanOverviewResponse> {
  return requestJson<SchoolPlanOverviewResponse>("/admin/ai/plan", {
    method: "GET",
    signal,
  });
}

/** 管理员更新本校轻量套餐档位与容量参数。 */
export function upsertAdminSchoolPlan(
  input: UpsertSchoolPlanInput,
): Promise<{ plan: SchoolPlanRecord }> {
  return requestJson<{ plan: SchoolPlanRecord }>("/admin/ai/plan", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

/** 管理员获取本校成员扩容申请列表。 */
export function fetchAdminQuotaExpansionRequests(
  status?: QuotaExpansionStatus | "all",
  signal?: AbortSignal,
): Promise<{ requests: QuotaExpansionRequestItem[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return requestJson<{ requests: QuotaExpansionRequestItem[] }>(
    `/admin/ai/quota-requests${qs}`,
    { method: "GET", signal },
  );
}

/** 管理员审批成员扩容申请，批准时可自动回写角色日配额并实时生效。 */
export function reviewAdminQuotaExpansionRequest(
  requestId: string,
  input: ReviewQuotaExpansionInput,
): Promise<ReviewQuotaExpansionResponse> {
  return requestJson<ReviewQuotaExpansionResponse>(
    `/admin/ai/quota-requests/${encodeURIComponent(requestId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

/** 管理员获取校园透明定价目录及支付网关能力元数据。 */
export function fetchAdminBillingCatalog(
  signal?: AbortSignal,
): Promise<{ tiers: SchoolPlanPricingTier[]; currency: string; gateway?: PaymentGatewayMeta }> {
  return requestJson<{ tiers: SchoolPlanPricingTier[]; currency: string; gateway?: PaymentGatewayMeta }>(
    "/admin/ai/billing/catalog",
    { method: "GET", signal },
  );
}

/** 管理员实时预估升级/加购席位/切换计费周期的按日折算费用明细。 */
export function previewAdminBillingCheckout(input: {
  planCode: SchoolPlanCode;
  billingCycle: BillingCycle;
  seatCount: number;
}): Promise<{ preview: SchoolOrderPreview }> {
  return requestJson<{ preview: SchoolOrderPreview }>("/admin/ai/billing/preview", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 管理员查询单个账单订单状态（用于托管收银台返回后的状态轮询）。 */
export function fetchAdminBillingOrder(
  orderId: string,
  signal?: AbortSignal,
): Promise<{ order: SchoolBillingOrder }> {
  return requestJson<{ order: SchoolBillingOrder }>(
    `/admin/ai/billing/orders/${encodeURIComponent(orderId)}`,
    { method: "GET", signal },
  );
}

/** 管理员取消待在线支付或待对公打款状态的账单订单。 */
export function cancelAdminBillingOrder(
  orderId: string,
  reason?: string,
): Promise<{ order: SchoolBillingOrder }> {
  return requestJson<{ order: SchoolBillingOrder }>(
    `/admin/ai/billing/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
}

/** 管理员对符合退款窗口的已支付订单发起原路退款并作废关联凭证。 */
export function refundAdminBillingOrder(
  orderId: string,
  reason?: string,
): Promise<{ order: SchoolBillingOrder; plan?: SchoolPlanRecord | null }> {
  return requestJson<{ order: SchoolBillingOrder; plan?: SchoolPlanRecord | null }>(
    `/admin/ai/billing/orders/${encodeURIComponent(orderId)}/refund`,
    {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
}

/** 管理员预约在当前付费周期结束时降级档位/席位或停止续费。 */
export function scheduleAdminPlanChange(input: {
  cancelAtPeriodEnd: boolean;
  targetPlanCode?: SchoolPlanCode;
  targetSeatLimit?: number;
  targetBillingCycle?: BillingCycle;
}): Promise<{ plan: SchoolPlanRecord }> {
  return requestJson<{ plan: SchoolPlanRecord }>("/admin/ai/plan/schedule-change", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 管理员撤销已预约的期末降级或取消续费。 */
export function revokeAdminPlanChange(): Promise<{ plan: SchoolPlanRecord }> {
  return requestJson<{ plan: SchoolPlanRecord }>("/admin/ai/plan/schedule-change", {
    method: "DELETE",
  });
}

/** 管理员获取本校历史账单订单列表。 */
export function fetchAdminBillingOrders(
  signal?: AbortSignal,
): Promise<{ orders: SchoolBillingOrder[] }> {
  return requestJson<{ orders: SchoolBillingOrder[] }>("/admin/ai/billing/orders", {
    method: "GET",
    signal,
  });
}

/** 管理员发起自助在线结账订单。 */
export function createAdminOnlineCheckout(input: {
  planCode: SchoolPlanCode;
  billingCycle: BillingCycle;
  seatCount: number;
  autoComplete?: boolean;
}): Promise<SchoolCheckoutResponse> {
  return requestJson<SchoolCheckoutResponse>("/admin/ai/billing/checkout", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 管理员完成待支付在线订单支付确认。 */
export function completeAdminOnlineOrder(
  orderId: string,
  providerTradeNo?: string,
): Promise<{ order: SchoolBillingOrder; plan: SchoolPlanRecord; voucher: SchoolBillingVoucher }> {
  return requestJson<{
    order: SchoolBillingOrder;
    plan: SchoolPlanRecord;
    voucher: SchoolBillingVoucher;
  }>(`/admin/ai/billing/orders/${encodeURIComponent(orderId)}/pay`, {
    method: "POST",
    body: JSON.stringify(providerTradeNo ? { providerTradeNo } : {}),
  });
}

/** 管理员生成对公采购报价单。 */
export function createAdminCorporatePO(input: {
  planCode: SchoolPlanCode;
  billingCycle: BillingCycle;
  seatCount: number;
}): Promise<SchoolCheckoutResponse> {
  return requestJson<SchoolCheckoutResponse>("/admin/ai/billing/po", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 管理员提交对公银行付款回单凭证。 */
export function submitAdminCorporateProof(
  orderId: string,
  input: { proofRef: string; proofNote?: string },
): Promise<{ order: SchoolBillingOrder }> {
  return requestJson<{ order: SchoolBillingOrder }>(
    `/admin/ai/billing/orders/${encodeURIComponent(orderId)}/proof`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

/** 管理员/财务确认对公采购单到账并原子激活学校套餐。 */
export function confirmAdminCorporateOrder(
  orderId: string,
): Promise<{ order: SchoolBillingOrder; plan: SchoolPlanRecord; voucher: SchoolBillingVoucher }> {
  return requestJson<{
    order: SchoolBillingOrder;
    plan: SchoolPlanRecord;
    voucher: SchoolBillingVoucher;
  }>(`/admin/ai/billing/orders/${encodeURIComponent(orderId)}/confirm`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

/** 获取指定账单订单的电子收据/报价单/发票凭证详情。 */
export function fetchAdminOrderVoucher(
  orderId: string,
): Promise<{
  voucher: SchoolBillingVoucher | null;
  order: SchoolBillingOrder;
  invoiceProfile: SchoolInvoiceProfile | null;
}> {
  return requestJson<{
    voucher: SchoolBillingVoucher | null;
    order: SchoolBillingOrder;
    invoiceProfile: SchoolInvoiceProfile | null;
  }>(`/admin/ai/billing/orders/${encodeURIComponent(orderId)}/voucher`, {
    method: "GET",
  });
}

/** 获取学校发票抬头配置。 */
export function fetchAdminInvoiceProfile(
  signal?: AbortSignal,
): Promise<{ invoiceProfile: SchoolInvoiceProfile | null }> {
  return requestJson<{ invoiceProfile: SchoolInvoiceProfile | null }>(
    "/admin/ai/billing/invoice-profile",
    { method: "GET", signal },
  );
}

/** 保存学校发票抬头配置。 */
export function upsertAdminInvoiceProfile(input: {
  title: string;
  taxId?: string;
  invoiceType: InvoiceType;
  bankName?: string;
  bankAccount?: string;
  addressPhone?: string;
  recipientEmail?: string;
}): Promise<{ invoiceProfile: SchoolInvoiceProfile }> {
  return requestJson<{ invoiceProfile: SchoolInvoiceProfile }>(
    "/admin/ai/billing/invoice-profile",
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
}

/** 获取家庭 AI 加量包透明定价目录（家长/学生可见）。 */
export function fetchFamilyAIPackCatalog(
  signal?: AbortSignal,
): Promise<{ packs: FamilyAIPackOffer[]; currency: string; gateway?: PaymentGatewayMeta }> {
  return requestJson<{ packs: FamilyAIPackOffer[]; currency: string; gateway?: PaymentGatewayMeta }>(
    "/ai/family-packs/catalog",
    { method: "GET", signal },
  );
}

/** 家长获取已购家庭 AI 加量包记录与收据。 */
export function fetchMyFamilyAIPacks(
  signal?: AbortSignal,
): Promise<{ packs: FamilyAIPackRecord[] }> {
  return requestJson<{ packs: FamilyAIPackRecord[] }>("/ai/family-packs/me", {
    method: "GET",
    signal,
  });
}

/** 家长自助购买家庭 AI 加量包（创建待支付订单并返回托管收银台会话，严格限制仅家长角色可调用）。 */
export function purchaseFamilyAIPack(input: {
  packCode: string;
  studentId?: string;
}): Promise<FamilyAIPackCheckoutResponse> {
  return requestJson<FamilyAIPackCheckoutResponse>("/ai/family-packs/purchase", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 沙盒网关模式下由家长显式触发签名回调确认家庭 AI 加量包支付。 */
export function confirmSandboxFamilyAIPack(
  packId: string,
): Promise<{ pack: FamilyAIPackRecord }> {
  return requestJson<{ pack: FamilyAIPackRecord }>(
    `/ai/family-packs/${encodeURIComponent(packId)}/confirm-sandbox`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

/** 家长对未使用且在退款窗口内的家庭 AI 加量包发起原路退款。 */
export function refundFamilyAIPack(
  packId: string,
  reason?: string,
): Promise<{ pack: FamilyAIPackRecord }> {
  return requestJson<{ pack: FamilyAIPackRecord }>(
    `/ai/family-packs/${encodeURIComponent(packId)}/refund`,
    {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
}

/** 学生向绑定家长发送家庭 AI 加量包开通提醒（严禁学生端直接拉起支付）。 */
export function notifyParentForFamilyPack(
  message?: string,
): Promise<{ notifiedCount: number; message: string }> {
  return requestJson<{ notifiedCount: number; message: string }>(
    "/ai/family-packs/notify-parent",
    {
      method: "POST",
      body: JSON.stringify(message ? { message } : {}),
    },
  );
}
