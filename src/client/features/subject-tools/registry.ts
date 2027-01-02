import { Atom, Calculator, Compass, Dna, FlaskConical, Gauge, Globe, Magnet, Sparkles, Zap } from "lucide-react";
import {
  createDefaultBiologyLabState,
  createDefaultChemistrySolutionLabState,
  createDefaultCircuitLabState,
  createDefaultFunctionGrapherState,
  createDefaultGeographyAstronomyLabState,
  createDefaultGeometryBoardState,
  createDefaultPeriodicTableState,
  createDefaultPhysicsEmThermoLabState,
  createDefaultPhysicsMechanicsLabState,
  createDefaultPhysicsOpticsLabState,
  deserializeBiologyLabState,
  deserializeChemistrySolutionLabState,
  deserializeCircuitLabState,
  deserializeFunctionGrapherState,
  deserializeGeographyAstronomyLabState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
  deserializePhysicsEmThermoLabState,
  deserializePhysicsMechanicsLabState,
  deserializePhysicsOpticsLabState,
  serializeToolStateSafe,
} from "./state";
import type {
  BiologyLabState,
  BuiltinSubjectToolId,
  ChemistrySolutionLabState,
  CircuitLabToolState,
  FunctionGrapherToolState,
  GeographyAstronomyLabState,
  GeometryFunctionBoardState,
  PeriodicTableToolState,
  PhysicsEmThermoLabState,
  PhysicsMechanicsLabState,
  PhysicsOpticsLabState,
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
  geography: "地理天文",
  general: "通用",
};

export type SubjectFilterKey = "all" | Exclude<SubjectTag, "general">;

export const SUBJECT_FILTER_TABS: ReadonlyArray<{
  key: SubjectFilterKey;
  label: string;
}> = [
  { key: "all", label: "全部" },
  { key: "math", label: "数学" },
  { key: "physics", label: "物理" },
  { key: "chemistry", label: "化学" },
  { key: "biology", label: "生物" },
  { key: "geography", label: "地理天文" },
];

/**
 * 兼容外部/AI 简写别名到标准内置插件 ID 的映射。
 */
export const SUBJECT_TOOL_ID_ALIASES: Readonly<Record<string, BuiltinSubjectToolId>> = {
  "function-grapher": "math-function-grapher",
  "function-plotter": "math-function-grapher",
};

/**
 * 将可能包含简写别名的 toolId 归一化为标准插件 ID。
 */
export function resolveCanonicalSubjectToolId(id: string): SubjectToolId {
  const trimmed = id.trim();
  return SUBJECT_TOOL_ID_ALIASES[trimmed] ?? (trimmed as SubjectToolId);
}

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
  if (s.includes("地理") || s.includes("天文") || s.includes("geo") || s.includes("astro")) {
    return "geography";
  }
  if (s.includes("通用") || s.includes("综合") || s.includes("general")) return "general";
  return null;
}

export function getSubjectTagLabel(tag: SubjectTag): string {
  return SUBJECT_TAG_LABELS[tag] ?? tag;
}

/**
 * 获取学科教具在工作台顶部切换栏中的简洁短标题（优先使用显式配置的 shortName）。
 */
export function getSubjectToolShortName(
  plugin: Pick<SubjectToolPlugin, "name" | "shortName">,
): string {
  const short = plugin.shortName?.trim();
  if (short) return short;
  return plugin.name.split("与")[0] ?? plugin.name;
}

const PERIODIC_TABLE_PLUGIN: SubjectToolPlugin<PeriodicTableToolState> = {
  id: "periodic-table",
  name: "118 元素周期表与摩尔质量计算器",
  shortName: "元素周期表",
  description: "完整 118 号元素周期表，支持温度相态/属性热力图/电子轨道/同位素/化合物对比及化学式摩尔质量计算。",
  subjects: ["chemistry"],
  roles: ["teacher", "student", "parent"],
  icon: Atom,
  keywords: [
    "元素周期表",
    "化学",
    "元素",
    "周期表",
    "摩尔质量",
    "化学式",
    "温度相态",
    "热力图",
    "电子轨道",
    "同位素",
    "化合物",
    "元素对比",
    "学科工具",
    "课堂工具箱",
    "periodic",
    "ptable",
    "isotope",
    "orbital",
    "chemistry",
    "ys",
  ],
  createDefaultState: createDefaultPeriodicTableState,
  deserializeState: deserializePeriodicTableState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/periodic-table/PeriodicTablePlugin"),
};

const FUNCTION_GRAPHER_PLUGIN: SubjectToolPlugin<FunctionGrapherToolState> = {
  id: "math-function-grapher",
  name: "函数绘图与科学计算器",
  shortName: "函数绘图",
  description: "Desmos 级多函数绘图与计算工作台，支持微积分导数定积分、统计回归、概率分布、矩阵运算及极坐标/参数方程。",
  subjects: ["math"],
  roles: ["teacher", "student", "parent"],
  icon: Calculator,
  keywords: [
    "函数",
    "函数图像",
    "函数绘图",
    "绘图",
    "科学计算器",
    "函数计算器",
    "微积分",
    "导数",
    "积分",
    "定积分",
    "统计回归",
    "回归分析",
    "概率",
    "概率分布",
    "矩阵",
    "极坐标",
    "参数方程",
    "数学",
    "学科工具",
    "课堂工具箱",
    "desmos",
    "calculus",
    "regression",
    "probability",
    "matrix",
    "graph",
    "grapher",
    "calculator",
    "math",
    "hs",
  ],
  createDefaultState: createDefaultFunctionGrapherState,
  deserializeState: deserializeFunctionGrapherState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/function-grapher/FunctionGrapherPlugin"),
};

const GEOMETRY_BOARD_PLUGIN: SubjectToolPlugin<GeometryFunctionBoardState> = {
  id: "geometry-function-board",
  name: "2D/3D 动态几何与函数画板",
  shortName: "2D/3D 几何",
  description: "GeoGebra 级 2D/3D 动态几何与尺规作图画板，支持立体几何旋转投影、角平分线/中垂线变换、圆锥曲线与实时度量。",
  subjects: ["math"],
  roles: ["teacher", "student", "parent"],
  icon: Compass,
  keywords: [
    "几何",
    "几何画板",
    "动态几何",
    "立体几何",
    "3D几何",
    "尺规作图",
    "圆锥曲线",
    "画板",
    "数学",
    "外接圆",
    "内切圆",
    "圆周角",
    "勾股定理",
    "学科工具",
    "课堂工具箱",
    "geogebra",
    "ggb",
    "3d",
    "solid",
    "geometry",
    "math",
    "jh",
  ],
  createDefaultState: createDefaultGeometryBoardState,
  deserializeState: deserializeGeometryBoardState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/geometry-function-board/GeometryFunctionBoardPlugin"),
};

const CIRCUIT_LAB_PLUGIN: SubjectToolPlugin<CircuitLabToolState> = {
  id: "circuit-lab",
  name: "交直流电路与 RLC 仿真实验台",
  shortName: "交直流电路",
  description: "PhET 级交互式电路实验室，支持交直流切换、双通道示波器、RLC/RC 暂态、二极管整流与自由搭建电路。",
  subjects: ["physics"],
  roles: ["teacher", "student", "parent"],
  icon: Zap,
  keywords: [
    "电路",
    "电路仿真",
    "物理",
    "物理仿真",
    "仿真实验",
    "实验",
    "欧姆定律",
    "串联",
    "并联",
    "交流电",
    "示波器",
    "功率表",
    "RLC",
    "RC",
    "二极管",
    "自由搭电路",
    "学科工具",
    "课堂工具箱",
    "phet",
    "circuit",
    "oscilloscope",
    "diode",
    "ac",
    "dc",
    "physics",
    "dl",
  ],
  createDefaultState: () => createDefaultCircuitLabState("series"),
  deserializeState: deserializeCircuitLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/circuit-lab/CircuitLabPlugin"),
};

const PHYSICS_MECHANICS_LAB_PLUGIN: SubjectToolPlugin<PhysicsMechanicsLabState> = {
  id: "physics-mechanics-lab",
  name: "物理力学 7 大仿真实验台",
  shortName: "物理力学",
  description: "PhET 级 K12 力学交互仿真，覆盖斜面受力、单摆、抛体运动、碰撞动量守恒、简谐振动、万有引力与流体浮力。",
  subjects: ["physics"],
  roles: ["teacher", "student", "parent"],
  icon: Gauge,
  keywords: [
    "力学",
    "力学仿真",
    "物理",
    "物理仿真",
    "仿真实验",
    "斜面",
    "摩擦力",
    "单摆",
    "能量守恒",
    "抛体运动",
    "平抛",
    "斜抛",
    "碰撞",
    "动量守恒",
    "简谐振动",
    "弹簧振子",
    "万有引力",
    "天体轨道",
    "浮力",
    "流体",
    "学科工具",
    "课堂工具箱",
    "phet",
    "mechanics",
    "pendulum",
    "projectile",
    "collision",
    "gravity",
    "incline",
    "physics",
    "lx",
  ],
  createDefaultState: createDefaultPhysicsMechanicsLabState,
  deserializeState: deserializePhysicsMechanicsLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin"),
};

const PHYSICS_OPTICS_LAB_PLUGIN: SubjectToolPlugin<PhysicsOpticsLabState> = {
  id: "physics-optics-lab",
  name: "物理光波 5 大仿真实验台",
  shortName: "物理光波",
  description: "PhET 级几何与波动光学实验台，支持凸/凹透镜成像、斯涅尔折射全反射、双缝干涉衍射、波的叠加与多普勒效应。",
  subjects: ["physics"],
  roles: ["teacher", "student", "parent"],
  icon: Sparkles,
  keywords: [
    "光学",
    "光学仿真",
    "光波",
    "物理",
    "物理仿真",
    "仿真实验",
    "凸透镜",
    "凹透镜",
    "透镜成像",
    "折射",
    "反射",
    "全反射",
    "斯涅尔",
    "干涉",
    "衍射",
    "双缝干涉",
    "波的叠加",
    "多普勒",
    "光谱",
    "学科工具",
    "课堂工具箱",
    "phet",
    "optics",
    "lens",
    "refraction",
    "interference",
    "diffraction",
    "doppler",
    "snell",
    "physics",
    "gx",
  ],
  createDefaultState: createDefaultPhysicsOpticsLabState,
  deserializeState: deserializePhysicsOpticsLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/physics-optics-lab/PhysicsOpticsLabPlugin"),
};

const CHEMISTRY_SOLUTION_LAB_PLUGIN: SubjectToolPlugin<ChemistrySolutionLabState> = {
  id: "chemistry-solution-lab",
  name: "化学 5 大仿真实验台",
  shortName: "化学实验",
  description: "PhET 级化学交互实验台，涵盖酸碱 pH 滴定、溶液浓度溶解度、化学方程式配平计量、VSEPR 3D 分子构型与平衡电化学。",
  subjects: ["chemistry"],
  roles: ["teacher", "student", "parent"],
  icon: FlaskConical,
  keywords: [
    "化学",
    "化学仿真",
    "仿真实验",
    "酸碱",
    "酸碱滴定",
    "滴定",
    "pH",
    "指示剂",
    "酚酞",
    "石蕊",
    "溶液",
    "浓度",
    "溶解度",
    "过饱和",
    "化学配平",
    "配平",
    "方程式配平",
    "化学计量",
    "VSEPR",
    "分子构型",
    "极性",
    "化学平衡",
    "电化学",
    "原电池",
    "学科工具",
    "课堂工具箱",
    "phet",
    "titration",
    "solution",
    "solubility",
    "balancing",
    "stoichiometry",
    "vsepr",
    "equilibrium",
    "electrochemistry",
    "chemistry",
    "ry",
  ],
  createDefaultState: createDefaultChemistrySolutionLabState,
  deserializeState: deserializeChemistrySolutionLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/chemistry-solution-lab/ChemistrySolutionLabPlugin"),
};

const PHYSICS_EM_THERMO_LAB_PLUGIN: SubjectToolPlugin<PhysicsEmThermoLabState> = {
  id: "physics-em-thermo-lab",
  name: "物理电磁与热力学仿真实验台",
  shortName: "电磁热力学",
  description: "PhET 级电磁与热学交互仿真，涵盖静电场/磁场线、法拉第电磁感应与楞次定律、带电粒子洛伦兹力偏转及理想气体分子运动论。",
  subjects: ["physics"],
  roles: ["teacher", "student", "parent"],
  icon: Magnet,
  keywords: [
    "电磁",
    "电磁学",
    "静电场",
    "电场线",
    "磁场",
    "法拉第",
    "电磁感应",
    "楞次定律",
    "洛伦兹力",
    "质谱仪",
    "热力学",
    "理想气体",
    "麦克斯韦",
    "物理",
    "物理仿真",
    "仿真实验",
    "学科工具",
    "课堂工具箱",
    "phet",
    "faraday",
    "lorentz",
    "gas",
    "physics",
    "dc",
  ],
  createDefaultState: createDefaultPhysicsEmThermoLabState,
  deserializeState: deserializePhysicsEmThermoLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/physics-em-thermo-lab/PhysicsEmThermoLabPlugin"),
};

const BIOLOGY_LAB_PLUGIN: SubjectToolPlugin<BiologyLabState> = {
  id: "biology-lab",
  name: "生物全系互动实验台",
  shortName: "生物实验",
  description: "K12 生物交互实验室，内置虚拟光学显微镜与质壁分离、孟德尔遗传庞氏方格、DNA 复制转录翻译密码子及酶促/光合呼吸曲线。",
  subjects: ["biology"],
  roles: ["teacher", "student", "parent"],
  icon: Dna,
  keywords: [
    "生物",
    "生物实验",
    "显微镜",
    "细胞",
    "细胞器",
    "质壁分离",
    "孟德尔",
    "遗传",
    "庞氏方格",
    "血型",
    "DNA",
    "RNA",
    "转录",
    "翻译",
    "密码子",
    "点突变",
    "酶",
    "光合作用",
    "呼吸作用",
    "学科工具",
    "课堂工具箱",
    "biology",
    "microscope",
    "punnett",
    "codon",
    "enzyme",
    "sw",
  ],
  createDefaultState: createDefaultBiologyLabState,
  deserializeState: deserializeBiologyLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/biology-lab/BiologyLabPlugin"),
};

const GEOGRAPHY_ASTRONOMY_LAB_PLUGIN: SubjectToolPlugin<GeographyAstronomyLabState> = {
  id: "geography-astronomy-lab",
  name: "地理与天文互动实验台",
  shortName: "地理天文",
  description: "K12 地理天文交互实验室，内置地球公转与太阳高度角、等高线地形剖面图生成、三圈环流/洋流/板块构造及全球 24 时区日界线换算。",
  subjects: ["geography"],
  roles: ["teacher", "student", "parent"],
  icon: Globe,
  keywords: [
    "地理",
    "天文",
    "地球公转",
    "自转",
    "太阳高度角",
    "晨昏线",
    "二分二至",
    "等高线",
    "地形剖面图",
    "三圈环流",
    "气压带",
    "风带",
    "洋流",
    "板块构造",
    "时区",
    "地方时",
    "日界线",
    "学科工具",
    "课堂工具箱",
    "geography",
    "astronomy",
    "contour",
    "timezone",
    "dl",
  ],
  createDefaultState: createDefaultGeographyAstronomyLabState,
  deserializeState: deserializeGeographyAstronomyLabState,
  serializeState: serializeToolStateSafe,
  lazyLoader: () => import("./plugins/geography-astronomy-lab/GeographyAstronomyLabPlugin"),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pluginRegistry = new Map<SubjectToolId, SubjectToolPlugin<any>>([
  [PERIODIC_TABLE_PLUGIN.id, PERIODIC_TABLE_PLUGIN],
  [FUNCTION_GRAPHER_PLUGIN.id, FUNCTION_GRAPHER_PLUGIN],
  [GEOMETRY_BOARD_PLUGIN.id, GEOMETRY_BOARD_PLUGIN],
  [CIRCUIT_LAB_PLUGIN.id, CIRCUIT_LAB_PLUGIN],
  [PHYSICS_MECHANICS_LAB_PLUGIN.id, PHYSICS_MECHANICS_LAB_PLUGIN],
  [PHYSICS_OPTICS_LAB_PLUGIN.id, PHYSICS_OPTICS_LAB_PLUGIN],
  [CHEMISTRY_SOLUTION_LAB_PLUGIN.id, CHEMISTRY_SOLUTION_LAB_PLUGIN],
  [PHYSICS_EM_THERMO_LAB_PLUGIN.id, PHYSICS_EM_THERMO_LAB_PLUGIN],
  [BIOLOGY_LAB_PLUGIN.id, BIOLOGY_LAB_PLUGIN],
  [GEOGRAPHY_ASTRONOMY_LAB_PLUGIN.id, GEOGRAPHY_ASTRONOMY_LAB_PLUGIN],
]);

export const BUILTIN_SUBJECT_TOOL_IDS: readonly BuiltinSubjectToolId[] = [
  "periodic-table",
  "math-function-grapher",
  "geometry-function-board",
  "circuit-lab",
  "physics-mechanics-lab",
  "physics-optics-lab",
  "chemistry-solution-lab",
  "physics-em-thermo-lab",
  "biology-lab",
  "geography-astronomy-lab",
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
 * 按 ID 获取插件定义（自动兼容 function-grapher 等简写别名）。
 */
export function getSubjectToolPlugin(id: SubjectToolId): SubjectToolPlugin | undefined {
  const canonicalId = resolveCanonicalSubjectToolId(id);
  return pluginRegistry.get(canonicalId);
}

/**
 * 按学科筛选标签过滤教具列表（"all" 返回全部，其余返回匹配对应学科的教具）。
 */
export function filterSubjectToolPluginsByTag(
  plugins: readonly SubjectToolPlugin[],
  filterKey: SubjectFilterKey,
): SubjectToolPlugin[] {
  if (filterKey === "all") return [...plugins];
  return plugins.filter((plugin) => plugin.subjects.includes(filterKey));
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
