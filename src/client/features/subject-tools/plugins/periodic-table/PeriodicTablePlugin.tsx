import { useCallback, useMemo, useState } from "react";
import { Bookmark, BookmarkCheck, RotateCcw, Search, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  createDefaultPeriodicTableState,
  deserializePeriodicTableState,
} from "../../state";
import type {
  ElementCategoryKey,
  PeriodicTableToolState,
  SubjectToolContextProps,
} from "../../types";
import {
  CATEGORY_META_MAP,
  ELEMENT_CATEGORY_META,
  findElementByToken,
  PERIODIC_ELEMENTS,
  type ChemicalElementInfo,
} from "./elements-data";

export function PeriodicTablePlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<PeriodicTableToolState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<PeriodicTableToolState>(() =>
    deserializePeriodicTableState(initialState),
  );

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

  const searchLower = state.searchQuery.trim().toLowerCase();

  const matchesFilter = useCallback(
    (el: ChemicalElementInfo): boolean => {
      if (state.categoryFilter !== "all" && el.category !== state.categoryFilter) {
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
    [searchLower, state.categoryFilter, state.searchQuery],
  );

  const matchedCount = useMemo(
    () => PERIODIC_ELEMENTS.filter(matchesFilter).length,
    [matchesFilter],
  );

  const handleSelectElement = (el: ChemicalElementInfo) => {
    updateState((prev) => ({
      ...prev,
      selectedElement: el.symbol,
    }));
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

  const handleReset = () => {
    if (isReadonly) return;
    const def = createDefaultPeriodicTableState();
    setState(def);
    onStateChange?.(def);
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

  const renderElementCell = (el: ChemicalElementInfo) => {
    const matched = matchesFilter(el);
    const isSelected = selectedElementObj.atomicNumber === el.atomicNumber;
    const isHighlighted = highlightedSymbolSet.has(el.symbol);
    const catMeta = CATEGORY_META_MAP[el.category];

    return (
      <button
        key={el.atomicNumber}
        type="button"
        data-testid={`pt-element-${el.symbol}`}
        aria-label={`${el.atomicNumber}号元素 ${el.nameZh} (${el.symbol})`}
        aria-pressed={isSelected}
        onClick={() => handleSelectElement(el)}
        style={{
          gridColumnStart: el.displayCol,
          gridRowStart: el.displayRow <= 7 ? el.displayRow : undefined,
        }}
        className={`relative flex min-h-14 flex-col items-center justify-center rounded-sm border px-1 py-1 text-center transition-[background-color,border-color,transform] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink-you ${
          catMeta.cellClass
        } ${matched ? "opacity-100" : "opacity-25"} ${
          isSelected
            ? "ring-2 ring-ink-you ring-offset-1 ring-offset-paper"
            : isHighlighted
              ? "ring-2 ring-marker/80"
              : "hover:border-ink-you/70"
        }`}
      >
        <span className="self-start font-mono text-xs leading-none text-ink-muted tabular-nums">
          {el.atomicNumber}
        </span>
        <span className="font-mono text-sm font-bold leading-tight text-ink">
          {el.symbol}
        </span>
        <span className="truncate text-xs leading-tight text-ink-soft">
          {el.nameZh}
        </span>
        {isHighlighted ? (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 size-1.5 rounded-full bg-marker"
          />
        ) : null}
      </button>
    );
  };

  const selectedCategoryMeta = CATEGORY_META_MAP[selectedElementObj.category];
  const isSelectedHighlighted = highlightedSymbolSet.has(selectedElementObj.symbol);
  const electronShellParts = selectedElementObj.electronShells.split(",").map((s) => s.trim());

  return (
    <div className="space-y-4" data-testid="periodic-table-plugin">
      {/* 顶部检索与分类筛选条 */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-xs">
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

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="text-xs tabular-nums">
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
              data-testid={`pt-cat-${cat.key}`}
              onClick={() => handleSetCategory(cat.key)}
              className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
            >
              {cat.labelZh}
            </Button>
          );
        })}
      </div>

      {/* 18 列完整元素周期表（横向溢出平滑滚动容器） */}
      <ScrollCueContainer
        direction="horizontal"
        className="rounded-sm border border-line-soft bg-paper-shade/30 p-2.5"
        viewportClassName="pb-1"
      >
        <div className="min-w-[920px] space-y-2.5">
          <div
            className="grid grid-cols-18 gap-1"
            role="grid"
            aria-label="化学元素周期表主表"
          >
            {mainElements.map(renderElementCell)}
            {/* 第 6、7 周期第 3 族镧系/锕系引导占位 */}
            <div
              style={{ gridColumnStart: 3, gridRowStart: 6 }}
              className="flex min-h-14 flex-col items-center justify-center rounded-sm border border-dashed border-line-soft bg-paper/60 px-1 text-center text-xs text-ink-muted"
            >
              <span className="font-mono font-bold">57–71</span>
              <span>镧系</span>
            </div>
            <div
              style={{ gridColumnStart: 3, gridRowStart: 7 }}
              className="flex min-h-14 flex-col items-center justify-center rounded-sm border border-dashed border-line-soft bg-paper/60 px-1 text-center text-xs text-ink-muted"
            >
              <span className="font-mono font-bold">89–103</span>
              <span>锕系</span>
            </div>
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

      {/* 选中元素详情面板 */}
      <Paper
        stock="index-card"
        seed={`pt-detail-${selectedElementObj.symbol}`}
        data-testid="pt-detail-panel"
        className="space-y-3 p-4"
      >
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
                <Badge variant="outline" className={`text-xs ${selectedCategoryMeta.badgeClass}`}>
                  {selectedCategoryMeta.labelZh}
                </Badge>
              </div>
              <p className="text-xs text-ink-muted tabular-nums">
                第 {selectedElementObj.period} 周期 · 第 {selectedElementObj.group} 族 · 相对原子质量{" "}
                <span className="font-mono font-bold text-ink">{selectedElementObj.atomicMass}</span>
              </p>
            </div>
          </div>

          {!isReadonly ? (
            <Button
              type="button"
              size="sm"
              variant={isSelectedHighlighted ? "secondary" : "outline"}
              data-testid="pt-toggle-highlight-btn"
              onClick={() => handleToggleHighlight(selectedElementObj.symbol)}
              className="h-8 gap-1.5 text-xs"
            >
              {isSelectedHighlighted ? (
                <>
                  <BookmarkCheck className="size-3.5 text-marker" />
                  <span>已高亮标注</span>
                </>
              ) : (
                <>
                  <Bookmark className="size-3.5" />
                  <span>高亮该元素</span>
                </>
              )}
            </Button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
            <div className="text-xs font-medium text-ink-muted">电子层排布（K → Q）</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {electronShellParts.map((count, idx) => (
                <Badge key={idx} variant="secondary" className="font-mono text-xs tabular-nums">
                  {["K", "L", "M", "N", "O", "P", "Q"][idx] ?? `L${idx + 1}`}: {count}
                </Badge>
              ))}
            </div>
          </div>

          <div className="rounded-sm border border-line-soft bg-paper/70 p-2.5">
            <div className="text-xs font-medium text-ink-muted">常见化合价</div>
            <div className="mt-1.5 font-mono text-sm font-bold text-ink tabular-nums">
              {selectedElementObj.commonValences}
            </div>
          </div>
        </div>

        <div className="rounded-sm border border-line-soft bg-paper/70 p-3">
          <div className="text-xs font-bold text-ink">K12 常见性质与反应要点</div>
          <p className="mt-1 text-sm leading-relaxed text-ink-soft">
            {selectedElementObj.k12Notes}
          </p>
        </div>
      </Paper>
    </div>
  );
}

export default PeriodicTablePlugin;
