import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildWorkspaceHashUrl,
  parseWorkspaceUrl,
  resolveCanonicalWorkspaceRoute,
} from "../src/client/lib/url-routing";
import {
  resolveTeacherOnboardingChecklist,
  TEACHER_ONBOARDING_STEPS,
} from "../src/client/features/shell/help-content";
import { getCommandPaletteEmptyText } from "../src/client/features/shell/ShellCommandPalette";

const ROOT = resolve(__dirname, "..");

function readSource(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}

describe("Round 10: 非法深链与跨角色路由规范化", () => {
  it("教师端访问不存在子路径或跨角色路径时规范化回 #/teacher/overview", () => {
    const invalidSubpath = parseWorkspaceUrl("/", "", "#/teacher/nonexistent-page-xyz");
    const resolvedInvalid = resolveCanonicalWorkspaceRoute({
      parsed: invalidSubpath,
      currentRole: "teacher",
      userRole: "teacher",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/teacher/nonexistent-page-xyz",
    });
    expect(resolvedInvalid.tab).toBe("overview");
    expect(resolvedInvalid.invalidTab).toBe(true);
    expect(resolvedInvalid.needsNormalize).toBe(true);
    expect(resolvedInvalid.canonicalUrl).toBe("/#/teacher/overview");

    const crossRole = parseWorkspaceUrl("/", "", "#/student/overview");
    const resolvedCrossRole = resolveCanonicalWorkspaceRoute({
      parsed: crossRole,
      currentRole: "teacher",
      userRole: "teacher",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/student/overview",
    });
    expect(resolvedCrossRole.tab).toBe("overview");
    expect(resolvedCrossRole.roleMismatch).toBe(true);
    expect(resolvedCrossRole.needsNormalize).toBe(true);
    expect(resolvedCrossRole.canonicalUrl).toBe("/#/teacher/overview");
  });

  it("家长端访问教师路径或不存在子页签时规范化回 #/parent/overview", () => {
    const teacherClasses = parseWorkspaceUrl("/", "", "#/teacher/classes");
    const resolvedCrossRole = resolveCanonicalWorkspaceRoute({
      parsed: teacherClasses,
      currentRole: "parent",
      userRole: "parent",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/teacher/classes",
    });
    expect(resolvedCrossRole.tab).toBe("overview");
    expect(resolvedCrossRole.roleMismatch).toBe(true);
    expect(resolvedCrossRole.needsNormalize).toBe(true);
    expect(resolvedCrossRole.canonicalUrl).toBe("/#/parent/overview");

    const invalidParentTab = parseWorkspaceUrl("/", "", "#/parent/nonexistent-tab-xyz");
    const resolvedInvalid = resolveCanonicalWorkspaceRoute({
      parsed: invalidParentTab,
      currentRole: "parent",
      userRole: "parent",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/parent/nonexistent-tab-xyz",
    });
    expect(resolvedInvalid.tab).toBe("overview");
    expect(resolvedInvalid.invalidTab).toBe(true);
    expect(resolvedInvalid.needsNormalize).toBe(true);
    expect(resolvedInvalid.canonicalUrl).toBe("/#/parent/overview");
  });

  it("学生端访问教师路径规范化回 #/student/overview，访问三段作业深链保留 pathEntityId 交由作业视图校验", () => {
    const teacherOverview = parseWorkspaceUrl("/", "", "#/teacher/overview");
    const resolvedCrossRole = resolveCanonicalWorkspaceRoute({
      parsed: teacherOverview,
      currentRole: "student",
      userRole: "student",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/teacher/overview",
    });
    expect(resolvedCrossRole.tab).toBe("overview");
    expect(resolvedCrossRole.roleMismatch).toBe(true);
    expect(resolvedCrossRole.needsNormalize).toBe(true);
    expect(resolvedCrossRole.canonicalUrl).toBe("/#/student/overview");

    const missingAssignment = parseWorkspaceUrl(
      "/",
      "",
      "#/student/assignments/nonexistent-id-999",
    );
    expect(missingAssignment.roleHint).toBe("student");
    expect(missingAssignment.tab).toBe("assignments");
    expect(missingAssignment.pathEntityId).toBe("nonexistent-id-999");
    expect(missingAssignment.entityId).toBe("nonexistent-id-999");
    expect(missingAssignment.entityType).toBe("assignment");

    const resolvedAssignment = resolveCanonicalWorkspaceRoute({
      parsed: missingAssignment,
      currentRole: "student",
      userRole: "student",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/student/assignments/nonexistent-id-999",
    });
    expect(resolvedAssignment.tab).toBe("assignments");
    expect(resolvedAssignment.needsNormalize).toBe(false);
    expect(buildWorkspaceHashUrl({ role: "student", tab: "assignments" }, "/", "")).toBe(
      "/#/student/assignments",
    );
  });

  it("未知角色前缀深链能够被识别并规范化回当前角色首页", () => {
    const unknownRole = parseWorkspaceUrl("/", "", "#/unknown-role/foo");
    expect(unknownRole.invalidRoleSegment).toBe("unknown-role");
    const resolved = resolveCanonicalWorkspaceRoute({
      parsed: unknownRole,
      currentRole: "teacher",
      userRole: "teacher",
      currentPathname: "/",
      currentSearch: "",
      currentHash: "#/unknown-role/foo",
    });
    expect(resolved.hasInvalidRoleSegment).toBe(true);
    expect(resolved.needsNormalize).toBe(true);
    expect(resolved.canonicalUrl).toBe("/#/teacher/overview");
  });

  it("WorkspaceRouteContext、App 与 StudentAssignmentsView 已接入 replaceState 规范化与不存在作业提示", () => {
    const routeCtx = readSource("src/client/features/shell/WorkspaceRouteContext.tsx");
    expect(routeCtx).toContain("hasRoleMismatch");
    expect(routeCtx).toContain("hasInvalidRole");
    expect(routeCtx).toContain("hasPathEntityId");

    const appSource = readSource("src/client/App.tsx");
    expect(appSource).toContain("replaceWorkspaceHashUrl");
    expect(appSource).toContain("window.history.replaceState");

    const assignmentsSource = readSource("src/client/features/student/StudentAssignmentsView.tsx");
    expect(assignmentsSource).toContain("未找到对应作业，已返回作业列表");
    expect(assignmentsSource).toContain("window.history.replaceState");
  });
});

describe("Round 10: 帮助与反馈中心清单状态同步与无横线优化", () => {
  it("resolveTeacherOnboardingChecklist 单一数据源统一自动检测项的勾选态与完成计数", () => {
    const result = resolveTeacherOnboardingChecklist(
      {
        "create-class": true,
        "setup-timetable": true,
      },
      {
        classCount: 2,
        timetableOrAttendanceCount: 4,
        assignmentCount: 3,
        gradedAssignmentCount: 0,
        announcementOrMessageCount: 2,
      },
    );

    expect(result.totalCount).toBe(TEACHER_ONBOARDING_STEPS.length);
    expect(result.completedCount).toBe(4);
    const checkedItems = result.items.filter((item) => item.checked);
    expect(checkedItems).toHaveLength(result.completedCount);

    const step3 = result.items.find((item) => item.step.id === "publish-assignment");
    const step4 = result.items.find((item) => item.step.id === "grade-and-gradebook");
    const step5 = result.items.find((item) => item.step.id === "homeschool-message");
    expect(step3?.checked).toBe(true);
    expect(step3?.isAutoDetected).toBe(true);
    expect(step4?.checked).toBe(false);
    expect(step4?.isAutoDetected).toBe(false);
    expect(step5?.checked).toBe(true);
    expect(step5?.isAutoDetected).toBe(true);
  });

  it("手动覆盖取消某项时优先尊重用户手动状态，避免勾选框与删除线/计数错位", () => {
    const result = resolveTeacherOnboardingChecklist(
      {
        "publish-assignment": false,
      },
      {
        classCount: 1,
        timetableOrAttendanceCount: 1,
        assignmentCount: 3,
        gradedAssignmentCount: 2,
        announcementOrMessageCount: 1,
      },
    );

    expect(result.completedCount).toBe(4);
    expect(result.items.filter((item) => item.checked)).toHaveLength(4);
    const step3 = result.items.find((i) => i.step.id === "publish-assignment");
    expect(step3?.checked).toBe(false);
    expect(step3?.isAutoDetected).toBe(false);
  });

  it("HelpFeedbackDrawer 与 WorkspacePageView 已启用无横线纸面、唯一 Checkbox seed 与非空徽章保护", () => {
    const drawerSource = readSource("src/client/features/shell/HelpFeedbackDrawer.tsx");
    expect(drawerSource).toContain("resolveTeacherOnboardingChecklist");
    expect(drawerSource).toContain("disableInk");
    expect(drawerSource).toContain("teacher-onboarding-check-${step.id}");
    expect(drawerSource).toContain('rules="none"');

    const routeCtxSource = readSource("src/client/features/shell/WorkspaceRouteContext.tsx");
    expect(routeCtxSource).toMatch(/<Paper[\s\S]*?rules="none"[\s\S]*?data-testid="workspace-page-header"/);
  });
});

describe("Round 10: 全局搜索 CommandPalette 空状态中文本地化", () => {
  it("中文环境返回明确中文空状态文案且不出现英文 No results，英文环境保持 No results", () => {
    const zhText = getCommandPaletteEmptyText("zh-CN");
    expect(zhText).toBe("未找到匹配的本地命令或记录");
    expect(zhText).not.toContain("No results");

    const enText = getCommandPaletteEmptyText("en");
    expect(enText).toBe("No results");
  });

  it("command.tsx 已接入 useI18n 并对 ResultsAnnouncer 与 CommandEmpty 兜底文案做中英双语适配", () => {
    const commandSource = readSource("src/client/components/ui/command.tsx");
    expect(commandSource).toContain('import { useI18n } from "@/i18n/context"');
    expect(commandSource).toContain("未找到匹配的本地命令或记录");
    expect(commandSource).toContain("No results");
  });
});

describe("Round 10: 英文印章中文本地化与通知抽屉/登录页无横线纸面", () => {
  it("TeacherOverviewView 印章已按 locale 做中英双语适配", () => {
    const source = readSource("src/client/features/teacher/TeacherOverviewView.tsx");
    expect(source).toContain("useI18n");
    expect(source).toContain('"教学中"');
    expect(source).toContain('"待办"');
    expect(source).toContain('"备课"');
    expect(source).toContain('"课堂"');
    expect(source).toContain('"当前"');
    expect(source).toContain('"TEACHING"');
    expect(source).toContain('"URGENT"');
    expect(source).toContain('"PREP"');
    expect(source).toContain('"CLASS"');
  });

  it("AuthScreen 与 RoleExperienceBar 已中文化 WELCOME 印章并关闭横线", () => {
    const authSource = readSource("src/client/features/auth/AuthScreen.tsx");
    expect(authSource).toContain('locale === "en" ? "WELCOME" : "欢迎"');
    expect(authSource).toContain('rules="none"');
    expect(authSource).not.toContain('rules="ruled"');

    const sandboxSource = readSource("src/client/features/auth/RoleExperienceBar.tsx");
    expect(sandboxSource).toContain('<PeelCornerPage stock="index-card" rules="none"');
  });

  it("NotificationInboxDrawer 已显式关闭横线并保持零输入交互", () => {
    const notifSource = readSource("src/client/features/shell/NotificationInboxDrawer.tsx");
    expect(notifSource).toContain('rules="none"');
    expect(notifSource).not.toContain("<Input");
    expect(notifSource).not.toContain("<input");
  });
});
