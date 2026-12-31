import type {
  BoardViewport,
  CircuitComponentConfig,
  CircuitLabToolState,
  CircuitPresetId,
  ElementCategoryKey,
  ElementPhaseFilter,
  FunctionCurveItem,
  FunctionGrapherToolState,
  GeometryFunctionBoardState,
  GeometryPresetId,
  GeometryShapeItem,
  GraphCoordinateMode,
  GraphCurveColor,
  GraphCurveItem,
  ParameterSliderItem,
  PeriodicTableToolState,
  SciCalcHistoryItem,
} from "./types";

const VALID_ELEMENT_CATEGORIES: ReadonlySet<ElementCategoryKey> = new Set([
  "all",
  "alkali-metal",
  "alkaline-earth",
  "transition-metal",
  "post-transition",
  "metalloid",
  "nonmetal",
  "halogen",
  "noble-gas",
  "lanthanide",
  "actinide",
]);

const VALID_CURVE_COLORS: ReadonlySet<FunctionCurveItem["color"]> = new Set([
  "ink-you",
  "marker",
  "green",
  "red",
]);

const VALID_ELEMENT_PHASES: ReadonlySet<ElementPhaseFilter> = new Set([
  "all",
  "solid",
  "liquid",
  "gas",
]);

const VALID_GRAPH_MODES: ReadonlySet<GraphCoordinateMode> = new Set([
  "cartesian",
  "polar",
  "parametric",
]);

const VALID_GRAPH_COLORS: ReadonlySet<GraphCurveColor> = new Set([
  "ink-you",
  "marker",
  "green",
  "red",
  "purple",
  "teal",
]);

const VALID_GEOMETRY_PRESETS: ReadonlySet<GeometryPresetId | "custom"> = new Set([
  "quadratic",
  "linear",
  "trigonometric",
  "pythagorean",
  "inscribed-angle",
  "circumcircle",
  "incircle",
  "custom",
]);

const VALID_CIRCUIT_PRESETS: ReadonlySet<CircuitPresetId> = new Set([
  "series",
  "parallel",
  "ohms-law",
  "mixed",
]);

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  const num = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeElementToken(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 118) {
    return String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 12) return null;
    return trimmed;
  }
  return null;
}

/* ==========================================================================
 * 1. 元素周期表状态工厂与容错反序列化
 * ========================================================================== */

export function createDefaultPeriodicTableState(): PeriodicTableToolState {
  return {
    highlightedElements: ["H", "O", "Na", "Cl"],
    selectedElement: "Na",
    categoryFilter: "all",
    searchQuery: "",
  };
}

export function deserializePeriodicTableState(raw: unknown): PeriodicTableToolState {
  const defaults = createDefaultPeriodicTableState();
  const obj = asRecord(raw);
  if (!obj) return defaults;

  let highlightedElements = defaults.highlightedElements;
  if (Array.isArray(obj.highlightedElements)) {
    const cleaned: string[] = [];
    for (const item of obj.highlightedElements) {
      const token = normalizeElementToken(item);
      if (token && !cleaned.includes(token)) {
        cleaned.push(token);
      }
    }
    highlightedElements = cleaned;
  }

  let selectedElement: string | null = defaults.selectedElement;
  if (obj.selectedElement === null) {
    selectedElement = null;
  } else if (obj.selectedElement !== undefined) {
    selectedElement = normalizeElementToken(obj.selectedElement) ?? defaults.selectedElement;
  }

  const categoryFilter =
    typeof obj.categoryFilter === "string" &&
    VALID_ELEMENT_CATEGORIES.has(obj.categoryFilter as ElementCategoryKey)
      ? (obj.categoryFilter as ElementCategoryKey)
      : defaults.categoryFilter;

  const searchQuery =
    typeof obj.searchQuery === "string" ? obj.searchQuery.slice(0, 40) : defaults.searchQuery;

  const phaseFilter =
    typeof obj.phaseFilter === "string" &&
    VALID_ELEMENT_PHASES.has(obj.phaseFilter as ElementPhaseFilter)
      ? (obj.phaseFilter as ElementPhaseFilter)
      : undefined;

  const periodFilter =
    typeof obj.periodFilter === "number" &&
    Number.isInteger(obj.periodFilter) &&
    obj.periodFilter >= 1 &&
    obj.periodFilter <= 7
      ? obj.periodFilter
      : obj.periodFilter === null
        ? null
        : undefined;

  const groupFilter =
    typeof obj.groupFilter === "number" &&
    Number.isInteger(obj.groupFilter) &&
    obj.groupFilter >= 1 &&
    obj.groupFilter <= 18
      ? obj.groupFilter
      : obj.groupFilter === null
        ? null
        : undefined;

  const formulaInput =
    typeof obj.formulaInput === "string" ? obj.formulaInput.slice(0, 80) : undefined;

  return {
    highlightedElements,
    selectedElement,
    categoryFilter,
    searchQuery,
    ...(phaseFilter !== undefined ? { phaseFilter } : {}),
    ...(periodFilter !== undefined ? { periodFilter } : {}),
    ...(groupFilter !== undefined ? { groupFilter } : {}),
    ...(formulaInput !== undefined ? { formulaInput } : {}),
  };
}

/* ==========================================================================
 * 1.5 函数绘图与科学计算器状态工厂与容错反序列化
 * ========================================================================== */

export function createDefaultFunctionGrapherState(): FunctionGrapherToolState {
  return {
    coordinateMode: "cartesian",
    viewport: { xMin: -8, xMax: 8, yMin: -5, yMax: 7 },
    curves: [
      {
        id: "curve-1",
        expression: "a*x^2 + b*x + c",
        color: "ink-you",
        visible: true,
        label: "f(x)",
        showDerivative: false,
      },
      {
        id: "curve-2",
        expression: "2*sin(x)",
        color: "marker",
        visible: true,
        label: "g(x)",
        showDerivative: false,
      },
    ],
    parameters: [
      { name: "a", value: 0.5, min: -4, max: 4, step: 0.1 },
      { name: "b", value: -1, min: -6, max: 6, step: 0.2 },
      { name: "c", value: -1.5, min: -6, max: 6, step: 0.2 },
    ],
    showKeyPoints: true,
    integral: {
      enabled: false,
      curveId: "curve-1",
      x1: -2,
      x2: 2,
    },
    angleMode: "rad",
    calcHistory: [],
  };
}

export function deserializeFunctionGrapherState(raw: unknown): FunctionGrapherToolState {
  const defaults = createDefaultFunctionGrapherState();
  const obj = asRecord(raw);
  if (!obj) return defaults;

  const coordinateMode =
    typeof obj.coordinateMode === "string" &&
    VALID_GRAPH_MODES.has(obj.coordinateMode as GraphCoordinateMode)
      ? (obj.coordinateMode as GraphCoordinateMode)
      : defaults.coordinateMode;

  const viewport = sanitizeViewport(obj.viewport, defaults.viewport);

  let curves = defaults.curves;
  if (Array.isArray(obj.curves)) {
    const parsed: GraphCurveItem[] = [];
    obj.curves.slice(0, 10).forEach((item, idx) => {
      const rec = asRecord(item);
      if (!rec || typeof rec.expression !== "string") return;
      const expression = rec.expression.trim().slice(0, 140);
      if (!expression) return;
      parsed.push({
        id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `curve-${idx + 1}`,
        expression,
        expressionY:
          typeof rec.expressionY === "string" ? rec.expressionY.trim().slice(0, 140) : undefined,
        color:
          typeof rec.color === "string" && VALID_GRAPH_COLORS.has(rec.color as GraphCurveColor)
            ? (rec.color as GraphCurveColor)
            : "ink-you",
        visible: rec.visible !== false,
        label: typeof rec.label === "string" ? rec.label.slice(0, 24) : undefined,
        showDerivative: rec.showDerivative === true,
        tMin: rec.tMin !== undefined ? clampNumber(rec.tMin, 0, -100, 100) : undefined,
        tMax: rec.tMax !== undefined ? clampNumber(rec.tMax, 2 * Math.PI, -100, 100) : undefined,
      });
    });
    if (parsed.length > 0) curves = parsed;
  }

  let parameters = defaults.parameters;
  if (Array.isArray(obj.parameters)) {
    const parsedParams: ParameterSliderItem[] = [];
    obj.parameters.slice(0, 8).forEach((item) => {
      const rec = asRecord(item);
      if (!rec || typeof rec.name !== "string") return;
      const name = rec.name.trim();
      if (!/^[a-zA-Z]$/.test(name) || name === "x" || name === "t" || name === "e") return;
      const min = clampNumber(rec.min, -10, -100, 99);
      const max = clampNumber(rec.max, 10, min + 0.5, 100);
      const step = clampNumber(rec.step, 0.2, 0.01, Math.max(0.1, (max - min) / 2));
      const value = clampNumber(rec.value, 1, min, max);
      parsedParams.push({ name, value, min, max, step });
    });
    parameters = parsedParams;
  }

  const showKeyPoints = typeof obj.showKeyPoints === "boolean" ? obj.showKeyPoints : defaults.showKeyPoints;

  const integralRec = asRecord(obj.integral);
  const integral = integralRec
    ? {
        enabled: integralRec.enabled === true,
        curveId:
          typeof integralRec.curveId === "string" && integralRec.curveId.trim()
            ? integralRec.curveId.trim()
            : curves[0]?.id ?? "curve-1",
        x1: clampNumber(integralRec.x1, -2, -200, 200),
        x2: clampNumber(integralRec.x2, 2, -200, 200),
      }
    : defaults.integral;

  const angleMode: "rad" | "deg" = obj.angleMode === "deg" ? "deg" : "rad";

  const calcHistory: SciCalcHistoryItem[] = [];
  if (Array.isArray(obj.calcHistory)) {
    obj.calcHistory.slice(0, 20).forEach((item) => {
      const rec = asRecord(item);
      if (rec && typeof rec.expression === "string" && typeof rec.result === "string") {
        calcHistory.push({
          expression: rec.expression.slice(0, 120),
          result: rec.result.slice(0, 48),
        });
      }
    });
  }

  return {
    coordinateMode,
    viewport,
    curves,
    parameters,
    showKeyPoints,
    integral,
    angleMode,
    calcHistory,
  };
}

/* ==========================================================================
 * 2. 几何与函数画板状态工厂与容错反序列化
 * ========================================================================== */

export function createDefaultGeometryBoardState(): GeometryFunctionBoardState {
  return {
    presetId: "quadratic",
    viewport: { xMin: -8, xMax: 8, yMin: -6, yMax: 8 },
    functions: [
      {
        id: "fn-1",
        expression: "a*x^2 + b*x + c",
        color: "ink-you",
        visible: true,
        label: "二次函数 f(x)",
      },
    ],
    parameters: [
      { name: "a", value: 1, min: -4, max: 4, step: 0.25 },
      { name: "b", value: -2, min: -6, max: 6, step: 0.5 },
      { name: "c", value: -1, min: -6, max: 6, step: 0.5 },
    ],
    shapes: [
      { id: "pt-vertex", type: "point", x: 1, y: -2, label: "顶点 V" },
    ],
  };
}

function sanitizeViewport(raw: unknown, fallback: BoardViewport): BoardViewport {
  const obj = asRecord(raw);
  if (!obj) return { ...fallback };
  const xMin = clampNumber(obj.xMin, fallback.xMin, -200, 199);
  const xMax = clampNumber(obj.xMax, fallback.xMax, xMin + 0.5, 200);
  const yMin = clampNumber(obj.yMin, fallback.yMin, -200, 199);
  const yMax = clampNumber(obj.yMax, fallback.yMax, yMin + 0.5, 200);
  return { xMin, xMax, yMin, yMax };
}

function sanitizeShape(raw: unknown, idx: number): GeometryShapeItem | null {
  const obj = asRecord(raw);
  if (!obj || typeof obj.type !== "string") return null;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `shape-${idx + 1}`;

  if (obj.type === "point") {
    return {
      id,
      type: "point",
      x: clampNumber(obj.x, 0, -200, 200),
      y: clampNumber(obj.y, 0, -200, 200),
      label: typeof obj.label === "string" ? obj.label.slice(0, 24) : `P${idx + 1}`,
    };
  }
  if (obj.type === "segment") {
    return {
      id,
      type: "segment",
      x1: clampNumber(obj.x1, 0, -200, 200),
      y1: clampNumber(obj.y1, 0, -200, 200),
      x2: clampNumber(obj.x2, 3, -200, 200),
      y2: clampNumber(obj.y2, 4, -200, 200),
      label: typeof obj.label === "string" ? obj.label.slice(0, 24) : undefined,
      showLength: obj.showLength !== false,
    };
  }
  if (obj.type === "circle") {
    return {
      id,
      type: "circle",
      cx: clampNumber(obj.cx, 0, -200, 200),
      cy: clampNumber(obj.cy, 0, -200, 200),
      r: clampNumber(obj.r, 3, 0.2, 100),
      label: typeof obj.label === "string" ? obj.label.slice(0, 24) : undefined,
    };
  }
  if (obj.type === "polygon" && Array.isArray(obj.points)) {
    const pts: Array<{ x: number; y: number; label?: string }> = [];
    for (const p of obj.points) {
      const pr = asRecord(p);
      if (!pr) continue;
      pts.push({
        x: clampNumber(pr.x, 0, -200, 200),
        y: clampNumber(pr.y, 0, -200, 200),
        label: typeof pr.label === "string" ? pr.label.slice(0, 12) : undefined,
      });
    }
    if (pts.length >= 3) {
      return {
        id,
        type: "polygon",
        points: pts.slice(0, 12),
        label: typeof obj.label === "string" ? obj.label.slice(0, 24) : undefined,
        showLengths: obj.showLengths !== false,
      };
    }
  }
  return null;
}

export function deserializeGeometryBoardState(raw: unknown): GeometryFunctionBoardState {
  const defaults = createDefaultGeometryBoardState();
  const obj = asRecord(raw);
  if (!obj) return defaults;

  const presetId =
    typeof obj.presetId === "string" &&
    VALID_GEOMETRY_PRESETS.has(obj.presetId as GeometryPresetId | "custom")
      ? (obj.presetId as GeometryPresetId | "custom")
      : defaults.presetId;

  const viewport = sanitizeViewport(obj.viewport, defaults.viewport);

  let functions = defaults.functions;
  if (Array.isArray(obj.functions)) {
    const parsedFns: FunctionCurveItem[] = [];
    obj.functions.slice(0, 8).forEach((item, idx) => {
      const rec = asRecord(item);
      if (!rec || typeof rec.expression !== "string") return;
      const expr = rec.expression.trim().slice(0, 120);
      if (!expr) return;
      parsedFns.push({
        id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `fn-${idx + 1}`,
        expression: expr,
        color:
          typeof rec.color === "string" &&
          VALID_CURVE_COLORS.has(rec.color as FunctionCurveItem["color"])
            ? (rec.color as FunctionCurveItem["color"])
            : "ink-you",
        visible: rec.visible !== false,
        label: typeof rec.label === "string" ? rec.label.slice(0, 32) : undefined,
      });
    });
    functions = parsedFns;
  }

  let parameters = defaults.parameters;
  if (Array.isArray(obj.parameters)) {
    const parsedParams: ParameterSliderItem[] = [];
    obj.parameters.slice(0, 6).forEach((item) => {
      const rec = asRecord(item);
      if (!rec || typeof rec.name !== "string") return;
      const name = rec.name.trim();
      if (!/^[a-zA-Z]$/.test(name) || name === "x" || name === "e") return;
      const min = clampNumber(rec.min, -10, -100, 99);
      const max = clampNumber(rec.max, 10, min + 0.5, 100);
      const step = clampNumber(rec.step, 0.5, 0.05, Math.max(0.1, (max - min) / 2));
      const value = clampNumber(rec.value, 1, min, max);
      parsedParams.push({ name, value, min, max, step });
    });
    parameters = parsedParams;
  }

  let shapes = defaults.shapes;
  if (Array.isArray(obj.shapes)) {
    const parsedShapes: GeometryShapeItem[] = [];
    obj.shapes.slice(0, 16).forEach((item, idx) => {
      const s = sanitizeShape(item, idx);
      if (s) parsedShapes.push(s);
    });
    shapes = parsedShapes;
  }

  const dynamicScene = asRecord(obj.dynamicScene) ?? undefined;

  return {
    presetId,
    viewport,
    functions,
    parameters,
    shapes,
    ...(dynamicScene ? { dynamicScene } : {}),
  };
}

/* ==========================================================================
 * 3. 电路实验台状态工厂与容错反序列化
 * ========================================================================== */

export function createCircuitPresetComponents(presetId: CircuitPresetId): CircuitComponentConfig[] {
  switch (presetId) {
    case "parallel":
      return [
        { id: "r1", kind: "resistor", label: "支路1 电阻 R₁", resistanceOhm: 12 },
        { id: "l1", kind: "bulb", label: "支路2 小灯泡 L₁", resistanceOhm: 8, ratedPowerW: 6 },
      ];
    case "ohms-law":
      return [
        { id: "r1", kind: "resistor", label: "定值电阻 R₁", resistanceOhm: 10 },
        { id: "r2", kind: "resistor", label: "滑动变阻器 R₂", resistanceOhm: 5 },
      ];
    case "mixed":
      return [
        { id: "r1", kind: "resistor", label: "干路电阻 R₁", resistanceOhm: 6 },
        { id: "r2", kind: "resistor", label: "并联电阻 R₂", resistanceOhm: 12 },
        { id: "l1", kind: "bulb", label: "并联灯泡 L₁", resistanceOhm: 12, ratedPowerW: 4 },
      ];
    case "series":
    default:
      return [
        { id: "r1", kind: "resistor", label: "定值电阻 R₁", resistanceOhm: 6 },
        { id: "l1", kind: "bulb", label: "小灯泡 L₁", resistanceOhm: 6, ratedPowerW: 4 },
      ];
  }
}

export function createDefaultCircuitLabState(presetId: CircuitPresetId = "series"): CircuitLabToolState {
  return {
    presetId,
    voltageV: presetId === "ohms-law" ? 6 : 9,
    mainSwitchClosed: true,
    branchSwitchClosed: true,
    components: createCircuitPresetComponents(presetId),
  };
}

export function deserializeCircuitLabState(raw: unknown): CircuitLabToolState {
  const obj = asRecord(raw);
  if (!obj) return createDefaultCircuitLabState();

  const presetId: CircuitPresetId =
    typeof obj.presetId === "string" && VALID_CIRCUIT_PRESETS.has(obj.presetId as CircuitPresetId)
      ? (obj.presetId as CircuitPresetId)
      : "series";

  const defaults = createDefaultCircuitLabState(presetId);

  const voltageV = clampNumber(obj.voltageV, defaults.voltageV, 1.5, 24);
  const mainSwitchClosed =
    typeof obj.mainSwitchClosed === "boolean" ? obj.mainSwitchClosed : defaults.mainSwitchClosed;
  const branchSwitchClosed =
    typeof obj.branchSwitchClosed === "boolean"
      ? obj.branchSwitchClosed
      : defaults.branchSwitchClosed;

  let components = defaults.components;
  if (Array.isArray(obj.components) && obj.components.length > 0) {
    const byId = new Map<string, Record<string, unknown>>();
    for (const item of obj.components) {
      const rec = asRecord(item);
      if (rec && typeof rec.id === "string") {
        byId.set(rec.id, rec);
      }
    }
    components = defaults.components.map((def) => {
      const override = byId.get(def.id);
      if (!override) return def;
      return {
        ...def,
        resistanceOhm: clampNumber(override.resistanceOhm, def.resistanceOhm, 0, 100),
      };
    });
  }

  return {
    presetId,
    voltageV,
    mainSwitchClosed,
    branchSwitchClosed,
    components,
  };
}

export function serializeToolStateSafe<T>(state: T): string {
  return JSON.stringify(state);
}
