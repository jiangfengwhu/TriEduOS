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
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
}

export const FEATURE_FLAGS_STORAGE_KEY = "trieduos.featureFlags.v1";
export const FEATURE_FLAGS_STORAGE_KEY_PREFIX = `${FEATURE_FLAGS_STORAGE_KEY}:`;

export function buildFeatureFlagsStorageKey(userId?: string | null): string | null {
  const normalized = userId?.trim();
  return normalized ? `${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${normalized}` : null;
}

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
 * 各角色在「工作台模块」抽屉中可自助开关的渐进式披露模块清单。
 * 严格按角色隔离：学生与家长账号不可见教师/管理员专属开关。
 */
export const TOGGLEABLE_FEATURE_FLAGS_BY_ROLE: Record<FeatureFlagRole, readonly FeatureFlagKey[]> = {
  teacher: [
    "enableClassroomToolkit",
    "enableSchoolAutoSchedule",
    "enableOerJsonImport",
    "enableInlineAdminOps",
  ],
  admin: [
    "enableClassroomToolkit",
    "enableSchoolAutoSchedule",
    "enableOerJsonImport",
    "enableInlineAdminOps",
  ],
  student: [
    "enableStemWorkbench",
    "enableKnowledgeGraphDag",
    "enableDrawerSocraticMirror",
  ],
  parent: [
    "enableParentTextbooksNav",
  ],
};

export function getToggleableFeatureFlagKeysForRole(
  role: FeatureFlagRole,
): readonly FeatureFlagKey[] {
  return TOGGLEABLE_FEATURE_FLAGS_BY_ROLE[role] ?? [];
}

/**
 * 每个实验性/渐进式披露开关的治理元数据：归属人、评估截止日期与下线清理计划。
 */
export const FEATURE_FLAG_METADATA: Record<FeatureFlagKey, FeatureFlagMetadata> = {
  showAgentTasksAudit: {
    key: "showAgentTasksAudit",
    owner: "ai-platform-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅保留教师/管理员侧任务审计子页签，若学生/家长端长期无诉求则永久保持角色隔离。",
    titleZh: "AI 后台任务与操作审计",
    titleEn: "AI Background Tasks & Audit",
    descriptionZh: "在全局 AI 抽屉中显示后台任务（tasks）与操作审计（audit）子页签。",
    descriptionEn: "Show background tasks and audit sub-tabs in GlobalAgentDrawer.",
  },
  showTopbarAiSettings: {
    key: "showTopbarAiSettings",
    owner: "ai-platform-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "维持仅教师/管理员可见 BYOK 密钥配置入口，学生与家长端永久收敛。",
    titleZh: "顶栏 AI 引擎设置入口",
    titleEn: "Topbar AI Engine Settings",
    descriptionZh: "在顶栏/账号菜单中显示 AI 模型与密钥（BYOK）设置入口。",
    descriptionEn: "Show topbar/menu AI model & BYOK settings entry.",
  },
  showDevShortcuts: {
    key: "showDevShortcuts",
    owner: "core-shell-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅对教师桌面端展示 ⌘K 命令面板与 ? 快捷键帮助按钮，低留存场景不向 K12 暴露。",
    titleZh: "全局命令面板与快捷键帮助",
    titleEn: "Command Palette & Shortcut Help",
    descriptionZh: "在顶栏显示 ⌘K 全局命令面板与 ? 快捷键帮助按钮。",
    descriptionEn: "Show ⌘K command center and ? shortcut help buttons in topbar.",
  },
  enableDrawerSocraticMirror: {
    key: "enableDrawerSocraticMirror",
    owner: "student-ai-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "待学生端完全统一至一级导航「苏格拉底 AI 学伴」后，移除抽屉内重复的 socratic 镜像页签。",
    titleZh: "AI 抽屉苏格拉底学伴镜像",
    titleEn: "Socratic Tutor Drawer Mirror",
    descriptionZh: "在全局 AI 抽屉中额外展示学生端苏格拉底学伴镜像页签。",
    descriptionEn: "Show mirrored Socratic tutor tab inside GlobalAgentDrawer.",
  },
  enableParentTextbooksNav: {
    key: "enableParentTextbooksNav",
    owner: "parent-exp-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "若家长端教材库访问率持续低于 3%，于评估期结束后移除家长侧 textbooks 路由与入口。",
    titleZh: "教材与学情标准",
    titleEn: "Textbooks & Standards",
    descriptionZh: "在家长端一级导航中显示「教材与学情标准」与 PDF 批注器入口。",
    descriptionEn: "Show Textbooks & Standards nav item and PDF annotator in Parent workspace.",
  },
  enableStemWorkbench: {
    key: "enableStemWorkbench",
    owner: "student-stem-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅面向试点 STEM 班按需开启；若常规作业留存无显著提升，拆分为独立实验插件。",
    titleZh: "交互式 STEM 画板",
    titleEn: "Interactive STEM Workbench",
    descriptionZh: "在学生作业作答工具栏中显示交互式 STEM 画板（Mafs/JSXGraph/Matter.js）入口。",
    descriptionEn: "Show interactive STEM canvas drawer trigger in student homework editor.",
  },
  enableKnowledgeGraphDag: {
    key: "enableKnowledgeGraphDag",
    owner: "student-analytics-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "默认使用薄弱知识点 Top 3 行动清单，待试点验证后决定是否保留 ReactFlow 图谱。",
    titleZh: "知识图谱视图",
    titleEn: "Knowledge Graph DAG View",
    descriptionZh: "在学生学情页允许切换至 ReactFlow + Dagre 知识图谱视图。",
    descriptionEn: "Allow switching to ReactFlow Knowledge Graph DAG in StudentProgressPanel.",
  },
  enableOerJsonImport: {
    key: "enableOerJsonImport",
    owner: "teacher-content-fe",
    reviewBy: "2027-03-31",
    cleanupPlan: "后续由教研后台批量同步替代手动 MIT/CC-BY 协议与 JSON 数组导入表单。",
    titleZh: "OER 题源 JSON 导入",
    titleEn: "OER JSON Question Import",
    descriptionZh: "在题库选择器中显示手动协议与 JSON 数组的 OER 题源导入表单。",
    descriptionEn: "Show manual license & JSON OER import form in QuestionBankPickerModal.",
  },
  enableSchoolAutoSchedule: {
    key: "enableSchoolAutoSchedule",
    owner: "school-ops-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "仅在学期初由教务管理员按需启用，后续迁移至独立教务排课微前端。",
    titleZh: "全校自动排课求解器",
    titleEn: "School Auto-Scheduling Solver",
    descriptionZh: "在考勤与课表面板中显示全校线性规划自动排课入口与弹窗。",
    descriptionEn: "Show school-wide auto-scheduling solver entry in AttendanceTimetablePanel.",
  },
  enableClassroomToolkit: {
    key: "enableClassroomToolkit",
    owner: "teacher-classroom-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "保持 React.lazy 懒加载，待大屏互动试点评估完成后决定是否并入授课大屏模式。",
    titleZh: "课堂互动工具箱",
    titleEn: "Classroom Interactive Toolkit",
    descriptionZh: "在班级考勤顶栏显示随机点名、倒计时、分组与课堂行为积分入口。",
    descriptionEn: "Show random picker, timer, grouping, and behavior points entry in Attendance toolbar.",
  },
  enableInlineAdminOps: {
    key: "enableInlineAdminOps",
    owner: "school-ops-fe",
    reviewBy: "2027-06-30",
    cleanupPlan: "默认折叠至管理员「高级/运维工具」下拉入口，后续迁入独立学校运维控制台。",
    titleZh: "内联运维与 AI 配额治理",
    titleEn: "Inline Ops & AI Quota Governance",
    descriptionZh: "在班务与公告页签内直接展开异常诊断与 AI 配额治理子页签。",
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
 * - 教师/管理员默认开启顶栏 AI 密钥配置、AI 抽屉任务审计、桌面端快捷指令与课堂互动工具箱（懒加载）；
 * - 其余重型演示、重复 AI 入口与低频运维能力默认保持关闭，可通过「工作台模块」抽屉按需启用。
 */
export const DEFAULT_FEATURE_FLAGS_BY_ROLE: Record<FeatureFlagRole, FeatureFlags> = {
  teacher: {
    ...BASE_DISABLED_FLAGS,
    showAgentTasksAudit: true,
    showTopbarAiSettings: true,
    showDevShortcuts: true,
    enableClassroomToolkit: true,
  },
  admin: {
    ...BASE_DISABLED_FLAGS,
    showAgentTasksAudit: true,
    showTopbarAiSettings: true,
    showDevShortcuts: true,
    enableClassroomToolkit: true,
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
 * 按用户 ID 持久化写入单个功能开关覆盖到 localStorage（`trieduos.featureFlags.v1:<userId>`）。
 */
export function setStoredFeatureFlagOverride(
  flag: FeatureFlagKey,
  enabled: boolean | null,
  userId?: string | null,
): void {
  if (typeof window === "undefined") return;
  const resolvedUserId = resolveFeatureFlagUserId(userId);
  const storageKey = buildFeatureFlagsStorageKey(resolvedUserId);
  if (!storageKey) return;
  try {
    const current = readLocalStorageOverrides(resolvedUserId);
    if (enabled === null) {
      delete current[flag];
    } else {
      current[flag] = enabled;
    }
    if (Object.keys(current).length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(current));
    }
    notifyFeatureFlagListeners();
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearStoredFeatureFlagOverrides(userId?: string | null): void {
  if (typeof window === "undefined") return;
  const resolvedUserId = resolveFeatureFlagUserId(userId);
  const storageKey = buildFeatureFlagsStorageKey(resolvedUserId);
  try {
    if (storageKey) {
      window.localStorage.removeItem(storageKey);
    }
    window.localStorage.removeItem(FEATURE_FLAGS_STORAGE_KEY);
    notifyFeatureFlagListeners();
  } catch {
    // Ignore storage errors
  }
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

export function isFeatureEnabled(
  flag: FeatureFlagKey,
  role: FeatureFlagRole,
  options?: { search?: string; userId?: string | null },
): boolean {
  return getFeatureFlags(role, options)[flag];
}

function subscribeFeatureFlags(callback: () => void): () => void {
  listeners.add(callback);
  if (typeof window !== "undefined") {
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
      window.removeEventListener("storage", handleStorage);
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
  const search = typeof window !== "undefined" ? window.location.search : "";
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
