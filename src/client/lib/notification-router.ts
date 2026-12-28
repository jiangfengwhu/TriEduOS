import type { NotificationItem } from "../../shared/types";
import { getFeatureFlags, type FeatureFlags } from "./featureFlags";

export type NotificationWorkspaceRole = "teacher" | "student" | "parent";

export type TabReachabilityFeatureFlags = Pick<FeatureFlags, "enableParentTextbooksNav">;

export const VALID_TABS_BY_ROLE: Record<NotificationWorkspaceRole, ReadonlySet<string>> = {
  teacher: new Set([
    "overview",
    "textbooks",
    "lesson-prep",
    "classes",
    "grading",
    "admin",
    "messages",
    "recycle-bin",
  ]),
  student: new Set([
    "overview",
    "textbooks",
    "homework",
    "mistakes",
    "ai-tutor",
    "progress",
  ]),
  parent: new Set([
    "overview",
    "textbooks",
    "weekly-reports",
    "attendance",
    "communication",
  ]),
};

/**
 * 统一角色标签可达性守卫：联动当前生效的功能开关，避免禁用模块路由（如家长端 textbooks）落入空白页。
 */
export function isTabReachableForRole(
  role: NotificationWorkspaceRole,
  tab: string,
  options?: {
    featureFlags?: TabReachabilityFeatureFlags | null;
    userId?: string | null;
  },
): boolean {
  const normalized = tab.trim();
  if (!normalized || !VALID_TABS_BY_ROLE[role].has(normalized)) {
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
  options?: {
    featureFlags?: TabReachabilityFeatureFlags | null;
    userId?: string | null;
  },
): ReadonlySet<string> {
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
  options?: {
    featureFlags?: TabReachabilityFeatureFlags | null;
    userId?: string | null;
  },
): NotificationNavigationTarget {
  const normalized = (targetView ?? "").trim();
  const entityId = item?.targetEntityId ?? null;
  const resolvedChildId = childStudentId ?? item?.childStudentId ?? null;
  const category = item?.category ?? null;

  if (role === "teacher") {
    if (
      normalized === "attendance" ||
      normalized === "classes:attendance" ||
      (normalized === "classes" && category === "attendance")
    ) {
      return {
        tab: "classes",
        classesSubtab: "attendance",
        targetEntityId: entityId,
        childStudentId: null,
        category,
      };
    }
    if (normalized === "classes:timetable" || normalized === "timetable") {
      return {
        tab: "classes",
        classesSubtab: "timetable",
        targetEntityId: entityId,
        childStudentId: null,
        category,
      };
    }
    if (normalized === "communication" || normalized === "notices") {
      return {
        tab: "messages",
        targetEntityId: entityId,
        childStudentId: null,
        category,
      };
    }
    return {
      tab: isTabReachableForRole(role, normalized, options) ? normalized : "overview",
      targetEntityId: entityId,
      childStudentId: null,
      category,
    };
  }

  if (role === "parent") {
    if (normalized === "reports") {
      return {
        tab: "weekly-reports",
        targetEntityId: entityId,
        childStudentId: resolvedChildId,
        category,
      };
    }
    if (normalized === "messages") {
      return {
        tab: "communication",
        targetEntityId: entityId,
        childStudentId: resolvedChildId,
        category,
      };
    }
    if (normalized === "timetable" || normalized === "notices") {
      return {
        tab: "timetable",
        targetEntityId: entityId,
        childStudentId: resolvedChildId,
        category,
      };
    }
    return {
      tab: isTabReachableForRole("parent", normalized, options) ? normalized : "overview",
      targetEntityId: entityId,
      childStudentId: resolvedChildId,
      category,
    };
  }

  // student
  if (normalized === "assignments") {
    return {
      tab: "homework",
      targetEntityId: entityId,
      childStudentId: null,
      category,
    };
  }
  if (normalized === "schedule" || normalized === "notices") {
    return {
      tab: "schedule",
      targetEntityId: entityId,
      childStudentId: null,
      category,
    };
  }
  return {
    tab: isTabReachableForRole(role, normalized, options) ? normalized : "overview",
    targetEntityId: entityId,
    childStudentId: null,
    category,
  };
}
