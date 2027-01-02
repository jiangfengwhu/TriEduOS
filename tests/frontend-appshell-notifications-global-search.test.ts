import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AuthUser, NotificationPreferences, WorkspaceRole } from "@shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";
import { AppShell } from "../src/client/features/shell/AppShell";
import {
  formatUnreadBadgeCount,
  NOTIFICATION_CATEGORY_OPTIONS,
  resolveAppNotificationNavigation,
} from "../src/client/features/shell/NotificationInboxDrawer";
import {
  buildNotificationPreferencesPayload,
  DEFAULT_NOTIFICATION_PREFERENCES_FORM,
  mapPreferencesToForm,
  QUIET_HOURS_PRESETS,
  validateGradeThreshold,
  validateQuietHoursRange,
} from "../src/client/features/shell/NotificationPreferencesDialog";
import {
  getCommandPaletteCopy,
  GLOBAL_SEARCH_DEBOUNCE_MS,
  MAX_GLOBAL_SEARCH_QUERY_LENGTH,
  SEARCH_ENTITY_META,
} from "../src/client/features/shell/ShellCommandPalette";
import { resolveTeacherPrefillRoute } from "../src/client/features/workspaces/TeacherWorkbench";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeUser(role: AuthUser["role"]): AuthUser {
  return {
    id: `u_${role}_test`,
    schoolId: "sch_1",
    role,
    displayName: `${role} 用户`,
    displayNameEn: `${role} User`,
    email: `${role}@trieduos.local`,
    preferredLocale: "zh-CN",
  };
}

function renderShell(role: WorkspaceRole, unreadNotifications: number): string {
  return renderToStaticMarkup(
    createElement(ThemeProvider, {
      children: createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(AppShell, {
          user: makeUser(role),
          role,
          schoolName: "实验中学",
          navItems: [{ id: "overview", label: "工作台总览", icon: null }],
          activeTab: "overview",
          onSelectTab: () => {},
          savedAccounts: [],
          onSwitchAccount: () => {},
          onRemoveSavedAccount: () => {},
          onLogout: () => {},
          onLogoutAll: () => {},
          onRefresh: () => {},
          unreadNotifications,
          children: createElement("div", null, "workspace"),
        }),
      }),
    }),
  );
}

describe("AppShell 顶栏统一通知收件箱、免打扰设置与 Cmd+K 全局跨实体搜索", () => {
  describe("1. API 契约与 AppShell 顶栏未读角标", () => {
    it("markAllNotificationsReadApi 返回类型与后端 markedReadCount/unreadCount 字段对齐", () => {
      const apiSrc = readClient("lib/api.ts");
      expect(apiSrc).toContain("export function markAllNotificationsReadApi()");
      expect(apiSrc).toContain("markedReadCount: number");
      expect(apiSrc).toContain("unreadCount: number");
      expect(apiSrc).not.toContain("markAllNotificationsReadApi(): Promise<{ markedCount: number }>");
    });

    it("formatUnreadBadgeCount 正确格式化 0、普通数字与 99+", () => {
      expect(formatUnreadBadgeCount(0)).toBe("");
      expect(formatUnreadBadgeCount(-3)).toBe("");
      expect(formatUnreadBadgeCount(7)).toBe("7");
      expect(formatUnreadBadgeCount(99)).toBe("99");
      expect(formatUnreadBadgeCount(100)).toBe("99+");
      expect(formatUnreadBadgeCount(256)).toBe("99+");
    });

    it("三端顶栏均渲染通知铃铛，未读角标按 0 / 普通 / 99+ 正确显示，全局搜索入口仅教职员工可见", () => {
      const teacher0 = renderShell("teacher", 0);
      expect(teacher0).toContain('data-testid="app-shell-notifications-trigger"');
      expect(teacher0).toContain('data-testid="app-shell-command-trigger"');
      expect(teacher0).not.toContain('data-testid="app-shell-notifications-badge"');

      const student5 = renderShell("student", 5);
      expect(student5).toContain('data-testid="app-shell-notifications-badge"');
      expect(student5).toContain(">5<");
      expect(student5).not.toContain('data-testid="app-shell-command-trigger"');

      const parent128 = renderShell("parent", 128);
      expect(parent128).toContain('data-testid="app-shell-notifications-badge"');
      expect(parent128).toContain(">99+<");
      expect(parent128).not.toContain('data-testid="app-shell-command-trigger"');
    });

    it("AppShell 通过 React.lazy 懒加载通知抽屉与统一偏好设置抽屉，并贯通通知偏好入口", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
      expect(shellSrc).toMatch(/const\s+NotificationInboxDrawer\s*=\s*lazy\(/);
      expect(shellSrc).toMatch(/const\s+UnifiedPreferencesDrawer\s*=\s*lazy\(/);
      expect(shellSrc).toContain('data-testid="app-shell-open-preferences"');
      expect(shellSrc).toContain('openPreferencesCenter("notifications")');
      expect(prefsSrc).toContain("NotificationPreferencesPanel");
    });
  });

  describe("2. 统一通知收件箱分类与三端路由解析", () => {
    it("提供全部 + 6 类 NotificationCategory 筛选芯片", () => {
      const values = NOTIFICATION_CATEGORY_OPTIONS.map((o) => o.value);
      expect(values).toEqual([
        "all",
        "grade",
        "assignment",
        "announcement",
        "attendance",
        "message",
        "agent",
      ]);
    });

    it("resolveAppNotificationNavigation 将三端 targetView 准确映射到有效工作台 Tab", () => {
      // Teacher
      expect(
        resolveAppNotificationNavigation("teacher", {
          category: "assignment",
          targetView: "grading",
          targetEntityId: "asg-1",
          childStudentId: null,
        }),
      ).toEqual({
        tab: "assignments",
        targetEntityId: "asg-1",
        childStudentId: null,
        category: "assignment",
      });
      expect(
        resolveAppNotificationNavigation("teacher", {
          category: "attendance",
          targetView: "classes:attendance",
          targetEntityId: null,
          childStudentId: null,
        }).tab,
      ).toBe("timetable");
      expect(
        resolveAppNotificationNavigation("teacher", {
          category: "message",
          targetView: "communication",
          targetEntityId: "msg-1",
          childStudentId: null,
        }).tab,
      ).toBe("messages");

      // Student
      expect(
        resolveAppNotificationNavigation("student", {
          category: "assignment",
          targetView: "homework",
          targetEntityId: "asg-2",
          childStudentId: null,
        }).tab,
      ).toBe("assignments");
      expect(
        resolveAppNotificationNavigation("student", {
          category: "announcement",
          targetView: "timetable",
          targetEntityId: "ann-1",
          childStudentId: null,
        }).tab,
      ).toBe("schedule");

      // Parent
      expect(
        resolveAppNotificationNavigation("parent", {
          category: "attendance",
          targetView: "attendance",
          targetEntityId: null,
          childStudentId: "stu-1",
        }),
      ).toEqual({
        tab: "timetable",
        targetEntityId: null,
        childStudentId: "stu-1",
        category: "attendance",
      });
      expect(
        resolveAppNotificationNavigation("parent", {
          category: "grade",
          targetView: "weekly-reports",
          targetEntityId: "rep-1",
          childStudentId: "stu-2",
        }).tab,
      ).toBe("weekly-report");
    });

    it("NotificationInboxDrawer 支持静默标记、紧急穿透与只读沙盒守卫", () => {
      const drawerSrc = readClient("features/shell/NotificationInboxDrawer.tsx");
      expect(drawerSrc).toContain("useIsSandbox");
      expect(drawerSrc).toContain("fetchNotificationsApi");
      expect(drawerSrc).toContain("markNotificationReadApi");
      expect(drawerSrc).toContain("markAllNotificationsReadApi");
      expect(drawerSrc).toContain("免打扰静默");
      expect(drawerSrc).toContain("紧急提醒");
      expect(drawerSrc).toContain("只读体验模式");
    });
  });

  describe("3. 通知偏好与免打扰时段校验逻辑", () => {
    it("validateGradeThreshold 校验 0–100 整数边界", () => {
      expect(validateGradeThreshold("0")).toEqual({ valid: true, value: 0 });
      expect(validateGradeThreshold("75")).toEqual({ valid: true, value: 75 });
      expect(validateGradeThreshold("100")).toEqual({ valid: true, value: 100 });
      expect(validateGradeThreshold("-1").valid).toBe(false);
      expect(validateGradeThreshold("101").valid).toBe(false);
      expect(validateGradeThreshold("75.5").valid).toBe(false);
      expect(validateGradeThreshold("").valid).toBe(false);
    });

    it("validateQuietHoursRange 支持跨午夜 HH:MM 并拦截非法时间与相同起止", () => {
      expect(validateQuietHoursRange(false, "", "").valid).toBe(true);
      expect(validateQuietHoursRange(true, "21:00", "07:30").valid).toBe(true);
      expect(validateQuietHoursRange(true, "22:00", "07:00").valid).toBe(true);
      expect(validateQuietHoursRange(true, "25:00", "07:00").valid).toBe(false);
      expect(validateQuietHoursRange(true, "21:00", "21:00").valid).toBe(false);
    });

    it("关闭免打扰时提交空字符串以清空 quietHoursStart/quietHoursEnd", () => {
      const disabledResult = buildNotificationPreferencesPayload({
        ...DEFAULT_NOTIFICATION_PREFERENCES_FORM,
        gradeThreshold: "70",
        quietHoursEnabled: false,
        quietHoursStart: "21:00",
        quietHoursEnd: "07:30",
      });
      expect(disabledResult.error).toBeUndefined();
      expect(disabledResult.payload?.gradeThreshold).toBe(70);
      expect(disabledResult.payload?.quietHoursStart).toBe("");
      expect(disabledResult.payload?.quietHoursEnd).toBe("");

      const enabledResult = buildNotificationPreferencesPayload({
        ...DEFAULT_NOTIFICATION_PREFERENCES_FORM,
        quietHoursEnabled: true,
        quietHoursStart: "22:00",
        quietHoursEnd: "07:00",
      });
      expect(enabledResult.payload?.quietHoursStart).toBe("22:00");
      expect(enabledResult.payload?.quietHoursEnd).toBe("07:00");
    });

    it("mapPreferencesToForm 正确反序列化服务端偏好与免打扰开关状态", () => {
      const serverPrefs: NotificationPreferences = {
        userId: "u-1",
        enableGradeAlerts: true,
        gradeThreshold: 70,
        enableAssignmentAlerts: true,
        enableAnnouncementAlerts: false,
        enableAttendanceAlerts: true,
        enableMessageAlerts: false,
        enableAgentAlerts: true,
        quietHoursStart: "21:00",
        quietHoursEnd: "07:30",
        updatedAt: "2026-09-01T00:00:00Z",
      };
      const form = mapPreferencesToForm(serverPrefs);
      expect(form.gradeThreshold).toBe("70");
      expect(form.quietHoursEnabled).toBe(true);
      expect(form.quietHoursStart).toBe("21:00");
      expect(form.quietHoursEnd).toBe("07:30");
      expect(form.enableAnnouncementAlerts).toBe(false);

      const clearedForm = mapPreferencesToForm({
        ...serverPrefs,
        quietHoursStart: null,
        quietHoursEnd: null,
      });
      expect(clearedForm.quietHoursEnabled).toBe(false);
      expect(QUIET_HOURS_PRESETS.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("4. Cmd+K 全局跨实体异步搜索与三端深链联动", () => {
    it("覆盖全部 9 类搜索实体中文映射与三端差异化引导文案", () => {
      expect(Object.keys(SEARCH_ENTITY_META).sort()).toEqual([
        "announcement",
        "assignment",
        "class",
        "class_qa",
        "course",
        "lesson_plan",
        "mistake",
        "student",
        "textbook",
      ]);
      expect(GLOBAL_SEARCH_DEBOUNCE_MS).toBe(250);
      expect(MAX_GLOBAL_SEARCH_QUERY_LENGTH).toBe(100);

      expect(getCommandPaletteCopy("teacher").placeholder).toContain("教案");
      expect(getCommandPaletteCopy("student").placeholder).toContain("错题");
      expect(getCommandPaletteCopy("parent").placeholder).toContain("孩子");
    });

    it("ShellCommandPalette 具备防抖、AbortController、IME 组合态守卫、CommandLoading 与沙盒降级", () => {
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");
      expect(paletteSrc).toContain("searchGlobalEntities");
      expect(paletteSrc).toContain("AbortController");
      expect(paletteSrc).toContain("onCompositionStart");
      expect(paletteSrc).toContain("onCompositionEnd");
      expect(paletteSrc).toContain("CommandLoading");
      expect(paletteSrc).toContain("useIsSandbox");
      expect(paletteSrc).toContain("MAX_GLOBAL_SEARCH_QUERY_LENGTH");
      expect(paletteSrc).toContain('data-testid="command-palette-sandbox-hint"');
    });

    it("App.tsx 与三端工作台完成未读角标消费、学生局部条同步、家长子女焦点与教师深链路由", () => {
      const appSrc = readClient("App.tsx");
      const studentSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const parentSrc = readClient("features/workspaces/ParentWorkbench.tsx");

      expect(appSrc).toContain("badges.value.unreadNotifications");
      expect(appSrc).toContain("unreadNotifications={unreadNotifications}");
      expect(appSrc).toContain("onSelectNotification={handleSelectNotification}");
      expect(appSrc).toContain("onSelectSearchResult={handleSelectSearchResult}");
      expect(appSrc).toContain("notificationSyncNonce={notificationSyncNonce}");
      expect(appSrc).toContain("focusedChildStudentId={parentFocusedChild}");

      expect(studentSrc).toContain("notificationSyncNonce");
      expect(studentSrc).toContain("onNotificationRead");
      expect(parentSrc).toContain("focusedChildStudentId");

      // 教师端深链路由兼容 textbooks / attendance / communication
      expect(resolveTeacherPrefillRoute({ tab: "textbooks", classId: "cls-1" })).toEqual({
        tab: "lesson-prep",
        classId: "cls-1",
        assignmentId: undefined,
        lessonPrepAction: "open-textbooks",
        formKey: undefined,
      });
      expect(resolveTeacherPrefillRoute({ tab: "classes:attendance" })?.tab).toBe("timetable");
      expect(resolveTeacherPrefillRoute({ tab: "communication" })?.tab).toBe("messages");
    });
  });
});
