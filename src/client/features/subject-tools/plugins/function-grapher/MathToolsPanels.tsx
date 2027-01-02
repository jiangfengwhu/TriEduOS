import { useMemo, useState } from "react";
import { BarChart3, ChevronDown, ChevronUp, Grid2X2, Keyboard, Plus, Table2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  binomialPmf,
  binomialRangeProbability,
  generateFunctionTable,
  matrixAdd,
  matrixDeterminant,
  matrixInverse,
  matrixMultiply,
  matrixScale,
  matrixSubtract,
  matrixTranspose,
  normalPdf,
  normalRangeProbability,
  type MatrixData,
  type RegressionModelType,
  type RegressionResult,
  type ScatterPoint,
} from "./stats-matrix-engine";

/* ==========================================================================
 * 1. 站内折叠式数学符号软键盘
 * ========================================================================== */

export interface MathSoftKeyboardProps {
  onInsert: (snippet: string) => void;
  disabled?: boolean;
}

const SOFT_KEYS: readonly { label: string; snippet: string; title: string }[] = [
  { label: "x²", snippet: "^2", title: "平方" },
  { label: "√", snippet: "sqrt(", title: "平方根" },
  { label: "a/b", snippet: "()/( )", title: "分数" },
  { label: "|x|", snippet: "abs(", title: "绝对值" },
  { label: "π", snippet: "pi", title: "圆周率 π" },
  { label: "≤", snippet: " <= ", title: "小于等于" },
  { label: "≥", snippet: " >= ", title: "大于等于" },
  { label: "sin", snippet: "sin(", title: "正弦" },
  { label: "cos", snippet: "cos(", title: "余弦" },
  { label: "tan", snippet: "tan(", title: "正切" },
  { label: "ln", snippet: "ln(", title: "自然对数" },
  { label: "log", snippet: "log(", title: "常用对数" },
  { label: "∑", snippet: "sum(k, 1, 5, k)", title: "求和 ∑" },
  { label: "{分段}", snippet: "{x < 0: -x, x >= 0: x^2}", title: "分段函数模板" },
];

export function MathSoftKeyboard({ onInsert, disabled }: MathSoftKeyboardProps) {
  const [expanded, setExpanded] = useState(true);

  return (
    <div
      data-testid="fg-soft-keyboard"
      className="rounded-sm border border-line-soft bg-paper-shade/35 p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
          <Keyboard className="size-3.5 text-ink-you" />
          <span>数学符号软键盘（点击插入当前焦点输入框）</span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="fg-soft-keyboard-toggle"
          onClick={() => setExpanded((v) => !v)}
          className="h-6 gap-1 px-2 text-xs"
        >
          {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          <span>{expanded ? "收起" : "展开"}</span>
        </Button>
      </div>
      {expanded ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {SOFT_KEYS.map((item) => (
            <Button
              key={item.label}
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              title={item.title}
              data-testid={`fg-softkey-${item.label}`}
              onMouseDown={(e) => {
                // 防止按钮抢走输入框焦点
                e.preventDefault();
              }}
              onClick={() => onInsert(item.snippet)}
              className="h-7 px-2 font-mono text-xs"
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ==========================================================================
 * 2. 交互式数据表与统计回归拟合面板
 * ========================================================================== */

export interface DataTableRegressionPanelProps {
  curves: Array<{ id: string; label: string; evalCartesian: ((x: number) => number) | null }>;
  scatterPoints: ScatterPoint[];
  onChangeScatterPoints: (next: ScatterPoint[]) => void;
  showScatter: boolean;
  onToggleScatter: () => void;
  regressionModel: RegressionModelType | null;
  onSelectRegressionModel: (model: RegressionModelType | null) => void;
  regressionResult: RegressionResult | null;
  isReadonly: boolean;
}

export function DataTableRegressionPanel({
  curves,
  scatterPoints,
  onChangeScatterPoints,
  showScatter,
  onToggleScatter,
  regressionModel,
  onSelectRegressionModel,
  regressionResult,
  isReadonly,
}: DataTableRegressionPanelProps) {
  const explicitCurves = curves.filter((c) => c.evalCartesian !== null);
  const [selectedCurveId, setSelectedCurveId] = useState<string>(explicitCurves[0]?.id ?? "");
  const [tableStart, setTableStart] = useState(-3);
  const [tableEnd, setTableEnd] = useState(3);
  const [tableStep, setTableStep] = useState(1);

  const activeCurve =
    explicitCurves.find((c) => c.id === selectedCurveId) ?? explicitCurves[0] ?? null;

  const generatedTable = useMemo(() => {
    if (!activeCurve?.evalCartesian) return [];
    return generateFunctionTable(activeCurve.evalCartesian, tableStart, tableEnd, tableStep, 25);
  }, [activeCurve, tableStart, tableEnd, tableStep]);

  const handleLoadTableToScatter = () => {
    if (isReadonly || generatedTable.length === 0) return;
    const pts: ScatterPoint[] = generatedTable
      .filter((r) => r.y !== null)
      .map((r, idx) => ({
        id: `tbl-${Date.now()}-${idx}`,
        x: r.x,
        y: Number(r.y!.toFixed(3)),
      }));
    onChangeScatterPoints(pts);
  };

  return (
    <Paper
      stock="paper"
      rules="none"
      seed="fg-data-regression"
      data-testid="fg-data-regression-panel"
      className="space-y-3 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Table2 className="size-4 text-ink-you" />
          <h5 className="font-hand text-base font-bold text-ink">数据表与统计回归拟合</h5>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={showScatter ? "secondary" : "outline"}
            data-testid="fg-toggle-scatter-btn"
            onClick={onToggleScatter}
            className="h-6 px-2 text-xs"
          >
            {showScatter ? "画布已叠加散点" : "在坐标系显示散点"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* 左栏：函数数值表一键生成 */}
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-ink">函数 x / f(x) 数值表</span>
            {activeCurve && !isReadonly ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="fg-import-table-to-scatter-btn"
                onClick={handleLoadTableToScatter}
                className="h-6 px-2 text-xs"
              >
                导入至散点表
              </Button>
            ) : null}
          </div>

          {explicitCurves.length === 0 ? (
            <p className="text-xs text-ink-muted">当前无显式函数 y=f(x)，可直接在右侧编辑散点数据。</p>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-1.5">
                <select
                  aria-label="选择生成数值表的函数"
                  value={activeCurve?.id ?? ""}
                  onChange={(e) => setSelectedCurveId(e.target.value)}
                  className="col-span-2 h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
                >
                  {explicitCurves.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <Input
                  type="number"
                  step="0.5"
                  aria-label="起始 x"
                  value={tableStart}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setTableStart(v);
                  }}
                  className="h-7 font-mono text-xs"
                />
                <Input
                  type="number"
                  step="0.5"
                  aria-label="结束 x"
                  value={tableEnd}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setTableEnd(v);
                  }}
                  className="h-7 font-mono text-xs"
                />
              </div>
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>步长 Δx:</span>
                <Input
                  type="number"
                  step="0.25"
                  min="0.1"
                  aria-label="步长"
                  value={tableStep}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0.1) setTableStep(v);
                  }}
                  className="h-6 w-20 font-mono text-xs"
                />
              </div>
              <ScrollCueContainer
                direction="vertical"
                showScrollButtons={false}
                className="max-h-40 rounded-sm border border-line-soft bg-paper"
              >
                <table className="w-full text-left font-mono text-xs tabular-nums">
                  <thead className="border-b border-line-soft bg-paper-shade/50 text-ink-muted">
                    <tr>
                      <th className="px-2 py-1">x</th>
                      <th className="px-2 py-1">f(x)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {generatedTable.map((row) => (
                      <tr key={row.x} className="border-b border-line-soft/60 last:border-b-0">
                        <td className="px-2 py-0.5 text-ink">{row.x}</td>
                        <td className="px-2 py-0.5 text-ink-soft">
                          {row.y !== null ? row.y.toFixed(4) : "未定义"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollCueContainer>
            </>
          )}
        </div>

        {/* 右栏：自由编辑散点表与回归拟合 */}
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-ink">散点数据表 (xᵢ, yᵢ) 与回归引擎</span>
            {!isReadonly ? (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="fg-add-scatter-row-btn"
                  onClick={() =>
                    onChangeScatterPoints([
                      ...scatterPoints,
                      {
                        id: `sp-${Date.now()}`,
                        x: scatterPoints.length > 0 ? scatterPoints[scatterPoints.length - 1].x + 1 : 0,
                        y: 1,
                      },
                    ])
                  }
                  className="h-6 gap-1 px-2 text-xs"
                >
                  <Plus className="size-3" />
                  <span>加点</span>
                </Button>
              </div>
            ) : null}
          </div>

          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            className="max-h-36"
            viewportClassName="space-y-1"
          >
            {scatterPoints.map((pt, idx) => (
              <div key={pt.id} className="flex items-center gap-1.5">
                <span className="w-6 font-mono text-xs text-ink-muted">#{idx + 1}</span>
                <Input
                  type="number"
                  step="0.5"
                  readOnly={isReadonly}
                  aria-label={`散点 ${idx + 1} x`}
                  value={pt.x}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v)) return;
                    onChangeScatterPoints(
                      scatterPoints.map((item) => (item.id === pt.id ? { ...item, x: v } : item)),
                    );
                  }}
                  className="h-6 flex-1 font-mono text-xs"
                />
                <Input
                  type="number"
                  step="0.5"
                  readOnly={isReadonly}
                  aria-label={`散点 ${idx + 1} y`}
                  value={pt.y}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v)) return;
                    onChangeScatterPoints(
                      scatterPoints.map((item) => (item.id === pt.id ? { ...item, y: v } : item)),
                    );
                  }}
                  className="h-6 flex-1 font-mono text-xs"
                />
                {!isReadonly && scatterPoints.length > 2 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="删除散点"
                    onClick={() =>
                      onChangeScatterPoints(scatterPoints.filter((item) => item.id !== pt.id))
                    }
                    className="size-6 p-0 text-red"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                ) : null}
              </div>
            ))}
          </ScrollCueContainer>

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {(
              [
                { id: "linear", label: "线性回归" },
                { id: "quadratic", label: "二次回归" },
                { id: "exponential", label: "指数回归" },
              ] as const
            ).map((m) => (
              <Button
                key={m.id}
                type="button"
                size="sm"
                variant={regressionModel === m.id ? "secondary" : "outline"}
                data-testid={`fg-reg-${m.id}-btn`}
                onClick={() =>
                  onSelectRegressionModel(regressionModel === m.id ? null : m.id)
                }
                className="h-6 px-2 text-xs"
              >
                {m.label}
              </Button>
            ))}
          </div>

          {regressionResult ? (
            regressionResult.ok ? (
              <div
                data-testid="fg-regression-result"
                className="rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums"
              >
                <div className="font-bold">{regressionResult.equation}</div>
                <div className="text-ink-muted">
                  决定系数 R² = {regressionResult.r2.toFixed(5)}
                </div>
              </div>
            ) : (
              <div className="text-xs text-red" data-testid="fg-regression-error">
                {regressionResult.error}
              </div>
            )
          ) : null}
        </div>
      </div>
    </Paper>
  );
}

/* ==========================================================================
 * 3. 概率分布面板（正态分布 N(μ, σ²) & 二项分布 B(n, p)）
 * ========================================================================== */

const PROB_SVG_W = 460;
const PROB_SVG_H = 190;

export function ProbabilityDistributionPanel() {
  const [distType, setDistType] = useState<"normal" | "binomial">("normal");
  const [mean, setMean] = useState(0);
  const [stdDev, setStdDev] = useState(1);
  const [nTrials, setNTrials] = useState(12);
  const [probP, setProbP] = useState(0.5);
  const [rangeA, setRangeA] = useState(-1);
  const [rangeB, setRangeB] = useState(1);

  const probValue = useMemo(() => {
    if (distType === "normal") {
      return normalRangeProbability(rangeA, rangeB, mean, stdDev);
    }
    return binomialRangeProbability(rangeA, rangeB, nTrials, probP);
  }, [distType, mean, stdDev, nTrials, probP, rangeA, rangeB]);

  const normalVisual = useMemo(() => {
    if (distType !== "normal") return null;
    const xMin = mean - 4 * stdDev;
    const xMax = mean + 4 * stdDev;
    const peak = normalPdf(mean, mean, stdDev);
    const padL = 28;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = PROB_SVG_W - padL - padR;
    const plotH = PROB_SVG_H - padT - padB;
    const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * plotW;
    const sy = (y: number) => padT + plotH - (y / (peak * 1.12)) * plotH;

    const curvePts: string[] = [];
    const samples = 140;
    for (let i = 0; i <= samples; i += 1) {
      const x = xMin + (i / samples) * (xMax - xMin);
      const y = normalPdf(x, mean, stdDev);
      curvePts.push(`${i === 0 ? "M" : "L"}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`);
    }

    const lo = Math.max(xMin, Math.min(rangeA, rangeB));
    const hi = Math.min(xMax, Math.max(rangeA, rangeB));
    const shadePts: string[] = [];
    if (hi > lo) {
      shadePts.push(`M${sx(lo).toFixed(1)},${sy(0).toFixed(1)}`);
      const sSteps = 80;
      for (let i = 0; i <= sSteps; i += 1) {
        const x = lo + (i / sSteps) * (hi - lo);
        const y = normalPdf(x, mean, stdDev);
        shadePts.push(`L${sx(x).toFixed(1)},${sy(y).toFixed(1)}`);
      }
      shadePts.push(`L${sx(hi).toFixed(1)},${sy(0).toFixed(1)} Z`);
    }

    const ticks = [-3, -2, -1, 0, 1, 2, 3].map((k) => ({
      val: Number((mean + k * stdDev).toFixed(2)),
      x: sx(mean + k * stdDev),
    }));

    return {
      curvePath: curvePts.join(" "),
      shadePath: shadePts.join(" "),
      baseY: sy(0),
      ticks,
    };
  }, [distType, mean, stdDev, rangeA, rangeB]);

  const binomialBars = useMemo(() => {
    if (distType !== "binomial") return [];
    const padL = 28;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = PROB_SVG_W - padL - padR;
    const plotH = PROB_SVG_H - padT - padB;
    const pmfs = Array.from({ length: nTrials + 1 }, (_, k) => binomialPmf(k, nTrials, probP));
    const maxP = Math.max(0.05, ...pmfs);
    const barSlot = plotW / (nTrials + 1);
    const barW = Math.max(4, Math.min(22, barSlot * 0.72));
    const lo = Math.min(rangeA, rangeB);
    const hi = Math.max(rangeA, rangeB);

    return pmfs.map((p, k) => {
      const h = (p / (maxP * 1.12)) * plotH;
      return {
        k,
        p,
        x: padL + k * barSlot + (barSlot - barW) / 2,
        y: padT + plotH - h,
        w: barW,
        h,
        inRange: k >= lo - 1e-9 && k <= hi + 1e-9,
        baseY: padT + plotH,
      };
    });
  }, [distType, nTrials, probP, rangeA, rangeB]);

  const handleSwitchDist = (next: "normal" | "binomial") => {
    setDistType(next);
    if (next === "normal") {
      setRangeA(mean - stdDev);
      setRangeB(mean + stdDev);
    } else {
      setRangeA(Math.max(0, Math.floor(nTrials * probP) - 2));
      setRangeB(Math.min(nTrials, Math.ceil(nTrials * probP) + 2));
    }
  };

  return (
    <Paper
      stock="paper"
      rules="none"
      seed="fg-prob-dist"
      data-testid="fg-probability-panel"
      className="space-y-3 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="size-4 text-ink-you" />
          <h5 className="font-hand text-base font-bold text-ink">概率分布与区间概率</h5>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={distType === "normal" ? "secondary" : "outline"}
            data-testid="fg-prob-normal-btn"
            onClick={() => handleSwitchDist("normal")}
            className="h-6 px-2 text-xs"
          >
            正态分布 N(μ, σ²)
          </Button>
          <Button
            type="button"
            size="sm"
            variant={distType === "binomial" ? "secondary" : "outline"}
            data-testid="fg-prob-binomial-btn"
            onClick={() => handleSwitchDist("binomial")}
            className="h-6 px-2 text-xs"
          >
            二项分布 B(n, p)
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* 图表区 */}
        <div className="overflow-hidden rounded-sm border border-line-soft bg-paper p-2">
          <svg
            viewBox={`0 0 ${PROB_SVG_W} ${PROB_SVG_H}`}
            data-testid="fg-prob-svg"
            className="mx-auto block h-44 w-full"
          >
            {distType === "normal" && normalVisual ? (
              <>
                <line
                  x1={24}
                  y1={normalVisual.baseY}
                  x2={PROB_SVG_W - 10}
                  y2={normalVisual.baseY}
                  stroke="var(--ll-ink, #23201c)"
                  strokeWidth={1.1}
                />
                {normalVisual.shadePath ? (
                  <path
                    d={normalVisual.shadePath}
                    fill="var(--ll-ink-you, #2b5b84)"
                    fillOpacity={0.28}
                  />
                ) : null}
                <path
                  d={normalVisual.curvePath}
                  fill="none"
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth={2}
                />
                {normalVisual.ticks.map((t, idx) => (
                  <text
                    key={idx}
                    x={t.x}
                    y={normalVisual.baseY + 14}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill="var(--ll-ink-muted, #6f6a60)"
                    className="font-mono"
                  >
                    {t.val}
                  </text>
                ))}
              </>
            ) : (
              <>
                <line
                  x1={24}
                  y1={PROB_SVG_H - 26}
                  x2={PROB_SVG_W - 10}
                  y2={PROB_SVG_H - 26}
                  stroke="var(--ll-ink, #23201c)"
                  strokeWidth={1.1}
                />
                {binomialBars.map((bar) => (
                  <g key={bar.k}>
                    <rect
                      x={bar.x}
                      y={bar.y}
                      width={bar.w}
                      height={Math.max(1, bar.h)}
                      rx={1.5}
                      fill={
                        bar.inRange
                          ? "var(--ll-ink-you, #2b5b84)"
                          : "var(--ll-line-soft, #d4cec2)"
                      }
                      fillOpacity={bar.inRange ? 0.8 : 0.6}
                    />
                    {nTrials <= 16 || bar.k % 2 === 0 ? (
                      <text
                        x={bar.x + bar.w / 2}
                        y={bar.baseY + 13}
                        textAnchor="middle"
                        fontSize={9}
                        fill="var(--ll-ink-muted, #6f6a60)"
                        className="font-mono"
                      >
                        {bar.k}
                      </text>
                    ) : null}
                  </g>
                ))}
              </>
            )}
          </svg>
        </div>

        {/* 参数与区间控制 */}
        <div className="space-y-2.5">
          {distType === "normal" ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-xs">
                <span className="font-mono text-ink-soft">均值 μ = {mean}</span>
                <input
                  type="range"
                  min={-5}
                  max={5}
                  step={0.5}
                  value={mean}
                  onChange={(e) => setMean(Number(e.target.value))}
                  className="w-full accent-ink-you"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-mono text-ink-soft">标准差 σ = {stdDev}</span>
                <input
                  type="range"
                  min={0.5}
                  max={4}
                  step={0.25}
                  value={stdDev}
                  onChange={(e) => setStdDev(Number(e.target.value))}
                  className="w-full accent-ink-you"
                />
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-xs">
                <span className="font-mono text-ink-soft">试验次数 n = {nTrials}</span>
                <input
                  type="range"
                  min={2}
                  max={30}
                  step={1}
                  value={nTrials}
                  onChange={(e) => {
                    const nextN = Number(e.target.value);
                    setNTrials(nextN);
                    setRangeB((b) => Math.min(b, nextN));
                  }}
                  className="w-full accent-ink-you"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-mono text-ink-soft">成功概率 p = {probP}</span>
                <input
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.05}
                  value={probP}
                  onChange={(e) => setProbP(Number(e.target.value))}
                  className="w-full accent-ink-you"
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs">
              <span className="font-mono text-ink-soft">区间下界 a = {rangeA}</span>
              <input
                type="range"
                min={distType === "normal" ? mean - 4 * stdDev : 0}
                max={distType === "normal" ? mean + 4 * stdDev : nTrials}
                step={distType === "normal" ? 0.1 : 1}
                value={rangeA}
                onChange={(e) => setRangeA(Number(e.target.value))}
                className="w-full accent-ink-you"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-mono text-ink-soft">区间上界 b = {rangeB}</span>
              <input
                type="range"
                min={distType === "normal" ? mean - 4 * stdDev : 0}
                max={distType === "normal" ? mean + 4 * stdDev : nTrials}
                step={distType === "normal" ? 0.1 : 1}
                value={rangeB}
                onChange={(e) => setRangeB(Number(e.target.value))}
                className="w-full accent-ink-you"
              />
            </label>
          </div>

          <div
            data-testid="fg-prob-result"
            className="rounded-sm border border-line-soft bg-paper-shade/45 px-3 py-2 font-mono text-xs text-ink tabular-nums"
          >
            <div className="font-bold">
              P({Math.min(rangeA, rangeB)} ≤ X ≤ {Math.max(rangeA, rangeB)}) ={" "}
              {Number.isFinite(probValue) ? probValue.toFixed(5) : "—"} (
              {Number.isFinite(probValue) ? `${(probValue * 100).toFixed(2)}%` : "—"})
            </div>
            <div className="mt-0.5 text-ink-muted">
              {distType === "normal"
                ? `期望 E(X)=${mean}，方差 D(X)=${(stdDev * stdDev).toFixed(2)}`
                : `期望 E(X)=${(nTrials * probP).toFixed(2)}，方差 D(X)=${(nTrials * probP * (1 - probP)).toFixed(2)}`}
            </div>
          </div>
        </div>
      </div>
    </Paper>
  );
}

/* ==========================================================================
 * 4. 矩阵计算器面板（2×2 与 3×3）
 * ========================================================================== */

type MatrixOpId = "add" | "sub" | "scale" | "mul" | "transpose" | "det" | "inv";

function createDefaultMatrix(size: 2 | 3, variant: "A" | "B"): MatrixData {
  if (size === 2) {
    return variant === "A"
      ? [
          [2, 1],
          [1, 3],
        ]
      : [
          [1, 2],
          [0, 1],
        ];
  }
  return variant === "A"
    ? [
        [2, 1, 0],
        [1, 3, 1],
        [0, 1, 2],
      ]
    : [
        [1, 0, 2],
        [0, 1, 1],
        [1, 2, 0],
      ];
}

function fmtMatNum(v: number): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return Number(clean.toFixed(3)).toString();
}

export function MatrixCalculatorPanel() {
  const [size, setSize] = useState<2 | 3>(2);
  const [matA, setMatA] = useState<MatrixData>(() => createDefaultMatrix(2, "A"));
  const [matB, setMatB] = useState<MatrixData>(() => createDefaultMatrix(2, "B"));
  const [scalarK, setScalarK] = useState(2);
  const [op, setOp] = useState<MatrixOpId>("mul");

  const handleSizeChange = (nextSize: 2 | 3) => {
    setSize(nextSize);
    setMatA(createDefaultMatrix(nextSize, "A"));
    setMatB(createDefaultMatrix(nextSize, "B"));
  };

  const result = useMemo(() => {
    switch (op) {
      case "add":
        return { kind: "matrix" as const, res: matrixAdd(matA, matB), label: "A + B" };
      case "sub":
        return { kind: "matrix" as const, res: matrixSubtract(matA, matB), label: "A - B" };
      case "scale":
        return { kind: "matrix" as const, res: matrixScale(matA, scalarK), label: `${scalarK} · A` };
      case "mul":
        return { kind: "matrix" as const, res: matrixMultiply(matA, matB), label: "A × B" };
      case "transpose":
        return { kind: "matrix" as const, res: matrixTranspose(matA), label: "Aᵀ" };
      case "det":
        return { kind: "scalar" as const, res: matrixDeterminant(matA), label: "det(A)" };
      case "inv":
        return { kind: "matrix" as const, res: matrixInverse(matA), label: "A⁻¹" };
    }
  }, [matA, matB, op, scalarK]);

  const renderGridEditor = (
    title: string,
    matrix: MatrixData,
    onChange: (next: MatrixData) => void,
    prefix: string,
  ) => (
    <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 p-2">
      <div className="font-mono text-xs font-bold text-ink">{title}</div>
      <div className={size === 2 ? "grid grid-cols-2 gap-1" : "grid grid-cols-3 gap-1"}>
        {matrix.map((row, rIdx) =>
          row.map((val, cIdx) => (
            <Input
              key={`${prefix}-${rIdx}-${cIdx}`}
              type="number"
              step="1"
              aria-label={`${title} 第 ${rIdx + 1} 行第 ${cIdx + 1} 列`}
              value={val}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (!Number.isFinite(n)) return;
                onChange(
                  matrix.map((r, ri) =>
                    ri === rIdx ? r.map((c, ci) => (ci === cIdx ? n : c)) : r,
                  ),
                );
              }}
              className="h-7 px-1.5 text-center font-mono text-xs"
            />
          )),
        )}
      </div>
    </div>
  );

  return (
    <Paper
      stock="paper"
      rules="none"
      seed="fg-matrix-calc"
      data-testid="fg-matrix-panel"
      className="space-y-3 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Grid2X2 className="size-4 text-ink-you" />
          <h5 className="font-hand text-base font-bold text-ink">矩阵计算器</h5>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={size === 2 ? "secondary" : "outline"}
            data-testid="fg-matrix-size-2"
            onClick={() => handleSizeChange(2)}
            className="h-6 px-2 font-mono text-xs"
          >
            2×2 矩阵
          </Button>
          <Button
            type="button"
            size="sm"
            variant={size === 3 ? "secondary" : "outline"}
            data-testid="fg-matrix-size-3"
            onClick={() => handleSizeChange(3)}
            className="h-6 px-2 font-mono text-xs"
          >
            3×3 矩阵
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="grid grid-cols-2 gap-2">
          {renderGridEditor("矩阵 A", matA, setMatA, "A")}
          {renderGridEditor("矩阵 B", matB, setMatB, "B")}
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "add", label: "A + B" },
                { id: "sub", label: "A - B" },
                { id: "scale", label: "k·A" },
                { id: "mul", label: "A × B" },
                { id: "transpose", label: "Aᵀ" },
                { id: "det", label: "det(A)" },
                { id: "inv", label: "A⁻¹" },
              ] as const
            ).map((btn) => (
              <Button
                key={btn.id}
                type="button"
                size="sm"
                variant={op === btn.id ? "secondary" : "outline"}
                data-testid={`fg-matrix-op-${btn.id}`}
                onClick={() => setOp(btn.id)}
                className="h-6 px-2 font-mono text-xs"
              >
                {btn.label}
              </Button>
            ))}
            {op === "scale" ? (
              <label className="ml-1 flex items-center gap-1 text-xs font-mono">
                <span>k=</span>
                <Input
                  type="number"
                  step="0.5"
                  value={scalarK}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) setScalarK(n);
                  }}
                  className="h-6 w-14 font-mono text-xs"
                />
              </label>
            ) : null}
          </div>

          <div
            data-testid="fg-matrix-result"
            className="rounded-sm border border-line-soft bg-paper-shade/40 p-2.5 font-mono text-xs text-ink"
          >
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-bold">运算结果：{result.label}</span>
              <Badge variant="outline" className="text-xs">
                {size}×{size}
              </Badge>
            </div>
            {result.kind === "scalar" ? (
              result.res.ok ? (
                <div className="text-sm font-bold tabular-nums">
                  det(A) = {fmtMatNum(result.res.value)}
                </div>
              ) : (
                <div className="text-red">{result.res.error}</div>
              )
            ) : result.res.ok ? (
              <div className={size === 2 ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-3 gap-1.5"}>
                {result.res.matrix.flatMap((row, rIdx) =>
                  row.map((val, cIdx) => (
                    <div
                      key={`res-${rIdx}-${cIdx}`}
                      className="rounded-sm border border-line-soft bg-paper px-2 py-1 text-center font-bold tabular-nums"
                    >
                      {fmtMatNum(val)}
                    </div>
                  )),
                )}
              </div>
            ) : (
              <div className="text-red">{result.res.error}</div>
            )}
          </div>
        </div>
      </div>
    </Paper>
  );
}
