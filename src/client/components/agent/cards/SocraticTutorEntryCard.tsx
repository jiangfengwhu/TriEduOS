import { GraduationCap } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

export default function SocraticTutorEntryCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { t } = useI18n();
  const firstItem =
    Array.isArray(card.items) && card.items.length > 0 && typeof card.items[0] === "object" && card.items[0] !== null
      ? (card.items[0] as Record<string, unknown>)
      : null;

  return (
    <div
      data-testid="agent-card-socratic-tutor"
      className="rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GraduationCap className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || t.agent.cardSocraticTitle}
          </h4>
        </div>
        <span className="shrink-0 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-success-ink)]">
          {t.agent.cardSocraticReadyBadge}
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {firstItem && (
        <div className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px]">
          <p className="font-semibold text-[var(--ink-primary)]">{String(firstItem.title ?? "")}</p>
          {typeof firstItem.subtitle === "string" && firstItem.subtitle && (
            <p className="mt-0.5 text-[10px] text-[var(--ink-muted)]">{firstItem.subtitle}</p>
          )}
        </div>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
