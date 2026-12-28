import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import {
  GlobalPersonalAssistant,
  resolveQuotaErrorGuidance,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import {
  calculateSchoolOrderPreview,
  DEFAULT_PRICING_TIERS,
  getPlanStatusMeta,
  SchoolPlanAndQuotaPanel,
} from "../src/client/features/teacher/SchoolPlanAndQuotaPanel";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import type { ApiErrorCode } from "../src/shared/error-codes";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function renderQuotaErrorForRole(role: "student" | "parent" | "teacher"): string {
  return renderToStaticMarkup(
    createElement(ThemeProvider, {
      children: createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(GlobalPersonalAssistant, {
          open: true,
          onClose: () => {},
          role,
          sectionLabel: "今日学习",
          initialErrorState: {
            code: "AI_DAILY_QUOTA_EXCEEDED",
            status: 429,
            message: "今日学校 AI 辅导额度已用完",
            allowByok: role === "teacher",
            resetAt: "2026-12-28T00:00:00Z",
          },
        }),
      }),
    }),
  );
}

describe("学校计费与发票中心、席位硬上限错误码及家庭 AI 加量包闭环", () => {
  describe("1. SchoolPlanAndQuotaPanel 四档定价、计费预览与状态徽章", () => {
    it("getPlanStatusMeta 准确映射 trialing / active / expired / suspended 四种状态", () => {
      expect(getPlanStatusMeta("trialing")).toMatchObject({
        label: "试用中",
        needsRenewal: false,
      });
      expect(getPlanStatusMeta("active")).toMatchObject({
        label: "生效中",
        needsRenewal: false,
      });
      expect(getPlanStatusMeta("expired")).toMatchObject({
        label: "已过期",
        variant: "destructive",
        needsRenewal: true,
      });
      expect(getPlanStatusMeta("suspended")).toMatchObject({
        label: "已暂停",
        variant: "destructive",
        needsRenewal: true,
      });
    });

    it("calculateSchoolOrderPreview 正确计算月付原价与年付 8 折优惠", () => {
      const standardTier = DEFAULT_PRICING_TIERS.find((t) => t.planCode === "campus_standard")!;
      const monthly = calculateSchoolOrderPreview(standardTier, "monthly", 200);
      expect(monthly.months).toBe(1);
      expect(monthly.totalCents).toBe(200 * 1200);
      expect(monthly.discountCents).toBe(0);

      const annual = calculateSchoolOrderPreview(standardTier, "annual", 200);
      expect(annual.months).toBe(12);
      expect(annual.totalCents).toBe(200 * 960 * 12);
      expect(annual.discountCents).toBe(200 * (1200 - 960) * 12);
    });

    it("SSR 渲染：管理员视角完整展示四档定价、过期续费横幅、历史账单与发票抬头表单", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SchoolPlanAndQuotaPanel, {
            userRole: "admin",
            myQuota: null,
            usageReport: null,
            quotas: [],
            guardWrite: () => true,
            onRefreshParent: async () => {},
            initialPlanOverview: {
              plan: {
                schoolId: "sch-1",
                planCode: "trial",
                planName: "校园试用版",
                status: "expired",
                maxSeats: 200,
                defaultDailyTokenLimit: 500000,
                trialEndsAt: "2026-12-01T00:00:00Z",
              },
              activeSeats: 198,
              todayPlatformTokens: 120000,
              pendingRequestsCount: 1,
            },
            initialOrders: [
              {
                id: "ord-po-1",
                schoolId: "sch-1",
                orderNo: "PO-20261228-001",
                quoteNo: "QT-20261228-001",
                planCode: "campus_standard",
                planName: "智慧校园标准版",
                billingCycle: "annual",
                seatCount: 600,
                dailyTokenLimit: 1800000,
                unitPriceCents: 960,
                subtotalCents: 8640000,
                discountCents: 1728000,
                totalCents: 6912000,
                currency: "CNY",
                paymentMethod: "corporate_po",
                paymentProvider: "corporate_transfer",
                status: "quote_issued",
                createdAt: "2026-12-28T00:00:00Z",
                updatedAt: "2026-12-28T00:00:00Z",
              },
            ],
          }),
        }),
      );

      expect(html).toContain('data-testid="admin-school-plan-card"');
      expect(html).toContain('data-testid="admin-plan-status-badge"');
      expect(html).toContain("已过期");
      expect(html).toContain('data-testid="admin-plan-expiry-banner"');
      expect(html).toContain('data-testid="admin-pricing-tiers-grid"');
      expect(html).toContain('data-testid="pricing-tier-free"');
      expect(html).toContain('data-testid="pricing-tier-trial"');
      expect(html).toContain('data-testid="pricing-tier-campus_standard"');
      expect(html).toContain('data-testid="pricing-tier-campus_pro"');
      expect(html).toContain('data-testid="admin-billing-history-card"');
      expect(html).toContain('data-testid="billing-order-row-ord-po-1"');
      expect(html).toContain('data-testid="upload-proof-btn-ord-po-1"');
      expect(html).toContain('data-testid="admin-invoice-profile-form"');
    });
  });

  describe("2. GlobalPersonalAssistant 家长购买家庭加量包 & 学生通知家长（K-12 合规）", () => {
    it("resolveQuotaErrorGuidance 严格区分家长与学生引导权限", () => {
      const parent = resolveQuotaErrorGuidance("parent", {
        code: "AI_DAILY_QUOTA_EXCEEDED",
        message: "今日学校 AI 辅导额度已用完",
        resetAt: "2026-12-28T00:00:00Z",
      });
      expect(parent.showExpansionCta).toBe(true);
      expect(parent.showFamilyPackCta).toBe(true);
      expect(parent.showNotifyParentCta).toBe(false);
      expect(parent.showByokCta).toBe(false);

      const student = resolveQuotaErrorGuidance("student", {
        code: "AI_DAILY_QUOTA_EXCEEDED",
        message: "今日学校 AI 辅导额度已用完",
        resetAt: "2026-12-28T00:00:00Z",
      });
      expect(student.showExpansionCta).toBe(true);
      expect(student.showNotifyParentCta).toBe(true);
      expect(student.showFamilyPackCta).toBe(false);
      expect(student.showByokCta).toBe(false);
    });

    it("SSR 渲染：家长可见购买家庭 AI 加量包入口，学生仅可见邀请家长开通入口且零支付入口", () => {
      const parentHtml = renderQuotaErrorForRole("parent");
      expect(parentHtml).toContain('data-testid="inline-ai-request-expansion-btn"');
      expect(parentHtml).toContain('data-testid="inline-ai-family-pack-btn"');
      expect(parentHtml).toContain("购买家庭 AI 加量包");
      expect(parentHtml).not.toContain('data-testid="inline-ai-notify-parent-btn"');
      expect(parentHtml).not.toContain("BYOK");

      const studentHtml = renderQuotaErrorForRole("student");
      expect(studentHtml).toContain('data-testid="inline-ai-request-expansion-btn"');
      expect(studentHtml).toContain('data-testid="inline-ai-notify-parent-btn"');
      expect(studentHtml).toContain("邀请家长开通家庭加量包");
      expect(studentHtml).not.toContain('data-testid="inline-ai-family-pack-btn"');
      expect(studentHtml).not.toContain("购买家庭 AI 加量包");
      expect(studentHtml).not.toContain("BYOK");
    });
  });

  describe("3. 新增错误码中英 1:1 字典完整性与 Looseleaf 视觉红线", () => {
    it("zh-CN 与 en 均包含席位上限、套餐过期、结账校验与未成年禁购错误码文案", () => {
      const codes: ApiErrorCode[] = [
        "SEAT_LIMIT_EXCEEDED",
        "PLAN_EXPIRED",
        "PLAN_UPGRADE_REQUIRES_CHECKOUT",
        "MINOR_PAYMENT_FORBIDDEN",
      ];
      for (const code of codes) {
        expect(zhCN.errors[code]).toBeTruthy();
        expect(en.errors[code]).toBeTruthy();
      }
    });

    it("变更的前端组件严格遵守 Looseleaf 视觉红线", () => {
      const files = [
        "features/teacher/SchoolPlanAndQuotaPanel.tsx",
        "features/agent/GlobalPersonalAssistant.tsx",
      ];
      for (const rel of files) {
        const src = readClient(rel);
        expect(src, `${rel} 不应包含 fixed inset-0`).not.toContain("fixed inset-0");
        expect(src, `${rel} 不应包含 slate-*`).not.toMatch(/\bslate-\d+/);
        expect(src, `${rel} 不应包含 transition-all`).not.toContain("transition-all");
        expect(src, `${rel} 不应包含 backdrop-blur`).not.toContain("backdrop-blur");
        expect(src, `${rel} 不应包含 bg-gradient-to-*`).not.toMatch(/\bbg-gradient-to-/);
        expect(src, `${rel} 不应包含小于 12px 的任意字号`).not.toMatch(/text-\[(10|11)px\]/);
      }
    });
  });
});
