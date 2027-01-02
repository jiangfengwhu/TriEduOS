import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParentWeeklyEmailSummaryPreviewResponse } from "@shared/types";
import { ParentCompanionAutomationPanel } from "@/features/parent/ParentCompanionAutomationPanel";
import { resolveFocusedWeeklyReportId } from "@/features/parent/ParentWeeklyReportView";
import {
  filterFamilyPacksByScope,
  resolveFamilyPackChildLabel,
} from "@/features/agent/FamilyAIPackDialog";
import { parseWorkspaceUrl } from "@/lib/url-routing";
import type { FamilyAIPackRecord } from "@/lib/ai-governance-api";
import parentZhCN from "@/i18n/namespaces/parent/zh-CN";
import parentEn from "@/i18n/namespaces/parent/en";

const ROOT = resolve(import.meta.dirname, "..");

function makeEmailSummary(
  overrides: Partial<ParentWeeklyEmailSummaryPreviewResponse> = {},
): ParentWeeklyEmailSummaryPreviewResponse {
  return {
    mailConfigured: true,
    recipientEmail: "parent.zhang@school.edu",
    maskedEmail: "p***@school.edu",
    hasValidEmail: true,
    subscriptionEnabled: true,
    frequency: "weekly",
    preview: {
      subject: "张宇涵 本周学情摘要（2026-12-21 ~ 2026-12-27）",
      periodLabel: "2026-12-21 ~ 2026-12-27",
      locale: "zh-CN",
      childName: "张宇涵",
      schoolName: "星火实验中学",
      summary: "本周学习节奏稳健，数学作业表现亮眼。",
      highlights: ["数学一次函数练习获 94 分", "全周出勤稳定"],
      attentionItems: ["英语 Unit 5 写作待提交"],
      parentTips: ["周末安排 15 分钟请孩子讲解一道错题"],
      attendanceRate: 96,
      completedAssignments: 4,
      totalAssignments: 5,
      reportUrl: "https://portal.school.edu/#/parent/weekly-report?studentId=stu-01&reportId=pwr-01",
      reportId: "pwr-01",
      isSample: false,
    },
    ...overrides,
  };
}

describe("家长每周邮件摘要订阅与预览（ParentCompanionAutomationPanel）", () => {
  it("正常展示已绑定邮箱、已开启订阅徽章、预览与测试发送入口", () => {
    const html = renderToStaticMarkup(
      React.createElement(ParentCompanionAutomationPanel, {
        studentId: "stu-01",
        studentName: "张宇涵",
        initialAutoWorkflow: null,
        initialCustomWorkflows: [],
        initialEmailSummary: makeEmailSummary(),
      }),
    );

    expect(html).toContain('data-testid="parent-weekly-email-summary-card"');
    expect(html).toContain('data-testid="parent-weekly-email-status-badge"');
    expect(html).toContain("已开启 · 每周推送");
    expect(html).toContain('data-testid="parent-weekly-email-bound-address"');
    expect(html).toContain("parent.zhang@school.edu");
    expect(html).toContain('data-testid="parent-weekly-email-toggle"');
    expect(html).toContain('data-testid="parent-weekly-email-preview-btn"');
    expect(html).toContain('data-testid="parent-weekly-email-test-send-btn"');
    expect(html).not.toContain('data-testid="parent-weekly-email-unconfigured-alert"');
  });

  it("未绑定邮箱时展示应用内引导按钮，且学校未启用邮件通道时展示清晰降级提示", () => {
    const html = renderToStaticMarkup(
      React.createElement(ParentCompanionAutomationPanel, {
        studentId: "stu-01",
        studentName: "张宇涵",
        initialAutoWorkflow: null,
        initialCustomWorkflows: [],
        initialEmailSummary: makeEmailSummary({
          mailConfigured: false,
          recipientEmail: "",
          maskedEmail: "",
          hasValidEmail: false,
          subscriptionEnabled: false,
          frequency: "off",
        }),
        onOpenAccountSettings: () => {},
      }),
    );

    expect(html).toContain('data-testid="parent-weekly-email-unconfigured-alert"');
    expect(html).toContain("学校尚未启用邮件通道");
    expect(html).toContain('data-testid="parent-weekly-email-unbound-notice"');
    expect(html).toContain("当前账号尚未绑定有效邮箱");
    expect(html).toContain('data-testid="parent-weekly-email-open-account-btn"');
    expect(html).toContain("前往账号设置");
  });

  it("遵循沙盒写拦截护栏、纯纸张无方格背景、隐藏滚动条宽幅弹窗与应用内闭环规范", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentCompanionAutomationPanel.tsx"),
      "utf8",
    );

    // 沙盒只读写拦截：订阅开关与测试发送均走 useRoleSandboxWriteGuard
    expect(src).toContain('guardWrite("切换每周邮件摘要订阅")');
    expect(src).toContain('guardWrite("发送每周邮件摘要测试邮件")');
    // 偏好持久化调用 PUT /notification-preferences
    expect(src).toContain("updateNotificationPreferencesApi");
    expect(src).toContain("enableWeeklyEmailSummary");
    expect(src).toContain("weeklyEmailFrequency");
    // 视觉与布局约束：纯纸面无方格纸、宽幅居中弹窗、隐藏滚动条、无外链跳转
    expect(src).toContain('rules="none"');
    expect(src).toContain('data-testid="parent-weekly-email-preview-dialog"');
    expect(src).toContain("max-w-2xl");
    expect(src).toContain("scrollbar-none");
    expect(src).not.toContain("window.open");
    expect(src).not.toContain('target="_blank"');
  });

  it("parent 命名空间中英文每周邮件摘要 i18n 文案保持 1:1 键对齐", () => {
    const zhEmailKeys = Object.keys(parentZhCN)
      .filter((k) => k.startsWith("automation.email"))
      .sort();
    const enEmailKeys = Object.keys(parentEn)
      .filter((k) => k.startsWith("automation.email"))
      .sort();

    expect(zhEmailKeys.length).toBeGreaterThanOrEqual(25);
    expect(enEmailKeys).toEqual(zhEmailKeys);
  });

  it("按孩隔离每周邮件订阅：展示仅作用于当前孩子提示，且切换孩子提交独立 studentId", () => {
    const child1Html = renderToStaticMarkup(
      React.createElement(ParentCompanionAutomationPanel, {
        studentId: "stu-01",
        studentName: "张宇涵",
        initialAutoWorkflow: null,
        initialCustomWorkflows: [],
        initialEmailSummary: makeEmailSummary({ subscriptionEnabled: true, frequency: "weekly" }),
      }),
    );
    const child2Html = renderToStaticMarkup(
      React.createElement(ParentCompanionAutomationPanel, {
        studentId: "stu-02",
        studentName: "张宇轩",
        initialAutoWorkflow: null,
        initialCustomWorkflows: [],
        initialEmailSummary: makeEmailSummary({ subscriptionEnabled: false, frequency: "off" }),
      }),
    );

    expect(child1Html).toContain('data-testid="parent-weekly-email-child-scope-badge"');
    expect(child1Html).toContain("仅作用于当前孩子");
    expect(child1Html).toContain("仅作用于「张宇涵」");
    expect(child1Html).toContain("已开启 · 每周推送");

    expect(child2Html).toContain("仅作用于「张宇轩」");
    expect(child2Html).toContain("未开启");

    const src = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentCompanionAutomationPanel.tsx"),
      "utf8",
    );
    expect(src).toMatch(/updateNotificationPreferencesApi\(\{\s*studentId,/);
  });
});

describe("多孩深链切孩与周报定位（url-routing / App / ParentWorkbench / ParentWeeklyReportView）", () => {
  it("同时兼容旧邮件 studentId 与规范 childId，并解析 reportId 回填 entityId", () => {
    const legacy = parseWorkspaceUrl("/", "", "#/parent/weekly-report?studentId=child2&reportId=rep2");
    expect(legacy.roleHint).toBe("parent");
    expect(legacy.tab).toBe("weekly-report");
    expect(legacy.childId).toBe("child2");
    expect(legacy.reportId).toBe("rep2");
    expect(legacy.entityId).toBe("rep2");

    const canonical = parseWorkspaceUrl("/", "", "#/parent/weekly-report?childId=child2&reportId=rep2");
    expect(canonical.roleHint).toBe("parent");
    expect(canonical.tab).toBe("weekly-report");
    expect(canonical.childId).toBe("child2");
    expect(canonical.reportId).toBe("rep2");
    expect(canonical.entityId).toBe("rep2");
  });

  it("resolveFocusedWeeklyReportId 仅在当前孩子匹配且列表存在目标周报时自动选中", () => {
    const reports = [{ id: "rep1" }, { id: "rep2" }];
    const focus = {
      targetEntityId: "rep2",
      category: "weekly-report",
      childStudentId: "child2",
      nonce: 1001,
    };

    expect(resolveFocusedWeeklyReportId(reports, "child2", focus)).toBe("rep2");
    expect(resolveFocusedWeeklyReportId(reports, "child1", focus)).toBeNull();
    expect(resolveFocusedWeeklyReportId([{ id: "rep1" }], "child2", focus)).toBeNull();
  });

  it("App.tsx 与 ParentWorkbench.tsx 全链路透传多孩 childId 与 reportId 聚焦状态", () => {
    const appSrc = readFileSync(resolve(ROOT, "src/client/App.tsx"), "utf8");
    const workbenchSrc = readFileSync(
      resolve(ROOT, "src/client/features/workspaces/ParentWorkbench.tsx"),
      "utf8",
    );

    expect(appSrc).toContain("parsed.reportId ?? parsed.entityId ?? null");
    expect(appSrc).toContain("childStudentId: parsed.childId ?? null");
    expect(workbenchSrc).toMatch(
      /<ParentWeeklyReportView[\s\S]*notificationFocus=\{notificationFocus\}[\s\S]*onClearNotificationFocus=\{onClearNotificationFocus\}/,
    );
  });
});

describe("家庭 AI 加量包多孩归属标识与筛选（FamilyAIPackDialog）", () => {
  const samplePacks: FamilyAIPackRecord[] = [
    {
      id: "fpk-1",
      schoolId: "sch-1",
      parentUserId: "par-1",
      studentUserId: "stu-01",
      studentName: "张宇涵",
      orderNo: "FAM-001",
      packCode: "family_500k",
      packName: "家庭伴学 50 万包",
      totalTokens: 500000,
      usedTokens: 100000,
      remainingTokens: 400000,
      priceCents: 1990,
      currency: "CNY",
      paymentProvider: "wechat",
      status: "active",
      expiresAt: "2027-06-01T00:00:00Z",
      createdAt: "2027-01-01T00:00:00Z",
      updatedAt: "2027-01-01T00:00:00Z",
    },
    {
      id: "fpk-2",
      schoolId: "sch-1",
      parentUserId: "par-1",
      studentUserId: "stu-02",
      studentName: "张宇轩",
      orderNo: "FAM-002",
      packCode: "family_500k",
      packName: "家庭伴学 50 万包",
      totalTokens: 500000,
      usedTokens: 0,
      remainingTokens: 500000,
      priceCents: 1990,
      currency: "CNY",
      paymentProvider: "wechat",
      status: "active",
      expiresAt: "2027-06-01T00:00:00Z",
      createdAt: "2027-01-02T00:00:00Z",
      updatedAt: "2027-01-02T00:00:00Z",
    },
    {
      id: "fpk-3",
      schoolId: "sch-1",
      parentUserId: "par-1",
      studentUserId: null,
      studentName: null,
      orderNo: "FAM-003",
      packCode: "family_1m",
      packName: "家庭共享 100 万包",
      totalTokens: 1000000,
      usedTokens: 0,
      remainingTokens: 1000000,
      priceCents: 3690,
      currency: "CNY",
      paymentProvider: "alipay",
      status: "active",
      expiresAt: "2027-06-01T00:00:00Z",
      createdAt: "2027-01-03T00:00:00Z",
      updatedAt: "2027-01-03T00:00:00Z",
    },
  ];

  it("正确生成归属孩子标签（孩子姓名 / 全家庭共享）并准确执行当前孩子与全部订单筛选", () => {
    expect(resolveFamilyPackChildLabel(samplePacks[0])).toBe("张宇涵");
    expect(resolveFamilyPackChildLabel(samplePacks[1])).toBe("张宇轩");
    expect(resolveFamilyPackChildLabel(samplePacks[2])).toBe("全家庭共享");

    const all = filterFamilyPacksByScope(samplePacks, "all", "stu-01");
    expect(all.map((p) => p.id)).toEqual(["fpk-1", "fpk-2", "fpk-3"]);

    const child1Only = filterFamilyPacksByScope(samplePacks, "current", "stu-01");
    expect(child1Only.map((p) => p.id)).toEqual(["fpk-1"]);

    const child2Only = filterFamilyPacksByScope(samplePacks, "current", "stu-02");
    expect(child2Only.map((p) => p.id)).toEqual(["fpk-2"]);
  });

  it("FamilyAIPackDialog 渲染每笔订单归属徽章及「当前孩子 / 全部订单」筛选控件", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/agent/FamilyAIPackDialog.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="family-packs-scope-filter"');
    expect(src).toContain('data-testid="family-packs-filter-current"');
    expect(src).toContain('data-testid="family-packs-filter-all"');
    expect(src).toContain("data-testid={`family-pack-child-badge-${pack.id}`}");
    expect(src).toContain("当前孩子");
    expect(src).toContain("全部订单");
    expect(src).toContain("全家庭共享");
  });
});
