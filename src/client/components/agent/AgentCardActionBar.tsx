import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquarePlus,
  Play,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  AgentResultCard,
  AgentResultCardAction,
  AgentResultCardFollowUpChip,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";

export interface CardActionFeedback {
  ok: boolean;
  status?: "completed" | "awaiting_confirmation" | "failed";
  pendingActionId?: string;
  message?: string;
}

export type CardActionHandler = (
  action: AgentResultCardAction,
  card?: AgentResultCard,
) => Promise<CardActionFeedback | void> | CardActionFeedback | void;

/**
 * 统一解析追问标签键名，确保点击态记录与渲染层加载态匹配完全一致。
 */
export function resolveChipKey(chip: AgentResultCardFollowUpChip, idx: number): string {
  const id = typeof chip.id === "string" ? chip.id.trim() : "";
  return id || `chip-${idx}`;
}

type ActionBarStatusTone = "pending" | "awaiting" | "success" | "error";

interface ActionBarLiveStatus {
  text: string;
  tone: ActionBarStatusTone;
}

interface AgentCardActionBarProps {
  card: AgentResultCard;
  actions?: AgentResultCardAction[];
  followUpChips?: AgentResultCardFollowUpChip[];
  onAction?: CardActionHandler;
  onFollowUp?: (prompt: string) => Promise<void> | void;
  compact?: boolean;
}

function getActionButtonClasses(action: AgentResultCardAction): string {
  const variant = action.variant;
  if (variant === "danger" || action.kind === "cancel") {
    return "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] hover:opacity-90";
  }
  if (variant === "primary" || action.kind === "confirm") {
    return "border border-transparent bg-[var(--role-primary)] text-[var(--role-primary-ink)] hover:opacity-90";
  }
  return "border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]";
}

function getLiveStatusClasses(tone: ActionBarStatusTone): string {
  switch (tone) {
    case "success":
      return "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
    case "awaiting":
      return "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
    case "error":
      return "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]";
    case "pending":
    default:
      return "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]";
  }
}

function renderStatusIcon(tone: ActionBarStatusTone) {
  switch (tone) {
    case "success":
      return <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "awaiting":
      return <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "error":
      return <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "pending":
    default:
      return (
        <Loader2
          className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      );
  }
}

function renderActionIcon(kind: string, loading: boolean) {
  if (loading) {
    return (
      <Loader2
        className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
    );
  }
  switch (kind) {
    case "confirm":
      return <Check className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "cancel":
      return <X className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "navigate":
      return <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "invoke_tool":
      return <Play className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "prefill_form":
      return <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "prompt":
    default:
      return <MessageSquarePlus className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
}

export function AgentCardActionBar({
  card,
  actions,
  followUpChips,
  onAction,
  onFollowUp,
  compact = false,
}: AgentCardActionBarProps) {
  const { t } = useI18n();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<ActionBarLiveStatus | null>(null);

  const resolvedActions = Array.isArray(actions) ? actions : (card.actions ?? []);
  const resolvedChips = Array.isArray(followUpChips)
    ? followUpChips
    : (card.followUpChips ?? []);

  // 成功或待确认提示自动淡出清除，错误提示保持可见直到用户关闭或重试
  useEffect(() => {
    if (!liveStatus || (liveStatus.tone !== "success" && liveStatus.tone !== "awaiting")) {
      return;
    }
    const timer = setTimeout(() => {
      setLiveStatus((curr) => (curr === liveStatus ? null : curr));
    }, 5000);
    return () => clearTimeout(timer);
  }, [liveStatus]);

  const handleActionClick = useCallback(
    async (action: AgentResultCardAction) => {
      if (action.disabled || busyKey !== null) return;
      const key = `action:${action.id}`;
      setBusyKey(key);
      setLiveStatus({
        text: t.agent.cardActionRunning.replace("{label}", action.label),
        tone: "pending",
      });
      try {
        if (onAction) {
          const res = await onAction(action, card);
          if (res && typeof res === "object" && "ok" in res) {
            if (!res.ok || res.status === "failed") {
              setLiveStatus({
                text: t.agent.cardActionFailed.replace("{label}", res.message || action.label),
                tone: "error",
              });
            } else if (res.status === "awaiting_confirmation") {
              setLiveStatus({
                text:
                  res.message ||
                  t.agent.cardActionAwaiting.replace("{label}", action.label),
                tone: "awaiting",
              });
            } else {
              setLiveStatus({
                text: t.agent.cardActionTriggered.replace("{label}", res.message || action.label),
                tone: "success",
              });
            }
          } else {
            setLiveStatus({
              text: t.agent.cardActionTriggered.replace("{label}", action.label),
              tone: "success",
            });
          }
        } else if (action.kind === "prompt" && onFollowUp) {
          const prompt =
            typeof action.payload?.prompt === "string" && action.payload.prompt.trim()
              ? action.payload.prompt.trim()
              : action.label;
          await onFollowUp(prompt);
          setLiveStatus({
            text: t.agent.cardActionFollowUpSent.replace("{label}", action.label),
            tone: "success",
          });
        }
      } catch {
        setLiveStatus({
          text: t.agent.cardActionFailed.replace("{label}", action.label),
          tone: "error",
        });
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, card, onAction, onFollowUp, t.agent],
  );

  const handleChipClick = useCallback(
    async (chip: AgentResultCardFollowUpChip, idx: number) => {
      if (busyKey !== null || !chip.prompt?.trim()) return;
      const chipKey = resolveChipKey(chip, idx);
      const key = `chip:${chipKey}`;
      setBusyKey(key);
      setLiveStatus({
        text: t.agent.cardActionFollowUpSending.replace("{label}", chip.label),
        tone: "pending",
      });
      try {
        if (onFollowUp) {
          await onFollowUp(chip.prompt.trim());
        } else if (onAction) {
          await onAction(
            {
              id: chip.id || `followup-${idx}`,
              label: chip.label,
              kind: "prompt",
              payload: { prompt: chip.prompt.trim() },
            },
            card,
          );
        }
        setLiveStatus({
          text: t.agent.cardActionFollowUpSent.replace("{label}", chip.label),
          tone: "success",
        });
      } catch {
        setLiveStatus({
          text: t.agent.cardActionFollowUpFailed.replace("{label}", chip.label),
          tone: "error",
        });
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, card, onAction, onFollowUp, t.agent],
  );

  if (resolvedActions.length === 0 && resolvedChips.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="agent-card-action-bar"
      className={compact ? "mt-2 space-y-1.5" : "mt-2.5 space-y-2 border-t border-[var(--surface-border)] pt-2"}
    >
      {resolvedActions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {resolvedActions.map((action) => {
            const isLoading = busyKey === `action:${action.id}`;
            const isDisabled = Boolean(action.disabled) || busyKey !== null;
            return (
              <button
                key={action.id}
                type="button"
                data-testid={`agent-card-action-${action.id}`}
                data-action-kind={action.kind}
                disabled={isDisabled}
                onClick={() => void handleActionClick(action)}
                className={`inline-flex max-w-full items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-55 ${getActionButtonClasses(action)}`}
              >
                {renderActionIcon(action.kind, isLoading)}
                <span className="truncate">{action.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {resolvedChips.length > 0 && (
        <div data-testid="agent-card-followup-chips" className="flex flex-wrap items-center gap-1.5">
          {resolvedChips.map((chip, idx) => {
            const chipKey = resolveChipKey(chip, idx);
            const isLoading = busyKey === `chip:${chipKey}`;
            return (
              <button
                key={chipKey}
                type="button"
                data-testid={`agent-card-chip-${chipKey}`}
                disabled={busyKey !== null}
                onClick={() => void handleChipClick(chip, idx)}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)] transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isLoading ? (
                  <Loader2
                    className="h-2.5 w-2.5 shrink-0 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Sparkles className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{chip.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {liveStatus ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="agent-card-live-status"
          data-status-tone={liveStatus.tone}
          className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[10px] font-medium transition-opacity ${getLiveStatusClasses(liveStatus.tone)}`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {renderStatusIcon(liveStatus.tone)}
            <span className="break-words">{liveStatus.text}</span>
          </span>
          {liveStatus.tone !== "pending" && (
            <button
              type="button"
              aria-label={t.agent.cardActionDismissStatus}
              onClick={() => setLiveStatus(null)}
              className="shrink-0 rounded p-0.5 opacity-75 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <span className="sr-only" role="status" aria-live="polite" data-testid="agent-card-live-status" />
      )}
    </div>
  );
}
