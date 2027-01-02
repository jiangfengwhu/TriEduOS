import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AuthUser, WorkspaceRole } from "../src/shared/types";
import { I18nProvider, SandboxProvider, ThemeProvider } from "../src/client/core";
import {
  AppShell,
  shouldEnableShellCommandPalette,
  shouldShowTopbarStaffControls,
  type ShellCommandGroup,
} from "../src/client/features/shell/AppShell";
import {
  getCommandPaletteCopy,
  MAX_EMPTY_STATE_COMMAND_ITEMS,
  planEmptyStateCommandSections,
} from "../src/client/features/shell/ShellCommandPalette";
import { isTeacherCommandAllowedForClassRole } from "../src/client/lib/class-role-capabilities";

const CLIENT_DIR = path.resolve(__dirname, "../src/client");

function readClient(relPath: string): string {
  return fs.readFileSync(path.join(CLIENT_DIR, relPath), "utf8");
}

function renderShell(role: WorkspaceRole, userRole: AuthUser["role"]): string {
  return renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          SandboxProvider,
          {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: React.createElement(
              AppShell,
              {
                user: {
                  id: `${role}-cmd-1`,
                  email: `${role}@trieduos.edu`,
                  displayName: role === "student" ? "林小宇" : role === "parent" ? "林妈妈" : "张老师",
                  displayNameEn: role === "student" ? "Lin Xiaoyu" : role === "parent" ? "Lin Mom" : "Ms. Zhang",
                  preferredLocale: "zh-CN",
                  role: userRole,
                  schoolId: "school-1",
                },
                role,
                schoolName: "三元示范学校",
                navItems: [{ id: "overview", label: "工作台", icon: React.createElement("span", null, "o") }],
                activeTab: "overview",
                onSelectTab: () => {},
                savedAccounts: [],
                onSwitchAccount: () => {},
                onRemoveSavedAccount: () => {},
                onLogout: () => {},
                onLogoutAll: () => {},
                onRefresh: () => {},
                children: React.createElement("div", null, "content"),
              },
            ),
          },
        ),
      ),
    ),
  );
}

describe("向学生与家长开放全局命令面板并升级三端直达动作", () => {
  describe("1. 壳层命令面板入口解耦与专注/考试锁定边界", () => {
    it("shouldEnableShellCommandPalette 仅对教师与管理员返回 true，对学生与家长返回 false，并在专注或考试锁定时返回 false", () => {
      expect(shouldEnableShellCommandPalette("teacher")).toBe(true);
      expect(shouldEnableShellCommandPalette("teacher", { userRole: "admin" })).toBe(true);
      expect(shouldEnableShellCommandPalette("student", { userRole: "admin" })).toBe(true);
      expect(shouldEnableShellCommandPalette("parent")).toBe(false);
      expect(shouldEnableShellCommandPalette("student")).toBe(false);

      expect(shouldEnableShellCommandPalette("teacher", { isFocusModeActive: true })).toBe(false);
      expect(shouldEnableShellCommandPalette("teacher", { isExamLocked: true })).toBe(false);
      expect(shouldEnableShellCommandPalette("student", { isFocusModeActive: true })).toBe(false);
      expect(shouldEnableShellCommandPalette("student", { isExamLocked: true })).toBe(false);
      expect(
        shouldEnableShellCommandPalette("teacher", {
          isFocusModeActive: true,
          isExamLocked: true,
        }),
      ).toBe(false);

      // shouldShowTopbarStaffControls 仍严格仅限教职/管理员
      expect(shouldShowTopbarStaffControls("teacher", "teacher")).toBe(true);
      expect(shouldShowTopbarStaffControls("teacher", "admin")).toBe(true);
      expect(shouldShowTopbarStaffControls("parent", "parent")).toBe(false);
      expect(shouldShowTopbarStaffControls("student", "student")).toBe(false);
    });

    it("SSR 渲染：仅教师与管理员顶栏显示全局搜索与帮助按钮，学生与家长顶栏不常驻 ⌘K 触发器", () => {
      const teacherHtml = renderShell("teacher", "teacher");
      const adminHtml = renderShell("teacher", "admin");
      const parentHtml = renderShell("parent", "parent");
      const studentHtml = renderShell("student", "student");

      expect(teacherHtml).toContain('data-testid="app-shell-command-trigger"');
      expect(teacherHtml).toContain('data-testid="app-shell-help-trigger"');

      expect(adminHtml).toContain('data-testid="app-shell-command-trigger"');
      expect(adminHtml).toContain('data-testid="app-shell-help-trigger"');

      expect(parentHtml).not.toContain('data-testid="app-shell-command-trigger"');
      expect(parentHtml).not.toContain('data-testid="app-shell-help-trigger"');

      expect(studentHtml).not.toContain('data-testid="app-shell-command-trigger"');
      expect(studentHtml).not.toContain('data-testid="app-shell-help-trigger"');
    });

    it("AppShellInner 读取 isExamLocked、拦截 ⌘K 并在锁定态立即关闭已打开的命令面板", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).toContain("const isExamLocked = useGlobalAssistantExamLocked();");
      expect(shellSrc).toContain("const canOpenCommandPalette = shouldEnableShellCommandPalette(role, {");
      expect(shellSrc).toContain("if (!canOpenCommandPalette) return;");
      expect(shellSrc).toContain("if (!canOpenCommandPalette && commandOpen) {");
      expect(shellSrc).toContain("setCommandOpen(false);");
      expect(shellSrc).toContain("open={commandOpen && canOpenCommandPalette}");
      expect(shellSrc).toContain("onSelectSearchResult?.(item, { isExamLocked });");
    });

    it("App.tsx 学生跨实体搜索命中 tutor / ai-tutor 时强制校验 isExamLocked 保护", () => {
      const appSrc = readClient("App.tsx");
      expect(appSrc).toContain('(item: GlobalSearchItem, options?: { isExamLocked?: boolean })');
      const tutorIdx = appSrc.indexOf('if (rawTab === "tutor" || rawTab === "ai-tutor")');
      expect(tutorIdx).toBeGreaterThan(-1);
      const snippet = appSrc.slice(tutorIdx, tutorIdx + 360);
      expect(snippet).toContain("if (options?.isExamLocked)");
      expect(snippet).toContain("限时测验进行中，AI 导学已锁定");
    });
  });

  describe("2. 家长端直达命令与三合一沟通大厅 / 内联请假卡联动", () => {
    it("ParentWorkbench 注册未读通知、请假表单、联系任课老师三项直达动作", () => {
      const parentWbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
      expect(parentWbSrc).toContain('id: "parent-unread-notices"');
      expect(parentWbSrc).toContain('handleNavigateMessagesSection("notices")');
      expect(parentWbSrc).toContain('id: "parent-request-leave"');
      expect(parentWbSrc).toContain(
        'handleNavigateTimetableSection("schedule", { openLeaveDialog: true })',
      );
      expect(parentWbSrc).toContain('id: "parent-contact-teacher"');
      expect(parentWbSrc).toContain("联系任课老师 / 发送家校消息");
      expect(parentWbSrc).toContain('handleNavigateMessagesSection("letters")');
    });

    it("ParentTimetableNoticesView 展开内联请假卡片并自动聚焦表单输入", () => {
      const timetableSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
      expect(timetableSrc).toContain('data-testid="parent-inline-leave-form"');
      expect(timetableSrc).toContain("if (requestedSection.openLeaveDialog)");
      expect(timetableSrc).toContain("focusTarget.focus({ preventScroll: true })");
    });
  });

  describe("3. 教师端高频创作命令与代课权限过滤", () => {
    it("TeacherWorkbench 新增发布公告、发送家长消息、新建教案命令并传递一次性 initialAction", () => {
      const teacherWbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      expect(teacherWbSrc).toContain('id: "action-create-announcement"');
      expect(teacherWbSrc).toContain('setPendingMessagesAction("create-announcement")');
      expect(teacherWbSrc).toContain('id: "action-send-parent-message"');
      expect(teacherWbSrc).toContain('setPendingMessagesAction("send-parent-message")');
      expect(teacherWbSrc).toContain('id: "action-create-lesson-plan"');
      expect(teacherWbSrc).toContain('setPendingLessonPrepAction("create-lesson-plan")');
      expect(teacherWbSrc).toContain("initialAction={pendingMessagesAction}");
      expect(teacherWbSrc).toContain("initialAction={pendingLessonPrepAction}");
    });

    it("TeacherMessagesView 与 TeacherLessonPrepView 正确消费并清空一次性 initialAction", () => {
      const messagesSrc = readClient("features/teacher/TeacherMessagesView.tsx");
      expect(messagesSrc).toContain('initialAction?: "create-announcement" | "send-parent-message" | null');
      expect(messagesSrc).toContain('if (initialAction === "create-announcement")');
      expect(messagesSrc).toContain('else if (initialAction === "send-parent-message")');
      expect(messagesSrc).toContain("onClearInitialAction?.()");

      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      expect(lessonPrepSrc).toContain('initialAction?: "open-textbooks" | "create-lesson-plan" | null');
      expect(lessonPrepSrc).toContain('else if (initialAction === "create-lesson-plan")');
      expect(lessonPrepSrc).toContain("skipAutoSelectFirstPlanRef.current = true;");
      expect(lessonPrepSrc).toContain("onClearInitialAction?.()");
    });

    it("新增教师创作命令严格受代课权限过滤，非代课角色放行", () => {
      for (const cmdId of [
        "action-create-announcement",
        "action-send-parent-message",
        "action-create-lesson-plan",
      ]) {
        expect(isTeacherCommandAllowedForClassRole("substitute", cmdId)).toBe(false);
        expect(isTeacherCommandAllowedForClassRole("homeroom", cmdId)).toBe(true);
        expect(isTeacherCommandAllowedForClassRole("subject_teacher", cmdId)).toBe(true);
      }
    });
  });

  describe("4. 学生端学习提醒入口与三端空态命令预算", () => {
    it("StudentWorkbench 的 student-open-workflows 直达宽幅 AI 自动化中心且透传 isExamLocked", () => {
      const studentWbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      expect(studentWbSrc).toContain('id: "student-open-workflows"');
      expect(studentWbSrc).toContain(
        'openAIAutomationHub({ section: "student-rhythm", isExamLocked: examLocked })',
      );
      expect(studentWbSrc).not.toContain("StudentWorkflowsSheet");
    });

    it("ShellCommandPalette 三端文案完整且空态命令总数严格 <= MAX_EMPTY_STATE_COMMAND_ITEMS (15)", () => {
      expect(getCommandPaletteCopy("student").placeholder).toContain("错题");
      expect(getCommandPaletteCopy("parent").placeholder).toContain("孩子");
      expect(getCommandPaletteCopy("teacher").placeholder).toContain("教案");

      const largeTeacherGroup: ShellCommandGroup = {
        id: "teacher-actions",
        heading: "高频教务快捷动作",
        items: Array.from({ length: 12 }, (_, idx) => ({
          id: `cmd-${idx}`,
          label: `命令 ${idx}`,
          onSelect: () => {},
        })),
      };

      const plan = planEmptyStateCommandSections({
        recentItems: [
          { id: "r1", label: "最近 1", targetTab: "overview", visitedAt: 1 },
          { id: "r2", label: "最近 2", targetTab: "assignments", visitedAt: 2 },
          { id: "r3", label: "最近 3", targetTab: "messages", visitedAt: 3 },
          { id: "r4", label: "最近 4", targetTab: "timetable", visitedAt: 4 },
        ],
        commandGroups: [largeTeacherGroup],
        navItems: [],
        customTemplates: [],
        builtInAiCount: 3,
        isExamLocked: false,
        preferenceCount: 4,
      });

      expect(MAX_EMPTY_STATE_COMMAND_ITEMS).toBe(15);
      expect(plan.totalCount).toBeLessThanOrEqual(MAX_EMPTY_STATE_COMMAND_ITEMS);
      expect(plan.commandGroups[0]?.items.length).toBeLessThanOrEqual(5);
    });
  });
});
