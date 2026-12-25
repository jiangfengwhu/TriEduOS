import { FileText, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n/context";
import { RichContentRenderer } from "../ui/RichContentRenderer";

interface AgentResultCardViewProps {
  cards: Record<string, unknown>[];
}

interface NormalizedMetric {
  key: string;
  label: string;
  valueText: string;
  tone: "default" | "success" | "warning" | "danger";
}

export function normalizeResultMetrics(raw: unknown): NormalizedMetric[] {
  if (Array.isArray(raw)) {
    const list: NormalizedMetric[] = [];
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const label = typeof obj.label === "string" ? obj.label.trim() : "";
      if (!label) continue;
      const val =
        obj.value === undefined || obj.value === null
          ? "—"
          : typeof obj.value === "object"
            ? JSON.stringify(obj.value)
            : String(obj.value);
      const unit = typeof obj.unit === "string" && obj.unit.trim() ? obj.unit.trim() : "";
      const rawTone = typeof obj.tone === "string" ? obj.tone : "default";
      const tone: NormalizedMetric["tone"] =
        rawTone === "success" || rawTone === "warning" || rawTone === "danger"
          ? rawTone
          : "default";
      list.push({
        key: `${label}-${i}`,
        label,
        valueText: unit ? `${val}${unit}` : val,
        tone,
      });
    }
    return list;
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([k, v], i) => ({
      key: `${k}-${i}`,
      label: k,
      valueText:
        v === undefined || v === null
          ? "—"
          : typeof v === "object"
            ? JSON.stringify(v)
            : String(v),
      tone: "default" as const,
    }));
  }
  return [];
}

const METRIC_TONE_CLASSES: Record<NormalizedMetric["tone"], { box: string; value: string }> = {
  default: {
    box: "bg-[var(--surface-muted)]",
    value: "text-[var(--ink-primary)]",
  },
  success: {
    box: "bg-emerald-50 border border-emerald-200/70",
    value: "text-emerald-700",
  },
  warning: {
    box: "bg-amber-50 border border-amber-200/70",
    value: "text-amber-700",
  },
  danger: {
    box: "bg-rose-50 border border-rose-200/70",
    value: "text-rose-700",
  },
};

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
        const metrics = normalizeResultMetrics(card.metrics);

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
              <div className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                <RichContentRenderer content={summary} compact />
              </div>
            )}
            {metrics.length > 0 && (
              <div data-testid="agent-result-metrics" className="mt-2 grid grid-cols-2 gap-1.5">
                {metrics.slice(0, 6).map((m) => {
                  const toneStyle = METRIC_TONE_CLASSES[m.tone];
                  return (
                    <div
                      key={m.key}
                      data-metric-tone={m.tone}
                      className={`rounded-lg px-2 py-1 text-[11px] ${toneStyle.box}`}
                    >
                      <span className="text-[var(--ink-muted)]">{m.label}: </span>
                      <span className={`font-semibold tabular-nums ${toneStyle.value}`}>
                        {m.valueText}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {items.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-[var(--surface-border)] pt-2 text-[11px] text-[var(--ink-secondary)]">
                {items.slice(0, 6).map((item, itemIdx) => {
                  const itemText =
                    typeof item === "string"
                      ? item
                      : typeof item === "object" && item !== null
                        ? String(
                            (item as Record<string, unknown>).title ??
                              (item as Record<string, unknown>).label ??
                              (item as Record<string, unknown>).summary ??
                              JSON.stringify(item),
                          )
                        : String(item);
                  return (
                    <li key={itemIdx} className="flex items-start gap-1.5">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--role-primary)]" />
                      <div className="min-w-0 flex-1 break-words">
                        <RichContentRenderer content={itemText} compact />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
