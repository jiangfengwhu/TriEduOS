import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPendingActionItem } from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import { AgentHitlActionCard } from "../src/client/features/agent/AgentHitlActionCard";
import {
  GlobalPersonalAssistant,
  resolveAssistantRestoreFocusTarget,
  shouldCloseAssistantOnEscape,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import type { HitlEditableFieldMeta } from "../src/client/lib/agent-store";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeHitlActionWithComplexWidgets(): AgentPendingActionItem {
  const fields: HitlEditableFieldMeta[] = [
    {
      name: "difficulty",
      label: "难度等级",
      type: "string",
      widget: "segmented",
      required: true,
      enum: ["easy", "medium", "hard"],
    },
    {
      name: "tags",
      label: "知识点标签",
      type: "array",
      widget: "tag_list",
    },
    {
      name: "records",
      label: "课堂考勤明细",
      type: "array",
      widget: "attendance_records",
      required: true,
    },
    {
      name: "weights",
      label: "成绩权重分配",
      type: "object",
      widget: "gradebook_weights",
      required: true,
    },
  ];

  return {
    id: "agact_a11y_1",
    runId: "agrun_a11y_1",
    sessionId: "agsess_a11y_1",
    stepSeq: 2,
    schoolId: "sch_01",
    actorUserId: "tch_01",
    actorRole: "teacher",
    toolName: "update_class_records",
    toolCallId: "tc_a11y_1",
    riskLevel: "write",
    title: "更新课堂记录与权重",
    summary: "确认考勤与成绩权重配置",
    impactSummary: "将同步至班级台账",
    paramsSnapshot: {
      difficulty: "medium",
      tags: ["一次函数"],
      records: [
        { studentUserId: "stu_01", status: "present", noteZh: "准时" },
        { studentUserId: "stu_02", status: "late", noteZh: "迟到 3 分钟" },
      ],
      weights: { homework: 40, exam: 60 },
    },
    editableFields: fields,
    editedParams: null,
    workspaceTarget: null,
    refreshDomains: [],
    idempotencyKey: "idem_a11y_1",
    status: "pending",
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe("全局助手桌面端焦点、Escape 关闭与 HITL 表单无障碍标签", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("1. shouldCloseAssistantOnEscape 纯函数决策", () => {
    it("桌面端抽屉打开且焦点在抽屉内或 body 时按 Escape 允许关闭", () => {
      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          targetInsideAside: true,
        }),
      ).toBe(true);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          targetIsBody: true,
        }),
      ).toBe(true);
    });

    it("拦截 IME 组合态、defaultPrevented、图片预览与活动浮层", () => {
      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          isComposing: true,
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          keyCode: 229,
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          defaultPrevented: true,
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          previewImageOpen: true,
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          hasOpenPopup: true,
          targetInsideAside: true,
        }),
      ).toBe(false);
    });

    it("移动端、未打开状态、非 Escape 按键或焦点在主工作区时不关闭", () => {
      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: true,
          key: "Escape",
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: false,
          isMobileViewport: false,
          key: "Escape",
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Enter",
          targetInsideAside: true,
        }),
      ).toBe(false);

      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          targetInsideAside: false,
          targetIsBody: false,
        }),
      ).toBe(false);
    });
  });

  describe("2. 焦点归还回退策略与桌面抽屉无障碍属性", () => {
    it("原触发元素仍在 DOM 时优先归还，卸载后回退至 app-shell-assistant-trigger", () => {
      const connectedBtn = { isConnected: true } as unknown as HTMLElement;
      expect(resolveAssistantRestoreFocusTarget(connectedBtn)).toBe(connectedBtn);

      const fallbackTrigger = { isConnected: true } as unknown as HTMLElement;
      const querySelector = vi.fn().mockReturnValue(fallbackTrigger);
      vi.stubGlobal("document", { querySelector });

      const disconnectedBtn = { isConnected: false } as unknown as HTMLElement;
      expect(resolveAssistantRestoreFocusTarget(disconnectedBtn)).toBe(fallbackTrigger);
      expect(querySelector).toHaveBeenCalledWith('[data-testid="app-shell-assistant-trigger"]');
    });

    it("桌面端收起态不再使用 hidden 硬切，具备 inert、aria-hidden 与真实过渡类名", () => {
      const htmlClosed = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SandboxProvider, {
            isSandbox: true,
            onUpgradeToAuth: () => {},
            children: createElement(GlobalPersonalAssistant, {
              open: false,
              onClose: () => {},
              role: "teacher",
              sectionLabel: "教学书桌",
            }),
          }),
        }),
      );

      expect(htmlClosed).toContain('data-testid="global-personal-assistant"');
      expect(htmlClosed).toContain('data-state="closed"');
      expect(htmlClosed).toContain('aria-hidden="true"');
      expect(htmlClosed).toContain("w-0");
      expect(htmlClosed).toContain("opacity-0");
      expect(htmlClosed).toContain("pointer-events-none");
      expect(htmlClosed).toContain("motion-reduce:transition-none");
      expect(htmlClosed).not.toMatch(/data-testid="global-personal-assistant"[^>]*class="hidden"/);

      const src = readClient("features/agent/GlobalPersonalAssistant.tsx");
      expect(src).toContain("inert={!open}");
      expect(src).toContain("tabIndex={-1}");
    });
  });

  describe("3. AgentHitlActionCard 分组与控件 ARIA 语义", () => {
    it("中文模式下渲染 segmented radiogroup/radio、tag_list aria-label 与多行分组及行号 aria-label", () => {
      const html = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(AgentHitlActionCard, {
            action: makeHitlActionWithComplexWidgets(),
            role: "teacher",
            locale: "zh-CN",
          }),
        }),
      );

      // segmented -> radiogroup + radio + aria-checked
      expect(html).toContain('role="radiogroup"');
      expect(html).toContain('role="radio"');
      expect(html).toContain('aria-checked="true"');
      expect(html).toContain('aria-checked="false"');

      // tag_list pure icon add button
      expect(html).toContain('aria-label="添加 知识点标签"');

      // attendance_records group + row controls
      expect(html).toContain('data-hitl-widget="attendance_records"');
      expect(html).toContain('role="group"');
      expect(html).toContain("aria-labelledby=");
      expect(html).toContain('aria-label="第 1 行学生 ID"');
      expect(html).toContain('aria-label="第 1 行考勤状态"');
      expect(html).toContain('aria-label="第 1 行考勤备注"');
      expect(html).toContain('aria-label="第 2 行学生 ID"');

      // gradebook_weights group + row controls
      expect(html).toContain('data-hitl-widget="gradebook_weights"');
      expect(html).toContain('aria-label="第 1 行权重分类"');
      expect(html).toContain('aria-label="第 1 行权重百分比"');
      expect(html).toContain('aria-label="第 2 行权重分类"');
      expect(html).toContain('aria-label="第 2 行权重百分比"');
    });

    it("英文模式下 tag_list 与多行控件输出英文 aria-label", () => {
      const html = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(AgentHitlActionCard, {
            action: makeHitlActionWithComplexWidgets(),
            role: "teacher",
            locale: "en",
          }),
        }),
      );

      expect(html).toContain('aria-label="Add 知识点标签"');
      expect(html).toContain('aria-label="Row 1 student ID"');
      expect(html).toContain('aria-label="Row 1 attendance status"');
      expect(html).toContain('aria-label="Row 1 attendance note"');
      expect(html).toContain('aria-label="Row 1 weight category"');
      expect(html).toContain('aria-label="Row 1 weight percentage"');
    });
  });
});
