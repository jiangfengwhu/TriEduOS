import { useCallback, type ReactNode } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import type { AgentPendingActionItem } from "@shared/types";
import { useIsSandbox } from "@/core";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";

export type WorkbenchRoleLabel = "教师" | "学生" | "家长";

export function shouldRefreshOnAgentActionUpdate(action: AgentPendingActionItem): boolean {
  return action.status === "executed" || action.status === "confirmed";
}

export function useRoleSandboxWriteGuard(roleLabel: WorkbenchRoleLabel) {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(
        `当前处于 30 秒只读体验模式，已拦截「${actionLabel}」。请登录正式${roleLabel}账号后继续。`,
      );
      return false;
    },
    [isSandbox, roleLabel],
  );

  return { isSandbox, guardWrite };
}

export function WorkbenchSectionSkeleton({
  rows = 3,
  seed = "workbench-skeleton-sheet",
}: {
  rows?: number;
  seed?: string;
}) {
  return (
    <Reveal effect="soak" threshold={0.01}>
      <Paper stock="paper" seed={seed} className="space-y-4 p-6">
        <Skeleton className="h-7 w-52" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="space-y-2.5 rounded-sm border border-line-soft p-4">
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ))}
        </div>
      </Paper>
    </Reveal>
  );
}

export interface WorkbenchErrorStateProps {
  title?: string;
  error?: string | null;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  compact?: boolean;
  seed?: string;
  testId?: string;
  retryTestId?: string;
  className?: string;
}

/**
 * 统一的显式中文错误态与一键重试组件，替代静默吞错与伪空态展示。
 */
export function WorkbenchErrorState({
  title = "数据加载失败",
  error,
  description,
  onRetry,
  retryLabel = "重新加载",
  retrying = false,
  compact = false,
  seed = "workbench-error-state",
  testId,
  retryTestId,
  className = "",
}: WorkbenchErrorStateProps) {
  const detailText = error?.trim() || description?.trim() || "请检查网络连接后重试。";

  if (compact) {
    return (
      <div
        role="alert"
        data-testid={testId}
        className={`flex flex-wrap items-center justify-between gap-2 rounded-sm border border-red/30 bg-red/5 px-3 py-2.5 text-left ${className}`.trim()}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-red" />
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-semibold text-ink">{title}</p>
            <p className="break-words text-xs text-ink-muted">{detailText}</p>
          </div>
        </div>
        {onRetry ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retrying}
            data-testid={retryTestId}
            onClick={onRetry}
            className="h-7 shrink-0 text-xs"
          >
            <RefreshCw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} />
            <span>{retrying ? "重试中..." : retryLabel}</span>
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <Empty seed={seed} role="alert" data-testid={testId} className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon" seed={`${seed}-icon`}>
          <AlertCircle className="size-6 text-red" />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{detailText}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retrying}
            data-testid={retryTestId}
            onClick={onRetry}
          >
            <RefreshCw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} />
            <span>{retrying ? "重试中..." : retryLabel}</span>
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export interface WorkbenchAsyncStateProps {
  loading: boolean;
  error?: string | null;
  isEmpty?: boolean;
  loadingLabel?: string;
  loadingFallback?: ReactNode;
  errorTitle?: string;
  onRetry?: () => void;
  retryLabel?: string;
  errorTestId?: string;
  retryTestId?: string;
  errorSeed?: string;
  emptyFallback?: ReactNode;
  compactError?: boolean;
  children?: ReactNode;
}

/**
 * 统一三态容器：严格区分「加载中」「加载失败可重试」「真实空态」与「正常内容」。
 */
export function WorkbenchAsyncState({
  loading,
  error,
  isEmpty = false,
  loadingLabel = "正在加载...",
  loadingFallback,
  errorTitle = "数据加载失败",
  onRetry,
  retryLabel = "重新加载",
  errorTestId,
  retryTestId,
  errorSeed = "workbench-async-error",
  emptyFallback,
  compactError = false,
  children,
}: WorkbenchAsyncStateProps) {
  if (loading) {
    if (loadingFallback) return <>{loadingFallback}</>;
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink-muted">
        <Loader2 className="size-4 animate-spin" />
        <span>{loadingLabel}</span>
      </div>
    );
  }

  if (error) {
    return (
      <WorkbenchErrorState
        title={errorTitle}
        error={error}
        onRetry={onRetry}
        retryLabel={retryLabel}
        compact={compactError}
        seed={errorSeed}
        testId={errorTestId}
        retryTestId={retryTestId}
      />
    );
  }

  if (isEmpty) {
    return <>{emptyFallback ?? null}</>;
  }

  return <>{children}</>;
}
