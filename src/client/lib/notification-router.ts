import type { NotificationItem } from "../../shared/types";

export type NotificationWorkspaceRole = "teacher" | "student" | "parent";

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

export interface NotificationNavigationTarget {
  tab: string;
  classesSubtab?: "roster" | "attendance" | "timetable";
  targetEntityId: string | null;
  childStudentId: string | null;
  category: NotificationItem["category"] | null;
}

/**
 * Role-aware notification deep-link router aligned with AppShell.tsx top-level navigation.
 * Guarantees unknown or legacy targets never land on a blank workspace screen.
 */
export function resolveNotificationNavigation(
  role: NotificationWorkspaceRole,
  targetView: string | null | undefined,
  childStudentId?: string | null,
  item?: Pick<NotificationItem, "targetEntityId" | "childStudentId" | "category">,
): NotificationNavigationTarget {
  const normalized = (targetView ?? "").trim();
  const entityId = item?.targetEntityId ?? null;
  const resolvedChildId = childStudentId ?? item?.childStudentId ?? null;
  const category = item?.category ?? null;
  const validTabs = VALID_TABS_BY_ROLE[role];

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
    if (normalized === "communication") {
      return {
        tab: "messages",
        targetEntityId: entityId,
        childStudentId: null,
        category,
      };
    }
    return {
      tab: validTabs.has(normalized) ? normalized : "overview",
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
    return {
      tab: validTabs.has(normalized) ? normalized : "overview",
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
  return {
    tab: validTabs.has(normalized) ? normalized : "overview",
    targetEntityId: entityId,
    childStudentId: null,
    category,
  };
}
