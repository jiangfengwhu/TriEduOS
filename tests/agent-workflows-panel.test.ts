import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentWorkflowsPanel } from "../src/client/components/agent/AgentWorkflowsPanel";
import type { AgentWorkflowItem } from "../src/shared/types";

const CJK_REGEX = /[\u4e00-\u9fff]/;

function makeWorkflow(overrides?: Partial<AgentWorkflowItem>): AgentWorkflowItem {
  return {
    id: "agwf_demo01",
    schoolId: "sch_1",
    userId: "u_teacher_1",
    role: "teacher",
    studentId: null,
    classId: "cls_math_9a",
    name: "每日作业催交汇总",
    templateType: "teacher_daily_missing_homework",
    cronExpr: "0 17 * * 1-5",
    timezone: "Asia/Shanghai",
    customPrompt: "重点关注数学作业未交名单",
    enabled: true,
    nextRunAt: "2026-12-28T09:00:00Z",
    lastRunAt: "2026-12-25T09:00:00Z",
    lastRunStatus: "awaiting_confirmation",
    lastRunId: "agrun_001",
    lastSessionId: "agses_001",
    lastErrorMessage: null,
    createdAt: "2026-12-20T08:00:00Z",
    updatedAt: "2026-12-25T09:01:00Z",
    ...overrides,
  };
}

describe("AgentWorkflowsPanel", () => {
  it("renders teacher preset templates, active schedule card, toggle switch, run-now and jump-to-result controls in zh-CN", () => {
    const html = renderToStaticMarkup(
      createElement(AgentWorkflowsPanel, {
        role: "teacher",
        locale: "zh-CN",
        onJumpToRun: vi.fn(),
        initialWorkflows: [makeWorkflow()],
      }),
    );

    expect(html).toContain("自动化计划");
    expect(html).toContain("每日作业催交汇总");
    expect(html).toContain("每周班级薄弱点预警简报");
    expect(html).not.toContain("每周孩子成长简报");
    expect(html).toContain("0 17 * * 1-5");
    expect(html).toContain("待人工确认");
    expect(html).toContain("立即试运行");
    expect(html).toContain("查看最近结果");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
  });

  it("renders parent preset template and hides teacher templates", () => {
    const html = renderToStaticMarkup(
      createElement(AgentWorkflowsPanel, {
        role: "parent",
        locale: "zh-CN",
        selectedChildId: "stu_01",
        onJumpToRun: vi.fn(),
        initialWorkflows: [],
      }),
    );

    expect(html).toContain("每周孩子成长简报");
    expect(html).not.toContain("每日作业催交汇总");
    expect(html).not.toContain("每周班级薄弱点预警简报");
    expect(html).toContain("还没有配置自动化计划");
  });

  it("renders pure English copy with zero CJK leakage when locale is en", () => {
    const html = renderToStaticMarkup(
      createElement(AgentWorkflowsPanel, {
        role: "teacher",
        locale: "en",
        onJumpToRun: vi.fn(),
        initialWorkflows: [
          makeWorkflow({
            name: "Daily Homework Digest",
            customPrompt: "Focus on math homework",
            lastRunStatus: "completed",
          }),
        ],
      }),
    );

    expect(html).toContain("Scheduled Workflows");
    expect(html).toContain("Daily Missing Homework Digest");
    expect(html).toContain("Run Now");
    expect(html).toContain("Last Result");
    expect(CJK_REGEX.test(html)).toBe(false);
  });

  it("wires workflows tab into GlobalAgentDrawer without modifying global i18n dictionaries", () => {
    const drawerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf-8",
    );
    expect(drawerSrc).toContain("AgentWorkflowsPanel");
    expect(drawerSrc).toContain("agent-subview-tab-workflows");
    expect(drawerSrc).toContain("自动化计划");
  });
});
