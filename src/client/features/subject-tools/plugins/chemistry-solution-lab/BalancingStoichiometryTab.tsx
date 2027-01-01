import { useMemo, useState } from "react";
import { CheckCircle2, Minus, Plus, Scale, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  evaluateEquationBalance,
  K12_REACTION_PRESETS,
  solveStoichiometry,
} from "./balancing-engine";

type BalancingSubMode = "balance" | "stoichiometry";

export function BalancingStoichiometryTab({ isReadonly }: { isReadonly: boolean }) {
  const [subMode, setSubMode] = useState<BalancingSubMode>("balance");
  const [reactionId, setReactionId] = useState<string>(K12_REACTION_PRESETS[0].id);

  const reaction = useMemo(
    () => K12_REACTION_PRESETS.find((r) => r.id === reactionId) ?? K12_REACTION_PRESETS[0],
    [reactionId],
  );

  // 配平系数状态（默认全部置 1，等待学生配平）
  const [reactantCoeffs, setReactantCoeffs] = useState<number[]>(() =>
    K12_REACTION_PRESETS[0].reactants.map(() => 1),
  );
  const [productCoeffs, setProductCoeffs] = useState<number[]>(() =>
    K12_REACTION_PRESETS[0].products.map(() => 1),
  );

  // 化学计量初始物质的量（mol）
  const [initialMoles, setInitialMoles] = useState<number[]>(() =>
    K12_REACTION_PRESETS[0].reactants.map((sp) => sp.balancedCoeff * 2),
  );

  const handleSelectReaction = (nextId: string) => {
    const next = K12_REACTION_PRESETS.find((r) => r.id === nextId) ?? K12_REACTION_PRESETS[0];
    setReactionId(next.id);
    setReactantCoeffs(next.reactants.map(() => 1));
    setProductCoeffs(next.products.map(() => 1));
    setInitialMoles(next.reactants.map((sp, idx) => sp.balancedCoeff * (idx === 0 ? 2 : 1) + 1));
  };

  const handleAutoBalance = () => {
    if (isReadonly) return;
    setReactantCoeffs(reaction.reactants.map((sp) => sp.balancedCoeff));
    setProductCoeffs(reaction.products.map((sp) => sp.balancedCoeff));
  };

  const balanceEval = useMemo(
    () => evaluateEquationBalance(reaction, reactantCoeffs, productCoeffs),
    [productCoeffs, reactantCoeffs, reaction],
  );

  const stoichResult = useMemo(
    () => solveStoichiometry(reaction, initialMoles),
    [initialMoles, reaction],
  );

  // 天平倾斜角度（左重负角，右重正角，平衡为 0）
  const tiltDeg = useMemo(() => {
    const diff = balanceEval.totalRightAtoms - balanceEval.totalLeftAtoms;
    return Math.max(-14, Math.min(14, diff * 2.2));
  }, [balanceEval.totalLeftAtoms, balanceEval.totalRightAtoms]);

  const maxAtomBar = useMemo(
    () =>
      Math.max(
        4,
        ...balanceEval.rows.map((r) => Math.max(r.leftCount, r.rightCount)),
      ),
    [balanceEval.rows],
  );

  return (
    <SubjectToolWorkspaceLayout
      testId="chem-balancing-view"
      controlsTestId="chem-balancing-controls"
      stage={
        <>
          {/* 子模式切换与反应状态徽章 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5" role="group" aria-label="配平与化学计量子模式">
              <Button
                type="button"
                size="sm"
                variant={subMode === "balance" ? "secondary" : "outline"}
                data-testid="chem-balance-mode-btn"
                onClick={() => setSubMode("balance")}
                className="h-7 px-2.5 text-xs"
              >
                化学方程式配平模式
              </Button>
              <Button
                type="button"
                size="sm"
                variant={subMode === "stoichiometry" ? "secondary" : "outline"}
                data-testid="chem-stoich-mode-btn"
                onClick={() => setSubMode("stoichiometry")}
                className="h-7 px-2.5 text-xs"
              >
                限量反应物与过量剩余模式
              </Button>
            </div>

            {subMode === "balance" ? (
              <Badge
                variant={balanceEval.isBalanced ? "secondary" : "outline"}
                data-testid="chem-balance-status-badge"
                className={`gap-1 text-xs ${
                  balanceEval.isBalanced ? "border-green/60 text-green" : "text-marker"
                }`}
              >
                {balanceEval.isBalanced ? (
                  <>
                    <CheckCircle2 className="size-3.5" />
                    <span>
                      {balanceEval.isMinimalIntegerRatio
                        ? "已配平（最简整数比）"
                        : "原子守恒（可化简为最简整数比）"}
                    </span>
                  </>
                ) : (
                  <>
                    <Scale className="size-3.5" />
                    <span>尚未守恒：左 {balanceEval.totalLeftAtoms} 原子 vs 右 {balanceEval.totalRightAtoms} 原子</span>
                  </>
                )}
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                data-testid="chem-stoich-limiting-badge"
                className="gap-1 text-xs"
              >
                <Sparkles className="size-3.5 text-marker" />
                <span>
                  {stoichResult.exactStoichiometricMatch
                    ? "恰好完全反应（无过量剩余）"
                    : `限量反应物：${stoichResult.limitingFormulas.join("、") || "无"}`}
                </span>
              </Badge>
            )}
          </div>

          {subMode === "balance" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* 左侧：SVG 质量守恒天平 */}
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 320 210"
                  role="img"
                  aria-label="化学反应原子守恒天平示意图"
                  data-testid="chem-balance-scale-svg"
                  className="block h-auto w-full select-none"
                >
                  <text
                    x="160"
                    y="20"
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="700"
                    fill="var(--ll-ink, #1e1b18)"
                  >
                    {reaction.titleZh}（{reaction.conditionZh}）
                  </text>
                  {/* 底座与支点 */}
                  <polygon
                    points="142,188 178,188 160,152"
                    fill="var(--ll-ink-muted, #463f38)"
                  />
                  <line
                    x1="100"
                    y1="190"
                    x2="220"
                    y2="190"
                    stroke="var(--ll-ink, #1e1b18)"
                    strokeWidth="3"
                    strokeLinecap="round"
                  />

                  {/* 可旋转横梁与左右托盘 */}
                  <g transform={`rotate(${tiltDeg} 160 152)`}>
                    <line
                      x1="62"
                      y1="152"
                      x2="258"
                      y2="152"
                      stroke={balanceEval.isBalanced ? "var(--ll-green, #2f7d4d)" : "var(--ll-ink, #1e1b18)"}
                      strokeWidth="3.5"
                      strokeLinecap="round"
                    />
                    {/* 左盘（反应物） */}
                    <line x1="72" y1="152" x2="72" y2="124" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.5" />
                    <path d="M 40 124 Q 72 134 104 124 Z" fill="var(--ll-ink-you, #2b5b84)" fillOpacity="0.28" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="1.5" />
                    <text x="72" y="114" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                      左 {balanceEval.totalLeftAtoms} 原子
                    </text>

                    {/* 右盘（生成物） */}
                    <line x1="248" y1="152" x2="248" y2="124" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.5" />
                    <path d="M 216 124 Q 248 134 280 124 Z" fill="var(--ll-marker, #d96b38)" fillOpacity="0.28" stroke="var(--ll-marker, #d96b38)" strokeWidth="1.5" />
                    <text x="248" y="114" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-marker, #d96b38)">
                      右 {balanceEval.totalRightAtoms} 原子
                    </text>
                  </g>

                  <circle cx="160" cy="152" r="5" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink, #1e1b18)" strokeWidth="2" />
                  <text
                    x="160"
                    y="62"
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="700"
                    fill={balanceEval.isBalanced ? "var(--ll-green, #2f7d4d)" : "var(--ll-marker, #d96b38)"}
                  >
                    {balanceEval.isBalanced ? "质量守恒 · 天平平衡" : "原子数不等 · 请调节计量数"}
                  </text>
                </svg>
              </div>

              {/* 右侧：逐元素左右原子数实时柱状图 */}
              <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 320 210"
                  role="img"
                  aria-label="各元素反应前后原子计数对比柱状图"
                  data-testid="chem-balance-bars-svg"
                  className="block h-auto w-full select-none"
                >
                  <text x="160" y="18" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                    各元素原子计数柱状图（蓝=反应物 · 橙=生成物）
                  </text>
                  {balanceEval.rows.map((row, idx) => {
                    const colW = 280 / Math.max(1, balanceEval.rows.length);
                    const baseX = 24 + idx * colW + colW / 2;
                    const leftH = (row.leftCount / maxAtomBar) * 124;
                    const rightH = (row.rightCount / maxAtomBar) * 124;
                    return (
                      <g key={row.element}>
                        <rect
                          x={baseX - 18}
                          y={168 - leftH}
                          width="15"
                          height={Math.max(2, leftH)}
                          rx="2"
                          fill="var(--ll-ink-you, #2b5b84)"
                          fillOpacity="0.82"
                        />
                        <text x={baseX - 10.5} y={163 - leftH} textAnchor="middle" fontSize="10" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                          {row.leftCount}
                        </text>

                        <rect
                          x={baseX + 3}
                          y={168 - rightH}
                          width="15"
                          height={Math.max(2, rightH)}
                          rx="2"
                          fill="var(--ll-marker, #d96b38)"
                          fillOpacity="0.82"
                        />
                        <text x={baseX + 10.5} y={163 - rightH} textAnchor="middle" fontSize="10" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-marker, #d96b38)">
                          {row.rightCount}
                        </text>

                        <text x={baseX} y="185" textAnchor="middle" fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                          {row.element}
                        </text>
                        <text
                          x={baseX}
                          y="200"
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="700"
                          fill={row.balanced ? "var(--ll-green, #2f7d4d)" : "var(--ll-red, #c94a3c)"}
                        >
                          {row.balanced ? "✓ 守恒" : "≠"}
                        </text>
                      </g>
                    );
                  })}
                  <line x1="18" y1="168" x2="302" y2="168" stroke="var(--ll-ink-muted, #463f38)" strokeWidth="1.2" />
                </svg>
              </div>
            </div>
          ) : (
            /* 化学计量与过量反应物分子可视化舞台 */
            <div
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              data-testid="chem-stoich-stage"
            >
              <Paper stock="paper" rules="none" seed="stoich-before" className="space-y-2 p-3">
                <div className="text-xs font-bold text-ink">反应前：初始投入反应物</div>
                {stoichResult.reactants.map((r) => (
                  <div key={r.formula} className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/35 p-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-bold text-ink">
                        {r.formula}（{r.nameZh}）
                      </span>
                      <span className="font-mono font-bold text-ink-you tabular-nums">
                        {r.initialMoles.toFixed(1)} mol
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Array.from({ length: Math.min(12, Math.round(r.initialMoles)) }, (_, i) => (
                        <span
                          key={i}
                          className="inline-block size-3 rounded-full border border-paper"
                          style={{ backgroundColor: r.colorHex }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </Paper>

              <Paper stock="paper" rules="none" seed="stoich-products" className="space-y-2 p-3">
                <div className="text-xs font-bold text-green">反应后：生成物产出（ξ = {stoichResult.reactionExtentMol} mol）</div>
                {stoichResult.products.map((p) => (
                  <div key={p.formula} className="space-y-1 rounded-sm border border-green/40 bg-green/10 p-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-bold text-ink">
                        {p.formula}（{p.nameZh}）
                      </span>
                      <span className="font-mono font-bold text-green tabular-nums">
                        +{p.producedMoles.toFixed(2)} mol
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Array.from({ length: Math.min(12, Math.round(p.producedMoles)) }, (_, i) => (
                        <span
                          key={i}
                          className="inline-block size-3 rounded-full border border-paper"
                          style={{ backgroundColor: p.colorHex }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </Paper>

              <Paper stock="paper" rules="none" seed="stoich-leftovers" className="space-y-2 p-3">
                <div className="text-xs font-bold text-marker">反应后：过量剩余与转化率</div>
                {stoichResult.reactants.map((r) => (
                  <div key={r.formula} className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/35 p-2">
                    <div className="flex items-center justify-between gap-1 text-xs">
                      <span className="font-mono font-bold text-ink">{r.formula}</span>
                      <Badge
                        variant={r.isLimiting ? "secondary" : "outline"}
                        className="text-xs"
                      >
                        {r.isLimiting ? "限量反应物" : `剩余 ${r.leftoverMoles.toFixed(2)} mol`}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between font-mono text-xs text-ink-muted tabular-nums">
                      <span>消耗 {r.consumedMoles.toFixed(2)} mol</span>
                      <span>转化率 {r.conversionPct}%</span>
                    </div>
                  </div>
                ))}
              </Paper>
            </div>
          )}
        </>
      }
      controls={
        <>
          {/* 左卡：14 个经典 K12 方程式选择器 */}
          <Paper stock="paper" rules="none" seed="bal-ctrl-left" className="space-y-2.5 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-ink">
                经典 K12 化学方程式库（{K12_REACTION_PRESETS.length} 个）
              </span>
              <Badge variant="outline" className="text-xs">
                {reaction.categoryZh}反应
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1">
              {K12_REACTION_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  size="sm"
                  variant={reaction.id === preset.id ? "secondary" : "outline"}
                  data-testid={`chem-rxn-${preset.id}`}
                  onClick={() => handleSelectReaction(preset.id)}
                  className="h-6 px-2 text-xs"
                >
                  {preset.titleZh}
                </Button>
              ))}
            </div>
          </Paper>

          {/* 右卡：计量数调节器 或 初始物质的量滑块 */}
          <Paper stock="paper" rules="none" seed="bal-ctrl-right" className="space-y-3 p-3.5">
            {subMode === "balance" ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink">调节各物质化学计量数</span>
                  {!isReadonly ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="chem-auto-balance-btn"
                      onClick={handleAutoBalance}
                      className="h-6 px-2 text-xs"
                    >
                      一键查看配平答案
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/35 p-2.5">
                  {reaction.reactants.map((sp, idx) => (
                    <div key={`r-${sp.formula}`} className="flex items-center gap-1">
                      {idx > 0 ? <span className="font-mono text-xs font-bold text-ink-muted">+</span> : null}
                      <div className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper px-1.5 py-1">
                        <button
                          type="button"
                          disabled={isReadonly}
                          aria-label={`减少 ${sp.formula} 系数`}
                          onClick={() =>
                            setReactantCoeffs((prev) =>
                              prev.map((v, i) => (i === idx ? Math.max(1, v - 1) : v)),
                            )
                          }
                          className="rounded-sm p-0.5 hover:bg-paper-shade"
                        >
                          <Minus className="size-3" />
                        </button>
                        <span className="w-5 text-center font-mono text-sm font-bold text-ink-you tabular-nums">
                          {reactantCoeffs[idx] ?? 1}
                        </span>
                        <button
                          type="button"
                          disabled={isReadonly}
                          aria-label={`增加 ${sp.formula} 系数`}
                          onClick={() =>
                            setReactantCoeffs((prev) =>
                              prev.map((v, i) => (i === idx ? Math.min(12, v + 1) : v)),
                            )
                          }
                          className="rounded-sm p-0.5 hover:bg-paper-shade"
                        >
                          <Plus className="size-3" />
                        </button>
                        <span className="ml-0.5 font-mono text-xs font-bold text-ink">
                          {sp.formula}
                        </span>
                      </div>
                    </div>
                  ))}

                  <span className="px-1 font-mono text-xs font-bold text-ink-muted">
                    ={reaction.conditionZh}=
                  </span>

                  {reaction.products.map((sp, idx) => (
                    <div key={`p-${sp.formula}`} className="flex items-center gap-1">
                      {idx > 0 ? <span className="font-mono text-xs font-bold text-ink-muted">+</span> : null}
                      <div className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper px-1.5 py-1">
                        <button
                          type="button"
                          disabled={isReadonly}
                          aria-label={`减少 ${sp.formula} 系数`}
                          onClick={() =>
                            setProductCoeffs((prev) =>
                              prev.map((v, i) => (i === idx ? Math.max(1, v - 1) : v)),
                            )
                          }
                          className="rounded-sm p-0.5 hover:bg-paper-shade"
                        >
                          <Minus className="size-3" />
                        </button>
                        <span className="w-5 text-center font-mono text-sm font-bold text-marker tabular-nums">
                          {productCoeffs[idx] ?? 1}
                        </span>
                        <button
                          type="button"
                          disabled={isReadonly}
                          aria-label={`增加 ${sp.formula} 系数`}
                          onClick={() =>
                            setProductCoeffs((prev) =>
                              prev.map((v, i) => (i === idx ? Math.min(12, v + 1) : v)),
                            )
                          }
                          className="rounded-sm p-0.5 hover:bg-paper-shade"
                        >
                          <Plus className="size-3" />
                        </button>
                        <span className="ml-0.5 font-mono text-xs font-bold text-ink">
                          {sp.formula}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="text-xs font-bold text-ink">
                  调节反应物初始物质的量（mol）
                </div>
                <div className="space-y-2.5">
                  {reaction.reactants.map((sp, idx) => (
                    <div key={sp.formula} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span>
                          {sp.nameZh}（<span className="font-mono font-bold">{sp.formula}</span>，配平系数{" "}
                          {sp.balancedCoeff}）
                        </span>
                        <span className="font-mono font-bold text-ink-you tabular-nums">
                          {(initialMoles[idx] ?? 0).toFixed(1)} mol
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={12}
                        step={0.5}
                        disabled={isReadonly}
                        value={initialMoles[idx] ?? 0}
                        aria-label={`调节 ${sp.formula} 初始物质的量`}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setInitialMoles((prev) => prev.map((m, i) => (i === idx ? val : m)));
                        }}
                        className="h-2 w-full cursor-pointer accent-ink-you"
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
          </Paper>
        </>
      }
    />
  );
}
