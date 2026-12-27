import {
  Award,
  BookOpenCheck,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  HeartHandshake,
  Sparkles,
} from "lucide-react";
import type { AgentResultCard, AgentResultCardAction, AgentResultCardItem, AgentResultCardMetric } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Highlight } from "@/components/ui/highlight";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Seal } from "@/components/ui/seal";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";

export interface AgentGenUICardsProps {
  cards: AgentResultCard[];
  onFollowUp?: (prompt: string) => void;
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => void;
}

function normalizeMetrics(
  metrics: AgentResultCard["metrics"],
): AgentResultCardMetric[] {
  if (!metrics) return [];
  if (Array.isArray(metrics)) return metrics;
  if (typeof metrics === "object") {
    return Object.entries(metrics).map(([label, value]) => ({
      label,
      value,
    }));
  }
  return [];
}

function normalizeItems(items: AgentResultCard["items"]): AgentResultCardItem[] {
  if (!Array.isArray(items)) return [];
  return items.map((item, idx) => {
    if (typeof item === "string") {
      return { id: `item-${idx}`, title: item };
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      return {
        id: typeof rec.id === "string" ? rec.id : `item-${idx}`,
        title:
          typeof rec.title === "string"
            ? rec.title
            : typeof rec.label === "string"
              ? rec.label
              : typeof rec.name === "string"
                ? rec.name
                : JSON.stringify(rec),
        subtitle: typeof rec.subtitle === "string" ? rec.subtitle : undefined,
        badge: typeof rec.badge === "string" ? rec.badge : undefined,
        meta: typeof rec.meta === "object" && rec.meta !== null ? (rec.meta as Record<string, unknown>) : undefined,
      };
    }
    return { id: `item-${idx}`, title: String(item) };
  });
}

function extractSources(card: AgentResultCard): string[] {
  const sources: string[] = [];
  const rawSources = card.data?.sources ?? card.uiPayload?.sources;
  if (Array.isArray(rawSources)) {
    for (const s of rawSources) {
      if (typeof s === "string" && s.trim()) {
        sources.push(s.trim());
      } else if (s && typeof s === "object") {
        const rec = s as Record<string, unknown>;
        const label =
          (typeof rec.title === "string" && rec.title) ||
          (typeof rec.label === "string" && rec.label) ||
          (typeof rec.source === "string" && rec.source);
        if (label) sources.push(label);
      }
    }
  }
  if (typeof card.auditId === "string" && card.auditId.trim()) {
    sources.push(`审计记录 #${card.auditId.slice(0, 8)}`);
  }
  return sources;
}

function resolveCardKind(card: AgentResultCard): "praise" | "companion" | "teaching" | "generic" {
  const tag = `${card.cardType ?? ""} ${card.type ?? ""} ${card.uiComponent ?? ""}`.toLowerCase();
  if (tag.includes("praise") || tag.includes("highlight") || tag.includes("behavior")) {
    return "praise";
  }
  if (tag.includes("parent") || tag.includes("companion") || tag.includes("weekly")) {
    return "companion";
  }
  if (
    tag.includes("lesson") ||
    tag.includes("grade") ||
    tag.includes("assignment") ||
    tag.includes("analytics")
  ) {
    return "teaching";
  }
  return "generic";
}

function formatMetricValue(metric: AgentResultCardMetric): string {
  if (metric.value === null || metric.value === undefined) return "—";
  const base = String(metric.value);
  return metric.unit ? `${base}${metric.unit}` : base;
}

export function AgentGenUICards({
  cards,
  onFollowUp,
  onCardAction,
}: AgentGenUICardsProps) {
  if (!cards || cards.length === 0) return null;

  return (
    <div className="flex flex-col gap-3" data-agent-genui-cards="true">
      {cards.map((card, index) => {
        const cardId = card.cardId ?? `genui-card-${index}`;
        const kind = resolveCardKind(card);
        const title = card.title || card.name || "助教结构化便签";
        const summary = card.summary || card.description;
        const metrics = normalizeMetrics(card.metrics);
        const items = normalizeItems(card.items);
        const sources = extractSources(card);
        const followUps = card.followUpChips ?? [];
        const actions = card.actions ?? [];

        if (kind === "praise") {
          return (
            <StickyNote
              key={cardId}
              color="yellow"
              seed={`genui-praise-${cardId}`}
              tilt={false}
              className="w-full max-w-none"
            >
              <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-2 text-base font-bold">
                <span className="flex items-center gap-1.5">
                  <Award className="size-4 text-marker" />
                  <span>{title}</span>
                </span>
                <Seal
                  variant="starburst"
                  text="STAR"
                  tone="marker"
                  size={34}
                  seed={`genui-praise-seal-${cardId}`}
                  decorative
                />
              </StickyNoteTitle>
              <StickyNoteContent className="space-y-2.5 text-sm leading-relaxed">
                {summary ? <p>{summary}</p> : null}
                {items.length > 0 ? (
                  <ul className="space-y-1.5">
                    {items.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">· {item.title}</span>
                        {item.badge ? <Badge variant="secondary">{item.badge}</Badge> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </StickyNoteContent>
              {sources.length > 0 || followUps.length > 0 ? (
                <StickyNoteFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  {sources.length > 0 ? (
                    <span className="text-xs text-ink-muted">来源：{sources.join(" · ")}</span>
                  ) : (
                    <span />
                  )}
                  {followUps.length > 0 && onFollowUp ? (
                    <div className="flex flex-wrap gap-1.5">
                      {followUps.map((chip, ci) => (
                        <Button
                          key={chip.id ?? `${cardId}-fu-${ci}`}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          onClick={() => onFollowUp(chip.prompt)}
                        >
                          {chip.label}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </StickyNoteFooter>
              ) : null}
            </StickyNote>
          );
        }

        const headerIcon =
          kind === "companion" ? (
            <HeartHandshake className="size-4 text-green" />
          ) : kind === "teaching" ? (
            <ClipboardList className="size-4 text-ink-you" />
          ) : (
            <Sparkles className="size-4 text-marker" />
          );

        const stampText =
          kind === "companion"
            ? "COMPANION"
            : kind === "teaching"
              ? "TEACHING"
              : card.status === "error"
                ? "NOTICE"
                : "GENUI";

        const stampInk =
          kind === "companion" ? "green" : card.status === "error" ? "red" : "ink-you";

        return (
          <Paper
            key={cardId}
            stock={kind === "companion" ? "paper" : "index-card"}
            rules={kind === "companion" ? "ruled" : undefined}
            seed={`genui-paper-${cardId}`}
            className="space-y-3 p-4"
            data-genui-card-kind={kind}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
                  {headerIcon}
                  <span>{title}</span>
                </h4>
                {summary ? (
                  <p className="text-sm leading-relaxed text-ink-soft">
                    {kind === "companion" ? (
                      <Highlight tone="yellow" cover="under" seed={`genui-hi-${cardId}`}>
                        {summary}
                      </Highlight>
                    ) : (
                      summary
                    )}
                  </p>
                ) : null}
              </div>
              <Stamp
                text={stampText}
                shape="rect"
                ink={stampInk}
                w={84}
                h={26}
                tilt={-2}
                seed={`genui-stamp-${cardId}`}
              />
            </div>

            {metrics.length > 0 ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {metrics.map((metric, mi) => (
                  <IndexCard key={`${cardId}-m-${mi}`} seed={`genui-metric-${cardId}-${mi}`} className="p-0">
                    <IndexCardHeader className="px-3 pt-2.5 pb-1">
                      <IndexCardTitle className="text-xs text-ink-muted">
                        {metric.label}
                      </IndexCardTitle>
                    </IndexCardHeader>
                    <IndexCardContent className="px-3 pb-2.5 font-hand text-xl font-bold text-ink">
                      {formatMetricValue(metric)}
                    </IndexCardContent>
                  </IndexCard>
                ))}
              </div>
            ) : null}

            {items.length > 0 ? (
              <div className="space-y-1.5">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="flex items-center gap-1.5 font-medium text-ink">
                        <CheckCircle2 className="size-3.5 shrink-0 text-green" />
                        <span>{item.title}</span>
                      </p>
                      {item.subtitle ? (
                        <p className="text-xs text-ink-muted">{item.subtitle}</p>
                      ) : null}
                    </div>
                    {item.badge ? <Badge variant="secondary">{item.badge}</Badge> : null}
                  </div>
                ))}
              </div>
            ) : null}

            {kind === "companion" && summary ? (
              <div className="pt-0.5">
                <Callout direction="left" tone="green" arrow={false} seed={`genui-callout-${cardId}`}>
                  低焦虑温和陪伴建议
                </Callout>
              </div>
            ) : null}

            {actions.length > 0 || followUps.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {actions.map((action) => (
                  <Button
                    key={action.id}
                    type="button"
                    size="sm"
                    variant={action.variant === "primary" ? "default" : "outline"}
                    disabled={action.disabled}
                    onClick={() => onCardAction?.(card, action)}
                  >
                    <ExternalLink className="size-3.5" />
                    <span>{action.label}</span>
                  </Button>
                ))}
                {followUps.map((chip, ci) => (
                  <Button
                    key={chip.id ?? `${cardId}-chip-${ci}`}
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => onFollowUp?.(chip.prompt)}
                  >
                    <Sparkles className="size-3" />
                    <span>{chip.label}</span>
                  </Button>
                ))}
              </div>
            ) : null}

            {sources.length > 0 ? (
              <IndexCardFooter className="flex flex-wrap items-center gap-1.5 border-t border-line-soft px-0 pt-2 pb-0 text-xs text-ink-muted">
                <BookOpenCheck className="size-3.5 shrink-0" />
                <span>引用来源：</span>
                {sources.map((src, si) => (
                  <Badge key={`${cardId}-src-${si}`} variant="outline" className="text-xs font-normal">
                    {src}
                  </Badge>
                ))}
              </IndexCardFooter>
            ) : null}
          </Paper>
        );
      })}
    </div>
  );
}
