import { BookOpen, FileText, Layers, School, User } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { cn } from "../../../lib/utils";
import type { AgentSourceItem } from "../useAgentExternalStoreRuntime";

export interface AgentSourcesBarProps {
  sources: readonly AgentSourceItem[];
  className?: string;
}

function renderSourceIcon(kind: string) {
  switch (kind) {
    case "class":
      return <School className="h-3 w-3 shrink-0 text-[var(--role-primary)]" />;
    case "student":
      return <User className="h-3 w-3 shrink-0 text-[var(--role-primary)]" />;
    case "textbook":
    case "chapter":
      return <BookOpen className="h-3 w-3 shrink-0 text-[var(--role-primary)]" />;
    default:
      return <FileText className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />;
  }
}

/**
 * Vercel AI Elements-inspired Sources / Citation bar:
 * Renders compact matte capsules linking the assistant response to active context
 * entities and structured result cards.
 */
export function AgentSourcesBar({ sources, className }: AgentSourcesBarProps) {
  const { t } = useI18n();
  if (sources.length === 0) return null;

  return (
    <div
      data-testid="agent-sources-bar"
      className={cn(
        "flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 px-2.5 py-2",
        className,
      )}
    >
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
        <Layers className="h-3 w-3" />
        <span>{t.agent.sourcesTitle}</span>
      </span>
      {sources.map((src) => (
        <span
          key={src.id}
          title={src.sublabel ? `${src.label} — ${src.sublabel}` : src.label}
          className="inline-flex max-w-[180px] items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]"
        >
          {renderSourceIcon(src.kind)}
          <span className="truncate">{src.label}</span>
        </span>
      ))}
    </div>
  );
}
