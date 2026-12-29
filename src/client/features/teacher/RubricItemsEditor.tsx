import { useState } from "react";
import { ChevronDown, Layers, Plus, Sparkles, Trash2 } from "lucide-react";
import type { AssignmentRubricItem, AssignmentRubricLevel } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { buildDefaultRubricLevels } from "./rubricTemplateHelpers";

export interface RubricItemsEditorProps {
  items: AssignmentRubricItem[];
  onChange: (next: AssignmentRubricItem[]) => void;
  testIdPrefix?: string;
}

export function RubricItemsEditor({
  items,
  onChange,
  testIdPrefix = "rubric-editor",
}: RubricItemsEditorProps) {
  const [expandedLevelsByIdx, setExpandedLevelsByIdx] = useState<Record<number, boolean>>({});

  const toggleLevelsExpanded = (idx: number) => {
    setExpandedLevelsByIdx((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  const updateItem = (idx: number, patch: Partial<AssignmentRubricItem>) => {
    onChange(items.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const updateLevel = (
    itemIdx: number,
    levelIdx: number,
    patch: Partial<AssignmentRubricLevel>,
  ) => {
    onChange(
      items.map((item, i) => {
        if (i !== itemIdx) return item;
        const currentLevels = Array.isArray(item.levels) ? item.levels : [];
        const nextLevels = currentLevels.map((lvl, li) =>
          li === levelIdx ? { ...lvl, ...patch } : lvl,
        );
        const highest = nextLevels.reduce((max, lvl) => Math.max(max, Number(lvl.points) || 0), 0);
        return {
          ...item,
          maxPoints: highest > (Number(item.maxPoints) || 0) ? highest : item.maxPoints,
          levels: nextLevels,
        };
      }),
    );
  };

  const addLevel = (itemIdx: number) => {
    onChange(
      items.map((item, i) => {
        if (i !== itemIdx) return item;
        const currentLevels = Array.isArray(item.levels) ? item.levels : [];
        const defaultPts =
          currentLevels.length === 0
            ? Math.max(1, Number(item.maxPoints) || 20)
            : Math.max(0, Math.round((Number(item.maxPoints) || 20) * 0.5));
        return {
          ...item,
          levels: [
            ...currentLevels,
            {
              label: `档位 ${currentLevels.length + 1}`,
              points: defaultPts,
              description: "",
            },
          ],
        };
      }),
    );
    setExpandedLevelsByIdx((prev) => ({ ...prev, [itemIdx]: true }));
  };

  const applyPresetLevels = (itemIdx: number) => {
    const target = items[itemIdx];
    if (!target) return;
    updateItem(itemIdx, { levels: buildDefaultRubricLevels(target.maxPoints) });
    setExpandedLevelsByIdx((prev) => ({ ...prev, [itemIdx]: true }));
  };

  const removeLevel = (itemIdx: number, levelIdx: number) => {
    onChange(
      items.map((item, i) => {
        if (i !== itemIdx) return item;
        const nextLevels = (item.levels ?? []).filter((_, li) => li !== levelIdx);
        if (nextLevels.length === 0) {
          const rest = { ...item };
          delete rest.levels;
          return rest;
        }
        return { ...item, levels: nextLevels };
      }),
    );
  };

  const clearLevels = (itemIdx: number) => {
    onChange(
      items.map((item, i) => {
        if (i !== itemIdx) return item;
        const rest = { ...item };
        delete rest.levels;
        return rest;
      }),
    );
  };

  return (
    <div className="space-y-2.5" data-testid={`${testIdPrefix}-list`}>
      {items.map((r, idx) => {
        const levels = Array.isArray(r.levels) ? r.levels : [];
        const isLevelsExpanded = Boolean(expandedLevelsByIdx[idx]);
        return (
          <div
            key={`${testIdPrefix}-item-${idx}`}
            data-testid={`${testIdPrefix}-item-${idx}`}
            className="space-y-2 rounded-sm border border-line-soft/70 bg-paper/70 p-2.5"
          >
            <div className="flex items-center gap-2">
              <Input
                value={r.criterion}
                placeholder="评分维度名称（如：思路完整度）"
                aria-label={`第 ${idx + 1} 项评分维度名称`}
                onChange={(e) => updateItem(idx, { criterion: e.target.value })}
                className="flex-1"
              />
              <Input
                type="number"
                min={1}
                value={r.maxPoints}
                aria-label={`第 ${idx + 1} 项维度满分`}
                onChange={(e) =>
                  updateItem(idx, { maxPoints: Number(e.target.value) || 0 })
                }
                className="w-20 tabular-nums"
              />
              {items.length > 1 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="移除评分维度"
                  className="px-2 text-ink-muted hover:text-red"
                  onClick={() => onChange(items.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              ) : null}
            </div>

            <Input
              value={r.description}
              placeholder="评分细则说明（选填）"
              aria-label={`第 ${idx + 1} 项评分细则`}
              onChange={(e) => updateItem(idx, { description: e.target.value })}
              className="h-8 text-xs"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid={`${testIdPrefix}-levels-toggle-${idx}`}
                onClick={() => toggleLevelsExpanded(idx)}
                className="h-7 gap-1.5 px-2 text-xs text-ink-soft hover:text-ink"
              >
                <Layers className="size-3.5" />
                <span>多档位标准</span>
                {levels.length > 0 ? (
                  <Badge variant="secondary" className="text-xs tabular-nums">
                    {levels.length} 档
                  </Badge>
                ) : (
                  <span className="text-ink-muted">（可选）</span>
                )}
                <ChevronDown
                  className={`size-3.5 transition-transform ${isLevelsExpanded ? "rotate-180" : ""}`}
                />
              </Button>

              {isLevelsExpanded ? (
                <div className="flex flex-wrap items-center gap-1">
                  {levels.length === 0 ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid={`${testIdPrefix}-levels-preset-${idx}`}
                      onClick={() => applyPresetLevels(idx)}
                    >
                      <Sparkles className="size-3" />
                      <span>套用四档标准</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-ink-muted hover:text-red"
                      onClick={() => clearLevels(idx)}
                    >
                      恢复扁平维度
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid={`${testIdPrefix}-levels-add-${idx}`}
                    onClick={() => addLevel(idx)}
                  >
                    <Plus className="size-3" />
                    <span>添加档位</span>
                  </Button>
                </div>
              ) : null}
            </div>

            {isLevelsExpanded ? (
              <div className="space-y-1.5 border-t border-line-soft/60 pt-2">
                {levels.length === 0 ? (
                  <p className="text-xs text-ink-muted">
                    未配置档位时保持扁平维度评分；点击「套用四档标准」或「添加档位」可按优秀/良好/合格等分档细化。
                  </p>
                ) : (
                  levels.map((lvl, lIdx) => (
                    <div
                      key={`${testIdPrefix}-item-${idx}-level-${lIdx}`}
                      data-testid={`${testIdPrefix}-item-${idx}-level-${lIdx}`}
                      className="space-y-1.5 rounded-sm border border-line-soft/50 bg-paper-shade/40 p-2"
                    >
                      <div className="flex items-center gap-2">
                        <Input
                          value={lvl.label}
                          placeholder="档位名称（如：优秀）"
                          aria-label={`维度 ${idx + 1} 档位 ${lIdx + 1} 名称`}
                          onChange={(e) => updateLevel(idx, lIdx, { label: e.target.value })}
                          className="h-8 flex-1 text-xs"
                        />
                        <Input
                          type="number"
                          min={0}
                          value={lvl.points}
                          aria-label={`维度 ${idx + 1} 档位 ${lIdx + 1} 分值`}
                          onChange={(e) =>
                            updateLevel(idx, lIdx, { points: Number(e.target.value) || 0 })
                          }
                          className="h-8 w-20 text-right font-mono text-xs tabular-nums"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label="移除该档位"
                          className="h-7 px-2 text-ink-muted hover:text-red"
                          onClick={() => removeLevel(idx, lIdx)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                      <Input
                        value={lvl.description}
                        placeholder="该档位的得分标准描述（选填）"
                        aria-label={`维度 ${idx + 1} 档位 ${lIdx + 1} 描述`}
                        onChange={(e) => updateLevel(idx, lIdx, { description: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
