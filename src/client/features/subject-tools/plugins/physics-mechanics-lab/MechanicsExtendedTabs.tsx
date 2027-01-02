import { useEffect, useMemo, useRef, useState } from "react";
import { Rocket } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  computeCircularSpeed,
  computeEscapeSpeed,
  computeOrbitDiagnostics,
  computeSpringMetrics,
  FLUID_DENSITY_PRESETS,
  generateSpringWaveforms,
  GRAVITY_PRESETS,
  MATERIAL_DENSITY_PRESETS,
  resolveCollision2D,
  solveBuoyancy,
  solveCollision1D,
  stepOrbitRK4,
  stepSpringRK4,
  type Collision2DBall,
  type OrbitState,
  type SpringOscillatorState,
} from "./mechanics-engine";

export type ExtendedMechanicsTabId = "spring" | "collision" | "orbit" | "buoyancy";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

const LABEL_HALO = {
  paintOrder: "stroke" as const,
  stroke: "var(--ll-paper, #f8f7f4)",
  strokeWidth: 3.5,
  strokeLinejoin: "round" as const,
};

export interface MechanicsExtendedTabsProps {
  activeTab: ExtendedMechanicsTabId;
  isReadonly: boolean;
  playing: boolean;
  speed: number;
  resetSignal: number;
}

export function MechanicsExtendedTabs({
  activeTab,
  isReadonly,
  playing,
  speed,
  resetSignal,
}: MechanicsExtendedTabsProps) {
  /* ---------------- Tab 4：胡克定律与弹簧振子 ---------------- */
  const [springK, setSpringK] = useState(40);
  const [springM, setSpringM] = useState(1.5);
  const [springDamping, setSpringDamping] = useState(0);
  const [springG, setSpringG] = useState(9.8);
  const [springX0, setSpringX0] = useState(0.35);
  const [springState, setSpringState] = useState<SpringOscillatorState>({
    xM: 0.35,
    vMs: 0,
    aMs2: (-40 * 0.35) / 1.5,
    timeSec: 0,
  });

  /* ---------------- Tab 5：碰撞与动量守恒 ---------------- */
  const [collMode, setCollMode] = useState<"1d" | "2d">("1d");
  const [collM1, setCollM1] = useState(2.0);
  const [collM2, setCollM2] = useState(3.0);
  const [collV1x, setCollV1x] = useState(5.0);
  const [collV2x, setCollV2x] = useState(-2.0);
  const [collImpactY, setCollImpactY] = useState(18);
  const [collE, setCollE] = useState(1.0);
  const [balls, setBalls] = useState<[Collision2DBall, Collision2DBall]>(() => [
    { x: 140, y: 130, vx: 5, vy: 0, mass: 2, radius: 22 },
    { x: 380, y: 130, vx: -2, vy: 0, mass: 3, radius: 26 },
  ]);
  const [hasCollided, setHasCollided] = useState(false);

  /* ---------------- Tab 6：万有引力与天体轨道 ---------------- */
  const [orbitMassRatio, setOrbitMassRatio] = useState(1.0);
  const [orbitR0, setOrbitR0] = useState(96);
  const [orbitV0, setOrbitV0] = useState(() => Number(computeCircularSpeed(1.0, 96).toFixed(1)));
  const [orbitState, setOrbitState] = useState<OrbitState>(() => ({
    x: 96,
    y: 0,
    vx: 0,
    vy: computeCircularSpeed(1.0, 96),
    timeSec: 0,
  }));
  const [orbitTrail, setOrbitTrail] = useState<Array<{ x: number; y: number }>>([{ x: 96, y: 0 }]);
  const [keplerSectors, setKeplerSectors] = useState<Array<Array<{ x: number; y: number }>>>([]);
  const sectorBufRef = useRef<Array<{ x: number; y: number }>>([{ x: 96, y: 0 }]);
  const sectorTimerRef = useRef(0);

  /* ---------------- Tab 7：浮力与流体压强 ---------------- */
  const [objDensity, setObjDensity] = useState(600);
  const [fluidDensity, setFluidDensity] = useState(1000);
  const [objVolL, setObjVolL] = useState(4.0);
  const [submergedPct, setSubmergedPct] = useState(60);
  const [buoyancyG, setBuoyancyG] = useState(9.8);

  const lastRafRef = useRef<number | null>(null);

  // 响应顶部重播按钮
  useEffect(() => {
    if (activeTab === "spring") {
      setSpringState({
        xM: springX0,
        vMs: 0,
        aMs2: (-springK * springX0) / Math.max(0.1, springM),
        timeSec: 0,
      });
    } else if (activeTab === "collision") {
      const r1 = 16 + Math.min(12, collM1 * 2.2);
      const r2 = 16 + Math.min(12, collM2 * 2.2);
      setBalls([
        { x: 135, y: 130 - (collMode === "2d" ? collImpactY / 2 : 0), vx: collV1x, vy: 0, mass: collM1, radius: r1 },
        { x: 385, y: 130 + (collMode === "2d" ? collImpactY / 2 : 0), vx: collV2x, vy: 0, mass: collM2, radius: r2 },
      ]);
      setHasCollided(false);
    } else if (activeTab === "orbit") {
      setOrbitState({ x: orbitR0, y: 0, vx: 0, vy: orbitV0, timeSec: 0 });
      setOrbitTrail([{ x: orbitR0, y: 0 }]);
      setKeplerSectors([]);
      sectorBufRef.current = [{ x: orbitR0, y: 0 }];
      sectorTimerRef.current = 0;
    }
  }, [
    resetSignal,
    activeTab,
    springX0,
    springK,
    springM,
    collMode,
    collM1,
    collM2,
    collV1x,
    collV2x,
    collImpactY,
    orbitR0,
    orbitV0,
  ]);

  const reducedMotion = usePrefersReducedMotion();

  // 统一动画主循环（弹簧 / 碰撞 / 天体轨道）
  useEffect(() => {
    if (!playing || activeTab === "buoyancy" || reducedMotion || prefersReducedMotion()) {
      lastRafRef.current = null;
      return;
    }
    if (typeof window === "undefined") return;

    let rafId = 0;
    const loop = (now: number) => {
      if (lastRafRef.current !== null) {
        const dt = Math.min(0.035, Math.max(0, (now - lastRafRef.current) / 1000)) * speed;
        if (activeTab === "spring") {
          setSpringState((prev) => {
            let cur = prev;
            const sub = 4;
            for (let i = 0; i < sub; i += 1) {
              cur = stepSpringRK4(cur, dt / sub, { kNm: springK, massKg: springM, damping: springDamping });
            }
            return cur;
          });
        } else if (activeTab === "collision") {
          setBalls((prev) => {
            const scalePx = 18;
            let b1: Collision2DBall = {
              ...prev[0],
              x: prev[0].x + prev[0].vx * scalePx * dt,
              y: prev[0].y + prev[0].vy * scalePx * dt,
            };
            let b2: Collision2DBall = {
              ...prev[1],
              x: prev[1].x + prev[1].vx * scalePx * dt,
              y: prev[1].y + prev[1].vy * scalePx * dt,
            };
            // 容器边界弹性反弹，避免飞出画布
            const bounce = (b: Collision2DBall): Collision2DBall => {
              let { x, y, vx, vy } = b;
              if (x < b.radius + 12) {
                x = b.radius + 12;
                vx = Math.abs(vx);
              } else if (x > 528 - b.radius) {
                x = 528 - b.radius;
                vx = -Math.abs(vx);
              }
              if (y < b.radius + 12) {
                y = b.radius + 12;
                vy = Math.abs(vy);
              } else if (y > 248 - b.radius) {
                y = 248 - b.radius;
                vy = -Math.abs(vy);
              }
              return { ...b, x, y, vx, vy };
            };
            b1 = bounce(b1);
            b2 = bounce(b2);
            const res = resolveCollision2D(b1, b2, collE);
            if (res.collided) {
              setHasCollided(true);
            }
            return [res.ball1, res.ball2];
          });
        } else if (activeTab === "orbit") {
          setOrbitState((prev) => {
            let cur = prev;
            const sub = 4;
            for (let i = 0; i < sub; i += 1) {
              cur = stepOrbitRK4(cur, (dt * 2.4) / sub, orbitMassRatio);
            }
            setOrbitTrail((tr) => [...tr.slice(-220), { x: cur.x, y: cur.y }]);
            sectorBufRef.current.push({ x: cur.x, y: cur.y });
            sectorTimerRef.current += dt;
            if (sectorTimerRef.current >= 0.45) {
              const finished = sectorBufRef.current.slice();
              setKeplerSectors((secs) => [...secs.slice(-5), finished]);
              sectorBufRef.current = [{ x: cur.x, y: cur.y }];
              sectorTimerRef.current = 0;
            }
            return cur;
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
  }, [playing, speed, activeTab, springK, springM, springDamping, collE, orbitMassRatio, reducedMotion]);

  /* ---------------- 派生计算 ---------------- */
  const springParams = useMemo(
    () => ({
      kNm: springK,
      massKg: springM,
      damping: springDamping,
      gravity: springG,
      initialDispM: springX0,
    }),
    [springK, springM, springDamping, springG, springX0],
  );
  const springMetrics = useMemo(
    () => computeSpringMetrics(springState, springParams),
    [springState, springParams],
  );
  const springWaveforms = useMemo(
    () => generateSpringWaveforms(springParams, 4, 120),
    [springParams],
  );

  const collAnalytic1D = useMemo(
    () => solveCollision1D({ m1: collM1, m2: collM2, v1: collV1x, v2: collV2x, restitution: collE }),
    [collM1, collM2, collV1x, collV2x, collE],
  );

  const orbitDiag = useMemo(
    () => computeOrbitDiagnostics(orbitState, orbitMassRatio),
    [orbitState, orbitMassRatio],
  );

  const buoyancyDepthM = (submergedPct / 100) * 0.45;
  const buoyancyRes = useMemo(
    () =>
      solveBuoyancy({
        objectDensityKgM3: objDensity,
        fluidDensityKgM3: fluidDensity,
        objectVolumeL: objVolL,
        submergedFraction: submergedPct / 100,
        depthM: buoyancyDepthM,
        gravity: buoyancyG,
      }),
    [objDensity, fluidDensity, objVolL, submergedPct, buoyancyDepthM, buoyancyG],
  );

  if (activeTab === "spring") {
    const eqY = 128;
    const bobY = Math.min(235, Math.max(58, eqY + springState.xM * 115));
    const coils = 10;
    const springPath = (() => {
      const topY = 24;
      const len = Math.max(24, bobY - 18 - topY);
      const pts = [`M 110 ${topY}`, `L 110 ${topY + 8}`];
      const seg = (len - 16) / coils;
      for (let i = 0; i < coils; i += 1) {
        const y1 = topY + 8 + (i + 0.25) * seg;
        const y2 = topY + 8 + (i + 0.75) * seg;
        pts.push(`L ${i % 2 === 0 ? 124 : 96} ${y1.toFixed(1)}`);
        pts.push(`L ${i % 2 === 0 ? 96 : 124} ${y2.toFixed(1)}`);
      }
      pts.push(`L 110 ${(bobY - 18).toFixed(1)}`);
      return pts.join(" ");
    })();

    const maxX = Math.max(0.2, Math.abs(springX0) * 1.15);
    const maxV = Math.max(0.5, maxX * springMetrics.naturalOmega);
    const maxA = Math.max(1, maxX * springMetrics.naturalOmega * springMetrics.naturalOmega);
    const buildWave = (selector: (p: { x: number; v: number; a: number }) => number, maxVal: number) =>
      springWaveforms
        .map((pt, idx) => {
          const px = 28 + (idx / (springWaveforms.length - 1)) * 280;
          const py = 92 - Math.max(-1, Math.min(1, selector(pt) / maxVal)) * 68;
          return `${idx === 0 ? "M" : "L"} ${px.toFixed(1)} ${py.toFixed(1)}`;
        })
        .join(" ");

    const maxE = Math.max(1, springMetrics.totalEnergyJ * 1.1);

    return (
      <SubjectToolWorkspaceLayout
        testId="mechanics-spring-view"
        stage={
          <>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[5fr_7fr]">
              {/* 左侧：弹簧振子与平衡标尺 + 矢量 */}
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 260 270"
                  role="img"
                  aria-label="胡克定律与弹簧振子简谐运动画布"
                  data-testid="mechanics-spring-svg"
                  className="mx-auto block h-auto max-h-[270px] w-full select-none"
                >
                  <line x1="56" y1="24" x2="164" y2="24" stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" strokeLinecap="round" />
                  {/* 标尺刻度与静平衡位置 O */}
                  <line x1="184" y1="32" x2="184" y2="244" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.5" />
                  <line x1="60" y1={eqY} x2="196" y2={eqY} stroke="var(--ll-green, #2f7d4d)" strokeWidth="1.4" strokeDasharray="5 4" />
                  <text x="200" y={eqY + 4} fontSize="10.5" fontWeight="700" fill="var(--ll-green, #2f7d4d)" style={LABEL_HALO}>
                    平衡 O
                  </text>
                  <path d={springPath} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.4" strokeLinejoin="round" />
                  <rect x="88" y={bobY - 18} width="44" height="36" rx="4" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2.2" />
                  <text x="110" y={bobY + 4} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                    {fmt(springM, 1)}kg
                  </text>
                  {/* 弹力向上矢量 & 重力向下矢量 */}
                  <line x1="72" y1={bobY} x2="72" y2={Math.max(30, bobY - Math.min(60, springMetrics.springForceN * 1.4))} stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.4" />
                  <text x="64" y={Math.max(38, bobY - 34)} textAnchor="end" fontSize="10.5" fontWeight="700" fill="var(--ll-green, #2f7d4d)" style={LABEL_HALO}>
                    F弹
                  </text>
                  <line x1="148" y1={bobY} x2="148" y2={Math.min(258, bobY + Math.min(60, springMetrics.gravityN * 1.4))} stroke="var(--ll-red, #c94a3c)" strokeWidth="2.4" />
                  <text x="154" y={Math.min(254, bobY + 36)} textAnchor="start" fontSize="10.5" fontWeight="700" fill="var(--ll-red, #c94a3c)" style={LABEL_HALO}>
                    G
                  </text>
                  <text x="130" y="262" textAnchor="middle" fontSize="10.5" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)" style={LABEL_HALO}>
                    x={fmt(springState.xM, 2)}m · Δl₀={fmt(springMetrics.equilibriumExtM, 2)}m
                  </text>
                </svg>
              </div>

              {/* 右侧：x-t / v-t / a-t 简谐波形 + 能量柱 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr]">
                <Paper stock="paper" rules="none" seed="spr-wave" className="space-y-2 p-3">
                  <div className="flex items-center justify-between text-xs font-bold text-ink">
                    <span>简谐波形（x-t / v-t / a-t）</span>
                    <Badge variant="outline" className="font-mono text-xs">
                      T = {fmt(springMetrics.periodSec, 2)} s
                    </Badge>
                  </div>
                  <svg viewBox="0 0 326 184" className="block h-auto w-full select-none">
                    <line x1="28" y1="92" x2="308" y2="92" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1.2" />
                    <line x1="28" y1="16" x2="28" y2="168" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1.2" />
                    <path d={buildWave((p) => p.x, maxX)} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.2" />
                    <path d={buildWave((p) => p.v, maxV)} fill="none" stroke="var(--ll-green, #2f7d4d)" strokeWidth="1.8" strokeDasharray="5 3" />
                    <path d={buildWave((p) => p.a, maxA)} fill="none" stroke="var(--ll-marker, #d96b38)" strokeWidth="1.6" strokeDasharray="2 3" />
                  </svg>
                  <div className="flex flex-wrap gap-3 text-xs text-ink-muted">
                    <span className="font-medium text-ink-you">— 位移 x(t)</span>
                    <span className="font-medium text-green">-- 速度 v(t)</span>
                    <span className="font-medium text-marker">··· 加速度 a(t)</span>
                  </div>
                </Paper>

                <Paper stock="paper" rules="none" seed="spr-energy" className="flex flex-col justify-between p-3">
                  <div className="text-xs font-bold text-ink">能量柱 (J)</div>
                  <div className="my-2 flex h-36 items-end justify-around gap-1.5 border-b border-line-soft pb-1">
                    {[
                      { label: "动能", val: springMetrics.kineticJ, color: "bg-ink-you" },
                      { label: "弹性", val: springMetrics.elasticPotentialJ, color: "bg-marker" },
                      { label: "重力", val: springMetrics.gravitationalPotentialJ, color: "bg-green" },
                    ].map((b) => (
                      <div key={b.label} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                        <span className="font-mono text-xs tabular-nums">{fmt(b.val, 1)}</span>
                        <div className="flex h-24 w-full items-end rounded-sm bg-paper-shade/50 px-0.5">
                          <div className={`w-full rounded-t-sm ${b.color}`} style={{ height: `${Math.min(100, Math.max(4, (b.val / maxE) * 100))}%` }} />
                        </div>
                        <span className="text-xs text-ink-muted">{b.label}</span>
                      </div>
                    ))}
                  </div>
                  <div className="font-mono text-xs text-ink-muted tabular-nums">
                    总能：{fmt(springMetrics.totalEnergyJ, 2)} J
                  </div>
                </Paper>
              </div>
            </div>
          </>
        }
        controls={
          <>
            <Paper stock="paper" rules="none" seed="spr-ctrl-l" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">胡克定律与振子参数（F = -kx）</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>劲度系数 k</span>
                  <span className="font-mono font-bold tabular-nums">{springK} N/m</span>
                </div>
                <input type="range" min={10} max={120} step={2} disabled={isReadonly} value={springK} aria-label="调节劲度系数" onChange={(e) => setSpringK(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>振子质量 m</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(springM, 1)} kg</span>
                </div>
                <input type="range" min={0.2} max={6} step={0.1} disabled={isReadonly} value={springM} aria-label="调节振子质量" onChange={(e) => setSpringM(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>初始拉伸位移 x₀</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(springX0, 2)} m</span>
                </div>
                <input
                  type="range"
                  min={-0.5}
                  max={0.5}
                  step={0.05}
                  disabled={isReadonly}
                  value={springX0}
                  aria-label="调节初始拉伸位移"
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSpringX0(next);
                    setSpringState({ xM: next, vMs: 0, aMs2: (-springK * next) / springM, timeSec: 0 });
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>

            <Paper stock="paper" rules="none" seed="spr-ctrl-r" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">阻尼与重力场环境</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>阻尼系数 c</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(springDamping, 2)} N·s/m</span>
                </div>
                <input type="range" min={0} max={2} step={0.05} disabled={isReadonly} value={springDamping} aria-label="调节弹簧阻尼系数" onChange={(e) => setSpringDamping(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="flex flex-wrap gap-1.5 border-t border-line-soft pt-2">
                {GRAVITY_PRESETS.map((p) => (
                  <Button key={p.id} type="button" size="sm" disabled={isReadonly} variant={Math.abs(springG - p.g) < 0.05 ? "secondary" : "outline"} onClick={() => setSpringG(p.g)} className="h-6 px-2 text-xs">
                    {p.labelZh}
                  </Button>
                ))}
              </div>
              <div className="space-y-1 border-t border-line-soft pt-2 text-xs text-ink-muted tabular-nums">
                <div className="flex justify-between"><span>理论周期 T = 2π√(m/k)</span><span className="font-mono text-ink">{fmt(springMetrics.periodSec, 3)} s</span></div>
                <div className="flex justify-between"><span>静平衡伸长量 Δl₀ = mg/k</span><span className="font-mono text-ink">{fmt(springMetrics.equilibriumExtM, 3)} m</span></div>
                <div className="flex justify-between"><span>瞬时回复合力 F合</span><span className="font-mono text-marker">{fmt(springMetrics.netForceN, 2)} N</span></div>
              </div>
            </Paper>
          </>
        }
      />
    );
  }

  if (activeTab === "collision") {
    const pTotalX = balls[0].mass * balls[0].vx + balls[1].mass * balls[1].vx;
    const pTotalY = balls[0].mass * balls[0].vy + balls[1].mass * balls[1].vy;
    const keNow =
      0.5 * balls[0].mass * (balls[0].vx ** 2 + balls[0].vy ** 2) +
      0.5 * balls[1].mass * (balls[1].vx ** 2 + balls[1].vy ** 2);

    return (
      <SubjectToolWorkspaceLayout
        testId="mechanics-collision-view"
        stage={
          <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 540 260"
                role="img"
                aria-label="1D/2D 碰撞与动量守恒仿真画布"
                data-testid="mechanics-collision-svg"
                className="mx-auto block h-auto max-h-[280px] w-full select-none"
              >
                <rect x="12" y="12" width="516" height="236" rx="4" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1.5" />
                <line x1="12" y1="130" x2="528" y2="130" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1" strokeDasharray="5 4" />

                {balls.map((b, idx) => {
                  const color = idx === 0 ? "var(--ll-ink-you, #2b5b84)" : "var(--ll-marker, #d96b38)";
                  return (
                    <g key={`ball-${idx}`}>
                      <circle cx={b.x} cy={b.y} r={b.radius} fill={color} fillOpacity="0.22" stroke={color} strokeWidth="2.4" />
                      {/* 速度矢量 */}
                      <line x1={b.x} y1={b.y} x2={b.x + b.vx * 11} y2={b.y + b.vy * 11} stroke={color} strokeWidth="2.5" strokeLinecap="round" />
                      <text x={b.x} y={b.y + 4} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)" style={LABEL_HALO}>
                        m{idx + 1}={fmt(b.mass, 1)}
                      </text>
                      <text x={b.x} y={b.y - b.radius - 6} textAnchor="middle" fontSize="10" fontFamily="var(--font-mono)" fontWeight="700" fill={color} style={LABEL_HALO}>
                        v=({fmt(b.vx, 1)},{fmt(b.vy, 1)})
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Paper stock="paper" rules="none" seed="col-s1" className="p-2.5">
                <div className="text-xs text-ink-muted">总动量 p总 (kg·m/s)</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">
                  ({fmt(pTotalX, 2)}, {fmt(pTotalY, 2)})
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="col-s2" className="p-2.5">
                <div className="text-xs text-ink-muted">1D 理论碰后速度</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {fmt(collAnalytic1D.v1After, 2)} / {fmt(collAnalytic1D.v2After, 2)} m/s
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="col-s3" className="p-2.5">
                <div className="text-xs text-ink-muted">当前总动能 Eₖ</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(keNow, 2)} J</div>
              </Paper>
              <Paper stock="paper" rules="none" seed="col-s4" className="p-2.5">
                <div className="text-xs text-ink-muted">碰撞动能损失 ΔEₖ</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">
                  {fmt(collAnalytic1D.keLossJ, 2)} J ({fmt(collAnalytic1D.keLossPct, 1)}%)
                </div>
              </Paper>
            </div>
          </>
        }
        controls={
          <>
            <Paper stock="paper" rules="none" seed="col-ctrl-l" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">维度与恢复系数 e（{hasCollided ? "已碰撞" : "待碰撞"}）</span>
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant={collMode === "1d" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setCollMode("1d")} className="h-6 px-2 text-xs">1D 对心</Button>
                  <Button type="button" size="sm" variant={collMode === "2d" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setCollMode("2d")} className="h-6 px-2 text-xs">2D 斜碰</Button>
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>恢复系数 e（1 弹性 · 0 完全非弹性）</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(collE, 2)}</span>
                </div>
                <input type="range" min={0} max={1} step={0.05} disabled={isReadonly} value={collE} aria-label="调节碰撞恢复系数" onChange={(e) => setCollE(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {[
                    { label: "完全弹性 e=1", val: 1 },
                    { label: "非弹性 e=0.5", val: 0.5 },
                    { label: "完全非弹性 e=0", val: 0 },
                  ].map((p) => (
                    <Button key={p.label} type="button" size="sm" variant={Math.abs(collE - p.val) < 0.02 ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setCollE(p.val)} className="h-6 px-2 text-xs">
                      {p.label}
                    </Button>
                  ))}
                </div>
              </div>
              {collMode === "2d" ? (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>瞄准偏心距 Δy</span>
                    <span className="font-mono font-bold tabular-nums">{collImpactY} px</span>
                  </div>
                  <input type="range" min={0} max={36} step={2} disabled={isReadonly} value={collImpactY} aria-label="调节二维斜碰偏心距" onChange={(e) => setCollImpactY(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
              ) : null}
            </Paper>

            <Paper stock="paper" rules="none" seed="col-ctrl-r" className="space-y-2.5 p-3.5">
              <div className="text-xs font-bold text-ink">两球质量与初速度配置</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>m₁</span><span className="font-mono font-bold">{fmt(collM1, 1)} kg</span></div>
                  <input type="range" min={0.5} max={8} step={0.5} disabled={isReadonly} value={collM1} aria-label="调节球1质量" onChange={(e) => setCollM1(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>m₂</span><span className="font-mono font-bold">{fmt(collM2, 1)} kg</span></div>
                  <input type="range" min={0.5} max={8} step={0.5} disabled={isReadonly} value={collM2} aria-label="调节球2质量" onChange={(e) => setCollM2(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>v₁</span><span className="font-mono font-bold">{fmt(collV1x, 1)} m/s</span></div>
                  <input type="range" min={-8} max={10} step={0.5} disabled={isReadonly} value={collV1x} aria-label="调节球1初速度" onChange={(e) => setCollV1x(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>v₂</span><span className="font-mono font-bold">{fmt(collV2x, 1)} m/s</span></div>
                  <input type="range" min={-10} max={8} step={0.5} disabled={isReadonly} value={collV2x} aria-label="调节球2初速度" onChange={(e) => setCollV2x(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
              </div>
            </Paper>
          </>
        }
      />
    );
  }

  if (activeTab === "orbit") {
    const cx = 270;
    const cy = 140;
    const sx = cx + orbitState.x;
    const sy = cy - orbitState.y;
    const gravLen = Math.min(48, Math.max(12, orbitDiag.gravityAccel * 24));
    const ux = -orbitState.x / orbitDiag.radius;
    const uy = orbitState.y / orbitDiag.radius;
    const trailD = orbitTrail
      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${(cx + p.x).toFixed(1)} ${(cy - p.y).toFixed(1)}`)
      .join(" ");

    return (
      <SubjectToolWorkspaceLayout
        testId="mechanics-orbit-view"
        stage={
          <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 540 280"
                role="img"
                aria-label="万有引力与天体轨道开普勒面积定律画布"
                data-testid="mechanics-orbit-svg"
                className="mx-auto block h-auto max-h-[290px] w-full select-none"
              >
                {/* 开普勒等时间扫掠面积扇形 */}
                {keplerSectors.map((pts, idx) => {
                  if (pts.length < 2) return null;
                  const poly = [
                    `${cx},${cy}`,
                    ...pts.map((p) => `${(cx + p.x).toFixed(1)},${(cy - p.y).toFixed(1)}`),
                  ].join(" ");
                  return (
                    <polygon
                      key={`sec-${idx}`}
                      points={poly}
                      fill={idx % 2 === 0 ? "var(--ll-ink-you, #2b5b84)" : "var(--ll-green, #2f7d4d)"}
                      fillOpacity="0.14"
                    />
                  );
                })}

                {/* 轨道轨迹 */}
                <path d={trailD} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2" strokeDasharray="4 3" />

                {/* 中心天体 */}
                <circle cx={cx} cy={cy} r={14 + orbitMassRatio * 4} fill="var(--ll-marker, #d96b38)" fillOpacity="0.88" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.8" />
                <text x={cx} y={cy + 30} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--ll-ink, #1e1b18)" style={LABEL_HALO}>
                  中心天体 {fmt(orbitMassRatio, 1)}M
                </text>

                {/* 万有引力矢量 & 速度矢量 */}
                <line x1={sx} y1={sy} x2={sx + ux * gravLen} y2={sy + uy * gravLen} stroke="var(--ll-red, #c94a3c)" strokeWidth="2.2" />
                <line x1={sx} y1={sy} x2={sx + orbitState.vx * 2.2} y2={sy - orbitState.vy * 2.2} stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.2" />
                <circle cx={sx} cy={sy} r="6.5" fill="var(--ll-ink-you, #2b5b84)" stroke="var(--ll-paper, #f8f7f4)" strokeWidth="1.5" />
              </svg>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Paper stock="paper" rules="none" seed="orb-1" className="p-2.5">
                <div className="text-xs text-ink-muted">轨道类型 / 偏心率 e</div>
                <div className="mt-0.5 text-sm font-bold text-ink-you">
                  {orbitDiag.orbitClassZh} ({fmt(orbitDiag.eccentricity, 2)})
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="orb-2" className="p-2.5">
                <div className="text-xs text-ink-muted">实时距离 r / 速率 v</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {fmt(orbitDiag.radius, 1)} · {fmt(orbitDiag.speed, 2)}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="orb-3" className="p-2.5">
                <div className="text-xs text-ink-muted">比角动量 L = r×v</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">
                  {fmt(orbitDiag.angularMomentum, 1)}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="orb-4" className="p-2.5">
                <div className="text-xs text-ink-muted">比机械能 ε</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">
                  {fmt(orbitDiag.specificEnergy, 1)}
                </div>
              </Paper>
            </div>
          </>
        }
        controls={
          <>
            <Paper stock="paper" rules="none" seed="orb-ctrl-l" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">天体质量与初始轨道参数（RK4 积分）</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>中心天体质量 M</span><span className="font-mono font-bold">{fmt(orbitMassRatio, 1)} M₀</span></div>
                <input type="range" min={0.4} max={2.5} step={0.1} disabled={isReadonly} value={orbitMassRatio} aria-label="调节中心天体质量" onChange={(e) => setOrbitMassRatio(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>初始轨道半径 r₀</span><span className="font-mono font-bold">{orbitR0}</span></div>
                <input type="range" min={50} max={130} step={2} disabled={isReadonly} value={orbitR0} aria-label="调节初始轨道半径" onChange={(e) => setOrbitR0(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>卫星初速度 v₀</span><span className="font-mono font-bold">{fmt(orbitV0, 1)}</span></div>
                <input type="range" min={4} max={26} step={0.2} disabled={isReadonly} value={orbitV0} aria-label="调节卫星初速度" onChange={(e) => setOrbitV0(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
            </Paper>

            <Paper stock="paper" rules="none" seed="orb-ctrl-r" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">经典轨道预设与实时变轨点火</div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isReadonly}
                  onClick={() => {
                    const vc = Number(computeCircularSpeed(orbitMassRatio, orbitR0).toFixed(1));
                    setOrbitV0(vc);
                    setOrbitState({ x: orbitR0, y: 0, vx: 0, vy: vc, timeSec: 0 });
                    setOrbitTrail([{ x: orbitR0, y: 0 }]);
                    setKeplerSectors([]);
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  标准圆轨道
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isReadonly}
                  onClick={() => {
                    const ve = Number((computeCircularSpeed(orbitMassRatio, orbitR0) * 1.22).toFixed(1));
                    setOrbitV0(ve);
                    setOrbitState({ x: orbitR0, y: 0, vx: 0, vy: ve, timeSec: 0 });
                    setOrbitTrail([{ x: orbitR0, y: 0 }]);
                    setKeplerSectors([]);
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  椭圆轨道
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isReadonly}
                  onClick={() => {
                    const vesc = Number((computeEscapeSpeed(orbitMassRatio, orbitR0) * 1.05).toFixed(1));
                    setOrbitV0(vesc);
                    setOrbitState({ x: orbitR0, y: 0, vx: 0, vy: vesc, timeSec: 0 });
                    setOrbitTrail([{ x: orbitR0, y: 0 }]);
                    setKeplerSectors([]);
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  逃逸轨道
                </Button>
              </div>
              <div className="border-t border-line-soft pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={isReadonly}
                  onClick={() =>
                    setOrbitState((prev) => ({
                      ...prev,
                      vx: prev.vx * 1.1,
                      vy: prev.vy * 1.1,
                    }))
                  }
                  className="h-7 gap-1.5 px-2.5 text-xs"
                >
                  <Rocket className="size-3.5" />
                  <span>切向变轨加速 (+10% Δv)</span>
                </Button>
              </div>
              <p className="text-xs text-ink-muted">
                绿色扇形为开普勒第二定律等时间扫掠面积；红箭头为万有引力，绿箭头为切向速度。
              </p>
            </Paper>
          </>
        }
      />
    );
  }

  // Tab 7: 浮力与流体压强
  const baseWaterY = 148;
  const waterY = baseWaterY - Math.min(28, buoyancyRes.waterRiseCm * 3.2);
  const blockH = 54;
  const blockTopY = waterY - blockH * (1 - submergedPct / 100);

  return (
    <SubjectToolWorkspaceLayout
      testId="mechanics-buoyancy-view"
      stage={
        <>
          <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
            <svg
              viewBox="0 0 540 280"
              role="img"
              aria-label="浮力阿基米德原理与流体压强仿真画布"
              data-testid="mechanics-buoyancy-svg"
              className="mx-auto block h-auto max-h-[290px] w-full select-none"
            >
              {/* 容器水槽 */}
              <rect x="135" y={waterY} width="270" height={252 - waterY} fill="var(--ll-ink-you, #2b5b84)" fillOpacity="0.22" />
              <line x1="135" y1={waterY} x2="405" y2={waterY} stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.2" />
              <path d="M 135 88 L 135 252 L 405 252 L 405 88" fill="none" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2.5" />

              {/* 初始液面参考虚线 */}
              <line x1="135" y1={baseWaterY} x2="405" y2={baseWaterY} stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" strokeDasharray="5 4" />
              <text x="412" y={waterY + 4} fontSize="10.5" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)" style={LABEL_HALO}>
                液面 +{fmt(buoyancyRes.waterRiseCm, 1)}cm
              </text>

              {/* 弹簧测力计挂钩与读数 */}
              <rect x="242" y="10" width="56" height="34" rx="4" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.8" />
              <text x="270" y="25" textAnchor="middle" fontSize="9.5" fill="var(--ll-ink-muted, #463f38)">测力计视重</text>
              <text x="270" y="39" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-marker, #d96b38)">
                {fmt(buoyancyRes.apparentWeightN, 1)}N
              </text>
              <line x1="270" y1="44" x2="270" y2={blockTopY} stroke="var(--ll-ink-muted, #463f38)" strokeWidth="2" />

              {/* 物块 */}
              <rect x="234" y={blockTopY} width="72" height={blockH} rx="3" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2.2" />
              <text x="270" y={blockTopY + 30} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                {objDensity} kg/m³
              </text>

              {/* 重力 G 向下 & 浮力 F浮 向上 */}
              <line x1="220" y1={blockTopY + 27} x2="220" y2={Math.min(246, blockTopY + 27 + Math.min(60, buoyancyRes.weightN * 0.7))} stroke="var(--ll-red, #c94a3c)" strokeWidth="2.6" />
              <text x="212" y={blockTopY + 46} textAnchor="end" fontSize="10.5" fontWeight="700" fill="var(--ll-red, #c94a3c)" style={LABEL_HALO}>
                G={fmt(buoyancyRes.weightN, 1)}N
              </text>
              <line x1="320" y1={blockTopY + 27} x2="320" y2={Math.max(46, blockTopY + 27 - Math.min(60, buoyancyRes.buoyancyN * 0.7))} stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.6" />
              <text x="328" y={blockTopY + 14} textAnchor="start" fontSize="10.5" fontWeight="700" fill="var(--ll-green, #2f7d4d)" style={LABEL_HALO}>
                F浮={fmt(buoyancyRes.buoyancyN, 1)}N
              </text>
            </svg>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Paper stock="paper" rules="none" seed="buoy-1" className="p-2.5">
              <div className="text-xs text-ink-muted">自然沉浮判定</div>
              <div data-testid="buoyancy-natural-state" className="mt-0.5 text-sm font-bold text-ink-you">
                {buoyancyRes.naturalStateZh}
              </div>
            </Paper>
            <Paper stock="paper" rules="none" seed="buoy-2" className="p-2.5">
              <div className="text-xs text-ink-muted">阿基米德浮力 F浮</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(buoyancyRes.buoyancyN, 2)} N</div>
            </Paper>
            <Paper stock="paper" rules="none" seed="buoy-3" className="p-2.5">
              <div className="text-xs text-ink-muted">排开液体体积 V排</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(buoyancyRes.displacedVolumeL, 2)} L</div>
            </Paper>
            <Paper stock="paper" rules="none" seed="buoy-4" className="p-2.5">
              <div className="text-xs text-ink-muted">底面静水表压 ρgh</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">{fmt(buoyancyRes.gaugePressureKpa, 2)} kPa</div>
            </Paper>
          </div>
        </>
      }
      controls={
        <>
          <Paper stock="paper" rules="none" seed="buoy-ctrl-l" className="space-y-3 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-ink">物体材质与浸入深度</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={isReadonly}
                onClick={() => setSubmergedPct(Math.round(buoyancyRes.equilibriumSubmergedFraction * 100))}
                className="h-6 px-2 text-xs"
              >
                自由释放平衡
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {MATERIAL_DENSITY_PRESETS.map((m) => (
                <Button key={m.id} type="button" size="sm" disabled={isReadonly} variant={objDensity === m.densityKgM3 ? "secondary" : "outline"} onClick={() => setObjDensity(m.densityKgM3)} className="h-6 px-2 text-xs">
                  {m.labelZh}
                </Button>
              ))}
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs"><span>物体密度 ρ物</span><span className="font-mono font-bold">{objDensity} kg/m³</span></div>
              <input type="range" min={200} max={9000} step={50} disabled={isReadonly} value={objDensity} aria-label="调节物体密度" onChange={(e) => setObjDensity(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs"><span>浸入体积比例</span><span className="font-mono font-bold">{submergedPct}%</span></div>
              <input type="range" min={0} max={100} step={2} disabled={isReadonly} value={submergedPct} aria-label="调节物体浸入深度比例" onChange={(e) => setSubmergedPct(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
            </div>
          </Paper>

          <Paper stock="paper" rules="none" seed="buoy-ctrl-r" className="space-y-3 p-3.5">
            <div className="text-xs font-bold text-ink">液体密度、体积与重力场</div>
            <div className="flex flex-wrap gap-1">
              {FLUID_DENSITY_PRESETS.map((f) => (
                <Button key={f.id} type="button" size="sm" disabled={isReadonly} variant={fluidDensity === f.densityKgM3 ? "secondary" : "outline"} onClick={() => setFluidDensity(f.densityKgM3)} className="h-6 px-2 text-xs">
                  {f.labelZh}
                </Button>
              ))}
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs"><span>液体密度 ρ液</span><span className="font-mono font-bold">{fluidDensity} kg/m³</span></div>
              <input type="range" min={600} max={14000} step={100} disabled={isReadonly} value={fluidDensity} aria-label="调节液体密度" onChange={(e) => setFluidDensity(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs"><span>物体体积 V</span><span className="font-mono font-bold">{fmt(objVolL, 1)} L</span></div>
              <input type="range" min={1} max={10} step={0.5} disabled={isReadonly} value={objVolL} aria-label="调节物体体积" onChange={(e) => setObjVolL(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
            </div>
            <div className="flex flex-wrap gap-1 border-t border-line-soft pt-2">
              {GRAVITY_PRESETS.map((p) => (
                <Button key={p.id} type="button" size="sm" disabled={isReadonly} variant={Math.abs(buoyancyG - p.g) < 0.05 ? "secondary" : "outline"} onClick={() => setBuoyancyG(p.g)} className="h-6 px-2 text-xs">
                  {p.labelZh}
                </Button>
              ))}
            </div>
          </Paper>
        </>
      }
    />
  );
}
