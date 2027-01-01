import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParentWeeklyEmailSummaryPreviewResponse } from "@shared/types";
import { ParentCompanionAutomationPanel } from "@/features/parent/ParentCompanionAutomationPanel";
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
});
