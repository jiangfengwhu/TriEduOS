import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import type { AgentRunStatus, AgentRunStepItem } from "../../../shared/types";
import { useI18n } from "../../i18n/context";

interface AgentExecutionTraceProps {
  status: AgentRunStatus;
  steps: AgentRunStepItem[];
  defaultExpanded?: boolean;
}

export function AgentExecutionTrace({
  status,
  steps,
  defaultExpanded = false,
}: AgentExecutionTraceProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(
    defaultExpanded || status === "running" || status === "awaiting_confirmation",
  );

  const visibleSteps = steps.filter(
    (s) => s.stepType !== "assistant_delta" && s.stepType !== "result_card",
  );
  if (visibleSteps.length === 0 && status === "completed") return null;

  const statusMeta = (() => {
    switch (status) {
      case "running":
        return {
          label: t.agent.traceStatusRunning,
          icon: <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--role-primary)]" />,
          pillClass:
            "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] border-[var(--tone-info-border)]",
        };
      case "queued":
        return {
          label: t.agent.traceStatusQueued,
          icon: <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" />,
          pillClass:
            "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)] border-[var(--tone-neutral-border)]",
        };
      case "awaiting_confirmation":
        return {
          label: t.agent.traceStatusAwaiting,
          icon: <ShieldAlert className="h-3.5 w-3.5 text-[var(--tone-warning-ink)]" />,
          pillClass:
            "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] border-[var(--tone-warning-border)]",
        };
      case "completed":
        return {
          label: t.agent.traceStatusCompleted,
          icon: <CheckCircle2 className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />,
          pillClass:
            "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] border-[var(--tone-success-border)]",
        };
      case "failed":
        return {
          label: t.agent.traceStatusFailed,
          icon: <AlertTriangle className="h-3.5 w-3.5 text-[var(--tone-danger-ink)]" />,
          pillClass:
            "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] border-[var(--tone-danger-border)]",
        };
      case "cancelled":
        return {
          label: t.agent.traceStatusCancelled,
          icon: <AlertTriangle className="h-3.5 w-3.5 text-[var(--ink-muted)]" />,
          pillClass:
            "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)] border-[var(--tone-neutral-border)]",
        };
      case "timed_out":
        return {
          label: t.agent.traceStatusTimedOut,
          icon: <Clock className="h-3.5 w-3.5 text-[var(--tone-danger-ink)]" />,
          pillClass:
            "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] border-[var(--tone-danger-border)]",
        };
    }
  })();

  return (
    <div
      data-testid="agent-execution-trace"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 text-xs"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-[var(--surface-hover)]/60"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--ink-secondary)]">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          )}
          {statusMeta.icon}
          <span className="truncate">{t.agent.traceTitle}</span>
          <span className="text-[11px] text-[var(--ink-muted)]">
            ({t.agent.traceStepsCount.replace("{count}", String(visibleSteps.length))})
          </span>
        </span>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusMeta.pillClass}`}
        >
          {statusMeta.label}
        </span>
      </button>

      {expanded && visibleSteps.length > 0 && (
        <ol className="space-y-1.5 border-t border-[var(--surface-border)] px-3 py-2.5">
          {visibleSteps.map((step) => {
            const isTool = step.stepType === "tool_call" || step.stepType === "tool_result";
            const isError = step.stepType === "error";
            const isConfirm = step.stepType === "confirmation_required";
            const toolName =
              typeof step.payload.toolName === "string" ? step.payload.toolName : undefined;
            const durationMs =
              typeof step.payload.durationMs === "number" ? step.payload.durationMs : undefined;

            return (
              <li
                key={`${step.runId}-${step.seq}`}
                className="flex items-start gap-2 text-[11px] leading-relaxed"
              >
                <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--surface-card)] text-[9px] font-bold text-[var(--ink-muted)] ring-1 ring-[var(--surface-border)]">
                  {step.seq}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isTool && <Wrench className="h-3 w-3 shrink-0 text-indigo-500" />}
                    {isConfirm && <ShieldAlert className="h-3 w-3 shrink-0 text-amber-600" />}
                    {isError && <AlertTriangle className="h-3 w-3 shrink-0 text-rose-600" />}
                    <span
                      className={`font-medium ${
                        isError ? "text-rose-700" : "text-[var(--ink-primary)]"
                      }`}
                    >
                      {step.title}
                    </span>
                    {toolName && (
                      <code className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                        {toolName}
                      </code>
                    )}
                    {durationMs !== undefined && (
                      <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                        {durationMs}ms
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
