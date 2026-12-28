import { useSyncExternalStore } from "react";
import type { UserRole, WorkspaceRole } from "../../shared/types";

/**
 * 集中式按角色功能开关清单（仅保留实际生效的配置项）。
 * 仅控制前端呈现与按需懒加载入口，不替代 Go 后端 RBAC 权限校验。
 */
export type FeatureFlagKey = "enableParentTextbooksNav";

export type FeatureFlagRole = WorkspaceRole | "admin";

export type FeatureFlags = Record<FeatureFlagKey, boolean>;
export type FeatureFlagOverrides = Partial<Record<FeatureFlagKey, boolean>>;

export const FEATURE_FLAGS_STORAGE_KEY = "trieduos.featureFlags.v1";
export const FEATURE_FLAGS_STORAGE_KEY_PREFIX = `${FEATURE_FLAGS_STORAGE_KEY}:`;

export function buildFeatureFlagsStorageKey(userId?: string | null): string | null {
  const normalized = userId?.trim();
  return normalized ? `${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${normalized}` : null;
}

export const ALL_FEATURE_FLAG_KEYS: readonly FeatureFlagKey[] = [
  "enableParentTextbooksNav",
] as const;

const FEATURE_FLAG_KEY_SET = new Set<string>(ALL_FEATURE_FLAG_KEYS);

const BASE_DISABLED_FLAGS: FeatureFlags = {
  enableParentTextbooksNav: false,
};

/**
 * 按角色默认配置：
 * - ⌘K 全局命令面板已面向教师、学生、家长三端正式开放（由各端工作台按角色注入语义化命令组，不再受开发开关限制）。
 * - 仅保留当前实际被消费的家长端「教材与学情标准」导航开关，默认关闭。
 */
export const DEFAULT_FEATURE_FLAGS_BY_ROLE: Record<FeatureFlagRole, FeatureFlags> = {
  teacher: { ...BASE_DISABLED_FLAGS },
  admin: { ...BASE_DISABLED_FLAGS },
  student: { ...BASE_DISABLED_FLAGS },
  parent: {
    enableParentTextbooksNav: false,
  },
};

export function resolveEffectiveFeatureRole(
  workspaceRole: WorkspaceRole,
  authUserRole?: UserRole | string | null,
): FeatureFlagRole {
  if (authUserRole === "admin") return "admin";
  return workspaceRole;
}

let activeFeatureFlagUserId: string | null = null;
let runtimeOverrides: FeatureFlagOverrides = {};
let snapshotVersion = 0;
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, { version: number; flags: FeatureFlags }>();

function notifyFeatureFlagListeners(): void {
  snapshotVersion += 1;
  snapshotCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

function resolveFeatureFlagUserId(userId?: string | null): string | null {
  if (userId !== undefined) {
    const normalized = userId?.trim();
    return normalized || null;
  }
  return activeFeatureFlagUserId;
}

/**
 * 同步当前登录用户 ID 到功能开关模块作用域，供未显式传参的子组件自动隔离读取。
 */
export function setActiveFeatureFlagUserId(userId: string | null | undefined): void {
  const normalized = userId?.trim() || null;
  if (activeFeatureFlagUserId === normalized) return;
  activeFeatureFlagUserId = normalized;
  notifyFeatureFlagListeners();
}

/**
 * 登出或移除账号时清理内存态开关覆盖与快照缓存。
 */
export function clearFeatureFlagRuntimeState(userId?: string | null): void {
  const normalized = userId?.trim() || null;
  if (!normalized || normalized === activeFeatureFlagUserId) {
    runtimeOverrides = {};
    activeFeatureFlagUserId = null;
  }
  notifyFeatureFlagListeners();
}

function parseBooleanToken(raw: string | null): boolean | undefined {
  if (raw === null) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "on" || normalized === "yes") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no") {
    return false;
  }
  return undefined;
}

function readLocalStorageOverrides(userId?: string | null): FeatureFlagOverrides {
  if (typeof window === "undefined") return {};
  const storageKey = buildFeatureFlagsStorageKey(resolveFeatureFlagUserId(userId));
  if (!storageKey) return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: FeatureFlagOverrides = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (FEATURE_FLAG_KEY_SET.has(key) && typeof value === "boolean") {
        result[key as FeatureFlagKey] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function getStoredFeatureFlagOverrides(userId?: string | null): FeatureFlagOverrides {
  return readLocalStorageOverrides(userId);
}

function readUrlSearchOverrides(search?: string): FeatureFlagOverrides {
  const effectiveSearch =
    typeof search === "string"
      ? search
      : typeof window !== "undefined"
        ? (window.location?.search ?? "")
        : "";
  if (!effectiveSearch) return {};
  try {
    const params = new URLSearchParams(effectiveSearch);
    const result: FeatureFlagOverrides = {};

    const bulk = params.get("ff");
    if (bulk) {
      const tokens = bulk
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const token of tokens) {
        if (token === "all") {
          for (const key of ALL_FEATURE_FLAG_KEYS) {
            result[key] = true;
          }
        } else if (token === "none") {
          for (const key of ALL_FEATURE_FLAG_KEYS) {
            result[key] = false;
          }
        } else if (token.startsWith("-") && FEATURE_FLAG_KEY_SET.has(token.slice(1))) {
          result[token.slice(1) as FeatureFlagKey] = false;
        } else if (FEATURE_FLAG_KEY_SET.has(token)) {
          result[token as FeatureFlagKey] = true;
        }
      }
    }

    for (const key of ALL_FEATURE_FLAG_KEYS) {
      const direct = parseBooleanToken(params.get(`ff_${key}`));
      if (typeof direct === "boolean") {
        result[key] = direct;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * 运行时内存覆盖（供单元测试或管理员动态切换使用）。
 */
export function setFeatureFlagOverrides(overrides: FeatureFlagOverrides): void {
  runtimeOverrides = { ...runtimeOverrides, ...overrides };
  notifyFeatureFlagListeners();
}

/**
 * 重置运行时内存覆盖。
 */
export function resetFeatureFlagOverrides(): void {
  runtimeOverrides = {};
  notifyFeatureFlagListeners();
}

/**
 * 解析指定角色与用户生效的完整功能开关状态。
 * 优先级：运行时内存覆盖 > URL 查询参数 > 按用户隔离的 localStorage 持久化配置 > 角色默认值。
 */
export function getFeatureFlags(
  role: FeatureFlagRole,
  options?: { search?: string; userId?: string | null },
): FeatureFlags {
  const base = DEFAULT_FEATURE_FLAGS_BY_ROLE[role] ?? BASE_DISABLED_FLAGS;
  const storageOverrides = readLocalStorageOverrides(options?.userId);
  const urlOverrides = readUrlSearchOverrides(options?.search);
  return {
    ...base,
    ...storageOverrides,
    ...urlOverrides,
    ...runtimeOverrides,
  };
}

function subscribeFeatureFlags(callback: () => void): () => void {
  listeners.add(callback);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === FEATURE_FLAGS_STORAGE_KEY ||
        event.key.startsWith(FEATURE_FLAGS_STORAGE_KEY_PREFIX)
      ) {
        snapshotVersion += 1;
        snapshotCache.clear();
        callback();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      listeners.delete(callback);
      window.removeEventListener?.("storage", handleStorage);
    };
  }
  return () => {
    listeners.delete(callback);
  };
}

function getCachedFeatureFlagsSnapshot(
  role: FeatureFlagRole,
  userId?: string | null,
): FeatureFlags {
  const resolvedUserId = resolveFeatureFlagUserId(userId);
  const search = typeof window !== "undefined" ? (window.location?.search ?? "") : "";
  const cacheKey = `${role}::${resolvedUserId ?? ""}::${search}`;
  const cached = snapshotCache.get(cacheKey);
  if (cached && cached.version === snapshotVersion) {
    return cached.flags;
  }
  const flags = getFeatureFlags(role, { search, userId: resolvedUserId });
  snapshotCache.set(cacheKey, { version: snapshotVersion, flags });
  return flags;
}

/**
 * React Hook：按角色与用户 ID 订阅功能开关状态，支持 SSR（renderToStaticMarkup）与运行时热更新。
 */
export function useFeatureFlags(
  role: FeatureFlagRole,
  userId?: string | null,
): FeatureFlags {
  return useSyncExternalStore(
    subscribeFeatureFlags,
    () => getCachedFeatureFlagsSnapshot(role, userId),
    () => getCachedFeatureFlagsSnapshot(role, userId),
  );
}
