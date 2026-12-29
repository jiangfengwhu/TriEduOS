import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudOff,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import {
  requestInPlaceReauth,
  type OfflineQueueCategory,
  type OfflineQueueItem,
  type OfflineQueueItemStatus,
} from "@/api";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";

export interface OfflineStatusBarProps {
  role: WorkspaceRole;
  isOnline: boolean;
  justReconnected: boolean;
  onRequestReauth?: () => void;
}

const CATEGORY_LABELS: Record<OfflineQueueCategory, string> = {
  grading: "批改打分",
  submission: "作业提交",
  message: "家校消息",
};

function renderStatusBadge(status: OfflineQueueItemStatus) {
  switch (status) {
    case "queued":
      return (
        <Badge variant="outline" className="gap-1 text-xs">
          <Clock className="size-3" aria-hidden="true" />
          排队中
        </Badge>
      );
    case "syncing":
      return (
        <Badge variant="secondary" className="gap-1 text-xs">
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          同步中
        </Badge>
      );
    case "paused_auth":
      return (
        <Badge variant="destructive" className="gap-1 text-xs">
          <AlertTriangle className="size-3" aria-hidden="true" />
          需重新登录 (401)
        </Badge>
      );
    case "paused_conflict":
      return (
        <Badge variant="destructive" className="gap-1 text-xs">
          <AlertTriangle className="size-3" aria-hidden="true" />
          数据冲突 (409)
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="destructive" className="gap-1 text-xs">
          <AlertTriangle className="size-3" aria-hidden="true" />
          同步失败
        </Badge>
      );
  }
}

function formatQueueTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function OfflineStatusBar({
  role,
  isOnline,
  justReconnected,
  onRequestReauth,
}: OfflineStatusBarProps) {
  const {
    items,
    pendingCount,
    failedCount,
    pausedCount,
    pausedAuthCount,
    isSyncing,
    lastSyncedCount,
    syncNow,
    retryItem,
    cancelItem,
  } = useOfflineQueue();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const totalCount = items.length;
  const attentionCount = failedCount + pausedCount;
  const shouldShowBar = !isOnline || justReconnected || isSyncing || totalCount > 0;

  if (!shouldShowBar && !drawerOpen) {
    return null;
  }

  let barToneClass = "border-line bg-paper-shade text-ink";
  let barIcon = <WifiOff className="size-4 shrink-0 text-marker" aria-hidden="true" />;
  let barText = "";

  if (!isOnline) {
    barToneClass = "border-marker/40 bg-marker/10 text-ink";
    barIcon = <WifiOff className="size-4 shrink-0 text-marker" aria-hidden="true" />;
    barText =
      totalCount > 0
        ? `当前处于离线模式 · 已有 ${totalCount} 条写操作暂存于本地队列，联网后将自动同步`
        : "当前处于离线模式 · 批改打分、提交作业与家校消息将自动暂存并在联网后同步";
  } else if (isSyncing) {
    barToneClass = "border-ink-you/40 bg-ink-you/10 text-ink";
    barIcon = <RefreshCw className="size-4 shrink-0 animate-spin text-ink-you" aria-hidden="true" />;
    barText = `网络已恢复，正在按序同步本地队列（剩余 ${Math.max(1, pendingCount)} 条）...`;
  } else if (attentionCount > 0) {
    barToneClass = "border-red/40 bg-red/10 text-ink";
    barIcon = <AlertTriangle className="size-4 shrink-0 text-red" aria-hidden="true" />;
    barText =
      pausedAuthCount > 0
        ? `离线队列有 ${pausedAuthCount} 条记录因登录态失效暂停（已保留本地内容），请原位重新登录后自动续传`
        : `离线队列有 ${attentionCount} 条记录需要您处理（未丢弃任何内容），请展开查看`;
  } else if (pendingCount > 0) {
    barToneClass = "border-ink-you/40 bg-ink-you/10 text-ink";
    barIcon = <Clock className="size-4 shrink-0 text-ink-you" aria-hidden="true" />;
    barText = `本地队列还有 ${pendingCount} 条待同步操作`;
  } else if (justReconnected) {
    barToneClass = "border-green/40 bg-green/10 text-ink";
    barIcon = <Wifi className="size-4 shrink-0 text-green" aria-hidden="true" />;
    barText =
      lastSyncedCount > 0
        ? `网络已恢复连接 · 已自动完成 ${lastSyncedCount} 条离线操作的同步`
        : "网络已恢复连接";
  }

  const handleManualSync = async () => {
    if (!isOnline) {
      toast.info("当前仍处于离线状态，联网后将自动同步队列");
      return;
    }
    await syncNow();
  };

  const handleRetryOne = async (item: OfflineQueueItem) => {
    if (!isOnline) {
      toast.info("当前处于离线状态，恢复联网后可立即重试");
      return;
    }
    await retryItem(item.id);
    toast.info(`已重新发起同步：${item.label}`);
  };

  const handleCancelOne = async (item: OfflineQueueItem) => {
    await cancelItem(item.id);
    toast.info(`已从本地待同步队列移除：${item.label}`);
  };

  const handleRequestReauth = () => {
    if (!isOnline) {
      toast.info("当前处于离线状态，恢复联网后可原位重新登录并续传");
      return;
    }
    if (onRequestReauth) {
      onRequestReauth();
      return;
    }
    requestInPlaceReauth({ path: "/offline-queue", method: "POST" });
  };

  return (
    <>
      {shouldShowBar ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="offline-status-bar"
          data-online={isOnline ? "true" : "false"}
          data-role={role}
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs sm:px-6 ${barToneClass}`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {barIcon}
            <span className="truncate font-medium">{barText}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isOnline && pausedAuthCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="default"
                className="h-7 px-2.5 text-xs"
                data-testid="offline-status-reauth-btn"
                onClick={handleRequestReauth}
              >
                <KeyRound className="mr-1 size-3" aria-hidden="true" />
                <span>原位重新登录并续传</span>
              </Button>
            ) : null}
            {isOnline && pendingCount > 0 && !isSyncing ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                data-testid="offline-status-sync-now"
                onClick={() => void handleManualSync()}
              >
                <RefreshCw className="mr-1 size-3" aria-hidden="true" />
                立即同步
              </Button>
            ) : null}
            {totalCount > 0 || !isOnline ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                data-testid="offline-status-open-queue"
                onClick={() => setDrawerOpen(true)}
              >
                <span>查看同步队列（{totalCount}）</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent
          side="right"
          stock="paper"
          seed={`offline-queue-drawer-${role}`}
          data-testid="offline-queue-drawer"
          className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-lg"
        >
          <SheetHeader className="border-b border-line-soft bg-paper px-5 py-4">
            <div className="flex items-center justify-between gap-2 pr-8">
              <div className="flex items-center gap-2">
                <CloudOff className="size-5 text-marker" aria-hidden="true" />
                <SheetTitle className="font-hand text-xl font-bold text-ink">
                  离线待同步队列
                </SheetTitle>
              </div>
              <Badge variant={isOnline ? "outline" : "destructive"} className="text-xs">
                {isOnline ? "当前在线" : "当前离线"}
              </Badge>
            </div>
            <SheetDescription className="text-xs text-ink-muted">
              队列按当前登录账号与学校严格隔离，联网后按提交顺序自动附带幂等键重放，不会重复写入。
            </SheetDescription>
          </SheetHeader>

          <div className="flex items-center justify-between border-b border-line-soft bg-paper px-5 py-2.5">
            <span className="text-xs text-ink-muted">
              共 {totalCount} 条记录（待同步 {pendingCount} · 需处理 {attentionCount}）
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isOnline || isSyncing || pendingCount === 0}
              data-testid="offline-queue-sync-all-btn"
              onClick={() => void handleManualSync()}
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${isSyncing ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>{isSyncing ? "正在同步..." : "立即同步全部"}</span>
            </Button>
          </div>

          <ScrollArea className="min-h-0 flex-1 px-5 py-4">
            {items.length === 0 ? (
              <Paper
                stock="paper"
                seed="offline-queue-empty"
                className="flex flex-col items-center gap-2 p-8 text-center"
              >
                <CheckCircle2 className="size-8 text-green" aria-hidden="true" />
                <p className="font-hand text-base font-bold text-ink">
                  所有本地写操作均已同步完成
                </p>
                <p className="text-xs text-ink-muted">
                  断网期间发起的批改打分、提交作业与家校留言会自动暂存到这里。
                </p>
              </Paper>
            ) : (
              <div className="space-y-3 pb-6" data-testid="offline-queue-list">
                {items.map((item) => (
                  <Paper
                    key={item.id}
                    stock="paper"
                    seed={`oq-item-${item.id}`}
                    data-testid={`offline-queue-item-${item.id}`}
                    className="space-y-2.5 border border-line-soft p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="text-xs">
                            {CATEGORY_LABELS[item.category]}
                          </Badge>
                          {renderStatusBadge(item.status)}
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-ink">{item.label}</p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          暂存时间：{formatQueueTime(item.createdAt)}
                        </p>
                      </div>
                    </div>

                    {item.lastError ? (
                      <div className="rounded border border-red/30 bg-red/5 px-2.5 py-1.5 text-xs text-red">
                        {item.lastError}
                      </div>
                    ) : null}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {item.status === "paused_auth" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          disabled={!isOnline}
                          data-testid={`offline-queue-reauth-${item.id}`}
                          onClick={handleRequestReauth}
                        >
                          <KeyRound className="mr-1 size-3.5" aria-hidden="true" />
                          <span>重新认证并续传</span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!isOnline || item.status === "syncing"}
                          data-testid={`offline-queue-retry-${item.id}`}
                          onClick={() => void handleRetryOne(item)}
                        >
                          <RotateCcw className="mr-1 size-3.5" aria-hidden="true" />
                          <span>重试</span>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-red hover:text-red"
                        disabled={item.status === "syncing"}
                        data-testid={`offline-queue-cancel-${item.id}`}
                        onClick={() => void handleCancelOne(item)}
                      >
                        <Trash2 className="mr-1 size-3.5" aria-hidden="true" />
                        <span>取消</span>
                      </Button>
                    </div>
                  </Paper>
                ))}
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>
    </>
  );
}
