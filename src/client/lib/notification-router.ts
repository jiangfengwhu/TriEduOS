import type { AuthUser, NotificationItem } from "../../shared/types";

export type NotificationWorkspaceRole = "teacher" | "student" | "parent";

export interface TabReachabilityOptions {
  userId?: string | null;
  userRole?: AuthUser["role"] | null;
}

/**
 * 三端工作台现行权威页签注册表（单一真相源）。
 * 由 App.tsx、notification-router.ts 与 url-routing.ts 共同引用，防止三端路由漂移。
 */
export const WORKSPACE_TAB_IDS_BY_ROLE = {
  teacher: [
    "overview",
    "classes",
    "lesson-prep",
    "assignments",
    "gradebook",
    "timetable",
    "messages",
    "system",
  ] as const,
  student: [
    "overview",
    "assignments",
    "mistakes",
    "textbooks",
    "schedule",
  ] as const,
  parent: [
    "overview",
    "weekly-report",
    "timetable",
    "messages",
  ] as const,
} as const;

export const VALID_TABS_BY_ROLE: Record<NotificationWorkspaceRole, ReadonlySet<string>> = {
  teacher: new Set<string>(WORKSPACE_TAB_IDS_BY_ROLE.teacher),
  student: new Set<string>(WORKSPACE_TAB_IDS_BY_ROLE.student),
  parent: new Set<string>(WORKSPACE_TAB_IDS_BY_ROLE.parent),
};

const LEGACY_TAB_ALIASES_BY_ROLE: Record<NotificationWorkspaceRole, Readonly<Record<string, string>>> = {
  teacher: {
    grading: "assignments",
    homework: "assignments",
    attendance: "timetable",
    "classes:attendance": "timetable",
    "classes:timetable": "timetable",
    communication: "messages",
    notices: "messages",
    admin: "messages",
    textbooks: "lesson-prep",
  },
  student: {
    homework: "assignments",
    tutor: "overview",
    "ai-tutor": "overview",
    timetable: "schedule",
    attendance: "schedule",
    notices: "schedule",
    "knowledge-graph": "mistakes",
    progress: "mistakes",
  },
  parent: {
    "weekly-reports": "weekly-report",
    reports: "weekly-report",
    attendance: "timetable",
    schedule: "timetable",
    notices: "messages",
    communication: "messages",
    conference: "messages",
    parent_conference: "messages",
    textbooks: "overview",
  },
};

/**
 * 在白名单校验前统一将历史旧链或别名规范化为三端现行目标页签 ID。
 */
export function normalizeTabAliasForRole(
  role: NotificationWorkspaceRole,
  rawTab: string | null | undefined,
): string {
  const normalized = (rawTab ?? "").trim().toLowerCase();
  if (!normalized) return "";
  return LEGACY_TAB_ALIASES_BY_ROLE[role][normalized] ?? normalized;
}

/**
 * 统一角色标签可达性守卫：联动当前生效的功能开关与管理员权限，避免禁用或越权模块落入空白页。
 */
export function isTabReachableForRole(
  role: NotificationWorkspaceRole,
  tab: string,
  options?: TabReachabilityOptions,
): boolean {
  const normalized = tab.trim().toLowerCase();
  if (!normalized || !VALID_TABS_BY_ROLE[role].has(normalized)) {
    return false;
  }
  if (role === "teacher" && normalized === "system" && options?.userRole && options.userRole !== "admin") {
    return false;
  }
  return true;
}

export interface NotificationNavigationTarget {
  tab: string;
  section?: "notices" | "letters" | "conference";
  classesSubtab?: "roster" | "attendance" | "timetable";
  targetEntityId: string | null;
  childStudentId: string | null;
  category: NotificationItem["category"] | null;
}

/**
 * Role-aware notification deep-link router aligned with AppShell.tsx top-level navigation.
 * Guarantees unknown, legacy, or feature-flag-disabled targets never land on a blank workspace screen.
 */
export function resolveNotificationNavigation(
  role: NotificationWorkspaceRole,
  targetView: string | null | undefined,
  childStudentId?: string | null,
  item?: Pick<NotificationItem, "targetEntityId" | "childStudentId" | "category">,
  options?: TabReachabilityOptions,
): NotificationNavigationTarget {
  const raw = (targetView ?? "").trim().toLowerCase();
  const entityId = item?.targetEntityId ?? null;
  const resolvedChildId = childStudentId ?? item?.childStudentId ?? null;
  const category = item?.category ?? null;

  if (role === "teacher") {
    const canonical =
      raw === "classes" && category === "attendance"
        ? "timetable"
        : normalizeTabAliasForRole("teacher", raw);
    const resolvedTab = isTabReachableForRole("teacher", canonical, options)
      ? canonical
      : "overview";
    return {
      tab: resolvedTab,
      targetEntityId: entityId,
      childStudentId: null,
      category,
    };
  }

  if (role === "parent") {
    // 兼容 notices 别名、announcement 分类以及历史库中 targetView="attendance" 且 category="announcement" 的旧通知
    const isParentAnnouncement = raw === "notices" || category === "announcement";
    const canonical = isParentAnnouncement
      ? "messages"
      : normalizeTabAliasForRole("parent", raw);
    const resolvedTab = isTabReachableForRole("parent", canonical, options)
      ? canonical
      : category === "conference"
        ? "messages"
        : "overview";
    return {
      tab: resolvedTab,
      ...(isParentAnnouncement ? { section: "notices" as const } : {}),
      targetEntityId: entityId,
      childStudentId: resolvedChildId,
      category,
    };
  }

  // student
  const canonical = normalizeTabAliasForRole("student", raw);
  const resolvedTab = isTabReachableForRole("student", canonical, options)
    ? canonical
    : "overview";
  return {
    tab: resolvedTab,
    targetEntityId: entityId,
    childStudentId: null,
    category,
  };
}
