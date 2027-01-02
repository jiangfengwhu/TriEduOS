import type { ComponentType } from "react";

/**
 * 内置学科教具插件 ID（支持后续通过注册表扩展自定义 ID）。
 */
export type BuiltinSubjectToolId =
  | "periodic-table"
  | "math-function-grapher"
  | "geometry-function-board"
  | "circuit-lab"
  | "physics-mechanics-lab"
  | "physics-optics-lab"
  | "chemistry-solution-lab"
  | "physics-em-thermo-lab"
  | "biology-lab"
  | "geography-astronomy-lab";

export type SubjectToolId = BuiltinSubjectToolId | (string & {});

/**
 * 规范化后的学科标签。
 */
export type SubjectTag =
  | "chemistry"
  | "math"
  | "physics"
  | "biology"
  | "geography"
  | "general";

/**
 * 适用角色标识。
 */
export type SubjectToolRole = "teacher" | "student" | "parent";

/**
 * 教具渲染交互模式：
 * - interactive：完整可交互模式（教师演示、学生作答探究）
 * - readonly：只读查看模式（学生已提交作业、历史归档回看）
 * - embedded：嵌入活页/卡片的紧凑交互模式（备课内联编辑预览、AI 卡片）
 */
export type SubjectToolMode = "interactive" | "readonly" | "embedded";

export type SubjectToolTheme = "light" | "dark";

/**
 * 在工作台打开教具时的统一回调载荷（预留给第二阶段 AI 卡片一键跳转工作台）。
 */
export interface SubjectToolOpenInWorkbenchPayload<TState = unknown> {
  toolId: SubjectToolId;
  state: TState;
  subject?: string;
}

/**
 * 宿主组件向每个学科教具插件统一注入的上下文与回调协议。
 */
export interface SubjectToolContextProps<TState = unknown> {
  /** 当前主题（日间哑光纸 / 暗黑暖炭） */
  theme: SubjectToolTheme;
  /** 当前业务上下文学科（如「数学」「化学」「物理」） */
  subject?: string;
  /** 交互模式边界 */
  mode: SubjectToolMode;
  /** 初始状态（支持外部传入局部或序列化 JSON 对象，由插件基座容错反序列化） */
  initialState?: Partial<TState> | Record<string, unknown> | null;
  /** 状态变更回调（供活页块保存或工作台同步使用） */
  onStateChange?: (nextState: TState) => void;
  /** 预留给第二阶段 AI 卡片一键在工作台全屏/抽屉打开的回调 */
  onOpenInWorkbench?: (payload: SubjectToolOpenInWorkbenchPayload<TState>) => void;
}

/**
 * 学科教具插件统一元数据与加载协议。
 */
export interface SubjectToolPlugin<TState = unknown> {
  id: SubjectToolId;
  name: string;
  /** 工作台顶部切换栏展示的简洁短标题（避免过长或截断） */
  shortName?: string;
  description: string;
  subjects: readonly SubjectTag[];
  roles: readonly SubjectToolRole[];
  icon: ComponentType<{ className?: string }>;
  /** 用于 `/` 斜杠指令与工具箱搜索的关键词列表 */
  keywords: readonly string[];
  /** 插件默认状态工厂（返回全新副本，避免引用共享） */
  createDefaultState: () => TState;
  /** 容错反序列化校验函数 */
  deserializeState: (raw: unknown) => TState;
  /** JSON 序列化函数 */
  serializeState: (state: TState) => string;
  /** 严格按需动态加载（React.lazy / dynamic import） */
  lazyLoader: () => Promise<{ default: ComponentType<SubjectToolContextProps<TState>> }>;
}

/* ==========================================================================
 * 首批三大内置插件状态协议
 * ========================================================================== */

export type ElementCategoryKey =
  | "all"
  | "alkali-metal"
  | "alkaline-earth"
  | "transition-metal"
  | "post-transition"
  | "metalloid"
  | "nonmetal"
  | "halogen"
  | "noble-gas"
  | "lanthanide"
  | "actinide";

export type ElementPhaseFilter = "all" | "solid" | "liquid" | "gas";

export interface PeriodicTableToolState {
  /** 高亮展示的元素符号列表（如 ["Na", "Cl"]） */
  highlightedElements: string[];
  /** 当前选中的元素符号（如 "Fe"），null 表示未选中 */
  selectedElement: string | null;
  /** 当前分类筛选 */
  categoryFilter: ElementCategoryKey;
  /** 搜索关键词 */
  searchQuery: string;
  /** 常温状态筛选 */
  phaseFilter?: ElementPhaseFilter;
  /** 周期筛选（1-7，null 表示全部） */
  periodFilter?: number | null;
  /** 族筛选（1-18，null 表示全部） */
  groupFilter?: number | null;
  /** 摩尔质量化学式输入框 */
  formulaInput?: string;
}

export type GraphCoordinateMode = "cartesian" | "polar" | "parametric";

export type GraphCurveColor = "ink-you" | "marker" | "green" | "red" | "purple" | "teal";

export interface GraphCurveItem {
  id: string;
  /** 直角坐标 f(x)、极坐标 r(theta) 或参数方程 x(t) */
  expression: string;
  /** 参数方程 y(t) */
  expressionY?: string;
  color: GraphCurveColor;
  visible: boolean;
  label?: string;
  /** 是否叠加显示一阶导数曲线 f'(x) */
  showDerivative?: boolean;
  /** 参数/极角下界 */
  tMin?: number;
  /** 参数/极角上界 */
  tMax?: number;
}

export interface GraphIntegralConfig {
  enabled: boolean;
  curveId: string;
  x1: number;
  x2: number;
}

export interface SciCalcHistoryItem {
  expression: string;
  result: string;
}

export interface FunctionGrapherToolState {
  coordinateMode: GraphCoordinateMode;
  viewport: BoardViewport;
  curves: GraphCurveItem[];
  parameters: ParameterSliderItem[];
  showKeyPoints: boolean;
  integral: GraphIntegralConfig;
  angleMode: "rad" | "deg";
  calcHistory: SciCalcHistoryItem[];
}

export interface FunctionCurveItem {
  id: string;
  /** 数学表达式（如 "a*x^2 + b*x + c"） */
  expression: string;
  /** 语义墨色标识 */
  color: "ink-you" | "marker" | "green" | "red";
  visible: boolean;
  label?: string;
}

export interface ParameterSliderItem {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
}

export type GeometryShapeItem =
  | {
      id: string;
      type: "point";
      x: number;
      y: number;
      label: string;
    }
  | {
      id: string;
      type: "segment";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      label?: string;
      showLength?: boolean;
    }
  | {
      id: string;
      type: "circle";
      cx: number;
      cy: number;
      r: number;
      label?: string;
    }
  | {
      id: string;
      type: "polygon";
      points: Array<{ x: number; y: number; label?: string }>;
      label?: string;
      showLengths?: boolean;
    };

export interface BoardViewport {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export type GeometryPresetId =
  | "quadratic"
  | "linear"
  | "trigonometric"
  | "pythagorean"
  | "inscribed-angle"
  | "circumcircle"
  | "incircle";

export interface GeometryFunctionBoardState {
  presetId: GeometryPresetId | "custom";
  viewport: BoardViewport;
  functions: FunctionCurveItem[];
  parameters: ParameterSliderItem[];
  shapes: GeometryShapeItem[];
  /** 动态几何尺规作图场景（对象依赖图、变换与度量） */
  dynamicScene?: Record<string, unknown>;
}

export type CircuitPresetId = "series" | "parallel" | "ohms-law" | "mixed";

export interface CircuitComponentConfig {
  id: string;
  kind: "resistor" | "bulb";
  label: string;
  /** 电阻值（欧姆 Ω），允许调至 0 用于演示短路保护告警 */
  resistanceOhm: number;
  /** 小灯泡额定功率参考值（瓦 W） */
  ratedPowerW?: number;
}

export type CircuitSourceMode = "dc" | "ac";

export interface CircuitLabToolState {
  presetId: CircuitPresetId;
  /** 电源模式：dc 直流 / ac 交流正弦波（默认 dc） */
  sourceMode?: CircuitSourceMode;
  /** 交流电频率（Hz，默认 50 Hz） */
  acFrequencyHz?: number;
  /** 电源电动势 / 交流有效值 U_rms（伏特 V） */
  voltageV: number;
  /** 主开关闭合状态 */
  mainSwitchClosed: boolean;
  /** 支路开关闭合状态（并联与混联场景生效） */
  branchSwitchClosed: boolean;
  /** 元件参数配置列表 */
  components: CircuitComponentConfig[];
}

export type MechanicsExperimentTab = "incline" | "pendulum" | "projectile";

export interface PhysicsMechanicsLabState {
  activeTab: MechanicsExperimentTab;
  incline: {
    angleDeg: number;
    massKg: number;
    frictionCoeff: number;
    gravity: number;
  };
  pendulum: {
    lengthM: number;
    massKg: number;
    initialAngleDeg: number;
    damping: number;
    gravity: number;
  };
  projectile: {
    v0: number;
    angleDeg: number;
    h0: number;
    gravity: number;
    airDragEnabled: boolean;
  };
}

export type OpticsExperimentTab = "lens" | "refraction";
export type LensType = "convex" | "concave";

export interface PhysicsOpticsLabState {
  activeTab: OpticsExperimentTab;
  lens: {
    lensType: LensType;
    objectDistanceCm: number;
    focalLengthCm: number;
    objectHeightCm: number;
  };
  refraction: {
    incidentAngleDeg: number;
    n1: number;
    n2: number;
  };
}

export type ChemistrySolutionTab = "titration" | "solubility";
export type TitrationAnalyteId = "hcl" | "ch3cooh" | "naoh" | "lemon" | "water" | "soap";
export type TitrationTitrantId = "naoh" | "hcl";
export type IndicatorId = "phenolphthalein" | "litmus" | "methyl-orange" | "universal-paper";
export type SoluteId = "nacl" | "cuso4" | "kmno4" | "k2cr2o7" | "glucose";

export interface ChemistrySolutionLabState {
  activeTab: ChemistrySolutionTab;
  titration: {
    analyteId: TitrationAnalyteId;
    titrantId: TitrationTitrantId;
    analyteConcM: number;
    analyteVolMl: number;
    titrantConcM: number;
    titrantVolMl: number;
    addedWaterMl: number;
    indicatorId: IndicatorId;
  };
  solubility: {
    soluteId: SoluteId;
    soluteMoles: number;
    solventVolL: number;
  };
}

export type EmThermoExperimentTab = "fields" | "faraday" | "lorentz" | "gas";
export type EmFieldSubMode = "electric" | "magnet";
export type MagnetSourceType = "bar" | "solenoid";
export type LorentzFieldMode = "magnetic" | "electric" | "velocity-selector";
export type LorentzParticlePreset = "electron" | "proton" | "alpha" | "custom";
export type GasProcessType = "isochoric" | "isobaric" | "isothermal" | "adiabatic";

export interface PointChargeItem {
  id: string;
  x: number;
  y: number;
  /** 电荷量（微库 μC，可正可负） */
  qUc: number;
}

export interface PhysicsEmThermoLabState {
  activeTab: EmThermoExperimentTab;
  fields: {
    subMode: EmFieldSubMode;
    magnetSource: MagnetSourceType;
    magnetFlipped: boolean;
    charges: PointChargeItem[];
    probeX: number;
    probeY: number;
    compassX: number;
    compassY: number;
    showFieldLines: boolean;
    showEquipotentials: boolean;
    showVectors: boolean;
  };
  faraday: {
    coilTurns: number;
    fieldStrengthT: number;
    magnetX: number;
    magnetFlipped: boolean;
    autoOscillate: boolean;
  };
  lorentz: {
    fieldMode: LorentzFieldMode;
    particlePreset: LorentzParticlePreset;
    chargeE: number;
    massU: number;
    v0Kms: number;
    magneticB_mT: number;
    electricE_kVm: number;
  };
  gas: {
    processType: GasProcessType;
    moles: number;
    temperatureK: number;
    volumeL: number;
  };
}

export type BiologyExperimentTab = "microscope" | "genetics" | "dna" | "enzyme-photo";
export type MicroscopeSpecimenId = "animal" | "plant" | "bacteria" | "onion-plasmolysis";
export type MicroscopeObjectiveMag = 4 | 10 | 40 | 100;
export type SolutionTonicity = "hypertonic" | "isotonic" | "hypotonic";
export type GeneticsCrossMode = "monohybrid" | "abo" | "dihybrid";
export type DnaMutationKind = "none" | "substitution" | "insertion" | "deletion";
export type DnaBase = "A" | "T" | "C" | "G";
export type EnzymePhotoSubMode = "enzyme" | "photosynthesis";
export type EnzymeInhibitorType = "none" | "competitive" | "noncompetitive";

export interface BiologyLabState {
  activeTab: BiologyExperimentTab;
  microscope: {
    specimenId: MicroscopeSpecimenId;
    objectiveMag: MicroscopeObjectiveMag;
    coarseFocus: number;
    fineFocus: number;
    apertureBrightness: number;
    solutionTonicity: SolutionTonicity;
    selectedOrganelleId: string | null;
  };
  genetics: {
    mode: GeneticsCrossMode;
    parent1Genotype: string;
    parent2Genotype: string;
  };
  dna: {
    templateStrand: string;
    mutationKind: DnaMutationKind;
    mutationIndex: number;
    mutationBase: DnaBase;
  };
  enzymePhoto: {
    subMode: EnzymePhotoSubMode;
    temperatureC: number;
    pH: number;
    substrateConc: number;
    inhibitor: EnzymeInhibitorType;
    lightIntensity: number;
    co2ConcPpm: number;
    photoTempC: number;
  };
}

export type GeoAstronomyExperimentTab = "earth-orbit" | "contour" | "circulation" | "timezone";
export type ContourTerrainId = "peak" | "basin" | "ridge" | "valley" | "saddle" | "cliff";
export type CirculationLayerMode = "wind-belts" | "ocean-currents" | "plate-tectonics";

export interface GeographyAstronomyLabState {
  activeTab: GeoAstronomyExperimentTab;
  earthOrbit: {
    dayOfYear: number;
    obliquityDeg: number;
    observerLatDeg: number;
  };
  contour: {
    terrainId: ContourTerrainId;
    pointAX: number;
    pointAY: number;
    pointBX: number;
    pointBY: number;
  };
  circulation: {
    layerMode: CirculationLayerMode;
    seasonMonth: number;
    selectedFeatureId: string | null;
  };
  timezone: {
    baseCityId: string;
    baseHour: number;
    baseMinute: number;
    baseDateStr: string;
    destCityId: string;
    flightHours: number;
  };
}

export interface SubjectToolStateMap {
  "periodic-table": PeriodicTableToolState;
  "math-function-grapher": FunctionGrapherToolState;
  "geometry-function-board": GeometryFunctionBoardState;
  "circuit-lab": CircuitLabToolState;
  "physics-mechanics-lab": PhysicsMechanicsLabState;
  "physics-optics-lab": PhysicsOpticsLabState;
  "chemistry-solution-lab": ChemistrySolutionLabState;
  "physics-em-thermo-lab": PhysicsEmThermoLabState;
  "biology-lab": BiologyLabState;
  "geography-astronomy-lab": GeographyAstronomyLabState;
}
