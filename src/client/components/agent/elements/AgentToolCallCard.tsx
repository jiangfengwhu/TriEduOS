import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../../i18n/context";
import { cn } from "../../../lib/utils";
import type { AgentToolCallSummary } from "../useAgentExternalStoreRuntime";

export interface AgentToolCallCardProps {
  toolCall: AgentToolCallSummary;
  defaultExpanded?: boolean;
  className?: string;
}

function formatJsonPreview(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Vercel AI Elements-inspired Tool Call Card:
 * Displays tool name, status indicator, execution duration (tabular-nums),
 * and an expandable input/output inspector.
 */
export function AgentToolCallCard({
  toolCall,
  defaultExpanded = false,
  className,
}: AgentToolCallCardProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const hasDetails =
    (toolCall.args && Object.keys(toolCall.args).length > 0) ||
    toolCall.result !== undefined;

  const statusMeta =
    toolCall.status === "running"
      ? {
          label: t.agent.toolRunning,
          icon: (
            <Loader2
              className="h-3 w-3 animate-spin text-[var(--role-primary)] motion-reduce:animate-none"
              aria-hidden="true"
            />
          ),
          badgeClass:
            "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
        }
      : toolCall.status === "error"
        ? {
            label: t.agent.toolError,
            icon: <AlertTriangle className="h-3 w-3 text-[var(--tone-danger-ink)]" />,
            badgeClass:
              "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
          }
        : {
            label: t.agent.toolCompleted,
            icon: <CheckCircle2 className="h-3 w-3 text-[var(--tone-success-ink)]" />,
            badgeClass:
              "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
          };

  return (
    <div
      data-testid="agent-tool-card"
      data-tool-status={toolCall.status}
      className={cn(
        "overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] text-xs",
        className,
      )}
    >
      <button
        type="button"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={() => hasDetails && setExpanded((v) => !v)}
        className={cn(
          "flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]",
          hasDetails ? "hover:bg-[var(--surface-hover)]/60" : "cursor-default",
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {hasDetails ? (
            expanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            )
          ) : (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          )}
          <span className="truncate font-medium text-[var(--ink-primary)]">
            {toolCall.title}
          </span>
          <code className="hidden rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] sm:inline">
            {toolCall.toolName}
          </code>
        </span>

        <span className="flex shrink-0 items-center gap-1.5">
          {toolCall.durationMs !== undefined && (
            <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
              {toolCall.durationMs}ms
            </span>
          )}
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
              statusMeta.badgeClass,
            )}
          >
            {statusMeta.icon}
            <span>{statusMeta.label}</span>
          </span>
        </span>
      </button>

      {expanded && hasDetails && (
        <div className="space-y-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3 py-2.5">
          {toolCall.args && Object.keys(toolCall.args).length > 0 && (
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                {t.agent.toolInputLabel}
              </p>
              <pre className="k12-scroll-area max-h-32 overflow-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 font-mono text-[10px] leading-relaxed text-[var(--ink-secondary)]">
                {formatJsonPreview(toolCall.args)}
              </pre>
            </div>
          )}

          {toolCall.result !== undefined && (
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                {t.agent.toolOutputLabel}
              </p>
              <pre className="k12-scroll-area max-h-36 overflow-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 font-mono text-[10px] leading-relaxed text-[var(--ink-secondary)]">
                {formatJsonPreview(toolCall.result)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
