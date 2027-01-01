import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  Calculator,
  Eye,
  EyeOff,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  createDefaultFunctionGrapherState,
  deserializeFunctionGrapherState,
} from "../../state";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import { useSvgCanvasInteraction } from "../../useSvgCanvasInteraction";
import type {
  BoardViewport,
  FunctionGrapherToolState,
  GraphCoordinateMode,
  GraphCurveColor,
  GraphCurveItem,
  ParameterSliderItem,
  SubjectToolContextProps,
} from "../../types";
import {
  compileGraphExpression,
  evaluateScientificExpression,
  extractFreeParameters,
  findCurveIntersections,
  findFunctionRoots,
  findLocalExtrema,
  numericalDerivative,
  numericalIntegral,
  type FeaturePoint,
} from "./math-engine";

const SVG_WIDTH = 680;
const SVG_HEIGHT = 360;

const CURVE_COLOR_VARS: Record<GraphCurveColor, string> = {
  "ink-you": "var(--ll-ink-you, #2b5b84)",
  marker: "var(--ll-marker, #d96b38)",
  green: "var(--ll-green, #2f7d4d)",
  red: "var(--ll-red, #c94a3c)",
  purple: "#7c4dff",
  teal: "#0d8a8a",
};

const COLOR_ORDER: readonly GraphCurveColor[] = [
  "ink-you",
  "marker",
  "green",
  "red",
  "purple",
  "teal",
];

function formatCoord(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const clean = Math.abs(v) < 1e-6 ? 0 : v;
  const rounded = Math.round(clean * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function computeNiceStep(span: number): number {
  const rough = span / 8;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(rough, 1e-6))));
  const norm = rough / pow;
  if (norm < 1.5) return pow;
  if (norm < 3.5) return 2 * pow;
  if (norm < 7.5) return 5 * pow;
  return 10 * pow;
}

const SCI_KEYPAD_ROWS: readonly (readonly { label: string; token: string }[])[] = [
  [
    { label: "sin", token: "sin(" },
    { label: "cos", token: "cos(" },
    { label: "tan", token: "tan(" },
    { label: "π", token: "pi" },
    { label: "e", token: "e" },
  ],
  [
    { label: "asin", token: "asin(" },
    { label: "acos", token: "acos(" },
    { label: "atan", token: "atan(" },
    { label: "ln", token: "ln(" },
    { label: "log", token: "log(" },
  ],
  [
    { label: "√", token: "sqrt(" },
    { label: "x²", token: "^2" },
    { label: "x^y", token: "^" },
    { label: "n!", token: "!" },
    { label: "nCr", token: "nCr(" },
  ],
  [
    { label: "7", token: "7" },
    { label: "8", token: "8" },
    { label: "9", token: "9" },
    { label: "(", token: "(" },
    { label: ")", token: ")" },
  ],
  [
    { label: "4", token: "4" },
    { label: "5", token: "5" },
    { label: "6", token: "6" },
    { label: "×", token: "*" },
    { label: "÷", token: "/" },
  ],
  [
    { label: "1", token: "1" },
    { label: "2", token: "2" },
    { label: "3", token: "3" },
    { label: "+", token: "+" },
    { label: "-", token: "-" },
  ],
  [
    { label: "0", token: "0" },
    { label: ".", token: "." },
    { label: ",", token: "," },
    { label: "Ans", token: "ans" },
    { label: "exp", token: "exp(" },
  ],
];

export function FunctionGrapherPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<FunctionGrapherToolState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<FunctionGrapherToolState>(() =>
    deserializeFunctionGrapherState(initialState),
  );
  const [animatingParam, setAnimatingParam] = useState<string | null>(null);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [hoverMathPos, setHoverMathPos] = useState<{ x: number; y: number } | null>(null);
  const [showSciCalc, setShowSciCalc] = useState(true);
  const [calcInput, setCalcInput] = useState("sin(pi/6) + nCr(5,2)");
  const [calcError, setCalcError] = useState<string | null>(null);
  const [lastAns, setLastAns] = useState(0);
  const [dragOrigin, setDragOrigin] = useState<{
    clientX: number;
    clientY: number;
    viewport: BoardViewport;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const sciCalcRef = useRef<HTMLDivElement | null>(null);
  const animDirRef = useRef<number>(1);

  const updateState = useCallback(
    (updater: (prev: FunctionGrapherToolState) => FunctionGrapherToolState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  // 自动根据当前函数表达式同步自由参数滑块列表
  const detectedParamNames = useMemo(() => {
    const exprs: string[] = [];
    for (const c of state.curves) {
      exprs.push(c.expression);
      if (state.coordinateMode === "parametric" && c.expressionY) {
        exprs.push(c.expressionY);
      }
    }
    return extractFreeParameters(exprs, ["x", "t", "theta", "ans"]);
  }, [state.coordinateMode, state.curves]);

  const activeParameters: ParameterSliderItem[] = useMemo(() => {
    const byName = new Map(state.parameters.map((p) => [p.name, p]));
    return detectedParamNames.map(
      (name) =>
        byName.get(name) ?? {
          name,
          value: 1,
          min: -5,
          max: 5,
          step: 0.1,
        },
    );
  }, [detectedParamNames, state.parameters]);

  // 参数动画循环
  useEffect(() => {
    if (!animatingParam || isReadonly) return;
    const target = activeParameters.find((p) => p.name === animatingParam);
    if (!target) {
      setAnimatingParam(null);
      return;
    }
    let rafId = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      updateState((prev) => {
        const existing = prev.parameters.find((p) => p.name === animatingParam) ?? target;
        const speed = (existing.max - existing.min) * 0.28;
        let nextVal = existing.value + animDirRef.current * speed * dt;
        if (nextVal >= existing.max) {
          nextVal = existing.max;
          animDirRef.current = -1;
        } else if (nextVal <= existing.min) {
          nextVal = existing.min;
          animDirRef.current = 1;
        }
        const rounded = Number(nextVal.toFixed(2));
        const has = prev.parameters.some((p) => p.name === animatingParam);
        return {
          ...prev,
          parameters: has
            ? prev.parameters.map((p) =>
                p.name === animatingParam ? { ...p, value: rounded } : p,
              )
            : [...prev.parameters, { ...existing, value: rounded }],
        };
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeParameters, animatingParam, isReadonly, updateState]);

  const paramVars = useMemo(() => {
    const vars: Record<string, number> = {};
    for (const p of activeParameters) {
      vars[p.name] = p.value;
    }
    return vars;
  }, [activeParameters]);

  const toSvgX = useCallback(
    (x: number) =>
      ((x - state.viewport.xMin) / (state.viewport.xMax - state.viewport.xMin)) * SVG_WIDTH,
    [state.viewport.xMax, state.viewport.xMin],
  );

  const toSvgY = useCallback(
    (y: number) =>
      ((state.viewport.yMax - y) / (state.viewport.yMax - state.viewport.yMin)) * SVG_HEIGHT,
    [state.viewport.yMax, state.viewport.yMin],
  );

  const gridTicks = useMemo(() => {
    const xStep = computeNiceStep(state.viewport.xMax - state.viewport.xMin);
    const yStep = computeNiceStep(state.viewport.yMax - state.viewport.yMin);
    const xs: number[] = [];
    const ys: number[] = [];
    const xStart = Math.ceil(state.viewport.xMin / xStep) * xStep;
    for (let x = xStart; x <= state.viewport.xMax + 1e-9; x += xStep) {
      xs.push(Math.round(x * 1e6) / 1e6);
    }
    const yStart = Math.ceil(state.viewport.yMin / yStep) * yStep;
    for (let y = yStart; y <= state.viewport.yMax + 1e-9; y += yStep) {
      ys.push(Math.round(y * 1e6) / 1e6);
    }
    return { xs, ys };
  }, [state.viewport]);

  // 编译与采样每条曲线（及可选导数曲线）
  const renderedCurves = useMemo(() => {
    const xSpan = state.viewport.xMax - state.viewport.xMin;
    const ySpan = state.viewport.yMax - state.viewport.yMin;
    const jumpLimit = ySpan * 2.5;

    return state.curves.map((curve) => {
      const compiledMain = compileGraphExpression(curve.expression);
      if (!compiledMain.ok) {
        return {
          curve,
          error: compiledMain.error,
          paths: [] as string[],
          derivativePaths: [] as string[],
          evalCartesian: null as ((x: number) => number) | null,
        };
      }

      if (state.coordinateMode === "parametric") {
        const compiledY = compileGraphExpression(curve.expressionY || "sin(t)");
        if (!compiledY.ok) {
          return {
            curve,
            error: `y(t): ${compiledY.error}`,
            paths: [] as string[],
            derivativePaths: [] as string[],
            evalCartesian: null as ((x: number) => number) | null,
          };
        }
        if (!curve.visible) {
          return {
            curve,
            error: null as string | null,
            paths: [] as string[],
            derivativePaths: [] as string[],
            evalCartesian: null as ((x: number) => number) | null,
          };
        }
        const tMin = curve.tMin ?? 0;
        const tMax = curve.tMax ?? Number((2 * Math.PI).toFixed(3));
        const samples = 320;
        const paths: string[] = [];
        let seg: string[] = [];
        for (let i = 0; i <= samples; i += 1) {
          const t = tMin + (i / samples) * (tMax - tMin);
          const x = compiledMain.evaluate({ ...paramVars, t, x: t });
          const y = compiledY.evaluate({ ...paramVars, t, x: t });
          if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e4 || Math.abs(y) > 1e4) {
            if (seg.length > 1) paths.push(seg.join(" "));
            seg = [];
            continue;
          }
          seg.push(`${seg.length === 0 ? "M" : "L"}${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`);
        }
        if (seg.length > 1) paths.push(seg.join(" "));
        return {
          curve,
          error: null as string | null,
          paths,
          derivativePaths: [] as string[],
          evalCartesian: null as ((x: number) => number) | null,
        };
      }

      if (state.coordinateMode === "polar") {
        if (!curve.visible) {
          return {
            curve,
            error: null as string | null,
            paths: [] as string[],
            derivativePaths: [] as string[],
            evalCartesian: null as ((x: number) => number) | null,
          };
        }
        const tMin = curve.tMin ?? 0;
        const tMax = curve.tMax ?? Number((2 * Math.PI).toFixed(3));
        const samples = 360;
        const paths: string[] = [];
        let seg: string[] = [];
        for (let i = 0; i <= samples; i += 1) {
          const theta = tMin + (i / samples) * (tMax - tMin);
          const r = compiledMain.evaluate({ ...paramVars, theta, t: theta, x: theta });
          if (!Number.isFinite(r) || Math.abs(r) > 1e4) {
            if (seg.length > 1) paths.push(seg.join(" "));
            seg = [];
            continue;
          }
          const x = r * Math.cos(theta);
          const y = r * Math.sin(theta);
          seg.push(`${seg.length === 0 ? "M" : "L"}${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`);
        }
        if (seg.length > 1) paths.push(seg.join(" "));
        return {
          curve,
          error: null as string | null,
          paths,
          derivativePaths: [] as string[],
          evalCartesian: null as ((x: number) => number) | null,
        };
      }

      // 直角坐标 y = f(x)
      const evalCartesian = (x: number) => compiledMain.evaluate({ ...paramVars, x });
      if (!curve.visible) {
        return {
          curve,
          error: null as string | null,
          paths: [] as string[],
          derivativePaths: [] as string[],
          evalCartesian,
        };
      }

      const samples = 280;
      const paths: string[] = [];
      let seg: string[] = [];
      let prevY: number | null = null;

      for (let i = 0; i <= samples; i += 1) {
        const x = state.viewport.xMin + (i / samples) * xSpan;
        const y = evalCartesian(x);
        if (!Number.isFinite(y) || Math.abs(y) > 1e5) {
          if (seg.length > 1) paths.push(seg.join(" "));
          seg = [];
          prevY = null;
          continue;
        }
        if (prevY !== null && Math.abs(y - prevY) > jumpLimit) {
          if (seg.length > 1) paths.push(seg.join(" "));
          seg = [];
        }
        seg.push(`${seg.length === 0 ? "M" : "L"}${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`);
        prevY = y;
      }
      if (seg.length > 1) paths.push(seg.join(" "));

      // 一阶导数曲线 f'(x)
      const derivativePaths: string[] = [];
      if (curve.showDerivative) {
        let dSeg: string[] = [];
        let prevDy: number | null = null;
        for (let i = 0; i <= samples; i += 1) {
          const x = state.viewport.xMin + (i / samples) * xSpan;
          const dy = numericalDerivative(evalCartesian, x);
          if (!Number.isFinite(dy) || Math.abs(dy) > 1e5) {
            if (dSeg.length > 1) derivativePaths.push(dSeg.join(" "));
            dSeg = [];
            prevDy = null;
            continue;
          }
          if (prevDy !== null && Math.abs(dy - prevDy) > jumpLimit) {
            if (dSeg.length > 1) derivativePaths.push(dSeg.join(" "));
            dSeg = [];
          }
          dSeg.push(`${dSeg.length === 0 ? "M" : "L"}${toSvgX(x).toFixed(1)},${toSvgY(dy).toFixed(1)}`);
          prevDy = dy;
        }
        if (dSeg.length > 1) derivativePaths.push(dSeg.join(" "));
      }

      return {
        curve,
        error: null as string | null,
        paths,
        derivativePaths,
        evalCartesian,
      };
    });
  }, [paramVars, state.coordinateMode, state.curves, state.viewport, toSvgX, toSvgY]);

  // 自动标定关键特征点（零点、局部极值、多函数交点）
  const featurePoints = useMemo<FeaturePoint[]>(() => {
    if (!state.showKeyPoints || state.coordinateMode !== "cartesian") return [];
    const pts: FeaturePoint[] = [];
    const visibleCartesian = renderedCurves.filter(
      (rc) => rc.curve.visible && rc.evalCartesian !== null,
    );

    for (const rc of visibleCartesian) {
      const fn = rc.evalCartesian!;
      const roots = findFunctionRoots(fn, state.viewport.xMin, state.viewport.xMax);
      roots.slice(0, 8).forEach((r, idx) => {
        pts.push({
          id: `root-${rc.curve.id}-${idx}`,
          kind: "root",
          x: r.x,
          y: 0,
          label: `零点 (${formatCoord(r.x)}, 0)`,
          curveId: rc.curve.id,
        });
      });

      const extrema = findLocalExtrema(fn, state.viewport.xMin, state.viewport.xMax);
      extrema.slice(0, 8).forEach((e, idx) => {
        if (e.y >= state.viewport.yMin - 1 && e.y <= state.viewport.yMax + 1) {
          pts.push({
            id: `ext-${rc.curve.id}-${idx}`,
            kind: e.kind,
            x: e.x,
            y: e.y,
            label: `${e.kind === "max" ? "极大值" : "极小值"} (${formatCoord(e.x)}, ${formatCoord(e.y)})`,
            curveId: rc.curve.id,
          });
        }
      });
    }

    // 两两函数交点
    for (let i = 0; i < visibleCartesian.length; i += 1) {
      for (let j = i + 1; j < visibleCartesian.length; j += 1) {
        const a = visibleCartesian[i];
        const b = visibleCartesian[j];
        const hits = findCurveIntersections(
          a.evalCartesian!,
          b.evalCartesian!,
          state.viewport.xMin,
          state.viewport.xMax,
        );
        hits.slice(0, 8).forEach((h, idx) => {
          if (h.y >= state.viewport.yMin - 1 && h.y <= state.viewport.yMax + 1) {
            pts.push({
              id: `inter-${a.curve.id}-${b.curve.id}-${idx}`,
              kind: "intersection",
              x: h.x,
              y: h.y,
              label: `交点 (${formatCoord(h.x)}, ${formatCoord(h.y)})`,
              curveId: a.curve.id,
              otherCurveId: b.curve.id,
            });
          }
        });
      }
    }

    return pts;
  }, [renderedCurves, state.coordinateMode, state.showKeyPoints, state.viewport]);

  // 定积分阴影面积路径与数值结果
  const integralVisual = useMemo(() => {
    if (!state.integral.enabled || state.coordinateMode !== "cartesian") {
      return { value: null as number | null, fillPath: "", color: CURVE_COLOR_VARS["ink-you"] };
    }
    const target =
      renderedCurves.find((rc) => rc.curve.id === state.integral.curveId) ?? renderedCurves[0];
    if (!target || !target.evalCartesian) {
      return { value: null as number | null, fillPath: "", color: CURVE_COLOR_VARS["ink-you"] };
    }
    const fn = target.evalCartesian;
    const { x1, x2 } = state.integral;
    const value = numericalIntegral(fn, x1, x2, 240);
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    const steps = 120;
    const pts: string[] = [];
    const zeroY = toSvgY(0);
    pts.push(`M${toSvgX(lo).toFixed(1)},${zeroY.toFixed(1)}`);
    for (let i = 0; i <= steps; i += 1) {
      const x = lo + (i / steps) * (hi - lo);
      const y = fn(x);
      if (Number.isFinite(y)) {
        pts.push(`L${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`);
      }
    }
    pts.push(`L${toSvgX(hi).toFixed(1)},${zeroY.toFixed(1)} Z`);
    return {
      value: Number.isFinite(value) ? value : null,
      fillPath: pts.join(" "),
      color: CURVE_COLOR_VARS[target.curve.color],
    };
  }, [renderedCurves, state.coordinateMode, state.integral, toSvgX, toSvgY]);

  const handleSwitchCoordMode = (nextMode: GraphCoordinateMode) => {
    if (isReadonly) return;
    setAnimatingParam(null);
    updateState((prev) => {
      if (nextMode === prev.coordinateMode) return prev;
      if (nextMode === "polar") {
        return {
          ...prev,
          coordinateMode: "polar",
          viewport: { xMin: -6, xMax: 6, yMin: -4.5, yMax: 4.5 },
          curves: [
            {
              id: "polar-1",
              expression: "a*cos(k*theta)",
              color: "ink-you",
              visible: true,
              label: "玫瑰线 r(θ)",
              tMin: 0,
              tMax: Number((2 * Math.PI).toFixed(3)),
            },
          ],
          parameters: [
            { name: "a", value: 3, min: 0.5, max: 5, step: 0.25 },
            { name: "k", value: 3, min: 1, max: 8, step: 1 },
          ],
        };
      }
      if (nextMode === "parametric") {
        return {
          ...prev,
          coordinateMode: "parametric",
          viewport: { xMin: -6, xMax: 6, yMin: -4.5, yMax: 4.5 },
          curves: [
            {
              id: "param-1",
              expression: "a*cos(t)",
              expressionY: "b*sin(t)",
              color: "green",
              visible: true,
              label: "椭圆参数方程",
              tMin: 0,
              tMax: Number((2 * Math.PI).toFixed(3)),
            },
          ],
          parameters: [
            { name: "a", value: 4, min: 0.5, max: 6, step: 0.25 },
            { name: "b", value: 2.5, min: 0.5, max: 6, step: 0.25 },
          ],
        };
      }
      return createDefaultFunctionGrapherState();
    });
  };

  const handleAddCurve = () => {
    if (isReadonly || state.curves.length >= 8) return;
    const nextColor = COLOR_ORDER[state.curves.length % COLOR_ORDER.length];
    const id = `curve-${Date.now()}`;
    const newCurve: GraphCurveItem =
      state.coordinateMode === "polar"
        ? {
            id,
            expression: "2 + cos(theta)",
            color: nextColor,
            visible: true,
            label: `r${state.curves.length + 1}(θ)`,
            tMin: 0,
            tMax: Number((2 * Math.PI).toFixed(3)),
          }
        : state.coordinateMode === "parametric"
          ? {
              id,
              expression: "3*cos(2*t)",
              expressionY: "3*sin(3*t)",
              color: nextColor,
              visible: true,
              label: `P${state.curves.length + 1}(t)`,
              tMin: 0,
              tMax: Number((2 * Math.PI).toFixed(3)),
            }
          : {
              id,
              expression: "x^3 - 3*x",
              color: nextColor,
              visible: true,
              label: `h${state.curves.length + 1}(x)`,
              showDerivative: false,
            };
    updateState((prev) => ({
      ...prev,
      curves: [...prev.curves, newCurve],
    }));
  };

  const handleZoom = useCallback(
    (factor: number) => {
      updateState((prev) => {
        const cx = (prev.viewport.xMin + prev.viewport.xMax) / 2;
        const cy = (prev.viewport.yMin + prev.viewport.yMax) / 2;
        const halfW = Math.min(80, Math.max(0.5, ((prev.viewport.xMax - prev.viewport.xMin) / 2) * factor));
        const halfH = Math.min(80, Math.max(0.5, ((prev.viewport.yMax - prev.viewport.yMin) / 2) * factor));
        return {
          ...prev,
          viewport: {
            xMin: Number((cx - halfW).toFixed(2)),
            xMax: Number((cx + halfW).toFixed(2)),
            yMin: Number((cy - halfH).toFixed(2)),
            yMax: Number((cy + halfH).toFixed(2)),
          },
        };
      });
    },
    [updateState],
  );

  const { clientToMath, clientDeltaToMath } = useSvgCanvasInteraction({
    svgRef,
    svgWidth: SVG_WIDTH,
    svgHeight: SVG_HEIGHT,
    viewport: state.viewport,
    onWheelZoom: handleZoom,
  });

  const handleResetView = () => {
    updateState((prev) => ({
      ...prev,
      viewport:
        prev.coordinateMode === "cartesian"
          ? { xMin: -8, xMax: 8, yMin: -5, yMax: 7 }
          : { xMin: -6, xMax: 6, yMin: -4.5, yMax: 4.5 },
    }));
  };

  const handlePointerDown = (e: PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragOrigin({
      clientX: e.clientX,
      clientY: e.clientY,
      viewport: { ...state.viewport },
    });
  };

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const mathPos = clientToMath(e.clientX, e.clientY);
    if (!mathPos) return;
    setHoverMathPos(mathPos);

    if (!dragOrigin) return;
    const dxPx = e.clientX - dragOrigin.clientX;
    const dyPx = e.clientY - dragOrigin.clientY;
    const delta = clientDeltaToMath(dxPx, dyPx, dragOrigin.viewport);
    if (!delta) return;
    updateState((prev) => ({
      ...prev,
      viewport: {
        xMin: Number((dragOrigin.viewport.xMin + delta.x).toFixed(2)),
        xMax: Number((dragOrigin.viewport.xMax + delta.x).toFixed(2)),
        yMin: Number((dragOrigin.viewport.yMin + delta.y).toFixed(2)),
        yMax: Number((dragOrigin.viewport.yMax + delta.y).toFixed(2)),
      },
    }));
  };

  const handlePointerUp = () => {
    setDragOrigin(null);
  };

  const handleEvaluateCalc = () => {
    const res = evaluateScientificExpression(calcInput, state.angleMode, lastAns);
    if (!res.ok) {
      setCalcError(res.error);
      return;
    }
    setCalcError(null);
    setLastAns(res.value);
    updateState((prev) => ({
      ...prev,
      calcHistory: [{ expression: calcInput.trim(), result: res.formatted }, ...prev.calcHistory].slice(
        0,
        15,
      ),
    }));
  };

  const selectedFeature = featurePoints.find((f) => f.id === selectedFeatureId) ?? null;

  return (
    <div className="space-y-4" data-testid="function-grapher-plugin">
      {/* 顶部模式栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="坐标系模式">
          {(
            [
              { id: "cartesian", label: "直角坐标 y=f(x)" },
              { id: "polar", label: "极坐标 r=f(θ)" },
              { id: "parametric", label: "参数方程 (x(t),y(t))" },
            ] as const
          ).map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={state.coordinateMode === item.id ? "secondary" : "outline"}
              aria-pressed={state.coordinateMode === item.id}
              disabled={isReadonly}
              data-testid={`fg-mode-${item.id}`}
              onClick={() => handleSwitchCoordMode(item.id)}
              className="h-7 px-2.5 text-xs"
            >
              {item.label}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {state.coordinateMode === "cartesian" ? (
            <Button
              type="button"
              size="sm"
              variant={state.showKeyPoints ? "secondary" : "outline"}
              aria-pressed={state.showKeyPoints}
              data-testid="fg-toggle-keypoints-btn"
              onClick={() =>
                updateState((prev) => ({ ...prev, showKeyPoints: !prev.showKeyPoints }))
              }
              className="h-7 gap-1 px-2 text-xs"
            >
              <Sparkles className="size-3.5" />
              <span>特征点标定</span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={showSciCalc ? "secondary" : "outline"}
            aria-pressed={showSciCalc}
            data-testid="fg-toggle-scicalc-btn"
            onClick={() => {
              setShowSciCalc((v) => {
                const next = !v;
                if (next && typeof requestAnimationFrame === "function") {
                  requestAnimationFrame(() => {
                    const el = sciCalcRef.current;
                    el?.scrollIntoView({ behavior: getScrollBehavior(el), block: "nearest" });
                  });
                }
                return next;
              });
            }}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Calculator className="size-3.5" />
            <span>{showSciCalc ? "收起科学计算器" : "展开科学计算器"}</span>
          </Button>
        </div>
      </div>

      {/* 主工作区：上方全宽交互坐标系画布 + 下方宽屏双栏表达式/参数滑块/微积分 */}
      <SubjectToolWorkspaceLayout
        controlsTestId="fg-controls-panel"
        stage={
          <>
            <div className="relative overflow-hidden rounded-sm border border-line-soft bg-paper">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-paper-shade/40 px-3 py-1.5">
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {hoverMathPos
                    ? `光标 (${formatCoord(hoverMathPos.x)}, ${formatCoord(hoverMathPos.y)})`
                    : `视口 x∈[${state.viewport.xMin}, ${state.viewport.xMax}]`}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="放大"
                    onClick={() => handleZoom(0.75)}
                    className="size-7 p-0"
                  >
                    <ZoomIn className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="缩小"
                    onClick={() => handleZoom(1.33)}
                    className="size-7 p-0"
                  >
                    <ZoomOut className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="复位视图"
                    onClick={handleResetView}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <RotateCcw className="size-3.5" />
                    <span>复位</span>
                  </Button>
                </div>
              </div>

              <svg
                ref={svgRef}
                viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                data-testid="fg-svg-canvas"
                className="mx-auto block h-[400px] max-h-[50vh] w-full cursor-grab touch-none select-none active:cursor-grabbing"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={() => {
                  setDragOrigin(null);
                  setHoverMathPos(null);
                }}
              >
                {/* 对齐坐标网格 */}
                {gridTicks.xs.map((x) => {
                  const sx = toSvgX(x);
                  return (
                    <g key={`gx-${x}`}>
                      <line
                        x1={sx}
                        y1={0}
                        x2={sx}
                        y2={SVG_HEIGHT}
                        stroke="var(--ll-line-soft, #d4cec2)"
                        strokeWidth={Math.abs(x) < 1e-6 ? 1.5 : 0.7}
                        strokeOpacity={Math.abs(x) < 1e-6 ? 0.8 : 0.55}
                      />
                      {Math.abs(x) > 1e-6 ? (
                        <text
                          x={sx + 3}
                          y={Math.min(SVG_HEIGHT - 6, Math.max(12, toSvgY(0) + 12))}
                          fontSize={10}
                          fill="var(--ll-ink-muted, #6f6a60)"
                          className="font-mono"
                        >
                          {formatCoord(x)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
                {gridTicks.ys.map((y) => {
                  const sy = toSvgY(y);
                  return (
                    <g key={`gy-${y}`}>
                      <line
                        x1={0}
                        y1={sy}
                        x2={SVG_WIDTH}
                        y2={sy}
                        stroke="var(--ll-line-soft, #d4cec2)"
                        strokeWidth={Math.abs(y) < 1e-6 ? 1.5 : 0.7}
                        strokeOpacity={Math.abs(y) < 1e-6 ? 0.8 : 0.55}
                      />
                      {Math.abs(y) > 1e-6 ? (
                        <text
                          x={Math.min(SVG_WIDTH - 24, Math.max(4, toSvgX(0) + 4))}
                          y={sy - 3}
                          fontSize={10}
                          fill="var(--ll-ink-muted, #6f6a60)"
                          className="font-mono"
                        >
                          {formatCoord(y)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}

                {/* 坐标轴 */}
                <line
                  x1={0}
                  y1={toSvgY(0)}
                  x2={SVG_WIDTH}
                  y2={toSvgY(0)}
                  stroke="var(--ll-ink, #23201c)"
                  strokeWidth={1.4}
                />
                <line
                  x1={toSvgX(0)}
                  y1={0}
                  x2={toSvgX(0)}
                  y2={SVG_HEIGHT}
                  stroke="var(--ll-ink, #23201c)"
                  strokeWidth={1.4}
                />

                {/* 定积分阴影面积 */}
                {integralVisual.fillPath ? (
                  <path
                    d={integralVisual.fillPath}
                    fill={integralVisual.color}
                    fillOpacity={0.22}
                    stroke={integralVisual.color}
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    data-testid="fg-integral-shade"
                  />
                ) : null}

                {/* 函数曲线与一阶导数虚线 */}
                {renderedCurves.map(({ curve, paths, derivativePaths }) => (
                  <g key={curve.id}>
                    {paths.map((d, i) => (
                      <path
                        key={`c-${i}`}
                        d={d}
                        fill="none"
                        stroke={CURVE_COLOR_VARS[curve.color]}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                      />
                    ))}
                    {derivativePaths.map((d, i) => (
                      <path
                        key={`d-${i}`}
                        d={d}
                        fill="none"
                        stroke={CURVE_COLOR_VARS[curve.color]}
                        strokeWidth={1.6}
                        strokeDasharray="5 4"
                        strokeOpacity={0.8}
                      />
                    ))}
                  </g>
                ))}

                {/* 自动标定特征点（零点/极值/交点） */}
                {featurePoints.map((pt) => {
                  const sx = toSvgX(pt.x);
                  const sy = toSvgY(pt.y);
                  if (sx < -10 || sx > SVG_WIDTH + 10 || sy < -10 || sy > SVG_HEIGHT + 10) return null;
                  const fill =
                    pt.kind === "root"
                      ? "var(--ll-ink-you, #2b5b84)"
                      : pt.kind === "intersection"
                        ? "var(--ll-red, #c94a3c)"
                        : "var(--ll-green, #2f7d4d)";
                  const isSelected = selectedFeatureId === pt.id;
                  return (
                    <g
                      key={pt.id}
                      className="cursor-pointer"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedFeatureId(pt.id);
                      }}
                    >
                      <circle
                        cx={sx}
                        cy={sy}
                        r={isSelected ? 6 : 4.2}
                        fill={fill}
                        stroke="var(--ll-paper, #f7f4ec)"
                        strokeWidth={1.6}
                      />
                      <title>{pt.label}</title>
                    </g>
                  );
                })}

                {/* 选中特征点坐标标签 */}
                {selectedFeature ? (
                  <g>
                    <rect
                      x={Math.min(SVG_WIDTH - 165, Math.max(8, toSvgX(selectedFeature.x) + 8))}
                      y={Math.max(8, toSvgY(selectedFeature.y) - 24)}
                      width={158}
                      height={20}
                      rx={3}
                      fill="var(--ll-paper, #f7f4ec)"
                      stroke="var(--ll-ink-you, #2b5b84)"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.min(SVG_WIDTH - 159, Math.max(14, toSvgX(selectedFeature.x) + 14))}
                      y={Math.max(21, toSvgY(selectedFeature.y) - 11)}
                      fontSize={10.5}
                      fill="var(--ll-ink, #23201c)"
                      className="font-mono"
                    >
                      {selectedFeature.label}
                    </text>
                  </g>
                ) : null}
              </svg>
            </div>

            {/* 特征点摘要徽章列表 */}
            {state.showKeyPoints && featurePoints.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" data-testid="fg-feature-points-list">
                {featurePoints.slice(0, 10).map((pt) => (
                  <button
                    key={pt.id}
                    type="button"
                    onClick={() => setSelectedFeatureId(pt.id)}
                    className={`rounded-sm border px-2 py-0.5 font-mono text-xs tabular-nums transition-colors ${
                      selectedFeatureId === pt.id
                        ? "border-ink-you bg-paper-shade font-bold text-ink"
                        : "border-line-soft bg-paper text-ink-soft hover:border-ink-you"
                    }`}
                  >
                    {pt.label}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        }
        controls={
          <>
            {/* 左栏：函数表达式列表 */}
            <Paper stock="paper" seed="fg-expressions" className="space-y-2.5 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink">函数与方程列表</span>
                {!isReadonly ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="fg-add-curve-btn"
                    onClick={handleAddCurve}
                    className="h-6 gap-1 px-2 text-xs"
                  >
                    <Plus className="size-3" />
                    <span>添加曲线</span>
                  </Button>
                ) : null}
              </div>

              <div className="space-y-2">
                {renderedCurves.map(({ curve, error }, idx) => (
                  <div
                    key={curve.id}
                    data-testid={`fg-curve-row-${idx}`}
                    className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/35 p-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isReadonly}
                        aria-label="切换曲线颜色"
                        onClick={() => {
                          const nextColor =
                            COLOR_ORDER[(COLOR_ORDER.indexOf(curve.color) + 1) % COLOR_ORDER.length];
                          updateState((prev) => ({
                            ...prev,
                            curves: prev.curves.map((c) =>
                              c.id === curve.id ? { ...c, color: nextColor } : c,
                            ),
                          }));
                        }}
                        className="size-3.5 shrink-0 rounded-full border border-line-soft"
                        style={{ backgroundColor: CURVE_COLOR_VARS[curve.color] }}
                      />
                      <span className="shrink-0 font-mono text-xs text-ink-muted">
                        {state.coordinateMode === "polar"
                          ? "r(θ)="
                          : state.coordinateMode === "parametric"
                            ? "x(t)="
                            : "y="}
                      </span>
                      <Input
                        value={curve.expression}
                        readOnly={isReadonly}
                        aria-label={`曲线 ${idx + 1} 表达式`}
                        data-testid={`fg-expr-input-${idx}`}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateState((prev) => ({
                            ...prev,
                            curves: prev.curves.map((c) =>
                              c.id === curve.id ? { ...c, expression: val } : c,
                            ),
                          }));
                        }}
                        className="h-7 flex-1 font-mono text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={curve.visible ? "隐藏曲线" : "显示曲线"}
                        onClick={() =>
                          updateState((prev) => ({
                            ...prev,
                            curves: prev.curves.map((c) =>
                              c.id === curve.id ? { ...c, visible: !c.visible } : c,
                            ),
                          }))
                        }
                        className="size-7 p-0"
                      >
                        {curve.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                      </Button>
                      {!isReadonly && state.curves.length > 1 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label="删除曲线"
                          onClick={() =>
                            updateState((prev) => ({
                              ...prev,
                              curves: prev.curves.filter((c) => c.id !== curve.id),
                            }))
                          }
                          className="size-7 p-0 text-red"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>

                    {state.coordinateMode === "parametric" ? (
                      <div className="flex items-center gap-1.5 pl-5">
                        <span className="shrink-0 font-mono text-xs text-ink-muted">y(t)=</span>
                        <Input
                          value={curve.expressionY ?? ""}
                          readOnly={isReadonly}
                          aria-label={`曲线 ${idx + 1} y(t) 表达式`}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateState((prev) => ({
                              ...prev,
                              curves: prev.curves.map((c) =>
                                c.id === curve.id ? { ...c, expressionY: val } : c,
                              ),
                            }));
                          }}
                          className="h-7 flex-1 font-mono text-xs"
                        />
                      </div>
                    ) : null}

                    {state.coordinateMode === "cartesian" ? (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pl-5">
                        <Button
                          type="button"
                          size="sm"
                          variant={curve.showDerivative ? "secondary" : "ghost"}
                          data-testid={`fg-derivative-toggle-${idx}`}
                          onClick={() =>
                            updateState((prev) => ({
                              ...prev,
                              curves: prev.curves.map((c) =>
                                c.id === curve.id
                                  ? { ...c, showDerivative: !c.showDerivative }
                                  : c,
                              ),
                            }))
                          }
                          className="h-6 px-2 font-mono text-xs"
                        >
                          {curve.showDerivative ? "已叠加 f'(x)" : "+ 叠加一阶导数 f'(x)"}
                        </Button>
                        {error ? (
                          <span className="text-xs text-red" data-testid={`fg-expr-error-${idx}`}>
                            {error}
                          </span>
                        ) : null}
                      </div>
                    ) : error ? (
                      <div className="pl-5 text-xs text-red" data-testid={`fg-expr-error-${idx}`}>
                        {error}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Paper>

            {/* 右栏：自由参数滑块与定积分阴影可视化 */}
            <div className="space-y-3">
              {activeParameters.length > 0 ? (
                <Paper stock="paper" seed="fg-params" className="space-y-2.5 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-ink">自由参数滑块（自动检测）</span>
                    <Badge variant="outline" className="text-xs tabular-nums">
                      {activeParameters.length} 个参数
                    </Badge>
                  </div>
                  <div className="space-y-2">
                    {activeParameters.map((param) => {
                      const isPlaying = animatingParam === param.name;
                      return (
                        <div
                          key={param.name}
                          className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 p-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono font-bold text-ink tabular-nums">
                              {param.name} = {param.value}
                            </span>
                            {!isReadonly ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={isPlaying ? "secondary" : "outline"}
                                data-testid={`fg-param-play-${param.name}`}
                                onClick={() =>
                                  setAnimatingParam((curr) => (curr === param.name ? null : param.name))
                                }
                                className="h-6 gap-1 px-2 text-xs"
                              >
                                {isPlaying ? <Pause className="size-3" /> : <Play className="size-3" />}
                                <span>{isPlaying ? "暂停" : "动画"}</span>
                              </Button>
                            ) : null}
                          </div>
                          <input
                            type="range"
                            disabled={isReadonly}
                            aria-label={`参数 ${param.name}`}
                            data-testid={`fg-param-slider-${param.name}`}
                            min={param.min}
                            max={param.max}
                            step={param.step}
                            value={param.value}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              updateState((prev) => {
                                const exists = prev.parameters.some((p) => p.name === param.name);
                                return {
                                  ...prev,
                                  parameters: exists
                                    ? prev.parameters.map((p) =>
                                        p.name === param.name ? { ...p, value: v } : p,
                                      )
                                    : [...prev.parameters, { ...param, value: v }],
                                };
                              });
                            }}
                            className="w-full accent-ink-you"
                          />
                        </div>
                      );
                    })}
                  </div>
                </Paper>
              ) : null}

              {/* 定积分阴影可视化面板 */}
              {state.coordinateMode === "cartesian" ? (
                <Paper stock="paper" seed="fg-integral" className="space-y-2 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-ink">定积分面积可视化 ∫ f(x)dx</span>
                    <Button
                      type="button"
                      size="sm"
                      variant={state.integral.enabled ? "secondary" : "outline"}
                      data-testid="fg-integral-toggle-btn"
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          integral: { ...prev.integral, enabled: !prev.integral.enabled },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {state.integral.enabled ? "已开启积分阴影" : "开启定积分"}
                    </Button>
                  </div>
                  {state.integral.enabled ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-3 gap-1.5">
                        <select
                          aria-label="选择积分曲线"
                          value={state.integral.curveId}
                          onChange={(e) =>
                            updateState((prev) => ({
                              ...prev,
                              integral: { ...prev.integral, curveId: e.target.value },
                            }))
                          }
                          className="h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
                        >
                          {state.curves.map((c, idx) => (
                            <option key={c.id} value={c.id}>
                              {c.label || `曲线 ${idx + 1}`}
                            </option>
                          ))}
                        </select>
                        <Input
                          type="number"
                          step="0.5"
                          aria-label="积分下限 x1"
                          data-testid="fg-integral-x1"
                          value={state.integral.x1}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) {
                              updateState((prev) => ({
                                ...prev,
                                integral: { ...prev.integral, x1: v },
                              }));
                            }
                          }}
                          className="h-7 font-mono text-xs"
                        />
                        <Input
                          type="number"
                          step="0.5"
                          aria-label="积分上限 x2"
                          data-testid="fg-integral-x2"
                          value={state.integral.x2}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) {
                              updateState((prev) => ({
                                ...prev,
                                integral: { ...prev.integral, x2: v },
                              }));
                            }
                          }}
                          className="h-7 font-mono text-xs"
                        />
                      </div>
                      <div
                        data-testid="fg-integral-result"
                        className="rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 font-mono text-xs font-bold text-ink tabular-nums"
                      >
                        ∫[{state.integral.x1}, {state.integral.x2}] f(x) dx ={" "}
                        {integralVisual.value !== null ? integralVisual.value.toFixed(4) : "无法求解"}
                      </div>
                    </div>
                  ) : null}
                </Paper>
              ) : null}
            </div>
          </>
        }
      />

      {/* 科学计算器面板 */}
      {showSciCalc ? (
        <div ref={sciCalcRef}>
        <Paper
          stock="paper"
          rules="none"
          seed="fg-scientific-calculator"
          data-testid="fg-scicalc-panel"
          className="space-y-2.5 p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Calculator className="size-4 text-ink-you" />
              <h5 className="font-hand text-base font-bold text-ink">科学计算器</h5>
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label="角度弧度切换">
              <Button
                type="button"
                size="sm"
                variant={state.angleMode === "deg" ? "secondary" : "outline"}
                aria-pressed={state.angleMode === "deg"}
                data-testid="fg-calc-mode-deg"
                onClick={() => updateState((prev) => ({ ...prev, angleMode: "deg" }))}
                className="h-6 px-2 font-mono text-xs"
              >
                DEG 角度
              </Button>
              <Button
                type="button"
                size="sm"
                variant={state.angleMode === "rad" ? "secondary" : "outline"}
                aria-pressed={state.angleMode === "rad"}
                data-testid="fg-calc-mode-rad"
                onClick={() => updateState((prev) => ({ ...prev, angleMode: "rad" }))}
                className="h-6 px-2 font-mono text-xs"
              >
                RAD 弧度
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <Input
                  value={calcInput}
                  onChange={(e) => setCalcInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleEvaluateCalc();
                    }
                  }}
                  placeholder="输入表达式，如 sin(30)、5!、nCr(6,2)、sqrt(2)"
                  aria-label="科学计算器输入框"
                  data-testid="fg-calc-input"
                  className="h-8 flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  data-testid="fg-calc-eval-btn"
                  onClick={handleEvaluateCalc}
                  className="h-8 px-3 font-mono text-xs"
                >
                  =
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setCalcInput("");
                    setCalcError(null);
                  }}
                  className="h-8 px-2 text-xs"
                >
                  AC
                </Button>
              </div>
              {calcError ? (
                <div className="text-xs text-red" data-testid="fg-calc-error">
                  {calcError}
                </div>
              ) : null}

              <div className="grid grid-cols-5 gap-1">
                {SCI_KEYPAD_ROWS.flat().map((btn) => (
                  <Button
                    key={btn.label}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setCalcInput((prev) => `${prev}${btn.token}`)}
                    className="h-7 px-1 font-mono text-xs"
                  >
                    {btn.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/75 p-2.5">
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span>计算历史（点击回填）</span>
                <span className="font-mono">Ans = {formatCoord(lastAns)}</span>
              </div>
              {state.calcHistory.length === 0 ? (
                <p className="py-4 text-center text-xs text-ink-muted">
                  点击「=」或按 Enter 计算，结果将自动记录于此
                </p>
              ) : (
                <div className="max-h-44 space-y-1 overflow-y-auto" data-testid="fg-calc-history">
                  {state.calcHistory.map((item, idx) => (
                    <button
                      key={`${item.expression}-${idx}`}
                      type="button"
                      onClick={() => setCalcInput(item.expression)}
                      className="flex w-full items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-2 py-1 text-left font-mono text-xs hover:border-ink-you"
                    >
                      <span className="truncate text-ink-soft">{item.expression}</span>
                      <span className="shrink-0 font-bold text-ink tabular-nums">
                        = {item.result}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Paper>
        </div>
      ) : null}
    </div>
  );
}

export default FunctionGrapherPlugin;
