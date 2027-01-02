import type { UserRole, WorkspaceRole } from "../../shared/types";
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
  /** 家长端选中的孩子学生 ID（兼容旧邮件 studentId 参数） */
  childId?: string;
  /** 家长端每周成长周报深链 ID */
  reportId?: string;
  /** 教师/学生端可选班级上下文 ID */
  classId?: string;
  /** 可选实体深链类型（如 assignment / announcement / textbook） */
  entityType?: string;
  /** 可选实体深链 ID */
  entityId?: string;
  /** 路径第三段实体 ID（如 #/student/assignments/nonexistent-id-999 -> nonexistent-id-999） */
  pathEntityId?: string;
  /** Hash 路径中无法识别的角色前缀（如 #/unknown/foo -> unknown） */
  invalidRoleSegment?: string;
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
    "tutor-review",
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
    "tutor-review",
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

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 从浏览器 pathname / search / hash 解析工作台深链状态。
 * 同时兼容：
 * - SPA History API 路径：`/teacher/grading?classId=cls_mid_8a&entityType=assignment&entityId=asg_01`
 * - 查询参数兜底：`/?role=parent&tab=attendance&childId=usr_student_01`
 * - Hash 静态托管路径：`#/student/mistakes?entityId=mst_demo_01`
 * - 三段实体路径：`#/student/assignments/nonexistent-id-999`
 */
export function parseWorkspaceUrl(
  pathname: string,
  search = "",
  hash = "",
): ParsedWorkspaceUrl {
  let effectivePath = pathname || "/";
  const effectiveSearch = search || "";
  const isHashRoute = Boolean(hash && hash.startsWith("#/"));

  // 兼容 hash 路由（例如无刷新静态托管下的 #/teacher/grading?classId=...）
  // 当 window.location.search（如 ?joinCode=ABC）与 hash 查询串同时存在时，合并两者且 hash 参数优先
  const mergedParams = new URLSearchParams(effectiveSearch);
  if (isHashRoute) {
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
  let pathEntityId: string | undefined;
  let invalidRoleSegment: string | undefined;

  if (segments.length >= 1) {
    const firstRole = parseRoleSegment(segments[0]);
    if (firstRole) {
      roleHint = firstRole;
      if (segments.length >= 2) {
        tab = safeDecodeURIComponent(segments[1]);
      } else {
        tab = "overview";
      }
      if (segments.length >= 3) {
        pathEntityId = cleanParam(safeDecodeURIComponent(segments[2]));
      }
    } else if (isHashRoute) {
      invalidRoleSegment = cleanParam(safeDecodeURIComponent(segments[0]));
    }
  }

  if (!roleHint) {
    roleHint = parseRoleSegment(params.get("role") ?? undefined);
  }
  if (!tab) {
    tab = cleanParam(params.get("tab"));
  }

  const childId = cleanParam(params.get("childId")) ?? cleanParam(params.get("studentId"));
  const reportId = cleanParam(params.get("reportId"));
  const entityId = cleanParam(params.get("entityId")) ?? reportId ?? pathEntityId;
  let entityType = cleanParam(params.get("entityType"));
  if (!entityType && pathEntityId && tab?.trim().toLowerCase() === "assignments") {
    entityType = "assignment";
  }

  return {
    roleHint,
    tab,
    subview: cleanParam(params.get("subview")),
    subtab: cleanParam(params.get("subtab")),
    parentSubview: cleanParam(params.get("parentSubview")),
    childId,
    reportId,
    classId: cleanParam(params.get("classId")),
    entityType,
    entityId,
    pathEntityId,
    invalidRoleSegment,
    joinCode: cleanParam(params.get("joinCode")),
  };
}

export interface ResolveCanonicalWorkspaceRouteInput {
  parsed: ParsedWorkspaceUrl;
  currentRole: WorkspaceRole;
  userRole?: UserRole | null;
  userId?: string | null;
  currentPathname?: string;
  currentSearch?: string;
  currentHash?: string;
}

export interface ResolvedCanonicalWorkspaceRoute {
  tab: string;
  roleMismatch: boolean;
  hasInvalidRoleSegment: boolean;
  invalidTab: boolean;
  canonicalUrl: string;
  needsNormalize: boolean;
}

/**
 * 计算当前角色下合法规范化后的工作台路由，供深链初始化与 hashchange/popstate 统一复用。
 */
export function resolveCanonicalWorkspaceRoute(
  input: ResolveCanonicalWorkspaceRouteInput,
): ResolvedCanonicalWorkspaceRoute {
  const {
    parsed,
    currentRole,
    userRole,
    userId,
    currentPathname = "/",
    currentSearch = "",
    currentHash = "",
  } = input;

  const currentFull = `${currentPathname || "/"}${currentSearch || ""}${currentHash || ""}`;
  const roleMismatch = Boolean(parsed.roleHint && parsed.roleHint !== currentRole);
  const hasInvalidRoleSegment = Boolean(parsed.invalidRoleSegment);

  if (roleMismatch || hasInvalidRoleSegment) {
    const canonicalUrl = buildWorkspaceHashUrl(
      { role: currentRole, tab: "overview" },
      currentPathname,
      currentSearch,
    );
    return {
      tab: "overview",
      roleMismatch,
      hasInvalidRoleSegment,
      invalidTab: false,
      canonicalUrl,
      needsNormalize: currentFull !== canonicalUrl,
    };
  }

  const normalizedTab = normalizeTabForRole(currentRole, parsed.tab, {
    userId: userId ?? undefined,
    userRole: userRole ?? undefined,
  });
  const aliasedTab = normalizeTabAliasForRole(currentRole, parsed.tab);
  const invalidTab = Boolean(
    parsed.tab && normalizedTab === "overview" && aliasedTab !== "overview",
  );

  // 学生端作业实体路径（#/student/assignments/<id>）保留给 StudentAssignmentsView 校验是否存在
  const isStudentAssignmentEntityRoute =
    currentRole === "student" &&
    normalizedTab === "assignments" &&
    Boolean(parsed.pathEntityId);

  const canonicalUrl = buildWorkspaceHashUrl(
    { role: currentRole, tab: normalizedTab },
    currentPathname,
    currentSearch,
  );

  const hasExtraInvalidPathSegment = Boolean(
    parsed.pathEntityId && !isStudentAssignmentEntityRoute,
  );
  const hasRawTabMismatch = Boolean(
    parsed.tab && parsed.tab.trim().toLowerCase() !== normalizedTab.toLowerCase(),
  );
  const needsNormalize =
    !isStudentAssignmentEntityRoute &&
    (invalidTab || hasExtraInvalidPathSegment || hasRawTabMismatch) &&
    currentFull !== canonicalUrl;

  return {
    tab: normalizedTab,
    roleMismatch: false,
    hasInvalidRoleSegment: false,
    invalidTab,
    canonicalUrl,
    needsNormalize,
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
