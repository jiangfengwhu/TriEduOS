import { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import {
  listRecycleBin,
  permanentDeleteRecycleBinItem,
  purgeExpiredRecycleBin,
  restoreRecycleBinItem,
  type RecycleBinItem,
} from "@/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  type AgentWorkspaceRefreshDetail,
  type AgentWorkspaceRefreshDomain,
} from "@/lib/agent-store";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import {
  getAsyncErrorMessage,
  isAbortLikeError,
  useLatestAsyncRequest,
} from "@/lib/use-latest-async-request";
import {
  WorkbenchErrorState,
  useRoleSandboxWriteGuard,
} from "@/features/shared/workbench-primitives";

export type RecycleBinFilterType =
  | "all"
  | "lesson_plan"
  | "assignment"
  | "announcement"
  | "class"
  | "textbook_document";

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  lesson_plan: "活页教案",
  assignment: "作业",
  announcement: "班级公告",
  class: "班级",
  textbook_document: "教材文档",
};

export function resolveRefreshDomainsForEntityType(
  entityType: string,
): AgentWorkspaceRefreshDomain[] {
  switch (entityType) {
    case "lesson_plan":
      return ["lesson_plans", "recycle_bin"];
    case "assignment":
      return ["assignments", "recycle_bin"];
    case "announcement":
      return ["announcements", "recycle_bin"];
    case "class":
      return ["classes", "recycle_bin"];
    case "textbook_document":
      return ["textbook_documents", "recycle_bin"];
    default:
      return ["recycle_bin"];
  }
}

export function dispatchRecycleBinDomainRefresh(entityType: string): void {
  if (typeof window === "undefined") return;
  const detail: AgentWorkspaceRefreshDetail = {
    actionId: `recycle-restore-${Date.now()}`,
    toolName: "restore_recycle_bin_item",
    status: "executed",
    domains: resolveRefreshDomainsForEntityType(entityType),
  };
  window.dispatchEvent(new CustomEvent<AgentWorkspaceRefreshDetail>(AGENT_WORKSPACE_REFRESH_EVENT, { detail }));
}

export interface TeacherRecycleBinPanelProps {
  defaultEntityType?: RecycleBinFilterType;
  /** 是否处于可见/活跃状态（用于控制按需加载与域级刷新订阅） */
  active?: boolean;
  /** 是否展示内嵌标题栏（如在系统设置页签内展示；在 WorkspacePageView 内通常隐藏避免重复标题） */
  showHeader?: boolean;
  /** 受控管理员能力开关：仅管理员可清理全校过期项，默认关闭以避免普通教师误触发 403 */
  canPurgeExpired?: boolean;
  title?: string;
  description?: string;
  onRestored?: (item: RecycleBinItem) => void;
}

export function TeacherRecycleBinPanel({
  defaultEntityType = "all",
  active = true,
  showHeader = false,
  canPurgeExpired = false,
  title = "教务回收站",
  description = "误删的教案、作业、班级公告、班级与教材文档均可在此按分类筛查或一键恢复。",
  onRestored,
}: TeacherRecycleBinPanelProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const loadRequest = useLatestAsyncRequest();
  const [entityFilter, setEntityFilter] = useState<RecycleBinFilterType>(defaultEntityType);
  const [items, setItems] = useState<RecycleBinItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RecycleBinItem | null>(null);

  useEffect(() => {
    if (active) {
      setEntityFilter(defaultEntityType);
    }
  }, [active, defaultEntityType]);

  const loadItems = useCallback(async () => {
    const req = loadRequest.begin();
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listRecycleBin("all", req.signal);
      if (!req.isCurrent()) return;
      setItems(res.items ?? []);
    } catch (err) {
      if (isAbortLikeError(err) || !req.isCurrent()) return;
      setItems([]);
      setLoadError(getAsyncErrorMessage(err, "加载回收站记录失败，请稍后重试"));
    } finally {
      if (req.isCurrent()) {
        setLoading(false);
      }
    }
  }, [loadRequest]);

  useEffect(() => {
    if (active) {
      void loadItems();
    } else {
      loadRequest.cancel();
    }
  }, [active, loadItems, loadRequest]);

  useAgentWorkspaceRefresh(
    ["recycle_bin"],
    () => {
      void loadItems();
    },
    { enabled: active },
  );

  const counts = useMemo(() => {
    const map: Record<RecycleBinFilterType, number> = {
      all: items.length,
      lesson_plan: 0,
      assignment: 0,
      announcement: 0,
      class: 0,
      textbook_document: 0,
    };
    for (const item of items) {
      const et: string = item.entityType;
      if (
        et === "lesson_plan" ||
        et === "assignment" ||
        et === "announcement" ||
        et === "class" ||
        et === "textbook_document"
      ) {
        map[et] += 1;
      }
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (entityFilter === "all") return items;
    return items.filter((item) => (item.entityType as string) === entityFilter);
  }, [items, entityFilter]);

  const handleRestore = async (item: RecycleBinItem) => {
    if (!guardWrite("从回收站恢复项目")) return;
    try {
      await restoreRecycleBinItem(item.entityType, item.id);
      setItems((prev) =>
        prev.filter((i) => !(i.id === item.id && i.entityType === item.entityType)),
      );
      toast.success(`已恢复「${item.titleZh}」`);
      dispatchRecycleBinDomainRefresh(item.entityType);
      onRestored?.(item);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "恢复失败");
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget || !guardWrite("彻底删除回收站项目")) return;
    try {
      await permanentDeleteRecycleBinItem(deleteTarget.entityType, deleteTarget.id);
      setItems((prev) =>
        prev.filter((i) => !(i.id === deleteTarget.id && i.entityType === deleteTarget.entityType)),
      );
      toast.success("已彻底删除该项目");
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handlePurgeExpired = async () => {
    if (!canPurgeExpired) return;
    if (!guardWrite("清理回收站过期项目")) return;
    try {
      const res = await purgeExpiredRecycleBin();
      toast.success(`已清理 ${res.total ?? 0} 条过期记录`);
      await loadItems();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清理失败");
    }
  };

  return (
    <>
      <Paper
        stock="paper"
        seed="teacher-recycle-bin-panel"
        data-testid="teacher-recycle-bin-panel"
        className="flex flex-col gap-4 p-5"
      >
        {showHeader ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-hand text-xl font-bold text-ink">{title}</h3>
              <p className="text-xs text-ink-muted">{description}</p>
            </div>
            {canPurgeExpired ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="recycle-bin-purge-expired-btn"
                onClick={() => void handlePurgeExpired()}
              >
                清理过期项
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs
            value={entityFilter}
            onValueChange={(v) => setEntityFilter(v as RecycleBinFilterType)}
          >
            <TabsList className="h-8 flex-wrap">
              <TabsTrigger value="all" className="text-xs" data-testid="recycle-filter-all">
                全部 ({counts.all})
              </TabsTrigger>
              <TabsTrigger value="lesson_plan" className="text-xs" data-testid="recycle-filter-lesson_plan">
                {ENTITY_TYPE_LABELS.lesson_plan} ({counts.lesson_plan})
              </TabsTrigger>
              <TabsTrigger value="assignment" className="text-xs" data-testid="recycle-filter-assignment">
                {ENTITY_TYPE_LABELS.assignment} ({counts.assignment})
              </TabsTrigger>
              <TabsTrigger value="announcement" className="text-xs" data-testid="recycle-filter-announcement">
                {ENTITY_TYPE_LABELS.announcement} ({counts.announcement})
              </TabsTrigger>
              <TabsTrigger value="class" className="text-xs" data-testid="recycle-filter-class">
                {ENTITY_TYPE_LABELS.class} ({counts.class})
              </TabsTrigger>
              <TabsTrigger
                value="textbook_document"
                className="text-xs"
                data-testid="recycle-filter-textbook_document"
              >
                {ENTITY_TYPE_LABELS.textbook_document} ({counts.textbook_document})
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {!showHeader && canPurgeExpired ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="recycle-bin-purge-expired-btn"
              onClick={() => void handlePurgeExpired()}
            >
              清理过期项
            </Button>
          ) : null}
        </div>

        <Separator />

        {loading ? (
          <p className="py-10 text-center text-sm text-ink-muted">正在加载回收站记录...</p>
        ) : loadError ? (
          <WorkbenchErrorState
            title="回收站记录加载失败"
            error={loadError}
            onRetry={() => void loadItems()}
            seed="module-recycle-error"
            testId="recycle-bin-error-state"
            retryTestId="recycle-bin-retry-btn"
          />
        ) : filteredItems.length === 0 ? (
          <Empty seed="module-recycle-empty">
            <EmptyHeader>
              <EmptyMedia doodle="leaf" size={56} />
              <EmptyTitle>当前分类暂无回收站记录</EmptyTitle>
              <EmptyDescription>
                删除的教案、作业、班级公告、班级或教材文档会暂存于此，方便随时一键恢复。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ScrollCueContainer
            direction="vertical"
            className="max-h-[62vh]"
            viewportClassName="space-y-2.5 pr-1"
          >
            {filteredItems.map((item) => (
              <Paper
                key={`${item.entityType}-${item.id}`}
                stock="slip"
                edge="cut"
                tilt={false}
                seed={`rb-item-${item.entityType}-${item.id}`}
                data-testid={`recycle-bin-item-${item.entityType}-${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 p-3.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-xs">
                      {ENTITY_TYPE_LABELS[item.entityType] ?? item.entityType}
                    </Badge>
                    <span className="text-xs text-ink-muted">
                      删除于 {formatShortMonthDayTime(item.deletedAt)}
                    </span>
                  </div>
                  <p className="truncate font-hand text-sm font-bold text-ink">
                    {item.titleZh}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`recycle-restore-btn-${item.id}`}
                    onClick={() => void handleRestore(item)}
                  >
                    <RotateCcw className="size-3.5" />
                    <span>恢复</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-red"
                    aria-label={`彻底删除 ${item.titleZh}`}
                    data-testid={`recycle-delete-btn-${item.id}`}
                    onClick={() => setDeleteTarget(item)}
                  >
                    <Trash2 className="size-3.5" />
                    <span className="hidden sm:inline">彻底删除</span>
                  </Button>
                </div>
              </Paper>
            ))}
          </ScrollCueContainer>
        )}
      </Paper>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(isOpen) => !isOpen && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认彻底删除该项目？</AlertDialogTitle>
            <AlertDialogDescription>
              彻底删除「{deleteTarget?.titleZh}」后将无法恢复，请谨慎确认。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handlePermanentDelete()}>
              确认彻底删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
