import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent,
} from "react";
import {
  Grid3X3,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { deserializeGeometryBoardState } from "../../state";
import type {
  BoardViewport,
  FunctionCurveItem,
  GeometryFunctionBoardState,
  GeometryPresetId,
  SubjectToolContextProps,
} from "../../types";
import {
  createCircumcirclePresetScene,
  solveGeometryScene,
  type DynamicGeoObject,
  type DynamicGeometryScene,
  type GeoPoint2D,
  type LineEquation,
  type SolvedGeoEntry,
} from "./geometry-engine";
import { GEOMETRY_BOARD_PRESETS, getGeometryPresetState } from "./presets";
import { compileSafeMathExpression } from "./safe-math-eval";

const SVG_WIDTH = 720;
const SVG_HEIGHT = 460;

const CURVE_STROKE_VARS: Record<FunctionCurveItem["color"], string> = {
  "ink-you": "var(--ll-ink-you, #2b5b84)",
  marker: "var(--ll-marker, #d96b38)",
  green: "var(--ll-green, #2f7d4d)",
  red: "var(--ll-red, #c94a3c)",
};

type GeoToolId =
  | "move"
  | "free-point"
  | "midpoint"
  | "intersection"
  | "segment"
  | "line"
  | "ray"
  | "circle-two-points"
  | "circle-radius"
  | "polygon"
  | "perpendicular-bisector"
  | "angle-bisector"
  | "perpendicular-line"
  | "parallel-line"
  | "translated"
  | "rotated"
  | "reflected"
  | "measure-distance"
  | "measure-angle"
  | "measure-polygon";

interface ToolMeta {
  id: GeoToolId;
  label: string;
  group: "basic" | "construct" | "transform" | "measure";
  hint: string;
}

const GEO_TOOLS: readonly ToolMeta[] = [
  { id: "move", label: "选择/拖动", group: "basic", hint: "拖动任意自由点实时联动，或拖拽空白处平移画布" },
  { id: "free-point", label: "自由点", group: "basic", hint: "点击画布空白处放置自由点" },
  { id: "segment", label: "线段", group: "basic", hint: "依次选择 2 个点构造线段" },
  { id: "line", label: "直线", group: "basic", hint: "依次选择 2 个点构造直线" },
  { id: "ray", label: "射线", group: "basic", hint: "依次选择起点与经过点构造射线" },
  { id: "circle-two-points", label: "圆(两点)", group: "basic", hint: "先选圆心，再选圆上一点" },
  { id: "circle-radius", label: "圆(定半径)", group: "basic", hint: "选择圆心，按设定半径作圆" },
  { id: "polygon", label: "多边形", group: "basic", hint: "依次点击多个顶点，再点「闭合多边形」" },
  { id: "midpoint", label: "中点", group: "construct", hint: "选择 2 个点构造中点" },
  { id: "intersection", label: "交点", group: "construct", hint: "选择 2 个直线/线段/圆构造交点" },
  { id: "perpendicular-bisector", label: "垂直平分线", group: "construct", hint: "选择 2 个点构造垂直平分线" },
  { id: "angle-bisector", label: "角平分线", group: "construct", hint: "依次选择 3 个点 A-B-C 构造 ∠ABC 平分线" },
  { id: "perpendicular-line", label: "垂线", group: "construct", hint: "先选 1 个点，再选 1 条直线/线段/射线" },
  { id: "parallel-line", label: "平行线", group: "construct", hint: "先选 1 个点，再选 1 条直线/线段/射线" },
  { id: "translated", label: "平移", group: "transform", hint: "先选源对象，再选向量起点与终点" },
  { id: "rotated", label: "旋转", group: "transform", hint: "先选源对象，再选旋转中心（角度在右侧调整）" },
  { id: "reflected", label: "轴对称", group: "transform", hint: "先选源对象，再选对称轴直线/线段" },
  { id: "measure-distance", label: "测距离", group: "measure", hint: "选择 2 个点测量距离" },
  { id: "measure-angle", label: "测角度", group: "measure", hint: "依次选择 3 个点 A-B-C 测量 ∠ABC" },
  { id: "measure-polygon", label: "测周长面积", group: "measure", hint: "点击任意多边形测量周长与面积" },
];

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const clean = Math.abs(v) < 1e-6 ? 0 : v;
  const rounded = Math.round(clean * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, "");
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

function extractDynamicScene(state: GeometryFunctionBoardState): DynamicGeometryScene {
  const raw = state.dynamicScene;
  if (raw && typeof raw === "object" && Array.isArray((raw as { objects?: unknown }).objects)) {
    return raw as unknown as DynamicGeometryScene;
  }
  if (state.functions.length === 0 && state.shapes.length === 0) {
    return createCircumcirclePresetScene();
  }
  return { objects: [] };
}

function nextPointLabel(objects: readonly DynamicGeoObject[]): string {
  const used = new Set(
    objects
      .map((o) => ("label" in o && o.label ? o.label : ""))
      .filter(Boolean),
  );
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const ch of alphabet) {
    if (!used.has(ch)) return ch;
  }
  let idx = 1;
  while (used.has(`P${idx}`)) idx += 1;
  return `P${idx}`;
}

function clipInfiniteLine(
  line: LineEquation,
  viewport: BoardViewport,
): [GeoPoint2D, GeoPoint2D] | null {
  const pad = Math.max(viewport.xMax - viewport.xMin, viewport.yMax - viewport.yMin) * 2;
  const dx = -line.b;
  const dy = line.a;
  return [
    { x: line.p1.x - dx * pad, y: line.p1.y - dy * pad },
    { x: line.p1.x + dx * pad, y: line.p1.y + dy * pad },
  ];
}

function isLineLike(entry: SolvedGeoEntry): boolean {
  return (
    entry.defined &&
    (entry.value?.type === "line" ||
      entry.value?.type === "segment" ||
      entry.value?.type === "ray")
  );
}

function isIntersectable(entry: SolvedGeoEntry): boolean {
  return isLineLike(entry) || (entry.defined && entry.value?.type === "circle");
}

function isTransformable(entry: SolvedGeoEntry): boolean {
  if (!entry.defined || !entry.value) return false;
  return (
    entry.value.type === "point" ||
    entry.value.type === "segment" ||
    entry.value.type === "line" ||
    entry.value.type === "ray" ||
    entry.value.type === "circle" ||
    entry.value.type === "polygon"
  );
}

export function GeometryFunctionBoardPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<GeometryFunctionBoardState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<GeometryFunctionBoardState>(() => {
    const parsed = deserializeGeometryBoardState(initialState);
    // 若外部未传入初始状态（空对象或 undefined），默认加载动态几何外接圆经典演示
    if (!initialState) {
      return getGeometryPresetState("circumcircle");
    }
    return parsed;
  });

  const [activeTool, setActiveTool] = useState<GeoToolId>("move");
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [circleRadiusInput, setCircleRadiusInput] = useState("2.5");
  const [rotateAngleDeg, setRotateAngleDeg] = useState(60);
  const [showGrid, setShowGrid] = useState(true);
  const [undoStack, setUndoStack] = useState<DynamicGeometryScene[]>([]);
  const [redoStack, setRedoStack] = useState<DynamicGeometryScene[]>([]);

  const [draggingPointId, setDraggingPointId] = useState<string | null>(null);
  const [panOrigin, setPanOrigin] = useState<{
    clientX: number;
    clientY: number;
    viewport: BoardViewport;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);

  const scene = useMemo(() => extractDynamicScene(state), [state]);
  const solved = useMemo(() => solveGeometryScene(scene), [scene]);

  const updateState = useCallback(
    (updater: (prev: GeometryFunctionBoardState) => GeometryFunctionBoardState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const commitScene = useCallback(
    (nextScene: DynamicGeometryScene, pushUndo = true) => {
      if (pushUndo) {
        setUndoStack((u) => [...u.slice(-30), scene]);
        setRedoStack([]);
      }
      updateState((prev) => ({
        ...prev,
        presetId: prev.presetId,
        dynamicScene: nextScene as unknown as Record<string, unknown>,
      }));
    },
    [scene, updateState],
  );

  const handleUndo = () => {
    if (isReadonly || undoStack.length === 0) return;
    const prevScene = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, scene]);
    updateState((prev) => ({
      ...prev,
      dynamicScene: prevScene as unknown as Record<string, unknown>,
    }));
  };

  const handleRedo = () => {
    if (isReadonly || redoStack.length === 0) return;
    const nextScene = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, scene]);
    updateState((prev) => ({
      ...prev,
      dynamicScene: nextScene as unknown as Record<string, unknown>,
    }));
  };

  const handleClearCanvas = () => {
    if (isReadonly) return;
    setPendingIds([]);
    setSelectedId(null);
    commitScene({ objects: [] }, true);
  };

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

  const clientToMath = useCallback(
    (clientX: number, clientY: number): GeoPoint2D | null => {
      if (!svgRef.current) return null;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const relX = (clientX - rect.left) / rect.width;
      const relY = (clientY - rect.top) / rect.height;
      return {
        x: Number((state.viewport.xMin + relX * (state.viewport.xMax - state.viewport.xMin)).toFixed(2)),
        y: Number((state.viewport.yMax - relY * (state.viewport.yMax - state.viewport.yMin)).toFixed(2)),
      };
    },
    [state.viewport],
  );

  // 网格刻度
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

  // 兼容旧版函数曲线预设
  const paramVars = useMemo(() => {
    const vars: Record<string, number> = {};
    for (const p of state.parameters) vars[p.name] = p.value;
    return vars;
  }, [state.parameters]);

  const legacyCurves = useMemo(() => {
    if (state.functions.length === 0) return [];
    const samples = 220;
    const xSpan = state.viewport.xMax - state.viewport.xMin;
    const ySpan = state.viewport.yMax - state.viewport.yMin;
    const jumpLimit = ySpan * 2.5;
    return state.functions.map((fn) => {
      const compiled = compileSafeMathExpression(fn.expression);
      if (!compiled.ok || !fn.visible) return { fn, paths: [] as string[] };
      const paths: string[] = [];
      let seg: string[] = [];
      let prevY: number | null = null;
      for (let i = 0; i <= samples; i += 1) {
        const x = state.viewport.xMin + (i / samples) * xSpan;
        const y = compiled.evaluate({ ...paramVars, x });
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
      return { fn, paths };
    });
  }, [paramVars, state.functions, state.viewport, toSvgX, toSvgY]);

  const addObjects = useCallback(
    (newObjs: DynamicGeoObject[]) => {
      commitScene({ objects: [...scene.objects, ...newObjs] }, true);
      setPendingIds([]);
    },
    [commitScene, scene.objects],
  );

  const handleObjectClick = (entry: SolvedGeoEntry) => {
    if (isReadonly) return;
    const id = entry.object.id;

    if (activeTool === "move") {
      setSelectedId(id);
      return;
    }

    const isPt = entry.defined && entry.value?.type === "point";

    if (activeTool === "segment" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([
          { id: `seg-${Date.now()}`, kind: "segment", p1Id: pendingIds[0], p2Id: id, showLength: true },
        ]);
      }
      return;
    }

    if (activeTool === "line" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([{ id: `line-${Date.now()}`, kind: "line", p1Id: pendingIds[0], p2Id: id }]);
      }
      return;
    }

    if (activeTool === "ray" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([{ id: `ray-${Date.now()}`, kind: "ray", p1Id: pendingIds[0], p2Id: id }]);
      }
      return;
    }

    if (activeTool === "midpoint" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([
          {
            id: `mid-${Date.now()}`,
            kind: "midpoint",
            p1Id: pendingIds[0],
            p2Id: id,
            label: nextPointLabel(scene.objects),
          },
        ]);
      }
      return;
    }

    if (activeTool === "perpendicular-bisector" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([
          {
            id: `pb-${Date.now()}`,
            kind: "perpendicular-bisector",
            p1Id: pendingIds[0],
            p2Id: id,
            label: "中垂线",
          },
        ]);
      }
      return;
    }

    if (activeTool === "circle-two-points" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([
          {
            id: `cir-${Date.now()}`,
            kind: "circle-two-points",
            centerId: pendingIds[0],
            edgePointId: id,
          },
        ]);
      }
      return;
    }

    if (activeTool === "circle-radius" && isPt) {
      const r = Math.max(0.2, Math.min(30, Number(circleRadiusInput) || 2.5));
      addObjects([
        {
          id: `cirr-${Date.now()}`,
          kind: "circle-radius",
          centerId: id,
          radius: r,
          label: `r=${r}`,
        },
      ]);
      return;
    }

    if (activeTool === "polygon" && isPt) {
      if (!pendingIds.includes(id)) {
        setPendingIds([...pendingIds, id]);
      }
      return;
    }

    if (activeTool === "angle-bisector" && isPt) {
      const next = [...pendingIds, id];
      if (next.length < 3) setPendingIds(next);
      else {
        addObjects([
          {
            id: `ab-${Date.now()}`,
            kind: "angle-bisector",
            p1Id: next[0],
            vertexId: next[1],
            p3Id: next[2],
            label: "角平分线",
          },
        ]);
      }
      return;
    }

    if ((activeTool === "perpendicular-line" || activeTool === "parallel-line")) {
      if (pendingIds.length === 0 && isPt) {
        setPendingIds([id]);
      } else if (pendingIds.length === 1 && isLineLike(entry)) {
        addObjects([
          {
            id: `${activeTool}-${Date.now()}`,
            kind: activeTool,
            pointId: pendingIds[0],
            lineId: id,
            label: activeTool === "perpendicular-line" ? "垂线" : "平行线",
          },
        ]);
      }
      return;
    }

    if (activeTool === "intersection" && isIntersectable(entry)) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        const lbl1 = nextPointLabel(scene.objects);
        const firstEntry = solved.byId.get(pendingIds[0]);
        const needsTwo =
          firstEntry?.value?.type === "circle" || entry.value?.type === "circle";
        const newObjs: DynamicGeoObject[] = [
          {
            id: `int0-${Date.now()}`,
            kind: "intersection",
            obj1Id: pendingIds[0],
            obj2Id: id,
            index: 0,
            label: lbl1,
          },
        ];
        if (needsTwo) {
          newObjs.push({
            id: `int1-${Date.now() + 1}`,
            kind: "intersection",
            obj1Id: pendingIds[0],
            obj2Id: id,
            index: 1,
            label: `${lbl1}'`,
          });
        }
        addObjects(newObjs);
      }
      return;
    }

    if (activeTool === "translated") {
      if (pendingIds.length === 0 && isTransformable(entry)) {
        setPendingIds([id]);
      } else if (pendingIds.length === 1 && isPt) {
        setPendingIds([...pendingIds, id]);
      } else if (pendingIds.length === 2 && isPt) {
        addObjects([
          {
            id: `tr-${Date.now()}`,
            kind: "translated",
            sourceId: pendingIds[0],
            fromId: pendingIds[1],
            toId: id,
            label: "平移像",
          },
        ]);
      }
      return;
    }

    if (activeTool === "rotated") {
      if (pendingIds.length === 0 && isTransformable(entry)) {
        setPendingIds([id]);
      } else if (pendingIds.length === 1 && isPt) {
        addObjects([
          {
            id: `rot-${Date.now()}`,
            kind: "rotated",
            sourceId: pendingIds[0],
            centerId: id,
            angleDeg: rotateAngleDeg,
            label: `旋转 ${rotateAngleDeg}°`,
          },
        ]);
      }
      return;
    }

    if (activeTool === "reflected") {
      if (pendingIds.length === 0 && isTransformable(entry)) {
        setPendingIds([id]);
      } else if (pendingIds.length === 1 && isLineLike(entry)) {
        addObjects([
          {
            id: `ref-${Date.now()}`,
            kind: "reflected",
            sourceId: pendingIds[0],
            axisLineId: id,
            label: "轴对称像",
          },
        ]);
      }
      return;
    }

    if (activeTool === "measure-distance" && isPt) {
      if (pendingIds.length === 0) setPendingIds([id]);
      else if (pendingIds[0] !== id) {
        addObjects([
          {
            id: `md-${Date.now()}`,
            kind: "measure-distance",
            p1Id: pendingIds[0],
            p2Id: id,
          },
        ]);
      }
      return;
    }

    if (activeTool === "measure-angle" && isPt) {
      const next = [...pendingIds, id];
      if (next.length < 3) setPendingIds(next);
      else {
        addObjects([
          {
            id: `ma-${Date.now()}`,
            kind: "measure-angle",
            p1Id: next[0],
            vertexId: next[1],
            p3Id: next[2],
          },
        ]);
      }
      return;
    }

    if (activeTool === "measure-polygon" && entry.value?.type === "polygon") {
      addObjects([
        {
          id: `mp-${Date.now()}`,
          kind: "measure-polygon",
          polygonId: id,
          label: entry.object.kind === "polygon" ? entry.object.label : undefined,
        },
      ]);
    }
  };

  const handleCanvasPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (activeTool === "free-point" && !isReadonly) {
      const pt = clientToMath(e.clientX, e.clientY);
      if (pt) {
        const label = nextPointLabel(scene.objects);
        addObjects([
          { id: `pt-${Date.now()}`, kind: "free-point", x: pt.x, y: pt.y, label },
        ]);
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanOrigin({
      clientX: e.clientX,
      clientY: e.clientY,
      viewport: { ...state.viewport },
    });
  };

  const handleCanvasPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (draggingPointId && !isReadonly) {
      const pt = clientToMath(e.clientX, e.clientY);
      if (!pt) return;
      const nextObjects = scene.objects.map((o) =>
        o.id === draggingPointId && o.kind === "free-point"
          ? { ...o, x: pt.x, y: pt.y }
          : o,
      );
      updateState((prev) => ({
        ...prev,
        dynamicScene: { objects: nextObjects } as unknown as Record<string, unknown>,
      }));
      return;
    }

    if (panOrigin && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dxPx = e.clientX - panOrigin.clientX;
      const dyPx = e.clientY - panOrigin.clientY;
      const xSpan = panOrigin.viewport.xMax - panOrigin.viewport.xMin;
      const ySpan = panOrigin.viewport.yMax - panOrigin.viewport.yMin;
      const dxMath = (-dxPx / rect.width) * xSpan;
      const dyMath = (dyPx / rect.height) * ySpan;
      updateState((prev) => ({
        ...prev,
        viewport: {
          xMin: Number((panOrigin.viewport.xMin + dxMath).toFixed(2)),
          xMax: Number((panOrigin.viewport.xMax + dxMath).toFixed(2)),
          yMin: Number((panOrigin.viewport.yMin + dyMath).toFixed(2)),
          yMax: Number((panOrigin.viewport.yMax + dyMath).toFixed(2)),
        },
      }));
    }
  };

  const handleCanvasPointerUp = () => {
    setDraggingPointId(null);
    setPanOrigin(null);
  };

  const handleZoom = (factor: number) => {
    updateState((prev) => {
      const cx = (prev.viewport.xMin + prev.viewport.xMax) / 2;
      const cy = (prev.viewport.yMin + prev.viewport.yMax) / 2;
      const halfW = Math.min(80, Math.max(1, ((prev.viewport.xMax - prev.viewport.xMin) / 2) * factor));
      const halfH = Math.min(80, Math.max(1, ((prev.viewport.yMax - prev.viewport.yMin) / 2) * factor));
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
  };

  const handleWheel = (e: WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    handleZoom(e.deltaY > 0 ? 1.15 : 0.85);
  };

  const handleApplyPreset = (presetId: GeometryPresetId) => {
    if (isReadonly) return;
    setPendingIds([]);
    setSelectedId(null);
    setUndoStack((u) => [...u.slice(-30), scene]);
    setRedoStack([]);
    const next = getGeometryPresetState(presetId);
    setState(next);
    onStateChange?.(next);
  };

  const handleDeleteObject = (id: string) => {
    if (isReadonly) return;
    commitScene(
      { objects: scene.objects.filter((o) => o.id !== id) },
      true,
    );
    if (selectedId === id) setSelectedId(null);
  };

  const activeToolMeta = GEO_TOOLS.find((t) => t.id === activeTool) ?? GEO_TOOLS[0];
  const measurementEntries = solved.entries.filter(
    (e) =>
      e.defined &&
      (e.value?.type === "measure-distance" ||
        e.value?.type === "measure-angle" ||
        e.value?.type === "measure-polygon" ||
        (e.value?.type === "segment" && e.object.kind === "segment" && e.object.showLength)),
  );

  return (
    <div className="space-y-3" data-testid="geometry-function-board-plugin">
      {/* 经典 K12 几何教学预设栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="几何教学预设">
          {GEOMETRY_BOARD_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              size="sm"
              variant={state.presetId === preset.id ? "secondary" : "outline"}
              disabled={isReadonly}
              data-testid={`geo-preset-${preset.id}`}
              onClick={() => handleApplyPreset(preset.id)}
              className="h-7 px-2.5 text-xs"
            >
              {preset.labelZh}
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          {!isReadonly ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={undoStack.length === 0}
                data-testid="geo-undo-btn"
                onClick={handleUndo}
                className="h-7 gap-1 px-2 text-xs"
              >
                <Undo2 className="size-3.5" />
                <span>撤销</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={redoStack.length === 0}
                data-testid="geo-redo-btn"
                onClick={handleRedo}
                className="h-7 gap-1 px-2 text-xs"
              >
                <Redo2 className="size-3.5" />
                <span>重做</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="geo-clear-btn"
                onClick={handleClearCanvas}
                className="h-7 gap-1 px-2 text-xs text-red"
              >
                <Trash2 className="size-3.5" />
                <span>清空</span>
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {/* 尺规作图、几何变换与度量工具栏 */}
      {!isReadonly ? (
        <Paper stock="paper" seed="geo-toolbar" className="space-y-2 p-2.5">
          <div className="flex flex-wrap gap-1" role="group" aria-label="尺规作图工具栏">
            {GEO_TOOLS.map((tool) => {
              const active = activeTool === tool.id;
              return (
                <Button
                  key={tool.id}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  aria-pressed={active}
                  data-testid={`geo-tool-${tool.id}`}
                  onClick={() => {
                    setActiveTool(tool.id);
                    setPendingIds([]);
                  }}
                  className={`h-7 px-2 text-xs ${active ? "border-ink-you font-bold" : ""}`}
                >
                  {tool.label}
                </Button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span>
              当前工具：<strong className="text-ink">{activeToolMeta.label}</strong> — {activeToolMeta.hint}
              {pendingIds.length > 0 ? `（已选 ${pendingIds.length} 项）` : ""}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {activeTool === "circle-radius" ? (
                <label className="flex items-center gap-1">
                  <span>定半径 r=</span>
                  <Input
                    type="number"
                    step="0.5"
                    min="0.2"
                    max="30"
                    value={circleRadiusInput}
                    onChange={(e) => setCircleRadiusInput(e.target.value)}
                    className="h-6 w-16 font-mono text-xs"
                  />
                </label>
              ) : null}
              {activeTool === "rotated" ? (
                <label className="flex items-center gap-1">
                  <span>旋转角</span>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={5}
                    value={rotateAngleDeg}
                    onChange={(e) => setRotateAngleDeg(Number(e.target.value))}
                    className="w-24 accent-ink-you"
                  />
                  <span className="font-mono font-bold text-ink">{rotateAngleDeg}°</span>
                </label>
              ) : null}
              {activeTool === "polygon" && pendingIds.length >= 3 ? (
                <Button
                  type="button"
                  size="sm"
                  data-testid="geo-finish-polygon-btn"
                  onClick={() =>
                    addObjects([
                      {
                        id: `poly-${Date.now()}`,
                        kind: "polygon",
                        pointIds: pendingIds,
                        label: `多边形`,
                        showMetrics: true,
                      },
                    ])
                  }
                  className="h-6 px-2 text-xs"
                >
                  闭合多边形（{pendingIds.length} 顶点）
                </Button>
              ) : null}
            </div>
          </div>
        </Paper>
      ) : null}

      {/* 主区域：宽幅动态几何画布 + 下方双栏度量与对象控制区 */}
      <div className="space-y-4">
        <div className="overflow-hidden rounded-sm border border-line-soft bg-paper">
          <div className="flex items-center justify-between border-b border-line-soft bg-paper-shade/40 px-3 py-1.5">
            <span
              data-testid="geo-canvas-status-bar"
              className="truncate font-mono text-xs text-ink-muted tabular-nums"
            >
              {scene.objects.length === 0 && state.functions.length > 0
                ? (() => {
                    const presetMeta = GEOMETRY_BOARD_PRESETS.find((p) => p.id === state.presetId);
                    const exprSummary = state.functions
                      .filter((fn) => fn.visible)
                      .map((fn) => `y = ${fn.expression}`)
                      .join("  |  ");
                    return `函数预设模式${presetMeta ? `（${presetMeta.labelZh}）` : ""} · ${exprSummary || `${state.functions.length} 条函数曲线`} · 拖动下方参数滑块实时重绘`;
                  })()
                : `对象数 ${scene.objects.length} · 拖动自由点实时联动重算`}
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant={showGrid ? "secondary" : "ghost"}
                aria-label="切换坐标网格"
                onClick={() => setShowGrid((g) => !g)}
                className="size-7 p-0"
              >
                <Grid3X3 className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="放大"
                onClick={() => handleZoom(0.8)}
                className="size-7 p-0"
              >
                <ZoomIn className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="缩小"
                onClick={() => handleZoom(1.25)}
                className="size-7 p-0"
              >
                <ZoomOut className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="复位视图"
                onClick={() =>
                  updateState((prev) => ({
                    ...prev,
                    viewport:
                      prev.presetId !== "custom"
                        ? getGeometryPresetState(prev.presetId).viewport
                        : { xMin: -7, xMax: 7, yMin: -5, yMax: 5.5 },
                  }))
                }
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
            data-testid="geo-svg-canvas"
            className="mx-auto block h-[440px] max-h-[54vh] w-full touch-none select-none"
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerLeave={handleCanvasPointerUp}
            onWheel={handleWheel}
          >
            {/* 严格对齐坐标网格 */}
            {showGrid ? (
              <g>
                {gridTicks.xs.map((x) => {
                  const sx = toSvgX(x);
                  return (
                    <line
                      key={`gx-${x}`}
                      x1={sx}
                      y1={0}
                      x2={sx}
                      y2={SVG_HEIGHT}
                      stroke="var(--ll-line-soft, #d4cec2)"
                      strokeWidth={Math.abs(x) < 1e-6 ? 1.4 : 0.65}
                      strokeOpacity={Math.abs(x) < 1e-6 ? 0.85 : 0.5}
                    />
                  );
                })}
                {gridTicks.ys.map((y) => {
                  const sy = toSvgY(y);
                  return (
                    <line
                      key={`gy-${y}`}
                      x1={0}
                      y1={sy}
                      x2={SVG_WIDTH}
                      y2={sy}
                      stroke="var(--ll-line-soft, #d4cec2)"
                      strokeWidth={Math.abs(y) < 1e-6 ? 1.4 : 0.65}
                      strokeOpacity={Math.abs(y) < 1e-6 ? 0.85 : 0.5}
                    />
                  );
                })}
              </g>
            ) : null}

            {/* 兼容旧版函数曲线渲染 */}
            {legacyCurves.map(({ fn, paths }) => (
              <g key={fn.id}>
                {paths.map((d, i) => (
                  <path
                    key={i}
                    d={d}
                    fill="none"
                    stroke={CURVE_STROKE_VARS[fn.color]}
                    strokeWidth={2.2}
                  />
                ))}
              </g>
            ))}

            {/* 1. 多边形面层 */}
            {solved.entries.map((entry) => {
              if (!entry.defined || entry.value?.type !== "polygon") return null;
              const ptsStr = entry.value.points
                .map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`)
                .join(" ");
              const isTransformed =
                entry.object.kind === "translated" ||
                entry.object.kind === "rotated" ||
                entry.object.kind === "reflected";
              return (
                <polygon
                  key={entry.object.id}
                  points={ptsStr}
                  fill={isTransformed ? "var(--ll-marker, #d96b38)" : "var(--ll-ink-you, #2b5b84)"}
                  fillOpacity={0.14}
                  stroke={isTransformed ? "var(--ll-marker, #d96b38)" : "var(--ll-ink-you, #2b5b84)"}
                  strokeWidth={2}
                  className="cursor-pointer"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleObjectClick(entry);
                  }}
                />
              );
            })}

            {/* 2. 圆层 */}
            {solved.entries.map((entry) => {
              if (!entry.defined || entry.value?.type !== "circle") return null;
              const cx = toSvgX(entry.value.center.x);
              const cy = toSvgY(entry.value.center.y);
              const rx =
                (entry.value.radius / (state.viewport.xMax - state.viewport.xMin)) * SVG_WIDTH;
              const ry =
                (entry.value.radius / (state.viewport.yMax - state.viewport.yMin)) * SVG_HEIGHT;
              return (
                <ellipse
                  key={entry.object.id}
                  cx={cx}
                  cy={cy}
                  rx={Math.max(1, rx)}
                  ry={Math.max(1, ry)}
                  fill="none"
                  stroke="var(--ll-green, #2f7d4d)"
                  strokeWidth={1.9}
                  className="cursor-pointer"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleObjectClick(entry);
                  }}
                />
              );
            })}

            {/* 3. 直线、射线、线段层 */}
            {solved.entries.map((entry) => {
              if (!entry.defined || !entry.value) return null;
              const isSelected =
                selectedId === entry.object.id || pendingIds.includes(entry.object.id);

              if (entry.value.type === "line") {
                const clipped = clipInfiniteLine(entry.value.line, state.viewport);
                if (!clipped) return null;
                const isAux =
                  entry.object.kind === "perpendicular-bisector" ||
                  entry.object.kind === "angle-bisector" ||
                  entry.object.kind === "perpendicular-line" ||
                  entry.object.kind === "parallel-line";
                return (
                  <line
                    key={entry.object.id}
                    x1={toSvgX(clipped[0].x)}
                    y1={toSvgY(clipped[0].y)}
                    x2={toSvgX(clipped[1].x)}
                    y2={toSvgY(clipped[1].y)}
                    stroke={isSelected ? "var(--ll-red, #c94a3c)" : isAux ? "var(--ll-marker, #d96b38)" : "var(--ll-ink-you, #2b5b84)"}
                    strokeWidth={isSelected ? 2.6 : 1.6}
                    strokeDasharray={isAux ? "6 4" : undefined}
                    className="cursor-pointer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleObjectClick(entry);
                    }}
                  />
                );
              }

              if (entry.value.type === "ray") {
                const dx = entry.value.through.x - entry.value.origin.x;
                const dy = entry.value.through.y - entry.value.origin.y;
                const len = Math.hypot(dx, dy) || 1;
                const far = {
                  x: entry.value.origin.x + (dx / len) * 200,
                  y: entry.value.origin.y + (dy / len) * 200,
                };
                return (
                  <line
                    key={entry.object.id}
                    x1={toSvgX(entry.value.origin.x)}
                    y1={toSvgY(entry.value.origin.y)}
                    x2={toSvgX(far.x)}
                    y2={toSvgY(far.y)}
                    stroke={isSelected ? "var(--ll-red, #c94a3c)" : "var(--ll-ink-you, #2b5b84)"}
                    strokeWidth={isSelected ? 2.6 : 2}
                    className="cursor-pointer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleObjectClick(entry);
                    }}
                  />
                );
              }

              if (entry.value.type === "segment") {
                const x1 = toSvgX(entry.value.p1.x);
                const y1 = toSvgY(entry.value.p1.y);
                const x2 = toSvgX(entry.value.p2.x);
                const y2 = toSvgY(entry.value.p2.y);
                return (
                  <g
                    key={entry.object.id}
                    className="cursor-pointer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleObjectClick(entry);
                    }}
                  >
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={isSelected ? "var(--ll-red, #c94a3c)" : "var(--ll-ink, #23201c)"}
                      strokeWidth={isSelected ? 2.8 : 2}
                    />
                    {entry.object.kind === "segment" && entry.object.showLength ? (
                      <text
                        x={(x1 + x2) / 2 + 4}
                        y={(y1 + y2) / 2 - 5}
                        fontSize={10.5}
                        fill="var(--ll-ink, #23201c)"
                        className="font-mono font-bold"
                      >
                        {entry.object.label ? `${entry.object.label}=` : ""}
                        {formatNum(entry.value.length)}
                      </text>
                    ) : null}
                  </g>
                );
              }
              return null;
            })}

            {/* 4. 度量标注层 */}
            {solved.entries.map((entry) => {
              if (!entry.defined || !entry.value) return null;
              if (entry.value.type === "measure-angle") {
                const vx = toSvgX(entry.value.vertex.x);
                const vy = toSvgY(entry.value.vertex.y);
                return (
                  <g key={entry.object.id}>
                    <circle
                      cx={vx}
                      cy={vy}
                      r={16}
                      fill="var(--ll-marker, #d96b38)"
                      fillOpacity={0.14}
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth={1}
                    />
                    <text
                      x={vx + 18}
                      y={vy - 6}
                      fontSize={11}
                      fill="var(--ll-marker, #d96b38)"
                      className="font-mono font-bold"
                    >
                      {formatNum(entry.value.angleDeg)}°
                    </text>
                  </g>
                );
              }
              if (entry.value.type === "measure-distance") {
                const mx = (toSvgX(entry.value.p1.x) + toSvgX(entry.value.p2.x)) / 2;
                const my = (toSvgY(entry.value.p1.y) + toSvgY(entry.value.p2.y)) / 2;
                return (
                  <g key={entry.object.id}>
                    <line
                      x1={toSvgX(entry.value.p1.x)}
                      y1={toSvgY(entry.value.p1.y)}
                      x2={toSvgX(entry.value.p2.x)}
                      y2={toSvgY(entry.value.p2.y)}
                      stroke="var(--ll-green, #2f7d4d)"
                      strokeWidth={1.2}
                      strokeDasharray="3 3"
                    />
                    <text
                      x={mx + 4}
                      y={my - 4}
                      fontSize={10.5}
                      fill="var(--ll-green, #2f7d4d)"
                      className="font-mono font-bold"
                    >
                      {entry.object.label ? `${entry.object.label}=` : "d="}
                      {formatNum(entry.value.distance)}
                    </text>
                  </g>
                );
              }
              return null;
            })}

            {/* 5. 点层（最顶层，自由点可拖动） */}
            {solved.entries.map((entry) => {
              if (!entry.defined || entry.value?.type !== "point") return null;
              const sx = toSvgX(entry.value.point.x);
              const sy = toSvgY(entry.value.point.y);
              const isFree = entry.object.kind === "free-point";
              const isSelected =
                selectedId === entry.object.id || pendingIds.includes(entry.object.id);
              const label = "label" in entry.object ? entry.object.label : "";

              return (
                <g
                  key={entry.object.id}
                  data-testid={`geo-point-${entry.object.id}`}
                  className={isFree && activeTool === "move" ? "cursor-move" : "cursor-pointer"}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    if (isFree && activeTool === "move" && !isReadonly) {
                      setUndoStack((u) => [...u.slice(-30), scene]);
                      setRedoStack([]);
                      setDraggingPointId(entry.object.id);
                    }
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleObjectClick(entry);
                  }}
                >
                  <circle
                    cx={sx}
                    cy={sy}
                    r={isSelected ? 7.5 : isFree ? 5.8 : 4.5}
                    fill={
                      isSelected
                        ? "var(--ll-red, #c94a3c)"
                        : isFree
                          ? "var(--ll-ink-you, #2b5b84)"
                          : "var(--ll-marker, #d96b38)"
                    }
                    stroke="var(--ll-paper, #f7f4ec)"
                    strokeWidth={1.8}
                  />
                  {label ? (
                    <text
                      x={sx + 8}
                      y={sy - 7}
                      fontSize={11.5}
                      fontWeight="bold"
                      fill="var(--ll-ink, #23201c)"
                      className="font-mono"
                    >
                      {label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>

        {/* 下方宽屏双栏：实时度量与参数滑块 + 对象列表 */}
        <div
          data-testid="geo-controls-panel"
          className="grid grid-cols-1 gap-3 lg:grid-cols-2"
        >
          {/* 兼容旧版参数滑块（如二次函数预设的 a/b/c） */}
          {state.parameters.length > 0 ? (
            <Paper stock="paper" seed="geo-legacy-params" className="space-y-2 p-3">
              <div className="text-xs font-bold text-ink">动态参数调节</div>
              {state.parameters.map((param) => (
                <div key={param.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span>{param.name}</span>
                    <span className="font-bold tabular-nums">{param.value}</span>
                  </div>
                  <input
                    type="range"
                    disabled={isReadonly}
                    data-testid={`geo-param-${param.name}`}
                    min={param.min}
                    max={param.max}
                    step={param.step}
                    value={param.value}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      updateState((prev) => ({
                        ...prev,
                        parameters: prev.parameters.map((p) =>
                          p.name === param.name ? { ...p, value: val } : p,
                        ),
                      }));
                    }}
                    className="w-full accent-ink-you"
                  />
                </div>
              ))}
            </Paper>
          ) : null}

          {/* 实时度量读数卡 */}
          <Paper
            stock="paper"
            rules="none"
            seed="geo-measurements"
            data-testid="geo-measurements-panel"
            className="space-y-2 p-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-ink">实时几何度量</span>
              <Badge variant="outline" className="text-xs tabular-nums">
                {measurementEntries.length} 项
              </Badge>
            </div>
            {measurementEntries.length === 0 ? (
              <p className="text-xs text-ink-muted">
                使用上方「测距离」「测角度」「测周长面积」工具点击图形即可实时标注。
              </p>
            ) : (
              <div className="space-y-1.5">
                {measurementEntries.map((entry) => {
                  const val = entry.value!;
                  if (val.type === "measure-distance") {
                    return (
                      <div
                        key={entry.object.id}
                        className="flex items-center justify-between rounded-sm border border-line-soft bg-paper/75 px-2.5 py-1.5 font-mono text-xs"
                      >
                        <span>{entry.object.label || "距离"}</span>
                        <strong className="tabular-nums">{formatNum(val.distance)}</strong>
                      </div>
                    );
                  }
                  if (val.type === "measure-angle") {
                    return (
                      <div
                        key={entry.object.id}
                        className="flex items-center justify-between rounded-sm border border-line-soft bg-paper/75 px-2.5 py-1.5 font-mono text-xs"
                      >
                        <span>{entry.object.label || "夹角"}</span>
                        <strong className="tabular-nums">{formatNum(val.angleDeg)}°</strong>
                      </div>
                    );
                  }
                  if (val.type === "measure-polygon") {
                    return (
                      <div
                        key={entry.object.id}
                        className="space-y-0.5 rounded-sm border border-line-soft bg-paper/75 px-2.5 py-1.5 font-mono text-xs"
                      >
                        <div className="font-bold text-ink">
                          {entry.object.label || "多边形"}
                        </div>
                        <div className="flex items-center justify-between text-ink-soft tabular-nums">
                          <span>周长 C = {formatNum(val.perimeter)}</span>
                          <span>面积 S = {formatNum(val.area)}</span>
                        </div>
                      </div>
                    );
                  }
                  if (val.type === "segment") {
                    return (
                      <div
                        key={entry.object.id}
                        className="flex items-center justify-between rounded-sm border border-line-soft bg-paper/75 px-2.5 py-1.5 font-mono text-xs"
                      >
                        <span>线段 {entry.object.label || entry.object.id}</span>
                        <strong className="tabular-nums">{formatNum(val.length)}</strong>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            )}
          </Paper>

          {/* 构造对象列表 */}
          <Paper stock="paper" seed="geo-objects" className="space-y-2 p-3">
            <div className="text-xs font-bold text-ink">构造依赖对象列表</div>
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {solved.entries.map((entry) => {
                const label =
                  "label" in entry.object && entry.object.label
                    ? entry.object.label
                    : entry.object.id;
                const coordText =
                  entry.defined && entry.value?.type === "point"
                    ? `(${formatNum(entry.value.point.x)}, ${formatNum(entry.value.point.y)})`
                    : entry.defined
                      ? entry.object.kind
                      : "未定义";
                return (
                  <div
                    key={entry.object.id}
                    className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-2 py-1 text-xs"
                  >
                    <span className="truncate font-mono text-ink">
                      <strong>{label}</strong>{" "}
                      <span className="text-ink-muted">{coordText}</span>
                    </span>
                    {!isReadonly ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`删除 ${label}`}
                        onClick={() => handleDeleteObject(entry.object.id)}
                        className="size-6 p-0 text-red"
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Paper>
        </div>
      </div>
    </div>
  );
}

export default GeometryFunctionBoardPlugin;
