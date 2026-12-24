import { FileText, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n/context";

interface AgentResultCardViewProps {
  cards: Record<string, unknown>[];
}

export function AgentResultCardView({ cards }: AgentResultCardViewProps) {
  const { t } = useI18n();
  if (!cards || cards.length === 0) return null;

  return (
    <div data-testid="agent-result-cards" className="space-y-2">
      <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ink-muted)]">
        <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
        <span>{t.agent.resultCardsTitle}</span>
      </p>
      {cards.map((card, idx) => {
        const title =
          (typeof card.title === "string" && card.title) ||
          (typeof card.name === "string" && card.name) ||
          `${t.agent.resultCardsTitle} #${idx + 1}`;
        const summary =
          (typeof card.summary === "string" && card.summary) ||
          (typeof card.description === "string" && card.description) ||
          "";
        const typeTag =
          typeof card.type === "string" || typeof card.cardType === "string"
            ? String(card.type ?? card.cardType)
            : null;
        const items = Array.isArray(card.items) ? card.items : [];
        const metrics =
          card.metrics && typeof card.metrics === "object" && !Array.isArray(card.metrics)
            ? Object.entries(card.metrics as Record<string, unknown>)
            : [];

        return (
          <div
            key={`${title}-${idx}`}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
                <h4 className="text-xs font-semibold text-[var(--ink-primary)]">{title}</h4>
              </div>
              {typeTag && (
                <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
                  {typeTag}
                </span>
              )}
            </div>
            {summary && (
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                {summary}
              </p>
            )}
            {metrics.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {metrics.slice(0, 6).map(([k, v]) => (
                  <div
                    key={k}
                    className="rounded-lg bg-[var(--surface-muted)] px-2 py-1 text-[11px]"
                  >
                    <span className="text-[var(--ink-muted)]">{k}: </span>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {typeof v === "object" ? JSON.stringify(v) : String(v ?? "—")}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {items.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-[var(--surface-border)] pt-2 text-[11px] text-[var(--ink-secondary)]">
                {items.slice(0, 6).map((item, itemIdx) => (
                  <li key={itemIdx} className="flex items-start gap-1.5">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--role-primary)]" />
                    <span className="min-w-0 flex-1 break-words">
                      {typeof item === "string"
                        ? item
                        : typeof item === "object" && item !== null
                          ? ((item as Record<string, unknown>).title ??
                              (item as Record<string, unknown>).label ??
                              (item as Record<string, unknown>).summary ??
                              JSON.stringify(item)) as string
                          : String(item)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
