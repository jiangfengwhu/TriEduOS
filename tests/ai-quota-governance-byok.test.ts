import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AdminAIGovernancePanel,
  computeGovernanceDateRange,
  formatCostMicros,
} from "../src/client/components/teacher/AdminAIGovernancePanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { InlineErrorAlert } from "../src/client/components/ui/InlineErrorAlert";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  deleteAdminAIQuota,
  fetchAdminAIQuotas,
  fetchAdminAIUsageSummary,
  fetchMyAIQuota,
  upsertAdminAIQuota,
  validateQuotaPolicyInput,
} from "../src/client/lib/ai-governance-api";
import {
  ApiError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  setUnauthorizedHandler,
} from "../src/client/lib/api";
import {
  __resetErrorReporterForTests,
  flushErrorReports,
} from "../src/client/lib/errorReporter";
import {
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
  isAIDailyQuotaExceededError,
} from "../src/client/lib/errors";

describe("Wave 19 Track 19-A: AI quota console, error codes & BYOK recovery", () => {
  it("maps AI_DAILY_QUOTA_EXCEEDED, AI_RPM_LIMITED, and AI_SCHOOL_RPM_LIMITED without falling back to RATE_LIMITED", () => {
    const dailyExceeded = new ApiError(
      429,
      "Daily quota exceeded",
      "AI_DAILY_QUOTA_EXCEEDED",
      undefined,
      "req_quota_1",
    );
    expect(getLocalizedErrorMessage(dailyExceeded, zhCN)).toBe(
      zhCN.errors.AI_DAILY_QUOTA_EXCEEDED,
    );
    expect(getLocalizedErrorMessage(dailyExceeded, zhCN)).not.toBe(zhCN.errors.RATE_LIMITED);
    expect(getLocalizedErrorMessage(dailyExceeded, en)).toBe(en.errors.AI_DAILY_QUOTA_EXCEEDED);
    expect(getLocalizedErrorMessage(dailyExceeded, en)).not.toBe(en.errors.RATE_LIMITED);
    expect(isAIDailyQuotaExceededError(dailyExceeded)).toBe(true);

    const info = getLocalizedErrorInfo(dailyExceeded, zhCN);
    expect(info.code).toBe("AI_DAILY_QUOTA_EXCEEDED");
    expect(info.isQuotaExceeded).toBe(true);
    expect(info.requestId).toBe("req_quota_1");

    const rpmErr = new ApiError(429, "RPM limited", "AI_RPM_LIMITED");
    expect(getLocalizedErrorMessage(rpmErr, zhCN)).toBe(zhCN.errors.AI_RPM_LIMITED);
    expect(getLocalizedErrorMessage(rpmErr, en)).toBe(en.errors.AI_RPM_LIMITED);
    expect(isAIDailyQuotaExceededError(rpmErr)).toBe(false);

    const schoolRpmErr = new ApiError(429, "School RPM limited", "AI_SCHOOL_RPM_LIMITED");
    expect(getLocalizedErrorMessage(schoolRpmErr, zhCN)).toBe(zhCN.errors.AI_SCHOOL_RPM_LIMITED);
    expect(getLocalizedErrorMessage(schoolRpmErr, en)).toBe(en.errors.AI_SCHOOL_RPM_LIMITED);
  });

  it("validates quota policy boundaries matching backend constraints (dailyTokenLimit >= 0, rpm 1..10000, maxConcurrent 1..500)", () => {
    expect(
      validateQuotaPolicyInput({
        role: "*",
        dailyTokenLimit: 0,
        rpmLimit: 30,
        maxConcurrent: 4,
      }),
    ).toBeNull();

    expect(
      validateQuotaPolicyInput({
        role: "student",
        dailyTokenLimit: 50000,
        rpmLimit: 10000,
        maxConcurrent: 500,
      }),
    ).toBeNull();

    expect(
      validateQuotaPolicyInput({
        role: "unknown",
        dailyTokenLimit: 1000,
        rpmLimit: 30,
        maxConcurrent: 4,
      }),
    ).toBe("validationInvalidRole");

    expect(
      validateQuotaPolicyInput({
        role: "teacher",
        dailyTokenLimit: -1,
        rpmLimit: 30,
        maxConcurrent: 4,
      }),
    ).toBe("validationDailyTokenLimit");

    expect(
      validateQuotaPolicyInput({
        role: "teacher",
        dailyTokenLimit: 100.5,
        rpmLimit: 30,
        maxConcurrent: 4,
      }),
    ).toBe("validationDailyTokenLimit");

    expect(
      validateQuotaPolicyInput({
        role: "teacher",
        dailyTokenLimit: 0,
        rpmLimit: 0,
        maxConcurrent: 4,
      }),
    ).toBe("validationRpmLimit");

    expect(
      validateQuotaPolicyInput({
        role: "teacher",
        dailyTokenLimit: 0,
        rpmLimit: 10001,
        maxConcurrent: 4,
      }),
    ).toBe("validationRpmLimit");

    expect(
      validateQuotaPolicyInput({
        role: "parent",
        dailyTokenLimit: 0,
        rpmLimit: 20,
        maxConcurrent: 0,
      }),
    ).toBe("validationMaxConcurrent");

    expect(
      validateQuotaPolicyInput({
        role: "parent",
        dailyTokenLimit: 0,
        rpmLimit: 20,
        maxConcurrent: 501,
      }),
    ).toBe("validationMaxConcurrent");
  });

  it("computes deterministic UTC date ranges for today, 7d, and 30d presets", () => {
    const fixed = new Date("2026-06-15T12:00:00Z");
    expect(computeGovernanceDateRange("today", fixed)).toEqual({
      from: "2026-06-15",
      to: "2026-06-15",
    });
    expect(computeGovernanceDateRange("7d", fixed)).toEqual({
      from: "2026-06-09",
      to: "2026-06-15",
    });
    expect(computeGovernanceDateRange("30d", fixed)).toEqual({
      from: "2026-05-17",
      to: "2026-06-15",
    });
  });

  it("guards AdminAIGovernancePanel for non-admins and renders console structure for admins", () => {
    const nonAdminHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(ConfirmProvider, null, createElement(AdminAIGovernancePanel, { isAdmin: false })),
      ),
    );
    expect(nonAdminHtml).toBe("");

    const adminHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(ConfirmProvider, null, createElement(AdminAIGovernancePanel, { isAdmin: true })),
      ),
    );
    expect(adminHtml).toContain('data-testid="admin-ai-governance-panel"');
    expect(adminHtml).toContain('data-testid="governance-quotas-section"');
    expect(adminHtml).toContain('data-testid="governance-quota-row-all"');
    expect(adminHtml).toContain('data-testid="governance-quota-row-student"');
    expect(adminHtml).toContain(zhCN.aiGovernance.headerTitle);
  });

  it("renders a one-click BYOK recovery button in InlineErrorAlert only for AI_DAILY_QUOTA_EXCEEDED", () => {
    const quotaAlertHtml = renderToStaticMarkup(
      createElement(InlineErrorAlert, {
        message: zhCN.errors.AI_DAILY_QUOTA_EXCEEDED,
        errorCode: "AI_DAILY_QUOTA_EXCEEDED",
      }),
    );
    expect(quotaAlertHtml).toContain('data-testid="inline-error-open-byok"');
    expect(quotaAlertHtml).toContain("BYOK");

    const genericAlertHtml = renderToStaticMarkup(
      createElement(InlineErrorAlert, {
        message: zhCN.errors.RATE_LIMITED,
        errorCode: "RATE_LIMITED",
      }),
    );
    expect(genericAlertHtml).not.toContain('data-testid="inline-error-open-byok"');
  });

  it("adheres to architectural matte tokens with zero indigo-* classes in new governance UI", () => {
    const governanceSource = readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/AdminAIGovernancePanel.tsx"),
      "utf-8",
    );
    expect(governanceSource).not.toMatch(/\bindigo-\d+/);
    expect(governanceSource).not.toContain("schoolId");
  });

  it("formats micro-USD costs accurately and provides zh-CN/en i18n keys for cost, cache, and reasoning telemetry", () => {
    expect(formatCostMicros(0)).toBe("$0.00");
    expect(formatCostMicros(-100)).toBe("$0.00");
    expect(formatCostMicros(450)).toBe("$0.0004");
    expect(formatCostMicros(23_456)).toBe("$0.023");
    expect(formatCostMicros(1_250_000)).toBe("$1.25");
    expect(formatCostMicros(12_500_000)).toBe("$12.50");

    const requiredKeys = [
      "kpiEstimatedCost",
      "kpiCostPlatformByokSub",
      "kpiCostNoDataHint",
      "kpiCacheReasoning",
      "kpiCacheShareSub",
      "kpiReasoningShareSub",
      "unpricedModelsNotice",
      "colCachedTokens",
      "colReasoningTokens",
      "colEstimatedCost",
      "unpricedModelBadge",
    ] as const;

    for (const key of requiredKeys) {
      expect(zhCN.aiGovernance[key]).toBeTruthy();
      expect(en.aiGovernance[key]).toBeTruthy();
    }
  });
});

describe("ai-governance-api unified requestJson client", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
    __resetErrorReporterForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reuses api.ts requestJson without duplicate API_BASE or requestGovernanceJson", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/client/lib/ai-governance-api.ts"),
      "utf-8",
    );
    expect(src).not.toMatch(/\bconst\s+API_BASE\b/);
    expect(src).not.toContain("requestGovernanceJson");
    expect(src).toContain('from "./api"');
  });

  it("calls all 5 governance endpoints with expected paths, methods, query params, and bodies", async () => {
    const calls: Array<{ url: string; method: string; credentials?: RequestCredentials; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        credentials: init?.credentials,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ ok: true, deleted: true, role: "student" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await fetchMyAIQuota();
    await fetchAdminAIUsageSummary({ from: "2026-06-01", to: "2026-06-15", role: "student" });
    await fetchAdminAIQuotas();
    await upsertAdminAIQuota({
      role: "student",
      dailyTokenLimit: 10000,
      rpmLimit: 20,
      maxConcurrent: 3,
      enabled: true,
    });
    await deleteAdminAIQuota("*");

    expect(calls.every((c) => c.credentials === "include")).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/ai/quota/me",
      "GET /api/admin/ai/usage/summary?from=2026-06-01&to=2026-06-15&role=student",
      "GET /api/admin/ai/quotas",
      "PUT /api/admin/ai/quotas",
      "DELETE /api/admin/ai/quotas/*",
    ]);
    expect(JSON.parse(calls[3].body ?? "{}")).toEqual({
      role: "student",
      dailyTokenLimit: 10000,
      rpmLimit: 20,
      maxConcurrent: 3,
      enabled: true,
    });
  });

  it("retries GET governance requests on transient 502/503/504 and does not retry PUT/DELETE", async () => {
    vi.useFakeTimers();
    let getCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      getCalls += 1;
      if (getCalls === 1) {
        return new Response(JSON.stringify({ error: "Bad Gateway" }), { status: 502 });
      }
      if (getCalls === 2) {
        return new Response(JSON.stringify({ error: "Gateway Timeout" }), { status: 504 });
      }
      return new Response(JSON.stringify({ role: "teacher", enabled: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const promise = fetchMyAIQuota();
    await vi.runAllTimersAsync();
    const res = await promise;
    expect(getCalls).toBe(3);
    expect(res.role).toBe("teacher");

    const deleteMock = vi.fn(async () => new Response(JSON.stringify({ error: "Unavailable" }), { status: 503 }));
    globalThis.fetch = deleteMock as unknown as typeof fetch;
    await expect(deleteAdminAIQuota("student")).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.status === 503,
    );
    expect(deleteMock).toHaveBeenCalledTimes(1);
  });

  it("enforces default timeout, triggers unauthorizedHandler on 401, and reports 5xx errors", async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "UNAUTHORIZED", message: "登录已过期" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(fetchAdminAIQuotas()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.status === 401 && err.code === "UNAUTHORIZED",
    );
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    const telemetryUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryUrls.push(url);
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      }
      return new Response(
        JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "服务异常" } }),
        { status: 500, headers: { "Content-Type": "application/json", "X-Request-Id": "req_gov_500" } },
      );
    }) as typeof fetch;

    await expect(fetchAdminAIUsageSummary()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 500 &&
        err.code === "INTERNAL_ERROR" &&
        err.requestId === "req_gov_500",
    );
    flushErrorReports(false);
    expect(telemetryUrls).toContain("/api/v1/telemetry/client-errors");

    vi.useFakeTimers();
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }) as typeof fetch;

    const timeoutPromise = fetchMyAIQuota();
    const assertion = expect(timeoutPromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.status === 408 && err.code === "REQUEST_TIMEOUT",
    );
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS + 10);
    await assertion;
  });
});
