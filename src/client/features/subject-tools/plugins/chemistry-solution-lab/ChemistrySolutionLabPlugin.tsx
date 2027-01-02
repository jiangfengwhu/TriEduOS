import { useCallback, useMemo, useState } from "react";
import { AlertTriangle, Droplets, FlaskConical, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import {
  createDefaultChemistrySolutionLabState,
  deserializeChemistrySolutionLabState,
} from "../../state";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import type {
  ChemistrySolutionLabState,
  ChemistrySolutionTab,
  IndicatorId,
  SoluteId,
  SubjectToolContextProps,
  TitrationAnalyteId,
  TitrationTitrantId,
} from "../../types";
import {
  ANALYTE_PRESETS,
  calculateTitrationPH,
  generateTitrationCurve,
  getIndicatorVisual,
  INDICATOR_PRESETS,
  SOLUTE_PRESETS,
  solveSolutionConcentration,
} from "./solution-engine";
import { BalancingStoichiometryTab } from "./BalancingStoichiometryTab";
import { EquilibriumElectrochemTab } from "./EquilibriumElectrochemTab";
import { VseprPolarityTab } from "./VseprPolarityTab";

type ExtendedChemistryTab =
  | ChemistrySolutionTab
  | "balancing"
  | "vsepr"
  | "equilibrium";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

function fmtSci(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  return n.toExponential(2);
}

const CURVE_W = 340;
const CURVE_H = 220;
const CURVE_PAD_L = 36;
const CURVE_PAD_R = 16;
const CURVE_PAD_T = 16;
const CURVE_PAD_B = 30;

export function ChemistrySolutionLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<ChemistrySolutionLabState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<ChemistrySolutionLabState>(() =>
    deserializeChemistrySolutionLabState(initialState),
  );
  // 扩展实验 Tab 保存在插件内部 React state，完全向后兼容原有 ChemistrySolutionLabState
  const [extendedTab, setExtendedTab] = useState<ExtendedChemistryTab>(() => {
    if (
      initialState &&
      typeof initialState === "object" &&
      "activeTab" in initialState &&
      typeof initialState.activeTab === "string"
    ) {
      const rawTab = initialState.activeTab;
      if (rawTab === "balancing" || rawTab === "vsepr" || rawTab === "equilibrium") {
        return rawTab;
      }
    }
    return deserializeChemistrySolutionLabState(initialState).activeTab;
  });

  const updateState = useCallback(
    (updater: (prev: ChemistrySolutionLabState) => ChemistrySolutionLabState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  /* ---------------- 实验 A：酸碱滴定计算 ---------------- */
  const titrationResult = useMemo(
    () => calculateTitrationPH(state.titration),
    [state.titration],
  );

  const indicatorVisual = useMemo(
    () => getIndicatorVisual(state.titration.indicatorId, titrationResult.pH),
    [state.titration.indicatorId, titrationResult.pH],
  );

  const titrationCurve = useMemo(
    () => generateTitrationCurve(state.titration, 60, 120),
    [state.titration],
  );

  const curvePath = useMemo(() => {
    const plotW = CURVE_W - CURVE_PAD_L - CURVE_PAD_R;
    const plotH = CURVE_H - CURVE_PAD_T - CURVE_PAD_B;
    return titrationCurve
      .map((pt, idx) => {
        const x = CURVE_PAD_L + (pt.volMl / 60) * plotW;
        const y = CURVE_PAD_T + plotH - (pt.pH / 14) * plotH;
        return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  }, [titrationCurve]);

  /* ---------------- 实验 B：溶解度与浓度计算 ---------------- */
  const solResult = useMemo(
    () => solveSolutionConcentration(state.solubility),
    [state.solubility],
  );

  const handleSelectAnalyte = (analyteId: TitrationAnalyteId) => {
    if (isReadonly) return;
    const preset = ANALYTE_PRESETS.find((a) => a.id === analyteId) ?? ANALYTE_PRESETS[0];
    updateState((prev) => ({
      ...prev,
      titration: {
        ...prev.titration,
        analyteId,
        titrantId: preset.recommendedTitrant,
        titrantVolMl: 0,
        addedWaterMl: 0,
      },
    }));
  };

  const handleResetDefaults = () => {
    if (isReadonly) return;
    const def = createDefaultChemistrySolutionLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
  };

  const analyteMeta =
    ANALYTE_PRESETS.find((a) => a.id === state.titration.analyteId) ?? ANALYTE_PRESETS[0];
  const indicatorMeta =
    INDICATOR_PRESETS.find((i) => i.id === state.titration.indicatorId) ?? INDICATOR_PRESETS[0];

  return (
    <div className="space-y-4" data-testid="chemistry-solution-lab-plugin">
      {/* 顶部实验切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="化学交互实验全集">
          {(
            [
              { id: "titration", label: "1. 酸碱滴定与 pH" },
              { id: "solubility", label: "2. 溶液浓度与溶解度" },
              { id: "balancing", label: "3. 方程式配平与化学计量" },
              { id: "vsepr", label: "4. VSEPR 3D 构型与极性" },
              { id: "equilibrium", label: "5. 化学平衡与电化学" },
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
                data-testid={`chem-tab-${tab.id}`}
                onClick={() => {
                  setExtendedTab(tab.id);
                  if (tab.id === "titration" || tab.id === "solubility") {
                    updateState((prev) => ({
                      ...prev,
                      activeTab: tab.id as ChemistrySolutionTab,
                    }));
                  }
                }}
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

      {/* ================= 实验 A：酸碱中和滴定与 pH ================= */}
      {extendedTab === "titration" ? (
        <SubjectToolWorkspaceLayout
          testId="chem-titration-view"
          controlsTestId="chem-titration-controls"
          stage={
            <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[5fr_7fr]">
              {/* 左侧 SVG 滴定管与烧杯 */}
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 210 240"
                  role="img"
                  aria-label="酸碱中和滴定烧杯与指示剂显色画布"
                  data-testid="chem-titration-beaker-svg"
                  className="block h-auto w-full select-none"
                >
                  {/* 滴定管 */}
                  <rect
                    x="96"
                    y="12"
                    width="18"
                    height="72"
                    rx="2"
                    fill="var(--ll-paper, #f8f7f4)"
                    stroke="var(--ll-ink-muted, #463f38)"
                    strokeWidth="1.5"
                  />
                  {/* 滴定管液柱 */}
                  <rect
                    x="98"
                    y={16 + (state.titration.titrantVolMl / 60) * 56}
                    width="14"
                    height={Math.max(4, 64 - (state.titration.titrantVolMl / 60) * 56)}
                    fill="var(--ll-ink-you, #2b5b84)"
                    fillOpacity="0.35"
                  />
                  {/* 滴定管尖嘴与滴液 */}
                  <path d="M 101 84 L 105 98 L 109 84 Z" fill="var(--ll-ink-muted, #463f38)" />
                  {state.titration.titrantVolMl > 0 ? (
                    <circle cx="105" cy="108" r="3" fill="var(--ll-ink-you, #2b5b84)" />
                  ) : null}
                  <text x="122" y="34" fontSize="10" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                    {state.titration.titrantId === "naoh" ? "NaOH" : "HCl"}
                  </text>
                  <text x="122" y="48" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                    {fmt(state.titration.titrantVolMl, 1)} mL
                  </text>

                  {/* 烧杯内液体（高度随总体积变化，颜色随指示剂与 pH 实时变化） */}
                  {(() => {
                    const fillRatio = Math.min(0.92, Math.max(0.18, titrationResult.totalVolMl / 180));
                    const liqH = fillRatio * 96;
                    const liqY = 216 - liqH;
                    return (
                      <rect
                        x="42"
                        y={liqY}
                        width="126"
                        height={liqH}
                        rx="3"
                        fill={indicatorVisual.fillHex}
                        fillOpacity={indicatorVisual.opacity}
                      />
                    );
                  })()}

                  {/* 烧杯轮廓 */}
                  <path
                    d="M 38 118 L 38 214 Q 38 220 44 220 L 166 220 Q 172 220 172 214 L 172 118"
                    fill="none"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />

                  {/* pH 探头 */}
                  <rect x="148" y="102" width="8" height="72" rx="2" fill="var(--ll-ink, #1e1b18)" />
                  <rect
                    x="126"
                    y="76"
                    width="54"
                    height="24"
                    rx="3"
                    fill="var(--ll-paper, #f8f7f4)"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="153"
                    y="92"
                    textAnchor="middle"
                    fontSize="11"
                    fontFamily="var(--font-mono)"
                    fontWeight="700"
                    fill="var(--ll-ink, #1e1b18)"
                  >
                    pH {fmt(titrationResult.pH)}
                  </text>

                  {/* 指示剂颜色说明 */}
                  <text x="105" y="235" textAnchor="middle" fontSize="10" fontWeight="600" fill="var(--ll-ink-muted, #463f38)">
                    {indicatorMeta.labelZh}：{indicatorVisual.colorNameZh}
                  </text>
                </svg>
              </div>

              {/* 右侧 SVG pH 滴定曲线与等当点标定 */}
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox={`0 0 ${CURVE_W} ${CURVE_H}`}
                  role="img"
                  aria-label="酸碱滴定 pH 变化曲线与等当点标定"
                  data-testid="chem-titration-curve-svg"
                  className="block h-auto w-full select-none"
                >
                  {(() => {
                    const plotW = CURVE_W - CURVE_PAD_L - CURVE_PAD_R;
                    const plotH = CURVE_H - CURVE_PAD_T - CURVE_PAD_B;
                    const toX = (v: number) => CURVE_PAD_L + (Math.min(60, Math.max(0, v)) / 60) * plotW;
                    const toY = (ph: number) => CURVE_PAD_T + plotH - (ph / 14) * plotH;

                    return (
                      <>
                        {/* 坐标系网格 */}
                        {[0, 3.5, 7, 10.5, 14].map((ph) => (
                          <g key={`ph-${ph}`}>
                            <line
                              x1={CURVE_PAD_L}
                              y1={toY(ph)}
                              x2={CURVE_PAD_L + plotW}
                              y2={toY(ph)}
                              stroke={ph === 7 ? "var(--ll-green, #2f7d4d)" : "var(--ll-line-soft, #d5cfc4)"}
                              strokeWidth={ph === 7 ? "1.2" : "0.75"}
                              strokeDasharray={ph === 0 ? undefined : "3 3"}
                            />
                            <text
                              x={CURVE_PAD_L - 5}
                              y={toY(ph) + 3}
                              textAnchor="end"
                              fontSize="9"
                              fontFamily="var(--font-mono)"
                              fill="var(--ll-ink-muted, #463f38)"
                            >
                              {ph}
                            </text>
                          </g>
                        ))}
                        {[0, 15, 30, 45, 60].map((v) => (
                          <g key={`v-${v}`}>
                            <line
                              x1={toX(v)}
                              y1={CURVE_PAD_T}
                              x2={toX(v)}
                              y2={CURVE_PAD_T + plotH}
                              stroke="var(--ll-line-soft, #d5cfc4)"
                              strokeWidth={v === 0 ? "1.4" : "0.75"}
                              strokeDasharray={v === 0 ? undefined : "3 3"}
                            />
                            <text
                              x={toX(v)}
                              y={CURVE_PAD_T + plotH + 14}
                              textAnchor="middle"
                              fontSize="9"
                              fontFamily="var(--font-mono)"
                              fill="var(--ll-ink-muted, #463f38)"
                            >
                              {v}mL
                            </text>
                          </g>
                        ))}

                        {/* 滴定曲线 */}
                        <path
                          d={curvePath}
                          fill="none"
                          stroke="var(--ll-ink-you, #2b5b84)"
                          strokeWidth="2.4"
                          strokeLinejoin="round"
                        />

                        {/* 等当点标定 */}
                        {titrationResult.equivalenceVolMl !== null &&
                        titrationResult.equivalencePH !== null &&
                        titrationResult.equivalenceVolMl <= 60 ? (
                          <g>
                            <line
                              x1={toX(titrationResult.equivalenceVolMl)}
                              y1={CURVE_PAD_T}
                              x2={toX(titrationResult.equivalenceVolMl)}
                              y2={CURVE_PAD_T + plotH}
                              stroke="var(--ll-marker, #d96b38)"
                              strokeWidth="1.2"
                              strokeDasharray="4 3"
                            />
                            <circle
                              cx={toX(titrationResult.equivalenceVolMl)}
                              cy={toY(titrationResult.equivalencePH)}
                              r="4.5"
                              fill="var(--ll-marker, #d96b38)"
                            />
                            <text
                              x={toX(titrationResult.equivalenceVolMl) + 6}
                              y={toY(titrationResult.equivalencePH) - 6}
                              fontSize="9.5"
                              fontFamily="var(--font-mono)"
                              fontWeight="700"
                              fill="var(--ll-marker, #d96b38)"
                            >
                              等当点 ({fmt(titrationResult.equivalenceVolMl, 1)}mL, pH {fmt(titrationResult.equivalencePH)})
                            </text>
                          </g>
                        ) : null}

                        {/* 当前滴定体积点 */}
                        <circle
                          cx={toX(state.titration.titrantVolMl)}
                          cy={toY(titrationResult.pH)}
                          r="5.5"
                          fill="var(--ll-red, #c94a3c)"
                          stroke="var(--ll-paper, #f8f7f4)"
                          strokeWidth="1.5"
                        />
                      </>
                    );
                  })()}
                </svg>
              </div>
            </div>

            {/* 实时 pH 与离子浓度读数 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Paper stock="paper" rules="none" seed="tit-ph" className="p-2.5">
                <div className="text-xs text-ink-muted">当前 pH 值</div>
                <div
                  data-testid="chem-titration-ph"
                  className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums"
                >
                  {fmt(titrationResult.pH)}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="tit-h" className="p-2.5">
                <div className="text-xs text-ink-muted">[H⁺] (mol/L)</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-ink tabular-nums">
                  {fmtSci(titrationResult.hPlusM)}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="tit-oh" className="p-2.5">
                <div className="text-xs text-ink-muted">[OH⁻] (mol/L)</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-ink tabular-nums">
                  {fmtSci(titrationResult.ohMinusM)}
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="tit-acid" className="p-2.5">
                <div className="text-xs text-ink-muted">溶液酸碱性 / 总体积</div>
                <div className="mt-0.5 text-xs font-bold text-marker tabular-nums">
                  {titrationResult.acidityLabelZh} · {fmt(titrationResult.totalVolMl, 0)} mL
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：待测液、滴定剂与酸碱指示剂选择 */}
            <Paper stock="paper" rules="none" seed="tit-ctrl-left" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                  <FlaskConical className="size-3.5 text-ink-you" />
                  <span>待测液与指示剂选择</span>
                </span>
                <Badge variant="outline" className="font-mono text-xs">
                  {analyteMeta.formula}
                </Badge>
              </div>

              <div className="flex flex-wrap gap-1">
                {ANALYTE_PRESETS.map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    disabled={isReadonly}
                    variant={state.titration.analyteId === item.id ? "secondary" : "outline"}
                    data-testid={`chem-analyte-${item.id}`}
                    onClick={() => handleSelectAnalyte(item.id)}
                    className="h-6 px-2 text-xs"
                  >
                    {item.labelZh}
                  </Button>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                <span className="text-xs font-medium text-ink">滴定剂</span>
                <div className="flex gap-1">
                  {(
                    [
                      { id: "naoh", label: "NaOH 强碱" },
                      { id: "hcl", label: "HCl 强酸" },
                    ] as const
                  ).map((t) => (
                    <Button
                      key={t.id}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={state.titration.titrantId === t.id ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          titration: { ...prev.titration, titrantId: t.id as TitrationTitrantId },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {t.label}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-line-soft pt-2">
                <div className="text-xs font-medium text-ink">酸碱指示剂</div>
                <div className="flex flex-wrap gap-1">
                  {INDICATOR_PRESETS.map((ind) => (
                    <Button
                      key={ind.id}
                      type="button"
                      size="sm"
                      disabled={isReadonly}
                      variant={state.titration.indicatorId === ind.id ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          titration: { ...prev.titration, indicatorId: ind.id as IndicatorId },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      {ind.labelZh}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-ink-muted">{indicatorMeta.rangeNoteZh}</p>
              </div>
            </Paper>

            {/* 右卡：滴定剂体积与稀释水量滑块 */}
            <Paper stock="paper" rules="none" seed="tit-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">滴定体积与稀释调节</div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>滴定剂滴加体积 V</span>
                  <span className="font-mono font-bold text-ink-you tabular-nums">
                    {fmt(state.titration.titrantVolMl, 1)} mL
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={60}
                  step={0.5}
                  disabled={isReadonly}
                  value={state.titration.titrantVolMl}
                  aria-label="调节滴定剂体积"
                  data-testid="chem-titrant-vol-slider"
                  onChange={(e) => {
                    const titrantVolMl = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      titration: { ...prev.titration, titrantVolMl },
                    }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
                {titrationResult.equivalenceVolMl !== null ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((prev) => ({
                          ...prev,
                          titration: {
                            ...prev.titration,
                            titrantVolMl: Math.min(60, Number(titrationResult.equivalenceVolMl!.toFixed(1))),
                          },
                        }))
                      }
                      className="h-6 px-2 text-xs"
                    >
                      跳转等当点 ({fmt(titrationResult.equivalenceVolMl, 1)} mL)
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="space-y-1 border-t border-line-soft pt-2">
                <div className="flex justify-between text-xs">
                  <span>加水稀释体积</span>
                  <span className="font-mono font-bold tabular-nums">+{state.titration.addedWaterMl} mL</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={isReadonly}
                  value={state.titration.addedWaterMl}
                  aria-label="调节加水稀释体积"
                  onChange={(e) => {
                    const addedWaterMl = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      titration: { ...prev.titration, addedWaterMl },
                    }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= 实验 B：溶液浓度配比与溶解度 ================= */}
      {extendedTab === "solubility" ? (
        <SubjectToolWorkspaceLayout
          testId="chem-solubility-view"
          controlsTestId="chem-solubility-controls"
          stage={
            <>
            {solResult.isSaturated ? (
              <div
                role="alert"
                data-testid="chem-saturated-alert"
                className="flex items-center gap-2 rounded-sm border border-marker/60 bg-marker/15 p-2.5 text-xs font-bold text-marker"
              >
                <AlertTriangle className="size-4 shrink-0" />
                <span>
                  已达 20°C 饱和浓度上限（{fmt(solResult.saturationMolarityM)} mol/L），底部已析出未溶晶体{" "}
                  {fmt(solResult.precipitateMassG, 1)} g！
                </span>
              </div>
            ) : null}

            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 460 240"
                role="img"
                aria-label="溶液摩尔浓度与过饱和晶体析出烧杯仿真"
                data-testid="chem-solubility-svg"
                className="block h-auto w-full select-none"
              >
                {/* 烧杯液体 */}
                {(() => {
                  const liqH = 40 + state.solubility.solventVolL * 130;
                  const liqY = 212 - liqH;
                  const crystalH =
                    solResult.precipitateMassG > 0
                      ? Math.min(34, 8 + Math.sqrt(solResult.precipitateMassG) * 2.4)
                      : 0;
                  return (
                    <>
                      <rect
                        x="130"
                        y={liqY}
                        width="200"
                        height={liqH}
                        rx="4"
                        fill={solResult.solute.solutionHex}
                        fillOpacity={solResult.visualOpacity}
                      />

                      {/* 过饱和底部未溶晶体析出层 */}
                      {crystalH > 0 ? (
                        <g data-testid="chem-precipitate-crystals">
                          <polygon
                            points={`136,210 170,${210 - crystalH * 0.7} 215,${210 - crystalH} 265,${210 - crystalH * 0.85} 324,210`}
                            fill={solResult.solute.crystalHex}
                            fillOpacity="0.9"
                            stroke="var(--ll-ink, #1e1b18)"
                            strokeWidth="1"
                          />
                          {[165, 195, 225, 255, 285].map((cx, i) => (
                            <rect
                              key={cx}
                              x={cx}
                              y={204 - (i % 2 === 0 ? crystalH * 0.45 : crystalH * 0.25)}
                              width="7"
                              height="7"
                              transform={`rotate(${15 + i * 12} ${cx} 204)`}
                              fill={solResult.solute.crystalHex}
                              stroke="var(--ll-paper, #f8f7f4)"
                              strokeWidth="0.7"
                            />
                          ))}
                        </g>
                      ) : null}

                      {/* 液面刻度标签 */}
                      <text
                        x="344"
                        y={liqY + 12}
                        fontSize="11"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--ll-ink, #1e1b18)"
                      >
                        V = {fmt(state.solubility.solventVolL, 2)} L
                      </text>
                    </>
                  );
                })()}

                {/* 烧杯主体刻度 */}
                <path
                  d="M 126 42 L 126 208 Q 126 216 134 216 L 326 216 Q 334 216 334 208 L 334 42"
                  fill="none"
                  stroke="var(--ll-ink, #1e1b18)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
                {[0.25, 0.5, 0.75, 1.0].map((v) => {
                  const y = 212 - (40 + v * 130);
                  return (
                    <g key={v}>
                      <line x1="126" y1={y} x2="140" y2={y} stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.4" />
                      <text x="118" y={y + 3} textAnchor="end" fontSize="9.5" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                        {fmt(v, 2)}L
                      </text>
                    </g>
                  );
                })}

                <text x="230" y="26" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                  {solResult.solute.labelZh} ({solResult.solute.formula}) · {solResult.solute.colorDescZh}
                </text>
                <text x="230" y="234" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                  20°C 溶解度上限：{solResult.solute.solubility20CPer100Ml} g / 100 mL 水
                </text>
              </svg>
            </div>

            {/* 浓度指标卡片 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Paper stock="paper" rules="none" seed="sol-c" className="p-2.5">
                <div className="text-xs text-ink-muted">物质的量浓度 c</div>
                <div
                  data-testid="chem-solubility-molarity"
                  className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums"
                >
                  {fmt(solResult.molarityM)} mol/L
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="sol-w" className="p-2.5">
                <div className="text-xs text-ink-muted">溶质质量分数 w</div>
                <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                  {fmt(solResult.massFractionPct, 1)}%
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="sol-dis" className="p-2.5">
                <div className="text-xs text-ink-muted">已溶解质量</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">
                  {fmt(solResult.dissolvedMassG, 1)} g
                </div>
              </Paper>
              <Paper stock="paper" rules="none" seed="sol-ppt" className="p-2.5">
                <div className="text-xs text-ink-muted">未溶析出晶体</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">
                  {fmt(solResult.precipitateMassG, 1)} g
                </div>
              </Paper>
            </div>
            </>
          }
          controls={
            <>
            {/* 左卡：溶质选择与配比滑块 */}
            <Paper stock="paper" rules="none" seed="sol-ctrl-left" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                  <Droplets className="size-3.5 text-ink-you" />
                  <span>溶质与配比参数</span>
                </span>
                <Badge variant={solResult.isSaturated ? "secondary" : "outline"} className="text-xs">
                  {solResult.isSaturated ? "饱和（晶体析出）" : `饱和度 ${fmt(solResult.saturationRatio * 100, 0)}%`}
                </Badge>
              </div>

              <div className="flex flex-wrap gap-1">
                {SOLUTE_PRESETS.map((s) => (
                  <Button
                    key={s.id}
                    type="button"
                    size="sm"
                    disabled={isReadonly}
                    variant={state.solubility.soluteId === s.id ? "secondary" : "outline"}
                    data-testid={`chem-solute-${s.id}`}
                    onClick={() =>
                      updateState((prev) => ({
                        ...prev,
                        solubility: { ...prev.solubility, soluteId: s.id as SoluteId },
                      }))
                    }
                    className="h-6 px-2 text-xs"
                  >
                    {s.labelZh} {s.formula}
                  </Button>
                ))}
              </div>

              <div className="space-y-1 border-t border-line-soft pt-2">
                <div className="flex justify-between text-xs">
                  <span>加入溶质物质的量 n</span>
                  <span className="font-mono font-bold tabular-nums">
                    {fmt(state.solubility.soluteMoles, 2)} mol（{fmt(solResult.addedMassG, 1)} g）
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2.0}
                  step={0.05}
                  disabled={isReadonly}
                  value={state.solubility.soluteMoles}
                  aria-label="调节溶质物质的量"
                  data-testid="chem-solute-moles-slider"
                  onChange={(e) => {
                    const soluteMoles = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      solubility: { ...prev.solubility, soluteMoles },
                    }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>溶剂（水）体积 V</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(state.solubility.solventVolL, 2)} L</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  disabled={isReadonly}
                  value={state.solubility.solventVolL}
                  aria-label="调节溶剂体积"
                  onChange={(e) => {
                    const solventVolL = Number(e.target.value);
                    updateState((prev) => ({
                      ...prev,
                      solubility: { ...prev.solubility, solventVolL },
                    }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>
            </Paper>

            {/* 右卡：溶解度物性参考参数 */}
            <Paper stock="paper" rules="none" seed="sol-ctrl-right" className="space-y-3 p-3.5">
              <div className="text-xs font-bold text-ink">20°C 溶解度与饱和态参考</div>
              <div className="space-y-1.5 text-xs text-ink-muted tabular-nums">
                <div className="flex justify-between">
                  <span>摩尔质量 M</span>
                  <span className="font-mono text-ink">{fmt(solResult.solute.molarMassGPerMol)} g/mol</span>
                </div>
                <div className="flex justify-between">
                  <span>当前水量最大可溶质量</span>
                  <span className="font-mono text-ink">{fmt(solResult.maxDissolvedMassG, 1)} g</span>
                </div>
                <div className="flex justify-between">
                  <span>20°C 饱和摩尔浓度</span>
                  <span className="font-mono text-ink-you">{fmt(solResult.saturationMolarityM)} mol/L</span>
                </div>
              </div>
            </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= 实验 C：化学方程式配平与化学计量 ================= */}
      {extendedTab === "balancing" ? <BalancingStoichiometryTab isReadonly={isReadonly} /> : null}

      {/* ================= 实验 D：分子空间构型（VSEPR）与键极性 ================= */}
      {extendedTab === "vsepr" ? <VseprPolarityTab isReadonly={isReadonly} /> : null}

      {/* ================= 实验 E：化学平衡（勒夏特列）与原电池/电解池 ================= */}
      {extendedTab === "equilibrium" ? <EquilibriumElectrochemTab isReadonly={isReadonly} /> : null}
    </div>
  );
}

export default ChemistrySolutionLabPlugin;
