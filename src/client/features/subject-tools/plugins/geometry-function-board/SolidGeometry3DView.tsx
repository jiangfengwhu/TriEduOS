import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Box, Layers, Pause, Play, RotateCcw, Scissors, ZoomIn, ZoomOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import { useSvgCanvasInteraction } from "../../useSvgCanvasInteraction";
import {
  computeCrossSection,
  computeSolidMetrics,
  generateSolidNetFaces,
  getSolidHeight,
  projectPoint3D,
  SOLID_3D_CATALOG,
  VIEW_PRESETS_3D,
  type Camera3D,
  type Solid3DParams,
  type Solid3DType,
  type Vec3,
} from "./solid3d-engine";

const SVG_W = 720;
const SVG_H = 440;

const DUMMY_VIEWPORT = { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };

function fmt(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return "0";
  const clean = Math.abs(v) < 1e-6 ? 0 : v;
  return Number(clean.toFixed(digits)).toString();
}

export interface SolidGeometry3DViewProps {
  isReadonly: boolean;
}

export function SolidGeometry3DView({ isReadonly }: SolidGeometry3DViewProps) {
  const [solidType, setSolidType] = useState<Solid3DType>("cube");
  const [params, setParams] = useState<Solid3DParams>({ a: 3, b: 2.2, h: 3.4, r: 1.8 });
  const [yawDeg, setYawDeg] = useState<number>(VIEW_PRESETS_3D.isometric.yawDeg);
  const [pitchDeg, setPitchDeg] = useState<number>(VIEW_PRESETS_3D.isometric.pitchDeg);
  const [zoom, setZoom] = useState<number>(1.05);

  // 动态平面截面
  const [sectionEnabled, setSectionEnabled] = useState<boolean>(true);
  const [planeHeightRatio, setPlaneHeightRatio] = useState<number>(0.5);
  const [planeTiltDeg, setPlaneTiltDeg] = useState<number>(15);

  // 展开图折叠动画 (0% = 立体, 100% = 平面展开图)
  const [unfoldPct, setUnfoldPct] = useState<number>(0);
  const [isPlayingNet, setIsPlayingNet] = useState<boolean>(false);
  const playDirRef = useRef<number>(1);

  const [dragOrigin, setDragOrigin] = useState<{
    clientX: number;
    clientY: number;
    yawDeg: number;
    pitchDeg: number;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);

  const solidMeta = SOLID_3D_CATALOG.find((s) => s.id === solidType) ?? SOLID_3D_CATALOG[0];

  // 使用统一 useSvgCanvasInteraction 拦截滚轮缩放，防止外层页面滚动穿透
  const handleWheelZoom = useCallback((factor: number) => {
    setZoom((prev) => {
      // factor < 1 为放大，factor > 1 为缩小
      const next = factor < 1 ? prev * 1.12 : prev * 0.89;
      return Math.max(0.45, Math.min(2.4, Number(next.toFixed(3))));
    });
  }, []);

  useSvgCanvasInteraction({
    svgRef,
    svgWidth: SVG_W,
    svgHeight: SVG_H,
    viewport: DUMMY_VIEWPORT,
    onWheelZoom: handleWheelZoom,
  });

  const reducedMotion = usePrefersReducedMotion();

  // 展开图播放动画循环
  useEffect(() => {
    if (!isPlayingNet || !solidMeta.supportsNet || isReadonly || reducedMotion || prefersReducedMotion()) return;
    let rafId = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      setUnfoldPct((prev) => {
        let next = prev + playDirRef.current * 38 * dt;
        if (next >= 100) {
          next = 100;
          playDirRef.current = -1;
        } else if (next <= 0) {
          next = 0;
          playDirRef.current = 1;
        }
        return Number(next.toFixed(1));
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlayingNet, isReadonly, reducedMotion, solidMeta.supportsNet]);

  const camera = useMemo<Camera3D>(
    () => ({
      yawDeg,
      pitchDeg,
      distance: 14,
      zoom,
      cx: SVG_W / 2,
      cy: SVG_H / 2 + 12,
    }),
    [pitchDeg, yawDeg, zoom],
  );

  const solidHeight = getSolidHeight(solidType, params);
  const centerZ = unfoldPct > 5 ? solidHeight * 0.25 : solidHeight * 0.45;
  const metrics = useMemo(() => computeSolidMetrics(solidType, params), [params, solidType]);

  // 3D 面片按视深 Painter 算法从远到近排序
  const projectedFaces = useMemo(() => {
    const rawFaces = generateSolidNetFaces(
      solidType,
      params,
      solidMeta.supportsNet ? unfoldPct / 100 : 0,
    );
    return rawFaces
      .map((face) => {
        const pts = face.vertices.map((v) => projectPoint3D(v, camera, centerZ));
        const avgDepth = pts.reduce((s, p) => s + p.depth, 0) / Math.max(1, pts.length);
        return {
          ...face,
          pts,
          avgDepth,
          pointsStr: pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
        };
      })
      .sort((a, b) => b.avgDepth - a.avgDepth);
  }, [camera, centerZ, params, solidMeta.supportsNet, solidType, unfoldPct]);

  // 动态平面截面（仅在未展开状态或微展开时显示）
  const crossSection = useMemo(() => {
    if (!sectionEnabled || unfoldPct > 1) return null;
    return computeCrossSection(solidType, params, planeHeightRatio, planeTiltDeg);
  }, [params, planeHeightRatio, planeTiltDeg, sectionEnabled, solidType, unfoldPct]);

  const projectedSection = useMemo(() => {
    if (!crossSection || crossSection.points.length < 3) return null;
    const pts = crossSection.points.map((v) => projectPoint3D(v, camera, centerZ));
    return {
      ...crossSection,
      pointsStr: pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
    };
  }, [camera, centerZ, crossSection]);

  // 截平面示意框
  const projectedPlaneFrame = useMemo(() => {
    if (!sectionEnabled || unfoldPct > 1) return null;
    const z0 = planeHeightRatio * solidHeight;
    const tiltRad = (planeTiltDeg * Math.PI) / 180;
    const span = Math.max(params.a, params.b, params.r * 2, 2.5) * 0.95;
    const corners: Vec3[] = [
      { x: -span * Math.cos(tiltRad), y: -span, z: z0 + span * Math.sin(tiltRad) },
      { x: span * Math.cos(tiltRad), y: -span, z: z0 - span * Math.sin(tiltRad) },
      { x: span * Math.cos(tiltRad), y: span, z: z0 - span * Math.sin(tiltRad) },
      { x: -span * Math.cos(tiltRad), y: span, z: z0 + span * Math.sin(tiltRad) },
    ];
    return corners
      .map((v) => projectPoint3D(v, camera, centerZ))
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
  }, [camera, centerZ, params.a, params.b, params.r, planeHeightRatio, planeTiltDeg, sectionEnabled, solidHeight, unfoldPct]);

  // 3D 坐标轴参考线
  const axes3D = useMemo(() => {
    const o = projectPoint3D({ x: 0, y: 0, z: 0 }, camera, centerZ);
    const ax = projectPoint3D({ x: 3.6, y: 0, z: 0 }, camera, centerZ);
    const ay = projectPoint3D({ x: 0, y: 3.6, z: 0 }, camera, centerZ);
    const az = projectPoint3D({ x: 0, y: 0, z: Math.max(3.6, solidHeight + 0.8) }, camera, centerZ);
    return { o, ax, ay, az };
  }, [camera, centerZ, solidHeight]);

  const handlePointerDown = (e: PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragOrigin({
      clientX: e.clientX,
      clientY: e.clientY,
      yawDeg,
      pitchDeg,
    });
  };

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!dragOrigin) return;
    const dx = e.clientX - dragOrigin.clientX;
    const dy = e.clientY - dragOrigin.clientY;
    setYawDeg(Math.round((dragOrigin.yawDeg + dx * 0.55) % 360));
    setPitchDeg(Math.max(-88, Math.min(88, Math.round(dragOrigin.pitchDeg + dy * 0.45))));
  };

  const handlePointerUp = () => {
    setDragOrigin(null);
  };

  const applyViewPreset = (key: keyof typeof VIEW_PRESETS_3D) => {
    const preset = VIEW_PRESETS_3D[key];
    setYawDeg(preset.yawDeg);
    setPitchDeg(preset.pitchDeg);
  };

  return (
    <div className="space-y-3" data-testid="geo-3d-view">
      {/* 顶部立体几何体选择栏 */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="3D 立体几何体选择">
        {SOLID_3D_CATALOG.map((item) => (
          <Button
            key={item.id}
            type="button"
            size="sm"
            variant={solidType === item.id ? "secondary" : "outline"}
            disabled={isReadonly}
            data-testid={`geo-3d-solid-${item.id}`}
            onClick={() => {
              setSolidType(item.id);
              setIsPlayingNet(false);
              if (!item.supportsNet) setUnfoldPct(0);
            }}
            className="h-7 px-2.5 text-xs"
          >
            {item.labelZh}
          </Button>
        ))}
      </div>

      <SubjectToolWorkspaceLayout
        controlsTestId="geo-3d-controls-panel"
        controlsClassName="gap-3"
        stage={
          <div className="overflow-hidden rounded-sm border border-line-soft bg-paper">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-paper-shade/40 px-3 py-1.5">
              <span className="font-mono text-xs text-ink-muted tabular-nums">
                3D 透视舞台 · 方位角 {yawDeg}° / 仰角 {pitchDeg}° · 拖拽旋转，滚轮缩放
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {(Object.keys(VIEW_PRESETS_3D) as Array<keyof typeof VIEW_PRESETS_3D>).map((k) => (
                  <Button
                    key={k}
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid={`geo-3d-view-${k}`}
                    onClick={() => applyViewPreset(k)}
                    className="h-7 px-2 text-xs"
                  >
                    {VIEW_PRESETS_3D[k].label}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="放大 3D 视图"
                  onClick={() => setZoom((z) => Math.min(2.4, Number((z * 1.15).toFixed(2))))}
                  className="size-7 p-0"
                >
                  <ZoomIn className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="缩小 3D 视图"
                  onClick={() => setZoom((z) => Math.max(0.45, Number((z * 0.85).toFixed(2))))}
                  className="size-7 p-0"
                >
                  <ZoomOut className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="复位 3D 视角"
                  onClick={() => {
                    applyViewPreset("isometric");
                    setZoom(1.05);
                  }}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <RotateCcw className="size-3.5" />
                  <span>复位</span>
                </Button>
              </div>
            </div>

            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              data-testid="geo-3d-svg-canvas"
              className="mx-auto block h-[420px] max-h-[54vh] w-full cursor-grab touch-none select-none active:cursor-grabbing"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
            >
              {/* 3D 坐标轴 */}
              <g opacity={0.65}>
                <line
                  x1={axes3D.o.x}
                  y1={axes3D.o.y}
                  x2={axes3D.ax.x}
                  y2={axes3D.ax.y}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth={1.2}
                  strokeDasharray="4 3"
                />
                <text x={axes3D.ax.x + 4} y={axes3D.ax.y} fontSize={10} fill="var(--ll-red, #c94a3c)" className="font-mono">
                  X
                </text>
                <line
                  x1={axes3D.o.x}
                  y1={axes3D.o.y}
                  x2={axes3D.ay.x}
                  y2={axes3D.ay.y}
                  stroke="var(--ll-green, #2f7d4d)"
                  strokeWidth={1.2}
                  strokeDasharray="4 3"
                />
                <text x={axes3D.ay.x + 4} y={axes3D.ay.y} fontSize={10} fill="var(--ll-green, #2f7d4d)" className="font-mono">
                  Y
                </text>
                <line
                  x1={axes3D.o.x}
                  y1={axes3D.o.y}
                  x2={axes3D.az.x}
                  y2={axes3D.az.y}
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth={1.2}
                  strokeDasharray="4 3"
                />
                <text x={axes3D.az.x + 4} y={axes3D.az.y} fontSize={10} fill="var(--ll-ink-you, #2b5b84)" className="font-mono">
                  Z
                </text>
              </g>

              {/* 立体几何体 / 展开图面片 */}
              {projectedFaces.map((face) => (
                <polygon
                  key={face.id}
                  points={face.pointsStr}
                  fill={face.fillVar}
                  fillOpacity={face.opacity ?? (face.isBase ? 0.28 : 0.2)}
                  stroke="var(--ll-ink, #23201c)"
                  strokeWidth={solidType === "sphere" ? 0.7 : 1.4}
                  strokeLinejoin="round"
                />
              ))}

              {/* 截平面参考框 */}
              {projectedPlaneFrame ? (
                <polygon
                  points={projectedPlaneFrame}
                  fill="var(--ll-red, #c94a3c)"
                  fillOpacity={0.07}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth={1}
                  strokeDasharray="5 4"
                />
              ) : null}

              {/* 高亮截面多边形 / 圆 */}
              {projectedSection ? (
                <polygon
                  points={projectedSection.pointsStr}
                  fill="var(--ll-red, #c94a3c)"
                  fillOpacity={0.34}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth={2.4}
                  strokeLinejoin="round"
                  data-testid="geo-3d-cross-section"
                />
              ) : null}
            </svg>
          </div>
        }
        controls={
          <>
            {/* 左栏：尺寸参数与动态平面截面控制 */}
            <div className="space-y-3">
              <Paper stock="paper" rules="none" seed="geo-3d-params" className="space-y-2.5 p-3">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                    <Box className="size-3.5 text-ink-you" />
                    <span>{solidMeta.labelZh} 尺寸参数</span>
                  </span>
                  <Badge variant="outline" className="font-mono text-xs">
                    {solidMeta.labelZh}
                  </Badge>
                </div>

                <div className="space-y-2">
                  {solidMeta.paramFields.includes("a") ? (
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>{solidType === "cuboid" ? "长 a" : "底面棱长 a"}</span>
                        <strong className="tabular-nums">{params.a}</strong>
                      </div>
                      <input
                        type="range"
                        disabled={isReadonly}
                        min={1}
                        max={5}
                        step={0.2}
                        value={params.a}
                        onChange={(e) => setParams((p) => ({ ...p, a: Number(e.target.value) }))}
                        className="w-full accent-ink-you"
                      />
                    </label>
                  ) : null}
                  {solidMeta.paramFields.includes("b") ? (
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>宽 b</span>
                        <strong className="tabular-nums">{params.b}</strong>
                      </div>
                      <input
                        type="range"
                        disabled={isReadonly}
                        min={1}
                        max={5}
                        step={0.2}
                        value={params.b}
                        onChange={(e) => setParams((p) => ({ ...p, b: Number(e.target.value) }))}
                        className="w-full accent-ink-you"
                      />
                    </label>
                  ) : null}
                  {solidMeta.paramFields.includes("r") ? (
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>{solidType === "sphere" ? "球半径 r" : "底面半径 r"}</span>
                        <strong className="tabular-nums">{params.r}</strong>
                      </div>
                      <input
                        type="range"
                        disabled={isReadonly}
                        min={0.8}
                        max={3.5}
                        step={0.1}
                        value={params.r}
                        onChange={(e) => setParams((p) => ({ ...p, r: Number(e.target.value) }))}
                        className="w-full accent-ink-you"
                      />
                    </label>
                  ) : null}
                  {solidMeta.paramFields.includes("h") ? (
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>高 h</span>
                        <strong className="tabular-nums">{params.h}</strong>
                      </div>
                      <input
                        type="range"
                        disabled={isReadonly}
                        min={1.2}
                        max={5.5}
                        step={0.2}
                        value={params.h}
                        onChange={(e) => setParams((p) => ({ ...p, h: Number(e.target.value) }))}
                        className="w-full accent-ink-you"
                      />
                    </label>
                  ) : null}
                </div>
              </Paper>

              <Paper stock="paper" rules="none" seed="geo-3d-section" className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                    <Scissors className="size-3.5 text-red" />
                    <span>动态平面截面探究</span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant={sectionEnabled ? "secondary" : "outline"}
                    data-testid="geo-3d-section-toggle"
                    onClick={() => setSectionEnabled((v) => !v)}
                    className="h-6 px-2 text-xs"
                  >
                    {sectionEnabled ? "已开启截平面" : "开启截平面"}
                  </Button>
                </div>

                {sectionEnabled ? (
                  <div className="space-y-2">
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>截面高度比例 z/H</span>
                        <strong className="tabular-nums">{Math.round(planeHeightRatio * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0.08}
                        max={0.92}
                        step={0.02}
                        data-testid="geo-3d-section-height"
                        value={planeHeightRatio}
                        onChange={(e) => {
                          setPlaneHeightRatio(Number(e.target.value));
                          if (unfoldPct > 0) setUnfoldPct(0);
                        }}
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-mono">
                        <span>截平面倾角 θ</span>
                        <strong className="tabular-nums">{planeTiltDeg}°</strong>
                      </div>
                      <input
                        type="range"
                        min={-55}
                        max={55}
                        step={1}
                        data-testid="geo-3d-section-tilt"
                        value={planeTiltDeg}
                        onChange={(e) => {
                          setPlaneTiltDeg(Number(e.target.value));
                          if (unfoldPct > 0) setUnfoldPct(0);
                        }}
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <div
                      data-testid="geo-3d-section-readout"
                      className="flex items-center justify-between rounded-sm border border-line-soft bg-paper-shade/45 px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums"
                    >
                      <span>{crossSection ? crossSection.shapeLabel : "展开态隐藏截面"}</span>
                      <strong>
                        截面面积 S截 = {crossSection ? fmt(crossSection.area, 3) : "—"}
                      </strong>
                    </div>
                  </div>
                ) : null}
              </Paper>
            </div>

            {/* 右栏：展开图折叠动画与表面积/体积公式读数 */}
            <div className="space-y-3">
              <Paper stock="paper" rules="none" seed="geo-3d-net" className="space-y-2.5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                    <Layers className="size-3.5 text-green" />
                    <span>展开图折叠动画（Net Folding）</span>
                  </span>
                  {solidMeta.supportsNet && !isReadonly ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={isPlayingNet ? "secondary" : "outline"}
                      data-testid="geo-3d-net-play-btn"
                      onClick={() => setIsPlayingNet((p) => !p)}
                      className="h-6 gap-1 px-2 text-xs"
                    >
                      {isPlayingNet ? <Pause className="size-3" /> : <Play className="size-3" />}
                      <span>{isPlayingNet ? "暂停" : "播放动画"}</span>
                    </Button>
                  ) : null}
                </div>

                {solidMeta.supportsNet ? (
                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between font-mono">
                      <span>展开进度（0% 闭合 → 100% 平面展开）</span>
                      <strong className="tabular-nums">{Math.round(unfoldPct)}%</strong>
                    </div>
                    <input
                      type="range"
                      disabled={isReadonly}
                      data-testid="geo-3d-unfold-slider"
                      min={0}
                      max={100}
                      step={1}
                      value={unfoldPct}
                      onChange={(e) => {
                        setIsPlayingNet(false);
                        setUnfoldPct(Number(e.target.value));
                      }}
                      className="w-full accent-ink-you"
                    />
                  </label>
                ) : (
                  <p className="text-xs text-ink-muted">
                    球面为高斯曲率非零的不可展曲面，无法无畸变展开为平面图形；可使用左侧截平面探究任意大圆/小圆截面。
                  </p>
                )}
              </Paper>

              <Paper
                stock="paper"
                rules="none"
                seed="geo-3d-metrics"
                data-testid="geo-3d-metrics-panel"
                className="space-y-2 p-3"
              >
                <div className="text-xs font-bold text-ink">表面积与体积公式及精确数值</div>
                <div className="space-y-1.5 font-mono text-xs tabular-nums">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/40 px-2.5 py-2">
                    <div className="text-ink-muted">表面积公式：{metrics.surfaceAreaFormula}</div>
                    <div className="mt-0.5 text-sm font-bold text-ink">
                      S表 = {fmt(metrics.surfaceArea, 4)}
                      <span className="ml-2 text-xs font-normal text-ink-muted">
                        （侧面积 S侧 = {fmt(metrics.lateralArea, 3)}）
                      </span>
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/40 px-2.5 py-2">
                    <div className="text-ink-muted">体积公式：{metrics.volumeFormula}</div>
                    <div className="mt-0.5 text-sm font-bold text-ink">
                      V = {fmt(metrics.volume, 4)}
                    </div>
                  </div>
                </div>
              </Paper>
            </div>
          </>
        }
      />
    </div>
  );
}
