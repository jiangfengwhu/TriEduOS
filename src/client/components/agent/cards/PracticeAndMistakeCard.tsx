import { BookOpenCheck } from "lucide-react";
import { RichContentRenderer } from "../../ui/RichContentRenderer";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

export default function PracticeAndMistakeCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const items = Array.isArray(card.items) ? card.items : [];

  return (
    <div
      data-testid="agent-card-practice-mistake"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <BookOpenCheck className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "专项练题与错题巩固"}
          </h4>
        </div>
        <span className="shrink-0 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-success-ink)]">
          {card.cardType === "mistake_created"
            ? "已入错题本"
            : card.cardType === "mistake_review"
              ? "间隔复习"
              : "变式练习"}
        </span>
      </div>

      {card.summary && (
        <div className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
          <RichContentRenderer content={card.summary} compact />
        </div>
      )}

      {items.length > 0 && (
        <ul className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          {items.slice(0, 5).map((item, idx) => {
            const obj =
              typeof item === "object" && item !== null ? (item as Record<string, unknown>) : null;
            const itemTitle = obj
              ? String(obj.title ?? obj.label ?? "")
              : String(item);
            const subtitle = obj && typeof obj.subtitle === "string" ? obj.subtitle : "";
            const badge = obj && typeof obj.badge === "string" ? obj.badge : "";
            return (
              <li
                key={String(obj?.id ?? idx)}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 break-words font-medium text-[var(--ink-primary)]">
                    <RichContentRenderer content={itemTitle} compact />
                  </div>
                  {badge && (
                    <span className="shrink-0 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)]">
                      {badge}
                    </span>
                  )}
                </div>
                {subtitle && (
                  <p className="mt-0.5 break-words text-[10px] text-[var(--ink-muted)]">{subtitle}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
