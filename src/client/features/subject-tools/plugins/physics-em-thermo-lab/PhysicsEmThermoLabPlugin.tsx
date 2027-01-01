import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  createDefaultPhysicsEmThermoLabState,
  deserializePhysicsEmThermoLabState,
} from "../../state";
import type {
  EmThermoExperimentTab,
  GasProcessType,
  LorentzFieldMode,
  LorentzParticlePreset,
  PhysicsEmThermoLabState,
  SubjectToolContextProps,
} from "../../types";
import {
  computeCoilFluxMwb,
  computeIdealGasMetrics,
  evaluateElectricField,
  evaluateFaradayInduction,
  evaluateMagneticField,
  LORENTZ_PARTICLE_PRESETS,
  sampleElectricVectorGrid,
  sampleMaxwellSpeedDistribution,
  sampleThermodynamicPvCurve,
  solveLorentzMotion,
  traceElectricFieldLines,
} from "./em-thermo-engine";

const SVG_W = 600;
const SVG_H = 320;

const GAS_PROCESS_LABELS_ZH: Readonly<Record<GasProcessType, string>> = {
  isochoric: "等容过程",
  isobaric: "等压过程",
  isothermal: "等温过程",
  adiabatic: "绝热过程",
};

function fmt(n: number, digits = 2): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "0.00";
}

interface GasParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

function createInitialGasParticles(count: number): GasParticle[] {
  const arr: GasParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = ((i * 137.5) % 360) * (Math.PI / 180);
    const speed = 1.2 + ((i * 19) % 10) * 0.14;
    arr.push({
      x: 40 + ((i * 47) % 210),
      y: 45 + ((i * 61) % 210),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
    });
  }
  return arr;
}

export function PhysicsEmThermoLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<PhysicsEmThermoLabState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<PhysicsEmThermoLabState>(() =>
    deserializePhysicsEmThermoLabState(initialState),
  );

  // Tab 1 拖拽目标（点电荷 id / "probe" / "compass"）
  const [draggingTarget, setDraggingTarget] = useState<string | null>(null);
  const fieldsSvgRef = useRef<SVGSVGElement | null>(null);

  // Tab 2 法拉第电磁感应历史波形与上一帧磁铁位置
  const [emfHistory, setEmfHistory] = useState<number[]>(() => Array.from({ length: 36 }, () => 0));
  const [currentEmf, setCurrentEmf] = useState(0);
  const [lenzNote, setLenzNote] = useState("拖动条形磁铁穿入/穿出线圈，或开启自动往复运动。");
  const prevMagnetXRef = useRef(state.faraday.magnetX);

  // Tab 3 粒子动画进度 0..1
  const [particleProgress, setParticleProgress] = useState(0.55);
  const [lorentzPlaying, setLorentzPlaying] = useState(true);

  // Tab 4 气体分子碰撞动画
  const [gasPlaying, setGasPlaying] = useState(true);
  const [gasParticles, setGasParticles] = useState<GasParticle[]>(() =>
    createInitialGasParticles(28),
  );

  const updateState = useCallback(
    (updater: (prev: PhysicsEmThermoLabState) => PhysicsEmThermoLabState) => {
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
    const def = createDefaultPhysicsEmThermoLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
    setEmfHistory(Array.from({ length: 36 }, () => 0));
    setCurrentEmf(0);
  };

  /* ---------------- Tab 1：静电场与磁场计算 ---------------- */
  const fieldLines = useMemo(
    () =>
      state.fields.subMode === "electric" && state.fields.showFieldLines
        ? traceElectricFieldLines(state.fields.charges, SVG_W, SVG_H, 8)
        : [],
    [state.fields.subMode, state.fields.showFieldLines, state.fields.charges],
  );

  const vectorGrid = useMemo(
    () =>
      state.fields.subMode === "electric" && state.fields.showVectors
        ? sampleElectricVectorGrid(state.fields.charges, SVG_W, SVG_H, 11, 5)
        : [],
    [state.fields.subMode, state.fields.showVectors, state.fields.charges],
  );

  const probeReading = useMemo(
    () => evaluateElectricField(state.fields.charges, state.fields.probeX, state.fields.probeY),
    [state.fields.charges, state.fields.probeX, state.fields.probeY],
  );

  const compassReading = useMemo(
    () =>
      evaluateMagneticField(
        state.fields.magnetSource,
        state.fields.magnetFlipped,
        state.fields.compassX,
        state.fields.compassY,
      ),
    [
      state.fields.magnetSource,
      state.fields.magnetFlipped,
      state.fields.compassX,
      state.fields.compassY,
    ],
  );

  const handleFieldsPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isReadonly || !draggingTarget || !fieldsSvgRef.current) return;
    const rect = fieldsSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(24, Math.min(SVG_W - 24, ((e.clientX - rect.left) / rect.width) * SVG_W));
    const y = Math.max(24, Math.min(SVG_H - 24, ((e.clientY - rect.top) / rect.height) * SVG_H));

    updateState((prev) => {
      if (draggingTarget === "probe") {
        return { ...prev, fields: { ...prev.fields, probeX: x, probeY: y } };
      }
      if (draggingTarget === "compass") {
        return { ...prev, fields: { ...prev.fields, compassX: x, compassY: y } };
      }
      return {
        ...prev,
        fields: {
          ...prev.fields,
          charges: prev.fields.charges.map((c) => (c.id === draggingTarget ? { ...c, x, y } : c)),
        },
      };
    });
  };

  /* ---------------- Tab 2：法拉第电磁感应自动往复 ---------------- */
  const applyMagnetMove = useCallback(
    (nextX: number, dtSec: number) => {
      const res = evaluateFaradayInduction({
        coilTurns: state.faraday.coilTurns,
        fieldStrengthT: state.faraday.fieldStrengthT,
        magnetFlipped: state.faraday.magnetFlipped,
        prevMagnetX: prevMagnetXRef.current,
        nextMagnetX: nextX,
        dtSec,
      });
      prevMagnetXRef.current = nextX;
      setCurrentEmf(res.emfV);
      setLenzNote(res.lenzNote);
      setEmfHistory((prev) => [...prev.slice(1), res.emfV]);
    },
    [state.faraday.coilTurns, state.faraday.fieldStrengthT, state.faraday.magnetFlipped],
  );

  useEffect(() => {
    if (state.activeTab !== "faraday" || !state.faraday.autoOscillate) return;
    if (typeof window === "undefined") return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    let phase = 0;
    const timer = window.setInterval(() => {
      phase += 0.16;
      const nextX = Math.sin(phase) * 0.85;
      applyMagnetMove(nextX, 0.08);
      setState((prev) => ({
        ...prev,
        faraday: { ...prev.faraday, magnetX: Number(nextX.toFixed(3)) },
      }));
    }, 80);
    return () => window.clearInterval(timer);
  }, [state.activeTab, state.faraday.autoOscillate, applyMagnetMove]);

  const currentFluxMwb = useMemo(
    () =>
      computeCoilFluxMwb(
        state.faraday.magnetX,
        state.faraday.fieldStrengthT,
        state.faraday.magnetFlipped,
      ),
    [state.faraday.magnetX, state.faraday.fieldStrengthT, state.faraday.magnetFlipped],
  );

  const galvanometerAngleDeg = Math.max(-55, Math.min(55, (currentEmf / 8) * 55));
  const bulbBrightness = Math.min(1, Math.abs(currentEmf) / 5);

  /* ---------------- Tab 3：带电粒子偏转 ---------------- */
  const lorentzSolution = useMemo(
    () => solveLorentzMotion(state.lorentz),
    [state.lorentz],
  );

  useEffect(() => {
    if (state.activeTab !== "lorentz" || !lorentzPlaying) return;
    if (typeof window === "undefined") return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const timer = window.setInterval(() => {
      setParticleProgress((p) => (p >= 1 ? 0.02 : p + 0.025));
    }, 55);
    return () => window.clearInterval(timer);
  }, [state.activeTab, lorentzPlaying]);

  /* ---------------- Tab 4：理想气体分子运动论 ---------------- */
  const gasMetrics = useMemo(
    () => computeIdealGasMetrics(state.gas.moles, state.gas.temperatureK, state.gas.volumeL),
    [state.gas.moles, state.gas.temperatureK, state.gas.volumeL],
  );

  const maxwellBins = useMemo(
    () => sampleMaxwellSpeedDistribution(state.gas.temperatureK, 14, 1400),
    [state.gas.temperatureK],
  );

  const pvCurve = useMemo(
    () =>
      sampleThermodynamicPvCurve(
        state.gas.processType,
        state.gas.moles,
        state.gas.temperatureK,
        state.gas.volumeL,
        22,
      ),
    [state.gas.processType, state.gas.moles, state.gas.temperatureK, state.gas.volumeL],
  );

  // 容器右侧活塞 X 坐标随体积 V ∈ [5, 40] L 映射至 [110, 275]
  const pistonX = 95 + ((state.gas.volumeL - 5) / 35) * 180;
  const activeParticleCount = Math.max(8, Math.min(40, Math.round(state.gas.moles * 10)));

  useEffect(() => {
    if (state.activeTab !== "gas" || !gasPlaying) return;
    if (typeof window === "undefined") return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const speedScale = Math.sqrt(state.gas.temperatureK / 300) * 2.1;
    const timer = window.setInterval(() => {
      setGasParticles((prev) =>
        prev.map((p) => {
          let nx = p.x + p.vx * speedScale;
          let ny = p.y + p.vy * speedScale;
          let nvx = p.vx;
          let nvy = p.vy;
          if (nx < 34) {
            nx = 34;
            nvx = Math.abs(nvx);
          } else if (nx > pistonX - 8) {
            nx = pistonX - 8;
            nvx = -Math.abs(nvx);
          }
          if (ny < 40) {
            ny = 40;
            nvy = Math.abs(nvy);
          } else if (ny > 270) {
            ny = 270;
            nvy = -Math.abs(nvy);
          }
          return { x: nx, y: ny, vx: nvx, vy: nvy };
        }),
      );
    }, 50);
    return () => window.clearInterval(timer);
  }, [state.activeTab, gasPlaying, state.gas.temperatureK, pistonX]);

  const handleApplyParticlePreset = (preset: LorentzParticlePreset) => {
    const spec = LORENTZ_PARTICLE_PRESETS.find((p) => p.id === preset);
    updateState((prev) => ({
      ...prev,
      lorentz: {
        ...prev.lorentz,
        particlePreset: preset,
        chargeE: spec ? spec.chargeE : prev.lorentz.chargeE,
        massU: spec ? spec.massU : prev.lorentz.massU,
      },
    }));
  };

  const handleGasTempChange = (nextT: number) => {
    updateState((prev) => {
      let nextV = prev.gas.volumeL;
      if (prev.gas.processType === "isobaric") {
        // 等压过程 V ∝ T
        nextV = Math.max(5, Math.min(40, prev.gas.volumeL * (nextT / prev.gas.temperatureK)));
      }
      return { ...prev, gas: { ...prev.gas, temperatureK: nextT, volumeL: nextV } };
    });
  };

  const handleGasVolumeChange = (nextV: number) => {
    updateState((prev) => {
      let nextT = prev.gas.temperatureK;
      if (prev.gas.processType === "adiabatic") {
        // 绝热过程 T * V^(γ-1) = const (γ = 5/3 -> γ-1 = 2/3)
        nextT = Math.max(
          150,
          Math.min(900, prev.gas.temperatureK * Math.pow(prev.gas.volumeL / nextV, 2 / 3)),
        );
      } else if (prev.gas.processType === "isobaric") {
        nextT = Math.max(
          150,
          Math.min(900, prev.gas.temperatureK * (nextV / prev.gas.volumeL)),
        );
      }
      return { ...prev, gas: { ...prev.gas, volumeL: nextV, temperatureK: Math.round(nextT) } };
    });
  };

  const activeParticlePt = useMemo(() => {
    const pts = lorentzSolution.trajectory;
    if (pts.length === 0) return { x: 90, y: 160 };
    const idx = Math.min(pts.length - 1, Math.floor(particleProgress * (pts.length - 1)));
    return pts[idx];
  }, [lorentzSolution.trajectory, particleProgress]);

  const maxMaxwellDensity = Math.max(1e-6, ...maxwellBins.map((b) => b.density));

  return (
    <div className="space-y-4" data-testid="physics-em-thermo-lab-plugin">
      {/* 顶部 4 个实验 Tab 切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="物理电磁与热力学仿真实验"
        >
          {(
            [
              { id: "fields", label: "静电场与磁场分布" },
              { id: "faraday", label: "法拉第电磁感应" },
              { id: "lorentz", label: "带电粒子偏转" },
              { id: "gas", label: "理想气体与热力学" },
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
                data-testid={`em-thermo-tab-${tab.id}`}
                onClick={() =>
                  updateState((prev) => ({ ...prev, activeTab: tab.id as EmThermoExperimentTab }))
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

      {/* ================= Tab 1：静电场与磁场分布 ================= */}
      {state.activeTab === "fields" ? (
        <SubjectToolWorkspaceLayout
          testId="em-thermo-fields-view"
          controlsTestId="em-thermo-fields-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                ref={fieldsSvgRef}
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                role="img"
                aria-label="静电场与磁场交互画布"
                data-testid="em-fields-svg"
                className="h-auto w-full select-none touch-none"
                onPointerMove={handleFieldsPointerMove}
                onPointerUp={() => setDraggingTarget(null)}
                onPointerLeave={() => setDraggingTarget(null)}
              >
                <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--ll-paper, #f7f4ec)" />

                {state.fields.subMode === "electric" ? (
                  <>
                    {/* 等势圈（点电荷周围参考等势环） */}
                    {state.fields.showEquipotentials
                      ? state.fields.charges.map((ch) =>
                          [28, 52, 82].map((r) => (
                            <circle
                              key={`eq-${ch.id}-${r}`}
                              cx={ch.x}
                              cy={ch.y}
                              r={r}
                              fill="none"
                              stroke={
                                ch.qUc >= 0
                                  ? "var(--ll-red, #c94a3c)"
                                  : "var(--ll-ink-you, #2c5b8c)"
                              }
                              strokeOpacity={0.22}
                              strokeDasharray="4 4"
                            />
                          )),
                        )
                      : null}

                    {/* 电场线 */}
                    {fieldLines.map((line) => (
                      <polyline
                        key={line.id}
                        fill="none"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth={1.4}
                        strokeOpacity={0.78}
                        points={line.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                      />
                    ))}

                    {/* 电场矢量网格 */}
                    {vectorGrid.map((pt, idx) => {
                      const len = 10 + pt.strengthNorm * 10;
                      const x2 = pt.x + pt.ux * len;
                      const y2 = pt.y + pt.uy * len;
                      return (
                        <g key={`vec-${idx}`} opacity={0.35 + pt.strengthNorm * 0.5}>
                          <line
                            x1={pt.x}
                            y1={pt.y}
                            x2={x2}
                            y2={y2}
                            stroke="var(--ll-ink, #23211e)"
                            strokeWidth={1.2}
                          />
                          <circle cx={x2} cy={y2} r={1.8} fill="var(--ll-ink, #23211e)" />
                        </g>
                      );
                    })}

                    {/* 点电荷（支持拖拽） */}
                    {state.fields.charges.map((ch) => (
                      <g
                        key={ch.id}
                        onPointerDown={() => !isReadonly && setDraggingTarget(ch.id)}
                        className={isReadonly ? "" : "cursor-grab"}
                      >
                        <circle
                          cx={ch.x}
                          cy={ch.y}
                          r={14}
                          fill={
                            ch.qUc >= 0
                              ? "var(--ll-red, #c94a3c)"
                              : "var(--ll-ink-you, #2c5b8c)"
                          }
                          stroke="var(--ll-paper, #f7f4ec)"
                          strokeWidth={2}
                        />
                        <text
                          x={ch.x}
                          y={ch.y + 4}
                          textAnchor="middle"
                          fontSize="11"
                          fontWeight="700"
                          fill="var(--ll-paper, #f7f4ec)"
                        >
                          {ch.qUc >= 0 ? `+${ch.qUc}` : `${ch.qUc}`}
                        </text>
                      </g>
                    ))}

                    {/* 虚拟场强探针 */}
                    <g
                      onPointerDown={() => !isReadonly && setDraggingTarget("probe")}
                      className={isReadonly ? "" : "cursor-grab"}
                    >
                      <circle
                        cx={state.fields.probeX}
                        cy={state.fields.probeY}
                        r={8}
                        fill="var(--ll-green, #2f7d4d)"
                        stroke="var(--ll-paper, #f7f4ec)"
                        strokeWidth={2}
                      />
                      {probeReading.magnitude > 1e-2 ? (
                        <line
                          x1={state.fields.probeX}
                          y1={state.fields.probeY}
                          x2={
                            state.fields.probeX +
                            (probeReading.ex / probeReading.magnitude) * 32
                          }
                          y2={
                            state.fields.probeY +
                            (probeReading.ey / probeReading.magnitude) * 32
                          }
                          stroke="var(--ll-green, #2f7d4d)"
                          strokeWidth={2.4}
                        />
                      ) : null}
                      <text
                        x={state.fields.probeX + 12}
                        y={state.fields.probeY - 10}
                        fontSize="10"
                        fontWeight="600"
                        fill="var(--ll-green, #2f7d4d)"
                      >
                        探针 E
                      </text>
                    </g>
                  </>
                ) : (
                  <>
                    {/* 磁场视图：磁感线对称闭合弧 */}
                    {[38, 68, 102, 136].map((ry) => (
                      <g key={`mfield-${ry}`} opacity={0.62}>
                        <ellipse
                          cx={300}
                          cy={160 - ry * 0.45}
                          rx={95 + ry * 0.55}
                          ry={ry * 0.55}
                          fill="none"
                          stroke="var(--ll-ink-you, #2c5b8c)"
                          strokeWidth={1.3}
                          strokeDasharray="5 3"
                        />
                        <ellipse
                          cx={300}
                          cy={160 + ry * 0.45}
                          rx={95 + ry * 0.55}
                          ry={ry * 0.55}
                          fill="none"
                          stroke="var(--ll-ink-you, #2c5b8c)"
                          strokeWidth={1.3}
                          strokeDasharray="5 3"
                        />
                      </g>
                    ))}

                    {/* 条形磁铁或通电螺线管 */}
                    {state.fields.magnetSource === "bar" ? (
                      <g>
                        <rect
                          x={230}
                          y={140}
                          width={70}
                          height={40}
                          fill={
                            state.fields.magnetFlipped
                              ? "var(--ll-red, #c94a3c)"
                              : "var(--ll-ink-you, #2c5b8c)"
                          }
                          stroke="var(--ll-ink, #23211e)"
                        />
                        <rect
                          x={300}
                          y={140}
                          width={70}
                          height={40}
                          fill={
                            state.fields.magnetFlipped
                              ? "var(--ll-ink-you, #2c5b8c)"
                              : "var(--ll-red, #c94a3c)"
                          }
                          stroke="var(--ll-ink, #23211e)"
                        />
                        <text x={265} y={165} textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--ll-paper, #f7f4ec)">
                          {state.fields.magnetFlipped ? "N" : "S"}
                        </text>
                        <text x={335} y={165} textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--ll-paper, #f7f4ec)">
                          {state.fields.magnetFlipped ? "S" : "N"}
                        </text>
                      </g>
                    ) : (
                      <g>
                        <rect
                          x={215}
                          y={138}
                          width={170}
                          height={44}
                          rx={6}
                          fill="var(--ll-paper-shade, #eae3d2)"
                          stroke="var(--ll-ink, #23211e)"
                          strokeWidth={1.5}
                        />
                        {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => (
                          <ellipse
                            key={`coil-${idx}`}
                            cx={232 + idx * 19}
                            cy={160}
                            rx={6}
                            ry={25}
                            fill="none"
                            stroke="var(--ll-marker, #d96b38)"
                            strokeWidth={2.5}
                          />
                        ))}
                        <text x={202} y={164} fontSize="13" fontWeight="700" fill="var(--ll-ink, #23211e)">
                          {state.fields.magnetFlipped ? "N" : "S"}
                        </text>
                        <text x={392} y={164} fontSize="13" fontWeight="700" fill="var(--ll-ink, #23211e)">
                          {state.fields.magnetFlipped ? "S" : "N"}
                        </text>
                      </g>
                    )}

                    {/* 可拖拽虚拟小磁针 */}
                    <g
                      transform={`translate(${state.fields.compassX}, ${state.fields.compassY}) rotate(${compassReading.angleDeg})`}
                      onPointerDown={() => !isReadonly && setDraggingTarget("compass")}
                      className={isReadonly ? "" : "cursor-grab"}
                    >
                      <circle
                        cx={0}
                        cy={0}
                        r={16}
                        fill="var(--ll-paper, #f7f4ec)"
                        stroke="var(--ll-ink, #23211e)"
                        strokeWidth={1.4}
                      />
                      <polygon points="12,0 0,-4 0,4" fill="var(--ll-red, #c94a3c)" />
                      <polygon points="-12,0 0,-4 0,4" fill="var(--ll-ink-you, #2c5b8c)" />
                      <circle cx={0} cy={0} r={2} fill="var(--ll-ink, #23211e)" />
                    </g>
                  </>
                )}
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">场源模式与交互控制</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={state.fields.subMode === "electric" ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({ ...p, fields: { ...p.fields, subMode: "electric" } }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      静电场
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={state.fields.subMode === "magnet" ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({ ...p, fields: { ...p.fields, subMode: "magnet" } }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      磁场视图
                    </Button>
                  </div>
                </div>

                {state.fields.subMode === "electric" ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isReadonly || state.fields.charges.length >= 6}
                        onClick={() =>
                          updateState((p) => ({
                            ...p,
                            fields: {
                              ...p.fields,
                              charges: [
                                ...p.fields.charges,
                                {
                                  id: `q${Date.now().toString(36)}`,
                                  x: 240 + p.fields.charges.length * 25,
                                  y: 120 + (p.fields.charges.length % 2) * 60,
                                  qUc: 3,
                                },
                              ],
                            },
                          }))
                        }
                        className="h-7 gap-1 px-2 text-xs"
                      >
                        <Plus className="size-3" /> 添加正电荷
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isReadonly || state.fields.charges.length >= 6}
                        onClick={() =>
                          updateState((p) => ({
                            ...p,
                            fields: {
                              ...p.fields,
                              charges: [
                                ...p.fields.charges,
                                {
                                  id: `q${Date.now().toString(36)}`,
                                  x: 340 - p.fields.charges.length * 20,
                                  y: 190,
                                  qUc: -3,
                                },
                              ],
                            },
                          }))
                        }
                        className="h-7 gap-1 px-2 text-xs"
                      >
                        <Plus className="size-3" /> 添加负电荷
                      </Button>
                    </div>
                    <div className="space-y-1.5">
                      {state.fields.charges.map((ch, idx) => (
                        <div key={ch.id} className="flex items-center gap-2 text-xs">
                          <span className="w-16 shrink-0 font-medium text-ink">
                            q{idx + 1} ({ch.qUc > 0 ? `+${ch.qUc}` : ch.qUc} μC)
                          </span>
                          <input
                            type="range"
                            min={-10}
                            max={10}
                            step={1}
                            disabled={isReadonly}
                            value={ch.qUc}
                            aria-label={`电荷 q${idx + 1} 电荷量`}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              updateState((p) => ({
                                ...p,
                                fields: {
                                  ...p.fields,
                                  charges: p.fields.charges.map((item) =>
                                    item.id === ch.id ? { ...item, qUc: val } : item,
                                  ),
                                },
                              }));
                            }}
                            className="flex-1 accent-ink-you"
                          />
                          {state.fields.charges.length > 1 && !isReadonly ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`删除电荷 q${idx + 1}`}
                              onClick={() =>
                                updateState((p) => ({
                                  ...p,
                                  fields: {
                                    ...p.fields,
                                    charges: p.fields.charges.filter((item) => item.id !== ch.id),
                                  },
                                }))
                              }
                              className="h-6 w-6 p-0 text-ink-muted"
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={state.fields.magnetSource === "bar" ? "secondary" : "outline"}
                        disabled={isReadonly}
                        onClick={() =>
                          updateState((p) => ({ ...p, fields: { ...p.fields, magnetSource: "bar" } }))
                        }
                        className="h-7 px-2 text-xs"
                      >
                        条形磁铁
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={state.fields.magnetSource === "solenoid" ? "secondary" : "outline"}
                        disabled={isReadonly}
                        onClick={() =>
                          updateState((p) => ({
                            ...p,
                            fields: { ...p.fields, magnetSource: "solenoid" },
                          }))
                        }
                        className="h-7 px-2 text-xs"
                      >
                        通电螺线管
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isReadonly}
                        onClick={() =>
                          updateState((p) => ({
                            ...p,
                            fields: { ...p.fields, magnetFlipped: !p.fields.magnetFlipped },
                          }))
                        }
                        className="h-7 px-2 text-xs"
                      >
                        磁极翻转（N/S 对调）
                      </Button>
                    </div>
                    <p className="text-ink-muted">
                      提示：直接拖动画布中的小磁针，观察其红色 N 极始终沿磁感线切线指向。
                    </p>
                  </div>
                )}
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">虚拟探针实时读数与图层开关</div>
                {state.fields.subMode === "electric" ? (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                        <div className="text-ink-muted">电场强度 |E|</div>
                        <div className="font-mono text-sm font-bold text-ink">
                          {(probeReading.magnitude / 1000).toFixed(2)} kN/C
                        </div>
                      </div>
                      <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                        <div className="text-ink-muted">电势 φ</div>
                        <div className="font-mono text-sm font-bold text-ink">
                          {(probeReading.potentialV / 1000).toFixed(2)} kV
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(
                        [
                          { key: "showFieldLines", label: "电场线" },
                          { key: "showEquipotentials", label: "等势线" },
                          { key: "showVectors", label: "矢量网格" },
                        ] as const
                      ).map((opt) => (
                        <Button
                          key={opt.key}
                          type="button"
                          size="sm"
                          variant={state.fields[opt.key] ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              fields: { ...p.fields, [opt.key]: !p.fields[opt.key] },
                            }))
                          }
                          className="h-7 px-2 text-xs"
                        >
                          {opt.label}
                        </Button>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">小磁针偏转角</div>
                      <div className="font-mono text-sm font-bold text-ink">
                        {fmt(compassReading.angleDeg, 1)}°
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">相对磁感应强度</div>
                      <div className="font-mono text-sm font-bold text-ink">
                        {fmt(compassReading.magnitude, 2)} mT
                      </div>
                    </div>
                  </div>
                )}
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 2：法拉第电磁感应与楞次定律 ================= */}
      {state.activeTab === "faraday" ? (
        <SubjectToolWorkspaceLayout
          testId="em-thermo-faraday-view"
          controlsTestId="em-thermo-faraday-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                role="img"
                aria-label="法拉第电磁感应实验画布"
                data-testid="em-faraday-svg"
                className="h-auto w-full select-none"
              >
                <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--ll-paper, #f7f4ec)" />

                {/* 螺线管线圈 */}
                <g>
                  {Array.from({ length: state.faraday.coilTurns }).map((_, i) => (
                    <ellipse
                      key={`turn-${i}`}
                      cx={255 + i * 11}
                      cy={155}
                      rx={10}
                      ry={46}
                      fill="none"
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth={2.8}
                    />
                  ))}
                  <text x={295} y={222} textAnchor="middle" fontSize="11" fill="var(--ll-ink-muted, #6b5f52)">
                    线圈 N = {state.faraday.coilTurns} 匝
                  </text>
                </g>

                {/* 条形磁铁（随 magnetX ∈ [-1, 1] 移动） */}
                {(() => {
                  const mx = 285 + state.faraday.magnetX * 165;
                  return (
                    <g>
                      <rect
                        x={mx - 55}
                        y={137}
                        width={55}
                        height={36}
                        fill={
                          state.faraday.magnetFlipped
                            ? "var(--ll-red, #c94a3c)"
                            : "var(--ll-ink-you, #2c5b8c)"
                        }
                        stroke="var(--ll-ink, #23211e)"
                      />
                      <rect
                        x={mx}
                        y={137}
                        width={55}
                        height={36}
                        fill={
                          state.faraday.magnetFlipped
                            ? "var(--ll-ink-you, #2c5b8c)"
                            : "var(--ll-red, #c94a3c)"
                        }
                        stroke="var(--ll-ink, #23211e)"
                      />
                      <text x={mx - 27} y={160} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--ll-paper, #f7f4ec)">
                        {state.faraday.magnetFlipped ? "N" : "S"}
                      </text>
                      <text x={mx + 27} y={160} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--ll-paper, #f7f4ec)">
                        {state.faraday.magnetFlipped ? "S" : "N"}
                      </text>
                    </g>
                  );
                })()}

                {/* 指针式检流计 */}
                <g transform="translate(105, 72)">
                  <circle cx={0} cy={0} r={42} fill="var(--ll-paper, #f7f4ec)" stroke="var(--ll-ink, #23211e)" strokeWidth={1.8} />
                  <path d="M -28 -10 A 30 30 0 0 1 28 -10" fill="none" stroke="var(--ll-ink-muted, #6b5f52)" strokeWidth={1.4} />
                  <line
                    x1={0}
                    y1={12}
                    x2={Math.sin((galvanometerAngleDeg * Math.PI) / 180) * 32}
                    y2={12 - Math.cos((galvanometerAngleDeg * Math.PI) / 180) * 32}
                    stroke="var(--ll-red, #c94a3c)"
                    strokeWidth={2.4}
                  />
                  <text x={0} y={29} textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-ink, #23211e)">
                    检流计 G
                  </text>
                </g>

                {/* 小灯泡（随 |ε| 闪烁发光） */}
                <g transform="translate(495, 72)">
                  <circle
                    cx={0}
                    cy={0}
                    r={22 + bulbBrightness * 14}
                    fill="var(--ll-marker, #d96b38)"
                    opacity={bulbBrightness * 0.35}
                  />
                  <circle
                    cx={0}
                    cy={0}
                    r={18}
                    fill="var(--ll-paper-shade, #eae3d2)"
                    stroke="var(--ll-ink, #23211e)"
                    strokeWidth={1.6}
                  />
                  <circle
                    cx={0}
                    cy={0}
                    r={12}
                    fill="var(--ll-marker, #d96b38)"
                    opacity={0.12 + bulbBrightness * 0.88}
                  />
                  <text x={0} y={34} textAnchor="middle" fontSize="10" fill="var(--ll-ink, #23211e)">
                    小灯泡 ({Math.round(bulbBrightness * 100)}%)
                  </text>
                </g>

                {/* 底部 ε-t 感应电动势波形 */}
                <g transform="translate(30, 236)">
                  <rect x={0} y={0} width={540} height={70} rx={4} fill="var(--ll-paper-shade, #eae3d2)" opacity={0.45} />
                  <line x1={0} y1={35} x2={540} y2={35} stroke="var(--ll-line, #c7bfb0)" strokeDasharray="3 3" />
                  <polyline
                    fill="none"
                    stroke="var(--ll-ink-you, #2c5b8c)"
                    strokeWidth={2}
                    points={emfHistory
                      .map((v, i) => `${((i / (emfHistory.length - 1)) * 540).toFixed(1)},${(35 - (v / 12) * 28).toFixed(1)}`)
                      .join(" ")}
                  />
                  <text x={8} y={14} fontSize="10" fill="var(--ll-ink-muted, #6b5f52)">
                    ε-t 感应电动势实时波形
                  </text>
                </g>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">磁铁运动与线圈参数</span>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={state.faraday.autoOscillate ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          faraday: { ...p.faraday, autoOscillate: !p.faraday.autoOscillate },
                        }))
                      }
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      {state.faraday.autoOscillate ? <Pause className="size-3" /> : <Play className="size-3" />}
                      {state.faraday.autoOscillate ? "停止往复" : "自动往复"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          faraday: { ...p.faraday, magnetFlipped: !p.faraday.magnetFlipped },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      磁极翻转
                    </Button>
                  </div>
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>磁铁位置 x（拖动穿入/穿出线圈）</span>
                    <span className="font-mono">{fmt(state.faraday.magnetX, 2)}</span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    disabled={isReadonly}
                    value={state.faraday.magnetX}
                    onChange={(e) => {
                      const nx = Number(e.target.value);
                      applyMagnetMove(nx, 0.05);
                      updateState((p) => ({
                        ...p,
                        faraday: { ...p.faraday, magnetX: nx, autoOscillate: false },
                      }));
                    }}
                    className="w-full accent-ink-you"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>线圈匝数 N</span>
                    <span className="font-mono">{state.faraday.coilTurns} 匝</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={1}
                    disabled={isReadonly}
                    value={state.faraday.coilTurns}
                    onChange={(e) =>
                      updateState((p) => ({
                        ...p,
                        faraday: { ...p.faraday, coilTurns: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>磁感应强度 B</span>
                    <span className="font-mono">{fmt(state.faraday.fieldStrengthT, 2)} T</span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={2.0}
                    step={0.1}
                    disabled={isReadonly}
                    value={state.faraday.fieldStrengthT}
                    onChange={(e) =>
                      updateState((p) => ({
                        ...p,
                        faraday: { ...p.faraday, fieldStrengthT: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">法拉第定律实时读数（ε = -N·ΔΦ/Δt）</div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">单匝磁通量 Φ</div>
                    <div className="font-mono text-sm font-bold text-ink">{fmt(currentFluxMwb, 2)} mWb</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">总磁链 NΦ</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {fmt(currentFluxMwb * state.faraday.coilTurns, 1)} mWb
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">感应电动势 ε</div>
                    <div className="font-mono text-sm font-bold text-ink-you">{fmt(currentEmf, 2)} V</div>
                  </div>
                </div>
                <p className="rounded-sm border border-line-soft bg-paper-shade/20 p-2 text-ink-muted">
                  <strong className="text-ink">楞次定律判读：</strong>
                  {lenzNote}
                </p>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 3：带电粒子在匀强电场/磁场中的偏转 ================= */}
      {state.activeTab === "lorentz" ? (
        <SubjectToolWorkspaceLayout
          testId="em-thermo-lorentz-view"
          controlsTestId="em-thermo-lorentz-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                role="img"
                aria-label="带电粒子偏转与洛伦兹力仿真画布"
                data-testid="em-lorentz-svg"
                className="h-auto w-full select-none"
              >
                <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--ll-paper, #f7f4ec)" />

                {/* 场区背景标识 */}
                <rect
                  x={90}
                  y={24}
                  width={460}
                  height={272}
                  rx={4}
                  fill="var(--ll-paper-shade, #eae3d2)"
                  opacity={0.35}
                  stroke="var(--ll-line, #c7bfb0)"
                  strokeDasharray="4 4"
                />

                {/* 匀强磁场 × 符号矩阵 */}
                {state.lorentz.fieldMode !== "electric"
                  ? [135, 225, 315, 405, 495].map((gx) =>
                      [65, 130, 195, 260].map((gy) => (
                        <text
                          key={`b-${gx}-${gy}`}
                          x={gx}
                          y={gy}
                          textAnchor="middle"
                          fontSize="12"
                          fill="var(--ll-ink-you, #2c5b8c)"
                          opacity={0.45}
                        >
                          ⊗
                        </text>
                      )),
                    )
                  : null}

                {/* 匀强电场极板与竖直向下场线 */}
                {state.lorentz.fieldMode !== "magnetic" ? (
                  <g>
                    <line x1={90} y1={28} x2={550} y2={28} stroke="var(--ll-red, #c94a3c)" strokeWidth={4} />
                    <line x1={90} y1={292} x2={550} y2={292} stroke="var(--ll-ink-you, #2c5b8c)" strokeWidth={4} />
                    {[150, 250, 350, 450].map((ex) => (
                      <line
                        key={`ef-${ex}`}
                        x1={ex}
                        y1={36}
                        x2={ex}
                        y2={284}
                        stroke="var(--ll-marker, #d96b38)"
                        strokeOpacity={0.28}
                        strokeDasharray="4 4"
                      />
                    ))}
                  </g>
                ) : null}

                {/* 粒子发射枪 */}
                <rect x={28} y={148} width={58} height={24} rx={3} fill="var(--ll-ink, #23211e)" />
                <text x={57} y={164} textAnchor="middle" fontSize="10" fill="var(--ll-paper, #f7f4ec)">
                  v₀ 入射
                </text>

                {/* 运动轨迹 */}
                <polyline
                  fill="none"
                  stroke="var(--ll-marker, #d96b38)"
                  strokeWidth={2.5}
                  points={lorentzSolution.trajectory
                    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                    .join(" ")}
                />

                {/* 动画中的带电粒子 */}
                <circle
                  cx={activeParticlePt.x}
                  cy={activeParticlePt.y}
                  r={7}
                  fill={state.lorentz.chargeE >= 0 ? "var(--ll-red, #c94a3c)" : "var(--ll-ink-you, #2c5b8c)"}
                  stroke="var(--ll-paper, #f7f4ec)"
                  strokeWidth={2}
                />
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">场模式与粒子预设</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setLorentzPlaying((v) => !v)}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    {lorentzPlaying ? <Pause className="size-3" /> : <Play className="size-3" />}
                    {lorentzPlaying ? "暂停" : "播放"}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "magnetic", label: "匀强磁场 (回旋)" },
                      { id: "electric", label: "匀强电场 (类平抛)" },
                      { id: "velocity-selector", label: "速度选择器 (E⊥B)" },
                    ] as const
                  ).map((m) => (
                    <Button
                      key={m.id}
                      type="button"
                      size="sm"
                      variant={state.lorentz.fieldMode === m.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          lorentz: { ...p.lorentz, fieldMode: m.id as LorentzFieldMode },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {LORENTZ_PARTICLE_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="sm"
                      variant={state.lorentz.particlePreset === preset.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() => handleApplyParticlePreset(preset.id)}
                      className="h-7 px-2 text-xs"
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>初速度 v₀</span>
                      <span className="font-mono">{state.lorentz.v0Kms} km/s</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={500}
                      step={5}
                      disabled={isReadonly}
                      value={state.lorentz.v0Kms}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          lorentz: { ...p.lorentz, v0Kms: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>磁感应强度 B</span>
                      <span className="font-mono">{state.lorentz.magneticB_mT} mT</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={100}
                      step={1}
                      disabled={isReadonly}
                      value={state.lorentz.magneticB_mT}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          lorentz: { ...p.lorentz, magneticB_mT: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>电场强度 E</span>
                      <span className="font-mono">{state.lorentz.electricE_kVm} kV/m</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={100}
                      step={1}
                      disabled={isReadonly}
                      value={state.lorentz.electricE_kVm}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          lorentz: { ...p.lorentz, electricE_kVm: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>电荷量 q / 质量 m</span>
                      <span className="font-mono">
                        {state.lorentz.chargeE}e / {fmt(state.lorentz.massU, 3)}u
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-4}
                      max={4}
                      step={1}
                      disabled={isReadonly}
                      value={state.lorentz.chargeE}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          lorentz: {
                            ...p.lorentz,
                            particlePreset: "custom",
                            chargeE: Number(e.target.value),
                          },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">回旋半径 R = mv/(qB) 与质谱/速度选择器读数</div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">回旋半径 R</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {lorentzSolution.cyclotronRadiusM !== null
                        ? `${(lorentzSolution.cyclotronRadiusM * 100).toFixed(2)} cm`
                        : "∞"}
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">回旋周期 T</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {lorentzSolution.cyclotronPeriodUs !== null
                        ? `${fmt(lorentzSolution.cyclotronPeriodUs, 2)} μs`
                        : "—"}
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">洛伦兹力 F_B</div>
                    <div className="font-mono text-sm font-bold text-ink-you">
                      {fmt(lorentzSolution.lorentzForceFn, 2)} fN
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">速度选择器 v = E/B</div>
                    <div className="font-mono text-sm font-bold text-green">
                      {fmt(lorentzSolution.selectorVelocityKms, 1)} km/s
                    </div>
                  </div>
                </div>
                <p className="rounded-sm border border-line-soft bg-paper-shade/20 p-2 text-ink-muted">
                  {lorentzSolution.deflectionSummary}
                </p>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 4：理想气体分子运动论与热力学循环 ================= */}
      {state.activeTab === "gas" ? (
        <SubjectToolWorkspaceLayout
          testId="em-thermo-gas-view"
          controlsTestId="em-thermo-gas-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                role="img"
                aria-label="理想气体分子碰撞与热力学状态图"
                data-testid="em-gas-svg"
                className="h-auto w-full select-none"
              >
                <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--ll-paper, #f7f4ec)" />

                {/* 左侧：气体容器与活动活塞 */}
                <rect
                  x={26}
                  y={32}
                  width={254}
                  height={246}
                  fill="var(--ll-paper-shade, #eae3d2)"
                  opacity={0.3}
                  stroke="var(--ll-ink, #23211e)"
                  strokeWidth={2}
                />
                {/* 活塞 */}
                <rect x={pistonX} y={32} width={10} height={246} fill="var(--ll-ink-muted, #6b5f52)" />
                {/* 分子粒子 */}
                {gasParticles.slice(0, activeParticleCount).map((p, i) => (
                  <circle
                    key={`gp-${i}`}
                    cx={Math.min(pistonX - 6, p.x)}
                    cy={p.y}
                    r={4}
                    fill={i % 3 === 0 ? "var(--ll-marker, #d96b38)" : "var(--ll-ink-you, #2c5b8c)"}
                  />
                ))}
                <text x={34} y={298} fontSize="11" fill="var(--ll-ink, #23211e)">
                  P = {fmt(gasMetrics.pressureKpa, 1)} kPa ({fmt(gasMetrics.pressureAtm, 2)} atm)
                </text>

                {/* 右上：麦克斯韦分子速率分布直方图 */}
                <g transform="translate(306, 26)">
                  <rect x={0} y={0} width={274} height={118} rx={4} fill="var(--ll-paper-shade, #eae3d2)" opacity={0.35} />
                  <text x={8} y={16} fontSize="10" fontWeight="600" fill="var(--ll-ink, #23211e)">
                    麦克斯韦速率分布（v_rms = {Math.round(gasMetrics.vRmsMs)} m/s）
                  </text>
                  {maxwellBins.map((bin, idx) => {
                    const barW = 248 / maxwellBins.length;
                    const barH = (bin.density / maxMaxwellDensity) * 82;
                    return (
                      <rect
                        key={`mb-${idx}`}
                        x={12 + idx * barW}
                        y={108 - barH}
                        width={Math.max(4, barW - 3)}
                        height={barH}
                        fill="var(--ll-ink-you, #2c5b8c)"
                        opacity={0.78}
                      />
                    );
                  })}
                </g>

                {/* 右下：P-V 状态图（完整压强 P / 体积 V 坐标轴、箭头与参考网格） */}
                <g transform="translate(306, 158)" data-testid="em-gas-pv-chart">
                  <defs>
                    <marker
                      id="pv-axis-arrow"
                      markerWidth="6"
                      markerHeight="6"
                      refX="5"
                      refY="3"
                      orient="auto"
                    >
                      <path d="M0,0 L0,6 L6,3 z" fill="var(--ll-ink, #23211e)" />
                    </marker>
                  </defs>
                  <rect
                    x={0}
                    y={0}
                    width={274}
                    height={122}
                    rx={4}
                    fill="var(--ll-paper-shade, #eae3d2)"
                    opacity={0.35}
                  />
                  <text x={8} y={15} fontSize="10" fontWeight="600" fill="var(--ll-ink, #23211e)">
                    P-V 热力学过程轨迹（{GAS_PROCESS_LABELS_ZH[state.gas.processType]}）
                  </text>

                  {/* 辅助参考网格线 */}
                  {[42, 62, 82].map((gy) => (
                    <line
                      key={`pv-gy-${gy}`}
                      x1={34}
                      y1={gy}
                      x2={250}
                      y2={gy}
                      stroke="var(--ll-line-soft, #b8b0a3)"
                      strokeWidth={0.8}
                      strokeDasharray="3 3"
                      opacity={0.65}
                    />
                  ))}
                  {[88, 142, 196].map((gx) => (
                    <line
                      key={`pv-gx-${gx}`}
                      x1={gx}
                      y1={28}
                      x2={gx}
                      y2={102}
                      stroke="var(--ll-line-soft, #b8b0a3)"
                      strokeWidth={0.8}
                      strokeDasharray="3 3"
                      opacity={0.65}
                    />
                  ))}

                  {/* P 纵轴（压强）与 V 横轴（体积） */}
                  <line
                    x1={34}
                    y1={102}
                    x2={34}
                    y2={24}
                    stroke="var(--ll-ink, #23211e)"
                    strokeWidth={1.3}
                    markerEnd="url(#pv-axis-arrow)"
                  />
                  <line
                    x1={34}
                    y1={102}
                    x2={258}
                    y2={102}
                    stroke="var(--ll-ink, #23211e)"
                    strokeWidth={1.3}
                    markerEnd="url(#pv-axis-arrow)"
                  />

                  {/* 坐标轴名称与关键刻度 */}
                  <text x={28} y={29} textAnchor="end" fontSize="9" fontWeight="700" fill="var(--ll-ink, #23211e)">
                    P
                  </text>
                  <text x={29} y={45} textAnchor="end" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    900
                  </text>
                  <text x={29} y={85} textAnchor="end" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    300
                  </text>
                  <text x={29} y={105} textAnchor="end" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    0
                  </text>
                  <text x={264} y={105} textAnchor="end" fontSize="9" fontWeight="700" fill="var(--ll-ink, #23211e)">
                    V
                  </text>
                  <text x={36} y={114} fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    5L
                  </text>
                  <text x={142} y={114} textAnchor="middle" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    体积 V (L)
                  </text>
                  <text x={248} y={114} textAnchor="end" fontSize="8" fill="var(--ll-ink-muted, #6b5f52)">
                    40L
                  </text>

                  {/* 过程轨迹曲线与当前状态点 */}
                  <polyline
                    fill="none"
                    stroke="var(--ll-green, #2f7d4d)"
                    strokeWidth={2}
                    points={pvCurve
                      .map((pt) => {
                        const px = 38 + ((pt.volumeL - 5) / 35) * 208;
                        const py = 100 - Math.min(1, pt.pressureKpa / 1200) * 70;
                        return `${px.toFixed(1)},${py.toFixed(1)}`;
                      })
                      .join(" ")}
                  />
                  <circle
                    cx={38 + ((state.gas.volumeL - 5) / 35) * 208}
                    cy={100 - Math.min(1, gasMetrics.pressureKpa / 1200) * 70}
                    r={4.5}
                    fill="var(--ll-red, #c94a3c)"
                  />
                </g>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">热力学过程与状态参数</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setGasPlaying((v) => !v)}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    {gasPlaying ? <Pause className="size-3" /> : <Play className="size-3" />}
                    {gasPlaying ? "暂停分子" : "启动分子"}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "isochoric", label: "等容过程" },
                      { id: "isobaric", label: "等压过程" },
                      { id: "isothermal", label: "等温过程" },
                      { id: "adiabatic", label: "绝热过程" },
                    ] as const
                  ).map((proc) => (
                    <Button
                      key={proc.id}
                      type="button"
                      size="sm"
                      variant={state.gas.processType === proc.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          gas: { ...p.gas, processType: proc.id as GasProcessType },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {proc.label}
                    </Button>
                  ))}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>物质的量 n</span>
                    <span className="font-mono">{fmt(state.gas.moles, 1)} mol</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={5.0}
                    step={0.1}
                    disabled={isReadonly}
                    value={state.gas.moles}
                    onChange={(e) =>
                      updateState((p) => ({ ...p, gas: { ...p.gas, moles: Number(e.target.value) } }))
                    }
                    className="w-full accent-ink-you"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>绝对温度 T</span>
                    <span className="font-mono">
                      {Math.round(state.gas.temperatureK)} K ({Math.round(state.gas.temperatureK - 273.15)}°C)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={150}
                    max={900}
                    step={10}
                    disabled={isReadonly}
                    value={state.gas.temperatureK}
                    onChange={(e) => handleGasTempChange(Number(e.target.value))}
                    className="w-full accent-ink-you"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span>容器体积 V</span>
                    <span className="font-mono">{fmt(state.gas.volumeL, 1)} L</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={40}
                    step={0.5}
                    disabled={isReadonly || state.gas.processType === "isochoric"}
                    value={state.gas.volumeL}
                    onChange={(e) => handleGasVolumeChange(Number(e.target.value))}
                    className="w-full accent-ink-you"
                  />
                </label>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">理想气体状态方程 PV = nRT 实时监测</span>
                  <Badge variant="outline" className="text-xs">
                    R = 8.314 J/(mol·K)
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">容器压强 P</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {fmt(gasMetrics.pressureKpa, 1)} kPa
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">系统内能 U</div>
                    <div className="font-mono text-sm font-bold text-ink">
                      {fmt(gasMetrics.internalEnergyKj, 2)} kJ
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">方均根速率 v_rms</div>
                    <div className="font-mono text-sm font-bold text-ink-you">
                      {Math.round(gasMetrics.vRmsMs)} m/s
                    </div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                    <div className="text-ink-muted">最概然速率 v_p</div>
                    <div className="font-mono text-sm font-bold text-green">
                      {Math.round(gasMetrics.vMostProbableMs)} m/s
                    </div>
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

export default PhysicsEmThermoLabPlugin;
