import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  PRISM_GLASS_PRESETS,
  sampleStringWave,
  solveDopplerEffect,
  solveDoubleSlitInterference,
  solveMirrorImaging,
  solvePrismDispersion,
  type MirrorType,
  type StringEndBoundary,
  type StringWaveMode,
} from "./optics-engine";

export type ExtendedOpticsTabId = "mirror" | "dispersion" | "wave";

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

export interface OpticsExtendedTabsProps {
  activeTab: ExtendedOpticsTabId;
  isReadonly: boolean;
}

export function OpticsExtendedTabs({ activeTab, isReadonly }: OpticsExtendedTabsProps) {
  /* ---------------- Tab 3：平面镜与球面镜 ---------------- */
  const [mirrorType, setMirrorType] = useState<MirrorType>("concave");
  const [mirrorU, setMirrorU] = useState(28);
  const [mirrorR, setMirrorR] = useState(24);
  const [mirrorH, setMirrorH] = useState(4.5);

  /* ---------------- Tab 4：三棱镜色散与杨氏双缝干涉 ---------------- */
  const [dispSubMode, setDispSubMode] = useState<"prism" | "double-slit">("prism");
  const [prismApex, setPrismApex] = useState(60);
  const [prismInc, setPrismInc] = useState(50);
  const [prismGlass, setPrismGlass] = useState<"crown" | "flint">("flint");

  const [slitLambda, setSlitLambda] = useState(550);
  const [slitD, setSlitD] = useState(0.5);
  const [slitL, setSlitL] = useState(1.5);

  /* ---------------- Tab 5：机械波、驻波与多普勒效应 ---------------- */
  const [waveSubMode, setWaveSubMode] = useState<"string" | "doppler">("string");
  const [wavePlaying, setWavePlaying] = useState(true);
  const [waveTimeSec, setWaveTimeSec] = useState(0);
  const [stringMode, setStringMode] = useState<StringWaveMode>("continuous");
  const [stringBoundary, setStringBoundary] = useState<StringEndBoundary>("fixed");
  const [stringAmp, setStringAmp] = useState(0.8);
  const [stringFreq, setStringFreq] = useState(1.5);
  const [stringSpeed, setStringSpeed] = useState(3.0);
  const [stringDamp, setStringDamp] = useState(0.05);

  const [dopplerVs, setDopplerVs] = useState(120);
  const [dopplerV, setDopplerV] = useState(340);
  const [dopplerF0, setDopplerF0] = useState(440);

  const lastRafRef = useRef<number | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (activeTab !== "wave" || !wavePlaying || reducedMotion || prefersReducedMotion()) {
      lastRafRef.current = null;
      return;
    }
    if (typeof window === "undefined") return;

    let rafId = 0;
    const loop = (now: number) => {
      if (lastRafRef.current !== null) {
        const dt = Math.min(0.04, Math.max(0, (now - lastRafRef.current) / 1000));
        setWaveTimeSec((t) => t + dt);
      }
      lastRafRef.current = now;
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastRafRef.current = null;
    };
  }, [activeTab, reducedMotion, wavePlaying]);

  const mirrorRes = useMemo(
    () =>
      solveMirrorImaging({
        mirrorType,
        objectDistanceCm: mirrorU,
        curvatureRadiusCm: mirrorR,
        objectHeightCm: mirrorH,
      }),
    [mirrorType, mirrorU, mirrorR, mirrorH],
  );

  const prismRays = useMemo(
    () =>
      solvePrismDispersion({
        apexAngleDeg: prismApex,
        incidentAngleDeg: prismInc,
        glassId: prismGlass,
      }),
    [prismApex, prismInc, prismGlass],
  );

  const doubleSlitRes = useMemo(
    () =>
      solveDoubleSlitInterference({
        wavelengthNm: slitLambda,
        slitSeparationMm: slitD,
        screenDistanceM: slitL,
      }),
    [slitLambda, slitD, slitL],
  );

  const stringFrame = useMemo(
    () =>
      sampleStringWave(
        {
          waveMode: stringMode,
          boundary: stringBoundary,
          amplitude: stringAmp,
          frequencyHz: stringFreq,
          waveSpeed: stringSpeed,
          damping: stringDamp,
          stringLengthM: 4,
        },
        waveTimeSec,
      ),
    [stringMode, stringBoundary, stringAmp, stringFreq, stringSpeed, stringDamp, waveTimeSec],
  );

  const dopplerRes = useMemo(
    () =>
      solveDopplerEffect({
        sourceSpeedMs: dopplerVs,
        waveSpeedMs: dopplerV,
        sourceFreqHz: dopplerF0,
      }),
    [dopplerVs, dopplerV, dopplerF0],
  );

  /* ================= Tab 3：平面镜与球面镜 ================= */
  if (activeTab === "mirror") {
    const W = 560;
    const H = 290;
    const MX = 310;
    const MY = 150;
    const pxPerCm = 6.0;
    const objX = MX - mirrorU * pxPerCm;
    const objTopY = MY - mirrorH * (pxPerCm * 1.4);
    const fMag = mirrorR / 2;
    const fX = mirrorType === "concave" ? MX - fMag * pxPerCm : MX + fMag * pxPerCm;
    const cX = mirrorType === "concave" ? MX - mirrorR * pxPerCm : MX + mirrorR * pxPerCm;

    const hasImg = !mirrorRes.noImage && mirrorRes.imageDistanceCm !== null && mirrorRes.imageHeightCm !== null;
    // 镜前实像在左侧 (MX - v*px)，镜后虚像在右侧 (MX + |v|*px = MX - v*px)
    const rawImgX = hasImg ? MX - mirrorRes.imageDistanceCm! * pxPerCm : MX - 160;
    const rawImgTopY = hasImg ? MY - mirrorRes.imageHeightCm! * (pxPerCm * 1.4) : MY;
    const imgX = Math.min(W - 22, Math.max(22, rawImgX));
    const imgTopY = Math.min(H - 22, Math.max(22, rawImgTopY));

    // 光线 1（平行主光轴入射至镜面 -> 凹面镜过F反射 / 凸面镜反向延长过F / 平面镜原路返回）
    const ray1HitY = objTopY;
    const ray1RefEndX = 16;
    let ray1RefEndY = ray1HitY;
    if (mirrorType === "concave") {
      const slope = (MY - ray1HitY) / Math.max(1, fX - MX);
      ray1RefEndY = ray1HitY + slope * (ray1RefEndX - MX);
    } else if (mirrorType === "convex") {
      const slope = (ray1HitY - MY) / Math.max(1, MX - fX);
      ray1RefEndY = ray1HitY + slope * (ray1RefEndX - MX);
    }

    // 光线 2（射向顶点 O=(MX, MY) 对称反射）
    const slopeVertex = (MY - objTopY) / Math.max(1, MX - objX);
    const ray2RefEndX = 16;
    const ray2RefEndY = MY + slopeVertex * (MX - ray2RefEndX);

    return (
      <SubjectToolWorkspaceLayout
        testId="optics-mirror-view"
        stage={
          <>
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                role="img"
                aria-label="平面镜与球面镜成像光路仿真画布"
                data-testid="optics-mirror-svg"
                className="mx-auto block h-auto max-h-[320px] w-full select-none"
              >
                {/* 主光轴 */}
                <line x1="12" y1={MY} x2={W - 12} y2={MY} stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.4" strokeDasharray="6 4" />

                {/* 镜面（平面 / 凹面 / 凸面） */}
                {mirrorType === "plane" ? (
                  <line x1={MX} y1="28" x2={MX} y2={H - 28} stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="4" />
                ) : mirrorType === "concave" ? (
                  <path d={`M ${MX - 16} 28 Q ${MX + 16} ${MY} ${MX - 16} ${H - 28}`} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="4" />
                ) : (
                  <path d={`M ${MX + 16} 28 Q ${MX - 16} ${MY} ${MX + 16} ${H - 28}`} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="4" />
                )}
                <text x={MX} y="18" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)" style={LABEL_HALO}>
                  {mirrorType === "plane" ? "平面镜" : mirrorType === "concave" ? "凹面镜" : "凸面镜"}
                </text>

                {/* 焦点 F 与曲率中心 C */}
                {mirrorType !== "plane" ? (
                  <>
                    {fX > 18 && fX < W - 18 ? (
                      <g>
                        <circle cx={fX} cy={MY} r="3.5" fill="var(--ll-ink, #1e1b18)" />
                        <text x={fX} y={MY + 16} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-muted, #463f38)" style={LABEL_HALO}>
                          F
                        </text>
                      </g>
                    ) : null}
                    {cX > 18 && cX < W - 18 ? (
                      <g>
                        <circle cx={cX} cy={MY} r="3.5" fill="var(--ll-ink, #1e1b18)" />
                        <text x={cX} y={MY + 16} textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-muted, #463f38)" style={LABEL_HALO}>
                          C
                        </text>
                      </g>
                    ) : null}
                  </>
                ) : null}

                {/* 光线 1：平行入射 + 反射 */}
                <line x1={objX} y1={objTopY} x2={MX} y2={ray1HitY} stroke="var(--ll-red, #c94a3c)" strokeWidth="2" />
                <line x1={MX} y1={ray1HitY} x2={ray1RefEndX} y2={ray1RefEndY} stroke="var(--ll-red, #c94a3c)" strokeWidth="2" />

                {/* 光线 2：射向顶点 O 对称反射 */}
                <line x1={objX} y1={objTopY} x2={MX} y2={MY} stroke="var(--ll-green, #2f7d4d)" strokeWidth="2" />
                <line x1={MX} y1={MY} x2={ray2RefEndX} y2={ray2RefEndY} stroke="var(--ll-green, #2f7d4d)" strokeWidth="2" />

                {/* 虚像反向延长线 */}
                {hasImg && mirrorRes.isReal === false ? (
                  <>
                    <line x1={MX} y1={ray1HitY} x2={imgX} y2={imgTopY} stroke="var(--ll-red, #c94a3c)" strokeWidth="1.5" strokeDasharray="5 4" />
                    <line x1={MX} y1={MY} x2={imgX} y2={imgTopY} stroke="var(--ll-green, #2f7d4d)" strokeWidth="1.5" strokeDasharray="5 4" />
                  </>
                ) : null}

                {/* 物体 */}
                <line x1={objX} y1={MY} x2={objX} y2={objTopY} stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" strokeLinecap="round" />
                <polygon points={`${objX},${objTopY - 8} ${objX - 6},${objTopY + 4} ${objX + 6},${objTopY + 4}`} fill="var(--ll-marker, #d96b38)" />
                <text x={objX} y={MY + 28} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink, #1e1b18)" style={LABEL_HALO}>
                  物 u={fmt(mirrorU, 1)}cm
                </text>

                {/* 像 */}
                {hasImg ? (
                  <g>
                    <line
                      x1={imgX}
                      y1={MY}
                      x2={imgX}
                      y2={imgTopY}
                      stroke="var(--ll-ink-you, #2b5b84)"
                      strokeWidth="3.5"
                      strokeDasharray={mirrorRes.isReal ? undefined : "5 3"}
                      strokeLinecap="round"
                    />
                    <circle cx={imgX} cy={imgTopY} r="4.5" fill="var(--ll-ink-you, #2b5b84)" />
                    <text x={imgX} y={imgTopY < MY ? imgTopY - 10 : imgTopY + 16} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)" style={LABEL_HALO}>
                      {mirrorRes.isReal ? "实像" : "虚像"}
                    </text>
                  </g>
                ) : (
                  <text x={MX - 120} y={MY - 30} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--ll-marker, #d96b38)" style={LABEL_HALO}>
                    反射光平行 · 不成像 (u = f)
                  </text>
                )}
              </svg>
            </div>

            <Paper stock="paper" rules="none" seed="opt-mir-res" className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-bold text-ink">
                  <Sparkles className="size-3.5 text-ink-you" />
                  <span>成像性质：</span>
                  <span className="text-ink-you">{mirrorRes.natureSummaryZh}</span>
                </span>
                <Badge variant="outline" className="font-mono text-xs">
                  {mirrorRes.focalLengthCm === null ? "f = ∞" : `f = R/2 = ${fmt(mirrorRes.focalLengthCm, 1)} cm`}
                </Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">像距 v</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink">
                    {mirrorRes.imageDistanceCm === null ? "∞" : `${fmt(mirrorRes.imageDistanceCm)} cm`}
                  </div>
                </div>
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">放大率 m</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink-you">
                    {mirrorRes.magnification === null ? "—" : `${fmt(mirrorRes.magnification)}×`}
                  </div>
                </div>
                <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                  <div className="text-ink-muted">像高 h'</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink">
                    {mirrorRes.imageHeightCm === null ? "—" : `${fmt(mirrorRes.imageHeightCm)} cm`}
                  </div>
                </div>
              </div>
            </Paper>
          </>
        }
        controls={
          <>
            <Paper stock="paper" rules="none" seed="mir-ctrl-l" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">面镜类型切换</div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "plane", label: "平面镜" },
                    { id: "concave", label: "凹面镜（会聚）" },
                    { id: "convex", label: "凸面镜（发散）" },
                  ] as const
                ).map((m) => (
                  <Button key={m.id} type="button" size="sm" disabled={isReadonly} variant={mirrorType === m.id ? "secondary" : "outline"} onClick={() => setMirrorType(m.id)} className="h-7 flex-1 text-xs">
                    {m.label}
                  </Button>
                ))}
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>物距 u</span><span className="font-mono font-bold">{fmt(mirrorU, 1)} cm</span></div>
                <input type="range" min={4} max={42} step={0.5} disabled={isReadonly} value={mirrorU} aria-label="调节面镜物距" onChange={(e) => setMirrorU(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
            </Paper>
            <Paper stock="paper" rules="none" seed="mir-ctrl-r" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">曲率半径 R 与物高 h</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>曲率半径 R（焦距 f=R/2）</span><span className="font-mono font-bold">{fmt(mirrorR, 1)} cm</span></div>
                <input type="range" min={10} max={40} step={1} disabled={isReadonly || mirrorType === "plane"} value={mirrorR} aria-label="调节球面镜曲率半径" onChange={(e) => setMirrorR(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span>物高 h</span><span className="font-mono font-bold">{fmt(mirrorH, 1)} cm</span></div>
                <input type="range" min={1.5} max={7.5} step={0.5} disabled={isReadonly} value={mirrorH} aria-label="调节面镜物高" onChange={(e) => setMirrorH(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
              </div>
            </Paper>
          </>
        }
      />
    );
  }

  /* ================= Tab 4：三棱镜色散与杨氏双缝干涉 ================= */
  if (activeTab === "dispersion") {
    return (
      <div className="space-y-3" data-testid="optics-dispersion-view">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant={dispSubMode === "prism" ? "secondary" : "outline"} data-testid="optics-sub-prism" onClick={() => setDispSubMode("prism")} className="h-7 px-2.5 text-xs">
            三棱镜柯西色散（7 色光谱）
          </Button>
          <Button type="button" size="sm" variant={dispSubMode === "double-slit" ? "secondary" : "outline"} data-testid="optics-sub-double-slit" onClick={() => setDispSubMode("double-slit")} className="h-7 px-2.5 text-xs">
            杨氏双缝干涉（条纹与光强分布）
          </Button>
        </div>

        {dispSubMode === "prism" ? (
          <SubjectToolWorkspaceLayout
            stage={
              <>
                <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                  <svg viewBox="0 0 560 270" role="img" aria-label="白光三棱镜色散光路画布" data-testid="optics-prism-svg" className="mx-auto block h-auto max-h-[290px] w-full select-none">
                    {/* 三棱镜轮廓 */}
                    <polygon points="245,42 160,230 330,230" fill="var(--ll-ink-you, #2b5b84)" fillOpacity="0.14" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.4" />
                    {/* 入射白光 */}
                    <line x1="32" y1={145 + (prismInc - 50) * 1.1} x2="202" y2="138" stroke="var(--ll-ink, #1e1b18)" strokeWidth="3.5" />
                    <text x="86" y="122" fontSize="11" fontWeight="700" fill="var(--ll-ink, #1e1b18)" style={LABEL_HALO}>
                      白光入射 θ₁={prismInc}°
                    </text>

                    {/* 7 色折射与出射光谱 */}
                    {prismRays.map((ray, idx) => {
                      const exitY = 128 + idx * 7.5;
                      const exitX = 285 + idx * 1.8;
                      const dev = ray.deviationDeg ?? 45 + idx * 2;
                      const rad = ((dev - 28) * Math.PI) / 180;
                      const endX = 528;
                      const endY = Math.min(258, Math.max(24, exitY + Math.tan(rad) * (endX - exitX)));
                      return (
                        <g key={ray.id}>
                          <line x1="202" y1="138" x2={exitX} y2={exitY} stroke={ray.colorHex} strokeWidth="2" strokeOpacity="0.85" />
                          {!ray.isTirInside ? (
                            <line x1={exitX} y1={exitY} x2={endX} y2={endY} stroke={ray.colorHex} strokeWidth="2.6" />
                          ) : null}
                        </g>
                      );
                    })}
                    {/* 右侧光谱接收屏 */}
                    <rect x="528" y="24" width="12" height="232" rx="2" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.5" />
                  </svg>
                </div>

                <div className="grid grid-cols-7 gap-1.5 text-center text-xs tabular-nums">
                  {prismRays.map((ray) => (
                    <Paper key={ray.id} stock="paper" rules="none" seed={`sp-${ray.id}`} className="p-1.5">
                      <div className="font-bold" style={{ color: ray.colorHex }}>
                        {ray.labelZh} {ray.wavelengthNm}nm
                      </div>
                      <div className="font-mono text-ink">n={fmt(ray.n, 3)}</div>
                      <div className="font-mono text-ink-muted">
                        {ray.deviationDeg === null ? "全反射" : `δ=${fmt(ray.deviationDeg, 1)}°`}
                      </div>
                    </Paper>
                  ))}
                </div>
              </>
            }
            controls={
              <>
                <Paper stock="paper" rules="none" seed="prism-l" className="space-y-3 p-3.5">
                  <div className="text-xs font-bold text-ink">三棱镜材质（柯西色散公式 n = A + B/λ²）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {PRISM_GLASS_PRESETS.map((g) => (
                      <Button key={g.id} type="button" size="sm" disabled={isReadonly} variant={prismGlass === g.id ? "secondary" : "outline"} onClick={() => setPrismGlass(g.id)} className="h-7 flex-1 text-xs">
                        {g.labelZh}
                      </Button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs"><span>三棱镜顶角 A</span><span className="font-mono font-bold">{prismApex}°</span></div>
                    <input type="range" min={35} max={70} step={1} disabled={isReadonly} value={prismApex} aria-label="调节三棱镜顶角" onChange={(e) => setPrismApex(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                </Paper>
                <Paper stock="paper" rules="none" seed="prism-r" className="space-y-3 p-3.5">
                  <div className="text-xs font-bold text-ink">白光入射角控制</div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs"><span>第一折射面入射角 θ₁</span><span className="font-mono font-bold">{prismInc}°</span></div>
                    <input type="range" min={25} max={78} step={1} disabled={isReadonly} value={prismInc} aria-label="调节三棱镜入射角" onChange={(e) => setPrismInc(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <p className="text-xs text-ink-muted">
                    紫光波长更短、折射率 n 更大，因此偏折角 δ 显著大于红光，在光屏上展开红橙黄绿青蓝紫连续光谱。
                  </p>
                </Paper>
              </>
            }
          />
        ) : (
          <SubjectToolWorkspaceLayout
            stage={
              <>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-[7fr_5fr]">
                  {/* 左侧：双缝装置与光屏明暗干涉条纹 */}
                  <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                    <svg viewBox="0 0 420 240" role="img" aria-label="杨氏双缝干涉条纹仿真画布" data-testid="optics-double-slit-svg" className="block h-auto w-full select-none">
                      {/* 单色光源 */}
                      <circle cx="34" cy="120" r="10" fill={doubleSlitRes.colorHex} />
                      <line x1="44" y1="120" x2="132" y2="105" stroke={doubleSlitRes.colorHex} strokeWidth="2" strokeOpacity="0.65" />
                      <line x1="44" y1="120" x2="132" y2="135" stroke={doubleSlitRes.colorHex} strokeWidth="2" strokeOpacity="0.65" />
                      {/* 双缝挡板 */}
                      <line x1="135" y1="22" x2="135" y2="100" stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" />
                      <line x1="135" y1="110" x2="135" y2="130" stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" />
                      <line x1="135" y1="140" x2="135" y2="218" stroke="var(--ll-ink, #1e1b18)" strokeWidth="4" />
                      <text x="135" y="232" textAnchor="middle" fontSize="10" fill="var(--ll-ink-muted, #463f38)" style={LABEL_HALO}>
                        双缝 d={fmt(slitD, 2)}mm
                      </text>
                      {/* 干涉区光线 */}
                      <line x1="137" y1="105" x2="345" y2="120" stroke={doubleSlitRes.colorHex} strokeWidth="1.5" strokeDasharray="4 3" />
                      <line x1="137" y1="135" x2="345" y2="120" stroke={doubleSlitRes.colorHex} strokeWidth="1.5" strokeDasharray="4 3" />

                      {/* 光屏明暗条纹带 */}
                      <rect x="348" y="20" width="54" height="200" fill="#171412" rx="2" />
                      {doubleSlitRes.samples.map((s, idx) => {
                        const y = 20 + (idx / doubleSlitRes.samples.length) * 200;
                        const h = 200 / doubleSlitRes.samples.length + 0.6;
                        return (
                          <rect
                            key={`fr-${idx}`}
                            x="348"
                            y={y}
                            width="54"
                            height={h}
                            fill={doubleSlitRes.colorHex}
                            fillOpacity={s.intensity}
                          />
                        );
                      })}
                    </svg>
                  </div>

                  {/* 右侧：光强分布曲线 I(y) */}
                  <Paper stock="paper" rules="none" seed="slit-curve" className="space-y-2 p-3">
                    <div className="flex items-center justify-between text-xs font-bold text-ink">
                      <span>光强分布曲线 I(y)</span>
                      <Badge variant="outline" className="font-mono text-xs" data-testid="double-slit-spacing">
                        Δx = {fmt(doubleSlitRes.fringeSpacingMm, 2)} mm
                      </Badge>
                    </div>
                    <svg viewBox="0 0 280 180" className="block h-auto w-full select-none">
                      <line x1="20" y1="158" x2="266" y2="158" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1.2" />
                      <path
                        d={doubleSlitRes.samples
                          .map((s, idx) => {
                            const x = 20 + (idx / (doubleSlitRes.samples.length - 1)) * 246;
                            const y = 158 - s.intensity * 132;
                            return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
                          })
                          .join(" ")}
                        fill="none"
                        stroke={doubleSlitRes.colorHex}
                        strokeWidth="2.2"
                      />
                    </svg>
                    <div className="font-mono text-xs text-ink-muted tabular-nums">
                      公式：Δx = L·λ / d（λ = {slitLambda} nm）
                    </div>
                  </Paper>
                </div>
              </>
            }
            controls={
              <>
                <Paper stock="paper" rules="none" seed="slit-l" className="space-y-3 p-3.5">
                  <div className="flex items-center justify-between text-xs font-bold text-ink">
                    <span>单色光波长 λ（实时对应可见光谱 RGB）</span>
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      <span className="inline-block size-3 rounded-full border border-line-soft" style={{ backgroundColor: doubleSlitRes.colorHex }} />
                      {slitLambda} nm
                    </span>
                  </div>
                  <input type="range" min={380} max={750} step={5} disabled={isReadonly} value={slitLambda} aria-label="调节光波长" onChange={(e) => setSlitLambda(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </Paper>
                <Paper stock="paper" rules="none" seed="slit-r" className="space-y-3 p-3.5">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs"><span>双缝间距 d</span><span className="font-mono font-bold">{fmt(slitD, 2)} mm</span></div>
                    <input type="range" min={0.15} max={1.5} step={0.05} disabled={isReadonly} value={slitD} aria-label="调节双缝间距" onChange={(e) => setSlitD(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs"><span>双缝到屏距离 L</span><span className="font-mono font-bold">{fmt(slitL, 2)} m</span></div>
                    <input type="range" min={0.5} max={3.5} step={0.1} disabled={isReadonly} value={slitL} aria-label="调节光屏距离" onChange={(e) => setSlitL(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                </Paper>
              </>
            }
          />
        )}
      </div>
    );
  }

  /* ================= Tab 5：机械波、驻波与多普勒效应 ================= */
  return (
    <div className="space-y-3" data-testid="optics-wave-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant={waveSubMode === "string" ? "secondary" : "outline"} data-testid="optics-sub-string" onClick={() => setWaveSubMode("string")} className="h-7 px-2.5 text-xs">
            弦波与驻波（波节 / 波腹）
          </Button>
          <Button type="button" size="sm" variant={waveSubMode === "doppler" ? "secondary" : "outline"} data-testid="optics-sub-doppler" onClick={() => setWaveSubMode("doppler")} className="h-7 px-2.5 text-xs">
            多普勒效应（波前压缩 / 马赫锥）
          </Button>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setWavePlaying((p) => !p)} className="h-7 gap-1 px-2 text-xs">
          {wavePlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          <span>{wavePlaying ? "暂停" : "播放"}</span>
        </Button>
      </div>

      {waveSubMode === "string" ? (
        <SubjectToolWorkspaceLayout
          stage={
            <>
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg viewBox="0 0 560 250" role="img" aria-label="弦波与驻波合成仿真画布" data-testid="optics-string-svg" className="mx-auto block h-auto max-h-[260px] w-full select-none">
                  <line x1="28" y1="125" x2="532" y2="125" stroke="var(--ll-line-soft, #d5cfc4)" strokeWidth="1.2" strokeDasharray="5 4" />
                  {/* 入射波 */}
                  <path
                    d={stringFrame.samples.map((s, i) => `${i === 0 ? "M" : "L"} ${(28 + (s.xM / 4) * 504).toFixed(1)} ${(125 - s.yIncident * 44).toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke="var(--ll-green, #2f7d4d)"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                    strokeOpacity="0.65"
                  />
                  {/* 反射波 */}
                  {stringBoundary !== "none" ? (
                    <path
                      d={stringFrame.samples.map((s, i) => `${i === 0 ? "M" : "L"} ${(28 + (s.xM / 4) * 504).toFixed(1)} ${(125 - s.yReflected * 44).toFixed(1)}`).join(" ")}
                      fill="none"
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1.5"
                      strokeDasharray="4 3"
                      strokeOpacity="0.65"
                    />
                  ) : null}
                  {/* 合成波（驻波） */}
                  <path
                    d={stringFrame.samples.map((s, i) => `${i === 0 ? "M" : "L"} ${(28 + (s.xM / 4) * 504).toFixed(1)} ${(125 - s.yTotal * 44).toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke="var(--ll-ink-you, #2b5b84)"
                    strokeWidth="2.8"
                  />

                  {/* 波节 N 与波腹 A 标注 */}
                  {stringFrame.nodePositionsM.map((nx, idx) => {
                    const px = 28 + (nx / 4) * 504;
                    return (
                      <g key={`n-${idx}`}>
                        <circle cx={px} cy="125" r="4" fill="var(--ll-red, #c94a3c)" />
                        <text x={px} y="146" textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-red, #c94a3c)" style={LABEL_HALO}>
                          N
                        </text>
                      </g>
                    );
                  })}
                  {stringFrame.antinodePositionsM.map((ax, idx) => {
                    const px = 28 + (ax / 4) * 504;
                    return (
                      <text key={`a-${idx}`} x={px} y="24" textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-green, #2f7d4d)" style={LABEL_HALO}>
                        A(波腹)
                      </text>
                    );
                  })}
                </svg>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted tabular-nums">
                <span>波长 λ = v / f = <strong className="font-mono text-ink">{fmt(stringFrame.wavelengthM, 2)} m</strong></span>
                <span>波节数：{stringFrame.nodePositionsM.length} · 波腹数：{stringFrame.antinodePositionsM.length}</span>
              </div>
            </>
          }
          controls={
            <>
              <Paper stock="paper" rules="none" seed="str-l" className="space-y-3 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink">波源模式与右端边界条件</span>
                  <div className="flex gap-1">
                    <Button type="button" size="sm" variant={stringMode === "continuous" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setStringMode("continuous")} className="h-6 px-2 text-xs">连续波</Button>
                    <Button type="button" size="sm" variant={stringMode === "pulse" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setStringMode("pulse")} className="h-6 px-2 text-xs">脉冲波</Button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "fixed", label: "固定端（反相反射）" },
                      { id: "free", label: "自由端（同相反射）" },
                      { id: "none", label: "无端（纯行波）" },
                    ] as const
                  ).map((b) => (
                    <Button key={b.id} type="button" size="sm" disabled={isReadonly} variant={stringBoundary === b.id ? "secondary" : "outline"} onClick={() => setStringBoundary(b.id)} className="h-7 flex-1 text-xs">
                      {b.label}
                    </Button>
                  ))}
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>振幅 A</span><span className="font-mono font-bold">{fmt(stringAmp, 2)}</span></div>
                  <input type="range" min={0.2} max={1.4} step={0.1} disabled={isReadonly} value={stringAmp} aria-label="调节弦波振幅" onChange={(e) => setStringAmp(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
              </Paper>

              <Paper stock="paper" rules="none" seed="str-r" className="space-y-3 p-3.5">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>频率 f</span><span className="font-mono font-bold">{fmt(stringFreq, 2)} Hz</span></div>
                  <input type="range" min={0.5} max={4.0} step={0.1} disabled={isReadonly} value={stringFreq} aria-label="调节弦波频率" onChange={(e) => setStringFreq(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>波速 v</span><span className="font-mono font-bold">{fmt(stringSpeed, 1)} m/s</span></div>
                  <input type="range" min={1.0} max={6.0} step={0.2} disabled={isReadonly} value={stringSpeed} aria-label="调节弦波波速" onChange={(e) => setStringSpeed(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>空间阻尼</span><span className="font-mono font-bold">{fmt(stringDamp, 2)}</span></div>
                  <input type="range" min={0} max={0.5} step={0.05} disabled={isReadonly} value={stringDamp} aria-label="调节弦波阻尼" onChange={(e) => setStringDamp(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
              </Paper>
            </>
          }
        />
      ) : (
        <SubjectToolWorkspaceLayout
          stage={
            <>
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg viewBox="0 0 560 250" role="img" aria-label="多普勒效应运动波源同心圆波前画布" data-testid="optics-doppler-svg" className="mx-auto block h-auto max-h-[260px] w-full select-none">
                  {(() => {
                    const sourceX = 120 + ((waveTimeSec * 42 * dopplerRes.machNumber) % 280);
                    const cy = 125;
                    const rings = Array.from({ length: 8 }, (_, idx) => {
                      const age = ((waveTimeSec * 1.4 + idx * 0.35) % 2.8);
                      const radius = age * 55;
                      const emitX = sourceX - age * 55 * dopplerRes.machNumber;
                      return { idx, emitX, radius };
                    });
                    return (
                      <>
                        {rings.map((r) => (
                          <circle
                            key={`ring-${r.idx}`}
                            cx={r.emitX}
                            cy={cy}
                            r={r.radius}
                            fill="none"
                            stroke="var(--ll-ink-you, #2b5b84)"
                            strokeWidth="1.8"
                            strokeOpacity={Math.max(0.15, 1 - r.radius / 180)}
                          />
                        ))}
                        <circle cx={sourceX} cy={cy} r="7" fill="var(--ll-red, #c94a3c)" />
                        <text x={sourceX} y={cy - 12} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--ll-red, #c94a3c)" style={LABEL_HALO}>
                          波源 M={fmt(dopplerRes.machNumber, 2)}
                        </text>
                        {/* 前后观察者 */}
                        <circle cx="515" cy={cy} r="6" fill="var(--ll-green, #2f7d4d)" />
                        <text x="515" y={cy + 20} textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-green, #2f7d4d)" style={LABEL_HALO}>
                          前方观察者
                        </text>
                        <circle cx="45" cy={cy} r="6" fill="var(--ll-marker, #d96b38)" />
                        <text x="45" y={cy + 20} textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--ll-marker, #d96b38)" style={LABEL_HALO}>
                          后方观察者
                        </text>
                      </>
                    );
                  })()}
                </svg>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <Paper stock="paper" rules="none" seed="dop-1" className="p-2.5">
                  <div className="text-xs text-ink-muted">前方接收频率 f'靠近</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">
                    {dopplerRes.approachingFreqHz === null ? "音爆 / 马赫锥" : `${fmt(dopplerRes.approachingFreqHz, 1)} Hz`}
                  </div>
                </Paper>
                <Paper stock="paper" rules="none" seed="dop-2" className="p-2.5">
                  <div className="text-xs text-ink-muted">后方接收频率 f'远离</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">
                    {fmt(dopplerRes.recedingFreqHz, 1)} Hz
                  </div>
                </Paper>
                <Paper stock="paper" rules="none" seed="dop-3" className="p-2.5">
                  <div className="text-xs text-ink-muted">马赫数 M = v_s / v</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">
                    {fmt(dopplerRes.machNumber, 2)} {dopplerRes.isSupersonic ? "(超音速)" : dopplerRes.isSonic ? "(音速)" : "(亚音速)"}
                  </div>
                </Paper>
              </div>
            </>
          }
          controls={
            <>
              <Paper stock="paper" rules="none" seed="dop-l" className="space-y-3 p-3.5">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>波源运动速度 v_s</span><span className="font-mono font-bold">{dopplerVs} m/s</span></div>
                  <input type="range" min={0} max={500} step={10} disabled={isReadonly} value={dopplerVs} aria-label="调节波源速度" onChange={(e) => setDopplerVs(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>声速 / 波速 v</span><span className="font-mono font-bold">{dopplerV} m/s</span></div>
                  <input type="range" min={200} max={450} step={10} disabled={isReadonly} value={dopplerV} aria-label="调节波速" onChange={(e) => setDopplerV(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="dop-r" className="space-y-3 p-3.5">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs"><span>波源固有频率 f₀</span><span className="font-mono font-bold">{dopplerF0} Hz</span></div>
                  <input type="range" min={100} max={1000} step={20} disabled={isReadonly} value={dopplerF0} aria-label="调节波源固有频率" onChange={(e) => setDopplerF0(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                </div>
                <p className="text-xs text-ink-muted">
                  当波源向右靠近观察者时，前方波前被压缩、频率升高（f' = f₀·v/(v-v_s)）；后方波前被拉伸、频率降低。
                </p>
              </Paper>
            </>
          }
        />
      )}
    </div>
  );
}
