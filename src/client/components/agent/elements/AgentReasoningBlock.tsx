import { Brain, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../../i18n/context";
import { cn } from "../../../lib/utils";

export interface AgentReasoningBlockProps {
  content: string;
  isStreaming?: boolean;
  className?: string;
}

/**
 * Vercel AI Elements-inspired Reasoning block:
 * - Auto-expands while streaming with a subtle pulse indicator
 * - Softly collapses upon completion unless the user manually toggled it
 */
export function AgentReasoningBlock({
  content,
  isStreaming = false,
  className,
}: AgentReasoningBlockProps) {
  const { t } = useI18n();
  const [userToggled, setUserToggled] = useState(false);
  const [expanded, setExpanded] = useState(isStreaming);

  useEffect(() => {
    if (userToggled) return;
    setExpanded(isStreaming);
  }, [isStreaming, userToggled]);

  if (!content.trim() && !isStreaming) return null;

  return (
    <div
      data-testid="agent-reasoning-block"
      data-streaming={isStreaming ? "true" : "false"}
      className={cn(
        "overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/55 text-xs",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => {
          setUserToggled(true);
          setExpanded((v) => !v);
        }}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-[var(--surface-hover)]/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--ink-secondary)]">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          )}
          {isStreaming ? (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--role-primary)] motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          )}
          <span className="truncate">
            {isStreaming ? t.agent.reasoningStreaming : t.agent.reasoningDone}
          </span>
        </span>
        <span className="shrink-0 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
          {t.agent.reasoningTitle}
        </span>
      </button>

      {expanded && content.trim() && (
        <div className="border-t border-[var(--surface-border)] bg-[var(--surface-card)]/60 px-3 py-2.5 text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--ink-secondary)]">
          {content}
        </div>
      )}
    </div>
  );
}
