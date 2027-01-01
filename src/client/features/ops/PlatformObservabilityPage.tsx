import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ShieldAlert, ShieldCheck } from "lucide-react";
import type { AuthUser } from "@shared/types";
import { fetchOptionalSession } from "@/api";
import { SandboxProvider } from "@/core";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Desk } from "@/components/ui/desk";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { Stamp } from "@/components/ui/stamp";
import { toast } from "@/components/ui/sonner";
import {
  useWorkspaceHasActiveSubView,
  useWorkspaceRouteActionsOptional,
  WorkspaceRouteProvider,
} from "@/features/shell/WorkspaceRouteContext";
import { AdminObservabilityWorkbench } from "./AdminObservabilityWorkbench";

function PlatformOpsSubViewCanvas({
  hasBoundSchool,
  guardWrite,
  onOpenErrorsTotalChange,
}: {
  hasBoundSchool: boolean;
  guardWrite: (actionLabel: string) => boolean;
  onOpenErrorsTotalChange: (total: number) => void;
}) {
  const hasActiveSubView = useWorkspaceHasActiveSubView();
  const routeActions = useWorkspaceRouteActionsOptional();

  return (
    <>
      <div
        ref={routeActions?.setSubViewHostEl ?? undefined}
        data-testid="platform-ops-subview-host"
        className={hasActiveSubView ? "flex w-full min-w-0 flex-col gap-5" : "hidden"}
      />
      <div className={hasActiveSubView ? "hidden" : "contents"}>
        <AdminObservabilityWorkbench
          hasBoundSchool={hasBoundSchool}
          guardWrite={guardWrite}
          onOpenErrorsTotalChange={onOpenErrorsTotalChange}
        />
      </div>
    </>
  );
}

export interface PlatformObservabilityPageProps {
  onBackToWorkspace: () => void;
}

/**
 * 独立平台内部运维路由页面（`/ops/observability`）：
 * - 通过 React.lazy 按需加载，彻底隔离于普通教师、学生、家长与学校教务管理员的首屏包体；
 * - 后端严格校验 `canAccessSystemScope` 平台运维白名单，非白名单账号一律返回 403；
 * - 完整承接研发错误分组、组件堆栈排查、事件反查与用户反馈工单治理子视图。
 */
export function PlatformObservabilityPage({ onBackToWorkspace }: PlatformObservabilityPageProps) {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [openErrorsTotal, setOpenErrorsTotal] = useState(0);

  useEffect(() => {
    let active = true;
    fetchOptionalSession()
      .then((session) => {
        if (!active) return;
        setUser(session?.authenticated && session.user ? session.user : null);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const isSandbox = Boolean(user?.isSandbox);
  const guardWrite = useCallback(
    (actionLabel: string) => {
      if (isSandbox) {
        toast.info(`沙盒只读模式下无法执行「${actionLabel}」`);
        return false;
      }
      return true;
    },
    [isSandbox],
  );

  return (
    <SandboxProvider isSandbox={isSandbox} onUpgradeToAuth={onBackToWorkspace}>
      <Desk
        as="main"
        seed="platform-ops-observability-desk"
        className="min-h-svh px-4 py-6 sm:px-6 lg:px-8"
        data-testid="platform-observability-page"
      >
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
          <Paper
            stock="paper"
            rules="ruled"
            seed="platform-ops-header"
            className="flex flex-wrap items-center justify-between gap-4 p-5"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <ShieldCheck className="size-5 text-ink-you" />
                <h1 className="font-hand text-2xl font-bold text-ink">
                  平台内部运维台 · 错误观测与反馈治理
                </h1>
                <Badge variant="outline" className="font-mono text-xs">
                  /ops/observability
                </Badge>
              </div>
              <p className="text-xs text-ink-muted">
                面向平台运维白名单与研发排障人员，独立于学校教务工作台运行；支持错误分组处置、组件堆栈排查、事件反查与用户反馈工单流转。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {user ? (
                <Badge variant="secondary" className="text-xs">
                  当前账号：{user.displayName}（{user.role}）
                </Badge>
              ) : null}
              <Stamp
                text={`待处理 ${openErrorsTotal}`}
                shape="rect"
                ink={openErrorsTotal > 0 ? "red" : "green"}
                w={92}
                h={26}
                tilt={-2}
                seed="platform-ops-open-stamp"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="platform-ops-back-btn"
                onClick={onBackToWorkspace}
              >
                <ArrowLeft className="size-3.5" />
                <span>返回业务工作台</span>
              </Button>
            </div>
          </Paper>

          {loading ? (
            <Paper stock="paper" seed="platform-ops-loading" className="space-y-4 p-6">
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </Paper>
          ) : (
            <Reveal effect="soak" threshold={0.01}>
              {!user ? (
            <Paper
              stock="paper"
              seed="platform-ops-unauth"
              className="flex flex-col items-start gap-4 p-6"
              data-testid="platform-ops-unauthenticated"
            >
              <div className="flex items-center gap-2 text-base font-bold text-ink">
                <ShieldAlert className="size-5 text-red" />
                <span>请先登录平台运维白名单账号</span>
              </div>
              <p className="text-sm text-ink-muted">
                该内部运维入口需要已认证的平台运维白名单会话。请先返回登录页完成认证后再访问本地址。
              </p>
              <Button type="button" size="sm" onClick={onBackToWorkspace}>
                <ArrowLeft className="size-3.5" />
                <span>前往登录</span>
              </Button>
            </Paper>
          ) : user.role !== "admin" ? (
            <Paper
              stock="paper"
              seed="platform-ops-forbidden"
              className="flex flex-col items-start gap-4 p-6"
              data-testid="platform-ops-forbidden"
            >
              <div className="flex items-center gap-2 text-base font-bold text-red">
                <ShieldAlert className="size-5" />
                <span>无权访问平台内部运维台（403）</span>
              </div>
              <p className="text-sm text-ink-muted">
                当前登录身份（{user.role}）不具备平台运维权限。错误观测与研发排障仅向平台运维白名单账号开放。
              </p>
              <Button type="button" size="sm" variant="outline" onClick={onBackToWorkspace}>
                <ArrowLeft className="size-3.5" />
                <span>返回业务工作台</span>
              </Button>
            </Paper>
          ) : (
            <ErrorBoundary
              scope="platform-observability-workbench"
              variant="section"
              title="平台运维台渲染异常"
              onGoHome={onBackToWorkspace}
            >
              <WorkspaceRouteProvider
                mode="standalone"
                role="teacher"
                userRole={user.role}
                activeTab="system"
                activeTabLabel="平台内部运维台"
              >
                <PlatformOpsSubViewCanvas
                  hasBoundSchool={Boolean(user.schoolId?.trim())}
                  guardWrite={guardWrite}
                  onOpenErrorsTotalChange={setOpenErrorsTotal}
                />
              </WorkspaceRouteProvider>
            </ErrorBoundary>
              )}
            </Reveal>
          )}
        </div>
      </Desk>
    </SandboxProvider>
  );
}
