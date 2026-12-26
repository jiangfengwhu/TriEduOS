import { requestJson } from "./api";

export const AI_QUOTA_ROLES = ["*", "teacher", "student", "parent", "admin"] as const;
export type AIQuotaRole = (typeof AI_QUOTA_ROLES)[number];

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
