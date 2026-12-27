import { FileText, Sparkles } from "lucide-react";
import { Suspense } from "react";
import type { AgentResultCard } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { DividerRule, IndexCard, Stamp } from "../looseleaf";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { AgentCardActionBar, type CardActionHandler } from "./AgentCardActionBar";
import { AgentCardErrorBoundary } from "./AgentCardErrorBoundary";
import { resolveAgentUIComponent } from "./AgentUIComponentRegistry";

interface AgentResultCardViewProps {
  cards: AgentResultCard[];
  onAction?: CardActionHandler;
  onFollowUp?: (prompt: string) => Promise<void> | void;
}

export interface NormalizedMetric {
  key: string;
  label: string;
  valueText: string;
  tone: "default" | "info" | "success" | "warning" | "danger";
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
        rawTone === "info" ||
        rawTone === "success" ||
        rawTone === "warning" ||
        rawTone === "danger"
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

/**
 * Semantic status token mappings backed by src/client/index.css --tone-* variables
 * (WCAG AA >= 4.5:1 across day and dark themes + tri-role palettes).
 */
const METRIC_TONE_CLASSES: Record<NormalizedMetric["tone"], { box: string; value: string }> = {
  default: {
    box: "border border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)]",
    value: "text-[var(--tone-neutral-ink)]",
  },
  info: {
    box: "border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)]",
    value: "text-[var(--tone-info-ink)]",
  },
  success: {
    box: "border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]",
    value: "text-[var(--tone-success-ink)]",
  },
  warning: {
    box: "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]",
    value: "text-[var(--tone-warning-ink)]",
  },
  danger: {
    box: "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]",
    value: "text-[var(--tone-danger-ink)]",
  },
};

function GenericResultCardFallback({
  card,
  idx,
  fallbackTitle,
  onAction,
  onFollowUp,
}: {
  card: AgentResultCard;
  idx: number;
  fallbackTitle: string;
  onAction?: CardActionHandler;
  onFollowUp?: (prompt: string) => Promise<void> | void;
}) {
  const title =
    (typeof card.title === "string" && card.title) ||
    (typeof card.name === "string" && card.name) ||
    `${fallbackTitle} #${idx + 1}`;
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
    <article aria-label={title}>
      <IndexCard
        ribbon="accent"
        data-testid="agent-result-card-generic"
        className="p-3"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
            <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">{title}</h4>
          </div>
          {typeTag && (
            <Stamp tone="blue" className="shrink-0">
              {typeTag}
            </Stamp>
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
                  className={`rounded-lg px-2 py-1 text-xs ${toneStyle.box}`}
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
          <>
            <DividerRule className="mt-2" />
            <ul className="mt-2 space-y-1 text-xs text-[var(--ink-secondary)]">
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
          </>
        )}
        <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
      </IndexCard>
    </article>
  );
}

export function AgentResultCardView({ cards, onAction, onFollowUp }: AgentResultCardViewProps) {
  const { locale, t } = useI18n();
  if (!cards || cards.length === 0) return null;

  const latestCard = cards[cards.length - 1];
  const latestTitle =
    (typeof latestCard?.title === "string" && latestCard.title.trim()) ||
    (typeof latestCard?.name === "string" && latestCard.name.trim()) ||
    t.agent.resultCardsTitle;
  const announcement =
    locale === "en"
      ? `${cards.length} structured result card${cards.length > 1 ? "s" : ""} available. Latest: ${latestTitle}`
      : `已生成 ${cards.length} 张结构化结果卡片，最新：${latestTitle}`;

  return (
    <section
      role="region"
      aria-label={t.agent.resultCardsTitle}
      data-testid="agent-result-cards"
      className="space-y-2"
    >
      <span className="sr-only" data-testid="agent-result-cards-live-status">
        {announcement}
      </span>
      <p className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-muted)]">
        <Sparkles className="h-3 w-3 text-[var(--role-primary)]" aria-hidden="true" />
        <span>{t.agent.resultCardsTitle}</span>
      </p>
      {cards.map((card, idx) => {
        const cardKey =
          (typeof card.cardId === "string" && card.cardId) ||
          (typeof card.auditId === "string" && card.auditId) ||
          `${String(card.title ?? card.cardType ?? "card")}-${idx}`;
        const cardLabel =
          (typeof card.title === "string" && card.title.trim()) ||
          (typeof card.name === "string" && card.name.trim()) ||
          `${t.agent.resultCardsTitle} #${idx + 1}`;
        const fallbackNode = (
          <GenericResultCardFallback
            card={card}
            idx={idx}
            fallbackTitle={t.agent.resultCardsTitle}
            onAction={onAction}
            onFollowUp={onFollowUp}
          />
        );
        const registered = resolveAgentUIComponent(card);
        if (!registered) {
          return <div key={cardKey}>{fallbackNode}</div>;
        }
        const RegisteredComponent = registered.component;
        return (
          <article key={cardKey} aria-label={cardLabel}>
            <AgentCardErrorBoundary
              fallback={fallbackNode}
              cardType={registered.key}
              cardId={cardKey}
              cardTitle={cardLabel}
            >
              <Suspense fallback={fallbackNode}>
                <RegisteredComponent card={card} onAction={onAction} onFollowUp={onFollowUp} />
              </Suspense>
            </AgentCardErrorBoundary>
          </article>
        );
      })}
    </section>
  );
}
