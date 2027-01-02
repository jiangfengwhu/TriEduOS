import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Layers,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  createDefaultPhysicsMechanicsLabState,
  deserializePhysicsMechanicsLabState,
} from "../../state";
import type {
  MechanicsExperimentTab,
  PhysicsMechanicsLabState,
  SubjectToolContextProps,
} from "../../types";
import {
  computePendulumEnergy,
  GRAVITY_PRESETS,
  measurePendulumPeriodRK4,
  simulateProjectileTrajectory,
  smallAnglePendulumPeriod,
  solveInclinedPlane,
  stepPendulumRK4,
  type PendulumState,
  type ProjectilePoint,
} from "./mechanics-engine";
import {
  MechanicsExtendedTabs,
  type ExtendedMechanicsTabId,
} from "./MechanicsExtendedTabs";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

const SPEED_OPTIONS = [0.25, 0.5, 1, 2] as const;

const TRACE_COLORS = [
  "var(--ll-marker, #d96b38)",
  "var(--ll-green, #2f7d4d)",
  "var(--ll-red, #c94a3c)",
  "var(--ll-ink-muted, #6b5f52)",
] as const;

interface SavedProjectileTrace {
  id: string;
  label: string;
  color: string;
  points: ProjectilePoint[];
  rangeM: number;
  maxHeightM: number;
}

export function PhysicsMechanicsLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<PhysicsMechanicsLabState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<PhysicsMechanicsLabState>(() =>
    deserializePhysicsMechanicsLabState(initialState),
  );
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [extendedTab, setExtendedTab] = useState<ExtendedMechanicsTabId | null>(null);
  const [extResetSignal, setExtResetSignal] = useState(0);

  // 实验 A（斜面）时间状态
  const [inclineTimeSec, setInclineTimeSec] = useState(0);

  // 实验 B（单摆）RK4 实时状态
  const [pendulumState, setPendulumState] = useState<PendulumState>(() => ({
    thetaRad: (state.pendulum.initialAngleDeg * Math.PI) / 180,
    omegaRadS: 0,
    timeSec: 0,
  }));

  // 实验 C（抛体）播放时间与叠加轨迹
  const [projTimeSec, setProjTimeSec] = useState(0);
  const [savedTraces, setSavedTraces] = useState<SavedProjectileTrace[]>([]);

  const lastRafRef = useRef<number | null>(null);

  const updateState = useCallback(
    (updater: (prev: PhysicsMechanicsLabState) => PhysicsMechanicsLabState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const resetActiveExperiment = useCallback(
    (tab: MechanicsExperimentTab = state.activeTab, nextPendulumAngleDeg?: number) => {
      if (tab === "incline") {
        setInclineTimeSec(0);
      } else if (tab === "pendulum") {
        const deg = nextPendulumAngleDeg ?? state.pendulum.initialAngleDeg;
        setPendulumState({
          thetaRad: (deg * Math.PI) / 180,
          omegaRadS: 0,
          timeSec: 0,
        });
      } else {
        setProjTimeSec(0);
      }
    },
    [state.activeTab, state.pendulum.initialAngleDeg],
  );

  const projectileSummary = useMemo(
    () => simulateProjectileTrajectory(state.projectile),
    [state.projectile],
  );

  const reducedMotion = usePrefersReducedMotion();

  // 统一动画主循环（斜面 / 单摆 RK4 / 抛体）
  useEffect(() => {
    if (!playing || extendedTab !== null || reducedMotion || prefersReducedMotion()) {
      lastRafRef.current = null;
      return;
    }
    if (typeof window === "undefined") return;

    let rafId = 0;
    const loop = (now: number) => {
      if (lastRafRef.current !== null) {
        const dt = Math.min(0.04, Math.max(0, (now - lastRafRef.current) / 1000)) * speed;
        if (state.activeTab === "incline") {
          setInclineTimeSec((prev) => {
            const next = prev + dt;
            const res = solveInclinedPlane(state.incline, next);
            if (res.status === "static") return 0;
            if (res.reachedBottom && res.timeToBottomSec) {
              return next > res.timeToBottomSec + 0.8 ? 0 : next;
            }
            return next;
          });
        } else if (state.activeTab === "pendulum") {
          setPendulumState((prev) => {
            // 子步进 RK4 保证高倍速下能量守恒
            const subSteps = 4;
            const subDt = dt / subSteps;
            let cur = prev;
            for (let i = 0; i < subSteps; i += 1) {
              cur = stepPendulumRK4(cur, subDt, state.pendulum);
            }
            return cur;
          });
        } else if (state.activeTab === "projectile") {
          setProjTimeSec((prev) => {
            const next = prev + dt;
            return next > projectileSummary.flightTimeSec + 0.8 ? 0 : next;
          });
        }
      }
      lastRafRef.current = now;
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastRafRef.current = null;
    };
  }, [playing, speed, extendedTab, state.activeTab, state.incline, state.pendulum, projectileSummary.flightTimeSec, reducedMotion]);

  /* ---------------- 实验 A：斜面计算与几何坐标 ---------------- */
  const inclineResult = useMemo(
    () => solveInclinedPlane(state.incline, inclineTimeSec),
    [state.incline, inclineTimeSec],
  );

  const inclineGeom = useMemo(() => {
    const theta = (state.incline.angleDeg * Math.PI) / 180;
    const baseRightX = 480;
    const baseY = 255;
    const rampPx = 330;
    const topX = baseRightX - rampPx * Math.cos(theta);
    const topY = baseY - rampPx * Math.sin(theta);

    // 滑块沿斜面从上往下移动比例（0 -> 0.85）
    const frac = Math.min(0.84, 0.14 + (inclineResult.displacementM / 10) * 0.7);
    const bx = topX + (baseRightX - topX) * frac;
    const by = topY + (baseY - topY) * frac;

    // 沿斜面向下单位向量 t，垂直斜面向上单位向量 n
    const tx = Math.cos(theta);
    const ty = Math.sin(theta);
    const nx = Math.sin(theta);
    const ny = -Math.cos(theta);

    // 滑块中心（沿法向抬起半个滑块高度 16px）
    const cx = bx + nx * 16;
    const cy = by + ny * 16;

    const maxF = Math.max(20, inclineResult.gravityN);
    const scale = 68 / maxF;

    return {
      topX,
      topY,
      baseRightX,
      baseY,
      cx,
      cy,
      tx,
      ty,
      nx,
      ny,
      thetaRad: theta,
      thetaDeg: state.incline.angleDeg,
      // 矢量终点
      gEnd: { x: cx, y: cy + inclineResult.gravityN * scale },
      gpEnd: {
        x: cx + tx * inclineResult.parallelForceN * scale,
        y: cy + ty * inclineResult.parallelForceN * scale,
      },
      gnEnd: {
        x: cx - nx * inclineResult.normalForceN * scale,
        y: cy - ny * inclineResult.normalForceN * scale,
      },
      nEnd: {
        x: cx + nx * inclineResult.normalForceN * scale,
        y: cy + ny * inclineResult.normalForceN * scale,
      },
      fEnd: {
        x: cx - tx * inclineResult.frictionForceN * scale,
        y: cy - ty * inclineResult.frictionForceN * scale,
      },
      fLabelPos: {
        x: cx - tx * Math.max(inclineResult.frictionForceN * scale + 14, 34) + nx * 18,
        y: cy - ty * Math.max(inclineResult.frictionForceN * scale + 14, 34) + ny * 18,
      },
    };
  }, [state.incline.angleDeg, inclineResult]);

  /* ---------------- 实验 B：单摆计算与能量 ---------------- */
  const pendulumEnergy = useMemo(
    () => computePendulumEnergy(pendulumState, state.pendulum),
    [pendulumState, state.pendulum],
  );
  const smallAngleT = useMemo(
    () => smallAnglePendulumPeriod(state.pendulum.lengthM, state.pendulum.gravity),
    [state.pendulum.lengthM, state.pendulum.gravity],
  );
  const measuredRK4T = useMemo(
    () => measurePendulumPeriodRK4(state.pendulum),
    [state.pendulum],
  );
  const maxPendulumEnergy = useMemo(() => {
    const rad0 = (state.pendulum.initialAngleDeg * Math.PI) / 180;
    const e0 =
      state.pendulum.massKg *
      state.pendulum.gravity *
      state.pendulum.lengthM *
      (1 - Math.cos(rad0));
    return Math.max(0.1, e0);
  }, [state.pendulum]);

  /* ---------------- 实验 C：抛体运动坐标映射 ---------------- */
  const currentProjPoint = useMemo(() => {
    const pts = projectileSummary.points;
    if (pts.length === 0) {
      return { t: 0, x: 0, y: state.projectile.h0, vx: 0, vy: 0, speed: 0 };
    }
    const clampedT = Math.min(projTimeSec, projectileSummary.flightTimeSec);
    for (let i = 1; i < pts.length; i += 1) {
      if (pts[i].t >= clampedT) return pts[i];
    }
    return pts[pts.length - 1];
  }, [projectileSummary, projTimeSec, state.projectile.h0]);

  const projBounds = useMemo(() => {
    let maxX = Math.max(20, projectileSummary.horizontalRangeM);
    let maxY = Math.max(15, projectileSummary.maxHeightM);
    for (const tr of savedTraces) {
      maxX = Math.max(maxX, tr.rangeM);
      maxY = Math.max(maxY, tr.maxHeightM);
    }
    return {
      maxX: Math.ceil((maxX * 1.15) / 5) * 5,
      maxY: Math.ceil((maxY * 1.2) / 5) * 5,
    };
  }, [projectileSummary, savedTraces]);

  const handleSaveTrace = () => {
    const color = TRACE_COLORS[savedTraces.length % TRACE_COLORS.length];
    const label = `v₀=${state.projectile.v0} · ${state.projectile.angleDeg}°${state.projectile.airDragEnabled ? " (阻力)" : ""}`;
    setSavedTraces((prev) => [
      ...prev.slice(-3),
      {
        id: `tr-${Date.now()}`,
        label,
        color,
        points: projectileSummary.points,
        rangeM: projectileSummary.horizontalRangeM,
        maxHeightM: projectileSummary.maxHeightM,
      },
    ]);
  };

  const handleSwitchTab = (tab: MechanicsExperimentTab) => {
    setExtendedTab(null);
    updateState((prev) => ({ ...prev, activeTab: tab }));
    resetActiveExperiment(tab);
  };

  const handleResetDefaults = () => {
    if (isReadonly) return;
    const def = createDefaultPhysicsMechanicsLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
    resetActiveExperiment(state.activeTab, def.pendulum.initialAngleDeg);
    setSavedTraces([]);
  };

  return (
    <div className="space-y-4" data-testid="physics-mechanics-lab-plugin">
      {/* 顶部实验切换标签与播放控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="物理力学仿真实验">
          {(
            [
              { id: "incline", label: "斜面受力与滑动" },
              { id: "pendulum", label: "单摆周期与能量守恒" },
              { id: "projectile", label: "抛体运动（平抛/斜抛）" },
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
                data-testid={`mechanics-tab-${tab.id}`}
                onClick={() => handleSwitchTab(tab.id)}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {tab.label}
              </Button>
            );
          })}
          {(
            [
              { id: "spring", label: "弹簧振子 SHM" },
              { id: "collision", label: "碰撞与动量守恒" },
              { id: "orbit", label: "万有引力与轨道" },
              { id: "buoyancy", label: "浮力与流体压强" },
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
                data-testid={`mechanics-tab-${tab.id}`}
                onClick={() => {
                  setExtendedTab(tab.id);
                  setExtResetSignal((n) => n + 1);
                }}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {tab.label}
              </Button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="mechanics-play-toggle"
            onClick={() => setPlaying((p) => !p)}
            className="h-7 gap-1 px-2 text-xs"
          >
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            <span>{playing ? "暂停" : "播放"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="mechanics-reset-btn"
            onClick={() => {
              if (extendedTab !== null) {
                setExtResetSignal((n) => n + 1);
              } else {
                resetActiveExperiment(state.activeTab);
              }
            }}
            className="h-7 gap-1 px-2 text-xs"
          >
            <RotateCcw className="size-3.5" />
            <span>重播</span>
          </Button>
          <div className="flex items-center gap-0.5 rounded-sm border border-line-soft bg-paper-shade/40 p-0.5" role="group" aria-label="仿真倍速">
            {SPEED_OPTIONS.map((sp) => (
              <Button
                key={sp}
                type="button"
                size="sm"
                variant={speed === sp ? "secondary" : "ghost"}
                onClick={() => setSpeed(sp)}
                className="h-6 px-1.5 font-mono text-xs"
              >
                {sp}x
              </Button>
            ))}
          </div>
          {!isReadonly ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleResetDefaults}
              className="h-7 px-2 text-xs text-ink-muted"
            >
              默认参数
            </Button>
          ) : null}
        </div>
      </div>

      {/* ================= 实验 D-G：PhET 扩展力学实验 ================= */}
      {extendedTab !== null ? (
        <MechanicsExtendedTabs
          activeTab={extendedTab}
          isReadonly={isReadonly}
          playing={playing}
          speed={speed}
          resetSignal={extResetSignal}
        />
      ) : null}

      {/* ================= 实验 A：斜面受力与滑动 ================= */}
      {extendedTab === null && state.activeTab === "incline" ? (
        <SubjectToolWorkspaceLayout
          testId="mechanics-incline-view"
          stage={
            <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 540 290"
                role="img"
                aria-label="斜面受力分解与滑动仿真画布"
                data-testid="mechanics-incline-svg"
                className="mx-auto block h-auto max-h-[360px] w-full select-none"
              >
                <defs>
                  <marker id="arr-red" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L7,3 z" fill="var(--ll-red, #c94a3c)" />
                  </marker>
                  <marker id="arr-blue" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L7,3 z" fill="var(--ll-ink-you, #2b5b84)" />
                  </marker>
                  <marker id="arr-green" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L7,3 z" fill="var(--ll-green, #2f7d4d)" />
                  </marker>
                  <marker id="arr-marker" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L7,3 z" fill="var(--ll-marker, #d96b38)" />
                  </marker>
                </defs>

                {/* 水平地面 */}
                <line
                  x1="36"
                  y1={inclineGeom.baseY}
                  x2="510"
                  y2={inclineGeom.baseY}
                  stroke="var(--ll-ink-muted, #463f38)"
                  strokeWidth="2"
                />

                {/* 斜面三角形 */}
                <polygon
                  points={`${inclineGeom.topX},${inclineGeom.baseY} ${inclineGeom.baseRightX},${inclineGeom.baseY} ${inclineGeom.topX},${inclineGeom.topY}`}
                  fill="var(--ll-paper-shade, #ece7dc)"
                  stroke="var(--ll-ink, #1e1b18)"
                  strokeWidth="2"
                />

                {/* 倾角圆弧与下方清晰标注（避免与斜面斜边重叠） */}
                <path
                  d={`M ${inclineGeom.baseRightX - 36} ${inclineGeom.baseY} A 36 36 0 0 1 ${inclineGeom.baseRightX - 36 * Math.cos(inclineGeom.thetaRad)} ${inclineGeom.baseY - 36 * Math.sin(inclineGeom.thetaRad)}`}
                  fill="none"
                  stroke="var(--ll-ink-muted, #463f38)"
                  strokeWidth="1.5"
                />
                <text
                  x={inclineGeom.baseRightX - 36}
                  y={inclineGeom.baseY + 18}
                  textAnchor="middle"
                  fontSize="12"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-ink, #1e1b18)"
                  data-testid="mechanics-incline-angle-label"
                  style={{
                    paintOrder: "stroke",
                    stroke: "var(--ll-paper, #f8f7f4)",
                    strokeWidth: 3.5,
                    strokeLinejoin: "round",
                  }}
                >
                  θ = {state.incline.angleDeg}°
                </text>

                {/* 滑块 */}
                <g transform={`translate(${inclineGeom.cx}, ${inclineGeom.cy}) rotate(${inclineGeom.thetaDeg})`}>
                  <rect
                    x="-22"
                    y="-16"
                    width="44"
                    height="32"
                    rx="3"
                    fill="var(--ll-paper, #f8f7f4)"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="2.2"
                  />
                </g>

                {/* 滑块质量标注（置于滑块右上方充足空白处，与滑块边框和中心受力箭头彻底分离） */}
                <text
                  x={inclineGeom.cx + inclineGeom.tx * 30 + inclineGeom.nx * 30}
                  y={inclineGeom.cy + inclineGeom.ty * 30 + inclineGeom.ny * 30}
                  textAnchor="start"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-ink, #1e1b18)"
                  data-testid="mechanics-incline-mass-label"
                  style={{
                    paintOrder: "stroke",
                    stroke: "var(--ll-paper, #f8f7f4)",
                    strokeWidth: 4,
                    strokeLinejoin: "round",
                  }}
                >
                  {fmt(state.incline.massKg, 1)}kg
                </text>

                {/* 重力分解辅助虚线 */}
                <line
                  x1={inclineGeom.gpEnd.x}
                  y1={inclineGeom.gpEnd.y}
                  x2={inclineGeom.gEnd.x}
                  y2={inclineGeom.gEnd.y}
                  stroke="var(--ll-line-soft, #b8b0a3)"
                  strokeWidth="1.2"
                  strokeDasharray="4 3"
                />
                <line
                  x1={inclineGeom.gnEnd.x}
                  y1={inclineGeom.gnEnd.y}
                  x2={inclineGeom.gEnd.x}
                  y2={inclineGeom.gEnd.y}
                  stroke="var(--ll-line-soft, #b8b0a3)"
                  strokeWidth="1.2"
                  strokeDasharray="4 3"
                />

                {/* 重力 G */}
                <line
                  x1={inclineGeom.cx}
                  y1={inclineGeom.cy}
                  x2={inclineGeom.gEnd.x}
                  y2={inclineGeom.gEnd.y}
                  stroke="var(--ll-red, #c94a3c)"
                  strokeWidth="2.4"
                  markerEnd="url(#arr-red)"
                />
                <text
                  x={inclineGeom.gEnd.x + 8}
                  y={inclineGeom.gEnd.y + 5}
                  fontSize="11"
                  fontWeight="700"
                  fill="var(--ll-red, #c94a3c)"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  G
                </text>

                {/* 沿斜面分力 G∥ */}
                <line
                  x1={inclineGeom.cx}
                  y1={inclineGeom.cy}
                  x2={inclineGeom.gpEnd.x}
                  y2={inclineGeom.gpEnd.y}
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth="2.2"
                  markerEnd="url(#arr-blue)"
                />
                <text
                  x={inclineGeom.gpEnd.x + inclineGeom.tx * 12 + inclineGeom.nx * 8}
                  y={inclineGeom.gpEnd.y + inclineGeom.ty * 12 + inclineGeom.ny * 8}
                  fontSize="11"
                  fontWeight="700"
                  fill="var(--ll-ink-you, #2b5b84)"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  G∥
                </text>

                {/* 垂直斜面分力 G⊥ */}
                <line
                  x1={inclineGeom.cx}
                  y1={inclineGeom.cy}
                  x2={inclineGeom.gnEnd.x}
                  y2={inclineGeom.gnEnd.y}
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth="1.8"
                  strokeDasharray="4 2"
                  markerEnd="url(#arr-blue)"
                />
                <text
                  x={inclineGeom.gnEnd.x - inclineGeom.nx * 10 - inclineGeom.tx * 12}
                  y={inclineGeom.gnEnd.y - inclineGeom.ny * 10 - inclineGeom.ty * 12}
                  textAnchor="end"
                  fontSize="10"
                  fontWeight="600"
                  fill="var(--ll-ink-you, #2b5b84)"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  G⊥
                </text>

                {/* 支持力 N */}
                <line
                  x1={inclineGeom.cx}
                  y1={inclineGeom.cy}
                  x2={inclineGeom.nEnd.x}
                  y2={inclineGeom.nEnd.y}
                  stroke="var(--ll-green, #2f7d4d)"
                  strokeWidth="2.4"
                  markerEnd="url(#arr-green)"
                />
                <text
                  x={inclineGeom.nEnd.x + inclineGeom.nx * 8 + 6}
                  y={inclineGeom.nEnd.y + inclineGeom.ny * 8}
                  fontSize="11"
                  fontWeight="700"
                  fill="var(--ll-green, #2f7d4d)"
                  style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                >
                  N
                </text>

                {/* 摩擦力 f */}
                {inclineResult.frictionForceN > 0.05 ? (
                  <>
                    <line
                      x1={inclineGeom.cx}
                      y1={inclineGeom.cy}
                      x2={inclineGeom.fEnd.x}
                      y2={inclineGeom.fEnd.y}
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="2.4"
                      markerEnd="url(#arr-marker)"
                    />
                    <text
                      x={inclineGeom.fLabelPos.x}
                      y={inclineGeom.fLabelPos.y}
                      textAnchor="end"
                      fontSize="11"
                      fontWeight="700"
                      fill="var(--ll-marker, #d96b38)"
                      data-testid="mechanics-incline-friction-label"
                      style={{ paintOrder: "stroke", stroke: "var(--ll-paper, #f8f7f4)", strokeWidth: 3.5, strokeLinejoin: "round" }}
                    >
                      f
                    </text>
                  </>
                ) : null}
                <circle cx={inclineGeom.cx} cy={inclineGeom.cy} r="2.8" fill="var(--ll-ink, #1e1b18)" />
              </svg>
            </div>

            {/* 实时受力与运动状态指标 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Paper stock="paper" rules="none" seed="inc-stat-1" className="p-2.5">
                <div className="text-xs text-ink-muted">运动状态</div>
                <div
                  data-testid="incline-status"
                  className={`mt-0.5 text-sm font-bold ${inclineResult.status === "static" ? "text-green" : "text-marker"}`}
                >
                  {inclineResult.status === "static" ? "静止自锁" : "匀加速下滑"}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="inc-stat-2" className="p-2.5">
                <div className="text-xs text-ink-muted">合力 F合 / 加速度 a</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {fmt(inclineResult.netForceN, 1)}N · {fmt(inclineResult.accelerationMs2)}m/s²
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="inc-stat-3" className="p-2.5">
                <div className="text-xs text-ink-muted">瞬时速度 v(t)</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">
                  {fmt(inclineResult.velocityMs)} m/s
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="inc-stat-4" className="p-2.5">
                <div className="text-xs text-ink-muted">沿斜面位移 s(t)</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {fmt(inclineResult.displacementM)} m
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：斜面力学参数 */}
            <Paper stock="paper" rules="none" seed="inc-ctrl-left" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">斜面力学参数</span>
                <Badge variant="outline" className="font-mono text-xs">
                  tanθ={fmt(Math.tan((state.incline.angleDeg * Math.PI) / 180))} · μ={fmt(state.incline.frictionCoeff)}
                </Badge>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>斜面倾角 θ</span>
                  <span className="font-mono font-bold tabular-nums">{state.incline.angleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={60}
                  step={1}
                  disabled={isReadonly}
                  value={state.incline.angleDeg}
                  aria-label="调节斜面倾角"
                  onChange={(e) => {
                    const angleDeg = Number(e.target.value);
                    updateState((prev) => ({ ...prev, incline: { ...prev.incline, angleDeg } }));
                    setInclineTimeSec(0);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>物体质量 m</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.incline.massKg, 1)} kg</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={20}
                  step={0.5}
                  disabled={isReadonly}
                  value={state.incline.massKg}
                  aria-label="调节物体质量"
                  onChange={(e) => {
                    const massKg = Number(e.target.value);
                    updateState((prev) => ({ ...prev, incline: { ...prev.incline, massKg } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>动摩擦因数 μ</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.incline.frictionCoeff, 2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.02}
                  disabled={isReadonly}
                  value={state.incline.frictionCoeff}
                  aria-label="调节动摩擦因数"
                  onChange={(e) => {
                    const frictionCoeff = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      incline: { ...prev.incline, frictionCoeff },
                    }));
                    setInclineTimeSec(0);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>

            {/* 右卡：重力环境与受力分解明细 */}
            <Paper stock="paper" rules="none" seed="inc-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">重力场与受力分解明细</div>
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span>重力加速度 g</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.incline.gravity, 2)} m/s²</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRAVITY_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={Math.abs(state.incline.gravity - preset.g) < 0.05 ? "secondary" : "outline"}
                      onClick={() => {
                        updateState((prev) => ({
                          ...prev,
                          incline: { ...prev.incline, gravity: preset.g },
                        }));
                        setInclineTimeSec(0);
                      }}
                      className="h-6 px-2 text-xs"
                    >
                      {preset.labelZh}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1 border-t border-line-soft pt-2 text-xs text-ink-muted tabular-nums">
                <div className="flex justify-between">
                  <span>重力 G = mg</span>
                  <span className="font-mono text-ink">{fmt(inclineResult.gravityN)} N</span>
                </div>
                <div className="flex justify-between">
                  <span>沿斜面分力 G∥ = mg sinθ</span>
                  <span className="font-mono text-ink-you">{fmt(inclineResult.parallelForceN)} N</span>
                </div>
                <div className="flex justify-between">
                  <span>支持力 N = G⊥ = mg cosθ</span>
                  <span className="font-mono text-green">{fmt(inclineResult.normalForceN)} N</span>
                </div>
                <div className="flex justify-between">
                  <span>摩擦力 f（上限 {fmt(inclineResult.maxStaticFrictionN)} N）</span>
                  <span className="font-mono text-marker">{fmt(inclineResult.frictionForceN)} N</span>
                </div>
              </div>
            </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= 实验 B：单摆周期与能量守恒 ================= */}
      {extendedTab === null && state.activeTab === "pendulum" ? (
        <SubjectToolWorkspaceLayout
          testId="mechanics-pendulum-view"
          stage={
            <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr]">
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 360 280"
                  role="img"
                  aria-label="单摆周期与机械能守恒仿真画布"
                  data-testid="mechanics-pendulum-svg"
                  className="block h-auto w-full select-none"
                >
                  {/* 支架横梁 */}
                  <line x1="110" y1="24" x2="250" y2="24" stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" strokeLinecap="round" />
                  <circle cx="180" cy="24" r="5" fill="var(--ll-ink, #1e1b18)" />
                  {/* 平衡位置虚线 */}
                  <line
                    x1="180"
                    y1="24"
                    x2="180"
                    y2="255"
                    stroke="var(--ll-line-soft, #b8b0a3)"
                    strokeWidth="1.5"
                    strokeDasharray="5 4"
                  />
                  {(() => {
                    const rodPx = 65 + ((state.pendulum.lengthM - 0.2) / 2.8) * 145;
                    const bobX = 180 + rodPx * Math.sin(pendulumState.thetaRad);
                    const bobY = 24 + rodPx * Math.cos(pendulumState.thetaRad);
                    const bobR = 11 + Math.min(8, state.pendulum.massKg * 0.9);
                    return (
                      <>
                        {/* 摆线 */}
                        <line
                          x1="180"
                          y1="24"
                          x2={bobX}
                          y2={bobY}
                          stroke="var(--ll-ink-you, #2b5b84)"
                          strokeWidth="2.4"
                        />
                        {/* 摆球 */}
                        <circle
                          cx={bobX}
                          cy={bobY}
                          r={bobR}
                          fill="var(--ll-marker, #d96b38)"
                          stroke="var(--ll-ink, #1e1b18)"
                          strokeWidth="2"
                        />
                        <text
                          x="180"
                          y="268"
                          textAnchor="middle"
                          fontSize="11"
                          fontFamily="var(--font-mono)"
                          fill="var(--ll-ink-muted, #463f38)"
                        >
                          θ = {fmt((pendulumState.thetaRad * 180) / Math.PI, 1)}° · v = {fmt(pendulumEnergy.speedMs)} m/s
                        </text>
                      </>
                    );
                  })()}
                </svg>
              </div>

              {/* 能量柱状图 */}
              <Paper stock="paper" rules="none" seed="pen-energy" className="flex flex-col justify-between p-3">
                <div className="text-xs font-bold text-ink">机械能实时分布 (J)</div>
                <div className="my-2 flex h-44 items-end justify-around gap-2 border-b border-line-soft pb-1">
                  {[
                    { label: "Eₖ 动能", val: pendulumEnergy.kineticJ, color: "bg-ink-you" },
                    { label: "Eₚ 势能", val: pendulumEnergy.potentialJ, color: "bg-marker" },
                    { label: "E 总能", val: pendulumEnergy.totalJ, color: "bg-green" },
                  ].map((bar) => {
                    const pct = Math.min(100, Math.max(2, (bar.val / maxPendulumEnergy) * 100));
                    return (
                      <div key={bar.label} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                        <span className="font-mono text-xs font-bold text-ink tabular-nums">
                          {fmt(bar.val, 1)}
                        </span>
                        <div className="flex h-32 w-full items-end justify-center rounded-sm bg-paper-shade/50 px-1">
                          <div
                            className={`w-full rounded-t-sm ${bar.color}`}
                            style={{ height: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs text-ink-muted">{bar.label}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="text-xs text-ink-muted">
                  {state.pendulum.damping === 0 ? "无阻尼：总机械能守恒" : "有空气阻尼：机械能衰减"}
                </div>
              </Paper>
            </div>

            {/* 周期对比卡片 */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Paper stock="paper" rules="none" seed="pen-t-rk4" className="p-2.5">
                <div className="text-xs text-ink-muted">RK4 实测周期 T实测</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums">
                  {fmt(measuredRK4T, 3)} s
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="pen-t-small" className="p-2.5">
                <div className="text-xs text-ink-muted">小角公式 2π√(L/g)</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                  {fmt(smallAngleT, 3)} s
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="pen-t-diff" className="p-2.5">
                <div className="text-xs text-ink-muted">大角周期偏差</div>
                <div className="mt-0.5 font-mono text-base font-bold text-marker tabular-nums">
                  +{fmt(((measuredRK4T - smallAngleT) / smallAngleT) * 100, 2)}%
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：单摆几何与初始条件 */}
            <Paper stock="paper" rules="none" seed="pen-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">单摆几何与初始条件（RK4 高精度积分）</div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>摆长 L</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.pendulum.lengthM, 2)} m</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={3.0}
                  step={0.1}
                  disabled={isReadonly}
                  value={state.pendulum.lengthM}
                  aria-label="调节摆长"
                  onChange={(e) => {
                    const lengthM = Number(e.target.value);
                    updateState((prev) => ({ ...prev, pendulum: { ...prev.pendulum, lengthM } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>摆球质量 m</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.pendulum.massKg, 1)} kg</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={10}
                  step={0.2}
                  disabled={isReadonly}
                  value={state.pendulum.massKg}
                  aria-label="调节摆球质量"
                  onChange={(e) => {
                    const massKg = Number(e.target.value);
                    updateState((prev) => ({ ...prev, pendulum: { ...prev.pendulum, massKg } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>初始摆角 θ₀</span>
                  <span className="font-mono font-bold tabular-nums">{state.pendulum.initialAngleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={75}
                  step={1}
                  disabled={isReadonly}
                  value={state.pendulum.initialAngleDeg}
                  aria-label="调节初始摆角"
                  onChange={(e) => {
                    const initialAngleDeg = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      pendulum: { ...prev.pendulum, initialAngleDeg },
                    }));
                    resetActiveExperiment("pendulum", initialAngleDeg);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>

            {/* 右卡：阻尼与重力场 */}
            <Paper stock="paper" rules="none" seed="pen-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">空气阻尼与重力场</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>空气阻尼系数</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.pendulum.damping, 2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.02}
                  disabled={isReadonly}
                  value={state.pendulum.damping}
                  aria-label="调节空气阻尼系数"
                  onChange={(e) => {
                    const damping = Number(e.target.value);
                    updateState((prev) => ({ ...prev, pendulum: { ...prev.pendulum, damping } }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1.5 border-t border-line-soft pt-2">
                <div className="flex justify-between text-xs">
                  <span>重力加速度 g</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.pendulum.gravity, 2)} m/s²</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRAVITY_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={Math.abs(state.pendulum.gravity - preset.g) < 0.05 ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          pendulum: { ...prev.pendulum, gravity: preset.g },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {preset.labelZh}
                    </Button>
                  ))}
                </div>
              </div>
            </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= 实验 C：抛体运动（平抛 / 斜抛） ================= */}
      {extendedTab === null && state.activeTab === "projectile" ? (
        <SubjectToolWorkspaceLayout
          testId="mechanics-projectile-view"
          stage={
            <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 540 280"
                role="img"
                aria-label="抛体运动轨迹与速度矢量分解画布"
                data-testid="mechanics-projectile-svg"
                className="mx-auto block h-auto max-h-[360px] w-full select-none"
              >
                <defs>
                  <marker id="proj-arr-blue" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L6,3 z" fill="var(--ll-ink-you, #2b5b84)" />
                  </marker>
                  <marker id="proj-arr-green" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L6,3 z" fill="var(--ll-green, #2f7d4d)" />
                  </marker>
                  <marker id="proj-arr-red" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L0,6 L6,3 z" fill="var(--ll-red, #c94a3c)" />
                  </marker>
                </defs>
                {(() => {
                  const padL = 44;
                  const padR = 24;
                  const padT = 22;
                  const padB = 34;
                  const plotW = 540 - padL - padR;
                  const plotH = 280 - padT - padB;
                  const toX = (xM: number) => padL + (xM / projBounds.maxX) * plotW;
                  const toY = (yM: number) => padT + plotH - (yM / projBounds.maxY) * plotH;

                  const buildPath = (pts: ProjectilePoint[]) =>
                    pts
                      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${toX(p.x).toFixed(1)} ${toY(p.y).toFixed(1)}`)
                      .join(" ");

                  const bx = toX(currentProjPoint.x);
                  const by = toY(currentProjPoint.y);
                  const vScale = 1.4;

                  return (
                    <>
                      {/* 坐标系网格（严格对齐物理坐标） */}
                      {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                        const gx = padL + f * plotW;
                        const gy = padT + (1 - f) * plotH;
                        return (
                          <g key={f}>
                            <line
                              x1={gx}
                              y1={padT}
                              x2={gx}
                              y2={padT + plotH}
                              stroke="var(--ll-line-soft, #d5cfc4)"
                              strokeWidth={f === 0 ? "1.4" : "0.75"}
                              strokeDasharray={f === 0 ? undefined : "3 3"}
                            />
                            <line
                              x1={padL}
                              y1={gy}
                              x2={padL + plotW}
                              y2={gy}
                              stroke="var(--ll-line-soft, #d5cfc4)"
                              strokeWidth={f === 0 ? "1.6" : "0.75"}
                              strokeDasharray={f === 0 ? undefined : "3 3"}
                            />
                            <text x={gx} y={padT + plotH + 15} textAnchor="middle" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                              {fmt(f * projBounds.maxX, 0)}m
                            </text>
                            <text x={padL - 5} y={gy + 3} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                              {fmt(f * projBounds.maxY, 0)}m
                            </text>
                          </g>
                        );
                      })}

                      {/* 叠加历史对比轨迹 */}
                      {savedTraces.map((tr) => (
                        <path
                          key={tr.id}
                          d={buildPath(tr.points)}
                          fill="none"
                          stroke={tr.color}
                          strokeWidth="1.8"
                          strokeDasharray="5 3"
                          strokeOpacity="0.85"
                        />
                      ))}

                      {/* 当前完整理论轨迹 */}
                      <path
                        d={buildPath(projectileSummary.points)}
                        fill="none"
                        stroke="var(--ll-ink-you, #2b5b84)"
                        strokeWidth="2.4"
                      />

                      {/* 最高点与落地点标尺 */}
                      <circle
                        cx={toX(projectileSummary.apexXM)}
                        cy={toY(projectileSummary.maxHeightM)}
                        r="4"
                        fill="var(--ll-green, #2f7d4d)"
                      />
                      <text
                        x={toX(projectileSummary.apexXM)}
                        y={toY(projectileSummary.maxHeightM) - 8}
                        textAnchor="middle"
                        fontSize="10"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--ll-green, #2f7d4d)"
                      >
                        Hₘₐₓ={fmt(projectileSummary.maxHeightM, 1)}m
                      </text>

                      <circle
                        cx={toX(projectileSummary.horizontalRangeM)}
                        cy={toY(0)}
                        r="4"
                        fill="var(--ll-red, #c94a3c)"
                      />
                      <text
                        x={toX(projectileSummary.horizontalRangeM) - 6}
                        y={toY(0) - 8}
                        textAnchor="end"
                        fontSize="10"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--ll-red, #c94a3c)"
                      >
                        R={fmt(projectileSummary.horizontalRangeM, 1)}m
                      </text>

                      {/* 实时速度矢量分解 vx, vy */}
                      <line
                        x1={bx}
                        y1={by}
                        x2={bx + currentProjPoint.vx * vScale}
                        y2={by}
                        stroke="var(--ll-green, #2f7d4d)"
                        strokeWidth="2"
                        markerEnd="url(#proj-arr-green)"
                      />
                      <line
                        x1={bx}
                        y1={by}
                        x2={bx}
                        y2={by - currentProjPoint.vy * vScale}
                        stroke="var(--ll-red, #c94a3c)"
                        strokeWidth="2"
                        markerEnd="url(#proj-arr-red)"
                      />
                      <line
                        x1={bx}
                        y1={by}
                        x2={bx + currentProjPoint.vx * vScale}
                        y2={by - currentProjPoint.vy * vScale}
                        stroke="var(--ll-ink-you, #2b5b84)"
                        strokeWidth="2.2"
                        markerEnd="url(#proj-arr-blue)"
                      />

                      {/* 运动质点 */}
                      <circle cx={bx} cy={by} r="6.5" fill="var(--ll-marker, #d96b38)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.6" />
                    </>
                  );
                })()}
              </svg>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Paper stock="paper" rules="none" seed="proj-t" className="p-2.5">
                <div className="text-xs text-ink-muted">飞行总时间 T</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                  {fmt(projectileSummary.flightTimeSec)} s
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="proj-h" className="p-2.5">
                <div className="text-xs text-ink-muted">最大高度 Hₘₐₓ</div>
                <div className="mt-0.5 font-mono text-base font-bold text-green tabular-nums">
                  {fmt(projectileSummary.maxHeightM)} m
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="proj-r" className="p-2.5">
                <div className="text-xs text-ink-muted">水平射程 R</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums">
                  {fmt(projectileSummary.horizontalRangeM)} m
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：抛体运动参数 */}
            <Paper stock="paper" rules="none" seed="proj-ctrl-left" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">抛体运动参数</span>
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  vₓ={fmt(currentProjPoint.vx, 1)} · vᵧ={fmt(currentProjPoint.vy, 1)} m/s
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>初速度 v₀</span>
                  <span className="font-mono font-bold tabular-nums">{state.projectile.v0} m/s</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={50}
                  step={1}
                  disabled={isReadonly}
                  value={state.projectile.v0}
                  aria-label="调节初速度"
                  onChange={(e) => {
                    const v0 = Number(e.target.value);
                    updateState((prev) => ({ ...prev, projectile: { ...prev.projectile, v0 } }));
                    setProjTimeSec(0);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>抛射角 θ（0° 为平抛）</span>
                  <span className="font-mono font-bold tabular-nums">{state.projectile.angleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={85}
                  step={1}
                  disabled={isReadonly}
                  value={state.projectile.angleDeg}
                  aria-label="调节抛射角"
                  onChange={(e) => {
                    const angleDeg = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      projectile: { ...prev.projectile, angleDeg },
                    }));
                    setProjTimeSec(0);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>初始高度 h₀</span>
                  <span className="font-mono font-bold tabular-nums">{state.projectile.h0} m</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={30}
                  step={1}
                  disabled={isReadonly}
                  value={state.projectile.h0}
                  aria-label="调节初始高度"
                  onChange={(e) => {
                    const h0 = Number(e.target.value);
                    updateState((prev) => ({ ...prev, projectile: { ...prev.projectile, h0 } }));
                    setProjTimeSec(0);
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>

            {/* 右卡：空气阻力与多轨迹叠加对比 */}
            <Paper stock="paper" rules="none" seed="proj-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">空气阻力与多轨迹叠加对比</div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isReadonly}
                  variant={state.projectile.airDragEnabled ? "secondary" : "outline"}
                  data-testid="projectile-drag-toggle"
                  onClick={() => {
                    updateState((prev) => ({
                      ...prev,
                      projectile: {
                        ...prev.projectile,
                        airDragEnabled: !prev.projectile.airDragEnabled,
                      },
                    }));
                    setProjTimeSec(0);
                  }}
                  className="h-7 text-xs"
                >
                  空气阻力：{state.projectile.airDragEnabled ? "已开启" : "已关闭（理想）"}
                </Button>

                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="projectile-save-trace"
                    onClick={handleSaveTrace}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Layers className="size-3.5" />
                    <span>保留轨迹对比</span>
                  </Button>
                  {savedTraces.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setSavedTraces([])}
                      className="h-7 px-2 text-xs text-ink-muted"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>

              {savedTraces.length > 0 ? (
                <div className="space-y-1 border-t border-line-soft pt-2 text-xs">
                  <div className="font-medium text-ink">已叠加轨迹（{savedTraces.length}）</div>
                  {savedTraces.map((tr) => (
                    <div key={tr.id} className="flex items-center justify-between text-ink-muted tabular-nums">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="inline-block size-2 rounded-full"
                          style={{ backgroundColor: tr.color }}
                        />
                        {tr.label}
                      </span>
                      <span className="font-mono">R={fmt(tr.rangeM, 1)}m</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-sm border border-dashed border-line-soft bg-paper-shade/25 p-2.5 text-xs text-ink-muted">
                  调整初速度或抛射角后点击「保留轨迹对比」，可在上方坐标系中叠加多条抛体曲线。
                </div>
              )}
            </Paper>
            </>
          }
        />
      ) : null}
    </div>
  );
}

export default PhysicsMechanicsLabPlugin;
