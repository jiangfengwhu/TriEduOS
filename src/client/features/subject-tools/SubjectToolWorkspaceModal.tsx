import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Loader2, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import {
  filterSubjectToolPluginsByTag,
  getSubjectTagLabel,
  getSubjectToolShortName,
  listSubjectToolPlugins,
  resolveCanonicalSubjectToolId,
  SUBJECT_FILTER_TABS,
  type SubjectFilterKey,
} from "./registry";
import type { SubjectToolId, SubjectToolRole } from "./types";

const LazySubjectToolHost = lazy(() =>
  import("./SubjectToolHost").then((m) => ({
    default: m.SubjectToolHost,
  })),
);

export interface SubjectToolWorkspaceModalProps {
  /** 当前打开的教具 ID；null 表示关闭弹窗 */
  activeToolId: SubjectToolId | null;
  /** 切换或关闭教具回调（传入 null 表示关闭） */
  onSelectToolId: (toolId: SubjectToolId | null) => void;
  /** 当前角色（用于权限过滤，默认 teacher） */
  role?: SubjectToolRole;
  /** 当前业务学科上下文（用于推荐排序） */
  subject?: string | null;
  /** 可选自定义标题（透传自 AI 卡片或上下文） */
  title?: string;
  /** 可选初始状态（首次打开某教具时透传；切换其他教具时自动重置为默认态） */
  initialState?: Record<string, unknown> | null;
  /** 弹窗根容器 data-testid（默认 subject-tool-workspace-modal） */
  testId?: string;
}

/**
 * 站内原生学科互动教具统一全宽居中工作台弹窗：
 * - 供教师端、学生端与家长端复用，彻底杜绝窄侧边栏或窄抽屉渲染教具；
 * - 顶部支持按学科标签（全部 / 数学 / 物理 / 化学 / 生物 / 地理天文）筛选，
 *   并在全部 10 款教具间无缝一键切换（隐藏滚动条但保留横向可滚动性）；
 * - 内部通过 React.lazy 严格按需加载 SubjectToolHost 及各学科插件分包。
 */
export function SubjectToolWorkspaceModal({
  activeToolId,
  onSelectToolId,
  role = "teacher",
  subject,
  title,
  initialState,
  testId = "subject-tool-workspace-modal",
}: SubjectToolWorkspaceModalProps) {
  const canonicalActiveId = activeToolId ? resolveCanonicalSubjectToolId(activeToolId) : null;
  const displayToolId = useRetainedOverlayData(canonicalActiveId);
  const [subjectFilter, setSubjectFilter] = useState<SubjectFilterKey>("all");
  const [initialToolIdOnOpen, setInitialToolIdOnOpen] = useState<SubjectToolId | null>(
    canonicalActiveId,
  );

  useEffect(() => {
    if (canonicalActiveId === null) {
      setSubjectFilter("all");
      setInitialToolIdOnOpen(null);
    } else if (initialToolIdOnOpen === null) {
      setInitialToolIdOnOpen(canonicalActiveId);
    }
  }, [canonicalActiveId, initialToolIdOnOpen]);

  const allRoleTools = useMemo(
    () => listSubjectToolPlugins({ role, subject }),
    [role, subject],
  );

  const visibleTools = useMemo(
    () => filterSubjectToolPluginsByTag(allRoleTools, subjectFilter),
    [allRoleTools, subjectFilter],
  );

  const activePlugin = useMemo(
    () => allRoleTools.find((p) => p.id === displayToolId) ?? null,
    [allRoleTools, displayToolId],
  );

  const effectiveInitialState =
    displayToolId && initialToolIdOnOpen === displayToolId ? initialState : undefined;

  return (
    <Dialog
      open={canonicalActiveId !== null}
      onOpenChange={(open) => {
        if (!open) onSelectToolId(null);
      }}
    >
      <DialogContent
        data-testid={testId}
        data-layout-mode="workspace"
        className="flex h-[92vh] max-h-[92vh] w-full max-w-[min(96vw,1320px)] flex-col gap-3 overflow-hidden p-4 sm:max-w-[min(96vw,1320px)] sm:p-5 max-sm:h-[95dvh] max-sm:max-h-[95dvh]"
      >
        <DialogHeader className="shrink-0 space-y-2 pr-8 text-left">
          <div className="flex flex-wrap items-center gap-2">
            <Wrench className="size-4 shrink-0 text-ink-you" aria-hidden="true" />
            <DialogTitle className="font-hand text-xl font-bold text-ink">
              {(initialToolIdOnOpen === displayToolId && title) ||
                activePlugin?.name ||
                "学科互动教具工作台"}
            </DialogTitle>
            {activePlugin?.subjects.map((tag) => (
              <Badge key={tag} variant="secondary" className="text-xs">
                {getSubjectTagLabel(tag)}
              </Badge>
            ))}
          </div>
          <DialogDescription className="text-xs text-ink-muted">
            {activePlugin?.description ??
              "站内原生交互式全学科教具工作台，支持课堂演示、自主探究与实时度量，零外部跳转。"}
          </DialogDescription>

          {/* 按学科筛选 + 全量 10 款教具横向快速切换栏（隐藏滚动条并接入 ScrollCue 边缘渐隐与翻页按钮） */}
          <div className="space-y-1.5 pt-1" data-testid="subject-tool-workspace-switcher">
            <ScrollCueContainer
              direction="horizontal"
              data-testid="workspace-subject-filter-bar"
              viewportClassName="pb-0.5"
            >
              <div
                className="flex items-center gap-1"
                role="tablist"
                aria-label="按学科筛选教具"
              >
                {SUBJECT_FILTER_TABS.map((tab) => {
                  const tabKey = tab.key;
                  const count =
                    tabKey === "all"
                      ? allRoleTools.length
                      : allRoleTools.filter((p) => p.subjects.includes(tabKey)).length;
                  const active = subjectFilter === tab.key;
                  return (
                    <Button
                      key={tab.key}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={active}
                      variant={active ? "secondary" : "ghost"}
                      data-testid={`workspace-subject-filter-${tab.key}`}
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

            <ScrollCueContainer
              direction="horizontal"
              data-testid="workspace-tool-switcher-bar"
              viewportClassName="pb-0.5"
            >
              <div
                className="flex items-center gap-1.5"
                role="group"
                aria-label="切换学科教具"
              >
                {visibleTools.map((plugin) => {
                  const Icon = plugin.icon;
                  const isSelected = displayToolId === plugin.id;
                  return (
                    <Button
                      key={plugin.id}
                      type="button"
                      size="sm"
                      variant={isSelected ? "secondary" : "outline"}
                      title={plugin.name}
                      data-testid={`workbench-switch-tool-${plugin.id}`}
                      className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                      onClick={() => onSelectToolId(plugin.id)}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      <span className="whitespace-nowrap">{getSubjectToolShortName(plugin)}</span>
                    </Button>
                  );
                })}
              </div>
            </ScrollCueContainer>
          </div>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="h-full pr-1 pb-2"
        >
          {displayToolId ? (
            <Suspense
              fallback={
                <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-8 text-xs text-ink-muted">
                  <Loader2 className="size-5 animate-spin text-ink-you motion-reduce:animate-none" />
                  <span>正在按需加载学科教具工作台...</span>
                </div>
              }
            >
              <LazySubjectToolHost
                key={displayToolId}
                toolId={displayToolId}
                subject={subject ?? undefined}
                mode="interactive"
                showHeader={false}
                initialState={effectiveInitialState}
              />
            </Suspense>
          ) : null}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
