import { useSyncExternalStore } from "react";
import type { UserRole, WorkspaceRole } from "../../shared/types";

/**
 * 集中式按角色功能开关清单（非破坏性渐进式披露）。
 * 仅控制前端呈现与按需懒加载入口，不替代 Go 后端 RBAC 权限校验。
 */
export type FeatureFlagKey =
  | "showAgentTasksAudit"
  | "showTopbarAiSettings"
  | "showDevShortcuts"
  | "enableDrawerSocraticMirror"
  | "enableParentTextbooksNav"
  | "enableStemWorkbench"
  | "enableKnowledgeGraphDag"
  | "enableOerJsonImport"
  | "enableSchoolAutoSchedule"
  | "enableClassroomToolkit"
  | "enableInlineAdminOps";

export type FeatureFlagRole = WorkspaceRole | "admin";

export type FeatureFlags = Record<FeatureFlagKey, boolean>;
export type FeatureFlagOverrides = Partial<Record<FeatureFlagKey, boolean>>;

export interface FeatureFlagMetadata {
  key: FeatureFlagKey;
  owner: string;
  reviewBy: string;
  cleanupPlan: string;
  descriptionZh: string;
  descriptionEn: string;
}

export const FEATURE_FLAGS_STORAGE_KEY = "trieduos.featureFlags.v1";

export const ALL_FEATURE_FLAG_KEYS: readonly FeatureFlagKey[] = [
  "showAgentTasksAudit",
  "showTopbarAiSettings",
  "showDevShortcuts",
  "enableDrawerSocraticMirror",
  "enableParentTextbooksNav",
  "enableStemWorkbench",
  "enableKnowledgeGraphDag",
  "enableOerJsonImport",
  "enableSchoolAutoSchedule",
  "enableClassroomToolkit",
  "enableInlineAdminOps",
] as const;

const FEATURE_FLAG_KEY_SET = new Set<string>(ALL_FEATURE_FLAG_KEYS);

/**
 * 每个实验性/渐进式披露开关的治理元数据：归属人、评估截止日期与下线清理计划。
 */
export const FEATURE_FLAG_METADATA: Record<FeatureFlagKey, FeatureFlagMetadata> = {
  showAgentTasksAudit: {
    key: "showAgentTasksAudit",
    owner: "ai-platform-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅保留教师/管理员侧任务审计子页签，若学生/家长端长期无诉求则永久保持角色隔离。",
    descriptionZh: "在全局 AI 抽屉中显示后台任务（tasks）与操作审计（audit）子页签。",
    descriptionEn: "Show background tasks and audit sub-tabs in GlobalAgentDrawer.",
  },
  showTopbarAiSettings: {
    key: "showTopbarAiSettings",
    owner: "ai-platform-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "维持仅教师/管理员可见 BYOK 密钥配置入口，学生与家长端永久收敛。",
    descriptionZh: "在顶栏/账号菜单中显示 AI 模型与密钥（BYOK）设置入口。",
    descriptionEn: "Show topbar/menu AI model & BYOK settings entry.",
  },
  showDevShortcuts: {
    key: "showDevShortcuts",
    owner: "core-shell-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅对教师桌面端展示 ⌘K 命令面板与 ? 快捷键帮助按钮，低留存场景不向 K12 暴露。",
    descriptionZh: "在顶栏显示 ⌘K 全局命令面板与 ? 快捷键帮助按钮。",
    descriptionEn: "Show ⌘K command center and ? shortcut help buttons in topbar.",
  },
  enableDrawerSocraticMirror: {
    key: "enableDrawerSocraticMirror",
    owner: "student-ai-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "待学生端完全统一至一级导航「苏格拉底 AI 学伴」后，移除抽屉内重复的 socratic 镜像页签。",
    descriptionZh: "在全局 AI 抽屉中额外展示学生端苏格拉底学伴镜像页签。",
    descriptionEn: "Show mirrored Socratic tutor tab inside GlobalAgentDrawer.",
  },
  enableParentTextbooksNav: {
    key: "enableParentTextbooksNav",
    owner: "parent-exp-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "若家长端教材库访问率持续低于 3%，于评估期结束后移除家长侧 textbooks 路由与入口。",
    descriptionZh: "在家长端一级导航中显示「教材与学情标准」与 PDF 批注器入口。",
    descriptionEn: "Show Textbooks & Standards nav item in Parent workspace.",
  },
  enableStemWorkbench: {
    key: "enableStemWorkbench",
    owner: "student-stem-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅面向试点 STEM 班按需开启；若常规作业留存无显著提升，拆分为独立实验插件。",
    descriptionZh: "在学生作业作答工具栏中显示交互式 STEM 画板（Mafs/JSXGraph/Matter.js）入口。",
    descriptionEn: "Show interactive STEM canvas drawer trigger in student homework editor.",
  },
  enableKnowledgeGraphDag: {
    key: "enableKnowledgeGraphDag",
    owner: "student-analytics-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "默认使用薄弱知识点 Top 3 行动清单，待试点验证后决定是否保留 ReactFlow 图谱。",
    descriptionZh: "在学生学情页允许切换至 ReactFlow + Dagre 知识图谱视图。",
    descriptionEn: "Allow switching to ReactFlow Knowledge Graph DAG in StudentProgressPanel.",
  },
  enableOerJsonImport: {
    key: "enableOerJsonImport",
    owner: "teacher-content-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "后续由教研后台批量同步替代手动 MIT/CC-BY 协议与 JSON 数组导入表单。",
    descriptionZh: "在题库选择器中显示手动协议与 JSON 数组的 OER 题源导入表单。",
    descriptionEn: "Show manual license & JSON OER import form in QuestionBankPickerModal.",
  },
  enableSchoolAutoSchedule: {
    key: "enableSchoolAutoSchedule",
    owner: "school-ops-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅在学期初由教务管理员按需启用，后续迁移至独立教务排课微前端。",
    descriptionZh: "在考勤与课表面板中显示全校线性规划自动排课入口与弹窗。",
    descriptionEn: "Show school-wide auto-scheduling solver entry in AttendanceTimetablePanel.",
  },
  enableClassroomToolkit: {
    key: "enableClassroomToolkit",
    owner: "teacher-classroom-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "保持 React.lazy 懒加载，待大屏互动试点评估完成后决定是否并入授课大屏模式。",
    descriptionZh: "在考勤面板顶栏显示课堂互动小工具抽屉（随机点名/计时器/分组/积分）入口。",
    descriptionEn: "Show Classroom Toolkit drawer entry in AttendanceTimetablePanel.",
  },
  enableInlineAdminOps: {
    key: "enableInlineAdminOps",
    owner: "school-ops-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "默认折叠至管理员「高级/运维工具」下拉入口，后续迁入独立学校运维控制台。",
    descriptionZh: "在教师班务页签下直接内联平铺异常诊断与 AI 配额治理子页签。",
    descriptionEn: "Show inline Error Diagnostics and AI Governance tabs under Teacher Admin tab.",
  },
};

const BASE_DISABLED_FLAGS: FeatureFlags = {
  showAgentTasksAudit: false,
  showTopbarAiSettings: false,
  showDevShortcuts: false,
  enableDrawerSocraticMirror: false,
  enableParentTextbooksNav: false,
  enableStemWorkbench: false,
  enableKnowledgeGraphDag: false,
  enableOerJsonImport: false,
  enableSchoolAutoSchedule: false,
  enableClassroomToolkit: false,
  enableInlineAdminOps: false,
};

/**
 * 面向 K12 日常留存的默认角色配置：
 * - 仅教师/管理员开启顶栏 AI 密钥配置、AI 抽屉任务审计与桌面端快捷指令入口；
 * - 其余重型演示、重复 AI 入口与低频运维能力默认全部关闭。
 */
export const DEFAULT_FEATURE_FLAGS_BY_ROLE: Record<FeatureFlagRole, FeatureFlags> = {
  teacher: {
    ...BASE_DISABLED_FLAGS,
    showAgentTasksAudit: true,
    showTopbarAiSettings: true,
    showDevShortcuts: true,
  },
  admin: {
    ...BASE_DISABLED_FLAGS,
    showAgentTasksAudit: true,
    showTopbarAiSettings: true,
    showDevShortcuts: true,
  },
  student: {
    ...BASE_DISABLED_FLAGS,
  },
  parent: {
    ...BASE_DISABLED_FLAGS,
  },
};

export function resolveEffectiveFeatureRole(
  workspaceRole: WorkspaceRole,
  authUserRole?: UserRole | string | null,
): FeatureFlagRole {
  if (authUserRole === "admin") return "admin";
  return workspaceRole;
}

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

function readLocalStorageOverrides(): FeatureFlagOverrides {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(FEATURE_FLAGS_STORAGE_KEY);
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

function readUrlSearchOverrides(search?: string): FeatureFlagOverrides {
  const effectiveSearch =
    typeof search === "string"
      ? search
      : typeof window !== "undefined"
        ? window.location.search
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
 * 持久化写入单个功能开关覆盖到 localStorage（供管理员/试点调试）。
 */
export function setStoredFeatureFlagOverride(
  flag: FeatureFlagKey,
  enabled: boolean | null,
): void {
  if (typeof window === "undefined") return;
  try {
    const current = readLocalStorageOverrides();
    if (enabled === null) {
      delete current[flag];
    } else {
      current[flag] = enabled;
    }
    if (Object.keys(current).length === 0) {
      window.localStorage.removeItem(FEATURE_FLAGS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(FEATURE_FLAGS_STORAGE_KEY, JSON.stringify(current));
    }
    notifyFeatureFlagListeners();
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearStoredFeatureFlagOverrides(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(FEATURE_FLAGS_STORAGE_KEY);
    notifyFeatureFlagListeners();
  } catch {
    // Ignore storage errors
  }
}

/**
 * 解析指定角色生效的完整功能开关状态。
 * 优先级：运行时内存覆盖 > URL 查询参数 > localStorage 持久化配置 > 角色默认值。
 */
export function getFeatureFlags(
  role: FeatureFlagRole,
  options?: { search?: string },
): FeatureFlags {
  const base = DEFAULT_FEATURE_FLAGS_BY_ROLE[role] ?? BASE_DISABLED_FLAGS;
  const storageOverrides = readLocalStorageOverrides();
  const urlOverrides = readUrlSearchOverrides(options?.search);
  return {
    ...base,
    ...storageOverrides,
    ...urlOverrides,
    ...runtimeOverrides,
  };
}

export function isFeatureEnabled(
  flag: FeatureFlagKey,
  role: FeatureFlagRole,
  options?: { search?: string },
): boolean {
  return getFeatureFlags(role, options)[flag];
}

function subscribeFeatureFlags(callback: () => void): () => void {
  listeners.add(callback);
  if (typeof window !== "undefined") {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === FEATURE_FLAGS_STORAGE_KEY || event.key === null) {
        snapshotVersion += 1;
        snapshotCache.clear();
        callback();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      listeners.delete(callback);
      window.removeEventListener("storage", handleStorage);
    };
  }
  return () => {
    listeners.delete(callback);
  };
}

function getCachedFeatureFlagsSnapshot(role: FeatureFlagRole): FeatureFlags {
  const search = typeof window !== "undefined" ? window.location.search : "";
  const cacheKey = `${role}::${search}`;
  const cached = snapshotCache.get(cacheKey);
  if (cached && cached.version === snapshotVersion) {
    return cached.flags;
  }
  const flags = getFeatureFlags(role, { search });
  snapshotCache.set(cacheKey, { version: snapshotVersion, flags });
  return flags;
}

/**
 * React Hook：按角色订阅功能开关状态，支持 SSR（renderToStaticMarkup）与运行时热更新。
 */
export function useFeatureFlags(role: FeatureFlagRole): FeatureFlags {
  return useSyncExternalStore(
    subscribeFeatureFlags,
    () => getCachedFeatureFlagsSnapshot(role),
    () => getFeatureFlags(role),
  );
}
