import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Bot,
  CalendarClock,
  Check,
  Copy,
  Crosshair,
  FileText,
  History,
  ListTodo,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  StopCircle,
  User,
  WifiOff,
  X,
} from "lucide-react";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type {
  AgentAuditLogItem,
  AgentContextPayload,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunItem,
  AgentRunStepItem,
  CourseItem,
  StudentAssignmentDetail,
  UserRole,
  WorkspaceRole,
} from "../../../shared/types";
import {
  useGlobalAgentActions,
  useGlobalAgentDraft,
  useGlobalAgentShell,
  useGlobalAgentStream,
  type AgentConnectionState,
  type CardActionExecutionResult,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { resolveEffectiveFeatureRole, useFeatureFlags } from "../../lib/featureFlags";
import {
  buildContextActionChips,
  buildDynamicQuickPrompts,
  type AgentContextActionChip,
} from "../../lib/agent-prompts";
import { getEntityKey, isRunActiveStatus } from "../../lib/agent-store";
import {
  formatAuditDecision,
  formatAuditOutcomeStatus,
  formatAuditRiskLevel,
  formatAuditToolLabel,
} from "../../lib/agent-audit-labels";
import { listAgentAuditLogsApi } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import {
  applyMentionSelection,
  applySlashSelection,
  detectComposerTrigger,
  getSlashCommandsForRole,
  mapSearchItemToAgentEntity,
  MENTION_SEARCH_DEBOUNCE_MS,
  type SlashCommandItem,
} from "../../lib/composer-commands";
import { toAttachmentPayloads, type ChatImageAttachment } from "../../lib/chat-attachments";
import { handleFocusTrapTabKey, safeScrollIntoView, useFocusTrap } from "../../lib/motion";
import {
  searchGlobalEntities,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "../../lib/search-api";
import { isAbortError } from "../../lib/useAsyncResource";
import { ChatComposer } from "../chat/ChatComposer";
import { ThinkingBubble } from "../chat/ThinkingBubble";
import { getPreferredScrollBehavior, useChatScroll } from "../chat/useChatScroll";
import { EmptyState } from "../ui/EmptyState";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { MessageImageAttachments } from "../ui/MessageImageAttachments";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import {
  AgentManualEntityPicker,
  AgentMentionPopover,
  AgentSlashCommandPopover,
  getMentionOptionId,
  getSlashOptionId,
} from "./AgentComposerPopovers";
import { AgentContextCapsule } from "./AgentContextCapsule";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentHitlActionCard } from "./AgentHitlActionCard";
import { AgentResultCardView } from "./AgentResultCardView";
import { AgentWorkflowsPanel } from "./AgentWorkflowsPanel";
import {
  extractRunReasoning,
  extractRunSources,
  extractRunToolCalls,
  filterResidualTraceSteps,
} from "./agentRunSteps";
import { AgentReasoningBlock } from "./elements/AgentReasoningBlock";
import { AgentSourcesBar } from "./elements/AgentSourcesBar";
import { AgentToolCallCard } from "./elements/AgentToolCallCard";

const LazySocraticTutorPanel = lazy(() =>
  import("../student/SocraticTutorPanel").then((m) => ({ default: m.SocraticTutorPanel })),
);

// 全局 AI 伴读抽屉层级需严格高于全屏 PDF 研读弹窗（z-[50]），避免在 PDF 研读工作台中唤起 AI 时被遮挡
export const GLOBAL_AGENT_BACKDROP_Z_INDEX_CLASS = "z-[60]";
export const GLOBAL_AGENT_DRAWER_Z_INDEX_CLASS = "z-[65]";

const EMPTY_STEPS: AgentRunStepItem[] = [];
const EMPTY_ACTIONS: AgentPendingActionItem[] = [];

type AgentDrawerSubView = "chat" | "tasks" | "audit" | "workflows";

function isRetryableRunStatus(status: AgentRunItem["status"]): boolean {
  return status === "failed" || status === "timed_out" || status === "cancelled";
}

function getRunStatusToneClass(status: AgentRunItem["status"]): string {
  switch (status) {
    case "running":
    case "queued":
      return "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]";
    case "awaiting_confirmation":
      return "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
    case "completed":
      return "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
    case "failed":
    case "timed_out":
      return "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]";
    default:
      return "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]";
  }
}

export interface AgentRunRowProps {
  run: AgentRunItem;
  steps: AgentRunStepItem[];
  actions: AgentPendingActionItem[];
  streamingDraft: string;
  connState: AgentConnectionState;
  agentContext?: AgentContextPayload | null;
  role: WorkspaceRole;
  accent: "emerald" | "indigo" | "amber";
  isFocused: boolean;
  focusedActionId: string | null;
  retrying?: boolean;
  onConfirmAction: (actionId: string, editedParams?: Record<string, unknown>) => Promise<boolean>;
  onCancelAction: (actionId: string, reason?: string) => Promise<boolean>;
  onExpiredAction?: (actionId: string) => void;
  onReinitiateAction?: (payload: {
    action: AgentPendingActionItem;
    editedParams: Record<string, unknown>;
  }) => Promise<boolean>;
  onOpenInWorkspace: (payload: {
    action: { id: string; toolName: string };
    target: { tab: string; formKey: string; labelZh: string; labelEn: string };
    draftValues: Record<string, unknown>;
  }) => Promise<boolean | CardActionExecutionResult>;
  onExecuteCardAction: (
    action: AgentResultCardAction,
    card?: AgentResultCard,
  ) => Promise<CardActionExecutionResult>;
  onFollowUp: (prompt: string) => void;
  onReconnectRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun?: (runId: string) => void;
}

export const AgentRunRow = memo(function AgentRunRow({
  run,
  steps,
  actions,
  streamingDraft,
  connState,
  agentContext,
  role,
  accent,
  isFocused,
  focusedActionId,
  retrying = false,
  onConfirmAction,
  onCancelAction,
  onExpiredAction,
  onReinitiateAction,
  onOpenInWorkspace,
  onExecuteCardAction,
  onFollowUp,
  onReconnectRun,
  onCancelRun,
  onRetryRun,
}: AgentRunRowProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const [copied, setCopied] = useState(false);
  const isActive = isRunActiveStatus(run.status);
  const canRetry = isRetryableRunStatus(run.status);

  const reasoningText = useMemo(() => extractRunReasoning(steps), [steps]);
  const toolCalls = useMemo(() => extractRunToolCalls(steps), [steps]);
  const residualTraceSteps = useMemo(() => filterResidualTraceSteps(steps), [steps]);
  const sources = useMemo(
    () => extractRunSources(run, agentContext),
    [run, agentContext],
  );

  function handleCopyReply() {
    const text = run.finalOutput?.trim();
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div
      id={`agent-run-${run.id}`}
      data-testid={`agent-run-${run.id}`}
      className={`space-y-3 rounded-2xl transition ${
        isFocused ? "ring-2 ring-[var(--role-primary)]/40 ring-offset-2" : ""
      }`}
    >
      {/* User Prompt Bubble */}
      <div className="flex justify-end gap-2.5">
        <div className="max-w-[85%] rounded-2xl border border-[var(--role-primary-hover)] bg-[var(--role-primary)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--role-primary-ink)] sm:text-sm">
          <MessageImageAttachments attachments={run.attachments} inverted isEn={isEn} />
          <RichContentRenderer content={run.inputMessage} inverted />
        </div>
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
          <User className="h-3.5 w-3.5" />
        </div>
      </div>

      {/* Assistant Reasoning + Tool Cards + Execution Trace + Result Cards + HITL Cards + Reply */}
      <div className="flex justify-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
          <Bot className="h-3.5 w-3.5" />
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          {/* Vercel AI Elements: Collapsible Reasoning Block */}
          {(reasoningText || (isActive && steps.some((s) => s.stepType === "plan"))) && (
            <AgentReasoningBlock content={reasoningText} isStreaming={isActive && !run.finalOutput} />
          )}

          {/* Vercel AI Elements: Structured Tool Call Cards */}
          {toolCalls.length > 0 && (
            <div className="space-y-1.5">
              {toolCalls.map((tc) => (
                <AgentToolCallCard key={tc.id} toolCall={tc} />
              ))}
            </div>
          )}

          {/* Multi-step execution trace (only rendered for residual steps like error / confirmation_required) */}
          {residualTraceSteps.length > 0 && (
            <AgentExecutionTrace
              status={run.status}
              steps={residualTraceSteps}
              excludeCoveredSteps
            />
          )}

          {/* Pending / Resolved HITL Action Cards */}
          {actions.map((action) => (
            <AgentHitlActionCard
              key={action.id}
              action={action}
              role={role}
              highlighted={focusedActionId === action.id}
              onConfirm={onConfirmAction}
              onCancel={onCancelAction}
              onExpired={onExpiredAction}
              onReinitiate={onReinitiateAction}
              onOpenInWorkspace={onOpenInWorkspace}
            />
          ))}

          {/* Explicit Fallback Transparency Banner */}
          {run.usedFallback && (
            <div
              data-testid={`agent-fallback-banner-${run.id}`}
              role="status"
              className="flex items-start gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{t.agent.fallbackBannerTitle}</p>
                <p className="mt-0.5 leading-relaxed opacity-90">
                  {run.fallbackReason || t.agent.fallbackBannerDefaultReason}
                </p>
              </div>
            </div>
          )}

          {/* Structured Result Cards (defensively exclude legacy confirmation cards rendered via HitlConfirmationCard) */}
          {(() => {
            const displayCards = (run.resultCards ?? []).filter(
              (c) => c.cardType !== "confirmation" && c.type !== "confirmation",
            );
            return displayCards.length > 0 ? (
              <AgentResultCardView
                cards={displayCards}
                onAction={onExecuteCardAction}
                onFollowUp={onFollowUp}
              />
            ) : null;
          })()}

          {/* Final Assistant Output or Live Streaming Draft */}
          {run.finalOutput ? (
            <div className="space-y-2">
              <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ink-primary)] sm:text-sm">
                <RichContentRenderer content={run.finalOutput} />
              </div>

              {/* Vercel AI Elements: Sources / Grounding Pills */}
              {sources.length > 0 && <AgentSourcesBar sources={sources} />}

              {/* Matte Reply Actions (Copy / Regenerate) */}
              <div className="flex items-center gap-1.5 px-0.5">
                <button
                  type="button"
                  onClick={handleCopyReply}
                  className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-xs font-medium text-[var(--ink-muted)] transition hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-[var(--tone-success-ink)]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copied ? t.agent.copiedNotice : t.agent.copyReplyBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onFollowUp(run.inputMessage)}
                  className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-xs font-medium text-[var(--ink-muted)] transition hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{t.agent.retryRunBtn}</span>
                </button>
              </div>
            </div>
          ) : isActive && streamingDraft ? (
            <div
              data-testid={`agent-streaming-draft-${run.id}`}
              className="rounded-2xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ink-primary)] sm:text-sm"
            >
              <p className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-[var(--role-primary)]">
                <Loader2
                  className="h-2.5 w-2.5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t.agent.streamingLabel}</span>
              </p>
              <RichContentRenderer content={streamingDraft} />
            </div>
          ) : isActive ? (
            <ThinkingBubble label={t.ai.thinkingLabel} accent={accent} />
          ) : run.errorMessage ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
            >
              {run.errorMessage}
            </div>
          ) : null}

          {/* SSE Reconnecting / Disconnected Recovery Banner */}
          {isActive &&
            (connState === "reconnecting" || connState === "disconnected") && (
              <div
                role={connState === "disconnected" ? "alert" : "status"}
                data-testid={`agent-conn-banner-${run.id}`}
                data-conn-state={connState}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                  connState === "disconnected"
                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {connState === "disconnected" ? (
                    <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Loader2
                      className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {connState === "disconnected"
                      ? t.agent.disconnectedBanner
                      : t.agent.reconnectingBanner}
                  </span>
                </span>
                {connState === "disconnected" && (
                  <button
                    type="button"
                    data-testid={`agent-reconnect-btn-${run.id}`}
                    onClick={() => onReconnectRun(run.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:bg-[var(--surface-hover)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{t.agent.reconnectBtn}</span>
                  </button>
                )}
              </div>
            )}

          {isActive ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onCancelRun(run.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <StopCircle className="h-3 w-3 text-[var(--tone-danger-ink)]" />
                <span>{t.agent.cancelRunBtn}</span>
              </button>
            </div>
          ) : canRetry && onRetryRun ? (
            <div className="flex justify-end">
              <button
                type="button"
                data-testid={`agent-retry-run-btn-${run.id}`}
                disabled={retrying}
                onClick={() => onRetryRun(run.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {retrying ? (
                  <Loader2
                    className="h-3 w-3 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{retrying ? t.agent.retryingRunBtn : t.agent.retryFailedRunBtn}</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});

interface AgentDrawerComposerProps {
  placeholder: string;
  accent: "emerald" | "indigo" | "amber";
  sending: boolean;
  latestActiveRunId: string | null;
  userRole: UserRole;
  studentId?: string;
  attachedEntityKeys: ReadonlySet<string>;
  onSubmitted: () => void;
}

const AgentDrawerComposer = memo(function AgentDrawerComposer({
  placeholder,
  accent,
  sending,
  latestActiveRunId,
  userRole,
  studentId,
  attachedEntityKeys,
  onSubmitted,
}: AgentDrawerComposerProps) {
  const { locale, t } = useI18n();
  const isEn = locale === "en";
  const draftInput = useGlobalAgentDraft();
  const { draftAttachments: imageAttachments } = useGlobalAgentStream();
  const { setDraftInput, setDraftAttachments, sendMessage, cancelRun, attachContextEntity } =
    useGlobalAgentActions();

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [caretPos, setCaretPos] = useState(0);
  const [isComposing, setIsComposing] = useState(false);
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  // `@` 跨实体检索状态
  const [mentionGroups, setMentionGroups] = useState<GlobalSearchGroup[]>([]);
  const [mentionFlatItems, setMentionFlatItems] = useState<GlobalSearchItem[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionError, setMentionError] = useState<string | null>(null);
  const mentionSeqRef = useRef(0);

  const rawTrigger = useMemo(
    () => detectComposerTrigger(draftInput, caretPos, isComposing),
    [draftInput, caretPos, isComposing],
  );

  const triggerSig = rawTrigger
    ? `${rawTrigger.kind}:${rawTrigger.start}:${rawTrigger.query}`
    : null;

  const activeTrigger = triggerSig && triggerSig !== dismissedSig ? rawTrigger : null;

  const slashCommands = useMemo(() => {
    if (activeTrigger?.kind !== "slash") return [];
    return getSlashCommandsForRole(userRole, locale, activeTrigger.query);
  }, [activeTrigger, userRole, locale]);

  // 触发词变化时重置键盘高亮游标
  useEffect(() => {
    setActiveIndex(0);
  }, [triggerSig]);

  // 当 `@` 触发激活时，防抖调用后端 GET /api/search（带 AbortController 与序号防竞态）
  useEffect(() => {
    if (activeTrigger?.kind !== "mention") {
      setMentionGroups([]);
      setMentionFlatItems([]);
      setMentionLoading(false);
      setMentionError(null);
      return;
    }

    const trimmed = activeTrigger.query.trim();
    if (!trimmed) {
      setMentionGroups([]);
      setMentionFlatItems([]);
      setMentionLoading(false);
      setMentionError(null);
      return;
    }

    const controller = new AbortController();
    const mySeq = ++mentionSeqRef.current;
    setMentionLoading(true);
    setMentionError(null);

    const timer = window.setTimeout(() => {
      void searchGlobalEntities(trimmed, {
        limit: 5,
        signal: controller.signal,
        ...(studentId ? { studentId } : {}),
      })
        .then((res) => {
          if (mentionSeqRef.current !== mySeq || controller.signal.aborted) return;
          setMentionGroups(res.groups ?? []);
          setMentionFlatItems(res.items ?? []);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (isAbortError(err) || mentionSeqRef.current !== mySeq) return;
          setMentionGroups([]);
          setMentionFlatItems([]);
          setMentionError(
            isEn ? "Failed to search entities. Please retry." : "实体检索失败，请稍后重试。",
          );
        })
        .finally(() => {
          if (mentionSeqRef.current === mySeq && !controller.signal.aborted) {
            setMentionLoading(false);
          }
        });
    }, MENTION_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeTrigger?.kind, activeTrigger?.query, isEn, studentId]);

  const restoreCaretAfterUpdate = useCallback((nextCaret: number) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
      setCaretPos(nextCaret);
    });
  }, []);

  const handleSelectMention = useCallback(
    (item: GlobalSearchItem) => {
      if (!activeTrigger || activeTrigger.kind !== "mention") return;
      attachContextEntity(mapSearchItemToAgentEntity(item, locale));
      const { nextValue, nextCaret } = applyMentionSelection(draftInput, activeTrigger);
      setDraftInput(nextValue);
      setDismissedSig(null);
      setActiveIndex(0);
      restoreCaretAfterUpdate(nextCaret);
    },
    [activeTrigger, attachContextEntity, draftInput, locale, restoreCaretAfterUpdate, setDraftInput],
  );

  const handleSelectSlash = useCallback(
    (cmd: SlashCommandItem) => {
      if (!activeTrigger || activeTrigger.kind !== "slash") return;
      const { nextValue, nextCaret } = applySlashSelection(draftInput, activeTrigger, cmd, locale);
      setDraftInput(nextValue);
      setDismissedSig(null);
      setActiveIndex(0);
      restoreCaretAfterUpdate(nextCaret);
    },
    [activeTrigger, draftInput, locale, restoreCaretAfterUpdate, setDraftInput],
  );

  const handleClosePopover = useCallback(() => {
    if (triggerSig) {
      setDismissedSig(triggerSig);
    }
  }, [triggerSig]);

  const handleKeyDownIntercept = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>, meta: { isComposing: boolean }): boolean => {
      if (meta.isComposing || !activeTrigger) return false;

      if (e.key === "Escape") {
        e.preventDefault();
        handleClosePopover();
        return true;
      }

      if (activeTrigger.kind === "mention") {
        if (mentionFlatItems.length === 0) return false;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIndex((prev) => (prev + 1) % mentionFlatItems.length);
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIndex((prev) => (prev - 1 + mentionFlatItems.length) % mentionFlatItems.length);
          return true;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          const target = mentionFlatItems[activeIndex];
          if (target) handleSelectMention(target);
          return true;
        }
        return false;
      }

      if (activeTrigger.kind === "slash") {
        if (slashCommands.length === 0) return false;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIndex((prev) => (prev + 1) % slashCommands.length);
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIndex((prev) => (prev - 1 + slashCommands.length) % slashCommands.length);
          return true;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          const target = slashCommands[activeIndex];
          if (target) handleSelectSlash(target);
          return true;
        }
      }

      return false;
    },
    [
      activeIndex,
      activeTrigger,
      handleClosePopover,
      handleSelectMention,
      handleSelectSlash,
      mentionFlatItems,
      slashCommands,
    ],
  );

  const handleSelectionOrValueChange = useCallback(
    (_nextValue: string, selectionStart: number, meta: { isComposing: boolean }) => {
      setIsComposing(meta.isComposing);
      setCaretPos(selectionStart);
    },
    [],
  );

  const handleAddAttachments = useCallback(
    (items: ChatImageAttachment[]) => {
      setDraftAttachments((prev) => [...prev, ...items]);
    },
    [setDraftAttachments],
  );

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      setDraftAttachments((prev) => prev.filter((item) => item.id !== id));
    },
    [setDraftAttachments],
  );

  const handleSubmit = useCallback(() => {
    const currentAttachments = imageAttachments;
    const payload =
      currentAttachments.length > 0
        ? {
            attachments: toAttachmentPayloads(currentAttachments),
          }
        : undefined;
    void sendMessage(undefined, payload).then((ok) => {
      if (ok) {
        onSubmitted();
      }
    });
  }, [imageAttachments, onSubmitted, sendMessage]);

  const handleStop = useMemo(
    () => (latestActiveRunId ? () => void cancelRun(latestActiveRunId) : undefined),
    [cancelRun, latestActiveRunId],
  );

  const composerPopupId = useId();
  const activeListboxId = activeTrigger
    ? `${composerPopupId}-${activeTrigger.kind}-listbox`
    : undefined;
  const activeOptionId = useMemo(() => {
    if (!activeTrigger || !activeListboxId) return undefined;
    if (activeTrigger.kind === "mention") {
      const item = mentionFlatItems[activeIndex];
      return item ? getMentionOptionId(activeListboxId, item) : undefined;
    }
    const cmd = slashCommands[activeIndex];
    return cmd ? getSlashOptionId(activeListboxId, cmd) : undefined;
  }, [activeIndex, activeListboxId, activeTrigger, mentionFlatItems, slashCommands]);

  const popupSlot = activeTrigger ? (
    activeTrigger.kind === "mention" ? (
      <AgentMentionPopover
        query={activeTrigger.query}
        groups={mentionGroups}
        flatItems={mentionFlatItems}
        activeIndex={activeIndex}
        loading={mentionLoading}
        error={mentionError}
        attachedEntityKeys={attachedEntityKeys}
        locale={locale}
        listboxId={activeListboxId}
        optionIdPrefix={activeListboxId}
        onSelect={handleSelectMention}
        onHighlight={setActiveIndex}
        onClose={handleClosePopover}
      />
    ) : (
      <AgentSlashCommandPopover
        query={activeTrigger.query}
        commands={slashCommands}
        activeIndex={activeIndex}
        locale={locale}
        listboxId={activeListboxId}
        optionIdPrefix={activeListboxId}
        onSelect={handleSelectSlash}
        onHighlight={setActiveIndex}
        onClose={handleClosePopover}
      />
    )
  ) : null;

  const enhancedHint = isEn
    ? `${t.ai.composerHint} · Type @ to reference entities, / for commands`
    : `${t.ai.composerHint} · 输入 @ 引用跨页实体，输入 / 唤起快捷指令`;

  return (
    <ChatComposer
      value={draftInput}
      onChange={setDraftInput}
      onSubmit={handleSubmit}
      onStop={handleStop}
      placeholder={placeholder}
      sendLabel={t.ai.send}
      sendingLabel={t.ai.sending}
      stopLabel={t.agent.cancelRunBtn}
      hintText={enhancedHint}
      sending={sending || Boolean(latestActiveRunId)}
      accent={accent}
      textareaRef={textareaRef}
      popupSlot={popupSlot}
      ariaExpanded={Boolean(activeTrigger)}
      ariaControls={activeListboxId}
      ariaActiveDescendant={activeOptionId}
      onKeyDownIntercept={handleKeyDownIntercept}
      onSelectionOrValueChange={handleSelectionOrValueChange}
      onCompositionStateChange={setIsComposing}
      enableImageUpload
      attachments={imageAttachments}
      onAddAttachments={handleAddAttachments}
      onRemoveAttachment={handleRemoveAttachment}
      locale={locale}
    />
  );
});

interface GlobalAgentDrawerProps {
  triggerRef?: RefObject<HTMLButtonElement | null>;
  studentCourses?: CourseItem[];
  studentAssignments?: StudentAssignmentDetail[];
}

interface GlobalAgentDrawerContentProps {
  studentCourses: CourseItem[];
  studentAssignments: StudentAssignmentDetail[];
}

export function GlobalAgentDrawer({
  triggerRef,
  studentCourses = [],
  studentAssignments = [],
}: GlobalAgentDrawerProps) {
  const { drawerOpen } = useGlobalAgentShell();
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (drawerOpen) {
      wasOpenRef.current = true;
      return;
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef?.current?.focus();
    }
  }, [drawerOpen, triggerRef]);

  if (!drawerOpen) return null;

  return (
    <GlobalAgentDrawerContent
      studentCourses={studentCourses}
      studentAssignments={studentAssignments}
    />
  );
}

function GlobalAgentDrawerContent({
  studentCourses,
  studentAssignments,
}: GlobalAgentDrawerContentProps) {
  const { locale, t } = useI18n();
  const {
    role,
    userRole,
    selectedChildId,
    drawerMode,
    runningCount,
    pendingActionCount,
    sharedTutorSessionId,
    socraticLaunchContext,
  } = useGlobalAgentShell();
  const featureFlags = useFeatureFlags(resolveEffectiveFeatureRole(role, userRole));
  const {
    sessions,
    activeSessionId,
    runs,
    backgroundRuns,
    loadingBackgroundRuns,
    retryingRunIds,
    searchingSessions,
    stepsByRunId,
    streamingDraftByRunId,
    connectionStateByRunId,
    pendingActions,
    sending,
    loadingSession,
    error,
    errorCode,
    errorRequestId,
    restoredNotice,
    workspaceActionNotice,
    focusedRunId,
    focusedActionId,
    agentContext,
    allContextEntities,
    detachedContextKeys,
    focusedEntityKey,
    aiSettings,
  } = useGlobalAgentStream();
  const {
    setDrawerMode,
    closeDrawer,
    sendMessage,
    cancelRun,
    retryRun,
    refreshBackgroundRuns,
    jumpToRun,
    reconnectRun,
    selectSession,
    renameSession,
    searchSessions,
    archiveSession,
    startNewSession,
    openAISettings,
    confirmAction,
    cancelAction,
    syncActionExpiry,
    reinitiateExpiredAction,
    executeCardAction,
    dispatchWorkspaceAction,
    clearRestoredNotice,
    clearWorkspaceActionNotice,
    clearError,
    attachContextEntity,
    detachContextKey,
    restoreAllContext,
    setFocusedEntityKey,
    setSharedTutorSessionId,
    consumeSocraticLaunchContext,
    expandToFocusMode,
  } = useGlobalAgentActions();

  const [showSessionsMenu, setShowSessionsMenu] = useState(false);
  const [entityPickerOpen, setEntityPickerOpen] = useState(false);
  const [agentSubView, setAgentSubView] = useState<AgentDrawerSubView>("chat");
  const [sessionSearchInput, setSessionSearchInput] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AgentAuditLogItem[]>([]);
  const [loadingAuditLogs, setLoadingAuditLogs] = useState(false);
  const [auditFilterCurrentRun, setAuditFilterCurrentRun] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 1024 : false,
  );
  const [workspaceSize, setWorkspaceSize] = useState<"compact" | "expanded">(() => {
    if (typeof window === "undefined") return "compact";
    try {
      return window.localStorage.getItem("trieduos.agent.workspaceSize") === "expanded"
        ? "expanded"
        : "compact";
    } catch {
      return "compact";
    }
  });
  const toggleWorkspaceSize = useCallback(() => {
    setWorkspaceSize((prev) => {
      const next = prev === "compact" ? "expanded" : "compact";
      try {
        window.localStorage.setItem("trieduos.agent.workspaceSize", next);
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);
  const drawerRef = useRef<HTMLElement | null>(null);
  const chipToolbarRef = useRef<HTMLDivElement | null>(null);
  const desktopSubViewTabRefs = useRef<Record<AgentDrawerSubView, HTMLButtonElement | null>>({
    chat: null,
    tasks: null,
    audit: null,
    workflows: null,
  });
  const mobileSubViewTabRefs = useRef<Record<AgentDrawerSubView, HTMLButtonElement | null>>({
    chat: null,
    tasks: null,
    audit: null,
    workflows: null,
  });
  const studentModeTabRefs = useRef<Record<"agent" | "socratic", HTMLButtonElement | null>>({
    agent: null,
    socratic: null,
  });
  const closeDrawerRef = useRef(closeDrawer);
  closeDrawerRef.current = closeDrawer;
  const lastMilestoneSigRef = useRef("");
  const lastAnnouncedAtRef = useRef(0);

  const isEn = locale === "en";
  const isStudent = role === "student";
  const isParent = role === "parent";
  const accent: "emerald" | "indigo" | "amber" = isStudent
    ? "emerald"
    : isParent
      ? "amber"
      : "indigo";

  const attachedEntityKeys = useMemo(
    () => new Set((agentContext.entities ?? []).map((ent) => getEntityKey(ent))),
    [agentContext.entities],
  );

  const latestActiveRun = useMemo(
    () => [...runs].reverse().find((r) => isRunActiveStatus(r.status)) ?? null,
    [runs],
  );

  const canManageWorkflows = role === "teacher" || role === "parent" || userRole === "admin";
  const visibleSubViews = useMemo<AgentDrawerSubView[]>(() => {
    const views: AgentDrawerSubView[] = ["chat"];
    if (featureFlags.showAgentTasksAudit) {
      views.push("tasks", "audit");
    }
    if (canManageWorkflows) {
      views.push("workflows");
    }
    return views;
  }, [featureFlags.showAgentTasksAudit, canManageWorkflows]);

  const handleSubViewTabKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>, variant: "desktop" | "mobile") => {
      const currentIdx = visibleSubViews.indexOf(agentSubView);
      let nextIdx = -1;
      if (e.key === "ArrowRight") {
        nextIdx = (currentIdx + 1) % visibleSubViews.length;
      } else if (e.key === "ArrowLeft") {
        nextIdx = (currentIdx - 1 + visibleSubViews.length) % visibleSubViews.length;
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = visibleSubViews.length - 1;
      }
      if (nextIdx < 0) return;
      e.preventDefault();
      const nextView = visibleSubViews[nextIdx];
      setAgentSubView(nextView);
      const refMap = variant === "desktop" ? desktopSubViewTabRefs.current : mobileSubViewTabRefs.current;
      refMap[nextView]?.focus();
    },
    [agentSubView, visibleSubViews],
  );

  const latestResultCards = useMemo(() => {
    for (let i = runs.length - 1; i >= 0; i--) {
      const cards = runs[i]?.resultCards;
      if (Array.isArray(cards) && cards.length > 0) {
        return cards;
      }
    }
    return [];
  }, [runs]);

  // Pre-build pendingActionsByRunId map so each AgentRunRow receives O(1) lookup with stable references
  const pendingActionsByRunId = useMemo(() => {
    const map: Record<string, AgentPendingActionItem[]> = {};
    for (const action of pendingActions) {
      if (!map[action.runId]) {
        map[action.runId] = [];
      }
      map[action.runId].push(action);
    }
    return map;
  }, [pendingActions]);

  // Actions not tied to any currently displayed run (e.g. from another background run)
  const runIdSet = useMemo(() => new Set(runs.map((r) => r.id)), [runs]);
  const standalonePendingActions = useMemo(
    () => pendingActions.filter((a) => a.status === "pending" && !runIdSet.has(a.runId)),
    [pendingActions, runIdSet],
  );

  const totalStepsCount = useMemo(
    () => Object.values(stepsByRunId).reduce((sum, list) => sum + list.length, 0),
    [stepsByRunId],
  );
  const totalCardsCount = useMemo(
    () =>
      runs.reduce(
        (sum, r) => sum + (Array.isArray(r.resultCards) ? r.resultCards.length : 0),
        0,
      ),
    [runs],
  );
  const totalStreamingDraftLength = useMemo(
    () => Object.values(streamingDraftByRunId).reduce((sum, text) => sum + text.length, 0),
    [streamingDraftByRunId],
  );

  const { containerRef, handleScroll, scrollToBottom } = useChatScroll([
    activeSessionId,
    runs.length,
    totalStepsCount,
    totalCardsCount,
    totalStreamingDraftLength,
    pendingActions.length,
    sending,
  ]);

  // Track mobile (<1024px) breakpoint dynamically so aria-modal matches visual modal backdrop
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(max-width: 1023px)");
    setIsMobileViewport(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setIsMobileViewport(event.matches);
    };
    if (typeof mql.addEventListener !== "function") {
      return;
    }
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useFocusTrap({
    enabled: true,
    containerRef: drawerRef,
    shouldTrap: () => typeof window !== "undefined" && window.innerWidth < 1024,
    preventDefaultWhenEmpty: false,
  });

  // 焦点管理、移动端滚动锁、Tab 焦点隔离与顶层 Escape 优先关闭（仅在抽屉挂载打开时生效）
  useEffect(() => {
    const isMobile = typeof window !== "undefined" && window.innerWidth < 1024;
    const prevOverflow = document.body.style.overflow;
    if (isMobile) {
      document.body.style.overflow = "hidden";
    }

    const focusTimer = window.setTimeout(() => {
      const el = drawerRef.current;
      if (!el) return;
      const textarea = el.querySelector<HTMLTextAreaElement>("textarea:not([disabled])");
      if (textarea) {
        textarea.focus();
      } else {
        el.focus();
      }
    }, 30);

    // 在抽屉容器内部拦截 Tab 冒泡，防止底层全屏弹窗（如 PDF 研读工作台）的 document 级焦点陷阱抢夺焦点
    function handleDrawerKeyDown(e: KeyboardEvent) {
      const container = drawerRef.current;
      if (!container || e.key !== "Tab") return;
      handleFocusTrapTabKey(e, container, {
        shouldTrap: () => typeof window !== "undefined" && window.innerWidth < 1024,
        preventDefaultWhenEmpty: false,
      });
      e.stopPropagation();
    }

    function handleDocumentKeyDown(e: KeyboardEvent) {
      // 按下 Esc 时优先关闭顶层 AI 伴读抽屉，并阻断同级监听误关底层 PDF 研读弹窗
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        // 若存在更高层级的确认警示框（alertdialog），优先交由确认框响应
        if (document.querySelector("[role='alertdialog'][aria-modal='true']")) {
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        closeDrawerRef.current();
      }
    }

    const drawerEl = drawerRef.current;
    drawerEl?.addEventListener("keydown", handleDrawerKeyDown);
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      if (isMobile) {
        document.body.style.overflow = prevOverflow;
      }
      drawerEl?.removeEventListener("keydown", handleDrawerKeyDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, []);

  // Scroll target HITL action or run into view when deep-linked from notification
  useEffect(() => {
    const behavior = getPreferredScrollBehavior("smooth");
    if (focusedActionId) {
      const target = document.getElementById(`agent-hitl-card-${focusedActionId}`);
      safeScrollIntoView(target, { behavior, block: "center" });
    } else if (focusedRunId) {
      const target = document.getElementById(`agent-run-${focusedRunId}`);
      safeScrollIntoView(target, { behavior, block: "center" });
    }
  }, [focusedActionId, focusedRunId, runs.length, pendingActions.length]);

  // Throttled milestone-only screen reader announcements (never triggered on onDelta tokens)
  useEffect(() => {
    const latestRun = runs[runs.length - 1];
    const pendingList = pendingActions.filter((a) => a.status === "pending");
    const totalCardCount = runs.reduce(
      (sum, r) => sum + (Array.isArray(r.resultCards) ? r.resultCards.length : 0),
      0,
    );

    let nextMessage = "";
    let sig = "";

    if (error) {
      sig = `err:${error}`;
      nextMessage = isEn ? `Agent error: ${error}` : `智能体提示错误：${error}`;
    } else if (pendingList.length > 0) {
      const topPending = pendingList[0];
      sig = `hitl:${topPending.id}:${pendingList.length}`;
      nextMessage = isEn
        ? `Action awaiting confirmation: ${topPending.title}`
        : `有待确认操作：${topPending.title}`;
    } else if (latestRun) {
      if (isRunActiveStatus(latestRun.status)) {
        sig = `active:${latestRun.id}:${totalCardCount}`;
        nextMessage =
          totalCardCount > 0
            ? isEn
              ? `Received ${totalCardCount} result card${totalCardCount > 1 ? "s" : ""}.`
              : `已收到 ${totalCardCount} 张结果卡片。`
            : isEn
              ? "Agent is working on your request."
              : "智能体正在处理您的请求。";
      } else if (latestRun.status === "completed") {
        sig = `done:${latestRun.id}:${totalCardCount}`;
        nextMessage = isEn
          ? `Response completed${totalCardCount > 0 ? ` with ${totalCardCount} result card${totalCardCount > 1 ? "s" : ""}` : ""}.`
          : `智能体回复已完成${totalCardCount > 0 ? `，附带 ${totalCardCount} 张结果卡片` : ""}。`;
      } else if (latestRun.status === "failed" && latestRun.errorMessage) {
        sig = `failed:${latestRun.id}:${latestRun.errorMessage}`;
        nextMessage = isEn
          ? `Run failed: ${latestRun.errorMessage}`
          : `执行失败：${latestRun.errorMessage}`;
      }
    } else if (workspaceActionNotice) {
      sig = `ws:${workspaceActionNotice}`;
      nextMessage = workspaceActionNotice;
    }

    if (!nextMessage || sig === lastMilestoneSigRef.current) return;
    const now = Date.now();
    // Throttle rapid back-to-back announcements unless error/completion
    if (
      now - lastAnnouncedAtRef.current < 400 &&
      !sig.startsWith("err:") &&
      !sig.startsWith("done:")
    ) {
      return;
    }
    lastMilestoneSigRef.current = sig;
    lastAnnouncedAtRef.current = now;
    setLiveAnnouncement(nextMessage);
  }, [runs, pendingActions, error, workspaceActionNotice, isEn]);

  const quickPrompts = useMemo(
    () =>
      buildDynamicQuickPrompts(role, agentContext, locale, [
        t.ai.quickPromptStudent1,
        t.ai.quickPromptStudent2,
      ]),
    [role, agentContext, locale, t.ai.quickPromptStudent1, t.ai.quickPromptStudent2],
  );

  const contextActionChips = useMemo(
    () =>
      buildContextActionChips({
        role,
        context: agentContext,
        locale,
        focusedEntityKey,
        latestCards: latestResultCards,
        hasRuns: runs.length > 0,
        studentFallbacks: [t.ai.quickPromptStudent1, t.ai.quickPromptStudent2],
      }),
    [
      role,
      agentContext,
      locale,
      focusedEntityKey,
      latestResultCards,
      runs.length,
      t.ai.quickPromptStudent1,
      t.ai.quickPromptStudent2,
    ],
  );

  const handleChipToolbarKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const container = chipToolbarRef.current;
    if (!container) return;
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
    );
    if (buttons.length === 0) return;
    const currentIdx = buttons.findIndex((btn) => btn === document.activeElement);
    if (currentIdx === -1) return;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      buttons[(currentIdx + 1) % buttons.length]?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      buttons[(currentIdx - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      buttons[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  }, []);

  const handleChipClick = useCallback(
    async (chip: AgentContextActionChip) => {
      const res = await dispatchWorkspaceAction(chip.action);
      if (res.message) {
        setLiveAnnouncement(res.message);
      }
      if (chip.action.type === "runPrompt") {
        scrollToBottom(getPreferredScrollBehavior("smooth"));
      }
    },
    [dispatchWorkspaceAction, scrollToBottom],
  );

  const handleHitlOpenInWorkspace = useCallback(
    async (payload: {
      action: { id: string; toolName: string };
      target: { tab: string; formKey: string; labelZh: string; labelEn: string };
      draftValues: Record<string, unknown>;
    }) => {
      const res = await dispatchWorkspaceAction({
        type: "prefillForm",
        targetTab: payload.target.tab,
        targetFormKey: payload.target.formKey,
        toolName: payload.action.toolName,
        sourceActionId: payload.action.id,
        draftValues: payload.draftValues,
        label: isEn ? payload.target.labelEn : payload.target.labelZh,
      });
      if (res.message) {
        setLiveAnnouncement(res.message);
      }
      return res;
    },
    [dispatchWorkspaceAction, isEn],
  );

  const handleFollowUp = useCallback(
    (prompt: string) => {
      void sendMessage(prompt);
    },
    [sendMessage],
  );

  const handleCancelRun = useCallback(
    (runId: string) => {
      void cancelRun(runId);
    },
    [cancelRun],
  );

  const handleRetryRun = useCallback(
    (runId: string) => {
      void retryRun(runId);
    },
    [retryRun],
  );

  const handleExpiredAction = useCallback(
    (actionId: string) => {
      void syncActionExpiry(actionId);
    },
    [syncActionExpiry],
  );

  const latestSessionRunId = runs.length > 0 ? runs[runs.length - 1]?.id ?? null : null;
  const activeAuditRunId = focusedRunId ?? latestSessionRunId;

  const loadAuditLogs = useCallback(
    async (filterToCurrentRun: boolean) => {
      setLoadingAuditLogs(true);
      try {
        const res = await listAgentAuditLogsApi({
          runId: filterToCurrentRun && activeAuditRunId ? activeAuditRunId : undefined,
          limit: 30,
        });
        setAuditLogs(res.logs);
      } catch {
        // Non-blocking audit fetch failure
      } finally {
        setLoadingAuditLogs(false);
      }
    },
    [activeAuditRunId],
  );

  // Debounced session title search when sessions dropdown is open
  useEffect(() => {
    if (!showSessionsMenu) return;
    const timer = window.setTimeout(() => {
      void searchSessions(sessionSearchInput);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [showSessionsMenu, sessionSearchInput, searchSessions]);

  const effectiveDrawerMode =
    role === "student" && !featureFlags.enableDrawerSocraticMirror && drawerMode === "socratic"
      ? "agent"
      : drawerMode;
  const effectiveAgentSubView: AgentDrawerSubView = visibleSubViews.includes(agentSubView)
    ? agentSubView
    : "chat";

  useEffect(() => {
    if (role === "student" && !featureFlags.enableDrawerSocraticMirror && drawerMode === "socratic") {
      setDrawerMode("agent");
    }
  }, [role, featureFlags.enableDrawerSocraticMirror, drawerMode, setDrawerMode]);

  useEffect(() => {
    if (!visibleSubViews.includes(agentSubView)) {
      setAgentSubView("chat");
    }
  }, [visibleSubViews, agentSubView]);

  // Refresh background tasks or audit logs when switching sub-views
  useEffect(() => {
    if (effectiveDrawerMode !== "agent" || !featureFlags.showAgentTasksAudit) return;
    if (effectiveAgentSubView === "tasks") {
      void refreshBackgroundRuns();
    } else if (effectiveAgentSubView === "audit") {
      void loadAuditLogs(auditFilterCurrentRun);
    }
  }, [
    effectiveDrawerMode,
    effectiveAgentSubView,
    featureFlags.showAgentTasksAudit,
    auditFilterCurrentRun,
    refreshBackgroundRuns,
    loadAuditLogs,
  ]);

  const handleSaveRename = useCallback(
    async (sessionId: string) => {
      const ok = await renameSession(sessionId, editingTitle);
      if (ok) {
        setEditingSessionId(null);
        setEditingTitle("");
      }
    },
    [editingTitle, renameSession],
  );

  const getRunStatusLabel = useCallback(
    (status: AgentRunItem["status"]) => {
      switch (status) {
        case "running":
          return t.agent.traceStatusRunning;
        case "queued":
          return t.agent.traceStatusQueued;
        case "awaiting_confirmation":
          return t.agent.traceStatusAwaiting;
        case "completed":
          return t.agent.traceStatusCompleted;
        case "failed":
          return t.agent.traceStatusFailed;
        case "cancelled":
          return t.agent.traceStatusCancelled;
        case "timed_out":
          return t.agent.traceStatusTimedOut;
      }
    },
    [t.agent],
  );

  const handleComposerSubmitted = useCallback(() => {
    scrollToBottom(getPreferredScrollBehavior("smooth"));
  }, [scrollToBottom]);

  const drawerSubtitle =
    role === "teacher"
      ? t.agent.drawerSubtitleTeacher
      : role === "student"
        ? t.agent.drawerSubtitleStudent
        : t.agent.drawerSubtitleParent;

  const placeholder =
    role === "teacher"
      ? t.ai.chatPlaceholderTeacher
      : role === "student"
        ? t.ai.chatPlaceholderStudent
        : t.ai.chatPlaceholderParent;

  const isExpandedWorkspace = workspaceSize === "expanded";

  const activeSubViewTabPrefix = isMobileViewport
    ? "agent-subview-tab-mobile"
    : "agent-subview-tab-desktop";

  return (
    <>
      {/* 全端居中 AI 命令工作区半透明遮罩层（z-[60] 高于 PDF 全屏研读弹窗） */}
      <div
        data-testid="global-agent-drawer-backdrop"
        className={`print-hidden fixed inset-0 ${GLOBAL_AGENT_BACKDROP_Z_INDEX_CLASS} bg-black/35 backdrop-blur-[2px] transition-opacity duration-200 motion-reduce:transition-none`}
        aria-hidden="true"
        onClick={closeDrawer}
      />

      <aside
        ref={drawerRef}
        id="global-agent-drawer"
        data-testid="global-agent-drawer"
        data-workspace-layout="centered"
        data-workspace-size={workspaceSize}
        role="dialog"
        aria-modal={isMobileViewport}
        aria-label={t.agent.drawerTitle}
        tabIndex={-1}
        className={`print-hidden fixed inset-x-0 bottom-0 top-auto ${GLOBAL_AGENT_DRAWER_Z_INDEX_CLASS} flex h-[90dvh] max-h-[92dvh] flex-col overflow-hidden rounded-t-3xl border-t border-[var(--surface-border)] bg-[var(--surface-card)] shadow-[var(--shadow-elevated)] outline-none transition-[width,height] duration-200 ease-out motion-reduce:transition-none lg:inset-auto lg:top-1/2 lg:left-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-2xl lg:border ${
          isExpandedWorkspace
            ? "lg:h-[min(90vh,900px)] lg:w-[min(1140px,calc(100vw-48px))]"
            : "lg:h-[min(78vh,740px)] lg:w-[min(820px,calc(100vw-48px))]"
        }`}
      >
        {/* 移动端底部抽屉拖拽指示条 */}
        <div className="flex justify-center pt-2 pb-0.5 lg:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-[var(--surface-border-strong)]" />
        </div>

        {/* Centered AI Workspace Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] px-4 py-3 lg:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-[var(--role-primary-ink)]">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                  {t.agent.drawerTitle}
                </h2>
                <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                  {t.roles[role]}
                </span>
                {runningCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-info-ink)] tabular-nums">
                    <Loader2
                      className="h-2.5 w-2.5 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    {runningCount}
                  </span>
                )}
                {pendingActionCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-bold text-[var(--tone-warning-ink)] tabular-nums">
                    <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
                    {pendingActionCount}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs leading-snug text-[var(--ink-muted)]">
                {drawerSubtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {/* 内联子视图切换（桌面端合并至顶栏减少纵向堆叠；学生默认隐藏，家长展示对话与自动化计划） */}
            {effectiveDrawerMode === "agent" && visibleSubViews.length > 1 && (
              <div
                role="tablist"
                aria-label={t.agent.drawerTitle}
                onKeyDown={(e) => handleSubViewTabKeyDown(e, "desktop")}
                className="mr-1 hidden items-center gap-0.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-0.5 lg:inline-flex"
              >
                <button
                  ref={(el) => {
                    desktopSubViewTabRefs.current.chat = el;
                  }}
                  id="agent-subview-tab-desktop-chat"
                  type="button"
                  role="tab"
                  tabIndex={agentSubView === "chat" ? 0 : -1}
                  aria-selected={agentSubView === "chat"}
                  aria-controls="agent-subview-panel-chat"
                  data-testid="agent-subview-tab-chat"
                  onClick={() => setAgentSubView("chat")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    agentSubView === "chat"
                      ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-[var(--shadow-card)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Bot className="h-3 w-3" aria-hidden="true" />
                  <span>{t.agent.viewTabChat}</span>
                </button>
                {featureFlags.showAgentTasksAudit && (
                  <>
                    <button
                      ref={(el) => {
                        desktopSubViewTabRefs.current.tasks = el;
                      }}
                      id="agent-subview-tab-desktop-tasks"
                      type="button"
                      role="tab"
                      tabIndex={agentSubView === "tasks" ? 0 : -1}
                      aria-selected={agentSubView === "tasks"}
                      aria-controls="agent-subview-panel-tasks"
                      data-testid="agent-subview-tab-tasks"
                      onClick={() => setAgentSubView("tasks")}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        agentSubView === "tasks"
                          ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-[var(--shadow-card)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <ListTodo className="h-3 w-3" aria-hidden="true" />
                      <span>{t.agent.viewTabTasks}</span>
                      {runningCount > 0 && (
                        <span
                          data-testid="agent-tasks-tab-running-badge"
                          className="rounded-full bg-[var(--tone-info-bg)] px-1.5 py-0.2 text-xs font-bold text-[var(--tone-info-ink)] tabular-nums"
                        >
                          {runningCount}
                        </span>
                      )}
                    </button>
                    <button
                      ref={(el) => {
                        desktopSubViewTabRefs.current.audit = el;
                      }}
                      id="agent-subview-tab-desktop-audit"
                      type="button"
                      role="tab"
                      tabIndex={agentSubView === "audit" ? 0 : -1}
                      aria-selected={agentSubView === "audit"}
                      aria-controls="agent-subview-panel-audit"
                      data-testid="agent-subview-tab-audit"
                      onClick={() => setAgentSubView("audit")}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        agentSubView === "audit"
                          ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-[var(--shadow-card)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <FileText className="h-3 w-3" aria-hidden="true" />
                      <span>{t.agent.viewTabAudit}</span>
                    </button>
                  </>
                )}
                {canManageWorkflows && (
                  <button
                    ref={(el) => {
                      desktopSubViewTabRefs.current.workflows = el;
                    }}
                    id="agent-subview-tab-desktop-workflows"
                    type="button"
                    role="tab"
                    tabIndex={agentSubView === "workflows" ? 0 : -1}
                    aria-selected={agentSubView === "workflows"}
                    aria-controls="agent-subview-panel-workflows"
                    data-testid="agent-subview-tab-workflows"
                    onClick={() => setAgentSubView("workflows")}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      agentSubView === "workflows"
                        ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-[var(--shadow-card)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <CalendarClock className="h-3 w-3" aria-hidden="true" />
                    <span>{isEn ? "Schedules" : "自动化计划"}</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              data-testid="agent-workspace-size-toggle"
              onClick={toggleWorkspaceSize}
              title={isExpandedWorkspace ? t.agent.compactWorkspace : t.agent.expandWorkspace}
              aria-label={isExpandedWorkspace ? t.agent.compactWorkspace : t.agent.expandWorkspace}
              aria-pressed={isExpandedWorkspace}
              className="hidden rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] lg:inline-flex"
            >
              {isExpandedWorkspace ? (
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            {openAISettings && (
              <button
                type="button"
                data-testid="agent-drawer-ai-settings-btn"
                onClick={openAISettings}
                title={t.agent.aiSettingsShortcut}
                aria-label={t.agent.aiSettingsShortcut}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <Settings2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            {drawerMode === "agent" && (
              <>
                <button
                  type="button"
                  onClick={() => setShowSessionsMenu((v) => !v)}
                  title={t.agent.sessionHistoryLabel}
                  aria-label={t.agent.sessionHistoryLabel}
                  aria-expanded={showSessionsMenu}
                  aria-controls="agent-sessions-menu"
                  className={`rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    showSessionsMenu ? "bg-[var(--surface-hover)] text-[var(--ink-primary)]" : ""
                  }`}
                >
                  <History className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    startNewSession();
                    setShowSessionsMenu(false);
                  }}
                  title={t.agent.newSessionBtn}
                  aria-label={t.agent.newSessionBtn}
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="global-agent-close-btn"
              onClick={closeDrawer}
              title={t.ai.close}
              aria-label={t.ai.close}
              className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Student Mode Switcher (Agent vs Socratic Tutor + Expand to Focus Mode) */}
        {isStudent && (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-4 py-2 lg:px-5">
            {featureFlags.enableDrawerSocraticMirror ? (
              <div
                role="tablist"
                aria-label={isEn ? "Assistant mode" : "助手模式"}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    const nextMode = drawerMode === "agent" ? "socratic" : "agent";
                    setDrawerMode(nextMode);
                    studentModeTabRefs.current[nextMode]?.focus();
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    setDrawerMode("agent");
                    studentModeTabRefs.current.agent?.focus();
                  } else if (e.key === "End") {
                    e.preventDefault();
                    setDrawerMode("socratic");
                    studentModeTabRefs.current.socratic?.focus();
                  }
                }}
                className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-0.5 text-xs font-medium"
              >
                <button
                  ref={(el) => {
                    studentModeTabRefs.current.agent = el;
                  }}
                  type="button"
                  role="tab"
                  tabIndex={drawerMode === "agent" ? 0 : -1}
                  aria-selected={drawerMode === "agent"}
                  data-testid="agent-mode-tab-agent"
                  onClick={() => setDrawerMode("agent")}
                  className={`rounded-lg px-2.5 py-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    drawerMode === "agent"
                      ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {t.agent.modeAgentTab}
                </button>
                <button
                  ref={(el) => {
                    studentModeTabRefs.current.socratic = el;
                  }}
                  type="button"
                  role="tab"
                  tabIndex={drawerMode === "socratic" ? 0 : -1}
                  aria-selected={drawerMode === "socratic"}
                  data-testid="agent-mode-tab-socratic"
                  onClick={() => setDrawerMode("socratic")}
                  className={`rounded-lg px-2.5 py-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    drawerMode === "socratic"
                      ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {t.agent.modeSocraticTab}
                </button>
              </div>
            ) : (
              <span className="text-xs font-medium text-[var(--ink-muted)]">
                {isEn
                  ? "Need step-by-step tutoring? Open the full AI Tutor tab."
                  : "需要分步讲解？前往一级导航「苏格拉底 AI 学伴」"}
              </span>
            )}

            <button
              type="button"
              data-testid="agent-expand-focus-mode"
              onClick={expandToFocusMode}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              <span>{t.agent.expandToFocusModeBtn}</span>
            </button>
          </div>
        )}

        {/* 移动端 Agent Sub-view Switcher（桌面端已内联至顶栏） */}
        {effectiveDrawerMode === "agent" && visibleSubViews.length > 1 && (
          <div
            role="tablist"
            aria-label={t.agent.drawerTitle}
            onKeyDown={(e) => handleSubViewTabKeyDown(e, "mobile")}
            className="flex flex-wrap items-center gap-1 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/30 px-4 py-1.5 lg:hidden"
          >
            <button
              ref={(el) => {
                mobileSubViewTabRefs.current.chat = el;
              }}
              id="agent-subview-tab-mobile-chat"
              type="button"
              role="tab"
              tabIndex={agentSubView === "chat" ? 0 : -1}
              aria-selected={agentSubView === "chat"}
              aria-controls="agent-subview-panel-chat"
              onClick={() => setAgentSubView("chat")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                agentSubView === "chat"
                  ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Bot className="h-3 w-3" aria-hidden="true" />
              <span>{t.agent.viewTabChat}</span>
            </button>
            {featureFlags.showAgentTasksAudit && (
              <>
                <button
                  ref={(el) => {
                    mobileSubViewTabRefs.current.tasks = el;
                  }}
                  id="agent-subview-tab-mobile-tasks"
                  type="button"
                  role="tab"
                  tabIndex={agentSubView === "tasks" ? 0 : -1}
                  aria-selected={agentSubView === "tasks"}
                  aria-controls="agent-subview-panel-tasks"
                  onClick={() => setAgentSubView("tasks")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    agentSubView === "tasks"
                      ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <ListTodo className="h-3 w-3" aria-hidden="true" />
                  <span>{t.agent.viewTabTasks}</span>
                  {runningCount > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-xs font-bold tabular-nums ${
                        agentSubView === "tasks"
                          ? "bg-[var(--role-primary-ink)]/20 text-[var(--role-primary-ink)]"
                          : "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
                      }`}
                    >
                      {runningCount}
                    </span>
                  )}
                </button>
                <button
                  ref={(el) => {
                    mobileSubViewTabRefs.current.audit = el;
                  }}
                  id="agent-subview-tab-mobile-audit"
                  type="button"
                  role="tab"
                  tabIndex={agentSubView === "audit" ? 0 : -1}
                  aria-selected={agentSubView === "audit"}
                  aria-controls="agent-subview-panel-audit"
                  onClick={() => setAgentSubView("audit")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    agentSubView === "audit"
                      ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <FileText className="h-3 w-3" aria-hidden="true" />
                  <span>{t.agent.viewTabAudit}</span>
                </button>
              </>
            )}
            {canManageWorkflows && (
              <button
                ref={(el) => {
                  mobileSubViewTabRefs.current.workflows = el;
                }}
                id="agent-subview-tab-mobile-workflows"
                type="button"
                role="tab"
                tabIndex={agentSubView === "workflows" ? 0 : -1}
                aria-selected={agentSubView === "workflows"}
                aria-controls="agent-subview-panel-workflows"
                onClick={() => setAgentSubView("workflows")}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  agentSubView === "workflows"
                    ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <CalendarClock className="h-3 w-3" aria-hidden="true" />
                <span>{isEn ? "Schedules" : "自动化计划"}</span>
              </button>
            )}
          </div>
        )}

        {/* Real-time Context Bridge Capsule */}
        <AgentContextCapsule
          context={agentContext}
          allEntities={allContextEntities}
          detachedKeys={detachedContextKeys}
          focusedEntityKey={focusedEntityKey}
          onDetach={detachContextKey}
          onRestoreAll={restoreAllContext}
          onFocusEntity={setFocusedEntityKey}
          onOpenEntityPicker={() => setEntityPickerOpen((v) => !v)}
          entityPickerOpen={entityPickerOpen}
        />

        {/* Manual Cross-Entity Search Picker (opened via `+` button) */}
        <AgentManualEntityPicker
          open={entityPickerOpen}
          locale={locale}
          studentId={
            role === "parent"
              ? selectedChildId?.trim() || agentContext.studentId?.trim() || undefined
              : undefined
          }
          attachedEntityKeys={attachedEntityKeys}
          onAttachEntity={attachContextEntity}
          onClose={() => setEntityPickerOpen(false)}
        />

        {/* Session Switcher Dropdown (Agent Mode) */}
        {drawerMode === "agent" && showSessionsMenu && (
          <div
            id="agent-sessions-menu"
            className="max-h-64 overflow-y-auto border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[var(--ink-muted)]">
                {t.agent.sessionHistoryLabel}
              </p>
              {searchingSessions && (
                <Loader2
                  className="h-3 w-3 animate-spin text-[var(--ink-muted)] motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="relative mb-2">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                type="search"
                data-testid="agent-session-search-input"
                value={sessionSearchInput}
                onChange={(e) => setSessionSearchInput(e.target.value)}
                placeholder={t.agent.sessionSearchPlaceholder}
                aria-label={t.agent.sessionSearchPlaceholder}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pr-3 pl-8 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            {sessions.length === 0 ? (
              <EmptyState
                illustration="ai"
                title={
                  sessionSearchInput.trim() ? t.agent.sessionSearchEmpty : t.agent.noSessionsYet
                }
                compact
              />
            ) : (
              <div className="space-y-1">
                {sessions.map((s) => {
                  const active = s.id === activeSessionId;
                  const isEditing = editingSessionId === s.id;
                  const isConfirmingArchive = confirmArchiveId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`flex items-center gap-1 rounded-xl transition ${
                        active
                          ? "bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                          : "bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {isEditing ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5">
                          <input
                            type="text"
                            data-testid={`rename-session-input-${s.id}`}
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            placeholder={t.agent.renameSessionPlaceholder}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSaveRename(s.id);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setEditingSessionId(null);
                              }
                            }}
                            className="min-w-0 flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                          />
                          <button
                            type="button"
                            data-testid={`rename-session-save-${s.id}`}
                            onClick={() => void handleSaveRename(s.id)}
                            className="rounded-lg bg-[var(--role-primary)] px-2 py-1 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {t.agent.renameSessionSave}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSessionId(null)}
                            className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            {t.agent.renameSessionCancel}
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              void selectSession(s.id);
                              setAgentSubView("chat");
                              setShowSessionsMenu(false);
                            }}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <span className="truncate">{s.title}</span>
                            <span className="shrink-0 text-xs text-[var(--ink-muted)]">
                              {new Date(s.updatedAt).toLocaleDateString()}
                            </span>
                          </button>
                          {isConfirmingArchive ? (
                            <div className="mr-1.5 flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                data-testid={`confirm-archive-session-${s.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmArchiveId(null);
                                  void archiveSession(s.id);
                                }}
                                className="rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                {t.agent.archiveSessionConfirm}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmArchiveId(null);
                                }}
                                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-xs text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                {t.agent.archiveSessionCancel}
                              </button>
                            </div>
                          ) : (
                            <div className="mr-1.5 flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                data-testid={`rename-session-${s.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmArchiveId(null);
                                  setEditingSessionId(s.id);
                                  setEditingTitle(s.title);
                                }}
                                title={t.agent.renameSessionBtn}
                                aria-label={t.agent.renameSessionBtn}
                                className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                data-testid={`archive-session-${s.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingSessionId(null);
                                  setConfirmArchiveId(s.id);
                                }}
                                title={t.agent.archiveSessionBtn}
                                aria-label={t.agent.archiveSessionBtn}
                                className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <Archive className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Accessible Polite Live Region for Milestone Announcements */}
        <div
          className="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="false"
          data-testid="agent-drawer-live-region"
        >
          {liveAnnouncement}
        </div>

        {/* Notification Deep-Link Restored Banner */}
        {restoredNotice && (
          <div
            data-testid="agent-restored-banner"
            className="flex items-center justify-between gap-2 border-b border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-4 py-2 text-xs font-medium text-[var(--tone-info-ink)]"
          >
            <span className="truncate">{restoredNotice}</span>
            <button
              type="button"
              onClick={clearRestoredNotice}
              className="rounded p-0.5 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              aria-label={t.common.dismiss}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Workspace Action / Draft Prefill Feedback Banner */}
        {workspaceActionNotice && (
          <div
            data-testid="agent-workspace-action-banner"
            role="status"
            className="flex items-center justify-between gap-2 border-b border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-1.5 text-xs font-medium text-[var(--tone-success-ink)]"
          >
            <span className="truncate">{workspaceActionNotice}</span>
            <button
              type="button"
              onClick={clearWorkspaceActionNotice}
              className="rounded p-0.5 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              aria-label={t.common.dismiss}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Body: Socratic Mode (Student) vs Unified Persistent Agent Timeline */}
        {isStudent && featureFlags.enableDrawerSocraticMirror && effectiveDrawerMode === "socratic" ? (
          <div className="flex-1 overflow-y-auto p-3">
            <Suspense
              fallback={
                <div className="flex h-40 items-center justify-center text-xs text-[var(--ink-muted)]">
                  {t.common.loading}
                </div>
              }
            >
              <LazySocraticTutorPanel
                compact
                courses={studentCourses}
                assignments={studentAssignments}
                aiSettings={aiSettings}
                launchContext={socraticLaunchContext}
                onConsumeLaunchContext={consumeSocraticLaunchContext}
                initialSessionId={sharedTutorSessionId}
                onSessionChange={setSharedTutorSessionId}
                agentContext={agentContext}
                focusedEntityKey={focusedEntityKey}
                detachedContextKeys={detachedContextKeys}
              />
            </Suspense>
          </div>
        ) : featureFlags.showAgentTasksAudit && effectiveAgentSubView === "tasks" ? (
          <div
            id="agent-subview-panel-tasks"
            role="tabpanel"
            aria-labelledby={`${activeSubViewTabPrefix}-tasks`}
            data-testid="agent-background-tasks-panel"
            className="flex flex-1 flex-col overflow-y-auto p-4"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                {t.agent.viewTabTasks}
              </p>
              <button
                type="button"
                data-testid="agent-tasks-refresh-btn"
                disabled={loadingBackgroundRuns}
                onClick={() => void refreshBackgroundRuns()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingBackgroundRuns ? "animate-spin motion-reduce:animate-none" : ""}`}
                  aria-hidden="true"
                />
                <span>{t.agent.tasksRefreshBtn}</span>
              </button>
            </div>
            {loadingBackgroundRuns && backgroundRuns.length === 0 ? (
              <CardListSkeleton count={3} />
            ) : backgroundRuns.length === 0 ? (
              <EmptyState
                illustration="ai"
                title={t.agent.tasksEmptyTitle}
                description={t.agent.tasksEmptyDesc}
                compact
              />
            ) : (
              <div className="space-y-2.5">
                {backgroundRuns.map((run) => {
                  const retryable = isRetryableRunStatus(run.status);
                  const isRetrying = Boolean(retryingRunIds[run.id]);
                  return (
                    <article
                      key={run.id}
                      data-testid={`agent-bg-run-${run.id}`}
                      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-[var(--ink-muted)]">
                            {run.sessionTitle || run.sessionId}
                          </p>
                          <p className="mt-0.5 line-clamp-2 text-xs font-medium text-[var(--ink-primary)]">
                            {run.inputMessage}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${getRunStatusToneClass(run.status)}`}
                        >
                          {getRunStatusLabel(run.status)}
                        </span>
                      </div>
                      {run.usedFallback && (
                        <p className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tone-warning-ink)]">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          <span>{t.agent.fallbackBannerTitle}</span>
                        </p>
                      )}
                      {run.errorMessage && (
                        <p className="mt-1.5 line-clamp-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-xs text-[var(--tone-danger-ink)]">
                          {run.errorMessage}
                        </p>
                      )}
                      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2">
                        <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                          {formatLocalDateTime(run.createdAt, locale)}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`agent-bg-jump-${run.id}`}
                            onClick={() => {
                              void jumpToRun(run.sessionId, run.id);
                              setAgentSubView("chat");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                            <span>{t.agent.tasksJumpToSessionBtn}</span>
                          </button>
                          {retryable && (
                            <button
                              type="button"
                              data-testid={`agent-bg-retry-${run.id}`}
                              disabled={isRetrying}
                              onClick={() => handleRetryRun(run.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                            >
                              {isRetrying ? (
                                <Loader2
                                  className="h-3 w-3 animate-spin motion-reduce:animate-none"
                                  aria-hidden="true"
                                />
                              ) : (
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>
                                {isRetrying ? t.agent.retryingRunBtn : t.agent.retryFailedRunBtn}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : featureFlags.showAgentTasksAudit && effectiveAgentSubView === "audit" ? (
          <div
            id="agent-subview-panel-audit"
            role="tabpanel"
            aria-labelledby={`${activeSubViewTabPrefix}-audit`}
            data-testid="agent-audit-logs-panel"
            className="flex flex-1 flex-col overflow-y-auto p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs">
                <button
                  type="button"
                  data-testid="agent-audit-filter-all"
                  onClick={() => setAuditFilterCurrentRun(false)}
                  className={`rounded-md px-2 py-0.5 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    !auditFilterCurrentRun
                      ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {t.agent.auditFilterAll}
                </button>
                <button
                  type="button"
                  data-testid="agent-audit-filter-current"
                  disabled={!activeAuditRunId}
                  onClick={() => setAuditFilterCurrentRun(true)}
                  className={`rounded-md px-2 py-0.5 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-45 ${
                    auditFilterCurrentRun
                      ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {t.agent.auditFilterCurrentRun}
                </button>
              </div>
              <button
                type="button"
                data-testid="agent-audit-refresh-btn"
                disabled={loadingAuditLogs}
                onClick={() => void loadAuditLogs(auditFilterCurrentRun)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingAuditLogs ? "animate-spin motion-reduce:animate-none" : ""}`}
                  aria-hidden="true"
                />
                <span>{t.agent.auditRefreshBtn}</span>
              </button>
            </div>
            {loadingAuditLogs && auditLogs.length === 0 ? (
              <CardListSkeleton count={3} />
            ) : auditLogs.length === 0 ? (
              <EmptyState
                illustration="ai"
                title={t.agent.auditEmptyTitle}
                description={t.agent.auditEmptyDesc}
                compact
              />
            ) : (
              <div className="space-y-2.5">
                {auditLogs.map((log) => {
                  const toolLabel = formatAuditToolLabel(log.toolName, locale);
                  const riskInfo = formatAuditRiskLevel(log.riskLevel, locale);
                  const decisionLabel = formatAuditDecision(log.decision, locale);
                  const outcomeInfo = formatAuditOutcomeStatus(log.outcomeStatus, locale);
                  const riskToneClass =
                    riskInfo.tone === "danger"
                      ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                      : riskInfo.tone === "warning"
                        ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]";
                  return (
                    <article
                      key={log.id}
                      data-testid={`agent-audit-log-${log.id}`}
                      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {toolLabel}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs font-medium ${riskToneClass}`}
                          >
                            {riskInfo.label}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
                              outcomeInfo.isError
                                ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                                : "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            }`}
                          >
                            {decisionLabel} · {outcomeInfo.label}
                          </span>
                        </div>
                      </div>
                      <p className="mt-1 text-xs text-[var(--ink-muted)] tabular-nums">
                        {formatLocalDateTime(log.createdAt, locale)}
                      </p>
                      {log.errorMessage && (
                        <p className="mt-1.5 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-xs text-[var(--tone-danger-ink)]">
                          {log.errorMessage}
                        </p>
                      )}
                      <details className="mt-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 px-2.5 py-1.5">
                        <summary className="cursor-pointer text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]">
                          {t.agent.hitlTechnicalDetails}
                        </summary>
                        <div className="mt-1.5 space-y-1.5">
                          <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 font-mono text-xs text-[var(--ink-secondary)]">
                            <span className="truncate">tool: {log.toolName}</span>
                            <span className="truncate">risk: {log.riskLevel}</span>
                            <span className="truncate">decision: {log.decision}</span>
                            <span className="truncate">status: {log.outcomeStatus}</span>
                          </div>
                          {log.paramsBefore && (
                            <div>
                              <p className="text-xs font-semibold text-[var(--ink-muted)]">
                                {t.agent.auditParamsBefore}
                              </p>
                              <pre className="mt-0.5 max-h-28 overflow-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 font-mono text-xs text-[var(--ink-secondary)]">
                                {JSON.stringify(log.paramsBefore, null, 2)}
                              </pre>
                            </div>
                          )}
                          {log.paramsAfter && (
                            <div>
                              <p className="text-xs font-semibold text-[var(--ink-muted)]">
                                {t.agent.auditParamsAfter}
                              </p>
                              <pre className="mt-0.5 max-h-28 overflow-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 font-mono text-xs text-[var(--ink-secondary)]">
                                {JSON.stringify(log.paramsAfter, null, 2)}
                              </pre>
                            </div>
                          )}
                        </div>
                      </details>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : canManageWorkflows && effectiveAgentSubView === "workflows" ? (
          <AgentWorkflowsPanel
            role={role}
            userRole={userRole}
            locale={locale}
            selectedChildId={selectedChildId}
            activeClassId={agentContext.classId ?? null}
            onJumpToRun={(sessionId, runId) => {
              void jumpToRun(sessionId, runId);
              setAgentSubView("chat");
            }}
          />
        ) : (
          <div
            id="agent-subview-panel-chat"
            role="tabpanel"
            aria-labelledby={`${activeSubViewTabPrefix}-chat`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div
              ref={containerRef}
              onScroll={handleScroll}
              className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
            >
              {/* Standalone Pending HITL Actions (e.g. from background tasks) */}
              {standalonePendingActions.length > 0 && (
                <div className="space-y-2.5">
                  {standalonePendingActions.map((action) => (
                    <AgentHitlActionCard
                      key={action.id}
                      action={action}
                      role={role}
                      highlighted={focusedActionId === action.id}
                      onConfirm={confirmAction}
                      onCancel={cancelAction}
                      onExpired={handleExpiredAction}
                      onReinitiate={reinitiateExpiredAction}
                      onOpenInWorkspace={handleHitlOpenInWorkspace}
                    />
                  ))}
                </div>
              )}

              {loadingSession ? (
                <div className="my-auto flex w-full shrink-0 flex-col py-4">
                  <CardListSkeleton count={2} />
                </div>
              ) : runs.length === 0 && standalonePendingActions.length === 0 ? (
                <div
                  data-testid="agent-chat-empty-state"
                  className="my-auto flex w-full shrink-0 flex-col items-center py-4"
                >
                  <EmptyState
                    illustration="ai"
                    title={drawerSubtitle}
                    description={t.agent.emptyStateHint}
                    className="w-full border-0 bg-transparent"
                    action={
                      <div className="mt-1 flex flex-wrap justify-center gap-2">
                        {quickPrompts.map((prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            onClick={() => void sendMessage(prompt)}
                            className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    }
                  />
                </div>
              ) : (
                <ContentFadeIn className="space-y-3">
                  {runs.map((run) => (
                      <AgentRunRow
                        key={run.id}
                        run={run}
                        steps={stepsByRunId[run.id] ?? EMPTY_STEPS}
                        actions={pendingActionsByRunId[run.id] ?? EMPTY_ACTIONS}
                        streamingDraft={streamingDraftByRunId[run.id] ?? ""}
                        connState={connectionStateByRunId[run.id] ?? "idle"}
                        agentContext={agentContext}
                        role={role}
                        accent={accent}
                        isFocused={focusedRunId === run.id}
                        focusedActionId={focusedActionId}
                        retrying={Boolean(retryingRunIds[run.id])}
                        onConfirmAction={confirmAction}
                        onCancelAction={cancelAction}
                        onExpiredAction={handleExpiredAction}
                        onReinitiateAction={reinitiateExpiredAction}
                        onOpenInWorkspace={handleHitlOpenInWorkspace}
                        onExecuteCardAction={executeCardAction}
                        onFollowUp={handleFollowUp}
                        onReconnectRun={reconnectRun}
                        onCancelRun={handleCancelRun}
                        onRetryRun={handleRetryRun}
                      />
                  ))}
                </ContentFadeIn>
              )}
            </div>

            {error && (
              <InlineErrorAlert
                message={error}
                errorCode={errorCode ?? undefined}
                requestId={errorRequestId ?? undefined}
                dismissLabel={t.common.dismiss}
                onDismiss={clearError}
                className="mx-4 mb-2"
              />
            )}

            <div className="border-t border-[var(--surface-border)] bg-[var(--surface-card)]">
              {/* Dynamic Context Quick Action Chips Bar (shown when runs/cards/focused context exist) */}
              {contextActionChips.length > 0 && (
                <div
                  ref={chipToolbarRef}
                  role="toolbar"
                  aria-label={isEn ? "Contextual quick actions" : "上下文快捷动作"}
                  data-testid="agent-context-action-chips"
                  onKeyDown={handleChipToolbarKeyDown}
                  className="flex min-h-[38px] flex-wrap items-center gap-1.5 border-b border-[var(--surface-border)]/70 px-3 py-1.5"
                >
                  {contextActionChips.map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      data-testid={`agent-action-chip-${chip.id}`}
                      data-chip-kind={chip.kind}
                      title={chip.description || chip.label}
                      disabled={sending && chip.kind === "prompt"}
                      onClick={() => void handleChipClick(chip)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-55 ${
                        chip.kind === "prefill_form"
                          ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] hover:opacity-90"
                          : chip.kind === "navigate" || chip.kind === "focus_entity"
                            ? "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] hover:opacity-90"
                            : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                      }`}
                    >
                      {chip.kind === "prefill_form" ? (
                        <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : chip.kind === "navigate" ? (
                        <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : chip.kind === "focus_entity" ? (
                        <Crosshair className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3 w-3 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
                      )}
                      <span>{chip.label}</span>
                    </button>
                  ))}
                </div>
              )}

              <p className="px-4 pt-2 text-xs text-[var(--ink-muted)]">
                {t.agent.backgroundKeptHint}
              </p>
              <AgentDrawerComposer
                placeholder={placeholder}
                accent={accent}
                sending={sending}
                latestActiveRunId={latestActiveRun?.id ?? null}
                userRole={userRole}
                studentId={
                  role === "parent"
                    ? selectedChildId?.trim() || agentContext.studentId?.trim() || undefined
                    : undefined
                }
                attachedEntityKeys={attachedEntityKeys}
                onSubmitted={handleComposerSubmitted}
              />
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
