import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildNavItems, resolveTeacherTabWithFallback } from "@/App";
import {
  resetFeatureFlagOverrides,
  setFeatureFlagOverrides,
} from "@/lib/featureFlags";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
  resolveNotificationNavigation,
  VALID_TABS_BY_ROLE,
  WORKSPACE_TAB_IDS_BY_ROLE,
} from "@/lib/notification-router";
import { buildWorkspaceUrl, normalizeTabForRole } from "@/lib/url-routing";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 70B：统一路由白名单、旧链别名兼容与移动端侧栏自动收起", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  describe("1. 三端单一路由注册表与现行页签深链直达", () => {
    it("App.tsx buildNavItems 生成的所有页签均在 VALID_TABS_BY_ROLE 权威白名单内", () => {
      for (const item of buildNavItems("teacher", 0, "admin")) {
        expect(VALID_TABS_BY_ROLE.teacher.has(item.id), `teacher missing ${item.id}`).toBe(true);
      }
      for (const item of buildNavItems("student", 0, "student")) {
        expect(VALID_TABS_BY_ROLE.student.has(item.id), `student missing ${item.id}`).toBe(true);
      }
      for (const item of buildNavItems("parent", 0, "parent")) {
        expect(VALID_TABS_BY_ROLE.parent.has(item.id), `parent missing ${item.id}`).toBe(true);
      }
      expect(WORKSPACE_TAB_IDS_BY_ROLE.teacher).toContain("gradebook");
      expect(WORKSPACE_TAB_IDS_BY_ROLE.teacher).toContain("timetable");
      expect(WORKSPACE_TAB_IDS_BY_ROLE.teacher).toContain("system");
    });

    it("normalizeTabForRole 放行三端全部现行页签，不再误回退至 overview", () => {
      for (const tab of [
        "overview",
        "classes",
        "lesson-prep",
        "assignments",
        "gradebook",
        "timetable",
        "messages",
        "system",
      ]) {
        expect(normalizeTabForRole("teacher", tab)).toBe(tab);
        expect(buildWorkspaceUrl({ role: "teacher", tab })).toBe(`/teacher/${tab}`);
      }

      for (const tab of [
        "overview",
        "assignments",
        "mistakes",
        "textbooks",
        "schedule",
      ]) {
        expect(normalizeTabForRole("student", tab)).toBe(tab);
        expect(buildWorkspaceUrl({ role: "student", tab })).toBe(`/student/${tab}`);
      }

      for (const tab of ["overview", "weekly-report", "timetable", "messages"]) {
        expect(normalizeTabForRole("parent", tab)).toBe(tab);
        expect(buildWorkspaceUrl({ role: "parent", tab })).toBe(`/parent/${tab}`);
      }
    });

    it("非管理员访问 system 页签仍被权限守卫回退至 overview", () => {
      expect(isTabReachableForRole("teacher", "system", { userRole: "teacher" })).toBe(false);
      expect(isTabReachableForRole("teacher", "system", { userRole: "admin" })).toBe(true);
      expect(normalizeTabForRole("teacher", "system", { userRole: "teacher" })).toBe("overview");
      expect(normalizeTabForRole("teacher", "system", { userRole: "admin" })).toBe("system");
      expect(
        resolveNotificationNavigation("teacher", "system", null, undefined, {
          userRole: "teacher",
        }).tab,
      ).toBe("overview");
      expect(
        resolveNotificationNavigation("teacher", "system", null, undefined, {
          userRole: "admin",
        }).tab,
      ).toBe("system");

      const fallback = resolveTeacherTabWithFallback("system", "teacher", "classes");
      expect(fallback.tab).toBe("overview");
      expect(fallback.notice).toContain("个人 AI");
    });
  });

  describe("2. 历史旧链别名规范化与通知跳转直达", () => {
    it("normalizeTabForRole 与 resolveNotificationNavigation 统一兼容三端历史旧链别名", () => {
      // Teacher legacy aliases
      expect(normalizeTabAliasForRole("teacher", "grading")).toBe("assignments");
      expect(normalizeTabForRole("teacher", "grading")).toBe("assignments");
      expect(normalizeTabForRole("teacher", "homework")).toBe("assignments");
      expect(normalizeTabForRole("teacher", "classes:timetable")).toBe("timetable");
      expect(normalizeTabForRole("teacher", "classes:attendance")).toBe("timetable");
      expect(normalizeTabForRole("teacher", "attendance")).toBe("timetable");
      expect(normalizeTabForRole("teacher", "communication")).toBe("messages");
      expect(normalizeTabForRole("teacher", "textbooks")).toBe("lesson-prep");

      // Teacher timetable notification routes directly to top-level timetable tab (not classes subtab)
      const teacherTimetableNav = resolveNotificationNavigation("teacher", "timetable");
      expect(teacherTimetableNav.tab).toBe("timetable");
      expect(teacherTimetableNav.classesSubtab).toBeUndefined();

      const teacherLegacyTimetableNav = resolveNotificationNavigation("teacher", "classes:timetable");
      expect(teacherLegacyTimetableNav.tab).toBe("timetable");
      expect(teacherLegacyTimetableNav.classesSubtab).toBeUndefined();

      const teacherAttendanceNav = resolveNotificationNavigation("teacher", "classes", null, {
        category: "attendance",
        targetEntityId: "att-1",
        childStudentId: null,
      });
      expect(teacherAttendanceNav.tab).toBe("timetable");

      // Student legacy aliases
      expect(normalizeTabForRole("student", "homework")).toBe("assignments");
      expect(normalizeTabForRole("student", "tutor")).toBe("overview");
      expect(normalizeTabForRole("student", "ai-tutor")).toBe("overview");
      expect(normalizeTabForRole("student", "timetable")).toBe("schedule");
      expect(normalizeTabForRole("student", "knowledge-graph")).toBe("mistakes");
      expect(normalizeTabForRole("student", "progress")).toBe("mistakes");
      expect(resolveNotificationNavigation("student", "homework").tab).toBe("assignments");
      expect(resolveNotificationNavigation("student", "ai-tutor").tab).toBe("overview");

      // Parent legacy aliases
      expect(normalizeTabForRole("parent", "weekly-reports")).toBe("weekly-report");
      expect(normalizeTabForRole("parent", "reports")).toBe("weekly-report");
      expect(normalizeTabForRole("parent", "communication")).toBe("messages");
      expect(normalizeTabForRole("parent", "attendance")).toBe("timetable");
      expect(resolveNotificationNavigation("parent", "weekly-reports").tab).toBe("weekly-report");
      expect(resolveNotificationNavigation("parent", "communication").tab).toBe("messages");
      expect(resolveNotificationNavigation("parent", "messages").tab).toBe("messages");

      // Parent textbooks defaults to off (4-tab convergence) and remains feature-flag gated when explicitly enabled
      expect(normalizeTabForRole("parent", "textbooks")).toBe("overview");
      setFeatureFlagOverrides({ enableParentTextbooksNav: true });
      expect(normalizeTabForRole("parent", "textbooks")).toBe("textbooks");
      setFeatureFlagOverrides({ enableParentTextbooksNav: false });
      expect(normalizeTabForRole("parent", "textbooks")).toBe("overview");

      // Unknown / cross-role tabs fall back safely to overview
      expect(normalizeTabForRole("teacher", "nonexistent-tab")).toBe("overview");
      expect(normalizeTabForRole("student", "system")).toBe("overview");
      expect(normalizeTabForRole("parent", "gradebook")).toBe("overview");
    });
  });

  describe("3. 移动端侧栏选页自动收起契约（AppShell.tsx）", () => {
    it("AppShell 通过 useSidebar() 在移动端点击主导航/管理员导航及 activeTab 变更时自动收起抽屉", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).toContain("useSidebar");
      expect(shellSrc).toContain("const { isMobile, setOpenMobile } = useSidebar()");
      expect(shellSrc).toContain("handleSelectNavTab");
      expect(shellSrc).toMatch(/if\s*\(isMobile\)\s*\{\s*setOpenMobile\(false\)/);
      expect(shellSrc).toContain("onClick={() => handleSelectNavTab(item.id)}");
      // SidebarProvider wraps AppShellInner so useSidebar() is always inside provider
      expect(shellSrc).toMatch(/<SidebarProvider[^>]*>\s*<AppShellInner/);
    });
  });
});
