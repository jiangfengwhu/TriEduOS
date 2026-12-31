import { Atom, Calculator, Compass, Zap } from "lucide-react";
import {
  createDefaultCircuitLabState,
  createDefaultFunctionGrapherState,
  createDefaultGeometryBoardState,
  createDefaultPeriodicTableState,
  deserializeCircuitLabState,
  deserializeFunctionGrapherState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
  serializeToolStateSafe,
} from "./state";
import type {
  BuiltinSubjectToolId,
  CircuitLabToolState,
  FunctionGrapherToolState,
  GeometryFunctionBoardState,
  PeriodicTableToolState,
  SubjectTag,
  SubjectToolId,
  SubjectToolPlugin,
  SubjectToolRole,
} from "./types";

const SUBJECT_TAG_LABELS: Record<SubjectTag, string> = {
  chemistry: "化学",
  math: "数学",
  physics: "物理",
  biology: "生物",
  geography: "地理",
  general: "通用",
};

/**
 * 将中英文/年级修饰的学科字符串归一化为标准 SubjectTag。
 */
export function normalizeSubjectTag(raw?: string | null): SubjectTag | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s.includes("化学") || s.includes("chem")) return "chemistry";
  if (s.includes("数学") || s.includes("math") || s.includes("几何") || s.includes("函数")) {
    return "math";
  }
  if (s.includes("物理") || s.includes("phys") || s.includes("电路") || s.includes("电学")) {
    return "physics";
  }
  if (s.includes("生物") || s.includes("bio")) return "biology";
  if (s.includes("地理") || s.includes("geo")) return "geography";
  if (s.includes("通用") || s.includes("综合") || s.includes("general")) return "general";
  return null;
}

export function getSubjectTagLabel(tag: SubjectTag): string {
  return SUBJECT_TAG_LABELS[tag] ?? tag;
}

const PERIODIC_TABLE_PLUGIN: SubjectToolPlugin<PeriodicTableToolState> = {
  id: "periodic-table",
  name: "118 元素周期表与摩尔质量计算器",
  description: "完整 118 号元素周期表，支持分类/状态/周期/族筛选、物性与电子排布可视化及化学式摩尔质量计算。",
  subjects: ["chemistry"],
  roles: ["teacher", "student", "parent"],
  icon: Atom,
  keywords: ["元素周期表", "化学", "元素", "周期表", "摩尔质量", "化学式", "periodic", "ptable", "chemistry", "ys"],
  createDefaultState: createDefaultPeriodicTableState,
  deserializeState: deserializePeriodicTableState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/periodic-table/PeriodicTablePlugin"),
};

const FUNCTION_GRAPHER_PLUGIN: SubjectToolPlugin<FunctionGrapherToolState> = {
  id: "math-function-grapher",
  name: "函数绘图与科学计算器",
  description: "交互式多函数绘图与科学计算器，支持参数滑块动画、零点/极值/交点标定、导数与定积分及极坐标/参数方程。",
  subjects: ["math"],
  roles: ["teacher", "student", "parent"],
  icon: Calculator,
  keywords: ["函数", "绘图", "科学计算器", "导数", "积分", "极坐标", "参数方程", "数学", "graph", "calculator", "math", "hs"],
  createDefaultState: createDefaultFunctionGrapherState,
  deserializeState: deserializeFunctionGrapherState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/function-grapher/FunctionGrapherPlugin"),
};

const GEOMETRY_BOARD_PLUGIN: SubjectToolPlugin<GeometryFunctionBoardState> = {
  id: "geometry-function-board",
  name: "几何与函数动态画板",
  description: "动态几何尺规作图与度量画板，支持中点/交点/角平分线/中垂线/垂线/平行线、平移旋转对称变换与实时度量。",
  subjects: ["math"],
  roles: ["teacher", "student", "parent"],
  icon: Compass,
  keywords: ["几何", "尺规作图", "画板", "数学", "外接圆", "内切圆", "圆周角", "勾股定理", "geometry", "math", "jh"],
  createDefaultState: createDefaultGeometryBoardState,
  deserializeState: deserializeGeometryBoardState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/geometry-function-board/GeometryFunctionBoardPlugin"),
};

const CIRCUIT_LAB_PLUGIN: SubjectToolPlugin<CircuitLabToolState> = {
  id: "circuit-lab",
  name: "K12 直流电路仿真实验台",
  description: "直流电路交互实验台，支持串并联/欧姆定律/混联预设、开关与阻值调节、电流电压可视化及短路告警。",
  subjects: ["physics"],
  roles: ["teacher", "student", "parent"],
  icon: Zap,
  keywords: ["电路", "物理", "实验", "欧姆定律", "串联", "并联", "circuit", "physics", "dl"],
  createDefaultState: () => createDefaultCircuitLabState("series"),
  deserializeState: deserializeCircuitLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/circuit-lab/CircuitLabPlugin"),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pluginRegistry = new Map<SubjectToolId, SubjectToolPlugin<any>>([
  [PERIODIC_TABLE_PLUGIN.id, PERIODIC_TABLE_PLUGIN],
  [FUNCTION_GRAPHER_PLUGIN.id, FUNCTION_GRAPHER_PLUGIN],
  [GEOMETRY_BOARD_PLUGIN.id, GEOMETRY_BOARD_PLUGIN],
  [CIRCUIT_LAB_PLUGIN.id, CIRCUIT_LAB_PLUGIN],
]);

export const BUILTIN_SUBJECT_TOOL_IDS: readonly BuiltinSubjectToolId[] = [
  "periodic-table",
  "math-function-grapher",
  "geometry-function-board",
  "circuit-lab",
];

/**
 * 开放式注册新学科教具插件，支持热扩展而不侵入主工作台骨架。
 */
export function registerSubjectToolPlugin<TState>(
  plugin: SubjectToolPlugin<TState>,
): void {
  pluginRegistry.set(plugin.id, plugin);
}

/**
 * 注销自定义插件（主要用于测试清理）。
 */
export function unregisterSubjectToolPlugin(id: SubjectToolId): boolean {
  return pluginRegistry.delete(id);
}

/**
 * 按 ID 获取插件定义。
 */
export function getSubjectToolPlugin(id: SubjectToolId): SubjectToolPlugin | undefined {
  return pluginRegistry.get(id);
}

/**
 * 查询可用学科教具插件列表，支持按角色过滤与按学科优先排序。
 */
export function listSubjectToolPlugins(options?: {
  role?: SubjectToolRole;
  subject?: string | null;
}): SubjectToolPlugin[] {
  const all = Array.from(pluginRegistry.values());
  const byRole = options?.role
    ? all.filter((p) => p.roles.includes(options.role!))
    : all;
  const normalized = normalizeSubjectTag(options?.subject);
  if (!normalized) return byRole;
  return [...byRole].sort((a, b) => {
    const aMatch = a.subjects.includes(normalized) ? 0 : 1;
    const bMatch = b.subjects.includes(normalized) ? 0 : 1;
    return aMatch - bMatch;
  });
}

export interface PartitionedSubjectTools {
  normalizedSubject: SubjectTag | null;
  matched: SubjectToolPlugin[];
  others: SubjectToolPlugin[];
}

/**
 * 按当前选中班级学科拆分插件：
 * - matched：与当前学科匹配的插件（自动置顶展示）
 * - others：其余学科插件（折叠归类展示）
 */
export function partitionSubjectToolPluginsBySubject(
  subject?: string | null,
  role?: SubjectToolRole,
): PartitionedSubjectTools {
  const normalizedSubject = normalizeSubjectTag(subject);
  const available = listSubjectToolPlugins({ role });
  if (!normalizedSubject) {
    return {
      normalizedSubject: null,
      matched: available,
      others: [],
    };
  }
  const matched: SubjectToolPlugin[] = [];
  const others: SubjectToolPlugin[] = [];
  for (const plugin of available) {
    if (plugin.subjects.includes(normalizedSubject)) {
      matched.push(plugin);
    } else {
      others.push(plugin);
    }
  }
  return { normalizedSubject, matched, others };
}

/**
 * 在活页备课/作业 `/` 斜杠菜单中筛选学科教具插入项（当前学科匹配项自动置顶）。
 */
export function filterSubjectToolSlashCommands(
  query: string,
  subject?: string | null,
  role: SubjectToolRole = "teacher",
): SubjectToolPlugin[] {
  const ordered = listSubjectToolPlugins({ role, subject });
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((plugin) => {
    if (plugin.name.toLowerCase().includes(q)) return true;
    if (plugin.id.toLowerCase().includes(q)) return true;
    if (plugin.description.toLowerCase().includes(q)) return true;
    if (plugin.keywords.some((kw) => kw.toLowerCase().includes(q))) return true;
    if (plugin.subjects.some((tag) => getSubjectTagLabel(tag).includes(q) || tag.includes(q))) {
      return true;
    }
    return false;
  });
}
