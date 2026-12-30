import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import {
  Circle as CircleIcon,
  Eye,
  EyeOff,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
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
  GeometryShapeItem,
  SubjectToolContextProps,
} from "../../types";
import { GEOMETRY_BOARD_PRESETS, getGeometryPresetState } from "./presets";
import { compileSafeMathExpression } from "./safe-math-eval";

const SVG_WIDTH = 640;
const SVG_HEIGHT = 400;

const CURVE_STROKE_VARS: Record<FunctionCurveItem["color"], string> = {
  "ink-you": "var(--ll-ink-you, #2b5b84)",
  marker: "var(--ll-marker, #d96b38)",
  green: "var(--ll-green, #2f7d4d)",
  red: "var(--ll-red, #c94a3c)",
};

const COLOR_CYCLE: readonly FunctionCurveItem["color"][] = [
  "ink-you",
  "marker",
  "green",
  "red",
];

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, "");
}

function calcSegmentLength(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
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

export function GeometryFunctionBoardPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<GeometryFunctionBoardState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<GeometryFunctionBoardState>(() =>
    deserializeGeometryBoardState(initialState),
  );
  const [newExprInput, setNewExprInput] = useState("");
  const [dragOrigin, setDragOrigin] = useState<{
    clientX: number;
    clientY: number;
    viewport: BoardViewport;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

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

  const paramVars = useMemo(() => {
    const vars: Record<string, number> = {};
    for (const p of state.parameters) {
      vars[p.name] = p.value;
    }
    return vars;
  }, [state.parameters]);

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

  // 计算网格刻度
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

  // 采样每条可见函数曲线
  const compiledCurves = useMemo(() => {
    const samples = 240;
    const xSpan = state.viewport.xMax - state.viewport.xMin;
    const ySpan = state.viewport.yMax - state.viewport.yMin;
    const jumpLimit = ySpan * 2.5;

    return state.functions.map((fn) => {
      const compiled = compileSafeMathExpression(fn.expression);
      if (!compiled.ok) {
        return { fn, error: compiled.error, paths: [] as string[] };
      }
      if (!fn.visible) {
        return { fn, error: null as string | null, paths: [] as string[] };
      }

      const paths: string[] = [];
      let currentSeg: string[] = [];
      let prevY: number | null = null;

      for (let i = 0; i <= samples; i += 1) {
        const x = state.viewport.xMin + (i / samples) * xSpan;
        const y = compiled.evaluate({ ...paramVars, x });
        if (!Number.isFinite(y) || Math.abs(y) > 1e5) {
          if (currentSeg.length > 1) paths.push(currentSeg.join(" "));
          currentSeg = [];
          prevY = null;
          continue;
        }
        if (prevY !== null && Math.abs(y - prevY) > jumpLimit) {
          if (currentSeg.length > 1) paths.push(currentSeg.join(" "));
          currentSeg = [];
        }
        const sx = toSvgX(x);
        const sy = toSvgY(y);
        currentSeg.push(`${currentSeg.length === 0 ? "M" : "L"}${sx.toFixed(1)},${sy.toFixed(1)}`);
        prevY = y;
      }
      if (currentSeg.length > 1) paths.push(currentSeg.join(" "));
      return { fn, error: null as string | null, paths };
    });
  }, [paramVars, state.functions, state.viewport, toSvgX, toSvgY]);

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

  const handlePanByFraction = (dxFrac: number, dyFrac: number) => {
    updateState((prev) => {
      const dx = (prev.viewport.xMax - prev.viewport.xMin) * dxFrac;
      const dy = (prev.viewport.yMax - prev.viewport.yMin) * dyFrac;
      return {
        ...prev,
        viewport: {
          xMin: Number((prev.viewport.xMin + dx).toFixed(2)),
          xMax: Number((prev.viewport.xMax + dx).toFixed(2)),
          yMin: Number((prev.viewport.yMin + dy).toFixed(2)),
          yMax: Number((prev.viewport.yMax + dy).toFixed(2)),
        },
      };
    });
  };

  const handleResetViewport = () => {
    const presetViewport =
      state.presetId !== "custom"
        ? getGeometryPresetState(state.presetId).viewport
        : { xMin: -8, xMax: 8, yMin: -6, yMax: 8 };
    updateState((prev) => ({
      ...prev,
      viewport: presetViewport,
    }));
  };

  const handleApplyPreset = (presetId: GeometryPresetId) => {
    if (isReadonly) return;
    const next = getGeometryPresetState(presetId);
    setState(next);
    onStateChange?.(next);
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
    if (!dragOrigin || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dxPx = e.clientX - dragOrigin.clientX;
    const dyPx = e.clientY - dragOrigin.clientY;
    const xSpan = dragOrigin.viewport.xMax - dragOrigin.viewport.xMin;
    const ySpan = dragOrigin.viewport.yMax - dragOrigin.viewport.yMin;
    const dxMath = (-dxPx / rect.width) * xSpan;
    const dyMath = (dyPx / rect.height) * ySpan;
    updateState((prev) => ({
      ...prev,
      viewport: {
        xMin: Number((dragOrigin.viewport.xMin + dxMath).toFixed(2)),
        xMax: Number((dragOrigin.viewport.xMax + dxMath).toFixed(2)),
        yMin: Number((dragOrigin.viewport.yMin + dyMath).toFixed(2)),
        yMax: Number((dragOrigin.viewport.yMax + dyMath).toFixed(2)),
      },
    }));
  };

  const handlePointerUp = () => {
    setDragOrigin(null);
  };

  const handleWheel = (e: WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    handleZoom(e.deltaY > 0 ? 1.15 : 0.85);
  };

  const handleBoardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      handlePanByFraction(-0.1, 0);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      handlePanByFraction(0.1, 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      handlePanByFraction(0, 0.1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      handlePanByFraction(0, -0.1);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      handleZoom(0.85);
    } else if (e.key === "-") {
      e.preventDefault();
      handleZoom(1.15);
    }
  };

  const handleAddFunction = () => {
    if (isReadonly) return;
    const expr = newExprInput.trim();
    if (!expr) return;
    updateState((prev) => ({
      ...prev,
      presetId: "custom",
      functions: [
        ...prev.functions,
        {
          id: `fn-${Date.now()}`,
          expression: expr,
          color: COLOR_CYCLE[prev.functions.length % COLOR_CYCLE.length],
          visible: true,
          label: `y = ${expr}`,
        },
      ],
    }));
    setNewExprInput("");
  };

  const handleAddQuickShape = (kind: "point" | "segment" | "circle") => {
    if (isReadonly) return;
    updateState((prev) => {
      const idx = prev.shapes.length + 1;
      let nextShape: GeometryShapeItem;
      if (kind === "point") {
        nextShape = { id: `pt-${Date.now()}`, type: "point", x: idx % 4, y: 2, label: `P${idx}` };
      } else if (kind === "segment") {
        nextShape = {
          id: `seg-${Date.now()}`,
          type: "segment",
          x1: -2,
          y1: 0,
          x2: 2,
          y2: 3,
          showLength: true,
        };
      } else {
        nextShape = {
          id: `cir-${Date.now()}`,
          type: "circle",
          cx: 0,
          cy: 0,
          r: 2.5,
          label: `圆 C${idx}`,
        };
      }
      return {
        ...prev,
        presetId: "custom",
        shapes: [...prev.shapes, nextShape],
      };
    });
  };

  const axisX = toSvgY(0);
  const axisY = toSvgX(0);

  // 若当前为二次函数预设，自动随 a,b,c 动态更新顶点位置展示
  const dynamicShapes = useMemo(() => {
    if (state.presetId === "quadratic" && typeof paramVars.a === "number" && Math.abs(paramVars.a) > 1e-6) {
      const a = paramVars.a;
      const b = paramVars.b ?? 0;
      const c = paramVars.c ?? 0;
      const vx = -b / (2 * a);
      const vy = a * vx * vx + b * vx + c;
      return state.shapes.map((s) =>
        s.type === "point" && (s.id === "pt-vertex" || s.id === "pt-v")
          ? { ...s, x: vx, y: vy }
          : s,
      );
    }
    if (state.presetId === "linear" && typeof paramVars.b === "number") {
      return state.shapes.map((s) =>
        s.type === "point" && s.id === "pt-intercept"
          ? { ...s, x: 0, y: paramVars.b }
          : s,
      );
    }
    if (state.presetId === "pythagorean" && typeof paramVars.k === "number") {
      const k = paramVars.k;
      return state.shapes.map((s) =>
        s.type === "polygon" && s.id === "tri-pyth"
          ? {
              ...s,
              points: [
                { x: 0, y: 0, label: "C(0,0)" },
                { x: Number((4 * k).toFixed(2)), y: 0, label: `B(${formatNum(4 * k)},0)` },
                { x: 0, y: Number((3 * k).toFixed(2)), label: `A(0,${formatNum(3 * k)})` },
              ],
            }
          : s,
      );
    }
    return state.shapes;
  }, [paramVars, state.presetId, state.shapes]);

  const xPixelScale = SVG_WIDTH / (state.viewport.xMax - state.viewport.xMin);
  const yPixelScale = SVG_HEIGHT / (state.viewport.yMax - state.viewport.yMin);

  return (
    <div className="space-y-4" data-testid="geometry-function-board-plugin">
      {/* K12 预设模板与视口缩放条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="K12 教学预设模板">
          {GEOMETRY_BOARD_PRESETS.map((preset) => {
            const active = state.presetId === preset.id;
            return (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant={active ? "secondary" : "outline"}
                disabled={isReadonly}
                data-testid={`geo-preset-${preset.id}`}
                onClick={() => handleApplyPreset(preset.id)}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {preset.labelZh}
              </Button>
            );
          })}
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="放大坐标系"
            data-testid="geo-zoom-in"
            onClick={() => handleZoom(0.8)}
            className="h-7 px-2 text-xs"
          >
            <ZoomIn className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="缩小坐标系"
            data-testid="geo-zoom-out"
            onClick={() => handleZoom(1.25)}
            className="h-7 px-2 text-xs"
          >
            <ZoomOut className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="重置坐标系视口"
            data-testid="geo-reset-viewport"
            onClick={handleResetViewport}
            className="h-7 gap-1 px-2 text-xs"
          >
            <RotateCcw className="size-3.5" />
            <span>重置视口</span>
          </Button>
        </div>
      </div>

      {/* 主体：上方全宽 SVG 坐标系画布 + 下方宽屏双栏参数/函数/图元控制区（零侧栏输入） */}
      <div className="flex flex-col gap-4">
        <div>
          <div
            tabIndex={0}
            role="application"
            aria-label="交互式平面直角坐标系画布，支持鼠标拖拽平移、滚轮缩放或方向键移动视口"
            onKeyDown={handleBoardKeyDown}
            className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-you"
          >
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              className="block h-auto w-full cursor-grab select-none active:cursor-grabbing"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onWheel={handleWheel}
              data-testid="geo-svg-canvas"
            >
              {/* 网格线 */}
              <g stroke="var(--ll-rule-blue, #9bb2c9)" strokeOpacity="0.28" strokeWidth="1">
                {gridTicks.xs.map((x) => {
                  const sx = toSvgX(x);
                  return <line key={`gx-${x}`} x1={sx} y1={0} x2={sx} y2={SVG_HEIGHT} />;
                })}
                {gridTicks.ys.map((y) => {
                  const sy = toSvgY(y);
                  return <line key={`gy-${y}`} x1={0} y1={sy} x2={SVG_WIDTH} y2={sy} />;
                })}
              </g>

              {/* 坐标轴 */}
              <g stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.6">
                {axisX >= 0 && axisX <= SVG_HEIGHT ? (
                  <line x1={0} y1={axisX} x2={SVG_WIDTH} y2={axisX} />
                ) : null}
                {axisY >= 0 && axisY <= SVG_WIDTH ? (
                  <line x1={axisY} y1={0} x2={axisY} y2={SVG_HEIGHT} />
                ) : null}
              </g>

              {/* 刻度标签 */}
              <g fill="var(--ll-ink-muted, #463f38)" fontSize="11" fontFamily="var(--font-mono)">
                {gridTicks.xs
                  .filter((x) => Math.abs(x) > 1e-6)
                  .map((x) => (
                    <text
                      key={`tx-${x}`}
                      x={toSvgX(x)}
                      y={Math.min(SVG_HEIGHT - 6, Math.max(14, axisX + 14))}
                      textAnchor="middle"
                    >
                      {formatNum(x)}
                    </text>
                  ))}
                {gridTicks.ys
                  .filter((y) => Math.abs(y) > 1e-6)
                  .map((y) => (
                    <text
                      key={`ty-${y}`}
                      x={Math.min(SVG_WIDTH - 24, Math.max(20, axisY - 8))}
                      y={toSvgY(y) + 4}
                      textAnchor="end"
                    >
                      {formatNum(y)}
                    </text>
                  ))}
              </g>

              {/* 函数曲线 */}
              {compiledCurves.map(({ fn, paths }) =>
                paths.map((d, segIdx) => (
                  <path
                    key={`${fn.id}-${segIdx}`}
                    d={d}
                    fill="none"
                    stroke={CURVE_STROKE_VARS[fn.color]}
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )),
              )}

              {/* 几何图元：圆、多边形、线段、点 */}
              {dynamicShapes.map((shape) => {
                if (shape.type === "circle") {
                  const cx = toSvgX(shape.cx);
                  const cy = toSvgY(shape.cy);
                  const rx = shape.r * xPixelScale;
                  const ry = shape.r * yPixelScale;
                  return (
                    <g key={shape.id}>
                      <ellipse
                        cx={cx}
                        cy={cy}
                        rx={rx}
                        ry={ry}
                        fill="var(--ll-ink-you, #2b5b84)"
                        fillOpacity="0.06"
                        stroke="var(--ll-ink-you, #2b5b84)"
                        strokeWidth="2"
                      />
                      {shape.label ? (
                        <text
                          x={cx + 6}
                          y={cy - ry - 6}
                          fill="var(--ll-ink, #1e1b18)"
                          fontSize="12"
                          fontWeight="600"
                        >
                          {shape.label}
                        </text>
                      ) : null}
                    </g>
                  );
                }

                if (shape.type === "polygon") {
                  const ptsAttr = shape.points
                    .map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`)
                    .join(" ");
                  return (
                    <g key={shape.id}>
                      <polygon
                        points={ptsAttr}
                        fill="var(--ll-green, #2f7d4d)"
                        fillOpacity="0.12"
                        stroke="var(--ll-green, #2f7d4d)"
                        strokeWidth="2.2"
                      />
                      {shape.points.map((pt, i) => {
                        const next = shape.points[(i + 1) % shape.points.length];
                        const len = calcSegmentLength(pt.x, pt.y, next.x, next.y);
                        const mx = toSvgX((pt.x + next.x) / 2);
                        const my = toSvgY((pt.y + next.y) / 2);
                        return (
                          <g key={`${shape.id}-v-${i}`}>
                            <circle
                              cx={toSvgX(pt.x)}
                              cy={toSvgY(pt.y)}
                              r="4"
                              fill="var(--ll-marker, #d96b38)"
                            />
                            {pt.label ? (
                              <text
                                x={toSvgX(pt.x) + 6}
                                y={toSvgY(pt.y) - 6}
                                fill="var(--ll-ink, #1e1b18)"
                                fontSize="12"
                                fontWeight="600"
                              >
                                {pt.label}
                              </text>
                            ) : null}
                            {shape.showLengths ? (
                              <text
                                x={mx}
                                y={my - 5}
                                textAnchor="middle"
                                fill="var(--ll-ink-you, #2b5b84)"
                                fontSize="12"
                                fontFamily="var(--font-mono)"
                                fontWeight="600"
                              >
                                {formatNum(len)}
                              </text>
                            ) : null}
                          </g>
                        );
                      })}
                    </g>
                  );
                }

                if (shape.type === "segment") {
                  const sx1 = toSvgX(shape.x1);
                  const sy1 = toSvgY(shape.y1);
                  const sx2 = toSvgX(shape.x2);
                  const sy2 = toSvgY(shape.y2);
                  const len = calcSegmentLength(shape.x1, shape.y1, shape.x2, shape.y2);
                  return (
                    <g key={shape.id}>
                      <line
                        x1={sx1}
                        y1={sy1}
                        x2={sx2}
                        y2={sy2}
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="2"
                      />
                      {shape.showLength ? (
                        <text
                          x={(sx1 + sx2) / 2}
                          y={(sy1 + sy2) / 2 - 6}
                          textAnchor="middle"
                          fill="var(--ll-ink, #1e1b18)"
                          fontSize="12"
                          fontFamily="var(--font-mono)"
                        >
                          {shape.label ? `${shape.label} ` : ""}L={formatNum(len)}
                        </text>
                      ) : null}
                    </g>
                  );
                }

                // point
                const px = toSvgX(shape.x);
                const py = toSvgY(shape.y);
                return (
                  <g key={shape.id}>
                    <circle
                      cx={px}
                      cy={py}
                      r="5"
                      fill="var(--ll-marker, #d96b38)"
                      stroke="var(--ll-paper, #f8f7f4)"
                      strokeWidth="1.5"
                    />
                    <text
                      x={px + 8}
                      y={py - 6}
                      fill="var(--ll-ink, #1e1b18)"
                      fontSize="12"
                      fontFamily="var(--font-mono)"
                      fontWeight="600"
                    >
                      {shape.label}({formatNum(shape.x)}, {formatNum(shape.y)})
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <p className="mt-1.5 text-xs text-ink-muted tabular-nums">
            当前视口：x ∈ [{formatNum(state.viewport.xMin)}, {formatNum(state.viewport.xMax)}]，y ∈ [
            {formatNum(state.viewport.yMin)}, {formatNum(state.viewport.yMax)}]（支持拖拽平移、滚轮或方向键微调）
          </p>
        </div>

        {/* 下方主工作区宽屏双栏控制面板 */}
        <div
          className="grid grid-cols-1 gap-3 md:grid-cols-2"
          data-testid="geo-controls-panel"
        >
          {/* 参数滑块区 */}
          {state.parameters.length > 0 ? (
            <Paper stock="index-card" seed="geo-params-card" className="space-y-2.5 p-3">
              <div className="text-xs font-bold text-ink">动态参数滑块</div>
              {state.parameters.map((param) => (
                <div key={param.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-bold text-ink">{param.name}</span>
                    <Badge variant="secondary" className="font-mono text-xs tabular-nums">
                      {formatNum(param.value)}
                    </Badge>
                  </div>
                  <input
                    type="range"
                    min={param.min}
                    max={param.max}
                    step={param.step}
                    value={param.value}
                    disabled={isReadonly}
                    aria-label={`调节参数 ${param.name}`}
                    data-testid={`geo-param-${param.name}`}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      updateState((prev) => ({
                        ...prev,
                        parameters: prev.parameters.map((p) =>
                          p.name === param.name ? { ...p, value: nextVal } : p,
                        ),
                      }));
                    }}
                    className="h-2 w-full cursor-pointer accent-ink-you disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
              ))}
            </Paper>
          ) : null}

          {/* 函数曲线管理 */}
          <Paper stock="index-card" seed="geo-functions-card" className="space-y-2.5 p-3">
            <div className="text-xs font-bold text-ink">函数表达式列表</div>
            <div className="space-y-2">
              {compiledCurves.map(({ fn, error }) => (
                <div
                  key={fn.id}
                  className="space-y-1 rounded-sm border border-line-soft bg-paper/70 p-2"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-ink-you">y =</span>
                    <Input
                      value={fn.expression}
                      disabled={isReadonly}
                      aria-label={`编辑函数 ${fn.id} 表达式`}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateState((prev) => ({
                          ...prev,
                          presetId: "custom",
                          functions: prev.functions.map((item) =>
                            item.id === fn.id ? { ...item, expression: val } : item,
                          ),
                        }));
                      }}
                      className="h-7 flex-1 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={fn.visible ? "隐藏曲线" : "显示曲线"}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          functions: prev.functions.map((item) =>
                            item.id === fn.id ? { ...item, visible: !item.visible } : item,
                          ),
                        }))
                      }
                      className="h-7 w-7 p-0"
                    >
                      {fn.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 text-ink-muted" />}
                    </Button>
                    {!isReadonly ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label="删除函数"
                        onClick={() =>
                          updateState((prev) => ({
                            ...prev,
                            presetId: "custom",
                            functions: prev.functions.filter((item) => item.id !== fn.id),
                          }))
                        }
                        className="h-7 w-7 p-0 text-red"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                  {error ? <p className="text-xs text-red">{error}</p> : null}
                </div>
              ))}
            </div>

            {!isReadonly ? (
              <div className="flex items-center gap-1.5">
                <Input
                  value={newExprInput}
                  onChange={(e) => setNewExprInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddFunction();
                    }
                  }}
                  placeholder="输入新函数，如 sin(x) 或 0.5*x^2"
                  aria-label="新增函数表达式"
                  data-testid="geo-add-fn-input"
                  className="h-7 flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="geo-add-fn-btn"
                  onClick={handleAddFunction}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <Plus className="size-3.5" />
                  <span>添加</span>
                </Button>
              </div>
            ) : null}
          </Paper>

          {/* 快捷几何图元添加 */}
          {!isReadonly ? (
            <Paper stock="index-card" seed="geo-shapes-card" className="space-y-2 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">几何图元标注（{dynamicShapes.length}）</span>
                {state.shapes.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      updateState((prev) => ({ ...prev, presetId: "custom", shapes: [] }))
                    }
                    className="h-6 px-1.5 text-xs text-ink-muted"
                  >
                    清空图元
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddQuickShape("point")}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <Plus className="size-3" />
                  <span>标点</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddQuickShape("segment")}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <Minus className="size-3" />
                  <span>线段</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddQuickShape("circle")}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <CircleIcon className="size-3" />
                  <span>画圆</span>
                </Button>
              </div>
            </Paper>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default GeometryFunctionBoardPlugin;
