import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AlertTriangle, RotateCcw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import {
  createDefaultPhysicsOpticsLabState,
  deserializePhysicsOpticsLabState,
} from "../../state";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import type {
  LensType,
  OpticsExperimentTab,
  PhysicsOpticsLabState,
  SubjectToolContextProps,
} from "../../types";
import {
  OPTICAL_MEDIUM_PRESETS,
  solveSnellRefraction,
  solveThinLens,
} from "./optics-engine";
import { OpticsExtendedTabs, type ExtendedOpticsTabId } from "./OpticsExtendedTabs";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

const LENS_SVG_W = 560;
const LENS_SVG_H = 290;
const LENS_CX = 280;
const LENS_CY = 150;
const PX_PER_CM = 6.2;

export function PhysicsOpticsLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<PhysicsOpticsLabState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<PhysicsOpticsLabState>(() =>
    deserializePhysicsOpticsLabState(initialState),
  );
  const [draggingObj, setDraggingObj] = useState(false);
  const [extendedTab, setExtendedTab] = useState<ExtendedOpticsTabId | null>(null);
  const lensSvgRef = useRef<SVGSVGElement | null>(null);

  const updateState = useCallback(
    (updater: (prev: PhysicsOpticsLabState) => PhysicsOpticsLabState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const lensResult = useMemo(() => solveThinLens(state.lens), [state.lens]);
  const snellResult = useMemo(() => solveSnellRefraction(state.refraction), [state.refraction]);

  const handlePointerToObjectDistance = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (isReadonly || !lensSvgRef.current) return;
    const rect = lensSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * LENS_SVG_W;
    const rawCm = (LENS_CX - svgX) / PX_PER_CM;
    const clampedCm = Math.round(Math.min(40, Math.max(4, rawCm)) * 2) / 2;
    updateState((prev) => ({
      ...prev,
      lens: { ...prev.lens, objectDistanceCm: clampedCm },
    }));
  };

  /* ---------------- 透镜光路坐标计算 ---------------- */
  const lensCoords = useMemo(() => {
    const { lensType, objectDistanceCm: u, focalLengthCm: fMag, objectHeightCm: h } = state.lens;
    const objX = LENS_CX - u * PX_PER_CM;
    const objTopY = LENS_CY - h * (PX_PER_CM * 1.4);
    const fLeftX = LENS_CX - fMag * PX_PER_CM;
    const fRightX = LENS_CX + fMag * PX_PER_CM;
    const f2LeftX = LENS_CX - 2 * fMag * PX_PER_CM;
    const f2RightX = LENS_CX + 2 * fMag * PX_PER_CM;

    const hasImage = !lensResult.noImage && lensResult.imageDistanceCm !== null && lensResult.imageHeightCm !== null;
    const rawImgX = hasImage ? LENS_CX + lensResult.imageDistanceCm! * PX_PER_CM : LENS_CX + 240;
    const rawImgTopY = hasImage ? LENS_CY - lensResult.imageHeightCm! * (PX_PER_CM * 1.4) : LENS_CY;
    const clampedImgX = Math.min(LENS_SVG_W - 18, Math.max(18, rawImgX));
    const clampedImgTopY = Math.min(LENS_SVG_H - 18, Math.max(18, rawImgTopY));

    // 光线 1：平行主光轴入射至透镜 (LENS_CX, objTopY)
    // 凸透镜射向右焦点 (fRightX, LENS_CY)；凹透镜仿佛从左焦点 (fLeftX, LENS_CY) 射出
    const ray1DirX = lensType === "convex" ? fRightX - LENS_CX : LENS_CX - fLeftX;
    const ray1DirY = lensType === "convex" ? LENS_CY - objTopY : objTopY - LENS_CY;
    const ray1Scale = (LENS_SVG_W - LENS_CX) / Math.max(1, ray1DirX);
    const ray1OutX = LENS_SVG_W;
    const ray1OutY = objTopY + ray1DirY * ray1Scale;

    // 光线 2：过光心 (LENS_CX, LENS_CY) 直线传播
    const ray2Slope = (LENS_CY - objTopY) / Math.max(1, LENS_CX - objX);
    const ray2OutX = LENS_SVG_W;
    const ray2OutY = LENS_CY + ray2Slope * (LENS_SVG_W - LENS_CX);

    // 光线 3：凸透镜过左焦点射向透镜后平行射出；凹透镜瞄准右焦点射向透镜后平行射出
    const targetFX = lensType === "convex" ? fLeftX : fRightX;
    const denom3 = targetFX - objX;
    const lensHit3Y =
      Math.abs(denom3) > 1
        ? objTopY + ((LENS_CY - objTopY) / denom3) * (LENS_CX - objX)
        : objTopY;
    const ray3Valid = Math.abs(denom3) > 1 && lensHit3Y >= 24 && lensHit3Y <= LENS_SVG_H - 24;

    return {
      objX,
      objTopY,
      fLeftX,
      fRightX,
      f2LeftX,
      f2RightX,
      hasImage,
      imgX: clampedImgX,
      imgTopY: clampedImgTopY,
      rawImgX,
      rawImgTopY,
      ray1OutX,
      ray1OutY,
      ray2OutX,
      ray2OutY,
      ray3Valid,
      lensHit3Y,
    };
  }, [state.lens, lensResult]);

  /* ---------------- 折射与全反射光路坐标 ---------------- */
  const snellCoords = useMemo(() => {
    const cx = 270;
    const cy = 145;
    const rayLen = 128;
    const th1 = (snellResult.incidentAngleDeg * Math.PI) / 180;
    const incStartX = cx - rayLen * Math.sin(th1);
    const incStartY = cy - rayLen * Math.cos(th1);
    const refEndX = cx + rayLen * Math.sin(th1);
    const refEndY = cy - rayLen * Math.cos(th1);

    let refrEndX: number | null = null;
    let refrEndY: number | null = null;
    let th2: number | null = null;
    if (!snellResult.isTotalInternalReflection && snellResult.refractedAngleDeg !== null) {
      th2 = (snellResult.refractedAngleDeg * Math.PI) / 180;
      refrEndX = cx + rayLen * Math.sin(th2);
      refrEndY = cy + rayLen * Math.cos(th2);
    }

    // 动态计算角度标注坐标：置于对应光线外侧，避免在任意角度下压线或与法线重叠
    const labelDist = 76;
    const incLabelX = Math.max(72, cx - labelDist * Math.sin(th1) - 14);
    const incLabelY = Math.min(cy - 18, cy - labelDist * Math.cos(th1) + 4);
    const refLabelX = Math.min(468, cx + labelDist * Math.sin(th1) + 14);
    const refLabelY = Math.min(cy - 18, cy - labelDist * Math.cos(th1) + 4);
    const refrLabelX =
      th2 !== null ? Math.min(468, cx + labelDist * Math.sin(th2) + 14) : cx + 18;
    const refrLabelY =
      th2 !== null ? Math.max(cy + 22, cy + labelDist * Math.cos(th2) - 2) : cy + 36;

    return {
      cx,
      cy,
      th1,
      th2,
      incStartX,
      incStartY,
      refEndX,
      refEndY,
      refrEndX,
      refrEndY,
      incLabelX,
      incLabelY,
      refLabelX,
      refLabelY,
      refrLabelX,
      refrLabelY,
    };
  }, [snellResult]);

  const handleResetDefaults = () => {
    if (isReadonly) return;
    const def = createDefaultPhysicsOpticsLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
  };

  return (
    <div className="space-y-4" data-testid="physics-optics-lab-plugin">
      {/* 顶部实验切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="物理光学仿真实验">
          {(
            [
              { id: "lens", label: "凸透镜 / 凹透镜成像规律" },
              { id: "refraction", label: "光的反射与折射（全反射）" },
            ] as const
          ).map((tab) => {
            const active = extendedTab === null && state.activeTab === tab.id;
            return (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                size="sm"
                variant={active ? "secondary" : "outline"}
                data-testid={`optics-tab-${tab.id}`}
                onClick={() => {
                  setExtendedTab(null);
                  updateState((prev) => ({ ...prev, activeTab: tab.id as OpticsExperimentTab }));
                }}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {tab.label}
              </Button>
            );
          })}
          {(
            [
              { id: "mirror", label: "平面镜与球面镜" },
              { id: "dispersion", label: "三棱镜色散与双缝干涉" },
              { id: "wave", label: "机械波、驻波与多普勒" },
            ] as const
          ).map((tab) => {
            const active = extendedTab === tab.id;
            return (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                size="sm"
                variant={active ? "secondary" : "outline"}
                data-testid={`optics-tab-${tab.id}`}
                onClick={() => setExtendedTab(tab.id)}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {tab.label}
              </Button>
            );
          })}
        </div>

        {!isReadonly ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleResetDefaults}
            className="h-7 gap-1 px-2 text-xs text-ink-muted"
          >
            <RotateCcw className="size-3.5" />
            <span>恢复默认</span>
          </Button>
        ) : null}
      </div>

      {/* ================= 实验 C-E：PhET 扩展光学与波动实验 ================= */}
      {extendedTab !== null ? (
        <OpticsExtendedTabs activeTab={extendedTab} isReadonly={isReadonly} />
      ) : null}

      {/* ================= 实验 A：透镜成像 ================= */}
      {extendedTab === null && state.activeTab === "lens" ? (
        <SubjectToolWorkspaceLayout
          testId="optics-lens-view"
          controlsTestId="optics-lens-controls"
          stage={
            <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                ref={lensSvgRef}
                viewBox={`0 0 ${LENS_SVG_W} ${LENS_SVG_H}`}
                role="img"
                aria-label="透镜成像三维典型光路仿真画布"
                data-testid="optics-lens-svg"
                onPointerMove={(e) => {
                  if (draggingObj) handlePointerToObjectDistance(e);
                }}
                onPointerUp={() => setDraggingObj(false)}
                onPointerLeave={() => setDraggingObj(false)}
                className="mx-auto block h-auto max-h-[360px] w-full touch-none select-none"
              >
                {/* 主光轴 */}
                <line
                  x1="12"
                  y1={LENS_CY}
                  x2={LENS_SVG_W - 12}
                  y2={LENS_CY}
                  stroke="var(--ll-ink-muted, #463f38)"
                  strokeWidth="1.4"
                  strokeDasharray="6 4"
                />

                {/* 焦点 F 与 2F 刻度标记 */}
                {[
                  { x: lensCoords.f2LeftX, label: "2F" },
                  { x: lensCoords.fLeftX, label: "F" },
                  { x: lensCoords.fRightX, label: "F'" },
                  { x: lensCoords.f2RightX, label: "2F'" },
                ].map((pt) =>
                  pt.x > 16 && pt.x < LENS_SVG_W - 16 ? (
                    <g key={pt.label}>
                      <circle cx={pt.x} cy={LENS_CY} r="3.5" fill="var(--ll-ink, #1e1b18)" />
                      <text
                        x={pt.x}
                        y={LENS_CY + 16}
                        textAnchor="middle"
                        fontSize="11"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--ll-ink-muted, #463f38)"
                      >
                        {pt.label}
                      </text>
                    </g>
                  ) : null,
                )}

                {/* 透镜图形（凸透镜双凸弧 / 凹透镜双凹弧） */}
                {state.lens.lensType === "convex" ? (
                  <path
                    d={`M ${LENS_CX} 26 Q ${LENS_CX + 18} ${LENS_CY} ${LENS_CX} ${LENS_SVG_H - 26} Q ${LENS_CX - 18} ${LENS_CY} ${LENS_CX} 26 Z`}
                    fill="var(--ll-ink-you, #2b5b84)"
                    fillOpacity="0.16"
                    stroke="var(--ll-ink-you, #2b5b84)"
                    strokeWidth="2.2"
                  />
                ) : (
                  <path
                    d={`M ${LENS_CX - 14} 26 L ${LENS_CX + 14} 26 Q ${LENS_CX + 4} ${LENS_CY} ${LENS_CX + 14} ${LENS_SVG_H - 26} L ${LENS_CX - 14} ${LENS_SVG_H - 26} Q ${LENS_CX - 4} ${LENS_CY} ${LENS_CX - 14} 26 Z`}
                    fill="var(--ll-ink-you, #2b5b84)"
                    fillOpacity="0.16"
                    stroke="var(--ll-ink-you, #2b5b84)"
                    strokeWidth="2.2"
                  />
                )}
                <text x={LENS_CX} y="18" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                  {state.lens.lensType === "convex" ? "凸透镜" : "凹透镜"}
                </text>

                {/* 光线 1：平行主光轴 -> 折向焦点 */}
                <line
                  x1={lensCoords.objX}
                  y1={lensCoords.objTopY}
                  x2={LENS_CX}
                  y2={lensCoords.objTopY}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth="2"
                />
                <line
                  x1={LENS_CX}
                  y1={lensCoords.objTopY}
                  x2={lensCoords.ray1OutX}
                  y2={lensCoords.ray1OutY}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth="2"
                />

                {/* 光线 2：过光心不偏折 */}
                <line
                  x1={lensCoords.objX}
                  y1={lensCoords.objTopY}
                  x2={lensCoords.ray2OutX}
                  y2={lensCoords.ray2OutY}
                  stroke="var(--ll-green, #2f7d4d)"
                  strokeWidth="2"
                />

                {/* 光线 3：过焦点 -> 平行主光轴射出 */}
                {lensCoords.ray3Valid ? (
                  <>
                    <line
                      x1={lensCoords.objX}
                      y1={lensCoords.objTopY}
                      x2={LENS_CX}
                      y2={lensCoords.lensHit3Y}
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1.8"
                    />
                    <line
                      x1={LENS_CX}
                      y1={lensCoords.lensHit3Y}
                      x2={LENS_SVG_W}
                      y2={lensCoords.lensHit3Y}
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1.8"
                    />
                  </>
                ) : null}

                {/* 虚像反向延长线 */}
                {lensCoords.hasImage && lensResult.isReal === false ? (
                  <>
                    <line
                      x1={LENS_CX}
                      y1={lensCoords.objTopY}
                      x2={lensCoords.imgX}
                      y2={lensCoords.imgTopY}
                      stroke="var(--ll-red, #c94a3c)"
                      strokeWidth="1.5"
                      strokeDasharray="5 4"
                    />
                    <line
                      x1={LENS_CX}
                      y1={LENS_CY}
                      x2={lensCoords.imgX}
                      y2={lensCoords.imgTopY}
                      stroke="var(--ll-green, #2f7d4d)"
                      strokeWidth="1.5"
                      strokeDasharray="5 4"
                    />
                  </>
                ) : null}

                {/* 物块（蜡烛/箭头，可左右拖拽调节物距 u） */}
                <g
                  onPointerDown={(e) => {
                    if (isReadonly) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDraggingObj(true);
                  }}
                  className={isReadonly ? "" : "cursor-ew-resize"}
                >
                  <line
                    x1={lensCoords.objX}
                    y1={LENS_CY}
                    x2={lensCoords.objX}
                    y2={lensCoords.objTopY}
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                  <polygon
                    points={`${lensCoords.objX},${lensCoords.objTopY - 8} ${lensCoords.objX - 6},${lensCoords.objTopY + 4} ${lensCoords.objX + 6},${lensCoords.objTopY + 4}`}
                    fill="var(--ll-marker, #d96b38)"
                  />
                  <text
                    x={lensCoords.objX}
                    y={LENS_CY + 30}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill="var(--ll-ink, #1e1b18)"
                  >
                    物 (u={fmt(state.lens.objectDistanceCm, 1)}cm)
                  </text>
                </g>

                {/* 像（实像实线 / 虚像虚线） */}
                {lensCoords.hasImage ? (
                  <g>
                    <line
                      x1={lensCoords.imgX}
                      y1={LENS_CY}
                      x2={lensCoords.imgX}
                      y2={lensCoords.imgTopY}
                      stroke="var(--ll-ink-you, #2b5b84)"
                      strokeWidth="3.5"
                      strokeDasharray={lensResult.isReal ? undefined : "5 3"}
                      strokeLinecap="round"
                    />
                    <circle cx={lensCoords.imgX} cy={lensCoords.imgTopY} r="4.5" fill="var(--ll-ink-you, #2b5b84)" />
                    <text
                      x={lensCoords.imgX}
                      y={lensCoords.imgTopY < LENS_CY ? lensCoords.imgTopY - 10 : lensCoords.imgTopY + 16}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      fill="var(--ll-ink-you, #2b5b84)"
                    >
                      {lensResult.isReal ? "实像" : "虚像"}
                    </text>
                  </g>
                ) : (
                  <text
                    x={LENS_CX + 120}
                    y={LENS_CY - 28}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="700"
                    fill="var(--ll-marker, #d96b38)"
                  >
                    平行光出射 · 不成像 (u = f)
                  </text>
                )}
              </svg>
            </div>

            {/* 成像性质与公式计算结果 */}
            <Paper stock="paper" rules="none" seed="opt-lens-res" className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                  <Sparkles className="size-3.5 text-ink-you" />
                  <span>成像性质：</span>
                  <span data-testid="optics-lens-nature" className="text-ink-you">
                    {lensResult.natureSummaryZh}
                  </span>
                </span>
                <Badge variant="secondary" className="text-xs">
                  {lensResult.applicationZh}
                </Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">像距 v</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink">
                    {lensResult.imageDistanceCm === null ? "∞（不成像）" : `${fmt(lensResult.imageDistanceCm)} cm`}
                  </div>
                </div>
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">放大率 m = -v/u</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink-you">
                    {lensResult.magnification === null ? "—" : `${fmt(lensResult.magnification)}×`}
                  </div>
                </div>
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">像高 h'</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink">
                    {lensResult.imageHeightCm === null ? "—" : `${fmt(lensResult.imageHeightCm)} cm`}
                  </div>
                </div>
              </div>
            </Paper>
            </>
          }
          controls={
            <>
            {/* 左卡：透镜类型切换与快速定位经典物距 */}
            <Paper stock="paper" rules="none" seed="opt-lens-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">透镜类型与经典物距（画布内可拖拽蜡烛）</div>
              <div className="flex gap-2" role="group" aria-label="透镜类型切换">
                {(
                  [
                    { id: "convex", label: "凸透镜（会聚）" },
                    { id: "concave", label: "凹透镜（发散）" },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    disabled={isReadonly}
                    variant={state.lens.lensType === item.id ? "secondary" : "outline"}
                    data-testid={`optics-lens-type-${item.id}`}
                    onClick={() =>
                      updateState((prev) => ({
                        ...prev,
                        lens: { ...prev.lens, lensType: item.id as LensType },
                      }))
                    }
                    className="h-7 flex-1 text-xs"
                  >
                    {item.label}
                  </Button>
                ))}
              </div>

              <div className="space-y-1.5 border-t border-line-soft pt-2 text-xs text-ink-muted">
                <div className="font-medium text-ink">快速定位经典物距</div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: "u = 2.5f", factor: 2.5 },
                    { label: "u = 2f", factor: 2.0 },
                    { label: "u = 1.5f", factor: 1.5 },
                    { label: "u = f", factor: 1.0 },
                    { label: "u = 0.6f", factor: 0.6 },
                  ].map((q) => (
                    <Button
                      key={q.label}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() => {
                        const targetU = Math.min(40, Math.max(4, Number((state.lens.focalLengthCm * q.factor).toFixed(1))));
                        updateState((prev) => ({
                          ...prev,
                          lens: { ...prev.lens, objectDistanceCm: targetU },
                        }));
                      }}
                      className="h-6 px-2 font-mono text-xs"
                    >
                      {q.label}
                    </Button>
                  ))}
                </div>
              </div>
            </Paper>

            {/* 右卡：物距、焦距与物高参数滑块 */}
            <Paper stock="paper" rules="none" seed="opt-lens-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">光学参数精细调节</div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>物距 u</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.lens.objectDistanceCm, 1)} cm</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={40}
                  step={0.5}
                  disabled={isReadonly}
                  value={state.lens.objectDistanceCm}
                  aria-label="调节物距"
                  onChange={(e) => {
                    const objectDistanceCm = Number(e.target.value);
                    updateState((prev) => ({ ...prev, lens: { ...prev.lens, objectDistanceCm } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>焦距 |f|</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.lens.focalLengthCm, 1)} cm</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={20}
                  step={0.5}
                  disabled={isReadonly}
                  value={state.lens.focalLengthCm}
                  aria-label="调节焦距"
                  onChange={(e) => {
                    const focalLengthCm = Number(e.target.value);
                    updateState((prev) => ({ ...prev, lens: { ...prev.lens, focalLengthCm } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>物高 h</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.lens.objectHeightCm, 1)} cm</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={8}
                  step={0.5}
                  disabled={isReadonly}
                  value={state.lens.objectHeightCm}
                  aria-label="调节物高"
                  onChange={(e) => {
                    const objectHeightCm = Number(e.target.value);
                    updateState((prev) => ({ ...prev, lens: { ...prev.lens, objectHeightCm } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= 实验 B：反射、折射与全反射 ================= */}
      {extendedTab === null && state.activeTab === "refraction" ? (
        <SubjectToolWorkspaceLayout
          testId="optics-refraction-view"
          controlsTestId="optics-refraction-controls"
          stage={
            <>
            {snellResult.isTotalInternalReflection ? (
              <div
                role="alert"
                data-testid="optics-tir-alert"
                className="flex items-center gap-2 rounded-sm border border-marker/60 bg-marker/15 p-2.5 text-xs font-bold text-marker"
              >
                <AlertTriangle className="size-4 shrink-0" />
                <span>
                  已触发全反射（TIR）！光密介质 n₁={fmt(state.refraction.n1)} → 光疏介质 n₂={fmt(state.refraction.n2)}，入射角 θ₁ ≥ 临界角 θc={fmt(snellResult.criticalAngleDeg ?? 0, 1)}°。
                </span>
              </div>
            ) : null}

            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 540 290"
                role="img"
                aria-label="光的反射、折射与全反射交互画布"
                data-testid="optics-refraction-svg"
                className="mx-auto block h-auto max-h-[360px] w-full select-none"
              >
                {/* 上介质区域 n1 */}
                <rect
                  x="0"
                  y="0"
                  width="540"
                  height={snellCoords.cy}
                  fill="var(--ll-ink-you, #2b5b84)"
                  fillOpacity={Math.min(0.26, Math.max(0.03, (state.refraction.n1 - 1) * 0.18))}
                />
                {/* 下介质区域 n2 */}
                <rect
                  x="0"
                  y={snellCoords.cy}
                  width="540"
                  height={290 - snellCoords.cy}
                  fill="var(--ll-green, #2f7d4d)"
                  fillOpacity={Math.min(0.28, Math.max(0.04, (state.refraction.n2 - 1) * 0.18))}
                />

                {/* 介质分界面 */}
                <line
                  x1="0"
                  y1={snellCoords.cy}
                  x2="540"
                  y2={snellCoords.cy}
                  stroke="var(--ll-ink, #1e1b18)"
                  strokeWidth="2"
                />

                {/* 法线 */}
                <line
                  x1={snellCoords.cx}
                  y1="14"
                  x2={snellCoords.cx}
                  y2="276"
                  stroke="var(--ll-ink-muted, #463f38)"
                  strokeWidth="1.4"
                  strokeDasharray="6 4"
                />
                <text x={snellCoords.cx + 6} y="24" fontSize="10" fill="var(--ll-ink-muted, #463f38)">
                  法线 N
                </text>

                {/* 介质折射率标签 */}
                <text x="16" y="26" fontSize="12" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                  上介质 n₁ = {fmt(state.refraction.n1)}
                </text>
                <text x="16" y={snellCoords.cy + 22} fontSize="12" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                  下介质 n₂ = {fmt(state.refraction.n2)}
                </text>

                {/* 入射光线 */}
                <line
                  x1={snellCoords.incStartX}
                  y1={snellCoords.incStartY}
                  x2={snellCoords.cx}
                  y2={snellCoords.cy}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth="3"
                />
                <circle cx={snellCoords.incStartX} cy={snellCoords.incStartY} r="5" fill="var(--ll-red, #c94a3c)" />

                {/* 反射光线（全反射时加粗高亮） */}
                <line
                  x1={snellCoords.cx}
                  y1={snellCoords.cy}
                  x2={snellCoords.refEndX}
                  y2={snellCoords.refEndY}
                  stroke="var(--ll-marker, #d96b38)"
                  strokeWidth={snellResult.isTotalInternalReflection ? "3.4" : "2.2"}
                  strokeDasharray={snellResult.isTotalInternalReflection ? undefined : "7 3"}
                />

                {/* 折射光线 */}
                {snellCoords.refrEndX !== null && snellCoords.refrEndY !== null ? (
                  <line
                    x1={snellCoords.cx}
                    y1={snellCoords.cy}
                    x2={snellCoords.refrEndX}
                    y2={snellCoords.refrEndY}
                    stroke="var(--ll-ink-you, #2b5b84)"
                    strokeWidth="3"
                  />
                ) : null}

                {/* 入射点 */}
                <circle cx={snellCoords.cx} cy={snellCoords.cy} r="4.5" fill="var(--ll-ink, #1e1b18)" />

                {/* 角度弧线与读数标注（动态偏移到光线外侧并附浅纸色描边，避免压线） */}
                {snellCoords.th1 > 0.04 ? (
                  <>
                    <path
                      d={`M ${snellCoords.cx} ${snellCoords.cy - 28} A 28 28 0 0 0 ${snellCoords.cx - 28 * Math.sin(snellCoords.th1)} ${snellCoords.cy - 28 * Math.cos(snellCoords.th1)}`}
                      fill="none"
                      stroke="var(--ll-red, #c94a3c)"
                      strokeWidth="1.4"
                      strokeOpacity="0.8"
                    />
                    <path
                      d={`M ${snellCoords.cx} ${snellCoords.cy - 28} A 28 28 0 0 1 ${snellCoords.cx + 28 * Math.sin(snellCoords.th1)} ${snellCoords.cy - 28 * Math.cos(snellCoords.th1)}`}
                      fill="none"
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1.4"
                      strokeOpacity="0.8"
                    />
                  </>
                ) : null}
                {snellCoords.th2 !== null && snellCoords.th2 > 0.04 ? (
                  <path
                    d={`M ${snellCoords.cx} ${snellCoords.cy + 28} A 28 28 0 0 0 ${snellCoords.cx + 28 * Math.sin(snellCoords.th2)} ${snellCoords.cy + 28 * Math.cos(snellCoords.th2)}`}
                    fill="none"
                    stroke="var(--ll-ink-you, #2b5b84)"
                    strokeWidth="1.4"
                    strokeOpacity="0.8"
                  />
                ) : null}
                <text
                  x={snellCoords.incLabelX}
                  y={snellCoords.incLabelY}
                  textAnchor="end"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-red, #c94a3c)"
                  data-testid="optics-theta1-label"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  θ₁={fmt(snellResult.incidentAngleDeg, 1)}°
                </text>
                <text
                  x={snellCoords.refLabelX}
                  y={snellCoords.refLabelY}
                  textAnchor="start"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-marker, #d96b38)"
                  data-testid="optics-thetar-label"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  θᵣ={fmt(snellResult.reflectionAngleDeg, 1)}°
                </text>
                {snellResult.refractedAngleDeg !== null ? (
                  <text
                    x={snellCoords.refrLabelX}
                    y={snellCoords.refrLabelY}
                    textAnchor="start"
                    fontSize="11"
                    fontFamily="var(--font-mono)"
                    fontWeight="700"
                    fill="var(--ll-ink-you, #2b5b84)"
                    data-testid="optics-theta2-label"
                    style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                  >
                    θ₂={fmt(snellResult.refractedAngleDeg, 1)}°
                  </text>
                ) : (
                  <text
                    x={snellCoords.cx + 18}
                    y={snellCoords.cy + 36}
                    textAnchor="start"
                    fontSize="11"
                    fontWeight="700"
                    fill="var(--ll-marker, #d96b38)"
                    style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                  >
                    无折射光（全反射）
                  </text>
                )}
              </svg>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Paper stock="paper" rules="none" seed="snell-r" className="p-2.5">
                <div className="text-xs text-ink-muted">反射角 θᵣ</div>
                <div className="mt-0.5 font-mono text-base font-bold text-marker tabular-nums">
                  {fmt(snellResult.reflectionAngleDeg, 1)}°
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="snell-t2" className="p-2.5">
                <div className="text-xs text-ink-muted">折射角 θ₂</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums">
                  {snellResult.refractedAngleDeg === null ? "全反射" : `${fmt(snellResult.refractedAngleDeg, 1)}°`}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="snell-tc" className="p-2.5">
                <div className="text-xs text-ink-muted">全反射临界角 θc</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                  {snellResult.criticalAngleDeg === null ? "无（n₁ ≤ n₂）" : `${fmt(snellResult.criticalAngleDeg, 1)}°`}
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：入射角与上介质折射率 */}
            <Paper stock="paper" rules="none" seed="snell-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">入射角与上介质折射率（n₁ sinθ₁ = n₂ sinθ₂）</div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>入射角 θ₁</span>
                  <span className="font-mono font-bold tabular-nums">{state.refraction.incidentAngleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={89}
                  step={1}
                  disabled={isReadonly}
                  value={state.refraction.incidentAngleDeg}
                  aria-label="调节入射角"
                  onChange={(e) => {
                    const incidentAngleDeg = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      refraction: { ...prev.refraction, incidentAngleDeg },
                    }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1.5 border-t border-line-soft pt-2">
                <div className="flex justify-between text-xs">
                  <span>上介质折射率 n₁</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.refraction.n1)}</span>
                </div>
                <input
                  type="range"
                  min={1.0}
                  max={2.6}
                  step={0.01}
                  disabled={isReadonly}
                  value={state.refraction.n1}
                  aria-label="调节上介质折射率"
                  onChange={(e) => {
                    const n1 = Number(e.target.value);
                    updateState((prev) => ({ ...prev, refraction: { ...prev.refraction, n1 } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
                <div className="flex flex-wrap gap-1">
                  {OPTICAL_MEDIUM_PRESETS.map((m) => (
                    <Button
                      key={`n1-${m.id}`}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={Math.abs(state.refraction.n1 - m.n) < 0.02 ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((prev) => ({ ...prev, refraction: { ...prev.refraction, n1: m.n } }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {m.labelZh}
                    </Button>
                  ))}
                </div>
              </div>
            </Paper>

            {/* 右卡：下介质折射率 */}
            <Paper stock="paper" rules="none" seed="snell-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">下介质折射率与材质预设</div>
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span>下介质折射率 n₂</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.refraction.n2)}</span>
                </div>
                <input
                  type="range"
                  min={1.0}
                  max={2.6}
                  step={0.01}
                  disabled={isReadonly}
                  value={state.refraction.n2}
                  aria-label="调节下介质折射率"
                  onChange={(e) => {
                    const n2 = Number(e.target.value);
                    updateState((prev) => ({ ...prev, refraction: { ...prev.refraction, n2 } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
                <div className="flex flex-wrap gap-1">
                  {OPTICAL_MEDIUM_PRESETS.map((m) => (
                    <Button
                      key={`n2-${m.id}`}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={Math.abs(state.refraction.n2 - m.n) < 0.02 ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((prev) => ({ ...prev, refraction: { ...prev.refraction, n2: m.n } }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {m.labelZh}
                    </Button>
                  ))}
                </div>
              </div>
            </Paper>
            </>
          }
        />
      ) : null}
    </div>
  );
}

export default PhysicsOpticsLabPlugin;
