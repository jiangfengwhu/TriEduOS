import {
  Activity,
  Check,
  Compass,
  FileText,
  FlaskConical,
  Layers,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOverlayA11y } from "../../lib/motion";
import {
  formatStemParameterSummary,
  serializeStemCanvasBlock,
  validateMafsExpression,
  type JsxGraphCanvasConfig,
  type JsxGraphElementSpec,
  type MafsCanvasConfig,
  type MatterPhysicsConfig,
  type StemLocale,
  type StemWorkbenchTab,
} from "./stemWorkbenchUtils";

const LazyMafsFunctionCanvas = lazy(() => import("./MafsFunctionCanvas"));
const LazyJsxGraphGeometryCanvas = lazy(() => import("./JsxGraphGeometryCanvas"));
const LazyMatterPhysicsCanvas = lazy(() => import("./MatterPhysicsCanvas"));

export interface StemWorkbenchDrawerProps {
  open: boolean;
  locale?: StemLocale;
  initialTab?: StemWorkbenchTab;
  onClose: () => void;
  onInsertBlock: (markdownBlock: string, kind: StemWorkbenchTab) => void;
  onInsertSummary: (summaryMarkdown: string, kind: StemWorkbenchTab) => void;
}

interface EditableMafsFn {
  id: string;
  expr: string;
  color: string;
  label: string;
}

interface EditableGeometryPoint {
  id: string;
  name: string;
  x: number;
  y: number;
}

const MAFS_COLOR_OPTIONS: Array<{ value: string; zh: string; en: string }> = [
  { value: "blue", zh: "蓝色", en: "Blue" },
  { value: "indigo", zh: "靛蓝", en: "Indigo" },
  { value: "green", zh: "翠绿", en: "Green" },
  { value: "orange", zh: "橙色", en: "Orange" },
  { value: "pink", zh: "粉红", en: "Pink" },
  { value: "red", zh: "红色", en: "Red" },
];

const MAFS_PRESETS: Array<{
  id: string;
  zh: string;
  en: string;
  titleZh: string;
  titleEn: string;
  viewBox: { x: [number, number]; y: [number, number] };
  functions: Array<{ expr: string; color: string; label: string }>;
}> = [
  {
    id: "quadratic",
    zh: "二次函数",
    en: "Quadratic",
    titleZh: "二次函数图像探究",
    titleEn: "Quadratic Function Exploration",
    viewBox: { x: [-5, 5], y: [-4, 6] },
    functions: [{ expr: "0.5*x^2 - 2", color: "blue", label: "f(x) = 0.5x^2 - 2" }],
  },
  {
    id: "trig",
    zh: "正弦波动",
    en: "Sine Wave",
    titleZh: "三角函数振幅与周期",
    titleEn: "Trigonometric Amplitude & Period",
    viewBox: { x: [-6, 6], y: [-3.5, 3.5] },
    functions: [
      { expr: "a * sin(x)", color: "blue", label: "f(x) = a·sin(x)" },
      { expr: "cos(x)", color: "green", label: "g(x) = cos(x)" },
    ],
  },
  {
    id: "linear-inverse",
    zh: "一次与反比例",
    en: "Linear & Inverse",
    titleZh: "一次函数与反比例函数交点",
    titleEn: "Linear & Inverse Function Intersections",
    viewBox: { x: [-6, 6], y: [-5, 5] },
    functions: [
      { expr: "x + 1", color: "indigo", label: "y = x + 1" },
      { expr: "2 / x", color: "orange", label: "y = 2/x" },
    ],
  },
];

const GEOMETRY_PRESETS: Array<{
  id: "triangle-circumcircle" | "circle-tangent" | "parabola-focus" | "custom";
  zh: string;
  en: string;
}> = [
  { id: "triangle-circumcircle", zh: "三角形外接圆", en: "Triangle Circumcircle" },
  { id: "circle-tangent", zh: "圆与切线", en: "Circle & Tangent" },
  { id: "parabola-focus", zh: "抛物线焦点准线", en: "Parabola Focus" },
  { id: "custom", zh: "自定义构图", en: "Custom Elements" },
];

const PHYSICS_PRESETS: Array<{
  id: NonNullable<MatterPhysicsConfig["preset"]>;
  zh: string;
  en: string;
  defaultAngle: number;
  defaultFriction: number;
  defaultGravity: number;
}> = [
  {
    id: "inclined-plane",
    zh: "斜面滑块受力",
    en: "Inclined Plane",
    defaultAngle: 25,
    defaultFriction: 0.08,
    defaultGravity: 1.0,
  },
  {
    id: "elastic-collision",
    zh: "2D 弹性碰撞",
    en: "Elastic Collision",
    defaultAngle: 0,
    defaultFriction: 0,
    defaultGravity: 1.0,
  },
  {
    id: "pendulum",
    zh: "单摆简谐运动",
    en: "Simple Pendulum",
    defaultAngle: 35,
    defaultFriction: 0.02,
    defaultGravity: 1.0,
  },
];

export default function StemWorkbenchDrawer({
  open,
  locale = "zh-CN",
  initialTab = "mafs",
  onClose,
  onInsertBlock,
  onInsertSummary,
}: StemWorkbenchDrawerProps) {
  const isEn = locale === "en";
  const [activeTab, setActiveTab] = useState<StemWorkbenchTab>(initialTab);

  // Mafs state
  const [mafsTitle, setMafsTitle] = useState(
    isEn ? "Quadratic Function Exploration" : "二次函数图像探究",
  );
  const [mafsFunctions, setMafsFunctions] = useState<EditableMafsFn[]>([
    { id: "fn-1", expr: "0.5*x^2 - 2", color: "blue", label: "f(x) = 0.5x^2 - 2" },
  ]);
  const [mafsXMin, setMafsXMin] = useState(-5);
  const [mafsXMax, setMafsXMax] = useState(5);
  const [mafsYMin, setMafsYMin] = useState(-4);
  const [mafsYMax, setMafsYMax] = useState(6);
  const [mafsPoint, setMafsPoint] = useState<{ x: number; y: number; firstY: number }>({
    x: 1,
    y: 1,
    firstY: -1.5,
  });

  // JSXGraph state
  const [geoTitle, setGeoTitle] = useState(
    isEn ? "Interactive Geometry Board" : "动态平面几何画板",
  );
  const [geoMode, setGeoMode] = useState<
    "triangle-circumcircle" | "circle-tangent" | "parabola-focus" | "custom"
  >("triangle-circumcircle");
  const [geoAxis, setGeoAxis] = useState(true);
  const [geoGrid, setGeoGrid] = useState(true);
  const [geoBound, setGeoBound] = useState(5);
  const [geoConnectPolygon, setGeoConnectPolygon] = useState(true);
  const [geoShowCircle, setGeoShowCircle] = useState(false);
  const [geoPoints, setGeoPoints] = useState<EditableGeometryPoint[]>([
    { id: "pA", name: "A", x: -2, y: -1 },
    { id: "pB", name: "B", x: 3, y: -1 },
    { id: "pC", name: "C", x: 0.5, y: 2.5 },
  ]);
  const [geoSnapshotPoints, setGeoSnapshotPoints] = useState<
    Array<{ name: string; x: number; y: number }>
  >([]);

  // Matter physics state
  const [physTitle, setPhysTitle] = useState(
    isEn ? "Inclined Plane Force Simulation" : "斜面滑块受力分析仿真",
  );
  const [physPreset, setPhysPreset] =
    useState<NonNullable<MatterPhysicsConfig["preset"]>>("inclined-plane");
  const [physAngleDeg, setPhysAngleDeg] = useState(25);
  const [physFriction, setPhysFriction] = useState(0.08);
  const [physGravity, setPhysGravity] = useState(1.0);
  const [physTelemetry, setPhysTelemetry] = useState<{ speed: number; x: number; y: number }>({
    speed: 0,
    x: 0,
    y: 0,
  });

  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  useOverlayA11y({ open, onClose, panelRef: drawerPanelRef });

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const mafsValidations = useMemo(
    () => mafsFunctions.map((fn) => validateMafsExpression(fn.expr, locale)),
    [mafsFunctions, locale],
  );
  const mafsAllValid = useMemo(
    () =>
      mafsFunctions.length > 0 &&
      mafsValidations.every((v) => v.valid) &&
      mafsXMin < mafsXMax &&
      mafsYMin < mafsYMax,
    [mafsFunctions.length, mafsValidations, mafsXMin, mafsXMax, mafsYMin, mafsYMax],
  );

  const mafsConfig = useMemo<MafsCanvasConfig>(
    () => ({
      title: mafsTitle.trim() || undefined,
      viewBox: {
        x: [Math.min(mafsXMin, mafsXMax - 1), Math.max(mafsXMax, mafsXMin + 1)],
        y: [Math.min(mafsYMin, mafsYMax - 1), Math.max(mafsYMax, mafsYMin + 1)],
      },
      functions: mafsFunctions.map((fn) => ({
        expr: fn.expr.trim(),
        color: fn.color,
        label: fn.label.trim() || undefined,
      })),
      movablePoint: {
        initial: [Number(mafsPoint.x.toFixed(2)), Number(mafsPoint.y.toFixed(2))],
      },
      height: 280,
    }),
    [mafsTitle, mafsXMin, mafsXMax, mafsYMin, mafsYMax, mafsFunctions, mafsPoint.x, mafsPoint.y],
  );

  // Preview config keeps initial movable point stable while dragging so Mafs doesn't jump
  const mafsPreviewConfig = useMemo<MafsCanvasConfig>(
    () => ({
      title: mafsTitle.trim() || undefined,
      viewBox: {
        x: [Math.min(mafsXMin, mafsXMax - 1), Math.max(mafsXMax, mafsXMin + 1)],
        y: [Math.min(mafsYMin, mafsYMax - 1), Math.max(mafsYMax, mafsYMin + 1)],
      },
      functions: mafsFunctions.map((fn) => ({
        expr: fn.expr.trim() || "0",
        color: fn.color,
        label: fn.label.trim() || undefined,
      })),
      height: 270,
    }),
    [mafsTitle, mafsXMin, mafsXMax, mafsYMin, mafsYMax, mafsFunctions],
  );

  const jsxGraphConfig = useMemo<JsxGraphCanvasConfig>(() => {
    const bound = Math.max(2, Math.min(20, Math.abs(geoBound) || 5));
    const base: JsxGraphCanvasConfig = {
      title: geoTitle.trim() || undefined,
      boundingbox: [-bound, bound, bound, -bound],
      axis: geoAxis,
      grid: geoGrid,
      height: 290,
    };
    if (geoMode !== "custom") {
      return { ...base, preset: geoMode };
    }
    const elements: JsxGraphElementSpec[] = geoPoints.map((pt) => ({
      type: "point",
      id: pt.id,
      parents: [pt.x, pt.y],
      attrs: { name: pt.name || pt.id, color: "#4f46e5" },
    }));
    if (geoConnectPolygon && geoPoints.length >= 3) {
      elements.push({
        type: "polygon",
        parents: geoPoints.map((p) => p.id),
        attrs: {
          borders: { strokeColor: "#4f46e5", strokeWidth: 2 },
          fillColor: "#6366f1",
          fillOpacity: 0.1,
        },
      });
    } else if (geoPoints.length >= 2) {
      elements.push({
        type: "segment",
        parents: [geoPoints[0].id, geoPoints[1].id],
        attrs: { strokeColor: "#4f46e5", strokeWidth: 2 },
      });
    }
    if (geoShowCircle && geoPoints.length >= 2) {
      elements.push({
        type: "circle",
        parents: [geoPoints[0].id, geoPoints[1].id],
        attrs: { strokeColor: "#059669", strokeWidth: 1.5, dash: 2 },
      });
    }
    return { ...base, elements };
  }, [geoTitle, geoBound, geoAxis, geoGrid, geoMode, geoPoints, geoConnectPolygon, geoShowCircle]);

  const jsxGraphInsertConfig = useMemo<JsxGraphCanvasConfig>(() => {
    if (geoSnapshotPoints.length === 0) return jsxGraphConfig;
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const byName = new Map<string, [number, number]>();
    for (const pt of geoSnapshotPoints) {
      if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        byName.set(pt.name, [round2(pt.x), round2(pt.y)]);
      }
    }
    if (byName.size === 0) return jsxGraphConfig;

    if (geoMode === "custom" && jsxGraphConfig.elements) {
      const updatedElements = jsxGraphConfig.elements.map((el) => {
        if (el.type !== "point") return el;
        const label = typeof el.attrs?.name === "string" ? el.attrs.name : el.id;
        const snap = label ? byName.get(label) : undefined;
        if (!snap) return el;
        return { ...el, parents: [snap[0], snap[1]] };
      });
      return { ...jsxGraphConfig, elements: updatedElements };
    }

    const presetPoints: Record<string, [number, number]> = {};
    for (const [name, coords] of byName.entries()) {
      presetPoints[name] = coords;
    }
    return { ...jsxGraphConfig, presetPoints };
  }, [geoMode, geoSnapshotPoints, jsxGraphConfig]);

  const matterConfig = useMemo<MatterPhysicsConfig>(
    () => ({
      title: physTitle.trim() || undefined,
      preset: physPreset,
      angleDeg: physAngleDeg,
      friction: physFriction,
      gravity: physGravity,
      height: 270,
    }),
    [physTitle, physPreset, physAngleDeg, physFriction, physGravity],
  );

  if (!open) return null;

  const activeConfig =
    activeTab === "mafs"
      ? mafsConfig
      : activeTab === "jsxgraph"
        ? jsxGraphInsertConfig
        : matterConfig;

  const canInsert = activeTab !== "mafs" || mafsAllValid;

  function handleInsertCanvasBlock() {
    if (!canInsert) return;
    const block = serializeStemCanvasBlock(activeTab, activeConfig);
    onInsertBlock(block, activeTab);
    onClose();
  }

  function handleInsertSummary() {
    if (!canInsert) return;
    const summary = formatStemParameterSummary(activeTab, activeConfig, locale, {
      mafsPoint,
      geometryPoints: geoSnapshotPoints,
      physicsTelemetry: physTelemetry,
    });
    onInsertSummary(summary, activeTab);
    onClose();
  }

  function applyMafsPreset(preset: (typeof MAFS_PRESETS)[number]) {
    setMafsTitle(isEn ? preset.titleEn : preset.titleZh);
    setMafsXMin(preset.viewBox.x[0]);
    setMafsXMax(preset.viewBox.x[1]);
    setMafsYMin(preset.viewBox.y[0]);
    setMafsYMax(preset.viewBox.y[1]);
    setMafsFunctions(
      preset.functions.map((f, idx) => ({
        id: `fn-${preset.id}-${idx}`,
        expr: f.expr,
        color: f.color,
        label: f.label,
      })),
    );
  }

  function addMafsFunction() {
    if (mafsFunctions.length >= 4) return;
    const nextIdx = mafsFunctions.length;
    const palette = ["blue", "green", "orange", "pink"];
    setMafsFunctions((prev) => [
      ...prev,
      {
        id: `fn-${Date.now()}`,
        expr: "x",
        color: palette[nextIdx % palette.length],
        label: `g${nextIdx}(x) = x`,
      },
    ]);
  }

  function addGeoPoint() {
    if (geoPoints.length >= 6) return;
    const letter = String.fromCharCode(65 + geoPoints.length);
    setGeoPoints((prev) => [
      ...prev,
      { id: `p${letter}-${Date.now()}`, name: letter, x: 1, y: 1 },
    ]);
  }

  const inputClass =
    "w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-emerald-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1";

  const drawerContent = (
    <div
      className="k12-backdrop-enter fixed inset-0 z-[100] flex h-[100dvh] w-screen items-end justify-end bg-slate-900/45 backdrop-blur-[2px] md:items-stretch"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? "Interactive STEM Canvas Workbench" : "交互式 STEM 学科画板"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={drawerPanelRef}
        tabIndex={-1}
        className="k12-drawer-enter-right flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-[var(--surface-border)] bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset md:h-[100dvh] md:max-h-[100dvh] md:max-w-2xl md:rounded-l-2xl md:rounded-tr-none md:border-l md:border-t-0"
      >
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
              <Layers className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-bold text-[var(--ink-primary)] sm:text-base">
                {isEn ? "STEM Interactive Canvas Workbench" : "STEM 交互画板工作台"}
              </h3>
              <p className="truncate text-[11px] text-[var(--ink-secondary)]">
                {isEn
                  ? "Configure math, geometry, or physics visuals and insert directly at cursor"
                  : "实时调节函数、几何或物理参数，一键插入作业光标处"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? "Close STEM Workbench" : "关闭 STEM 画板"}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Discipline Tabs */}
        <div className="grid shrink-0 grid-cols-3 gap-1.5 border-b border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 sm:px-5">
          {(
            [
              {
                id: "mafs" as const,
                icon: Activity,
                zh: "Mafs 函数",
                en: "Mafs Functions",
              },
              {
                id: "jsxgraph" as const,
                icon: Compass,
                zh: "JSXGraph 几何",
                en: "JSXGraph Geometry",
              },
              {
                id: "matter" as const,
                icon: FlaskConical,
                zh: "Matter 物理",
                en: "Matter Physics",
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${
                  selected
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{isEn ? tab.en : tab.zh}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {activeTab === "mafs" && (
            <>
              <div className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink-primary)]">
                    {isEn ? "Quick Templates" : "快捷函数模板"}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {MAFS_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyMafsPreset(preset)}
                        className="rounded-lg border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--tone-info-ink)] transition hover:opacity-90"
                      >
                        {isEn ? preset.en : preset.zh}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                    {isEn ? "Canvas Title" : "画板标题"}
                  </label>
                  <input
                    type="text"
                    value={mafsTitle}
                    onChange={(e) => setMafsTitle(e.target.value)}
                    placeholder={isEn ? "e.g. Quadratic Function" : "例如：二次函数图像探究"}
                    className={inputClass}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[var(--ink-secondary)]">
                      {isEn
                        ? "Functions (supports x, a, b, pi, e, sin, cos, sqrt, ^)"
                        : "函数表达式（支持 x, a, b, pi, e, sin, cos, sqrt, ^）"}
                    </span>
                    <button
                      type="button"
                      disabled={mafsFunctions.length >= 4}
                      onClick={addMafsFunction}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:opacity-90 disabled:opacity-40"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{isEn ? "Add Function" : "添加函数"}</span>
                    </button>
                  </div>

                  {mafsFunctions.map((fn, idx) => {
                    const validation = mafsValidations[idx];
                    return (
                      <div
                        key={fn.id}
                        className="space-y-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5"
                      >
                        <div className="grid grid-cols-12 gap-2">
                          <input
                            type="text"
                            value={fn.expr}
                            aria-label={isEn ? `Function ${idx + 1} expression` : `函数 ${idx + 1} 表达式`}
                            onChange={(e) => {
                              const expr = e.target.value;
                              setMafsFunctions((prev) =>
                                prev.map((item) =>
                                  item.id === fn.id
                                    ? { ...item, expr, label: `y = ${expr}` }
                                    : item,
                                ),
                              );
                            }}
                            placeholder="0.5*x^2 - 2"
                            className={`col-span-7 font-mono ${inputClass}`}
                          />
                          <select
                            value={fn.color}
                            aria-label={isEn ? "Line color" : "曲线颜色"}
                            onChange={(e) => {
                              const color = e.target.value;
                              setMafsFunctions((prev) =>
                                prev.map((item) =>
                                  item.id === fn.id ? { ...item, color } : item,
                                ),
                              );
                            }}
                            className={`col-span-3 ${inputClass}`}
                          >
                            {MAFS_COLOR_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {isEn ? opt.en : opt.zh}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={mafsFunctions.length <= 1}
                            onClick={() =>
                              setMafsFunctions((prev) => prev.filter((item) => item.id !== fn.id))
                            }
                            aria-label={isEn ? "Remove function" : "删除函数"}
                            className="col-span-2 inline-flex items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] text-rose-600 transition hover:bg-rose-50 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {validation && !validation.valid && (
                          <p className="text-[11px] font-medium text-rose-600">
                            {validation.error}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* ViewBox controls */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <label className="text-[11px] text-[var(--ink-secondary)]">
                    <span className="mb-1 block">x min</span>
                    <input
                      type="number"
                      value={mafsXMin}
                      onChange={(e) => setMafsXMin(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ink-secondary)]">
                    <span className="mb-1 block">x max</span>
                    <input
                      type="number"
                      value={mafsXMax}
                      onChange={(e) => setMafsXMax(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ink-secondary)]">
                    <span className="mb-1 block">y min</span>
                    <input
                      type="number"
                      value={mafsYMin}
                      onChange={(e) => setMafsYMin(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ink-secondary)]">
                    <span className="mb-1 block">y max</span>
                    <input
                      type="number"
                      value={mafsYMax}
                      onChange={(e) => setMafsYMax(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                </div>
                {(mafsXMin >= mafsXMax || mafsYMin >= mafsYMax) && (
                  <p className="text-[11px] font-medium text-rose-600">
                    {isEn
                      ? "Min viewBox bound must be smaller than max bound."
                      : "视口最小值必须小于最大值。"}
                  </p>
                )}
              </div>

              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] text-xs text-[var(--ink-secondary)]">
                    {isEn ? "Loading Mafs function canvas..." : "正在按需加载 Mafs 函数画板…"}
                  </div>
                }
              >
                <LazyMafsFunctionCanvas
                  config={mafsPreviewConfig}
                  locale={locale}
                  onPointChange={setMafsPoint}
                />
              </Suspense>
            </>
          )}

          {activeTab === "jsxgraph" && (
            <>
              <div className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5">
                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-[var(--ink-primary)]">
                    {isEn ? "Geometry Preset / Mode" : "几何预设 / 构图模式"}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                    {GEOMETRY_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setGeoMode(preset.id);
                          setGeoSnapshotPoints([]);
                        }}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          geoMode === preset.id
                            ? "border-emerald-500 bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {isEn ? preset.en : preset.zh}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {isEn ? "Board Title" : "画板标题"}
                    </label>
                    <input
                      type="text"
                      value={geoTitle}
                      onChange={(e) => setGeoTitle(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {isEn ? "Range ±" : "视野 ±"}
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      value={geoBound}
                      onChange={(e) => setGeoBound(Number(e.target.value))}
                      className={inputClass}
                    />
                  </div>
                  <div className="flex items-end gap-3 pb-1 sm:col-span-4">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-primary)]">
                      <input
                        type="checkbox"
                        checked={geoAxis}
                        onChange={(e) => setGeoAxis(e.target.checked)}
                        className="accent-emerald-600"
                      />
                      <span>{isEn ? "Axis" : "坐标轴"}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-primary)]">
                      <input
                        type="checkbox"
                        checked={geoGrid}
                        onChange={(e) => setGeoGrid(e.target.checked)}
                        className="accent-emerald-600"
                      />
                      <span>{isEn ? "Grid" : "网格"}</span>
                    </label>
                  </div>
                </div>

                {geoMode === "custom" && (
                  <div className="space-y-2 border-t border-[var(--surface-border)] pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--ink-secondary)]">
                        {isEn ? "Custom Vertices & Shapes" : "自定义顶点与图形元素"}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--ink-primary)]">
                          <input
                            type="checkbox"
                            checked={geoConnectPolygon}
                            onChange={(e) => setGeoConnectPolygon(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          <span>{isEn ? "Polygon" : "连接多边形"}</span>
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--ink-primary)]">
                          <input
                            type="checkbox"
                            checked={geoShowCircle}
                            onChange={(e) => setGeoShowCircle(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          <span>{isEn ? "Circle(A,B)" : "以 AB 作圆"}</span>
                        </label>
                        <button
                          type="button"
                          disabled={geoPoints.length >= 6}
                          onClick={addGeoPoint}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-primary)] disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" />
                          <span>{isEn ? "Add Point" : "添加顶点"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {geoPoints.map((pt) => (
                        <div
                          key={pt.id}
                          className="grid grid-cols-12 items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1.5"
                        >
                          <input
                            type="text"
                            value={pt.name}
                            onChange={(e) =>
                              setGeoPoints((prev) =>
                                prev.map((item) =>
                                  item.id === pt.id ? { ...item, name: e.target.value } : item,
                                ),
                              )
                            }
                            className={`col-span-3 text-center font-semibold ${inputClass}`}
                          />
                          <input
                            type="number"
                            step={0.5}
                            value={pt.x}
                            onChange={(e) =>
                              setGeoPoints((prev) =>
                                prev.map((item) =>
                                  item.id === pt.id
                                    ? { ...item, x: Number(e.target.value) }
                                    : item,
                                ),
                              )
                            }
                            className={`col-span-4 ${inputClass}`}
                          />
                          <input
                            type="number"
                            step={0.5}
                            value={pt.y}
                            onChange={(e) =>
                              setGeoPoints((prev) =>
                                prev.map((item) =>
                                  item.id === pt.id
                                    ? { ...item, y: Number(e.target.value) }
                                    : item,
                                ),
                              )
                            }
                            className={`col-span-3 ${inputClass}`}
                          />
                          <button
                            type="button"
                            disabled={geoPoints.length <= 2}
                            onClick={() =>
                              setGeoPoints((prev) => prev.filter((item) => item.id !== pt.id))
                            }
                            className="col-span-2 inline-flex h-7 items-center justify-center rounded-md text-rose-600 hover:bg-rose-50 disabled:opacity-35"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] text-xs text-[var(--ink-secondary)]">
                    {isEn ? "Loading JSXGraph geometry board..." : "正在按需加载 JSXGraph 几何画板…"}
                  </div>
                }
              >
                <LazyJsxGraphGeometryCanvas
                  config={jsxGraphConfig}
                  locale={locale}
                  onBoardSnapshot={(snap) => setGeoSnapshotPoints(snap.points)}
                />
              </Suspense>
            </>
          )}

          {activeTab === "matter" && (
            <>
              <div className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5">
                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-[var(--ink-primary)]">
                    {isEn ? "Physics Simulation Scene" : "物理实验场景"}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PHYSICS_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setPhysPreset(preset.id);
                          setPhysTitle(isEn ? preset.en : preset.zh);
                          setPhysAngleDeg(preset.defaultAngle || 25);
                          setPhysFriction(preset.defaultFriction);
                          setPhysGravity(preset.defaultGravity);
                        }}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          physPreset === preset.id
                            ? "border-amber-500 bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {isEn ? preset.en : preset.zh}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                    {isEn ? "Experiment Title" : "实验标题"}
                  </label>
                  <input
                    type="text"
                    value={physTitle}
                    onChange={(e) => setPhysTitle(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  {physPreset !== "elastic-collision" && (
                    <label className="block space-y-1 text-[11px] text-[var(--ink-secondary)]">
                      <div className="flex justify-between">
                        <span>
                          {physPreset === "pendulum"
                            ? isEn
                              ? "Release Angle θ"
                              : "释放角 θ"
                            : isEn
                              ? "Slope Angle θ"
                              : "斜面倾角 θ"}
                        </span>
                        <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
                          {physAngleDeg}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={60}
                        value={physAngleDeg}
                        onChange={(e) => setPhysAngleDeg(Number(e.target.value))}
                        className="w-full accent-amber-600"
                      />
                    </label>
                  )}

                  {physPreset === "inclined-plane" && (
                    <label className="block space-y-1 text-[11px] text-[var(--ink-secondary)]">
                      <div className="flex justify-between">
                        <span>{isEn ? "Friction μ" : "动摩擦因数 μ"}</span>
                        <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
                          {physFriction.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={0.5}
                        step={0.02}
                        value={physFriction}
                        onChange={(e) => setPhysFriction(Number(e.target.value))}
                        className="w-full accent-amber-600"
                      />
                    </label>
                  )}

                  <label className="block space-y-1 text-[11px] text-[var(--ink-secondary)]">
                    <div className="flex justify-between">
                      <span>{isEn ? "Gravity g" : "重力倍率 g"}</span>
                      <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
                        {physGravity.toFixed(1)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.2}
                      max={2.5}
                      step={0.1}
                      value={physGravity}
                      onChange={(e) => setPhysGravity(Number(e.target.value))}
                      className="w-full accent-amber-600"
                    />
                  </label>
                </div>
              </div>

              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] text-xs text-[var(--ink-secondary)]">
                    {isEn ? "Loading Matter.js physics canvas..." : "正在按需加载 Matter 物理仿真…"}
                  </div>
                }
              >
                <LazyMatterPhysicsCanvas
                  config={matterConfig}
                  locale={locale}
                  onStateChange={(snap) => {
                    setPhysAngleDeg(snap.angleDeg);
                    setPhysFriction(snap.friction);
                    setPhysTelemetry({ speed: snap.speed, x: snap.x, y: snap.y });
                  }}
                />
              </Suspense>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={!canInsert}
            onClick={handleInsertSummary}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)] transition hover:opacity-90 disabled:opacity-45"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{isEn ? "Insert Parameter Summary" : "插入参数摘要"}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              {isEn ? "Cancel" : "取消"}
            </button>
            <button
              type="button"
              disabled={!canInsert}
              onClick={handleInsertCanvasBlock}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-45"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{isEn ? "Insert Canvas Block" : "插入画板块"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(drawerContent, document.body) : drawerContent;
}
