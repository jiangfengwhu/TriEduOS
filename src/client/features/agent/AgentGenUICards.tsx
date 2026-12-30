import { memo, Suspense, useCallback, useMemo } from "react";
import {
  Award,
  CheckCircle2,
  ClipboardList,
  HeartHandshake,
  Sparkles,
} from "lucide-react";
import type {
  AgentCitationItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentResultCardItem,
  AgentResultCardMetric,
  WorkspaceRole,
} from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Highlight } from "@/components/ui/highlight";
import { Paper } from "@/components/ui/paper";
import { Seal } from "@/components/ui/seal";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  AgentCardLoadingFallback,
  CardActionsAndFollowUps,
  CardActionStatesContext,
  CardMetricsGrid,
  CardSourcesFooter,
  resolveNormalizedCardId,
  resolveRegisteredCardComponent,
  type CardActionStatesMap,
} from "./AgentCardRegistry";
import {
  dispatchCitationNavigation,
  extractRunSources,
  type AgentSourcePillItem,
} from "./agentCitations";
import { AgentSourcesBar } from "./AgentSourcesBar";

export interface AgentGenUICardsProps {
  cards: readonly AgentResultCard[];
  cardScopePrefix?: string;
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  onFollowUp?: (prompt: string) => void;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
  citations?: readonly AgentCitationItem[];
  sources?: readonly AgentSourcePillItem[];
  role?: WorkspaceRole;
  studentId?: string | null;
  onSelectSource?: (source: AgentSourcePillItem) => boolean | void;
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

export const AgentGenUICards = memo(function AgentGenUICards({
  cards,
  cardScopePrefix,
  invokingActionId = null,
  cardActionStates,
  onFollowUp,
  onCardAction,
  citations,
  sources: providedSources,
  role = "teacher",
  studentId,
  onSelectSource,
}: AgentGenUICardsProps) {
  const resolvedCitationSources = useMemo(
    () =>
      providedSources
        ? providedSources
        : citations && citations.length > 0
          ? extractRunSources({
              citations,
              resultCards: cards,
              role,
            })
          : [],
    [cards, citations, providedSources, role],
  );

  const handleSelectSource = useCallback(
    (source: AgentSourcePillItem) => {
      dispatchCitationNavigation({
        source,
        role,
        activeStudentId: studentId,
        onSelectSource,
      });
    },
    [onSelectSource, role, studentId],
  );

  if ((!cards || cards.length === 0) && resolvedCitationSources.length === 0) return null;

  return (
    <CardActionStatesContext value={cardActionStates}>
      <div className="flex flex-col gap-3" aria-live="polite" data-agent-genui-cards="true">
        {cards.map((card, index) => {
          const cardId = resolveNormalizedCardId(card, index, cardScopePrefix);
          const title = card.title || card.name || "助教结构化便签";
          const summary = card.summary || card.description;
          const metrics = normalizeMetrics(card.metrics);
          const items = normalizeItems(card.items);
          const sources = extractSources(card);
          const followUps = card.followUpChips ?? [];
          const actions = card.actions ?? [];

          const RegisteredCard = resolveRegisteredCardComponent(card.uiComponent);
          if (RegisteredCard) {
            return (
              <ErrorBoundary
                key={cardId}
                scope={`agent-card:${card.uiComponent ?? "registered"}`}
                variant="section"
                title="结构化卡片加载失败"
                description="卡片模块加载异常，请点击重试。"
                resetKeys={[cardId, card.uiComponent]}
              >
                <Suspense
                  fallback={
                    <AgentCardLoadingFallback title={title} uiComponent={card.uiComponent} />
                  }
                >
                  <RegisteredCard
                    card={card}
                    cardId={cardId}
                    title={title}
                    summary={summary}
                    metrics={metrics}
                    sources={sources}
                    actions={actions}
                    followUps={followUps}
                    invokingActionId={invokingActionId}
                    cardActionStates={cardActionStates}
                    role={role}
                    onFollowUp={onFollowUp}
                    onCardAction={onCardAction}
                  />
                </Suspense>
              </ErrorBoundary>
            );
          }

        const kind = resolveCardKind(card);

        if (kind === "praise") {
          return (
            <StickyNote
              key={cardId}
              color="yellow"
              seed={`genui-praise-${cardId}`}
              tilt={false}
              className="w-full max-w-none"
              data-genui-card-kind="praise"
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
              <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
                {summary ? <p>{summary}</p> : null}
                <CardMetricsGrid cardId={cardId} metrics={metrics} />
                {items.length > 0 ? (
                  <ul className="space-y-1.5">
                    {items.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">· {item.title}</span>
                        {item.badge ? <Badge variant="secondary" className="tabular-nums">{item.badge}</Badge> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <CardActionsAndFollowUps
                  card={card}
                  cardId={cardId}
                  actions={actions}
                  followUps={followUps}
                  invokingActionId={invokingActionId}
                  cardActionStates={cardActionStates}
                  onCardAction={onCardAction}
                  onFollowUp={onFollowUp}
                />
              </StickyNoteContent>
              {sources.length > 0 ? (
                <StickyNoteFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <span className="text-xs text-ink-muted">来源：{sources.join(" · ")}</span>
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

            {/* 通用降级卡片复用 IndexCard 指标与动作区 */}
            <CardMetricsGrid cardId={cardId} metrics={metrics} />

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
                    {item.badge ? <Badge variant="secondary" className="tabular-nums">{item.badge}</Badge> : null}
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

            <CardActionsAndFollowUps
              card={card}
              cardId={cardId}
              actions={actions}
              followUps={followUps}
              invokingActionId={invokingActionId}
              cardActionStates={cardActionStates}
              onCardAction={onCardAction}
              onFollowUp={onFollowUp}
            />

            <CardSourcesFooter cardId={cardId} sources={sources} />
          </Paper>
        );
      })}
      {resolvedCitationSources.length > 0 ? (
        <AgentSourcesBar
          sources={resolvedCitationSources}
          onSelectSource={handleSelectSource}
        />
      ) : null}
      </div>
    </CardActionStatesContext>
  );
});
