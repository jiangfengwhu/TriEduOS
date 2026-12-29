import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRecentCommandStorageKey,
  clearRecentCommandItems,
  loadRecentCommandItems,
  MAX_RECENT_COMMAND_ITEMS,
  recordRecentCommandItem,
} from "../src/client/lib/command-recent";
import {
  MAX_EMPTY_STATE_COMMAND_ITEMS,
  planEmptyStateCommandSections,
} from "../src/client/features/shell/ShellCommandPalette";
import { canRoleConfigurePersonalByok } from "../src/client/features/shell/PersonalAISettingsDialog";
import {
  detectBrowserTimezone,
  TEACHER_WORKFLOW_SCHEDULE_PRESETS,
} from "../src/client/features/teacher/TeacherAgentWorkflowsPanel";
import type { AIPromptTemplateItem } from "../src/client/api";
import type { ShellCommandGroup, ShellNavItem } from "../src/client/features/shell/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

describe("统一壳层、三角色语义 ⌘K 与 AI 助手收口回归测试", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  describe("1. 三角色语义 ⌘K、用户+角色隔离最近访问与空态 ≤ 15 条上限", () => {
    it("command-recent 按 userId + role 严格隔离，最多保留 5 条并按最近访问倒序去重", () => {
      const storage = createMemoryStorage();
      Object.defineProperty(globalThis, "window", {
        value: { localStorage: storage },
        configurable: true,
        writable: true,
      });

      expect(buildRecentCommandStorageKey("", "teacher")).toBeNull();
      expect(buildRecentCommandStorageKey("u1", "teacher")).not.toBe(
        buildRecentCommandStorageKey("u1", "student"),
      );
      expect(buildRecentCommandStorageKey("u1", "teacher")).not.toBe(
        buildRecentCommandStorageKey("u2", "teacher"),
      );

      for (let i = 1; i <= 7; i += 1) {
        recordRecentCommandItem("u1", "teacher", {
          id: `item-${i}`,
          label: `条目 ${i}`,
          targetTab: "classes",
          visitedAt: i * 1000,
        });
      }
      // 再次访问 item-3，应置顶且去重
      recordRecentCommandItem("u1", "teacher", {
        id: "item-3",
        label: "条目 3",
        targetTab: "classes",
        visitedAt: 99999,
      });

      const teacherItems = loadRecentCommandItems("u1", "teacher");
      expect(teacherItems).toHaveLength(MAX_RECENT_COMMAND_ITEMS);
      expect(teacherItems[0]?.id).toBe("item-3");
      expect(teacherItems.map((x) => x.id)).toEqual([
        "item-3",
        "item-7",
        "item-6",
        "item-5",
        "item-4",
      ]);

      // 切换角色或用户不得串用历史
      expect(loadRecentCommandItems("u1", "student")).toEqual([]);
      expect(loadRecentCommandItems("u2", "teacher")).toEqual([]);

      clearRecentCommandItems("u1", "teacher");
      expect(loadRecentCommandItems("u1", "teacher")).toEqual([]);
    });

    it("planEmptyStateCommandSections 在任意角色与满载数据下严格保证空态总数 ≤ 15，考试锁定时屏蔽 AI 项", () => {
      const makeGroups = (count: number): ShellCommandGroup[] => [
        {
          id: "role-group",
          heading: "角色快捷动作",
          items: Array.from({ length: count }, (_, idx) => ({
            id: `act-${idx}`,
            label: `动作 ${idx}`,
            onSelect: () => {},
          })),
        },
      ];
      const navItems: ShellNavItem[] = Array.from({ length: 8 }, (_, idx) => ({
        id: `tab-${idx}`,
        label: `页签 ${idx}`,
        icon: null,
      }));
      const templates: AIPromptTemplateItem[] = Array.from({ length: 5 }, (_, idx) => ({
        id: `tpl-${idx}`,
        schoolId: "sch-1",
        userId: "u1",
        command: `cmd${idx}`,
        title: `模板 ${idx}`,
        description: "",
        content: `模板内容 ${idx}`,
        keywords: [],
        isPinned: idx === 0,
        useCount: 10 - idx,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }));
      const recent = Array.from({ length: 5 }, (_, idx) => ({
        id: `rec-${idx}`,
        label: `最近 ${idx}`,
        targetTab: "overview",
        visitedAt: 1000 - idx,
      }));

      // 满载教师态
      const teacherPlan = planEmptyStateCommandSections({
        recentItems: recent,
        commandGroups: makeGroups(12),
        navItems,
        customTemplates: templates,
        builtInAiCount: 2,
        isExamLocked: false,
        preferenceCount: 4,
      });
      expect(teacherPlan.totalCount).toBeLessThanOrEqual(MAX_EMPTY_STATE_COMMAND_ITEMS);
      expect(teacherPlan.totalCount).toBe(15);
      expect(teacherPlan.customTemplates).toHaveLength(2);
      expect(teacherPlan.builtInAiCount).toBe(0);

      // 学生考试锁定态：必须彻底屏蔽 AI 入口
      const examLockedPlan = planEmptyStateCommandSections({
        recentItems: recent,
        commandGroups: makeGroups(4),
        navItems,
        customTemplates: [],
        builtInAiCount: 2,
        isExamLocked: true,
        preferenceCount: 4,
      });
      expect(examLockedPlan.showAssistantToggle).toBe(false);
      expect(examLockedPlan.customTemplates).toHaveLength(0);
      expect(examLockedPlan.builtInAiCount).toBe(0);
      expect(examLockedPlan.totalCount).toBeLessThanOrEqual(MAX_EMPTY_STATE_COMMAND_ITEMS);
    });

    it("三端工作台均通过 workbenchCommandGroups 注入语义命令，且 ⌘K 支持动态发送至 AI 与自定义模板同步", () => {
      const appSrc = readClient("App.tsx");
      const studentWbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const parentWbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");

      expect(appSrc).toContain("workbenchCommandGroups");
      expect(appSrc).toContain("setWorkbenchCommandGroups([])");
      expect(studentWbSrc).toContain('id: "student-actions"');
      expect(studentWbSrc).toContain('id: "student-socratic-tutor"');
      expect(studentWbSrc).toContain("if (!examLocked)");
      expect(parentWbSrc).toContain('id: "parent-actions"');
      expect(parentWbSrc).toContain('id: "parent-link-child"');
      expect(parentWbSrc).toContain('id: "parent-switch-all-children"');

      expect(paletteSrc).toContain('data-testid="command-item-custom-ai-prompt"');
      expect(paletteSrc).toContain("usePromptRegistry");
      expect(paletteSrc).toContain("selectCommandPalettePrompts");
      expect(paletteSrc).toContain("recordPromptTemplateUse");
    });
  });

  describe("2. AI 指令模板与定时自动化工作流收口至宽屏「AI 自动化与指令中心」，窄侧栏回归纯净对话", () => {
    it("GlobalPersonalAssistant 窄侧栏移除重型子视图，保留「存为 / 模板」与跳转至全宽自动化中心入口", () => {
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const hubSrc = readClient("features/shell/AIAutomationHubWorkspace.tsx");
      expect(assistantSrc).not.toContain('data-testid="assistant-subview-bar"');
      expect(assistantSrc).not.toContain("AIInstructionsAndPromptsTab");
      expect(assistantSrc).not.toContain("TeacherAgentWorkflowsPanel");
      expect(assistantSrc).toContain('data-testid="assistant-save-as-template-btn"');
      expect(assistantSrc).toContain('data-testid="global-assistant-open-automation-hub"');
      expect(hubSrc).toContain('data-testid="ai-automation-hub-workspace"');
      expect(hubSrc).toContain("AIInstructionsAndPromptsTab");
      expect(hubSrc).toContain("TeacherAgentWorkflowsPanel");
    });

    it("TeacherWorkbench 与 AppShell 将自动化与指令入口路由至全宽「AI 自动化与指令中心」", () => {
      const teacherWbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const shellSrc = readClient("features/shell/AppShell.tsx");

      expect(teacherWbSrc).not.toContain('data-testid="teacher-workflows-trigger"');
      expect(teacherWbSrc).toContain('openAIAutomationHub({ section: "automation" })');
      expect(shellSrc).toContain('data-testid="app-shell-assistant-pending-badge"');
      expect(shellSrc).toContain("OPEN_AI_AUTOMATION_HUB_EVENT");
      expect(shellSrc).toContain("AIAutomationHubWorkspace");
    });

    it("TeacherAgentWorkflowsPanel 提供 K12 自然语言快捷定时预设与折叠高级时间设置", () => {
      expect(detectBrowserTimezone()).toBeTruthy();
      expect(TEACHER_WORKFLOW_SCHEDULE_PRESETS.teacher_daily_missing_homework.length).toBeGreaterThanOrEqual(3);
      expect(TEACHER_WORKFLOW_SCHEDULE_PRESETS.teacher_weekly_weakness_brief.length).toBeGreaterThanOrEqual(2);

      const panelSrc = readClient("features/teacher/TeacherAgentWorkflowsPanel.tsx");
      expect(panelSrc).toContain("Collapsible");
      expect(panelSrc).toContain("高级时间设置");
      expect(panelSrc).toContain("onFocusInAssistant");
    });
  });

  describe("3. 分角色 K12 去极客化与工作台首屏减压（兼容 PR #450 学生端右侧统一导学架构）", () => {
    it("AppShell 去除顶栏 ⌘K/⌘J 视觉键帽与重复「个人 AI」按钮，保留键盘监听与学生端右侧助手入口", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).not.toContain("<kbd");
      expect(shellSrc).not.toContain('data-testid="app-shell-topbar-ai-settings"');
      expect(shellSrc).toContain('data-testid="app-shell-open-preferences"');
      expect(shellSrc).toContain('openPreferencesCenter("ai")');
      expect(shellSrc).toContain('data-testid="app-shell-assistant-trigger"');
      expect(shellSrc).toContain('if (key === "k")');
      expect(shellSrc).toContain('else if (key === "j")');
    });

    it("PersonalAISettingsDialog 默认仅 admin 开放 BYOK，学生/家长展示温和友好额度状态", () => {
      expect(canRoleConfigurePersonalByok("admin")).toBe(true);
      expect(canRoleConfigurePersonalByok("teacher")).toBe(false);
      expect(canRoleConfigurePersonalByok("student")).toBe(false);
      expect(canRoleConfigurePersonalByok("parent")).toBe(false);

      const dialogSrc = readClient("features/shell/PersonalAISettingsDialog.tsx");
      expect(dialogSrc).toContain('data-testid="ai-dialog-k12-friendly-status"');
      expect(dialogSrc).toContain('data-testid="ai-dialog-go-assistant-instructions"');
      expect(dialogSrc).not.toContain("AIInstructionsAndPromptsTab");
    });

    it("StudentWorkbench 移除常驻工具条并保留醒目考试锁横幅，StudentOverviewView 承接紧凑加入班级入口", () => {
      const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const overviewSrc = readClient("features/student/StudentOverviewView.tsx");

      expect(wbSrc).not.toContain('data-testid="student-workbench-utility-bar"');
      expect(wbSrc).toContain('data-testid="student-exam-lock-banner"');
      expect(wbSrc).toContain('data-testid="student-exam-lock-badge"');
      expect(overviewSrc).toContain('data-testid="student-overview-join-class-btn"');
    });
  });
});
