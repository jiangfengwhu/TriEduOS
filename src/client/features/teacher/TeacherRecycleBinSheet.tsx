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
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export type RecycleBinFilterType = "all" | "lesson_plan" | "assignment" | "announcement";

const ENTITY_TYPE_LABELS: Record<string, string> = {
  lesson_plan: "活页教案",
  assignment: "作业",
  announcement: "班级公告",
  class: "班级",
};

export interface TeacherRecycleBinSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultEntityType?: RecycleBinFilterType;
  title?: string;
  description?: string;
  onRestored?: (item: RecycleBinItem) => void;
}

export function TeacherRecycleBinSheet({
  open,
  onOpenChange,
  defaultEntityType = "all",
  title = "教务回收站",
  description = "误删的教案、作业与班级公告均可在此一键恢复，或彻底清理过期项目。",
  onRestored,
}: TeacherRecycleBinSheetProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const [entityFilter, setEntityFilter] = useState<RecycleBinFilterType>(defaultEntityType);
  const [items, setItems] = useState<RecycleBinItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RecycleBinItem | null>(null);

  useEffect(() => {
    if (open) {
      setEntityFilter(defaultEntityType);
    }
  }, [open, defaultEntityType]);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listRecycleBin("all");
      setItems(res.items ?? []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadItems();
    }
  }, [open, loadItems]);

  useAgentWorkspaceRefresh(
    ["recycle_bin"],
    () => {
      void loadItems();
    },
    { enabled: open },
  );

  const filteredItems = useMemo(() => {
    if (entityFilter === "all") return items;
    return items.filter((item) => item.entityType === entityFilter);
  }, [items, entityFilter]);

  const handleRestore = async (item: RecycleBinItem) => {
    if (!guardWrite("从回收站恢复项目")) return;
    try {
      await restoreRecycleBinItem(item.entityType, item.id);
      setItems((prev) =>
        prev.filter((i) => !(i.id === item.id && i.entityType === item.entityType)),
      );
      toast.success(`已恢复「${item.titleZh}」`);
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
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="flex w-full flex-col sm:max-w-lg"
          data-testid="teacher-recycle-bin-sheet"
        >
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>

          <ScrollCueContainer direction="vertical" className="mt-4 flex-1 min-h-0" viewportClassName="h-full space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs
                value={entityFilter}
                onValueChange={(v) => setEntityFilter(v as RecycleBinFilterType)}
              >
                <TabsList className="h-8">
                  <TabsTrigger value="all" className="text-xs">
                    全部 ({items.length})
                  </TabsTrigger>
                  <TabsTrigger value="lesson_plan" className="text-xs">
                    教案
                  </TabsTrigger>
                  <TabsTrigger value="assignment" className="text-xs">
                    作业
                  </TabsTrigger>
                  <TabsTrigger value="announcement" className="text-xs">
                    公告
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handlePurgeExpired()}
              >
                清理过期项
              </Button>
            </div>

            <Separator />

            {loading ? (
              <p className="py-8 text-center text-sm text-ink-muted">正在加载回收站记录...</p>
            ) : filteredItems.length === 0 ? (
              <Empty seed="module-recycle-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="leaf" size={56} />
                  <EmptyTitle>当前分类暂无回收站记录</EmptyTitle>
                  <EmptyDescription>
                    删除的教案、作业或班级公告会暂存于此，方便随时恢复。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollArea className="max-h-[60vh] pr-2">
                <div className="space-y-2.5">
                  {filteredItems.map((item) => (
                    <Paper
                      key={`${item.entityType}-${item.id}`}
                      stock="slip"
                      edge="cut"
                      tilt={false}
                      seed={`rb-item-${item.entityType}-${item.id}`}
                      className="flex items-start justify-between gap-3 p-3.5"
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
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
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
                          onClick={() => setDeleteTarget(item)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </Paper>
                  ))}
                </div>
              </ScrollArea>
            )}
          </ScrollCueContainer>
        </SheetContent>
      </Sheet>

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
