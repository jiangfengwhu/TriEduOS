import { useCallback } from "react";
import type { AgentPendingActionItem } from "@shared/types";
import { useIsSandbox } from "@/core";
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
