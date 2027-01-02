import { useCallback, useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  createDefaultGeographyAstronomyLabState,
  deserializeGeographyAstronomyLabState,
} from "../../state";
import type {
  CirculationLayerMode,
  ContourTerrainId,
  GeoAstronomyExperimentTab,
  GeographyAstronomyLabState,
  SubjectToolContextProps,
} from "../../types";
import {
  CIRCULATION_FEATURES,
  computeFlightArrival,
  computeSolarMetrics,
  computeWindBeltSeasonShiftDeg,
  CONTOUR_TERRAIN_SPECS,
  convertWorldTimes,
  evaluateTerrainElevation,
  generateTerrainProfile,
  LATITUDE_PRESETS,
  SOLAR_TERM_PRESETS,
  WORLD_CITIES,
} from "./geo-astronomy-engine";

export function GeographyAstronomyLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<GeographyAstronomyLabState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<GeographyAstronomyLabState>(() =>
    deserializeGeographyAstronomyLabState(initialState),
  );
  const [draggingHandle, setDraggingHandle] = useState<"A" | "B" | null>(null);
  const contourSvgRef = useRef<SVGSVGElement | null>(null);

  const updateState = useCallback(
    (updater: (prev: GeographyAstronomyLabState) => GeographyAstronomyLabState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const handleResetDefaults = () => {
    if (isReadonly) return;
    const def = createDefaultGeographyAstronomyLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
  };

  /* ---------------- Tab 1：地球公转与太阳高度角 ---------------- */
  const solar = useMemo(
    () => computeSolarMetrics(state.earthOrbit),
    [state.earthOrbit],
  );

  const orbitAngleRad = ((state.earthOrbit.dayOfYear - 80) / 365) * 2 * Math.PI;
  const earthOrbitX = 148 + Math.cos(orbitAngleRad) * 86;
  const earthOrbitY = 152 - Math.sin(orbitAngleRad) * 62;

  /* ---------------- Tab 2：等高线地形与剖面图 ---------------- */
  const profile = useMemo(
    () => generateTerrainProfile(state.contour),
    [state.contour],
  );

  const activeTerrainSpec = useMemo(
    () => CONTOUR_TERRAIN_SPECS.find((t) => t.id === state.contour.terrainId) ?? CONTOUR_TERRAIN_SPECS[0],
    [state.contour.terrainId],
  );

  // 采样 12×12 等高线热力/点阵网格以在 SVG 左侧绘制直观高程层次
  const contourCells = useMemo(() => {
    const cells: Array<{ x: number; y: number; elev: number }> = [];
    for (let gy = 0; gy < 12; gy += 1) {
      for (let gx = 0; gx < 12; gx += 1) {
        const tx = ((gx + 0.5) / 12) * 100;
        const ty = ((gy + 0.5) / 12) * 100;
        cells.push({
          x: gx * 22,
          y: gy * 22,
          elev: evaluateTerrainElevation(state.contour.terrainId, tx, ty),
        });
      }
    }
    return cells;
  }, [state.contour.terrainId]);

  const handleContourPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isReadonly || !draggingHandle || !contourSvgRef.current) return;
    const rect = contourSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * 600;
    const svgY = ((e.clientY - rect.top) / rect.height) * 300;
    const nx = Math.max(5, Math.min(95, ((svgX - 24) / 264) * 100));
    const ny = Math.max(5, Math.min(95, ((svgY - 18) / 264) * 100));
    updateState((prev) => ({
      ...prev,
      contour:
        draggingHandle === "A"
          ? { ...prev.contour, pointAX: Number(nx.toFixed(1)), pointAY: Number(ny.toFixed(1)) }
          : { ...prev.contour, pointBX: Number(nx.toFixed(1)), pointBY: Number(ny.toFixed(1)) },
    }));
  };

  /* ---------------- Tab 3：大气环流、洋流与板块构造 ---------------- */
  const layerFeatures = useMemo(
    () => CIRCULATION_FEATURES.filter((f) => f.layer === state.circulation.layerMode),
    [state.circulation.layerMode],
  );

  const selectedFeature = useMemo(
    () =>
      layerFeatures.find((f) => f.id === state.circulation.selectedFeatureId) ??
      layerFeatures[0] ??
      null,
    [layerFeatures, state.circulation.selectedFeatureId],
  );

  const windShiftDeg = useMemo(
    () => computeWindBeltSeasonShiftDeg(state.circulation.seasonMonth),
    [state.circulation.seasonMonth],
  );

  /* ---------------- Tab 4：全球时区与国际日界线 ---------------- */
  const worldTimes = useMemo(
    () =>
      convertWorldTimes({
        baseCityId: state.timezone.baseCityId,
        baseHour: state.timezone.baseHour,
        baseMinute: state.timezone.baseMinute,
        baseDateStr: state.timezone.baseDateStr,
      }),
    [
      state.timezone.baseCityId,
      state.timezone.baseHour,
      state.timezone.baseMinute,
      state.timezone.baseDateStr,
    ],
  );

  const flight = useMemo(
    () =>
      computeFlightArrival({
        originCityId: state.timezone.baseCityId,
        destCityId: state.timezone.destCityId,
        baseHour: state.timezone.baseHour,
        baseMinute: state.timezone.baseMinute,
        baseDateStr: state.timezone.baseDateStr,
        flightHours: state.timezone.flightHours,
      }),
    [state.timezone],
  );

  return (
    <div className="space-y-4" data-testid="geography-astronomy-lab-plugin">
      {/* 顶部 4 个实验 Tab 切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="地理与天文互动实验"
        >
          {(
            [
              { id: "earth-orbit", label: "地球公转与太阳高度角" },
              { id: "contour", label: "等高线与地形剖面图" },
              { id: "circulation", label: "大气环流、洋流与板块" },
              { id: "timezone", label: "全球时区与国际日界线" },
            ] as const
          ).map((tab) => {
            const active = state.activeTab === tab.id;
            return (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                size="sm"
                variant={active ? "secondary" : "outline"}
                data-testid={`geo-tab-${tab.id}`}
                onClick={() =>
                  updateState((prev) => ({
                    ...prev,
                    activeTab: tab.id as GeoAstronomyExperimentTab,
                  }))
                }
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

      {/* ================= Tab 1：地球自转公转、昼夜交替与四季太阳高度角 ================= */}
      {state.activeTab === "earth-orbit" ? (
        <SubjectToolWorkspaceLayout
          testId="geo-earth-orbit-view"
          controlsTestId="geo-earth-orbit-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 600 300"
                role="img"
                aria-label="地球公转、晨昏线与太阳视运动画布"
                data-testid="geo-earth-orbit-svg"
                className="h-auto w-full select-none"
              >
                <rect x={0} y={0} width={600} height={300} fill="var(--ll-paper, #f7f4ec)" />

                {/* 左侧：日地公转轨道 */}
                <ellipse
                  cx={148}
                  cy={152}
                  rx={86}
                  ry={62}
                  fill="none"
                  stroke="var(--ll-line, #c7bfb0)"
                  strokeDasharray="4 4"
                />
                <circle cx={148} cy={152} r={20} fill="var(--ll-marker, #d96b38)" />
                <text x={148} y={156} textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-paper, #f7f4ec)">
                  太阳
                </text>
                <circle cx={earthOrbitX} cy={earthOrbitY} r={11} fill="var(--ll-ink-you, #2c5b8c)" />
                <text
                  x={148}
                  y={62}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--ll-ink-muted, #6b5f52)"
                  data-testid="geo-solar-term-summer"
                >
                  夏至
                </text>
                <text
                  x={148}
                  y={248}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--ll-ink-muted, #6b5f52)"
                  data-testid="geo-solar-term-winter"
                >
                  冬至
                </text>
                <text
                  x={258}
                  y={156}
                  textAnchor="start"
                  fontSize="10"
                  fill="var(--ll-ink-muted, #6b5f52)"
                  data-testid="geo-solar-term-spring"
                >
                  春分
                </text>
                <text
                  x={38}
                  y={156}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--ll-ink-muted, #6b5f52)"
                  data-testid="geo-solar-term-autumn"
                >
                  秋分
                </text>

                {/* 右上：晨昏线与昼夜半球示意 */}
                <g transform="translate(385, 88)">
                  <circle cx={0} cy={0} r={54} fill="var(--ll-ink-you, #2c5b8c)" opacity={0.18} stroke="var(--ll-ink, #23211e)" />
                  {/* 夜半球阴影 */}
                  <path d="M 0 -54 A 54 54 0 0 1 0 54 Z" fill="var(--ll-ink, #23211e)" opacity={0.62} />
                  {/* 地轴（倾斜黄赤交角） */}
                  <line
                    x1={-Math.sin((state.earthOrbit.obliquityDeg * Math.PI) / 180) * 64}
                    y1={-Math.cos((state.earthOrbit.obliquityDeg * Math.PI) / 180) * 64}
                    x2={Math.sin((state.earthOrbit.obliquityDeg * Math.PI) / 180) * 64}
                    y2={Math.cos((state.earthOrbit.obliquityDeg * Math.PI) / 180) * 64}
                    stroke="var(--ll-red, #c94a3c)"
                    strokeWidth={1.8}
                  />
                  {/* 太阳直射光线 */}
                  <line x1={-96} y1={0} x2={-54} y2={0} stroke="var(--ll-marker, #d96b38)" strokeWidth={2.4} />
                  <text x={0} y={70} textAnchor="middle" fontSize="10" fill="var(--ll-ink, #23211e)">
                    晨昏线与地轴倾角（ε = {state.earthOrbit.obliquityDeg.toFixed(1)}°）
                  </text>
                </g>

                {/* 右下：太阳视运动高度角曲线 */}
                <g transform="translate(310, 185)">
                  <rect x={0} y={0} width={266} height={98} rx={4} fill="var(--ll-paper-shade, #eae3d2)" opacity={0.35} />
                  <line x1={12} y1={72} x2={254} y2={72} stroke="var(--ll-ink-muted, #6b5f52)" strokeDasharray="3 3" />
                  <polyline
                    fill="none"
                    stroke="var(--ll-marker, #d96b38)"
                    strokeWidth={2.4}
                    points={solar.apparentArc
                      .map((pt) => `${(12 + (pt.hour / 24) * 242).toFixed(1)},${(72 - (pt.altitudeDeg / 90) * 56).toFixed(1)}`)
                      .join(" ")}
                  />
                  <text x={12} y={14} fontSize="10" fontWeight="600" fill="var(--ll-ink, #23211e)">
                    太阳视运动轨迹（正午 H = {solar.noonAltitudeDeg.toFixed(1)}°）
                  </text>
                </g>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">公转日期、黄赤交角与观察者纬度</div>
                <div className="flex flex-wrap gap-1.5">
                  {SOLAR_TERM_PRESETS.map((term) => (
                    <Button
                      key={term.id}
                      type="button"
                      size="sm"
                      variant={Math.abs(state.earthOrbit.dayOfYear - term.dayOfYear) <= 2 ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          earthOrbit: { ...p.earthOrbit, dayOfYear: term.dayOfYear },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {term.label}
                    </Button>
                  ))}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>公转日序（第 {state.earthOrbit.dayOfYear} 天）</span>
                    <span className="font-mono">直射点 δ = {solar.solarDeclinationDeg.toFixed(1)}°</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={365}
                    disabled={isReadonly}
                    value={state.earthOrbit.dayOfYear}
                    onChange={(e) =>
                      updateState((p) => ({
                        ...p,
                        earthOrbit: { ...p.earthOrbit, dayOfYear: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>观察者纬度 φ</span>
                    <span className="font-mono">
                      {state.earthOrbit.observerLatDeg >= 0
                        ? `${state.earthOrbit.observerLatDeg.toFixed(1)}°N`
                        : `${Math.abs(state.earthOrbit.observerLatDeg).toFixed(1)}°S`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-90}
                    max={90}
                    step={0.5}
                    disabled={isReadonly}
                    value={state.earthOrbit.observerLatDeg}
                    onChange={(e) =>
                      updateState((p) => ({
                        ...p,
                        earthOrbit: { ...p.earthOrbit, observerLatDeg: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>

                <div className="flex flex-wrap gap-1">
                  {LATITUDE_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          earthOrbit: { ...p.earthOrbit, observerLatDeg: preset.lat },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>黄赤交角 ε</span>
                    <span className="font-mono">{state.earthOrbit.obliquityDeg.toFixed(2)}°</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={45}
                    step={0.5}
                    disabled={isReadonly}
                    value={state.earthOrbit.obliquityDeg}
                    onChange={(e) =>
                      updateState((p) => ({
                        ...p,
                        earthOrbit: { ...p.earthOrbit, obliquityDeg: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">天文计算结果（H = 90° - |φ - δ|）</div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">正午太阳高度角 H</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {solar.noonAltitudeDeg.toFixed(2)}°
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">太阳直射点纬度 δ</div>
                    <div className="font-mono text-sm font-bold text-marker">
                      {solar.solarDeclinationDeg >= 0
                        ? `${solar.solarDeclinationDeg.toFixed(2)}°N`
                        : `${Math.abs(solar.solarDeclinationDeg).toFixed(2)}°S`}
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">昼长</div>
                    <div className="font-mono text-sm font-bold text-ink-you">
                      {solar.daylightHours.toFixed(1)} 小时
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">夜长</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {solar.nightHours.toFixed(1)} 小时
                    </div>
                  </div>
                </div>
                <p className="rounded-sm border border-line-soft bg-paper-shade/20 p-2 text-ink-muted">
                  {solar.seasonLabelZh}
                  {solar.polarState === "polar-day"
                    ? " · 当前纬度出现极昼现象！"
                    : solar.polarState === "polar-night"
                      ? " · 当前纬度出现极夜现象！"
                      : ""}
                </p>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 2：等高线地形图判读与地形剖面图生成器 ================= */}
      {state.activeTab === "contour" ? (
        <SubjectToolWorkspaceLayout
          testId="geo-contour-view"
          controlsTestId="geo-contour-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                ref={contourSvgRef}
                viewBox="0 0 600 300"
                role="img"
                aria-label="等高线地形图与实时纵剖面图"
                data-testid="geo-contour-svg"
                className="h-auto w-full select-none touch-none"
                onPointerMove={handleContourPointerMove}
                onPointerUp={() => setDraggingHandle(null)}
                onPointerLeave={() => setDraggingHandle(null)}
              >
                <rect x={0} y={0} width={600} height={300} fill="var(--ll-paper, #f7f4ec)" />

                {/* 左侧：等高线分级高程图 */}
                <g transform="translate(24, 18)">
                  {contourCells.map((cell, idx) => {
                    const norm = Math.max(0, Math.min(1, (cell.elev - 120) / 680));
                    return (
                      <rect
                        key={`cc-${idx}`}
                        x={cell.x}
                        y={cell.y}
                        width={22}
                        height={22}
                        fill="var(--ll-green, #2f7d4d)"
                        opacity={0.12 + norm * 0.62}
                        stroke="var(--ll-paper, #f7f4ec)"
                        strokeWidth={0.5}
                      />
                    );
                  })}
                  <rect x={0} y={0} width={264} height={264} fill="none" stroke="var(--ll-ink, #23211e)" strokeWidth={1.5} />

                  {/* 剖面线 A-B */}
                  <line
                    x1={(state.contour.pointAX / 100) * 264}
                    y1={(state.contour.pointAY / 100) * 264}
                    x2={(state.contour.pointBX / 100) * 264}
                    y2={(state.contour.pointBY / 100) * 264}
                    stroke="var(--ll-red, #c94a3c)"
                    strokeWidth={2.4}
                    strokeDasharray="5 3"
                  />
                  {/* 可拖拽端点 A / B */}
                  <g
                    onPointerDown={() => !isReadonly && setDraggingHandle("A")}
                    className={isReadonly ? "" : "cursor-grab"}
                  >
                    <circle
                      cx={(state.contour.pointAX / 100) * 264}
                      cy={(state.contour.pointAY / 100) * 264}
                      r={9}
                      fill="var(--ll-red, #c94a3c)"
                      stroke="var(--ll-paper, #f7f4ec)"
                      strokeWidth={2}
                    />
                    <text
                      x={(state.contour.pointAX / 100) * 264}
                      y={(state.contour.pointAY / 100) * 264 + 3.5}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill="var(--ll-paper, #f7f4ec)"
                    >
                      A
                    </text>
                  </g>
                  <g
                    onPointerDown={() => !isReadonly && setDraggingHandle("B")}
                    className={isReadonly ? "" : "cursor-grab"}
                  >
                    <circle
                      cx={(state.contour.pointBX / 100) * 264}
                      cy={(state.contour.pointBY / 100) * 264}
                      r={9}
                      fill="var(--ll-ink-you, #2c5b8c)"
                      stroke="var(--ll-paper, #f7f4ec)"
                      strokeWidth={2}
                    />
                    <text
                      x={(state.contour.pointBX / 100) * 264}
                      y={(state.contour.pointBY / 100) * 264 + 3.5}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill="var(--ll-paper, #f7f4ec)"
                    >
                      B
                    </text>
                  </g>
                </g>

                {/* 右侧：A-B 地形纵剖面图 */}
                <g transform="translate(314, 24)">
                  <rect x={0} y={0} width={264} height={248} rx={4} fill="var(--ll-paper-shade, #eae3d2)" opacity={0.35} />
                  <text x={10} y={18} fontSize="11" fontWeight="600" fill="var(--ll-ink, #23211e)">
                    A–B 地形纵剖面图（高差 {Math.round(profile.relativeHeightM)} m）
                  </text>
                  <line x1={18} y1={220} x2={250} y2={220} stroke="var(--ll-ink, #23211e)" />
                  <line x1={18} y1={34} x2={18} y2={220} stroke="var(--ll-ink, #23211e)" />
                  <polygon
                    fill="var(--ll-green, #2f7d4d)"
                    opacity={0.28}
                    points={`18,220 ${profile.points
                      .map((pt, i) => {
                        const px = 18 + (i / (profile.points.length - 1)) * 230;
                        const py = 220 - ((pt.elevationM - 100) / 760) * 176;
                        return `${px.toFixed(1)},${py.toFixed(1)}`;
                      })
                      .join(" ")} 248,220`}
                  />
                  <polyline
                    fill="none"
                    stroke="var(--ll-green, #2f7d4d)"
                    strokeWidth={2.5}
                    points={profile.points
                      .map((pt, i) => {
                        const px = 18 + (i / (profile.points.length - 1)) * 230;
                        const py = 220 - ((pt.elevationM - 100) / 760) * 176;
                        return `${px.toFixed(1)},${py.toFixed(1)}`;
                      })
                      .join(" ")}
                  />
                  <text x={18} y={236} fontSize="10" fill="var(--ll-red, #c94a3c)">
                    A ({Math.round(profile.points[0]?.elevationM ?? 0)}m)
                  </text>
                  <text x={248} y={236} textAnchor="end" fontSize="10" fill="var(--ll-ink-you, #2c5b8c)">
                    B ({Math.round(profile.points[profile.points.length - 1]?.elevationM ?? 0)}m)
                  </text>
                </g>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">经典地貌场景切换与剖面线调节</div>
                <div className="flex flex-wrap gap-1.5">
                  {CONTOUR_TERRAIN_SPECS.map((t) => (
                    <Button
                      key={t.id}
                      type="button"
                      size="sm"
                      variant={state.contour.terrainId === t.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          contour: { ...p.contour, terrainId: t.id as ContourTerrainId },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {t.label}
                    </Button>
                  ))}
                </div>
                <p className="text-ink-muted">
                  提示：可在左侧等高线图上直接拖动红色 A 点与蓝色 B 点调整剖面线方向。
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span>A 点纵坐标 ({state.contour.pointAY})</span>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      disabled={isReadonly}
                      value={state.contour.pointAY}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          contour: { ...p.contour, pointAY: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <span>B 点纵坐标 ({state.contour.pointBY})</span>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      disabled={isReadonly}
                      value={state.contour.pointBY}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          contour: { ...p.contour, pointBY: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">地形判读与坡度分析</div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">相对高差</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {Math.round(profile.relativeHeightM)} m
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">水平距离</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {profile.horizontalDistKm.toFixed(2)} km
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">最大坡度角</div>
                    <div className="font-mono text-sm font-bold text-marker">
                      {profile.maxSlopeDeg.toFixed(1)}°
                    </div>
                  </div>
                </div>
                <p className="text-ink-muted">
                  <strong className="text-ink">等高线特征：</strong>
                  {activeTerrainSpec.featureSummary}
                </p>
                <p className="text-ink-muted">
                  <strong className="text-ink">水系流向规律：</strong>
                  {activeTerrainSpec.riverHint}
                </p>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 3：大气环流、洋流与板块构造 ================= */}
      {state.activeTab === "circulation" ? (
        <SubjectToolWorkspaceLayout
          testId="geo-circulation-view"
          controlsTestId="geo-circulation-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 600 300"
                role="img"
                aria-label="大气环流洋流与板块构造专题图"
                data-testid="geo-circulation-svg"
                className="h-auto w-full select-none"
              >
                <rect x={0} y={0} width={600} height={300} fill="var(--ll-paper, #f7f4ec)" />

                {state.circulation.layerMode === "wind-belts" ? (
                  <g>
                    {/* 纬线背景与随季节移动的气压带 */}
                    {[
                      { id: "subpolar-low", lat: 60, label: "副极地低气压带 (60°N)", color: "var(--ll-ink-you, #2c5b8c)" },
                      { id: "westerlies", lat: 45, label: "盛行西风带 ↗", color: "var(--ll-green, #2f7d4d)" },
                      { id: "subtropical-high", lat: 30, label: "副热带高气压带 (30°N)", color: "var(--ll-red, #c94a3c)" },
                      { id: "northeast-trade", lat: 15, label: "东北信风带 ↙", color: "var(--ll-marker, #d96b38)" },
                      { id: "equatorial-low", lat: 0, label: "赤道低气压带 (0°)", color: "var(--ll-ink-you, #2c5b8c)" },
                    ].map((band) => {
                      const shiftedLat = band.lat + windShiftDeg;
                      const y = 240 - (shiftedLat / 75) * 200;
                      const selected = selectedFeature?.id === band.id;
                      return (
                        <g
                          key={band.id}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              circulation: { ...p.circulation, selectedFeatureId: band.id },
                            }))
                          }
                          className="cursor-pointer"
                        >
                          <rect
                            x={40}
                            y={y - 16}
                            width={520}
                            height={30}
                            rx={4}
                            fill={band.color}
                            opacity={selected ? 0.34 : 0.16}
                            stroke={selected ? band.color : "none"}
                            strokeWidth={2}
                          />
                          <text x={300} y={y + 3} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--ll-ink, #23211e)">
                            {band.label}（{state.circulation.seasonMonth}月偏移 {windShiftDeg >= 0 ? `+${windShiftDeg}°` : `${windShiftDeg}°`}）
                          </text>
                        </g>
                      );
                    })}
                  </g>
                ) : state.circulation.layerMode === "ocean-currents" ? (
                  <g>
                    <line x1={30} y1={150} x2={570} y2={150} stroke="var(--ll-line, #c7bfb0)" strokeDasharray="4 4" />
                    <text x={36} y={144} fontSize="10" fill="var(--ll-ink-muted, #6b5f52)">赤道 0°</text>
                    {[
                      { id: "kuroshio", d: "M 130 140 Q 150 95 215 72", label: "日本暖流 (黑潮)", warm: true, lx: 175, ly: 66 },
                      { id: "gulf-stream", d: "M 335 135 Q 375 88 455 62", label: "北大西洋暖流", warm: true, lx: 410, ly: 56 },
                      { id: "peru-current", d: "M 285 245 Q 272 200 265 158", label: "秘鲁寒流", warm: false, lx: 225, ly: 208 },
                      { id: "west-wind-drift", d: "M 65 258 L 535 258", label: "西风漂流 (寒流)", warm: false, lx: 300, ly: 278 },
                    ].map((cur) => {
                      const active = selectedFeature?.id === cur.id;
                      const stroke = cur.warm ? "var(--ll-red, #c94a3c)" : "var(--ll-ink-you, #2c5b8c)";
                      return (
                        <g
                          key={cur.id}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              circulation: { ...p.circulation, selectedFeatureId: cur.id },
                            }))
                          }
                          className="cursor-pointer"
                        >
                          <path d={cur.d} fill="none" stroke={stroke} strokeWidth={active ? 5 : 3} />
                          <text x={cur.lx} y={cur.ly} textAnchor="middle" fontSize="11" fontWeight="600" fill={stroke}>
                            {cur.label}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                ) : (
                  /* 六大板块与边界 */
                  <g>
                    {[
                      { id: "pacific-ring", d: "M 140 50 Q 210 150 165 260", label: "环太平洋消亡边界", color: "var(--ll-red, #c94a3c)", lx: 120, ly: 155 },
                      { id: "himalaya-belt", d: "M 290 125 Q 375 110 450 140", label: "地中海—喜马拉雅消亡边界", color: "var(--ll-marker, #d96b38)", lx: 375, ly: 102 },
                      { id: "mid-atlantic-ridge", d: "M 475 40 Q 465 150 485 265", label: "大西洋中脊 (生长边界)", color: "var(--ll-green, #2f7d4d)", lx: 490, ly: 195 },
                    ].map((b) => {
                      const active = selectedFeature?.id === b.id;
                      return (
                        <g
                          key={b.id}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              circulation: { ...p.circulation, selectedFeatureId: b.id },
                            }))
                          }
                          className="cursor-pointer"
                        >
                          <path d={b.d} fill="none" stroke={b.color} strokeWidth={active ? 6 : 3.5} strokeDasharray={b.id === "mid-atlantic-ridge" ? "8 4" : undefined} />
                          <text x={b.lx} y={b.ly} textAnchor="middle" fontSize="11" fontWeight="600" fill={b.color}>
                            {b.label}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                )}
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">专题图层切换与季节移动</div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "wind-belts", label: "三圈环流气压带风带" },
                      { id: "ocean-currents", label: "世界表层洋流" },
                      { id: "plate-tectonics", label: "六大板块构造" },
                    ] as const
                  ).map((layer) => (
                    <Button
                      key={layer.id}
                      type="button"
                      size="sm"
                      variant={state.circulation.layerMode === layer.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          circulation: {
                            ...p.circulation,
                            layerMode: layer.id as CirculationLayerMode,
                            selectedFeatureId: null,
                          },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {layer.label}
                    </Button>
                  ))}
                </div>

                {state.circulation.layerMode === "wind-belts" ? (
                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span>季节月份（太阳直射点带动气压带风带移动）</span>
                      <span className="font-mono">{state.circulation.seasonMonth} 月</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={12}
                      disabled={isReadonly}
                      value={state.circulation.seasonMonth}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          circulation: { ...p.circulation, seasonMonth: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                ) : null}

                <div className="flex flex-wrap gap-1.5">
                  {layerFeatures.map((feat) => (
                    <Button
                      key={feat.id}
                      type="button"
                      size="sm"
                      variant={selectedFeature?.id === feat.id ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          circulation: { ...p.circulation, selectedFeatureId: feat.id },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {feat.name}
                    </Button>
                  ))}
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2 p-3.5 text-xs">
                <div className="font-semibold text-ink">气候与地貌成因详解</div>
                {selectedFeature ? (
                  <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/25 p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-ink">{selectedFeature.name}</span>
                      <Badge variant="outline" className="text-xs">
                        {selectedFeature.category}
                      </Badge>
                    </div>
                    <p className="text-ink-muted">
                      <strong className="text-ink">气候/地貌影响：</strong>
                      {selectedFeature.climateOrLandform}
                    </p>
                    <p className="text-ink-muted">
                      <strong className="text-ink">成因机制：</strong>
                      {selectedFeature.detail}
                    </p>
                  </div>
                ) : null}
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 4：全球时区、地方时与国际日界线换算器 ================= */}
      {state.activeTab === "timezone" ? (
        <SubjectToolWorkspaceLayout
          testId="geo-timezone-view"
          controlsTestId="geo-timezone-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 600 240"
                role="img"
                aria-label="全球 24 时区与国际日界线展开图"
                data-testid="geo-timezone-svg"
                className="h-auto w-full select-none"
              >
                <rect x={0} y={0} width={600} height={240} fill="var(--ll-paper, #f7f4ec)" />
                {/* 24 时区竖向条带 (-12 .. +12) */}
                {Array.from({ length: 24 }).map((_, i) => {
                  const tz = i - 11;
                  const x = 12 + i * 24;
                  return (
                    <g key={`tz-${tz}`}>
                      <rect
                        x={x}
                        y={28}
                        width={24}
                        height={180}
                        fill={tz % 2 === 0 ? "var(--ll-paper-shade, #eae3d2)" : "var(--ll-paper, #f7f4ec)"}
                        opacity={0.55}
                        stroke="var(--ll-line-soft, #d8d0c1)"
                      />
                      <text x={x + 12} y={20} textAnchor="middle" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                        {tz > 0 ? `+${tz}` : tz}
                      </text>
                    </g>
                  );
                })}
                {/* 0° 本初子午线 */}
                <line x1={12 + 11 * 24} y1={26} x2={12 + 11 * 24} y2={212} stroke="var(--ll-ink-you, #2c5b8c)" strokeWidth={1.8} />
                {/* 180° 国际日界线（左右边缘） */}
                <line x1={12} y1={26} x2={12} y2={212} stroke="var(--ll-red, #c94a3c)" strokeWidth={2.4} strokeDasharray="4 3" />
                <line x1={588} y1={26} x2={588} y2={212} stroke="var(--ll-red, #c94a3c)" strokeWidth={2.4} strokeDasharray="4 3" />

                {/* 城市点位与区时 */}
                {worldTimes.map((item, idx) => {
                  const cx = 12 + ((item.city.utcOffsetHours + 11.5) / 24) * 576;
                  const cy = 54 + (idx % 4) * 38;
                  const isBase = item.city.id === state.timezone.baseCityId;
                  const isDest = item.city.id === state.timezone.destCityId;
                  return (
                    <g key={item.city.id}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isBase || isDest ? 6 : 4}
                        fill={
                          isBase
                            ? "var(--ll-red, #c94a3c)"
                            : isDest
                              ? "var(--ll-green, #2f7d4d)"
                              : "var(--ll-ink-you, #2c5b8c)"
                        }
                      />
                      <text x={cx} y={cy - 8} textAnchor="middle" fontSize="9" fontWeight="600" fill="var(--ll-ink, #23211e)">
                        {item.city.name.split(" ")[0]} {item.zoneTimeStr}
                      </text>
                    </g>
                  );
                })}
                <text x={300} y={230} textAnchor="middle" fontSize="10" fill="var(--ll-ink-muted, #6b5f52)">
                  红色虚线：180° 国际日界线 · 蓝色实线：0° 本初子午线
                </text>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">基准城市、出发时间与跨时区航班</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-ink-muted">基准/出发城市</span>
                    <select
                      disabled={isReadonly}
                      value={state.timezone.baseCityId}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          timezone: { ...p.timezone, baseCityId: e.target.value },
                        }))
                      }
                      className="w-full rounded-sm border border-line bg-paper px-2 py-1 text-xs text-ink"
                    >
                      {WORLD_CITIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-muted">目的城市</span>
                    <select
                      disabled={isReadonly}
                      value={state.timezone.destCityId}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          timezone: { ...p.timezone, destCityId: e.target.value },
                        }))
                      }
                      className="w-full rounded-sm border border-line bg-paper px-2 py-1 text-xs text-ink"
                    >
                      {WORLD_CITIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>基准小时</span>
                      <span className="font-mono">{String(state.timezone.baseHour).padStart(2, "0")}:00</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={23}
                      disabled={isReadonly}
                      value={state.timezone.baseHour}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          timezone: { ...p.timezone, baseHour: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>飞行时长</span>
                      <span className="font-mono">{state.timezone.flightHours} 小时</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={24}
                      disabled={isReadonly}
                      value={state.timezone.flightHours}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          timezone: { ...p.timezone, flightHours: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                </div>

                <div className="rounded-sm border border-line-soft bg-paper-shade/25 p-2.5">
                  <div className="font-semibold text-ink">
                    航班到达推演：{flight.origin.name.split(" ")[0]} ({flight.departureStr}) →{" "}
                    {flight.dest.name.split(" ")[0]} ({flight.arrivalDateStr} {flight.arrivalStr})
                  </div>
                  <p className="mt-1 text-ink-muted">{flight.datelineNote}</p>
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2 p-3.5 text-xs">
                <div className="font-semibold text-ink">全球主要城市区时与精确地方时对照</div>
                <ScrollCueContainer
                  direction="vertical"
                  showScrollButtons={false}
                  className="max-h-48"
                  viewportClassName="space-y-1 pr-1"
                >
                  {worldTimes.map((item) => (
                    <div
                      key={`row-${item.city.id}`}
                      className="flex items-center justify-between rounded-sm border border-line-soft bg-paper-shade/20 px-2 py-1"
                    >
                      <span className="font-medium text-ink">{item.city.name}</span>
                      <span className="font-mono text-ink-muted">
                        区时 <strong className="text-ink">{item.zoneTimeStr}</strong> · 地方时{" "}
                        {item.localSolarTimeStr} ({item.dayShiftLabel})
                      </span>
                    </div>
                  ))}
                </ScrollCueContainer>
              </Paper>
            </>
          }
        />
      ) : null}
    </div>
  );
}

export default GeographyAstronomyLabPlugin;
