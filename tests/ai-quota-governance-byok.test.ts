import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AdminAIGovernancePanel,
  computeGovernanceDateRange,
} from "../src/client/components/teacher/AdminAIGovernancePanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { InlineErrorAlert } from "../src/client/components/ui/InlineErrorAlert";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  validateQuotaPolicyInput,
} from "../src/client/lib/ai-governance-api";
import { ApiError } from "../src/client/lib/api";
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
});
