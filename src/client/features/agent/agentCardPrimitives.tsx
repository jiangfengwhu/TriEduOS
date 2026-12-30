import { createContext, useContext } from "react";
import {
  BookOpenCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Sparkles,
} from "lucide-react";
import type {
  AgentResultCard,
  AgentResultCardAction,
  AgentResultCardFollowUpChip,
  AgentResultCardMetric,
  WorkspaceRole,
} from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import {
  buildCardActionKey,
  formatMetricValue,
  type CardActionStatesMap,
} from "./agentCardHelpers";

export const CardActionStatesContext = createContext<CardActionStatesMap | undefined>(undefined);

export interface AgentCardRendererProps {
  card: AgentResultCard;
  cardId: string;
  title: string;
  summary?: string;
  metrics: AgentResultCardMetric[];
  sources: string[];
  actions: AgentResultCardAction[];
  followUps: AgentResultCardFollowUpChip[];
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  role?: WorkspaceRole;
  onFollowUp?: (prompt: string) => void;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
}

export function AgentCardLoadingFallback({
  title,
  uiComponent,
}: {
  title?: string;
  uiComponent?: string;
}) {
  return (
    <div
      className="flex min-h-24 items-center gap-2.5 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-4 py-3 text-xs text-ink-muted"
      data-genui-card-loading={uiComponent || "true"}
      role="status"
      aria-live="polite"
    >
      <Loader2 className="size-4 shrink-0 animate-spin text-ink-you motion-reduce:animate-none" />
      <span className="truncate">
        {title ? `正在按需加载「${title}」卡片...` : "正在按需加载结构化卡片..."}
      </span>
    </div>
  );
}

export function CardActionButton({
  card,
  cardId,
  action,
  invokingActionId,
  cardActionStates,
  onCardAction,
  compact = false,
}: {
  card: AgentResultCard;
  cardId: string;
  action: AgentResultCardAction;
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
  compact?: boolean;
}) {
  const ctxStates = useContext(CardActionStatesContext);
  const resolvedStates = cardActionStates ?? ctxStates;
  const key = buildCardActionKey(cardId, action.id);
  const lockState = resolvedStates?.[key];
  const isInvoking = invokingActionId === key || lockState?.status === "invoking";
  const isCompleted = lockState?.status === "completed";
  const isAwaitingConfirmation = lockState?.status === "awaiting_confirmation";
  const isBusyOther =
    Boolean(invokingActionId) &&
    invokingActionId !== key &&
    action.kind === "invoke_tool" &&
    !isCompleted &&
    !isAwaitingConfirmation;
  const variant =
    isCompleted || isAwaitingConfirmation
      ? "secondary"
      : action.variant === "primary"
        ? "default"
        : action.variant === "danger"
          ? "destructive"
          : "outline";

  const labelText = isInvoking
    ? "执行中..."
    : isCompleted
      ? "已执行"
      : isAwaitingConfirmation
        ? "待确认"
        : action.label;

  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={compact ? "h-7 px-2 text-xs" : undefined}
      disabled={
        Boolean(action.disabled) ||
        isInvoking ||
        isCompleted ||
        isAwaitingConfirmation ||
        isBusyOther
      }
      title={isBusyOther ? "当前有其他操作执行中，请稍候" : undefined}
      data-card-action-id={action.id}
      data-card-action-kind={action.kind}
      data-card-action-key={key}
      data-card-action-state={
        isInvoking
          ? "invoking"
          : isCompleted
            ? "completed"
            : isAwaitingConfirmation
              ? "awaiting_confirmation"
              : isBusyOther
                ? "busy_other"
                : "idle"
      }
      onClick={() => onCardAction?.(card, action, cardId)}
    >
      {isInvoking ? (
        <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
      ) : isCompleted ? (
        <CheckCircle2 className="size-3.5 text-green" />
      ) : isAwaitingConfirmation ? (
        <Clock className="size-3.5 text-marker" />
      ) : (
        <ExternalLink className="size-3.5" />
      )}
      <span>{labelText}</span>
    </Button>
  );
}

export function CardMetricsGrid({
  cardId,
  metrics,
}: {
  cardId: string;
  metrics: AgentResultCardMetric[];
}) {
  if (metrics.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-card-metrics="true">
      {metrics.map((metric, mi) => (
        <IndexCard key={`${cardId}-m-${mi}`} seed={`genui-metric-${cardId}-${mi}`} className="p-0">
          <IndexCardHeader className="px-3 pt-2.5 pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">{metric.label}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="px-3 pb-2.5 font-hand text-xl font-bold tabular-nums text-ink">
            {formatMetricValue(metric)}
          </IndexCardContent>
        </IndexCard>
      ))}
    </div>
  );
}

export function CardActionsAndFollowUps({
  card,
  cardId,
  actions,
  followUps,
  invokingActionId,
  cardActionStates,
  onCardAction,
  onFollowUp,
}: {
  card: AgentResultCard;
  cardId: string;
  actions: AgentResultCardAction[];
  followUps: AgentResultCardFollowUpChip[];
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
  onFollowUp?: (prompt: string) => void;
}) {
  if (actions.length === 0 && followUps.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1" data-card-actions="true">
      {actions.map((action) => (
        <CardActionButton
          key={action.id}
          card={card}
          cardId={cardId}
          action={action}
          invokingActionId={invokingActionId}
          cardActionStates={cardActionStates}
          onCardAction={onCardAction}
        />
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
  );
}

export function CardSourcesFooter({ cardId, sources }: { cardId: string; sources: string[] }) {
  if (sources.length === 0) return null;
  return (
    <IndexCardFooter className="flex flex-wrap items-center gap-1.5 border-t border-line-soft px-0 pt-2 pb-0 text-xs text-ink-muted">
      <BookOpenCheck className="size-3.5 shrink-0" />
      <span>引用来源：</span>
      {sources.map((src, si) => (
        <Badge key={`${cardId}-src-${si}`} variant="outline" className="text-xs font-normal">
          {src}
        </Badge>
      ))}
    </IndexCardFooter>
  );
}
