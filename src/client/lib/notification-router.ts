import type { AuthUser, NotificationItem } from "../../shared/types";
import { getFeatureFlags, type FeatureFlags } from "./featureFlags";

export type NotificationWorkspaceRole = "teacher" | "student" | "parent";

export type TabReachabilityFeatureFlags = Pick<FeatureFlags, "enableParentTextbooksNav">;

export interface TabReachabilityOptions {
  featureFlags?: TabReachabilityFeatureFlags | null;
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
    "textbooks",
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
    notices: "timetable",
    communication: "messages",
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
  if (role === "parent" && normalized === "textbooks") {
    const flags =
      options?.featureFlags ?? getFeatureFlags("parent", { userId: options?.userId });
    return Boolean(flags.enableParentTextbooksNav);
  }
  return true;
}

export function getReachableTabsForRole(
  role: NotificationWorkspaceRole,
  options?: TabReachabilityOptions,
): ReadonlySet<string> {
  if (role === "teacher") {
    if (options?.userRole && options.userRole !== "admin") {
      const filtered = new Set(VALID_TABS_BY_ROLE.teacher);
      filtered.delete("system");
      return filtered;
    }
    return VALID_TABS_BY_ROLE.teacher;
  }
  if (role !== "parent") {
    return VALID_TABS_BY_ROLE[role];
  }
  if (isTabReachableForRole("parent", "textbooks", options)) {
    return VALID_TABS_BY_ROLE.parent;
  }
  const filtered = new Set(VALID_TABS_BY_ROLE.parent);
  filtered.delete("textbooks");
  return filtered;
}

export interface NotificationNavigationTarget {
  tab: string;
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
    const canonical = normalizeTabAliasForRole("parent", raw);
    const resolvedTab = isTabReachableForRole("parent", canonical, options)
      ? canonical
      : "overview";
    return {
      tab: resolvedTab,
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
