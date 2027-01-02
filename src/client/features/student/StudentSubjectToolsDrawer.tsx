import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, PlusCircle, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { serializeSubjectToolBlock } from "@/features/subject-tools/block-codec";
import {
  filterSubjectToolPluginsByTag,
  getSubjectTagLabel,
  partitionSubjectToolPluginsBySubject,
  SUBJECT_FILTER_TABS,
  type SubjectFilterKey,
} from "@/features/subject-tools/registry";
import { SubjectToolHost } from "@/features/subject-tools/SubjectToolHost";
import type { SubjectToolId, SubjectToolPlugin } from "@/features/subject-tools/types";

export interface StudentSubjectToolsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前作业的课程或班级学科名称，用于自动置顶对应教具 */
  subject?: string | null;
  /** 是否允许将当前教具快照插入到作答区（只读态或考试锁态为 false） */
  canInsert: boolean;
  /** 插入序列化后的 ```subject-tool``` 围栏块到当前焦点作答区 */
  onInsertBlock: (fencedBlock: string, toolName: string) => void;
}

/**
 * 学生端理科作答工作室 · 学科互动教具抽屉：
 * - 按当前班级/课程学科自动置顶推荐教具，其余教具折叠归类；
 * - 支持在抽屉中以草稿模式交互推演，并一键将当前参数快照插入作答区。
 */
export function StudentSubjectToolsDrawer({
  open,
  onOpenChange,
  subject,
  canInsert,
  onInsertBlock,
}: StudentSubjectToolsDrawerProps) {
  const partitioned = useMemo(
    () => partitionSubjectToolPluginsBySubject(subject, "student"),
    [subject],
  );

  const orderedPlugins = useMemo(
    () => [...partitioned.matched, ...partitioned.others],
    [partitioned.matched, partitioned.others],
  );

  const [selectedToolId, setSelectedToolId] = useState<SubjectToolId | null>(
    () => orderedPlugins[0]?.id ?? null,
  );
  const [otherToolsExpanded, setOtherToolsExpanded] = useState(
    () => partitioned.matched.length === 0,
  );
  const [subjectFilter, setSubjectFilter] = useState<SubjectFilterKey>("all");
  const [draftStateByTool, setDraftStateByTool] = useState<Record<string, Record<string, unknown>>>(
    {},
  );

  const filteredPlugins = useMemo(
    () => filterSubjectToolPluginsByTag(orderedPlugins, subjectFilter),
    [orderedPlugins, subjectFilter],
  );

  useEffect(() => {
    if (!open) return;
    if (orderedPlugins.length === 0) return;
    if (!selectedToolId || !orderedPlugins.some((p) => p.id === selectedToolId)) {
      setSelectedToolId(orderedPlugins[0].id);
    }
  }, [open, orderedPlugins, selectedToolId]);

  const activePlugin: SubjectToolPlugin | null =
    orderedPlugins.find((p) => p.id === selectedToolId) ?? orderedPlugins[0] ?? null;

  const activeToolState = useMemo(() => {
    if (!activePlugin) return {};
    const existing = draftStateByTool[activePlugin.id];
    if (existing) return existing;
    return activePlugin.createDefaultState() as Record<string, unknown>;
  }, [activePlugin, draftStateByTool]);

  const handleInsertCurrentTool = () => {
    if (!activePlugin || !canInsert) return;
    const fenced = serializeSubjectToolBlock({
      toolId: activePlugin.id,
      title: activePlugin.name,
      state: activeToolState,
    });
    onInsertBlock(fenced, activePlugin.name);
    onOpenChange(false);
  };

  const renderToolCard = (plugin: SubjectToolPlugin, isRecommended: boolean) => {
    const Icon = plugin.icon;
    const isSelected = activePlugin?.id === plugin.id;
    return (
      <button
        key={plugin.id}
        type="button"
        aria-pressed={isSelected}
        data-testid={`student-subject-tool-option-${plugin.id}`}
        onClick={() => setSelectedToolId(plugin.id)}
        className={`flex w-full items-start gap-2.5 rounded-sm border p-2.5 text-left transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
          isSelected
            ? "border-ink-you bg-paper-shade text-ink"
            : "border-line-soft bg-paper hover:bg-paper-shade/60 text-ink"
        }`}
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper-shade text-ink-you">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-bold text-ink">{plugin.name}</span>
            {isRecommended ? (
              <Badge variant="secondary" className="text-xs">
                当前学科推荐
              </Badge>
            ) : null}
          </span>
          <span className="block line-clamp-2 text-xs text-ink-muted">{plugin.description}</span>
        </span>
      </button>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="student-subject-tools-drawer"
        data-layout-mode="workspace"
        className="flex h-[90vh] max-h-[90vh] w-full max-w-[min(96vw,1240px)] flex-col gap-4 overflow-hidden p-5 sm:max-w-[min(96vw,1240px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
      >
        <DialogHeader className="shrink-0 space-y-1 pr-8 text-left">
          <DialogTitle className="flex flex-wrap items-center gap-2 font-hand text-xl font-bold text-ink">
            <Wrench className="size-4 text-ink-you" />
            <span>
              学科互动教具
              {partitioned.normalizedSubject
                ? ` · ${getSubjectTagLabel(partitioned.normalizedSubject)}推荐`
                : ""}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            在下方草稿画板中自由推演、调参与验证，满意后点击「插入到作答区」将当前图形快照写入活页答案。
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="flex flex-col gap-4 pr-1"
        >
        {/* 教具切换区（支持按学科标签筛选全部 10 款教具） */}
        <div className="space-y-2.5">
          <ScrollCueContainer direction="horizontal" viewportClassName="pb-0.5">
            <div
              className="flex items-center gap-1"
              role="tablist"
              aria-label="按学科筛选教具"
              data-testid="student-subject-filter-bar"
            >
              {SUBJECT_FILTER_TABS.map((tab) => {
                const tabKey = tab.key;
                const count =
                  tabKey === "all"
                    ? orderedPlugins.length
                    : orderedPlugins.filter((p) => p.subjects.includes(tabKey)).length;
                const active = subjectFilter === tab.key;
                return (
                  <Button
                    key={tab.key}
                    type="button"
                    size="sm"
                    role="tab"
                    aria-selected={active}
                    variant={active ? "secondary" : "ghost"}
                    data-testid={`student-subject-filter-${tab.key}`}
                    className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                    onClick={() => setSubjectFilter(tab.key)}
                  >
                    <span>{tab.label}</span>
                    <span className="tabular-nums text-ink-muted">{count}</span>
                  </Button>
                );
              })}
            </div>
          </ScrollCueContainer>

          {subjectFilter !== "all" ? (
            <div
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              data-testid="student-subject-tools-filtered"
            >
              {filteredPlugins.map((plugin) =>
                renderToolCard(
                  plugin,
                  Boolean(
                    partitioned.normalizedSubject &&
                      plugin.subjects.includes(partitioned.normalizedSubject),
                  ),
                ),
              )}
            </div>
          ) : (
            <>
              {partitioned.matched.length > 0 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="student-subject-tools-matched">
                  {partitioned.matched.map((plugin) =>
                    renderToolCard(plugin, Boolean(partitioned.normalizedSubject)),
                  )}
                </div>
              ) : (
                <p className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted">
                  当前学科暂无专属置顶教具，可展开下方其他学科教具进行辅助推演。
                </p>
              )}

              {partitioned.others.length > 0 ? (
                <Collapsible open={otherToolsExpanded} onOpenChange={setOtherToolsExpanded}>
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="student-other-subject-tools-toggle"
                      className="h-7 w-full justify-between px-2 text-xs text-ink-muted"
                    >
                      <span>其他学科教具（{partitioned.others.length} 款）</span>
                      {otherToolsExpanded ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {partitioned.others.map((plugin) => renderToolCard(plugin, false))}
                  </CollapsibleContent>
                </Collapsible>
              ) : null}
            </>
          )}
        </div>

        {/* 当前选中的教具草稿交互区 */}
        {activePlugin ? (
          <div className="flex flex-1 flex-col gap-3">
            <Paper stock="paper" rules="none" className="p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-hand text-base font-bold text-ink">
                    {activePlugin.name}
                  </span>
                  {activePlugin.subjects.map((tag) => (
                    <Badge key={tag} variant="outline" className="text-xs">
                      {getSubjectTagLabel(tag)}
                    </Badge>
                  ))}
                </div>
                {canInsert ? (
                  <Button
                    type="button"
                    size="sm"
                    data-testid="student-insert-subject-tool-btn"
                    onClick={handleInsertCurrentTool}
                  >
                    <PlusCircle className="size-4" />
                    <span>插入到作答区</span>
                  </Button>
                ) : null}
              </div>

              <SubjectToolHost
                key={activePlugin.id}
                toolId={activePlugin.id}
                subject={subject ?? undefined}
                mode="interactive"
                showHeader={false}
                initialState={activeToolState}
                onStateChange={(nextState) => {
                  if (nextState && typeof nextState === "object") {
                    setDraftStateByTool((prev) => ({
                      ...prev,
                      [activePlugin.id]: nextState as Record<string, unknown>,
                    }));
                  }
                }}
              />
            </Paper>
          </div>
        ) : null}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
