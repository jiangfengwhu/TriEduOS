import { useMemo, useState } from "react";
import { Activity, BatteryCharging, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  ELECTROLYTIC_CELL_PRESETS,
  EQUILIBRIUM_REACTIONS,
  GALVANIC_CELL_PRESETS,
  simulateEquilibrium,
  solveElectrolyticCell,
  solveGalvanicCell,
  type ElectrolyticCellId,
  type EquilibriumPerturbation,
  type EquilibriumReactionId,
  type GalvanicPairId,
} from "./equilibrium-electrochem-engine";

type Tab5SubMode = "equilibrium" | "galvanic" | "electrolytic";

const PERTURBATION_BUTTONS: readonly { id: EquilibriumPerturbation; label: string }[] = [
  { id: "none", label: "初始平衡" },
  { id: "heat", label: "升高温度" },
  { id: "cool", label: "降低温度" },
  { id: "compress", label: "增大压强" },
  { id: "expand", label: "减小压强" },
  { id: "add-reactant", label: "加反应物" },
  { id: "add-product", label: "加生成物" },
  { id: "catalyst", label: "加催化剂" },
];

export function EquilibriumElectrochemTab({ isReadonly }: { isReadonly: boolean }) {
  const [subMode, setSubMode] = useState<Tab5SubMode>("equilibrium");

  // 化学平衡状态
  const [eqReactionId, setEqReactionId] = useState<EquilibriumReactionId>("haber");
  const [eqTempK, setEqTempK] = useState(400);
  const [eqPressureAtm, setEqPressureAtm] = useState(2.0);
  const [eqCatalyst, setEqCatalyst] = useState(false);
  const [perturbation, setPerturbation] = useState<EquilibriumPerturbation>("none");

  // 原电池状态
  const [galvanicPair, setGalvanicPair] = useState<GalvanicPairId>("zn-cu");
  const [anodeConcM, setAnodeConcM] = useState(1.0);
  const [cathodeConcM, setCathodeConcM] = useState(1.0);
  const [saltBridgeInserted, setSaltBridgeInserted] = useState(true);
  const [circuitClosed, setCircuitClosed] = useState(true);

  // 电解池状态
  const [electrolyticId, setElectrolyticId] = useState<ElectrolyticCellId>("cucl2");
  const [appliedVoltageV, setAppliedVoltageV] = useState(4.5);
  const [powerOn, setPowerOn] = useState(true);

  const eqResult = useMemo(
    () =>
      simulateEquilibrium({
        reactionId: eqReactionId,
        temperatureK: eqTempK,
        pressureAtm: eqPressureAtm,
        catalystEnabled: eqCatalyst,
        perturbation,
      }),
    [eqCatalyst, eqPressureAtm, eqReactionId, eqTempK, perturbation],
  );

  const galvanicResult = useMemo(
    () =>
      solveGalvanicCell({
        pairId: galvanicPair,
        anodeConcM,
        cathodeConcM,
        saltBridgeInserted,
        circuitClosed,
      }),
    [anodeConcM, cathodeConcM, circuitClosed, galvanicPair, saltBridgeInserted],
  );

  const electrolyticResult = useMemo(
    () =>
      solveElectrolyticCell({
        cellId: electrolyticId,
        appliedVoltageV,
        powerOn,
      }),
    [appliedVoltageV, electrolyticId, powerOn],
  );

  // 构建 v正/v逆 与 浓度 SVG 路径
  const eqPaths = useMemo(() => {
    const padL = 32;
    const padT = 20;
    const w = 258;
    const h = 140;
    const toX = (t: number) => padL + (t / 100) * w;
    const toRateY = (v: number) => padT + h - (Math.min(1.5, v) / 1.5) * h;
    const toConcY = (c: number) => padT + h - Math.min(1, c) * h;

    const series = eqResult.series;
    const buildPath = (fn: (pt: (typeof series)[number]) => number) =>
      series
        .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${toX(pt.t).toFixed(1)} ${fn(pt).toFixed(1)}`)
        .join(" ");

    return {
      vF: buildPath((p) => toRateY(p.vForward)),
      vR: buildPath((p) => toRateY(p.vReverse)),
      rC: buildPath((p) => toConcY(p.reactantConc)),
      pC: buildPath((p) => toConcY(p.productConc)),
      t0X: toX(35),
    };
  }, [eqResult.series]);

  return (
    <SubjectToolWorkspaceLayout
      testId="chem-equilibrium-view"
      controlsTestId="chem-equilibrium-controls"
      stage={
        <>
          {/* 子模式切换条 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="平衡与电化学子实验">
              <Button
                type="button"
                size="sm"
                variant={subMode === "equilibrium" ? "secondary" : "outline"}
                data-testid="chem-submode-equilibrium"
                onClick={() => setSubMode("equilibrium")}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Activity className="size-3.5" />
                <span>勒夏特列化学平衡</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={subMode === "galvanic" ? "secondary" : "outline"}
                data-testid="chem-submode-galvanic"
                onClick={() => setSubMode("galvanic")}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <BatteryCharging className="size-3.5" />
                <span>原电池（盐桥/电流表）</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={subMode === "electrolytic" ? "secondary" : "outline"}
                data-testid="chem-submode-electrolytic"
                onClick={() => setSubMode("electrolytic")}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Zap className="size-3.5" />
                <span>电解池（CuCl₂ / 氯碱工业）</span>
              </Button>
            </div>

            {subMode === "equilibrium" ? (
              <Badge
                variant="secondary"
                data-testid="chem-eq-shift-badge"
                className="font-mono text-xs"
              >
                {eqResult.shiftLabelZh} · K = {eqResult.kValue}
              </Badge>
            ) : subMode === "galvanic" ? (
              <Badge
                variant="secondary"
                data-testid="chem-galvanic-emf-badge"
                className="font-mono text-xs tabular-nums"
              >
                E° = {galvanicResult.standardEmfV.toFixed(2)} V · 实测 E ={" "}
                {galvanicResult.cellEmfV.toFixed(3)} V
              </Badge>
            ) : (
              <Badge
                variant={electrolyticResult.isElectrolyzing ? "secondary" : "outline"}
                data-testid="chem-electrolytic-status-badge"
                className="font-mono text-xs"
              >
                {electrolyticResult.isElectrolyzing ? "电解反应进行中" : "未达到分解电压 / 电源断开"}
              </Badge>
            )}
          </div>

          {/* 1. 化学平衡双图画布 */}
          {subMode === "equilibrium" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {/* v正 / v逆 - t 速率曲线 */}
                <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                  <svg
                    viewBox="0 0 310 190"
                    role="img"
                    aria-label="正逆反应速率随时间变化曲线"
                    data-testid="chem-eq-rate-svg"
                    className="block h-auto w-full select-none"
                  >
                    <text x="155" y="14" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                      反应速率 v正 / v逆 - t 曲线
                    </text>
                    <line x1="32" y1="20" x2="32" y2="160" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" />
                    <line x1="32" y1="160" x2="294" y2="160" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" />
                    <line
                      x1={eqPaths.t0X}
                      y1="20"
                      x2={eqPaths.t0X}
                      y2="160"
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    <text x={eqPaths.t0X + 3} y="32" fontSize="9.5" fill="var(--ll-marker, #d96b38)">
                      t₀ 改变条件
                    </text>
                    <path d={eqPaths.vF} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.4" />
                    <path d={eqPaths.vR} fill="none" stroke="var(--ll-red, #c94a3c)" strokeWidth="2.2" strokeDasharray="5 2" />
                    <text x="40" y="178" fontSize="10" fill="var(--ll-ink-you, #2b5b84)" fontWeight="700">
                      — v正（正反应）
                    </text>
                    <text x="160" y="178" fontSize="10" fill="var(--ll-red, #c94a3c)" fontWeight="700">
                      -- v逆（逆反应）
                    </text>
                  </svg>
                </div>

                {/* 各组分浓度变化曲线 + NO2/N2O4 颜色管 */}
                <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                  <svg
                    viewBox="0 0 310 190"
                    role="img"
                    aria-label="各组分浓度随时间变化曲线"
                    data-testid="chem-eq-conc-svg"
                    className="block h-auto w-full select-none"
                  >
                    <text x="155" y="14" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                      各组分浓度 c - t 演化曲线
                    </text>
                    <line x1="32" y1="20" x2="32" y2="160" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" />
                    <line x1="32" y1="160" x2="294" y2="160" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" />
                    <line
                      x1={eqPaths.t0X}
                      y1="20"
                      x2={eqPaths.t0X}
                      y2="160"
                      stroke="var(--ll-marker, #d96b38)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    <path d={eqPaths.rC} fill="none" stroke="var(--ll-marker, #d96b38)" strokeWidth="2.4" />
                    <path d={eqPaths.pC} fill="none" stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.4" />
                    {eqResult.reaction.hasColorChange ? (
                      <g data-testid="chem-no2-color-tube">
                        <rect
                          x="228"
                          y="26"
                          width="56"
                          height="24"
                          rx="4"
                          fill="#9c3d1e"
                          fillOpacity={eqResult.no2ColorIntensity}
                          stroke="var(--ll-ink, #1e1b18)"
                          strokeWidth="1.2"
                        />
                        <text x="256" y="42" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="var(--ll-paper, #f8f7f4)">
                          NO₂ 气色
                        </text>
                      </g>
                    ) : null}
                    <text x="40" y="178" fontSize="10" fill="var(--ll-marker, #d96b38)" fontWeight="700">
                      — {eqResult.reaction.reactantLabel}
                    </text>
                    <text x="170" y="178" fontSize="10" fill="var(--ll-green, #2f7d4d)" fontWeight="700">
                      — {eqResult.reaction.productLabel}
                    </text>
                  </svg>
                </div>
              </div>

              <div className="rounded-sm border border-line-soft bg-paper/80 p-3 text-xs leading-relaxed text-ink">
                <strong className="font-mono text-ink-you">{eqResult.reaction.equationZh}</strong>{" "}
                （ΔH = {eqResult.reaction.deltaHKjMol} kJ/mol）：{eqResult.explanationZh}
              </div>
            </div>
          ) : null}

          {/* 2. 原电池 SVG 仿真舞台 */}
          {subMode === "galvanic" ? (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 460 230"
                  role="img"
                  aria-label="原电池盐桥电流表与电子离子迁移示意图"
                  data-testid="chem-galvanic-svg"
                  className="block h-auto w-full select-none"
                >
                  {/* 外电路导线与电流表 */}
                  <polyline
                    points="116,96 116,36 200,36"
                    fill="none"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="2.2"
                  />
                  <polyline
                    points="260,36 344,36 344,96"
                    fill="none"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="2.2"
                    strokeDasharray={circuitClosed ? undefined : "5 4"}
                  />
                  {/* 检流计/电压表表盘 */}
                  <circle cx="230" cy="36" r="24" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2" />
                  <line
                    x1="230"
                    y1="44"
                    x2={230 + Math.sin((galvanicResult.ammeterDeflectionDeg * Math.PI) / 180) * 18}
                    y2={44 - Math.cos((galvanicResult.ammeterDeflectionDeg * Math.PI) / 180) * 18}
                    stroke="var(--ll-red, #c94a3c)"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                  />
                  <text x="230" y="56" textAnchor="middle" fontSize="9.5" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                    {galvanicResult.cellEmfV.toFixed(2)}V
                  </text>

                  {/* 电子流向标注（负极 -> 正极） */}
                  {galvanicResult.currentFlowing ? (
                    <text x="158" y="26" textAnchor="middle" fontSize="10" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                      e⁻ →→→
                    </text>
                  ) : null}

                  {/* 左烧杯（负极半电池） */}
                  <rect x="64" y="128" width="118" height="74" rx="3" fill="#cfe5f5" fillOpacity="0.45" />
                  <path d="M 60 104 L 60 202 Q 60 208 66 208 L 180 208 Q 186 208 186 202 L 186 104" fill="none" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2" />
                  <rect x="106" y="96" width="20" height="84" rx="2" fill={galvanicResult.preset.anodeColorHex} stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.2" />
                  <text x="116" y="142" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-paper, #f8f7f4)">
                    {galvanicResult.preset.anodeSymbol}
                  </text>
                  <text x="123" y="222" textAnchor="middle" fontSize="10" fill="var(--ll-ink-muted, #463f38)">
                    负极（-）· {galvanicResult.preset.anodeElectrolyte}
                  </text>

                  {/* 右烧杯（正极半电池） */}
                  <rect x="278" y="128" width="118" height="74" rx="3" fill={galvanicResult.preset.cathodeSolutionHex} fillOpacity="0.4" />
                  <path d="M 274 104 L 274 202 Q 274 208 280 208 L 394 208 Q 400 208 400 202 L 400 104" fill="none" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2" />
                  <rect x="334" y="96" width="20" height="84" rx="2" fill={galvanicResult.preset.cathodeColorHex} stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.2" />
                  <text x="344" y="142" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-paper, #f8f7f4)">
                    {galvanicResult.preset.cathodeSymbol}
                  </text>
                  <text x="337" y="222" textAnchor="middle" fontSize="10" fill="var(--ll-ink-muted, #463f38)">
                    正极（+）· {galvanicResult.preset.cathodeElectrolyte}
                  </text>

                  {/* 盐桥（倒 U 型琼脂 KCl 管） */}
                  {saltBridgeInserted ? (
                    <g data-testid="chem-salt-bridge">
                      <path
                        d="M 162 160 L 162 92 Q 162 76 178 76 L 282 76 Q 298 76 298 92 L 298 160"
                        fill="none"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="12"
                        strokeOpacity="0.28"
                        strokeLinecap="round"
                      />
                      <path
                        d="M 162 160 L 162 92 Q 162 76 178 76 L 282 76 Q 298 76 298 92 L 298 160"
                        fill="none"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="1.6"
                      />
                      <text x="230" y="96" textAnchor="middle" fontSize="10" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-marker, #d96b38)">
                        ← Cl⁻ | 盐桥 (KCl) | K⁺ →
                      </text>
                    </g>
                  ) : (
                    <text x="230" y="112" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-red, #c94a3c)">
                      盐桥已拔出（内电路断路，无电流）
                    </text>
                  )}
                </svg>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Paper stock="paper" rules="none" seed="galv-anode" className="p-2.5 text-xs">
                  <div className="text-ink-muted">负极半反应（失电子）</div>
                  <div className="mt-0.5 font-mono font-bold text-ink">{galvanicResult.preset.anodeHalfEq}</div>
                </Paper>
                <Paper stock="paper" rules="none" seed="galv-cathode" className="p-2.5 text-xs">
                  <div className="text-ink-muted">正极半反应（得电子）</div>
                  <div className="mt-0.5 font-mono font-bold text-ink">{galvanicResult.preset.cathodeHalfEq}</div>
                </Paper>
                <Paper stock="paper" rules="none" seed="galv-overall" className="p-2.5 text-xs">
                  <div className="text-ink-muted">总电池反应</div>
                  <div className="mt-0.5 font-mono font-bold text-ink-you">{galvanicResult.preset.overallEq}</div>
                </Paper>
              </div>
            </div>
          ) : null}

          {/* 3. 电解池 SVG 仿真舞台 */}
          {subMode === "electrolytic" ? (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 460 225"
                  role="img"
                  aria-label="电解池阴阳极放电与产物生成示意图"
                  data-testid="chem-electrolytic-svg"
                  className="block h-auto w-full select-none"
                >
                  {/* 直流电源 */}
                  <rect x="182" y="14" width="96" height="30" rx="4" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.8" />
                  <text x="230" y="33" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                    DC {appliedVoltageV.toFixed(1)} V
                  </text>
                  <polyline points="182,29 148,29 148,92" fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.2" />
                  <polyline points="278,29 312,29 312,92" fill="none" stroke="var(--ll-red, #c94a3c)" strokeWidth="2.2" />
                  <text x="134" y="48" fontSize="10" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">阴极 (-)</text>
                  <text x="320" y="48" fontSize="10" fontWeight="700" fill="var(--ll-red, #c94a3c)">阳极 (+)</text>

                  {/* 电解槽与电解液 */}
                  <rect x="104" y="114" width="252" height="84" rx="4" fill={electrolyticResult.preset.solutionHex} fillOpacity="0.45" />
                  {electrolyticId === "brine" && electrolyticResult.isElectrolyzing ? (
                    <ellipse cx="148" cy="155" rx="34" ry="26" fill="#d81b60" fillOpacity="0.32" />
                  ) : null}
                  <path d="M 100 94 L 100 198 Q 100 204 106 204 L 354 204 Q 360 204 360 198 L 360 94" fill="none" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2.4" />

                  {/* 阴极石墨棒 */}
                  <rect x="138" y="88" width="20" height="92" rx="2" fill="#3a3530" />
                  {electrolyticId === "cucl2" && electrolyticResult.isElectrolyzing ? (
                    <rect x="136" y="122" width="24" height="58" rx="2" fill="#c46b3b" fillOpacity="0.88" />
                  ) : null}

                  {/* 阳极石墨棒 */}
                  <rect x="302" y="88" width="20" height="92" rx="2" fill="#3a3530" />

                  {/* 气泡可视化 */}
                  {electrolyticResult.isElectrolyzing ? (
                    <g data-testid="chem-electrolytic-bubbles">
                      {[120, 140, 160].map((by, i) => (
                        <circle key={`a-${i}`} cx={294 + (i % 2) * 34} cy={by} r="3.5" fill="#9eb83b" stroke="var(--ll-ink, #1e1b18)" strokeWidth="0.7" />
                      ))}
                      {electrolyticId === "brine"
                        ? [122, 142, 162].map((by, i) => (
                            <circle key={`c-${i}`} cx={130 + (i % 2) * 36} cy={by} r="3.2" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="1" />
                          ))
                        : null}
                    </g>
                  ) : null}

                  <text x="230" y="219" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                    {electrolyticResult.preset.overallEq}
                  </text>
                </svg>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Paper stock="paper" rules="none" seed="elec-cath" className="p-2.5 text-xs">
                  <div className="font-bold text-ink-you">阴极：{electrolyticResult.preset.cathodeHalfEq}</div>
                  <p className="mt-1 text-ink-soft">{electrolyticResult.preset.cathodeObservationZh}</p>
                </Paper>
                <Paper stock="paper" rules="none" seed="elec-anod" className="p-2.5 text-xs">
                  <div className="font-bold text-marker">阳极：{electrolyticResult.preset.anodeHalfEq}</div>
                  <p className="mt-1 text-ink-soft">{electrolyticResult.preset.anodeObservationZh}</p>
                </Paper>
              </div>
            </div>
          ) : null}
        </>
      }
      controls={
        subMode === "equilibrium" ? (
          <>
            <Paper stock="paper" rules="none" seed="eq-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">可逆反应体系与外界扰动（勒夏特列原理）</div>
              <div className="flex flex-wrap gap-1.5">
                {EQUILIBRIUM_REACTIONS.map((rxn) => (
                  <Button
                    key={rxn.id}
                    type="button"
                    size="sm"
                    variant={eqReactionId === rxn.id ? "secondary" : "outline"}
                    data-testid={`chem-eq-rxn-${rxn.id}`}
                    onClick={() => setEqReactionId(rxn.id)}
                    className="h-7 px-2 text-xs"
                  >
                    {rxn.titleZh}
                  </Button>
                ))}
              </div>
              <div className="space-y-1.5 border-t border-line-soft pt-2">
                <div className="text-xs font-medium text-ink">施加外界条件扰动（t₀ 时刻）</div>
                <div className="flex flex-wrap gap-1">
                  {PERTURBATION_BUTTONS.map((btn) => (
                    <Button
                      key={btn.id}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={perturbation === btn.id ? "secondary" : "outline"}
                      data-testid={`chem-eq-perturb-${btn.id}`}
                      onClick={() => setPerturbation(btn.id)}
                      className="h-6 px-2 text-xs"
                    >
                      {btn.label}
                    </Button>
                  ))}
                </div>
              </div>
            </Paper>

            <Paper stock="paper" rules="none" seed="eq-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">温度、压强与催化剂连续调节</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>反应温度 T（决定平衡常数 K）</span>
                  <span className="font-mono font-bold text-marker tabular-nums">{eqTempK} K</span>
                </div>
                <input
                  type="range"
                  min={250}
                  max={800}
                  step={10}
                  disabled={isReadonly}
                  value={eqTempK}
                  aria-label="调节反应温度"
                  onChange={(e) => setEqTempK(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-marker"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>体系压强 P</span>
                  <span className="font-mono font-bold text-ink-you tabular-nums">{eqPressureAtm.toFixed(1)} atm</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={10}
                  step={0.5}
                  disabled={isReadonly}
                  value={eqPressureAtm}
                  aria-label="调节体系压强"
                  onChange={(e) => setEqPressureAtm(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={isReadonly}
                variant={eqCatalyst ? "secondary" : "outline"}
                onClick={() => setEqCatalyst((v) => !v)}
                className="h-7 px-2.5 text-xs"
              >
                {eqCatalyst ? "催化剂：已加入（加速达到平衡）" : "加入催化剂"}
              </Button>
            </Paper>
          </>
        ) : subMode === "galvanic" ? (
          <>
            <Paper stock="paper" rules="none" seed="galv-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">电极组合与盐桥开关控制</div>
              <div className="flex flex-wrap gap-1.5">
                {GALVANIC_CELL_PRESETS.map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    size="sm"
                    variant={galvanicPair === p.id ? "secondary" : "outline"}
                    onClick={() => setGalvanicPair(p.id)}
                    className="h-7 px-2 text-xs"
                  >
                    {p.titleZh}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 border-t border-line-soft pt-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isReadonly}
                  variant={saltBridgeInserted ? "secondary" : "outline"}
                  onClick={() => setSaltBridgeInserted((v) => !v)}
                  className="h-7 px-2.5 text-xs"
                >
                  {saltBridgeInserted ? "盐桥：已插入" : "盐桥：已拔出"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={isReadonly}
                  variant={circuitClosed ? "secondary" : "outline"}
                  onClick={() => setCircuitClosed((v) => !v)}
                  className="h-7 px-2.5 text-xs"
                >
                  {circuitClosed ? "外电路：闭合" : "外电路：断开"}
                </Button>
              </div>
            </Paper>

            <Paper stock="paper" rules="none" seed="galv-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">电解液浓度（能斯特方程电动势调节）</div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>负极溶液浓度 [{galvanicResult.preset.anodeSymbol}²⁺]</span>
                  <span className="font-mono font-bold tabular-nums">{anodeConcM.toFixed(2)} mol/L</span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={2.0}
                  step={0.05}
                  disabled={isReadonly}
                  value={anodeConcM}
                  aria-label="调节负极溶液浓度"
                  onChange={(e) => setAnodeConcM(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>正极溶液浓度 [{galvanicResult.preset.cathodeSymbol}ⁿ⁺]</span>
                  <span className="font-mono font-bold tabular-nums">{cathodeConcM.toFixed(2)} mol/L</span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={2.0}
                  step={0.05}
                  disabled={isReadonly}
                  value={cathodeConcM}
                  aria-label="调节正极溶液浓度"
                  onChange={(e) => setCathodeConcM(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>
          </>
        ) : (
          <>
            <Paper stock="paper" rules="none" seed="elec-ctrl-left" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">电解质溶液选择</div>
              <div className="flex flex-wrap gap-1.5">
                {ELECTROLYTIC_CELL_PRESETS.map((c) => (
                  <Button
                    key={c.id}
                    type="button"
                    size="sm"
                    variant={electrolyticId === c.id ? "secondary" : "outline"}
                    onClick={() => setElectrolyticId(c.id)}
                    className="h-7 px-2.5 text-xs"
                  >
                    {c.titleZh}
                  </Button>
                ))}
              </div>
              <p className="text-xs leading-relaxed text-ink-soft">
                {electrolyticResult.preset.industrialNoteZh}
              </p>
            </Paper>

            <Paper stock="paper" rules="none" seed="elec-ctrl-right" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink">外接直流电源调节</span>
                <Button
                  type="button"
                  size="sm"
                  disabled={isReadonly}
                  variant={powerOn ? "secondary" : "outline"}
                  onClick={() => setPowerOn((v) => !v)}
                  className="h-6 px-2 text-xs"
                >
                  {powerOn ? "电源：通电" : "电源：断电"}
                </Button>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>直流电压（理论分解电压 ≥ {electrolyticResult.preset.minVoltageV} V）</span>
                  <span className="font-mono font-bold text-ink-you tabular-nums">
                    {appliedVoltageV.toFixed(1)} V
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={9}
                  step={0.5}
                  disabled={isReadonly}
                  value={appliedVoltageV}
                  aria-label="调节电解池直流电压"
                  onChange={(e) => setAppliedVoltageV(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>
          </>
        )
      }
    />
  );
}
