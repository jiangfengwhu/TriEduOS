import { useCallback, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Atom,
  Bookmark,
  BookmarkCheck,
  Calculator,
  Eraser,
  Flame,
  FlaskConical,
  Layers,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Thermometer,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  createDefaultPeriodicTableState,
  deserializePeriodicTableState,
} from "../../state";
import type {
  ElementCategoryKey,
  ElementPhaseFilter,
  PeriodicTableToolState,
  SubjectToolContextProps,
} from "../../types";
import {
  CATEGORY_META_MAP,
  ELEMENT_CATEGORY_META,
  findElementByToken,
  PERIODIC_ELEMENTS,
  PHASE_LABEL_MAP,
  PHASE_META,
  type ChemicalElementInfo,
} from "./elements-data";
import { calculateMolarMass, COMMON_FORMULA_PRESETS } from "./molar-mass";
import {
  computeHeatmapNormalized,
  DYNAMIC_PHASE_META,
  formatDensity,
  formatDiscoveryYear,
  formatHeatmapCellShortValue,
  getCombinableElements,
  getElementPhaseAtTemp,
  getHeatmapSwatchColor,
  HEATMAP_MODE_MAP,
  HEATMAP_MODES,
  kelvinToCelsius,
  MAX_TEMP_K,
  MIN_TEMP_K,
  ROOM_TEMP_K,
  TEMPERATURE_PRESETS,
  type HeatmapMode,
} from "./periodic-engine";
import {
  CompoundsCombinerPanel,
  ElementComparisonPanel,
  IsotopesPanel,
  OrbitalDiagramPanel,
} from "./PeriodicSubPanels";

const SHELL_NAMES = ["K", "L", "M", "N", "O", "P", "Q"] as const;
const LEGEND_STEPS = [0, 0.14, 0.28, 0.42, 0.56, 0.71, 0.86, 1] as const;

type LeftDetailTab = "properties" | "orbitals" | "isotopes";
type RightToolTab = "molar-mass" | "compounds";
type TempUnit = "K" | "C";

function formatTemperature(c: number | null): string {
  if (c === null || !Number.isFinite(c)) return "暂无数据";
  const k = Number((c + 273.15).toFixed(1));
  return `${c} °C (${k} K)`;
}

function BohrShellDiagram({
  symbol,
  shells,
}: {
  symbol: string;
  shells: number[];
}) {
  const size = 128;
  const cx = size / 2;
  const cy = size / 2;
  const maxRadius = 54;
  const minRadius = 18;
  const count = Math.max(1, shells.length);

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="size-28 shrink-0"
      aria-label={`${symbol} 原子能层电子排布示意图`}
      data-testid="pt-bohr-diagram"
    >
      <circle
        cx={cx}
        cy={cy}
        r={11}
        fill="var(--ll-ink-you, #2b5b84)"
        fillOpacity={0.16}
        stroke="var(--ll-ink-you, #2b5b84)"
        strokeWidth={1.4}
      />
      <text
        x={cx}
        y={cy + 3.5}
        textAnchor="middle"
        fontSize={10}
        fontWeight="bold"
        fill="currentColor"
        className="font-mono text-ink"
      >
        {symbol}
      </text>
      {shells.map((electrons, idx) => {
        const r =
          count === 1
            ? 32
            : minRadius + ((idx + 1) / count) * (maxRadius - minRadius);
        const dotCount = Math.min(electrons, 18);
        return (
          <g key={idx}>
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke="var(--ll-line-soft, #b8b0a0)"
              strokeWidth={1}
              strokeDasharray={idx === shells.length - 1 ? undefined : "2 2"}
            />
            {Array.from({ length: dotCount }, (_, eIdx) => {
              const angle = (eIdx / dotCount) * Math.PI * 2 - Math.PI / 2;
              const ex = cx + r * Math.cos(angle);
              const ey = cy + r * Math.sin(angle);
              return (
                <circle
                  key={eIdx}
                  cx={ex}
                  cy={ey}
                  r={idx === shells.length - 1 ? 2.2 : 1.7}
                  fill={
                    idx === shells.length - 1
                      ? "var(--ll-marker, #d96b38)"
                      : "var(--ll-ink-you, #2b5b84)"
                  }
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

export function PeriodicTablePlugin({
  theme,
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<PeriodicTableToolState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<PeriodicTableToolState>(() =>
    deserializePeriodicTableState(initialState),
  );
  const [formulaInputMode, setFormulaInputMode] = useState(false);

  // 扩展 Ptable 交互状态（全部保留在插件内部，完全向后兼容既有 PeriodicTableToolState）
  const [tempK, setTempK] = useState<number>(ROOM_TEMP_K);
  const [tempUnit, setTempUnit] = useState<TempUnit>("C");
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>("category");
  const [leftTab, setLeftTab] = useState<LeftDetailTab>("properties");
  const [rightTab, setRightTab] = useState<RightToolTab>("molar-mass");
  const [compoundBasket, setCompoundBasket] = useState<string[]>([]);
  const [compoundPickMode, setCompoundPickMode] = useState(false);
  const [compareSymbols, setCompareSymbols] = useState<string[]>(["Na", "Mg", "Al", "Si"]);

  const phaseFilter: ElementPhaseFilter = state.phaseFilter ?? "all";
  const periodFilter = state.periodFilter ?? null;
  const groupFilter = state.groupFilter ?? null;
  const formulaInput = state.formulaInput ?? "H2SO4";
  const isTempModified = Math.abs(tempK - ROOM_TEMP_K) >= 0.5;

  const updateState = useCallback(
    (updater: (prev: PeriodicTableToolState) => PeriodicTableToolState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  // 将 highlightedElements 归一化为元素符号集合，兼容原子序数或符号输入
  const highlightedSymbolSet = useMemo(() => {
    const set = new Set<string>();
    for (const token of state.highlightedElements) {
      const found = findElementByToken(token);
      if (found) set.add(found.symbol);
    }
    return set;
  }, [state.highlightedElements]);

  const selectedElementObj: ChemicalElementInfo = useMemo(() => {
    return (
      findElementByToken(state.selectedElement) ??
      PERIODIC_ELEMENTS[10] /* 默认 Na */
    );
  }, [state.selectedElement]);

  // 动态相态统计（随温度滑块实时更新）
  const dynamicPhaseCounts = useMemo(() => {
    let solid = 0;
    let liquid = 0;
    let gas = 0;
    let unknown = 0;
    for (const el of PERIODIC_ELEMENTS) {
      const p = getElementPhaseAtTemp(el, tempK);
      if (p === "solid") solid += 1;
      else if (p === "liquid") liquid += 1;
      else if (p === "gas") gas += 1;
      else unknown += 1;
    }
    return { solid, liquid, gas, unknown };
  }, [tempK]);

  const combinableSet = useMemo(
    () => (compoundBasket.length > 0 ? getCombinableElements(compoundBasket) : null),
    [compoundBasket],
  );

  const searchLower = state.searchQuery.trim().toLowerCase();

  const matchesFilter = useCallback(
    (el: ChemicalElementInfo): boolean => {
      if (state.categoryFilter !== "all" && el.category !== state.categoryFilter) {
        return false;
      }
      if (phaseFilter !== "all") {
        const dynPhase = getElementPhaseAtTemp(el, tempK);
        if (dynPhase !== phaseFilter) return false;
      }
      if (periodFilter !== null && el.period !== periodFilter) {
        return false;
      }
      if (groupFilter !== null && el.group !== groupFilter) {
        return false;
      }
      if (combinableSet && rightTab === "compounds" && !combinableSet.has(el.symbol)) {
        return false;
      }
      if (!searchLower) return true;
      return (
        String(el.atomicNumber) === searchLower ||
        el.symbol.toLowerCase().includes(searchLower) ||
        el.nameZh.includes(state.searchQuery.trim()) ||
        el.nameEn.toLowerCase().includes(searchLower)
      );
    },
    [
      combinableSet,
      groupFilter,
      periodFilter,
      phaseFilter,
      rightTab,
      searchLower,
      state.categoryFilter,
      state.searchQuery,
      tempK,
    ],
  );

  const matchedCount = useMemo(
    () => PERIODIC_ELEMENTS.filter(matchesFilter).length,
    [matchesFilter],
  );

  const molarMassResult = useMemo(
    () => calculateMolarMass(formulaInput),
    [formulaInput],
  );

  const appendSymbolToFormula = useCallback(
    (symbol: string) => {
      updateState((prev) => ({
        ...prev,
        formulaInput: `${prev.formulaInput ?? ""}${symbol}`.slice(0, 80),
      }));
    },
    [updateState],
  );

  const toggleSymbolInBasket = useCallback((symbol: string) => {
    setCompoundBasket((prev) =>
      prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol].slice(0, 5),
    );
  }, []);

  const toggleSymbolInCompare = useCallback((symbol: string) => {
    setCompareSymbols((prev) => {
      if (prev.includes(symbol)) return prev.filter((s) => s !== symbol);
      if (prev.length >= 4) return prev;
      return [...prev, symbol];
    });
  }, []);

  const handleSelectElement = (el: ChemicalElementInfo) => {
    updateState((prev) => ({
      ...prev,
      selectedElement: el.symbol,
      ...(formulaInputMode && !isReadonly
        ? { formulaInput: `${prev.formulaInput ?? ""}${el.symbol}`.slice(0, 80) }
        : {}),
    }));
    if (compoundPickMode && !isReadonly) {
      toggleSymbolInBasket(el.symbol);
    }
  };

  const handleToggleHighlight = (symbol: string) => {
    if (isReadonly) return;
    updateState((prev) => {
      const normalized = new Set<string>();
      for (const token of prev.highlightedElements) {
        const found = findElementByToken(token);
        if (found) normalized.add(found.symbol);
      }
      if (normalized.has(symbol)) {
        normalized.delete(symbol);
      } else {
        normalized.add(symbol);
      }
      return {
        ...prev,
        highlightedElements: Array.from(normalized),
      };
    });
  };

  const handleSetCategory = (cat: ElementCategoryKey) => {
    updateState((prev) => ({
      ...prev,
      categoryFilter: cat,
    }));
  };

  const handleSetPhase = (phase: ElementPhaseFilter) => {
    updateState((prev) => ({
      ...prev,
      phaseFilter: phase,
    }));
  };

  const handleSendCompoundToMolarMass = (formula: string) => {
    updateState((prev) => ({ ...prev, formulaInput: formula }));
    setRightTab("molar-mass");
  };

  const handleReset = () => {
    if (isReadonly) return;
    const def = createDefaultPeriodicTableState();
    setState(def);
    onStateChange?.(def);
    setTempK(ROOM_TEMP_K);
    setHeatmapMode("category");
    setCompoundBasket([]);
    setCompoundPickMode(false);
    setFormulaInputMode(false);
  };

  const mainElements = useMemo(
    () => PERIODIC_ELEMENTS.filter((e) => e.displayRow <= 7),
    [],
  );
  const lanthanides = useMemo(
    () => PERIODIC_ELEMENTS.filter((e) => e.displayRow === 9),
    [],
  );
  const actinides = useMemo(
    () => PERIODIC_ELEMENTS.filter((e) => e.displayRow === 10),
    [],
  );

  const activeHeatmapMeta = HEATMAP_MODE_MAP[heatmapMode];

  const renderElementCell = (el: ChemicalElementInfo) => {
    const matched = matchesFilter(el);
    const isSelected = selectedElementObj.atomicNumber === el.atomicNumber;
    const isHighlighted = highlightedSymbolSet.has(el.symbol);
    const isInBasket = compoundBasket.includes(el.symbol);
    const catMeta = CATEGORY_META_MAP[el.category];
    const dynPhase = getElementPhaseAtTemp(el, tempK);
    const phaseMeta = DYNAMIC_PHASE_META[dynPhase];

    const heatNorm = computeHeatmapNormalized(el, heatmapMode);
    const heatStyle =
      heatmapMode !== "category" && heatNorm !== null
        ? getHeatmapSwatchColor(heatNorm, theme)
        : undefined;
    const heatShortVal =
      heatmapMode !== "category" ? formatHeatmapCellShortValue(el, heatmapMode) : null;

    const showPhaseBadge = isTempModified || dynPhase === "gas" || dynPhase === "liquid";

    return (
      <button
        key={el.atomicNumber}
        type="button"
        data-testid={`pt-element-${el.symbol}`}
        data-phase={dynPhase}
        aria-label={`${el.atomicNumber}号元素 ${el.nameZh} (${el.symbol})，当前${phaseMeta.labelZh}`}
        aria-pressed={isSelected}
        onClick={() => handleSelectElement(el)}
        style={{
          gridColumnStart: el.displayCol,
          gridRowStart: el.displayRow <= 7 ? el.displayRow : undefined,
          ...(heatStyle
            ? {
                backgroundColor: heatStyle.backgroundColor,
                borderColor: heatStyle.borderColor,
              }
            : {}),
        }}
        className={`relative flex min-h-14 flex-col items-center justify-center rounded-sm border px-1 py-1 text-center transition-[background-color,border-color,transform] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink-you ${
          heatmapMode === "category"
            ? catMeta.cellClass
            : heatStyle
              ? ""
              : "border-dashed border-line-soft bg-paper-shade/40"
        } ${isTempModified && heatmapMode === "category" ? phaseMeta.cellBorderClass : ""} ${
          matched ? "opacity-100" : "opacity-20"
        } ${
          isSelected
            ? "ring-2 ring-ink-you ring-offset-1 ring-offset-paper"
            : isInBasket
              ? "ring-2 ring-green"
              : isHighlighted
                ? "ring-2 ring-marker/80"
                : "hover:border-ink-you/70"
        }`}
      >
        <span className="flex w-full items-center justify-between font-mono text-xs leading-none text-ink-muted tabular-nums">
          <span>{el.atomicNumber}</span>
          {showPhaseBadge ? (
            <span
              className={
                dynPhase === "gas"
                  ? "font-bold text-marker"
                  : dynPhase === "liquid"
                    ? "font-bold text-ink-you"
                    : "text-ink-muted"
              }
            >
              {phaseMeta.shortZh}
            </span>
          ) : (
            <span />
          )}
        </span>
        <span className="font-mono text-sm font-bold leading-tight text-ink">
          {el.symbol}
        </span>
        <span className="truncate text-xs leading-tight text-ink-soft tabular-nums">
          {heatShortVal !== null ? heatShortVal : el.nameZh}
        </span>
        {isHighlighted ? (
          <span
            aria-hidden="true"
            className="absolute right-1 bottom-1 size-1.5 rounded-full bg-marker"
          />
        ) : null}
      </button>
    );
  };

  const selectedCategoryMeta = CATEGORY_META_MAP[selectedElementObj.category];
  const selectedDynPhase = getElementPhaseAtTemp(selectedElementObj, tempK);
  const selectedDynPhaseMeta = DYNAMIC_PHASE_META[selectedDynPhase];
  const isSelectedHighlighted = highlightedSymbolSet.has(selectedElementObj.symbol);
  const electronShellNumbers = useMemo(
    () =>
      selectedElementObj.electronShells
        .split(",")
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0),
    [selectedElementObj.electronShells],
  );

  const displayedTempStr =
    tempUnit === "K"
      ? `${Math.round(tempK)} K`
      : `${kelvinToCelsius(tempK).toFixed(0)} °C`;

  return (
    <div className="space-y-3.5" data-testid="periodic-table-plugin">
      {/* 顶部检索、状态筛选与周期/族筛选条 */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-muted" />
            <Input
              value={state.searchQuery}
              onChange={(e) => {
                const nextQuery = e.target.value;
                updateState((prev) => ({ ...prev, searchQuery: nextQuery }));
              }}
              placeholder="搜索原子序数、符号或中英文名（如 Na / 铁）..."
              aria-label="搜索化学元素"
              data-testid="pt-search-input"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label="按当前温度状态筛选"
          >
            {PHASE_META.map((item) => {
              const active = phaseFilter === item.key;
              return (
                <Button
                  key={item.key}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  aria-pressed={active}
                  data-testid={`pt-phase-${item.key}`}
                  onClick={() => handleSetPhase(item.key)}
                  className="h-7 px-2 text-xs"
                >
                  {item.labelZh}
                </Button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-1 text-xs text-ink-muted">
              <span>周期</span>
              <select
                aria-label="按周期筛选"
                data-testid="pt-period-select"
                value={periodFilter ?? ""}
                onChange={(e) => {
                  const val = e.target.value ? Number(e.target.value) : null;
                  updateState((prev) => ({ ...prev, periodFilter: val }));
                }}
                className="h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
              >
                <option value="">全部</option>
                {[1, 2, 3, 4, 5, 6, 7].map((p) => (
                  <option key={p} value={p}>
                    第 {p} 周期
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1 text-xs text-ink-muted">
              <span>族</span>
              <select
                aria-label="按族筛选"
                data-testid="pt-group-select"
                value={groupFilter ?? ""}
                onChange={(e) => {
                  const val = e.target.value ? Number(e.target.value) : null;
                  updateState((prev) => ({ ...prev, groupFilter: val }));
                }}
                className="h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
              >
                <option value="">全部</option>
                {Array.from({ length: 18 }, (_, idx) => idx + 1).map((g) => (
                  <option key={g} value={g}>
                    第 {g} 族
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="text-xs tabular-nums" data-testid="pt-matched-count">
            命中 {matchedCount} / 118 种
          </Badge>
          {highlightedSymbolSet.size > 0 ? (
            <Badge variant="secondary" className="gap-1 text-xs">
              <Sparkles className="size-3 text-marker" />
              <span>已高亮 {highlightedSymbolSet.size} 种</span>
            </Badge>
          ) : null}
          {!isReadonly ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleReset}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RotateCcw className="size-3.5" />
              <span>重置视图</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 温度相态模拟条（0 K – 6000 K）与 8 维热力图着色切换 */}
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
        {/* 温度滑块动态相态模拟 */}
        <Paper
          stock="paper"
          rules="none"
          seed="pt-temp-sim"
          data-testid="pt-temperature-panel"
          className="space-y-2 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
              <Thermometer className="size-3.5 text-marker" />
              <span>温度动态相态模拟（0 K – 6000 K）</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Badge
                variant="secondary"
                className="font-mono text-xs font-bold tabular-nums"
                data-testid="pt-temperature-display"
              >
                {displayedTempStr}
              </Badge>
              <div className="flex rounded-sm border border-line-soft p-0.5">
                {(["C", "K"] as const).map((unit) => (
                  <button
                    key={unit}
                    type="button"
                    data-testid={`pt-temp-unit-${unit}`}
                    onClick={() => setTempUnit(unit)}
                    className={`rounded-sm px-1.5 py-0.5 font-mono text-xs ${
                      tempUnit === unit
                        ? "bg-ink-you/15 font-bold text-ink-you"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {unit === "C" ? "°C" : "K"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <input
            type="range"
            min={MIN_TEMP_K}
            max={MAX_TEMP_K}
            step={5}
            disabled={isReadonly}
            value={Math.round(tempK)}
            aria-label="调节温度模拟元素固态液态气态变化"
            data-testid="pt-temperature-slider"
            onChange={(e) => setTempK(Number(e.target.value))}
            className="h-2 w-full cursor-pointer accent-marker"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {TEMPERATURE_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  size="sm"
                  disabled={isReadonly}
                  variant={Math.abs(tempK - preset.tempK) < 2 ? "secondary" : "outline"}
                  data-testid={`pt-temp-preset-${preset.id}`}
                  onClick={() => setTempK(preset.tempK)}
                  className="h-6 px-2 font-mono text-xs"
                >
                  {preset.labelZh}
                </Button>
              ))}
            </div>
            <div
              className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums"
              data-testid="pt-phase-counts"
            >
              <span className="text-ink">固 {dynamicPhaseCounts.solid}</span>
              <span className="text-ink-you">液 {dynamicPhaseCounts.liquid}</span>
              <span className="text-marker">气 {dynamicPhaseCounts.gas}</span>
            </div>
          </div>
        </Paper>

        {/* 多维属性热力图着色切换 */}
        <Paper
          stock="paper"
          rules="none"
          seed="pt-heatmap-panel"
          data-testid="pt-heatmap-panel"
          className="space-y-2 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
              <Flame className="size-3.5 text-ink-you" />
              <span>多维属性热力图着色</span>
            </div>
            <Badge variant="outline" className="text-xs">
              当前：{activeHeatmapMeta.labelZh}
              {activeHeatmapMeta.unit ? ` (${activeHeatmapMeta.unit})` : ""}
            </Badge>
          </div>

          <div className="flex flex-wrap gap-1" role="group" aria-label="切换热力图着色属性">
            {HEATMAP_MODES.map((m) => {
              const active = heatmapMode === m.key;
              return (
                <Button
                  key={m.key}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  aria-pressed={active}
                  data-testid={`pt-heatmap-${m.key}`}
                  onClick={() => setHeatmapMode(m.key)}
                  className={`h-6 px-2 text-xs ${active ? "border-ink-you font-bold" : ""}`}
                >
                  {m.labelZh}
                </Button>
              );
            })}
          </div>

          {/* 离散哑光色阶标尺（零 gradient 红线） */}
          {heatmapMode !== "category" ? (
            <div className="space-y-1 pt-0.5" data-testid="pt-heatmap-legend">
              <div className="grid grid-cols-8 gap-1">
                {LEGEND_STEPS.map((step) => {
                  const swatch = getHeatmapSwatchColor(step, theme);
                  return (
                    <div
                      key={step}
                      className="h-2.5 rounded-sm border"
                      style={{
                        backgroundColor: swatch.backgroundColor,
                        borderColor: swatch.borderColor,
                      }}
                    />
                  );
                })}
              </div>
              <div className="flex items-center justify-between font-mono text-xs text-ink-muted tabular-nums">
                <span>低：{activeHeatmapMeta.minLabel}</span>
                <span>虚线框 = 暂无实测值</span>
                <span>高：{activeHeatmapMeta.maxLabel}</span>
              </div>
            </div>
          ) : (
            <div className="text-xs text-ink-muted">
              当前按元素化学家族着色；点击任意属性按钮即可在 118 元素主表上直观对比周期律热力趋势。
            </div>
          )}
        </Paper>
      </div>

      {/* 分类筛选药丸 */}
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label="按元素类别筛选"
      >
        {ELEMENT_CATEGORY_META.map((cat) => {
          const active = state.categoryFilter === cat.key;
          return (
            <Button
              key={cat.key}
              type="button"
              size="sm"
              variant={active ? "secondary" : "outline"}
              aria-pressed={active}
              data-testid={`pt-cat-${cat.key}`}
              onClick={() => handleSetCategory(cat.key)}
              className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
            >
              {cat.labelZh}
            </Button>
          );
        })}
      </div>

      {/* 上置全宽 18 列完整元素周期表 + 下置宽屏双栏（左：属性/轨道/同位素，右：摩尔质量/化合物组合）+ 底部多元素对比 */}
      <SubjectToolWorkspaceLayout
        stage={
          <ScrollCueContainer
            direction="horizontal"
            className="rounded-sm border border-line-soft bg-paper-shade/30 p-2.5"
            viewportClassName="pb-1"
          >
            <div className="min-w-[940px] space-y-2.5">
              {/* 族序标头 */}
              <div className="grid grid-cols-18 gap-1 text-center font-mono text-xs text-ink-muted">
                {Array.from({ length: 18 }, (_, i) => i + 1).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() =>
                      updateState((prev) => ({
                        ...prev,
                        groupFilter: prev.groupFilter === g ? null : g,
                      }))
                    }
                    className={`rounded-sm py-0.5 transition-colors hover:bg-paper-shade ${
                      groupFilter === g ? "bg-ink-you/15 font-bold text-ink-you" : ""
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>

              <div
                className="grid grid-cols-18 gap-1"
                role="grid"
                aria-label="化学元素周期表主表"
              >
                {mainElements.map(renderElementCell)}
                {/* 第 6、7 周期第 3 族镧系/锕系引导占位 */}
                <button
                  type="button"
                  onClick={() => handleSetCategory("lanthanide")}
                  style={{ gridColumnStart: 3, gridRowStart: 6 }}
                  className="flex min-h-14 flex-col items-center justify-center rounded-sm border border-dashed border-line-soft bg-paper/60 px-1 text-center text-xs text-ink-muted hover:border-ink-you"
                >
                  <span className="font-mono font-bold">57–71</span>
                  <span>镧系</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSetCategory("actinide")}
                  style={{ gridColumnStart: 3, gridRowStart: 7 }}
                  className="flex min-h-14 flex-col items-center justify-center rounded-sm border border-dashed border-line-soft bg-paper/60 px-1 text-center text-xs text-ink-muted hover:border-ink-you"
                >
                  <span className="font-mono font-bold">89–103</span>
                  <span>锕系</span>
                </button>
              </div>

              {/* 镧系与锕系独立行 */}
              <div className="space-y-1 border-t border-dashed border-line-soft pt-2">
                <div className="grid grid-cols-18 items-center gap-1">
                  <div className="col-span-2 pr-1 text-right text-xs font-medium text-ink-muted">
                    镧系 (57–71)
                  </div>
                  {lanthanides.map((el) => (
                    <div key={el.atomicNumber} className="col-span-1">
                      {renderElementCell(el)}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-18 items-center gap-1">
                  <div className="col-span-2 pr-1 text-right text-xs font-medium text-ink-muted">
                    锕系 (89–103)
                  </div>
                  {actinides.map((el) => (
                    <div key={el.atomicNumber} className="col-span-1">
                      {renderElementCell(el)}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </ScrollCueContainer>
        }
        controls={
          <>
            {/* 左栏：选中元素详情 / 电子轨道盒图 / 同位素列表 */}
            <Paper
              stock="paper"
              rules="none"
              seed={`pt-detail-${selectedElementObj.symbol}`}
              data-testid="pt-detail-panel"
              className="space-y-3 p-4"
            >
              {/* 元素标题头部 */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex size-16 shrink-0 flex-col items-center justify-center rounded-sm border-2 ${selectedCategoryMeta.cellClass}`}
                  >
                    <span className="font-mono text-xs leading-none text-ink-muted tabular-nums">
                      {selectedElementObj.atomicNumber}
                    </span>
                    <span className="font-mono text-2xl font-bold leading-tight text-ink">
                      {selectedElementObj.symbol}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h5 className="font-hand text-xl font-bold text-ink">
                        {selectedElementObj.nameZh}
                      </h5>
                      <span className="font-mono text-sm text-ink-muted">
                        {selectedElementObj.nameEn}
                      </span>
                      <Badge
                        variant="outline"
                        className={`text-xs ${selectedCategoryMeta.badgeClass}`}
                      >
                        {selectedCategoryMeta.labelZh}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={`text-xs ${selectedDynPhaseMeta.badgeClass}`}
                      >
                        {isTempModified
                          ? `${displayedTempStr} ${selectedDynPhaseMeta.labelZh}`
                          : `常温${PHASE_LABEL_MAP[selectedElementObj.phase]}`}
                      </Badge>
                    </div>
                    <p className="text-xs text-ink-muted tabular-nums">
                      第 {selectedElementObj.period} 周期 · 第 {selectedElementObj.group} 族 ·
                      相对原子质量{" "}
                      <span className="font-mono font-bold text-ink">
                        {selectedElementObj.atomicMass}
                      </span>
                    </p>
                  </div>
                </div>

                {!isReadonly ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="pt-append-to-formula-btn"
                      onClick={() => appendSymbolToFormula(selectedElementObj.symbol)}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      <Plus className="size-3.5" />
                      <span>加入化学式</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={
                        compoundBasket.includes(selectedElementObj.symbol)
                          ? "secondary"
                          : "outline"
                      }
                      data-testid="pt-add-to-basket-btn"
                      onClick={() => {
                        toggleSymbolInBasket(selectedElementObj.symbol);
                        setRightTab("compounds");
                      }}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      <FlaskConical className="size-3.5" />
                      <span>化合物篮</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={isSelectedHighlighted ? "secondary" : "outline"}
                      data-testid="pt-toggle-highlight-btn"
                      onClick={() => handleToggleHighlight(selectedElementObj.symbol)}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      {isSelectedHighlighted ? (
                        <>
                          <BookmarkCheck className="size-3.5 text-marker" />
                          <span>已高亮</span>
                        </>
                      ) : (
                        <>
                          <Bookmark className="size-3.5" />
                          <span>高亮</span>
                        </>
                      )}
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Ptable 经典子视图切换：属性详情 / 电子轨道 / 同位素 */}
              <div
                className="flex flex-wrap items-center gap-1.5 border-y border-line-soft py-2"
                role="tablist"
                aria-label="元素详情子视图"
              >
                {(
                  [
                    { id: "properties", label: "物性详情", icon: Layers },
                    { id: "orbitals", label: "电子轨道盒图", icon: Atom },
                    { id: "isotopes", label: "同位素列表", icon: ArrowRightLeft },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = leftTab === tab.id;
                  return (
                    <Button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      size="sm"
                      variant={active ? "secondary" : "outline"}
                      data-testid={`pt-subview-${tab.id}`}
                      onClick={() => setLeftTab(tab.id)}
                      className={`h-7 gap-1 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
                    >
                      <Icon className="size-3.5" />
                      <span>{tab.label}</span>
                    </Button>
                  );
                })}
              </div>

              {leftTab === "properties" ? (
                <>
                  {/* 电子排布与能层可视化 */}
                  <div className="flex flex-col gap-3 rounded-sm border border-line-soft bg-paper/75 p-3 sm:flex-row sm:items-center">
                    <BohrShellDiagram
                      symbol={selectedElementObj.symbol}
                      shells={electronShellNumbers}
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <div className="text-xs font-medium text-ink-muted">电子排布式</div>
                        <div
                          className="mt-0.5 font-mono text-sm font-bold text-ink"
                          data-testid="pt-electron-config"
                        >
                          {selectedElementObj.electronConfig}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-medium text-ink-muted">
                          各能层电子数（K → Q）
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {electronShellNumbers.map((count, idx) => (
                            <Badge
                              key={idx}
                              variant="secondary"
                              className="font-mono text-xs tabular-nums"
                            >
                              {SHELL_NAMES[idx] ?? `L${idx + 1}`}: {count}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 物性指标矩阵（9 项完整物性） */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">电负性 (Pauling)</div>
                      <div className="mt-1 font-mono text-sm font-bold text-ink tabular-nums">
                        {selectedElementObj.electronegativity !== null
                          ? selectedElementObj.electronegativity.toFixed(2)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">原子半径</div>
                      <div className="mt-1 font-mono text-sm font-bold text-ink tabular-nums">
                        {selectedElementObj.atomicRadiusPm !== null
                          ? `${selectedElementObj.atomicRadiusPm} pm`
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">第一电离能</div>
                      <div className="mt-1 font-mono text-sm font-bold text-ink tabular-nums">
                        {selectedElementObj.firstIonizationKjMol !== null
                          ? `${selectedElementObj.firstIonizationKjMol} kJ/mol`
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">熔点</div>
                      <div className="mt-1 font-mono text-xs font-bold text-ink tabular-nums">
                        {formatTemperature(selectedElementObj.meltingPointC)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">沸点</div>
                      <div className="mt-1 font-mono text-xs font-bold text-ink tabular-nums">
                        {formatTemperature(selectedElementObj.boilingPointC)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">常温密度</div>
                      <div className="mt-1 font-mono text-sm font-bold text-ink tabular-nums">
                        {formatDensity(selectedElementObj.densityGCm3)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">常见氧化态</div>
                      <div className="mt-1 font-mono text-xs font-bold text-ink tabular-nums">
                        {selectedElementObj.commonValences}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">发现年代</div>
                      <div className="mt-1 font-mono text-sm font-bold text-ink tabular-nums">
                        {formatDiscoveryYear(selectedElementObj.discoveryYear)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
                      <div className="text-xs text-ink-muted">常温状态</div>
                      <div className="mt-1 text-sm font-bold text-ink">
                        {PHASE_LABEL_MAP[selectedElementObj.phase]}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-3">
                      <div className="text-xs font-bold text-ink">K12 常见性质与反应要点</div>
                      <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                        {selectedElementObj.k12Notes}
                      </p>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper/70 p-3">
                      <div className="text-xs font-bold text-ink">典型应用领域</div>
                      <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                        {selectedElementObj.applications}
                      </p>
                    </div>
                  </div>
                </>
              ) : leftTab === "orbitals" ? (
                <OrbitalDiagramPanel element={selectedElementObj} />
              ) : (
                <IsotopesPanel element={selectedElementObj} />
              )}
            </Paper>

            {/* 右栏：摩尔质量计算器 / 化合物组合器 */}
            <Paper
              stock="paper"
              rules="none"
              seed="pt-molar-mass-calc"
              data-testid="pt-molar-mass-panel"
              className="space-y-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2">
                <div className="flex items-center gap-1.5" role="tablist" aria-label="右侧化学工具切换">
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === "molar-mass"}
                    size="sm"
                    variant={rightTab === "molar-mass" ? "secondary" : "outline"}
                    data-testid="pt-right-tab-molar-mass"
                    onClick={() => setRightTab("molar-mass")}
                    className={`h-7 gap-1 px-2.5 text-xs ${rightTab === "molar-mass" ? "border-ink-you font-bold" : ""}`}
                  >
                    <Calculator className="size-3.5" />
                    <span>摩尔质量计算器</span>
                  </Button>
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === "compounds"}
                    size="sm"
                    variant={rightTab === "compounds" ? "secondary" : "outline"}
                    data-testid="pt-right-tab-compounds"
                    onClick={() => setRightTab("compounds")}
                    className={`h-7 gap-1 px-2.5 text-xs ${rightTab === "compounds" ? "border-ink-you font-bold" : ""}`}
                  >
                    <FlaskConical className="size-3.5" />
                    <span>化合物组合器</span>
                    {compoundBasket.length > 0 ? (
                      <Badge variant="outline" className="ml-0.5 px-1 font-mono text-xs">
                        {compoundBasket.length}
                      </Badge>
                    ) : null}
                  </Button>
                </div>

                {rightTab === "molar-mass" && !isReadonly ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={formulaInputMode ? "secondary" : "outline"}
                    aria-pressed={formulaInputMode}
                    data-testid="pt-formula-click-mode-btn"
                    onClick={() => setFormulaInputMode((v) => !v)}
                    className="h-7 px-2 text-xs"
                  >
                    {formulaInputMode ? "点击周期表输入：开" : "点击周期表输入"}
                  </Button>
                ) : null}
              </div>

              {rightTab === "molar-mass" ? (
                <>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={formulaInput}
                      readOnly={isReadonly}
                      onChange={(e) => {
                        const nextFormula = e.target.value;
                        updateState((prev) => ({ ...prev, formulaInput: nextFormula }));
                      }}
                      placeholder="输入化学式，如 H2SO4、Ca(OH)2、CuSO4·5H2O"
                      aria-label="化学式输入框"
                      data-testid="pt-formula-input"
                      className="h-8 font-mono text-xs"
                    />
                    {!isReadonly ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label="清空化学式"
                        onClick={() => updateState((prev) => ({ ...prev, formulaInput: "" }))}
                        className="h-8 px-2 text-xs"
                      >
                        <Eraser className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>

                  {/* 常见化学式快捷预设 */}
                  <div className="flex flex-wrap gap-1" role="group" aria-label="常见化学式预设">
                    {COMMON_FORMULA_PRESETS.map((preset) => (
                      <Button
                        key={preset.formula}
                        type="button"
                        size="sm"
                        variant={formulaInput === preset.formula ? "secondary" : "outline"}
                        disabled={isReadonly}
                        data-testid={`pt-formula-preset-${preset.formula}`}
                        onClick={() =>
                          updateState((prev) => ({ ...prev, formulaInput: preset.formula }))
                        }
                        className="h-6 px-2 font-mono text-xs"
                      >
                        {preset.formula}
                      </Button>
                    ))}
                  </div>

                  {molarMassResult.ok ? (
                    <div className="space-y-3" data-testid="pt-molar-mass-result">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/55 p-3">
                        <div>
                          <div className="text-xs text-ink-muted">摩尔质量 (M)</div>
                          <div className="font-mono text-2xl font-bold text-ink tabular-nums">
                            {molarMassResult.totalMolarMass.toFixed(3)}{" "}
                            <span className="text-xs font-normal text-ink-muted">g/mol</span>
                          </div>
                        </div>
                        <Badge variant="outline" className="font-mono text-xs tabular-nums">
                          共 {molarMassResult.totalAtomCount} 个原子
                        </Badge>
                      </div>

                      <div className="space-y-2">
                        <div className="text-xs font-medium text-ink-muted">
                          各元素组成与质量分数（%）
                        </div>
                        {molarMassResult.breakdown.map((item) => (
                          <div
                            key={item.symbol}
                            data-testid={`pt-molar-row-${item.symbol}`}
                            className="space-y-1 rounded-sm border border-line-soft bg-paper/75 p-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-ink">
                                <span className="font-mono font-bold">{item.symbol}</span>{" "}
                                {item.nameZh} × {item.count}
                              </span>
                              <span className="font-mono text-ink-soft tabular-nums">
                                {item.subtotalMass.toFixed(2)} g/mol ·{" "}
                                <strong className="text-ink">
                                  {item.massPercent.toFixed(2)}%
                                </strong>
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-shade">
                              <div
                                className="h-full rounded-full bg-ink-you"
                                style={{
                                  width: `${Math.min(100, Math.max(1, item.massPercent))}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div
                      data-testid="pt-molar-mass-error"
                      className="rounded-sm border border-dashed border-red/40 bg-red/5 p-3 text-xs text-red"
                    >
                      {molarMassResult.error}
                    </div>
                  )}
                </>
              ) : (
                <CompoundsCombinerPanel
                  basket={compoundBasket}
                  isReadonly={isReadonly}
                  compoundPickMode={compoundPickMode}
                  onTogglePickMode={() => setCompoundPickMode((v) => !v)}
                  onRemoveSymbol={toggleSymbolInBasket}
                  onSetBasket={setCompoundBasket}
                  onClearBasket={() => setCompoundBasket([])}
                  onSendToMolarMass={handleSendCompoundToMolarMass}
                />
              )}
            </Paper>
          </>
        }
        footer={
          <ElementComparisonPanel
            compareSymbols={compareSymbols}
            selectedElement={selectedElementObj}
            isReadonly={isReadonly}
            onToggleCompare={toggleSymbolInCompare}
            onSetCompareSymbols={setCompareSymbols}
            onClearCompare={() => setCompareSymbols([])}
            onSelectElement={handleSelectElement}
          />
        }
      />
    </div>
  );
}

export default PeriodicTablePlugin;
