import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudOff,
  Copy,
  FileText,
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
  formatOfflineQueuePayload,
  OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING,
  requestInPlaceReauth,
  type OfflineQueueCategory,
  type OfflineQueueItem,
  type OfflineQueueItemStatus,
} from "@/api";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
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
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useScrollCue } from "@/components/ui/scroll-cue-container";
import { cn } from "@/lib/utils";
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

function needsDeleteConfirmation(status: OfflineQueueItemStatus): boolean {
  return status === "paused_conflict" || status === "failed" || status === "paused_auth";
}

async function writeTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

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
    storageMode,
    storageWarning,
    syncNow,
    retryItem,
    cancelItem,
  } = useOfflineQueue();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [pendingCancelItemId, setPendingCancelItemId] = useState<string | null>(null);

  const detailItem = useMemo(
    () => (detailItemId ? items.find((entry) => entry.id === detailItemId) ?? null : null),
    [detailItemId, items],
  );
  const rawPayloadPreScrollCue = useScrollCue<HTMLPreElement>("vertical", {
    fallbackDependency: detailItemId,
  });
  const pendingCancelItem = useMemo(
    () =>
      pendingCancelItemId
        ? items.find((entry) => entry.id === pendingCancelItemId) ?? null
        : null,
    [pendingCancelItemId, items],
  );
  const formattedDetail = useMemo(
    () => (detailItem ? formatOfflineQueuePayload(detailItem) : null),
    [detailItem],
  );

  const totalCount = items.length;
  const attentionCount = failedCount + pausedCount;
  const isMemoryFallback = storageMode === "memory_fallback";
  const resolvedStorageWarning = storageWarning || OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING;
  const shouldShowMainBar = !isOnline || justReconnected || isSyncing || totalCount > 0;
  const shouldShowAnyBar = shouldShowMainBar || isMemoryFallback;

  if (!shouldShowAnyBar && !drawerOpen && !detailItem && !pendingCancelItem) {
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
    const result = await syncNow();
    if (result.skippedReason === "offline") {
      toast.info("当前仍处于离线状态，联网后将自动同步队列");
      return;
    }
    if (result.skippedReason === "empty") {
      toast.info("当前没有待同步的排队记录");
      return;
    }
    if (result.pausedAuthCount > 0) {
      toast.warning("登录态已失效，队列已暂停，请原位重新登录后继续同步");
      return;
    }
    const issueCount = result.pausedConflictCount + result.failedCount;
    if (issueCount > 0) {
      toast.warning(
        result.syncedCount > 0
          ? `已同步 ${result.syncedCount} 条，另有 ${issueCount} 条存在冲突或失败需手动处理`
          : `同步未完成：${issueCount} 条记录存在冲突或失败，请查看暂存详情`,
      );
      return;
    }
    if (result.syncedCount > 0) {
      toast.success(`已完成 ${result.syncedCount} 条离线操作的同步`);
      return;
    }
    if (result.remainingQueuedCount > 0) {
      toast.warning(`当前仍有 ${result.remainingQueuedCount} 条记录待同步，已加入自动重试队列`);
    }
  };

  const handleRetryOne = async (item: OfflineQueueItem) => {
    if (!isOnline) {
      toast.info("当前处于离线状态，恢复联网后可立即重试");
      return;
    }
    const result = await retryItem(item.id);
    switch (result.outcome) {
      case "synced":
        toast.success(`同步成功：${item.label}`);
        return;
      case "paused_auth":
        toast.warning(`${item.label} 登录态已失效，请原位重新登录后自动续传`);
        return;
      case "paused_conflict":
        toast.warning(
          result.lastError || `${item.label} 存在数据冲突（409），请查看暂存详情并复制正文`,
        );
        return;
      case "failed":
        toast.error(result.lastError || `同步失败：${item.label}`);
        return;
      case "queued_retry_scheduled":
        if (result.replay && result.replay.pausedAuthCount > 0) {
          toast.warning("登录态已失效，队列已暂停，请先原位重新登录后再续传");
        } else if (result.lastError) {
          toast.warning(`${item.label} 暂未同步成功（${result.lastError}），已加入自动重试队列`);
        } else {
          toast.info(`${item.label} 已加入本轮同步队列，等待重试`);
        }
        return;
      case "queued_offline":
        toast.info("当前处于离线状态，恢复联网后将自动同步");
        return;
      case "not_found":
      case "no_scope":
        return;
    }
  };

  const handleConfirmCancel = async (item: OfflineQueueItem) => {
    await cancelItem(item.id);
    if (detailItemId === item.id) {
      setDetailItemId(null);
    }
    if (pendingCancelItemId === item.id) {
      setPendingCancelItemId(null);
    }
    toast.info(`已从本地待同步队列移除：${item.label}`);
  };

  const handleRequestCancel = (item: OfflineQueueItem) => {
    if (needsDeleteConfirmation(item.status)) {
      setPendingCancelItemId(item.id);
      return;
    }
    void handleConfirmCancel(item);
  };

  const handleCopyPayload = async (item: OfflineQueueItem) => {
    const formatted = formatOfflineQueuePayload(item);
    if (!formatted.copyText) {
      toast.info("该条目没有可复制的暂存正文");
      return;
    }
    const ok = await writeTextToClipboard(formatted.copyText);
    if (ok) {
      toast.success(`已复制暂存正文：${item.label}`);
    } else {
      toast.error("复制到剪贴板失败，请点击「查看暂存详情」手动复制");
    }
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
      {shouldShowMainBar ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="offline-status-bar"
          data-online={isOnline ? "true" : "false"}
          data-role={role}
          data-storage-mode={storageMode}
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

      {isMemoryFallback ? (
        <div
          role="alert"
          data-testid="offline-storage-warning-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-red/40 bg-red/10 px-4 py-2 text-xs text-ink sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-red" aria-hidden="true" />
            <span className="font-medium text-red">{resolvedStorageWarning}</span>
          </div>
          {!shouldShowMainBar ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 px-2.5 text-xs"
              data-testid="offline-storage-warning-open-queue"
              onClick={() => setDrawerOpen(true)}
            >
              <span>查看同步队列（{totalCount}）</span>
            </Button>
          ) : null}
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

          {isMemoryFallback ? (
            <div
              role="alert"
              data-testid="offline-drawer-storage-warning"
              className="flex items-start gap-2 border-b border-red/30 bg-red/10 px-5 py-2.5 text-xs text-red"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{resolvedStorageWarning}</span>
            </div>
          ) : null}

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
                {items.map((item) => {
                  const isConflict = item.status === "paused_conflict";
                  const isFailed = item.status === "failed";
                  const canInspectPayload = isConflict || isFailed;

                  return (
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

                      {isConflict ? (
                        <p className="text-xs text-ink-muted">
                          服务端数据已变更，建议先复制正文或查看暂存详情，前往最新页面核对后再重新提交。
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        {canInspectPayload ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant={isConflict ? "default" : "outline"}
                              data-testid={`offline-queue-copy-${item.id}`}
                              onClick={() => void handleCopyPayload(item)}
                            >
                              <Copy className="mr-1 size-3.5" aria-hidden="true" />
                              <span>复制正文</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`offline-queue-detail-${item.id}`}
                              onClick={() => setDetailItemId(item.id)}
                            >
                              <FileText className="mr-1 size-3.5" aria-hidden="true" />
                              <span>查看暂存详情</span>
                            </Button>
                          </>
                        ) : null}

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
                        ) : !isConflict ? (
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
                        ) : null}

                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-red hover:text-red"
                          disabled={item.status === "syncing"}
                          data-testid={`offline-queue-cancel-${item.id}`}
                          onClick={() => handleRequestCancel(item)}
                        >
                          <Trash2 className="mr-1 size-3.5" aria-hidden="true" />
                          <span>取消</span>
                        </Button>
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      <Dialog
        open={detailItem !== null}
        onOpenChange={(open) => {
          if (!open) setDetailItemId(null);
        }}
      >
        <DialogContent
          stock="paper"
          rules="none"
          seed={detailItem ? `oq-detail-${detailItem.id}` : "oq-detail"}
          data-testid="offline-queue-detail-dialog"
          className="sm:max-w-2xl"
        >
          {detailItem && formattedDetail ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="text-xs">
                    {CATEGORY_LABELS[detailItem.category]}
                  </Badge>
                  {renderStatusBadge(detailItem.status)}
                </div>
                <DialogTitle className="font-hand text-2xl font-bold text-ink">
                  暂存内容详情
                </DialogTitle>
                <DialogDescription className="text-xs text-ink-muted">
                  以下为本地暂存的只读内容，可一键复制后粘贴至最新页面重新提交。
                </DialogDescription>
              </DialogHeader>

              <DialogBody className="space-y-4">
                <div className="grid grid-cols-1 gap-2 rounded-md border border-line-soft bg-paper-shade/60 p-3 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-ink-muted">操作名称：</span>
                    <span className="font-medium text-ink">{detailItem.label}</span>
                  </div>
                  <div>
                    <span className="text-ink-muted">暂存时间：</span>
                    <span className="font-medium text-ink">
                      {formatQueueTime(detailItem.createdAt)}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-ink-muted">目标路径：</span>
                    <code className="rounded bg-paper px-1.5 py-0.5 font-mono text-xs text-ink">
                      {detailItem.method} {detailItem.path}
                    </code>
                  </div>
                </div>

                {detailItem.lastError ? (
                  <div className="rounded-md border border-red/30 bg-red/5 p-3 text-xs text-red">
                    <p className="font-semibold">服务端错误说明</p>
                    <p className="mt-1 whitespace-pre-wrap break-words">{detailItem.lastError}</p>
                    {detailItem.status === "paused_conflict" ? (
                      <p className="mt-1.5 text-ink-muted">
                        提示：由于服务端内容已被更新，直接重放旧请求会再次触发 409 冲突；建议复制正文并前往最新页面核对后提交。
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-ink">暂存正文预览</h4>
                  {formattedDetail.fields.length > 0 ? (
                    <div className="space-y-2">
                      {formattedDetail.fields.map((field) => (
                        <div
                          key={field.label}
                          className="rounded-md border border-line-soft bg-paper p-3"
                        >
                          <p className="text-xs font-medium text-ink-muted">{field.label}</p>
                          <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-ink">
                            {field.value}
                          </pre>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-md border border-line-soft bg-paper p-3 text-xs text-ink-muted">
                      {formattedDetail.rawFormatted}
                    </p>
                  )}

                  {formattedDetail.parsedStructured ? (
                    <details className="rounded-md border border-line-soft bg-paper-shade/40 p-2.5 text-xs">
                      <summary className="cursor-pointer select-none font-medium text-ink-muted">
                        查看原始请求体（JSON）
                      </summary>
                      <pre
                        ref={rawPayloadPreScrollCue.ref}
                        {...rawPayloadPreScrollCue.scrollCueProps}
                        className={cn(
                          rawPayloadPreScrollCue.scrollCueProps.className,
                          "mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs text-ink",
                        )}
                      >
                        {formattedDetail.rawFormatted}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </DialogBody>

              <DialogFooter className="gap-2 sm:justify-between">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-red hover:text-red"
                  data-testid="offline-detail-cancel-btn"
                  onClick={() => handleRequestCancel(detailItem)}
                >
                  <Trash2 className="mr-1.5 size-3.5" aria-hidden="true" />
                  <span>放弃该条暂存</span>
                </Button>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    data-testid="offline-detail-copy-btn"
                    onClick={() => void handleCopyPayload(detailItem)}
                  >
                    <Copy className="mr-1.5 size-3.5" aria-hidden="true" />
                    <span>复制正文</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setDetailItemId(null)}
                  >
                    关闭
                  </Button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingCancelItem !== null}
        onOpenChange={(open) => {
          if (!open) setPendingCancelItemId(null);
        }}
      >
        <AlertDialogContent
          tone="danger"
          seed={pendingCancelItem ? `oq-cancel-${pendingCancelItem.id}` : "oq-cancel"}
          data-testid="offline-queue-cancel-confirm-dialog"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除该条本地暂存？</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingCancelItem
                ? `删除「${pendingCancelItem.label}」后，本地暂存的正文内容将被永久清除且无法找回。建议先点击「复制正文」做好备份后再删除。`
                : "删除后本地暂存正文将无法找回。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="offline-cancel-confirm-abort">
              保留暂存
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="offline-cancel-confirm-proceed"
              onClick={() => {
                if (pendingCancelItem) {
                  void handleConfirmCancel(pendingCancelItem);
                }
              }}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
