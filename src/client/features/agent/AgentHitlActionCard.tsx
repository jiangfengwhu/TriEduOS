import { useState } from "react";
import { CheckCircle2, Lock, ShieldAlert, XCircle } from "lucide-react";
import type { AgentPendingActionItem } from "@shared/types";
import { cancelAgentActionApi, confirmAgentActionApi } from "@/api";
import { useIsSandbox } from "@/core";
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
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";

export interface AgentHitlActionCardProps {
  action: AgentPendingActionItem;
  onUpdated?: (updated: AgentPendingActionItem) => void;
}

const STATUS_LABELS: Record<AgentPendingActionItem["status"], string> = {
  pending: "待人工审批",
  confirmed: "已确认",
  executing: "执行中",
  executed: "已执行完成",
  rejected: "已取消",
  expired: "已过期",
  failed: "执行失败",
};

function formatParamValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function AgentHitlActionCard({ action, onUpdated }: AgentHitlActionCardProps) {
  const isSandbox = useIsSandbox();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const isPending = action.status === "pending";
  const isHighRisk = action.riskLevel === "high_risk";
  const paramEntries = Object.entries(action.paramsSnapshot ?? {}).slice(0, 6);

  const handleApprove = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读沙盒模式（SANDBOX_READ_ONLY），已拦截 HITL 写操作审批。");
      setConfirmOpen(false);
      return;
    }
    setBusy(true);
    try {
      const res = await confirmAgentActionApi(action.id, {
        idempotencyKey: action.idempotencyKey,
      });
      toast.success(`已批准并执行「${action.title}」`);
      onUpdated?.(res.action);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批准执行失败，请稍后重试");
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  };

  const handleReject = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读沙盒模式（SANDBOX_READ_ONLY），无法修改审批状态。");
      return;
    }
    setBusy(true);
    try {
      const res = await cancelAgentActionApi(action.id, { reason: "用户主动取消" });
      toast.success(`已取消「${action.title}」`);
      onUpdated?.(res.action);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "取消动作失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper
      stock="slip"
      tape="top"
      seed={`hitl-card-${action.id}`}
      className="space-y-3 border border-line p-4"
      data-agent-hitl-card="true"
      data-hitl-status={action.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className={`size-4 ${isHighRisk ? "text-red" : "text-marker"}`} />
            <h4 className="font-hand text-base font-bold text-ink">{action.title}</h4>
            <Badge variant="outline" className="text-xs">
              {STATUS_LABELS[action.status] ?? action.status}
            </Badge>
          </div>
          {action.summary ? (
            <p className="text-sm text-ink-soft">{action.summary}</p>
          ) : null}
          {action.impactSummary ? (
            <p className="text-xs text-ink-muted">影响范围：{action.impactSummary}</p>
          ) : null}
        </div>

        <Stamp
          text={isHighRisk ? "HIGH RISK" : "HITL CHECK"}
          shape="rect"
          ink={isHighRisk ? "red" : "ink-you"}
          w={88}
          h={26}
          tilt={-2}
          seed={`hitl-stamp-${action.id}`}
        />
      </div>

      {paramEntries.length > 0 ? (
        <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
          <p className="mb-1.5 font-hand text-xs font-bold text-ink-muted">拟执行参数预览</p>
          <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
            {paramEntries.map(([key, val]) => (
              <div key={key} className="flex min-w-0 items-baseline gap-1.5">
                <dt className="shrink-0 font-mono text-ink-muted">{key}:</dt>
                <dd className="truncate font-medium text-ink">{formatParamValue(val)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {isSandbox && isPending ? (
        <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
          <Lock className="size-3.5 shrink-0" />
          <span>只读沙盒模式已开启：批准执行前将被安全拦截保护。</span>
        </div>
      ) : null}

      {isPending ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void handleReject()}
          >
            <XCircle className="size-3.5" />
            <span>取消动作</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            <CheckCircle2 className="size-3.5" />
            <span>{busy ? "执行中..." : "批准并执行"}</span>
          </Button>
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-hand text-xl">
              确认批准 AI 助教执行此操作？
            </AlertDialogTitle>
            <AlertDialogDescription>
              即将执行「{action.title}」（工具：{action.toolName}）。
              {action.impactSummary ? `影响范围：${action.impactSummary}` : "请核对上方参数无误后再继续。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>再检查一下</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => void handleApprove()}>
              确认批准执行
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Paper>
  );
}
