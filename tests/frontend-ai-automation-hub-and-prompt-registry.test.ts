import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, beforeEach } from "vitest";
import type { AIPromptTemplateItem } from "@/lib/ai-custom-instructions-api";
import {
  BUILT_IN_COMMAND_AI_ACTIONS,
  BUILT_IN_INLINE_TEXT_ASSIST_PRESETS,
  BUILT_IN_ROLE_QUICK_PROMPTS,
  canRoleConsumeCustomPromptTemplates,
  resetPromptRegistryCacheForTests,
  selectCommandPalettePrompts,
  selectInlineAssistPresets,
  selectSidebarQuickPrompts,
  sortCustomPromptTemplates,
  toUnifiedCustomPromptEntry,
} from "@/lib/prompt-registry";
import {
  STUDENT_SCHEDULE_PRESETS,
  StudentWorkflowsContent,
  DEFAULT_STUDENT_WORKFLOW_TEMPLATE,
} from "@/features/student/StudentWorkflowsSheet";
import { ParentCompanionAutomationPanel } from "@/features/parent/ParentCompanionAutomationPanel";
import type { AgentWorkflowItem } from "@shared/types";

const ROOT = resolve(import.meta.dirname, "..");

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makePromptTemplate(
  overrides: Partial<AIPromptTemplateItem> & { id: string; command: string; title: string },
): AIPromptTemplateItem {
  return {
    id: overrides.id,
    schoolId: "sch-01",
    userId: "usr-teacher-01",
    command: overrides.command,
    title: overrides.title,
    description: overrides.description ?? "",
    content: overrides.content ?? `执行 ${overrides.title}`,
    keywords: overrides.keywords ?? [],
    isPinned: overrides.isPinned ?? false,
    useCount: overrides.useCount ?? 0,
    updatedAt: overrides.updatedAt ?? "2026-12-20T00:00:00Z",
    createdAt: overrides.createdAt ?? "2026-12-10T00:00:00Z",
  };
}

describe("AI 自动化与指令中心 + 跨端统一提示词注册层回归测试", () => {
  beforeEach(() => {
    resetPromptRegistryCacheForTests();
  });

  describe("1. 跨端统一提示词注册层（prompt-registry）", () => {
    it("内置三类端面提示词均已统一收口至 prompt-registry 且保持完整", () => {
      expect(BUILT_IN_ROLE_QUICK_PROMPTS.teacher.length).toBeGreaterThanOrEqual(3);
      expect(BUILT_IN_ROLE_QUICK_PROMPTS.student.length).toBeGreaterThanOrEqual(3);
      expect(BUILT_IN_ROLE_QUICK_PROMPTS.parent.length).toBeGreaterThanOrEqual(3);

      expect(BUILT_IN_INLINE_TEXT_ASSIST_PRESETS.direct_message.length).toBeGreaterThanOrEqual(4);
      expect(BUILT_IN_INLINE_TEXT_ASSIST_PRESETS.announcement.length).toBeGreaterThanOrEqual(4);
      expect(BUILT_IN_INLINE_TEXT_ASSIST_PRESETS.lesson_plan.length).toBeGreaterThanOrEqual(4);
      expect(BUILT_IN_INLINE_TEXT_ASSIST_PRESETS.grading_feedback.length).toBeGreaterThanOrEqual(4);

      expect(BUILT_IN_COMMAND_AI_ACTIONS.teacher.length).toBeGreaterThanOrEqual(2);
      expect(BUILT_IN_COMMAND_AI_ACTIONS.student.length).toBeGreaterThanOrEqual(2);
      expect(BUILT_IN_COMMAND_AI_ACTIONS.parent.length).toBeGreaterThanOrEqual(2);
    });

    it("sortCustomPromptTemplates 按置顶优先、使用频次倒序、更新时间倒序稳定排序", () => {
      const items: AIPromptTemplateItem[] = [
        makePromptTemplate({
          id: "tpl-low",
          command: "low",
          title: "低频模板",
          useCount: 2,
          isPinned: false,
          updatedAt: "2026-12-21T00:00:00Z",
        }),
        makePromptTemplate({
          id: "tpl-high",
          command: "high",
          title: "高频模板",
          useCount: 15,
          isPinned: false,
          updatedAt: "2026-12-19T00:00:00Z",
        }),
        makePromptTemplate({
          id: "tpl-pin-1",
          command: "pin1",
          title: "置顶模板A",
          useCount: 1,
          isPinned: true,
          updatedAt: "2026-12-18T00:00:00Z",
        }),
        makePromptTemplate({
          id: "tpl-pin-2",
          command: "pin2",
          title: "置顶模板B",
          useCount: 8,
          isPinned: true,
          updatedAt: "2026-12-22T00:00:00Z",
        }),
      ];

      const sorted = sortCustomPromptTemplates(items);
      expect(sorted.map((item) => item.id)).toEqual([
        "tpl-pin-2",
        "tpl-pin-1",
        "tpl-high",
        "tpl-low",
      ]);
    });

    it("仅教师与管理员消费自定义 /command 模板，学生与家长严格隔离", () => {
      expect(canRoleConsumeCustomPromptTemplates("teacher", "teacher")).toBe(true);
      expect(canRoleConsumeCustomPromptTemplates("parent", "admin")).toBe(true);
      expect(canRoleConsumeCustomPromptTemplates("student", "student")).toBe(false);
      expect(canRoleConsumeCustomPromptTemplates("parent", "parent")).toBe(false);

      const customTemplates = [
        makePromptTemplate({
          id: "tpl-warm",
          command: "warm-note",
          title: "温和家校便签",
          content: "用温暖鼓励口吻总结孩子本周课堂亮点",
          isPinned: true,
          useCount: 10,
        }),
      ];

      const teacherSidebar = selectSidebarQuickPrompts({
        role: "teacher",
        userRole: "teacher",
        customTemplates,
      });
      expect(teacherSidebar[0]?.source).toBe("custom");
      expect(teacherSidebar[0]?.command).toBe("warm-note");

      const studentSidebar = selectSidebarQuickPrompts({
        role: "student",
        userRole: "student",
        customTemplates,
      });
      expect(studentSidebar.every((item) => item.source === "builtin")).toBe(true);

      const teacherInline = selectInlineAssistPresets({
        role: "teacher",
        userRole: "teacher",
        scenario: "direct_message",
        customTemplates,
      });
      expect(teacherInline.customPresets).toHaveLength(1);
      expect(teacherInline.customPresets[0]?.command).toBe("warm-note");

      const parentInline = selectInlineAssistPresets({
        role: "parent",
        userRole: "parent",
        scenario: "parent_message",
        customTemplates,
      });
      expect(parentInline.customPresets).toHaveLength(0);

      const teacherCmd = selectCommandPalettePrompts({
        role: "teacher",
        userRole: "teacher",
        customTemplates,
      });
      expect(teacherCmd.customTemplates).toHaveLength(1);

      const unified = toUnifiedCustomPromptEntry(customTemplates[0]!);
      expect(unified.surfaces).toEqual(["sidebar_quick", "inline_assist", "command_palette"]);
    });

    it("侧栏、行内改写、命令面板均接入 usePromptRegistry 统一注册层", () => {
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const inlineSrc = readClient("features/agent/InlineTextAssistTrigger.tsx");
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");

      expect(assistantSrc).toContain("usePromptRegistry");
      expect(assistantSrc).toContain("selectSidebarQuickPrompts");
      expect(inlineSrc).toContain("usePromptRegistry");
      expect(inlineSrc).toContain("selectInlineAssistPresets");
      expect(paletteSrc).toContain("usePromptRegistry");
      expect(paletteSrc).toContain("selectCommandPalettePrompts");
    });
  });

  describe("2. 全局助手居中宽屏工作区精简与顶部控件收口", () => {
    it("移除三态子视图、窄侧栏与重型管理面板，顶部收口为聚合状态标识 + 历史/更多/关闭", () => {
      const src = readClient("features/agent/GlobalPersonalAssistant.tsx");
      expect(src).not.toContain("AIInstructionsAndPromptsTab");
      expect(src).not.toContain("TeacherAgentWorkflowsPanel");
      expect(src).not.toContain('data-testid="assistant-subview-bar"');
      expect(src).toContain('data-testid="global-assistant-status-summary"');
      expect(src).toContain('data-testid="global-assistant-more-menu-trigger"');
      expect(src).toContain('data-testid="global-assistant-open-automation-hub"');
      expect(src).toContain('data-testid="global-assistant-close"');
      expect(src).toContain('data-layout-mode="workspace"');
      expect(src).not.toContain('data-layout-mode="sidebar"');
      // 保留「存为 / 模板」并将 prefillTemplateContent 传入全宽自动化中心
      expect(src).toContain("prefillTemplateContent");
      expect(src).toContain("openAIAutomationHub");
    });
  });

  describe("3. 统一全宽「AI 自动化与指令中心」主工作区", () => {
    it("AppShell 懒加载挂载 AIAutomationHubWorkspace 并监听 OPEN_AI_AUTOMATION_HUB_EVENT", () => {
      const appShellSrc = readClient("features/shell/AppShell.tsx");
      const hubSrc = readClient("features/shell/AIAutomationHubWorkspace.tsx");
      const ctxSrc = readClient("features/agent/GlobalAssistantContext.tsx");

      expect(appShellSrc).toContain("OPEN_AI_AUTOMATION_HUB_EVENT");
      expect(appShellSrc).toContain("AIAutomationHubWorkspace");
      expect(ctxSrc).toContain("openAIAutomationHub");
      expect(hubSrc).toContain('data-testid="ai-automation-hub-workspace"');
      expect(hubSrc).toContain('data-testid="ai-automation-hub-tab-instructions"');
      expect(hubSrc).toContain('data-testid="ai-automation-hub-tab-automation"');
      expect(hubSrc).toContain("ParentCompanionAutomationPanel");
      expect(hubSrc).toContain("StudentWorkflowsContent");
    });
  });

  describe("4. 家长端自动周报窄浮层瘦身与宽屏伴学计划承接", () => {
    it("ParentWeeklyReportView 窄浮层仅保留状态、三态开关与跳转入口", () => {
      const src = readClient("features/parent/ParentWeeklyReportView.tsx");
      expect(src).toContain('data-testid="weekly-report-auto-status-badge"');
      expect(src).toContain('data-testid="weekly-report-auto-friday"');
      expect(src).toContain('data-testid="weekly-report-auto-sunday"');
      expect(src).toContain('data-testid="weekly-report-auto-off"');
      expect(src).toContain('data-testid="weekly-report-open-automation-hub"');
      expect(src).not.toContain('data-testid="weekly-report-auto-prompt-input"');
      expect(src).not.toContain('data-testid="parent-custom-workflow-form"');
    });

    it("ParentCompanionAutomationPanel 在宽屏工作区完整承接千字补充要求与自定义伴学计划 CRUD", () => {
      const html = renderToStaticMarkup(
        React.createElement(ParentCompanionAutomationPanel, {
          studentId: "stu-01",
          studentName: "小安",
          initialAutoWorkflow: null,
          initialCustomWorkflows: [],
        }),
      );
      expect(html).toContain('data-testid="parent-companion-automation-panel"');
      expect(html).toContain('data-testid="weekly-report-auto-prompt-input"');
      expect(html).toContain("小安");
      expect(html).toContain("自定义伴学计划");
      expect(html).toContain("新建计划");
    });
  });

  describe("5. 学生端学习节奏卡片去极客化与考试锁护栏", () => {
    it("仅提供简洁学习节奏卡片与开关，绝不向学生暴露 cron/时区或千字提示词表单", () => {
      expect(STUDENT_SCHEDULE_PRESETS.map((p) => p.label)).toEqual([
        "每晚 19:30",
        "工作日 19:30",
        "每周日 19:00",
      ]);

      const src = readClient("features/student/StudentWorkflowsSheet.tsx");
      expect(src).not.toContain('data-testid="student-custom-workflow-form"');
      expect(src).not.toContain("新建学习提醒");
      expect(src).not.toContain("选择时区");

      const mockWf: AgentWorkflowItem = {
        id: "wf-stu-1",
        schoolId: "sch-01",
        userId: "usr-stu-1",
        role: "student",
        studentId: "usr-stu-1",
        classId: null,
        name: "每晚睡前错题速览",
        templateType: "custom_prompt",
        cronExpr: "30 19 * * *",
        timezone: "Asia/Shanghai",
        customPrompt: "整理今日错题",
        enabled: true,
        nextRunAt: "2026-12-28T11:30:00Z",
        lastRunAt: null,
        lastRunStatus: null,
        lastRunId: null,
        lastSessionId: null,
        lastErrorMessage: null,
        createdAt: "2026-12-10T00:00:00Z",
        updatedAt: "2026-12-20T00:00:00Z",
      };

      const html = renderToStaticMarkup(
        React.createElement(StudentWorkflowsContent, {
          isExamLocked: false,
          initialWorkflows: [mockWf],
          initialTemplates: [DEFAULT_STUDENT_WORKFLOW_TEMPLATE],
        }),
      );
      expect(html).toContain('data-testid="student-rhythm-cards"');
      expect(html).toContain('data-testid="student-rhythm-card-nightly"');
      expect(html).toContain('data-testid="student-rhythm-card-weekdays"');
      expect(html).toContain('data-testid="student-rhythm-card-sunday"');
      expect(html).not.toContain("30 19 * * *");
      expect(html).not.toContain("Asia/Shanghai");

      const studentWbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      expect(studentWbSrc).toContain('openAIAutomationHub({ section: "student-rhythm"');
    });
  });
});
