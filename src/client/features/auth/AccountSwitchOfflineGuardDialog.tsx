import { useEffect, useState } from "react";
import { AlertCircle, CloudUpload, Loader2, ShieldAlert, Trash2, WifiOff } from "lucide-react";
import type { OfflineQueueCategory, OfflineQueueItem, OfflineQueueItemStatus } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";

export interface AccountSwitchOfflineGuardDialogProps {
  open: boolean;
  departingDisplayName: string;
  targetDisplayName: string;
  items: OfflineQueueItem[];
  busyAction: "sync" | "discard" | null;
  errorMessage: string | null;
  onSyncAndSwitch: () => void;
  onDiscardAndSwitch: () => void;
  onCancel: () => void;
}

function getCategoryLabel(category: OfflineQueueCategory): string {
  switch (category) {
    case "submission":
      return "作业提交";
    case "grading":
      return "批改打分";
    case "message":
      return "家校消息";
    default:
      return "离线操作";
  }
}

function getStatusLabel(status: OfflineQueueItemStatus): string {
  switch (status) {
    case "queued":
      return "待同步";
    case "syncing":
      return "同步中";
    case "failed":
      return "同步失败";
    case "paused_auth":
      return "需重登";
    case "paused_conflict":
      return "存在冲突";
    default:
      return status;
  }
}

function readBrowserOnline(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") {
    return true;
  }
  return navigator.onLine;
}

export function AccountSwitchOfflineGuardDialog({
  open,
  departingDisplayName,
  targetDisplayName,
  items,
  busyAction,
  errorMessage,
  onSyncAndSwitch,
  onDiscardAndSwitch,
  onCancel,
}: AccountSwitchOfflineGuardDialogProps) {
  const [isOnline, setIsOnline] = useState<boolean>(() => readBrowserOnline());

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    setIsOnline(readBrowserOnline());
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [open]);

  const visibleItems = items.slice(0, 5);
  const remainingCount = Math.max(0, items.length - visibleItems.length);
  const isBusy = busyAction !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isBusy) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="max-w-lg gap-4"
        data-testid="account-switch-offline-guard-dialog"
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <DialogTitle className="font-hand text-xl font-bold text-ink">
              切换账号前请处理未同步的离线记录
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs leading-relaxed text-ink-muted">
            当前账号「{departingDisplayName}」在本机仍有 {items.length} 条未同步的敏感离线操作。
            为防止作业作答或家校私信滞留共享设备，建议在切换至「{targetDisplayName}」前先联网同步或安全清除。
          </DialogDescription>
        </DialogHeader>

        {!isOnline ? (
          <Alert data-testid="account-switch-offline-banner">
            <WifiOff className="size-4" aria-hidden="true" />
            <AlertDescription className="text-xs">
              当前处于离线状态，无法立即联网同步。您可以先安全清除这些本地暂存记录后再切换，或等待恢复网络后同步。
            </AlertDescription>
          </Alert>
        ) : null}

        {errorMessage ? (
          <Alert variant="destructive" data-testid="account-switch-offline-error">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="max-h-52 rounded-md border border-line-soft bg-paper-shade"
          viewportClassName="space-y-2 p-3"
          data-testid="account-switch-offline-items"
        >
          {visibleItems.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded border border-line-soft bg-paper px-2.5 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="outline" className="shrink-0 text-xs">
                  {getCategoryLabel(item.category)}
                </Badge>
                <span className="truncate font-medium text-ink">{item.label}</span>
              </div>
              <Badge variant="secondary" className="shrink-0 text-xs">
                {getStatusLabel(item.status)}
              </Badge>
            </div>
          ))}
          {remainingCount > 0 ? (
            <p className="text-center text-xs text-ink-muted">
              另有 {remainingCount} 条待同步记录
            </p>
          ) : null}
        </ScrollCueContainer>

        <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="ghost"
            disabled={isBusy}
            data-testid="account-switch-cancel-btn"
            onClick={onCancel}
          >
            暂不切换
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isBusy}
            data-testid="account-switch-discard-btn"
            onClick={onDiscardAndSwitch}
          >
            {busyAction === "discard" ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="mr-1.5 size-4" aria-hidden="true" />
            )}
            <span>安全清除并切换</span>
          </Button>
          <Button
            type="button"
            disabled={isBusy || !isOnline}
            data-testid="account-switch-sync-btn"
            onClick={onSyncAndSwitch}
          >
            {busyAction === "sync" ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
            ) : (
              <CloudUpload className="mr-1.5 size-4" aria-hidden="true" />
            )}
            <span>立即联网同步并切换</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
