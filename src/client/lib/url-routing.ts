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
  childId?: string;
  classId?: string;
  entityType?: string;
  entityId?: string;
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
  let effectiveSearch = search || "";

  // 兼容 hash 路由（例如无刷新静态托管下的 #/teacher/grading?classId=...）
  if (hash && hash.startsWith("#/")) {
    const hashBody = hash.slice(1);
    const qIndex = hashBody.indexOf("?");
    if (qIndex >= 0) {
      effectivePath = hashBody.slice(0, qIndex);
      if (!effectiveSearch) {
        effectiveSearch = hashBody.slice(qIndex);
      }
    } else {
      effectivePath = hashBody;
    }
  }

  const segments = effectivePath
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  const params = new URLSearchParams(effectiveSearch);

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
  nextParams.delete("childId");
  nextParams.delete("classId");
  nextParams.delete("entityType");
  nextParams.delete("entityId");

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
 * 读取当前窗口的解析路由状态（SSR 环境下安全返回空对象）。
 */
export function readCurrentWorkspaceUrl(): ParsedWorkspaceUrl {
  if (typeof window === "undefined") {
    return {};
  }
  return parseWorkspaceUrl(
    window.location.pathname,
    window.location.search,
    window.location.hash,
  );
}

/**
 * 将工作台状态同步至浏览器地址栏，支持 pushState（用户主动导航）与 replaceState（规范化同步）。
 * 若目标 URL 与当前地址一致则不产生冗余历史记录。
 */
export function syncWorkspaceUrl(
  state: WorkspaceUrlState,
  mode: "push" | "replace" = "push",
): string {
  if (typeof window === "undefined") {
    return buildWorkspaceUrl(state);
  }
  const targetUrl = buildWorkspaceUrl(state, window.location.search);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl === targetUrl) {
    return targetUrl;
  }
  try {
    if (mode === "replace") {
      window.history.replaceState({ role: state.role, tab: state.tab }, "", targetUrl);
    } else {
      window.history.pushState({ role: state.role, tab: state.tab }, "", targetUrl);
    }
  } catch {
    // 忽略沙箱或受限环境下的 History API 异常
  }
  return targetUrl;
}
