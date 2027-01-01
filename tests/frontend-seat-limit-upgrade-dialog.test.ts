import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import { ApiError } from "../src/client/lib/api";
import {
  OPEN_SCHOOL_BILLING_EVENT,
  extractSeatLimitErrorDetails,
  getLocalizedErrorInfo,
  isSeatLimitOrPlanExpiredError,
  openSchoolBillingCenter,
} from "../src/client/lib/errors";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-mock-dialog": "true" }, children) : null,
  DialogContent: ({
    children,
    ...props
  }: { children?: ReactNode } & Record<string, unknown>) =>
    createElement("div", props, children),
  DialogHeader: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement("div", { className }, children),
  DialogTitle: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement("h2", { className }, children),
  DialogDescription: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement("p", { className }, children),
  DialogFooter: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement("div", { className }, children),
}));

import {
  SeatLimitUpgradeDialog,
  buildSeatUpgradeRequestText,
  resolveSeatLimitDialogPresentation,
} from "../src/client/features/teacher/SeatLimitUpgradeDialog";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("上下文席位扩容弹窗与结构化席位错误解析闭环", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. 结构化席位错误详情解析（src/client/lib/errors.ts）", () => {
    it("正确解析 SEAT_LIMIT_EXCEEDED（409）完整结构化字段并挂载到 getLocalizedErrorInfo", () => {
      const err = new ApiError(
        409,
        "当前活跃席位 180/200（剩余 20），本次需新增 35 人，超出 15 个席位，请前往「套餐与账单中心」增购席位。",
        "SEAT_LIMIT_EXCEEDED",
        {
          planCode: "school_standard",
          planName: "校园标准版",
          planStatus: "active",
          activeSeats: 180,
          maxSeats: 200,
          remainingSeats: 20,
          requestedSeats: 35,
          deficitSeats: 15,
          utilizationPct: 90,
          upgradeHint:
            "当前活跃席位 180/200（剩余 20），本次需新增 35 人，超出 15 个席位，请前往「套餐与账单中心」增购席位。",
          upgradeRoute: "/settings/billing",
        },
        "req-seat-409",
      );

      expect(isSeatLimitOrPlanExpiredError(err)).toBe(true);
      const parsed = extractSeatLimitErrorDetails(err, zhCN);
      expect(parsed).not.toBeNull();
      expect(parsed?.code).toBe("SEAT_LIMIT_EXCEEDED");
      expect(parsed?.status).toBe(409);
      expect(parsed?.requestId).toBe("req-seat-409");
      expect(parsed?.planName).toBe("校园标准版");
      expect(parsed?.activeSeats).toBe(180);
      expect(parsed?.maxSeats).toBe(200);
      expect(parsed?.remainingSeats).toBe(20);
      expect(parsed?.requestedSeats).toBe(35);
      expect(parsed?.deficitSeats).toBe(15);
      expect(parsed?.utilizationPct).toBe(90);
      expect(parsed?.upgradeRoute).toBe("/settings/billing");
      expect(parsed?.upgradeHint).toContain("超出 15 个席位");

      const info = getLocalizedErrorInfo(err, zhCN);
      expect(info.code).toBe("SEAT_LIMIT_EXCEEDED");
      expect(info.seatLimit?.deficitSeats).toBe(15);
    });

    it("正确解析 PLAN_EXPIRED（403）结构化字段与 trialEndsAt 到期时间", () => {
      const err = new ApiError(
        403,
        "学校试用期已结束，存量师生不受影响，请前往套餐与账单中心续费。",
        "PLAN_EXPIRED",
        {
          planCode: "school_trial",
          planName: "校园免费试用版",
          planStatus: "expired",
          activeSeats: 42,
          maxSeats: 50,
          remainingSeats: 8,
          requestedSeats: 1,
          trialEndsAt: "2026-12-31T00:00:00Z",
          upgradeHint: "学校试用期已于 2026-12-31 结束，存量师生可正常教学，请续费后新增席位。",
          upgradeRoute: "/settings/billing",
        },
      );

      const parsed = extractSeatLimitErrorDetails(err, zhCN);
      expect(parsed).not.toBeNull();
      expect(parsed?.code).toBe("PLAN_EXPIRED");
      expect(parsed?.status).toBe(403);
      expect(parsed?.planName).toBe("校园免费试用版");
      expect(parsed?.trialEndsAt).toBe("2026-12-31T00:00:00Z");
      expect(parsed?.activeSeats).toBe(42);
      expect(parsed?.maxSeats).toBe(50);
      expect(parsed?.upgradeRoute).toBe("/settings/billing");
    });

    it("缺少部分数值字段或包含非法数值时安全回退且绝不产生 NaN", () => {
      const partialErr = new ApiError(409, "席位不足", "SEAT_LIMIT_EXCEEDED", {
        activeSeats: "NaN",
        maxSeats: -10,
        deficitSeats: Number.POSITIVE_INFINITY,
        upgradeHint: "当前学校席位已满，请联系管理员增购席位。",
      });

      const parsed = extractSeatLimitErrorDetails(partialErr, zhCN);
      expect(parsed).not.toBeNull();
      expect(parsed?.activeSeats).toBeUndefined();
      expect(parsed?.maxSeats).toBeUndefined();
      expect(parsed?.remainingSeats).toBeUndefined();
      expect(parsed?.deficitSeats).toBeUndefined();
      expect(parsed?.utilizationPct).toBeUndefined();
      expect(parsed?.upgradeHint).toBe("当前学校席位已满，请联系管理员增购席位。");
      expect(JSON.stringify(parsed)).not.toContain("NaN");

      // 缺少 remainingSeats 与 deficitSeats 时可依据有效数值自动推导
      const derivableErr = new ApiError(409, "席位不足", "SEAT_LIMIT_EXCEEDED", {
        activeSeats: 95,
        maxSeats: 100,
        requestedSeats: 12,
      });
      const derived = extractSeatLimitErrorDetails(derivableErr, en);
      expect(derived?.remainingSeats).toBe(5);
      expect(derived?.deficitSeats).toBe(7);
      expect(derived?.utilizationPct).toBe(95);
      expect(derived?.message).toBe(en.errors.SEAT_LIMIT_EXCEEDED);
    });

    it("普通非席位错误返回 null，不影响原有 Toast 提示分支", () => {
      expect(extractSeatLimitErrorDetails(new ApiError(400, "格式错误", "VALIDATION_ERROR"), zhCN)).toBeNull();
      expect(extractSeatLimitErrorDetails(new TypeError("Failed to fetch"), zhCN)).toBeNull();
      expect(extractSeatLimitErrorDetails(new Error("generic error"), zhCN)).toBeNull();
      expect(extractSeatLimitErrorDetails(null, zhCN)).toBeNull();
    });
  });

  describe("2. 角色分流文案、报备文本生成与弹窗渲染", () => {
    const exceededDetails = extractSeatLimitErrorDetails(
      new ApiError(409, "席位超限", "SEAT_LIMIT_EXCEEDED", {
        planName: "校园标准版",
        activeSeats: 190,
        maxSeats: 200,
        remainingSeats: 10,
        requestedSeats: 25,
        deficitSeats: 15,
        upgradeHint: "当前活跃席位 190/200（剩余 10），本次需新增 25 人，超出 15 个席位。",
        upgradeRoute: "/settings/billing",
      }),
      zhCN,
    )!;

    const expiredDetails = extractSeatLimitErrorDetails(
      new ApiError(403, "套餐已到期", "PLAN_EXPIRED", {
        planName: "校园试用版",
        activeSeats: 48,
        maxSeats: 50,
        requestedSeats: 5,
        trialEndsAt: "2026-12-31T00:00:00Z",
        upgradeHint: "试用期已到期，存量师生不受影响，请续费升级。",
        upgradeRoute: "/settings/billing",
      }),
      zhCN,
    )!;

    it("管理员渲染 SEAT_LIMIT_EXCEEDED 弹窗：展示已用/上限/请求/缺口指标与「前往套餐与账单中心扩容」主按钮", () => {
      const presentation = resolveSeatLimitDialogPresentation(exceededDetails, "admin", "zh-CN");
      expect(presentation.isAdmin).toBe(true);
      expect(presentation.primaryAdminLabel).toBe("前往套餐与账单中心扩容");
      expect(presentation.hasNumericMetrics).toBe(true);
      expect(presentation.utilizationPct).toBe(95);

      const html = renderToStaticMarkup(
        createElement(SeatLimitUpgradeDialog, {
          open: true,
          onOpenChange: () => {},
          details: exceededDetails,
          userRole: "admin",
          actionContext: "教职工 CSV 批量导入",
        }),
      );

      expect(html).toContain('data-testid="seat-limit-upgrade-dialog"');
      expect(html).toContain('data-seat-role="admin"');
      expect(html).toContain('data-testid="seat-metric-active"');
      expect(html).toContain('data-testid="seat-metric-max"');
      expect(html).toContain('data-testid="seat-metric-requested"');
      expect(html).toContain('data-testid="seat-metric-deficit"');
      expect(html).toContain("+15");
      expect(html).toContain('data-testid="seat-limit-go-billing-btn"');
      expect(html).toContain("前往套餐与账单中心扩容");
      expect(html).not.toContain('data-testid="seat-limit-copy-request-btn"');
      expect(html).not.toContain('data-testid="seat-limit-teacher-escalation-box"');
    });

    it("管理员渲染 PLAN_EXPIRED 弹窗：展示到期时间、存量师生不受影响说明与「前往套餐与账单中心续费」按钮", () => {
      const html = renderToStaticMarkup(
        createElement(SeatLimitUpgradeDialog, {
          open: true,
          onOpenChange: () => {},
          details: expiredDetails,
          userRole: "admin",
          actionContext: "单条开通教职工账号（张老师）",
        }),
      );

      expect(html).toContain('data-seat-error-code="PLAN_EXPIRED"');
      expect(html).toContain('data-testid="seat-limit-expired-at"');
      expect(html).toContain('data-testid="seat-limit-existing-users-notice"');
      expect(html).toContain("存量师生");
      expect(html).toContain('data-testid="seat-limit-go-billing-btn"');
      expect(html).toContain("前往套餐与账单中心续费");
    });

    it("普通任课教师渲染弹窗：屏蔽计费跳转按钮，展示缺口报备摘要与「复制扩容申请说明」按钮", () => {
      const requestText = buildSeatUpgradeRequestText(exceededDetails, {
        actionContext: "班级「高一(1)班」学生花名册批量导入（本次 25 人）",
        locale: "zh-CN",
      });
      expect(requestText).toContain("高一(1)班");
      expect(requestText).toContain("190 / 200");
      expect(requestText).toContain("需至少增购 15 个席位");
      expect(requestText).not.toContain("NaN");
      expect(requestText).not.toContain("undefined");

      const html = renderToStaticMarkup(
        createElement(SeatLimitUpgradeDialog, {
          open: true,
          onOpenChange: () => {},
          details: exceededDetails,
          userRole: "teacher",
          actionContext: "班级「高一(1)班」学生花名册批量导入（本次 25 人）",
        }),
      );

      expect(html).toContain('data-seat-role="teacher"');
      expect(html).toContain('data-testid="seat-limit-teacher-escalation-box"');
      expect(html).toContain('data-testid="seat-limit-copy-request-btn"');
      expect(html).toContain("复制扩容申请说明");
      expect(html).not.toContain('data-testid="seat-limit-go-billing-btn"');
      expect(html).not.toContain("前往套餐与账单中心扩容");
    });

    it("缺少数值字段时安全渲染降级提示，不出现 NaN", () => {
      const fallbackDetails = extractSeatLimitErrorDetails(
        new ApiError(409, "席位不足", "SEAT_LIMIT_EXCEEDED", {
          upgradeHint: "学校席位配额已达上限，请升级套餐。",
        }),
        zhCN,
      )!;

      const html = renderToStaticMarkup(
        createElement(SeatLimitUpgradeDialog, {
          open: true,
          onOpenChange: () => {},
          details: fallbackDetails,
          userRole: "admin",
        }),
      );

      expect(html).toContain('data-testid="seat-limit-fallback-notice"');
      expect(html).toContain("学校席位配额已达上限，请升级套餐。");
      expect(html).not.toContain("NaN");
    });

    it("openSchoolBillingCenter 正确派发应用内 OPEN_SCHOOL_BILLING_EVENT 事件", () => {
      const listeners: Array<(event: Event) => void> = [];
      const mockWindow = {
        dispatchEvent: vi.fn((event: Event) => {
          for (const listener of listeners) listener(event);
          return true;
        }),
      };
      vi.stubGlobal("window", mockWindow);

      const received: string[] = [];
      listeners.push((event) => {
        const detail = (event as CustomEvent<{ subTab: string }>).detail;
        received.push(`${event.type}:${detail.subTab}`);
      });

      openSchoolBillingCenter("plans");
      expect(mockWindow.dispatchEvent).toHaveBeenCalledTimes(1);
      expect(received).toEqual([`${OPEN_SCHOOL_BILLING_EVENT}:plans`]);
    });
  });

  describe("3. 三处入口接线、应用内直达联动与视觉护栏契约", () => {
    it("SchoolStaffManagementPanel 在单条开通与 CSV 批量导入异常处理中接入 SeatLimitUpgradeDialog，普通错误仍弹 Toast", () => {
      const src = readClient("features/teacher/SchoolStaffManagementPanel.tsx");
      expect(src).toContain("SeatLimitUpgradeDialog");
      expect(src).toContain("extractSeatLimitErrorDetails");
      expect(src).toContain("单条开通教职工账号");
      expect(src).toContain("教职工 CSV 批量导入");
      expect(src).toContain('getLocalizedErrorInfo(err, t, "开通教师账号失败")');
      expect(src).toContain('getLocalizedErrorInfo(err, t, "CSV 导入校验失败")');
    });

    it("TeacherClassesView 在学生花名册批量导入异常处理中接入 SeatLimitUpgradeDialog 并透传用户角色", () => {
      const src = readClient("features/teacher/TeacherClassesView.tsx");
      expect(src).toContain("SeatLimitUpgradeDialog");
      expect(src).toContain("extractSeatLimitErrorDetails");
      expect(src).toContain("currentUserRole?: UserRole");
      expect(src).toContain("onOpenSchoolBilling?: () => void");
      expect(src).toContain('toast.error(err instanceof Error ? err.message : "导入学生失败")');
    });

    it("TeacherWorkbench 与 TeacherSystemSettingsView 支持管理员应用内直达 system -> governance -> plans 且严守 isAdmin 边界", () => {
      const workbenchSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const systemSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");

      expect(workbenchSrc).toContain("OPEN_SCHOOL_BILLING_EVENT");
      expect(workbenchSrc).toContain("handleOpenSchoolBilling");
      expect(workbenchSrc).toContain('onSelectTab("system")');
      expect(workbenchSrc).toContain("pendingNavigationTarget={pendingSystemTarget}");
      expect(workbenchSrc).toContain("currentUserRole={workspace?.currentUser?.role}");
      expect(workbenchSrc).toContain('onOpenSchoolBilling={isAdmin ? () => handleOpenSchoolBilling("plans") : undefined}');

      expect(systemSrc).toContain("OPEN_SCHOOL_BILLING_EVENT");
      expect(systemSrc).toContain("pendingNavigationTarget");
      expect(systemSrc).toContain('setActiveSystemTab("governance")');
      expect(systemSrc).toContain('setGovernanceSubTab("plans")');
      expect(systemSrc).toContain("onOpenSchoolBilling={handleOpenBillingFromStaff}");
    });

    it("SeatLimitUpgradeDialog 严格遵守宽居中无方格纸、隐藏原生滚动条且零外部跳转规范", () => {
      const src = readClient("features/teacher/SeatLimitUpgradeDialog.tsx");
      expect(src).toContain('rules="none"');
      expect(src).toContain("max-w-2xl");
      expect(src).toContain("[scrollbar-width:none]");
      expect(src).not.toContain("window.open");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("document.execCommand");
      expect(src).not.toContain("animate-pulse");
    });
  });
});
