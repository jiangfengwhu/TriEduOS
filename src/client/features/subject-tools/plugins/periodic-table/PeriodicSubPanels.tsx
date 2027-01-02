import { useMemo } from "react";
import { ArrowRightLeft, Atom, Calculator, Eraser, FlaskConical, Plus, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import type { ChemicalElementInfo } from "./elements-data";
import { CATEGORY_META_MAP, ELEMENT_BY_SYMBOL } from "./elements-data";
import { getElementIsotopes, type K12CompoundInfo } from "./elements-extended-data";
import {
  buildOrbitalConfiguration,
  findMatchingCompounds,
  formatDensity,
  formatDiscoveryYear,
} from "./periodic-engine";

/* ==========================================================================
 * 1. 电子轨道能级盒图（Orbitals）与四量子数面板
 * ========================================================================== */

export function OrbitalDiagramPanel({ element }: { element: ChemicalElementInfo }) {
  const config = useMemo(
    () => buildOrbitalConfiguration(element.atomicNumber),
    [element.atomicNumber],
  );
  const occupiedSubshells = useMemo(
    () => config.subshells.filter((s) => s.electrons > 0),
    [config.subshells],
  );
  const q = config.lastElectronQuantum;

  return (
    <div className="space-y-3" data-testid="pt-orbitals-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Atom className="size-4 text-ink-you" />
          <span className="text-xs font-bold text-ink">
            {element.symbol}（Z = {element.atomicNumber}）构造原理轨道能级盒图（1s → 7p）
          </span>
        </div>
        {config.isException ? (
          <Badge variant="secondary" className="text-xs">
            特例排布
          </Badge>
        ) : null}
      </div>

      {/* 电子排布式摘要 */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-sm border border-line-soft bg-paper/75 p-2.5">
          <div className="text-xs text-ink-muted">简化电子排布式</div>
          <div
            className="mt-0.5 font-mono text-sm font-bold text-ink"
            data-testid="pt-orbital-noble-config"
          >
            {config.nobleGasConfigStr}
          </div>
        </div>
        <div className="rounded-sm border border-line-soft bg-paper/75 p-2.5">
          <div className="text-xs text-ink-muted">完整电子排布式</div>
          <div className="mt-0.5 break-all font-mono text-xs font-medium text-ink-soft">
            {config.fullConfigStr}
          </div>
        </div>
      </div>

      {config.exceptionNoteZh ? (
        <div className="rounded-sm border border-marker/40 bg-marker/10 px-2.5 py-1.5 text-xs text-ink">
          <strong className="text-marker">排布特例提示：</strong>
          {config.exceptionNoteZh}
        </div>
      ) : null}

      {/* 轨道盒图：按构造顺序展示所有已占据亚层 */}
      <ScrollCueContainer
        direction="horizontal"
        className="rounded-sm border border-line-soft bg-paper-shade/30 p-2.5"
        viewportClassName="pb-1"
      >
        <div className="flex flex-wrap gap-2.5" data-testid="pt-orbital-boxes">
          {occupiedSubshells.map((sub) => {
            const isLast = sub.label === config.lastSubshellLabel;
            return (
              <div
                key={sub.label}
                className={`rounded-sm border p-2 ${
                  isLast
                    ? "border-ink-you bg-ink-you/10"
                    : "border-line-soft bg-paper/80"
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2 font-mono text-xs">
                  <span className={isLast ? "font-bold text-ink-you" : "font-bold text-ink"}>
                    {sub.label}
                  </span>
                  <span className="text-ink-muted tabular-nums">
                    {sub.electrons}/{sub.capacity}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {sub.boxes.map((box) => (
                    <div
                      key={`${sub.label}-${box.m}`}
                      title={`${sub.label} (m = ${box.m >= 0 ? `+${box.m}` : box.m})`}
                      className="flex h-7 w-7 items-center justify-center rounded-sm border border-line-soft bg-paper font-mono text-xs font-bold"
                    >
                      <span className={box.up ? "text-ink-you" : "text-ink-muted/20"}>↑</span>
                      <span className={box.down ? "text-marker" : "text-ink-muted/20"}>↓</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </ScrollCueContainer>

      {/* 最高能级电子的四个量子数 */}
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-ink-muted">
          最高能级电子四量子数（亚层 {config.lastSubshellLabel}）
        </div>
        <div
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          data-testid="pt-quantum-numbers"
        >
          <div className="rounded-sm border border-line-soft bg-paper/75 p-2 text-center">
            <div className="text-xs text-ink-muted">主量子数 n</div>
            <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">{q.n}</div>
          </div>
          <div className="rounded-sm border border-line-soft bg-paper/75 p-2 text-center">
            <div className="text-xs text-ink-muted">角量子数 l</div>
            <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
              {q.l} ({["s", "p", "d", "f"][q.l] ?? q.l})
            </div>
          </div>
          <div className="rounded-sm border border-line-soft bg-paper/75 p-2 text-center">
            <div className="text-xs text-ink-muted">磁量子数 m</div>
            <div className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
              {q.m > 0 ? `+${q.m}` : q.m}
            </div>
          </div>
          <div className="rounded-sm border border-line-soft bg-paper/75 p-2 text-center">
            <div className="text-xs text-ink-muted">自旋量子数 s</div>
            <div className="mt-0.5 font-mono text-base font-bold text-ink-you tabular-nums">
              {q.s}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
 * 2. 同位素（Isotopes）子视图
 * ========================================================================== */

export function IsotopesPanel({ element }: { element: ChemicalElementInfo }) {
  const isotopes = useMemo(
    () =>
      getElementIsotopes(
        element.symbol,
        element.atomicNumber,
        element.atomicMassValue,
        element.nameZh,
      ),
    [element.atomicMassValue, element.atomicNumber, element.nameZh, element.symbol],
  );

  return (
    <div className="space-y-2.5" data-testid="pt-isotopes-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink">
          {element.nameZh}（{element.symbol}）主要稳定与放射性同位素
        </span>
        <Badge variant="outline" className="font-mono text-xs tabular-nums">
          质子数 Z = {element.atomicNumber}
        </Badge>
      </div>

      <div className="space-y-2">
        {isotopes.map((iso) => {
          const neutrons = Math.max(0, iso.massNumber - element.atomicNumber);
          return (
            <div
              key={`${element.symbol}-${iso.massNumber}`}
              data-testid={`pt-isotope-row-${iso.massNumber}`}
              className="rounded-sm border border-line-soft bg-paper/80 p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-ink">{iso.notation}</span>
                  <Badge
                    variant={iso.isStable ? "secondary" : "outline"}
                    className={`text-xs ${iso.isStable ? "" : "border-marker/60 text-marker"}`}
                  >
                    {iso.isStable ? "稳定同位素" : iso.decayMode}
                  </Badge>
                </div>
                <span className="font-mono text-xs text-ink-soft tabular-nums">
                  质量数 A={iso.massNumber} · 中子 N={neutrons}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <span>
                  {iso.isStable ? "天然丰度：" : "半衰期："}
                  <strong className="font-mono text-ink">{iso.abundanceOrHalfLife}</strong>
                </span>
                <span>衰变类型：{iso.decayMode}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-soft">{iso.applicationZh}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ==========================================================================
 * 3. 化合物组合器（Compounds）面板
 * ========================================================================== */

const COMPOUND_QUICK_BASKETS: readonly { label: string; symbols: readonly string[] }[] = [
  { label: "H + O", symbols: ["H", "O"] },
  { label: "Na + Cl", symbols: ["Na", "Cl"] },
  { label: "C + H + O", symbols: ["C", "H", "O"] },
  { label: "Fe + O", symbols: ["Fe", "O"] },
  { label: "Cu + S + O", symbols: ["Cu", "S", "O"] },
];

export function CompoundsCombinerPanel({
  basket,
  isReadonly,
  compoundPickMode,
  onTogglePickMode,
  onRemoveSymbol,
  onSetBasket,
  onClearBasket,
  onSendToMolarMass,
}: {
  basket: string[];
  isReadonly: boolean;
  compoundPickMode: boolean;
  onTogglePickMode: () => void;
  onRemoveSymbol: (symbol: string) => void;
  onSetBasket: (symbols: string[]) => void;
  onClearBasket: () => void;
  onSendToMolarMass: (formula: string) => void;
}) {
  const matchedCompounds: K12CompoundInfo[] = useMemo(
    () => findMatchingCompounds(basket),
    [basket],
  );

  return (
    <div className="space-y-3" data-testid="pt-compounds-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <FlaskConical className="size-4 text-ink-you" />
          <span className="text-xs font-bold text-ink">K12 化合物组合器</span>
        </div>
        {!isReadonly ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={compoundPickMode ? "secondary" : "outline"}
              aria-pressed={compoundPickMode}
              data-testid="pt-compound-pick-mode-btn"
              onClick={onTogglePickMode}
              className="h-7 px-2 text-xs"
            >
              {compoundPickMode ? "点击周期表选元素：开" : "点击周期表加入"}
            </Button>
            {basket.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="清空组合篮"
                onClick={onClearBasket}
                className="h-7 px-2 text-xs"
              >
                <Eraser className="size-3.5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 已选元素组合篮 */}
      <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">组合篮：</span>
          {basket.length === 0 ? (
            <span className="text-xs text-ink-muted">
              暂未选定元素（显示全部 {matchedCompounds.length} 种 K12 常见化合物）
            </span>
          ) : (
            basket.map((sym) => {
              const info = ELEMENT_BY_SYMBOL.get(sym);
              return (
                <Badge
                  key={sym}
                  variant="secondary"
                  className="gap-1 font-mono text-xs"
                  data-testid={`pt-basket-chip-${sym}`}
                >
                  <span>
                    {sym} {info?.nameZh ?? ""}
                  </span>
                  {!isReadonly ? (
                    <button
                      type="button"
                      aria-label={`移除 ${sym}`}
                      onClick={() => onRemoveSymbol(sym)}
                      className="rounded-sm p-0.5 hover:bg-paper"
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </Badge>
              );
            })
          )}
        </div>

        {/* 快捷组合预设 */}
        {!isReadonly ? (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="text-xs text-ink-muted">快捷组合：</span>
            {COMPOUND_QUICK_BASKETS.map((preset) => (
              <Button
                key={preset.label}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onSetBasket([...preset.symbols])}
                className="h-6 px-2 font-mono text-xs"
              >
                {preset.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      {/* 匹配结果列表 */}
      <ScrollCueContainer
        direction="vertical"
        showScrollButtons={false}
        className="max-h-72"
        viewportClassName="space-y-2 pr-0.5"
      >
        {matchedCompounds.length === 0 ? (
          <div className="rounded-sm border border-dashed border-line-soft p-4 text-center text-xs text-ink-muted">
            未匹配到同时包含「{basket.join("、")}」的常见 K12 化合物，可减少篮中元素重试。
          </div>
        ) : (
          matchedCompounds.slice(0, 12).map((comp) => (
            <div
              key={comp.formula}
              data-testid={`pt-compound-card-${comp.formula}`}
              className="space-y-1.5 rounded-sm border border-line-soft bg-paper/80 p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-sm font-bold text-ink">{comp.formula}</span>
                  <span className="text-xs font-bold text-ink">{comp.nameZh}</span>
                  <Badge variant="outline" className="text-xs">
                    {comp.categoryZh}
                  </Badge>
                  <Badge variant="secondary" className="text-xs">
                    {comp.stateZh}
                  </Badge>
                </div>
                {!isReadonly ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`pt-compound-to-molar-${comp.formula}`}
                    onClick={() => onSendToMolarMass(comp.formula)}
                    className="h-6 gap-1 px-2 text-xs"
                  >
                    <Calculator className="size-3" />
                    <span>算摩尔质量</span>
                  </Button>
                ) : null}
              </div>
              <div className="font-mono text-xs text-ink-you">{comp.reactionZh}</div>
              <p className="text-xs text-ink-soft">{comp.applicationZh}</p>
            </div>
          ))
        )}
      </ScrollCueContainer>
    </div>
  );
}

/* ==========================================================================
 * 4. 多元素并排对比卡片（2–4 个元素）
 * ========================================================================== */

const COMPARE_PRESETS: readonly { label: string; symbols: readonly string[] }[] = [
  { label: "第三周期 (Na/Mg/Al/Si)", symbols: ["Na", "Mg", "Al", "Si"] },
  { label: "卤族元素 (F/Cl/Br/I)", symbols: ["F", "Cl", "Br", "I"] },
  { label: "碱金属 (Li/Na/K/Cs)", symbols: ["Li", "Na", "K", "Cs"] },
  { label: "常见金属 (Fe/Cu/Zn/Ag)", symbols: ["Fe", "Cu", "Zn", "Ag"] },
];

export function ElementComparisonPanel({
  compareSymbols,
  selectedElement,
  isReadonly,
  onToggleCompare,
  onSetCompareSymbols,
  onClearCompare,
  onSelectElement,
}: {
  compareSymbols: string[];
  selectedElement: ChemicalElementInfo;
  isReadonly: boolean;
  onToggleCompare: (symbol: string) => void;
  onSetCompareSymbols: (symbols: string[]) => void;
  onClearCompare: () => void;
  onSelectElement: (el: ChemicalElementInfo) => void;
}) {
  const elements = useMemo(
    () =>
      compareSymbols
        .map((s) => ELEMENT_BY_SYMBOL.get(s))
        .filter((e): e is ChemicalElementInfo => Boolean(e)),
    [compareSymbols],
  );

  const isSelectedInCompare = compareSymbols.includes(selectedElement.symbol);

  return (
    <Paper
      stock="paper"
      rules="none"
      seed="pt-element-compare"
      data-testid="pt-compare-panel"
      className="space-y-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ArrowRightLeft className="size-4 text-ink-you" />
          <h5 className="font-hand text-base font-bold text-ink">
            多元素物性并排对比（最多 4 个元素）
          </h5>
          <Badge variant="outline" className="font-mono text-xs tabular-nums">
            {elements.length} / 4
          </Badge>
        </div>

        {!isReadonly ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={isSelectedInCompare ? "secondary" : "outline"}
              disabled={!isSelectedInCompare && compareSymbols.length >= 4}
              data-testid="pt-compare-toggle-selected-btn"
              onClick={() => onToggleCompare(selectedElement.symbol)}
              className="h-7 gap-1 px-2 text-xs"
            >
              <Plus className="size-3.5" />
              <span>
                {isSelectedInCompare
                  ? `移出 ${selectedElement.symbol}`
                  : `加入当前元素 (${selectedElement.symbol})`}
              </span>
            </Button>
            {elements.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onClearCompare}
                className="h-7 gap-1 px-2 text-xs text-ink-muted"
              >
                <Trash2 className="size-3.5" />
                <span>清空</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 快捷周期律对比预设 */}
      {!isReadonly ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">经典周期律对比组：</span>
          {COMPARE_PRESETS.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onSetCompareSymbols([...preset.symbols])}
              className="h-6 px-2 text-xs"
            >
              {preset.label}
            </Button>
          ))}
        </div>
      ) : null}

      {elements.length < 2 ? (
        <div className="rounded-sm border border-dashed border-line-soft p-3 text-xs text-ink-muted">
          请至少选择 2 个元素（最多 4 个）进行并排物性对比，或点击上方「经典周期律对比组」一键加载。
        </div>
      ) : (
        <ScrollCueContainer direction="horizontal" viewportClassName="pb-1">
          <table className="w-full min-w-[540px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line-soft text-ink-muted">
                <th className="py-1.5 pr-3 font-medium">物性指标</th>
                {elements.map((el) => {
                  const cat = CATEGORY_META_MAP[el.category];
                  return (
                    <th key={el.symbol} className="px-2 py-1.5 font-bold text-ink">
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => onSelectElement(el)}
                          className="flex items-center gap-1.5 hover:text-ink-you"
                        >
                          <span
                            className={`inline-flex rounded-sm border px-1.5 py-0.5 font-mono text-xs ${cat.badgeClass}`}
                          >
                            {el.symbol}
                          </span>
                          <span>{el.nameZh}</span>
                        </button>
                        {!isReadonly ? (
                          <button
                            type="button"
                            aria-label={`移出对比 ${el.symbol}`}
                            onClick={() => onToggleCompare(el.symbol)}
                            className="rounded-sm p-0.5 text-ink-muted hover:text-ink"
                          >
                            <X className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft/60 font-mono tabular-nums">
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">原子序数 / 周期族</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    Z={el.atomicNumber}（{el.period}周期·{el.group}族）
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">相对原子质量</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 font-bold text-ink">
                    {el.atomicMass}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">电负性 (Pauling)</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {el.electronegativity !== null ? el.electronegativity.toFixed(2) : "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">原子半径 (pm)</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {el.atomicRadiusPm !== null ? `${el.atomicRadiusPm} pm` : "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">第一电离能</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {el.firstIonizationKjMol !== null ? `${el.firstIonizationKjMol} kJ/mol` : "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">熔点 / 沸点 (°C)</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {el.meltingPointC ?? "—"} / {el.boilingPointC ?? "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">常温密度 / 发现年代</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {formatDensity(el.densityGCm3)} · {formatDiscoveryYear(el.discoveryYear)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">电子排布式</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink-you">
                    {el.electronConfig}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1.5 pr-3 font-sans text-ink-muted">典型化合价</td>
                {elements.map((el) => (
                  <td key={el.symbol} className="px-2 py-1.5 text-ink">
                    {el.commonValences}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </ScrollCueContainer>
      )}
    </Paper>
  );
}
