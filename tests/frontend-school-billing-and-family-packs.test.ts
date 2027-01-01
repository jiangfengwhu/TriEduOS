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
  getPlanStatusMeta,
  getTrialCountdownDays,
  SchoolPlanAndQuotaPanel,
} from "../src/client/features/teacher/SchoolPlanAndQuotaPanel";
import type { SchoolPlanPricingTier } from "../src/client/lib/ai-governance-api";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import type { ApiErrorCode } from "../src/shared/error-codes";

const ROOT = resolve(process.cwd());

const SERVER_CATALOG_FIXTURE: SchoolPlanPricingTier[] = [
  {
    planCode: "free",
    planName: "校园免费版",
    tagline: "适合小规模社团与体验班级",
    monthlyPricePerSeatCents: 0,
    annualPricePerSeatCents: 0,
    minSeats: 1,
    defaultSeats: 60,
    maxAllowedSeats: 60,
    includedDailyTokensPerSeat: 2500,
    defaultDailyTokenLimit: 150000,
    currency: "CNY",
    requiresCheckout: false,
    features: ["最多 60 个活跃师生席位", "每日 150,000 平台 AI Tokens"],
  },
  {
    planCode: "trial",
    planName: "校园试用版",
    tagline: "全功能校园 30 天评估体验",
    monthlyPricePerSeatCents: 0,
    annualPricePerSeatCents: 0,
    minSeats: 1,
    defaultSeats: 200,
    maxAllowedSeats: 200,
    includedDailyTokensPerSeat: 2500,
    defaultDailyTokenLimit: 500000,
    currency: "CNY",
    requiresCheckout: false,
    features: ["最多 200 个活跃师生席位", "每日 500,000 平台 AI Tokens"],
  },
  {
    planCode: "campus_standard",
    planName: "智慧校园标准版",
    tagline: "面向中小学年级的稳定教学主力方案",
    monthlyPricePerSeatCents: 1200,
    annualPricePerSeatCents: 960,
    minSeats: 100,
    defaultSeats: 600,
    maxAllowedSeats: 5000,
    includedDailyTokensPerSeat: 2500,
    defaultDailyTokenLimit: 1500000,
    currency: "CNY",
    requiresCheckout: true,
    recommended: true,
    features: ["按席位弹性扩容（100 ~ 5,000 席位）", "支持自助在线支付与对公采购单"],
  },
  {
    planCode: "campus_pro",
    planName: "智慧校园旗舰版",
    tagline: "全校级多校区与高并发 AI 教学保障",
    monthlyPricePerSeatCents: 2400,
    annualPricePerSeatCents: 1920,
    minSeats: 300,
    defaultSeats: 2000,
    maxAllowedSeats: 50000,
    includedDailyTokensPerSeat: 3000,
    defaultDailyTokenLimit: 5000000,
    currency: "CNY",
    requiresCheckout: true,
    features: ["全校级弹性席位（300 ~ 50,000 席位）", "支持校级 BYOK 加密密钥与专属 SLA"],
  },
];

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

describe("学校计费与发票中心、全生命周期变档退款及家庭 AI 加量包闭环", () => {
  describe("1. SchoolPlanAndQuotaPanel 四档定价、计费预览、试用倒计时与生命周期状态", () => {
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

    it("getTrialCountdownDays 仅在 trialing 且剩余 ≤7 天时返回倒计时天数", () => {
      const now = new Date("2026-06-10T00:00:00Z");
      expect(
        getTrialCountdownDays(
          {
            schoolId: "sch-1",
            planCode: "trial",
            planName: "校园试用版",
            status: "trialing",
            maxSeats: 200,
            defaultDailyTokenLimit: 500000,
            trialEndsAt: "2026-06-15T00:00:00Z",
          },
          now,
        ),
      ).toBe(5);
      expect(
        getTrialCountdownDays(
          {
            schoolId: "sch-1",
            planCode: "trial",
            planName: "校园试用版",
            status: "trialing",
            maxSeats: 200,
            defaultDailyTokenLimit: 500000,
            trialEndsAt: "2026-06-25T00:00:00Z",
          },
          now,
        ),
      ).toBeNull();
    });

    it("calculateSchoolOrderPreview 正确计算月付原价与年付 8 折优惠", () => {
      const standardTier = SERVER_CATALOG_FIXTURE.find((t) => t.planCode === "campus_standard")!;
      const monthly = calculateSchoolOrderPreview(standardTier, "monthly", 200);
      expect(monthly.months).toBe(1);
      expect(monthly.totalCents).toBe(200 * 1200);
      expect(monthly.discountCents).toBe(0);

      const annual = calculateSchoolOrderPreview(standardTier, "annual", 200);
      expect(annual.months).toBe(12);
      expect(annual.totalCents).toBe(200 * 960 * 12);
      expect(annual.discountCents).toBe(200 * (1200 - 960) * 12);
    });

    it("SSR 渲染：管理员视角展示四档定价、过期续费横幅、取消/退款按钮与发票抬头表单", () => {
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SchoolPlanAndQuotaPanel, {
            userRole: "admin",
            myQuota: null,
            usageReport: null,
            quotas: [],
            guardWrite: () => true,
            onRefreshParent: async () => {},
            initialPricingTiers: SERVER_CATALOG_FIXTURE,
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
              {
                id: "ord-paid-1",
                schoolId: "sch-1",
                orderNo: "ORD-20261228-002",
                planCode: "campus_pro",
                planName: "智慧校园旗舰版",
                billingCycle: "monthly",
                seatCount: 500,
                dailyTokenLimit: 5000000,
                unitPriceCents: 2400,
                subtotalCents: 1200000,
                discountCents: 0,
                prorationCreditCents: 300000,
                totalCents: 900000,
                currency: "CNY",
                paymentMethod: "online",
                paymentProvider: "stripe",
                status: "paid",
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
      expect(html).toContain('data-testid="cancel-order-btn-ord-po-1"');
      expect(html).toContain('data-testid="refund-order-btn-ord-paid-1"');
      expect(html).toContain("含折算抵扣");
      expect(html).toContain('data-testid="admin-invoice-profile-form"');
    });

    it("SSR 渲染：生效中付费订阅展示预约期末降级/撤销横幅", () => {
      const activeHtml = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SchoolPlanAndQuotaPanel, {
            userRole: "admin",
            myQuota: null,
            usageReport: null,
            quotas: [],
            guardWrite: () => true,
            onRefreshParent: async () => {},
            initialPricingTiers: SERVER_CATALOG_FIXTURE,
            initialPlanOverview: {
              plan: {
                schoolId: "sch-1",
                planCode: "campus_pro",
                planName: "智慧校园旗舰版",
                status: "active",
                maxSeats: 1000,
                defaultDailyTokenLimit: 5000000,
                currentPeriodEnd: "2027-01-01T00:00:00Z",
                cancelAtPeriodEnd: true,
                scheduledPlanTier: "campus_standard",
                scheduledSeatLimit: 500,
              },
              activeSeats: 420,
              todayPlatformTokens: 80000,
              pendingRequestsCount: 0,
            },
          }),
        }),
      );
      expect(activeHtml).toContain('data-testid="admin-scheduled-change-banner"');
      expect(activeHtml).toContain('data-testid="revoke-scheduled-change-btn"');
      expect(activeHtml).toContain("智慧校园标准版");
    });

    it("前端源码已彻底移除飘移的 DEFAULT_PRICING_TIERS、autoComplete: true 与租户侧对公自确认入口", () => {
      const panelSrc = readClient("features/teacher/SchoolPlanAndQuotaPanel.tsx");
      expect(panelSrc).not.toContain("DEFAULT_PRICING_TIERS");
      expect(panelSrc).not.toContain("autoComplete: true");
      expect(panelSrc).not.toContain("confirm-po-btn-");
      expect(panelSrc).not.toContain("confirmAdminCorporateOrder");
      expect(panelSrc).toContain("等待平台财务复核到账");
      expect(panelSrc).toContain("proof_rejected");
      expect(panelSrc).toContain("重新上传回单");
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
    it("zh-CN 与 en 均包含席位上限、套餐过期、结账校验、未成年禁购与退款取消错误码文案", () => {
      const codes: ApiErrorCode[] = [
        "SEAT_LIMIT_EXCEEDED",
        "PLAN_EXPIRED",
        "PLAN_UPGRADE_REQUIRES_CHECKOUT",
        "MINOR_PAYMENT_FORBIDDEN",
        "ONLINE_PAYMENT_UNAVAILABLE",
        "ORDER_CANCEL_NOT_ALLOWED",
        "ORDER_REFUND_NOT_ALLOWED",
        "ORDER_ALREADY_REFUNDED",
        "REFUND_WINDOW_EXPIRED",
        "FAMILY_PACK_ALREADY_USED",
        "PLAN_NOT_ACTIVE",
        "PLATFORM_FINANCE_FORBIDDEN",
        "CORPORATE_PO_FINANCE_REVIEW_REQUIRED",
        "SEPARATION_OF_DUTIES_VIOLATION",
        "BANK_TRANSACTION_NO_REQUIRED",
        "INVALID_REJECTION_REASON",
      ];
      for (const code of codes) {
        expect(zhCN.errors[code]).toBeTruthy();
        expect(en.errors[code]).toBeTruthy();
      }
    });

    it("变更的前端组件严格遵守 Looseleaf 视觉红线", () => {
      const files = [
        "features/teacher/SchoolPlanAndQuotaPanel.tsx",
        "features/agent/FamilyAIPackDialog.tsx",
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
