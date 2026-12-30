import type { WorkspaceRole } from "../../shared/types";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
  type TabReachabilityOptions,
} from "./notification-router";

const VALID_ROLES = new Set<WorkspaceRole>(["teacher", "student", "parent"]);

/**
 * 解析后的 URL 深链路由状态。
 */
export interface ParsedWorkspaceUrl {
  /** URL 路径中显式指定的角色前缀（如 /teacher/grading -> teacher） */
  roleHint?: WorkspaceRole;
  /** 目标功能页签 */
  tab?: string;
  /** 二级主工作区子视图标识（如 assignment-editor / student-360 / help-feedback） */
  subview?: string;
  /** 二级工作区内部子页签（如 guide / feedback / rubrics / comments / appearance） */
  subtab?: string;
  /** 栈式二级工作区的上级子视图标识（如从 student-360 进入 term-report-card） */
  parentSubview?: string;
  /** 家长端选中的孩子学生 ID */
  childId?: string;
  /** 教师/学生端可选班级上下文 ID */
  classId?: string;
  /** 可选实体深链类型（如 assignment / announcement / textbook） */
  entityType?: string;
  /** 可选实体深链 ID */
  entityId?: string;
  /** 保留未消费的班级邀请码参数 */
  joinCode?: string;
}

/**
 * 写入浏览器 URL 的目标工作台状态。
 */
export interface WorkspaceUrlState {
  role: WorkspaceRole;
  tab: string;
  subview?: string;
  subtab?: string;
  parentSubview?: string;
  childId?: string;
  classId?: string;
  entityType?: string;
  entityId?: string;
}

/**
 * 各角色允许访问的主工作区二级子视图白名单。
 * 未在白名单内的深链子视图将被优雅回退至当前角色工作台并给出提示。
 */
export const ALLOWED_SUBVIEWS_BY_ROLE: Record<WorkspaceRole, ReadonlySet<string>> = {
  teacher: new Set([
    "assignment-editor",
    "question-analytics",
    "rubric-library",
    "paper-scan-archive",
    "student-360",
    "roster-import",
    "timetable-import",
    "substitute-handover",
    "term-report-card",
    "conference-detail",
    "help-feedback",
    "preferences",
    "ai-automation-hub",
  ]),
  student: new Set([
    "help-feedback",
    "preferences",
    "ai-automation-hub",
  ]),
  parent: new Set([
    "help-feedback",
    "preferences",
    "ai-automation-hub",
  ]),
};

export const ADMIN_ONLY_SUBVIEWS: ReadonlySet<string> = new Set([
  "obs-feedback",
  "obs-error-group",
]);

/**
 * 校验指定角色与用户身份是否有权进入目标二级子视图。
 */
export function isSubViewAllowedForRole(
  role: WorkspaceRole,
  subview: string | null | undefined,
  userRole?: string | null,
): boolean {
  const normalized = (subview ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (ADMIN_ONLY_SUBVIEWS.has(normalized)) {
    return userRole === "admin";
  }
  return ALLOWED_SUBVIEWS_BY_ROLE[role]?.has(normalized) ?? false;
}

/**
 * 校验并规范化角色对应的页签（含历史旧链别名兼容），避免无效或跨角色页签落入空白工作台。
 */
export function normalizeTabForRole(
  role: WorkspaceRole,
  tab: string | null | undefined,
  options?: TabReachabilityOptions,
): string {
  const canonical = normalizeTabAliasForRole(role, tab);
  if (!canonical) return "overview";
  return isTabReachableForRole(role, canonical, options) ? canonical : "overview";
}

function parseRoleSegment(segment: string | undefined): WorkspaceRole | undefined {
  if (!segment) return undefined;
  const lower = segment.trim().toLowerCase() as WorkspaceRole;
  return VALID_ROLES.has(lower) ? lower : undefined;
}

function cleanParam(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 从浏览器 pathname / search / hash 解析工作台深链状态。
 * 同时兼容：
 * - SPA History API 路径：`/teacher/grading?classId=cls_mid_8a&entityType=assignment&entityId=asg_01`
 * - 查询参数兜底：`/?role=parent&tab=attendance&childId=usr_student_01`
 * - Hash 静态托管路径：`#/student/mistakes?entityId=mst_demo_01`
 */
export function parseWorkspaceUrl(
  pathname: string,
  search = "",
  hash = "",
): ParsedWorkspaceUrl {
  let effectivePath = pathname || "/";
  const effectiveSearch = search || "";

  // 兼容 hash 路由（例如无刷新静态托管下的 #/teacher/grading?classId=...）
  // 当 window.location.search（如 ?joinCode=ABC）与 hash 查询串同时存在时，合并两者且 hash 参数优先
  const mergedParams = new URLSearchParams(effectiveSearch);
  if (hash && hash.startsWith("#/")) {
    const hashBody = hash.slice(1);
    const qIndex = hashBody.indexOf("?");
    if (qIndex >= 0) {
      effectivePath = hashBody.slice(0, qIndex);
      const hashParams = new URLSearchParams(hashBody.slice(qIndex + 1));
      hashParams.forEach((value, key) => {
        mergedParams.set(key, value);
      });
    } else {
      effectivePath = hashBody;
    }
  }

  const segments = effectivePath
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  const params = mergedParams;

  let roleHint: WorkspaceRole | undefined;
  let tab: string | undefined;

  if (segments.length >= 1) {
    const firstRole = parseRoleSegment(segments[0]);
    if (firstRole) {
      roleHint = firstRole;
      if (segments.length >= 2) {
        tab = decodeURIComponent(segments[1]);
      } else {
        tab = "overview";
      }
    }
  }

  if (!roleHint) {
    roleHint = parseRoleSegment(params.get("role") ?? undefined);
  }
  if (!tab) {
    tab = cleanParam(params.get("tab"));
  }

  return {
    roleHint,
    tab,
    subview: cleanParam(params.get("subview")),
    subtab: cleanParam(params.get("subtab")),
    parentSubview: cleanParam(params.get("parentSubview")),
    childId: cleanParam(params.get("childId")),
    classId: cleanParam(params.get("classId")),
    entityType: cleanParam(params.get("entityType")),
    entityId: cleanParam(params.get("entityId")),
    joinCode: cleanParam(params.get("joinCode")),
  };
}

/**
 * 将当前工作台状态序列化为相对 URL（`/<role>/<tab>?...`），
 * 同时保留现有 URL 中未消费的 `joinCode` 等非路由参数。
 */
export function buildWorkspaceUrl(
  state: WorkspaceUrlState,
  currentSearch = "",
): string {
  const safeTab = normalizeTabForRole(state.role, state.tab);
  const nextParams = new URLSearchParams(currentSearch);

  // 清理旧的路由字段，避免残留过期上下文
  nextParams.delete("role");
  nextParams.delete("tab");
  nextParams.delete("subview");
  nextParams.delete("subtab");
  nextParams.delete("parentSubview");
  nextParams.delete("childId");
  nextParams.delete("classId");
  nextParams.delete("entityType");
  nextParams.delete("entityId");

  if (state.subview?.trim()) {
    nextParams.set("subview", state.subview.trim());
  }
  if (state.subtab?.trim()) {
    nextParams.set("subtab", state.subtab.trim());
  }
  if (state.parentSubview?.trim()) {
    nextParams.set("parentSubview", state.parentSubview.trim());
  }
  if (state.role === "parent" && state.childId?.trim()) {
    nextParams.set("childId", state.childId.trim());
  }
  if (state.classId?.trim()) {
    nextParams.set("classId", state.classId.trim());
  }
  if (state.entityType?.trim() && state.entityId?.trim()) {
    nextParams.set("entityType", state.entityType.trim());
    nextParams.set("entityId", state.entityId.trim());
  } else if (state.entityId?.trim()) {
    nextParams.set("entityId", state.entityId.trim());
  }

  const pathname = `/${state.role}/${encodeURIComponent(safeTab)}`;
  const qs = nextParams.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/**
 * 将应用内主标签页与二级工作区子视图状态序列化为 Hash URL（`<pathname><preservedSearch>#/<role>/<tab>?...`）：
 * - 绝不修改 `window.location.pathname`，与公开分享 `/share/...` 及平台运维 `/ops/observability` 完全隔离；
 * - 保留当前查询串中非路由参数（如 `joinCode`）；
 * - 可直接被 `parseWorkspaceUrl` 解析用于刷新恢复与深链分享。
 */
export function buildWorkspaceHashUrl(
  state: WorkspaceUrlState,
  currentPathname = "/",
  currentSearch = "",
): string {
  const safeTab = normalizeTabForRole(state.role, state.tab);
  const preservedSearch = new URLSearchParams(currentSearch);
  preservedSearch.delete("role");
  preservedSearch.delete("tab");
  preservedSearch.delete("subview");
  preservedSearch.delete("subtab");
  preservedSearch.delete("parentSubview");
  preservedSearch.delete("childId");
  preservedSearch.delete("classId");
  preservedSearch.delete("entityType");
  preservedSearch.delete("entityId");

  const hashParams = new URLSearchParams();
  if (state.subview?.trim()) {
    hashParams.set("subview", state.subview.trim());
  }
  if (state.subtab?.trim()) {
    hashParams.set("subtab", state.subtab.trim());
  }
  if (state.parentSubview?.trim()) {
    hashParams.set("parentSubview", state.parentSubview.trim());
  }
  if (state.role === "parent" && state.childId?.trim()) {
    hashParams.set("childId", state.childId.trim());
  }
  if (state.classId?.trim()) {
    hashParams.set("classId", state.classId.trim());
  }
  if (state.entityType?.trim() && state.entityId?.trim()) {
    hashParams.set("entityType", state.entityType.trim());
    hashParams.set("entityId", state.entityId.trim());
  } else if (state.entityId?.trim()) {
    hashParams.set("entityId", state.entityId.trim());
  }

  const basePath = currentPathname || "/";
  const searchStr = preservedSearch.toString();
  const hashQs = hashParams.toString();
  const hashRoute = `#/${state.role}/${encodeURIComponent(safeTab)}${hashQs ? `?${hashQs}` : ""}`;
  return `${basePath}${searchStr ? `?${searchStr}` : ""}${hashRoute}`;
}

export interface StandaloneHashSubView {
  subview: string;
  entityId?: string;
  subtab?: string;
}

/**
 * 解析独立路径页面（如 `/ops/observability`）的 Hash 子视图参数（`#subview=...&entityId=...`）。
 */
export function parseStandaloneHashSubView(hash: string): StandaloneHashSubView | null {
  if (!hash || !hash.startsWith("#")) return null;
  const raw = hash.slice(1);
  const qIdx = raw.indexOf("?");
  const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : raw.startsWith("/") ? "" : raw;
  if (!queryPart) return null;
  const params = new URLSearchParams(queryPart);
  const subview = cleanParam(params.get("subview"));
  if (!subview) return null;
  return {
    subview,
    entityId: cleanParam(params.get("entityId")),
    subtab: cleanParam(params.get("subtab")),
  };
}

/**
 * 构造独立路径页面（如 `/ops/observability`）的 Hash 子视图 URL，保持 pathname 与 query 不变。
 */
export function buildStandaloneHashSubView(
  state: StandaloneHashSubView | null,
  currentPathname = "/ops/observability",
  currentSearch = "",
): string {
  const basePath = currentPathname || "/";
  const base = `${basePath}${currentSearch || ""}`;
  if (!state?.subview?.trim()) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("subview", state.subview.trim());
  if (state.entityId?.trim()) {
    params.set("entityId", state.entityId.trim());
  }
  if (state.subtab?.trim()) {
    params.set("subtab", state.subtab.trim());
  }
  return `${base}#${params.toString()}`;
}
