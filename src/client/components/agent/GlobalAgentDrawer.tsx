import { AssistantRuntimeProvider } from "@assistant-ui/react";
import {
  Archive,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  Crosshair,
  History,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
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
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type {
  AgentContextPayload,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunItem,
  AgentRunStepItem,
  CourseItem,
  StudentAssignmentDetail,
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
import {
  buildContextActionChips,
  buildDynamicQuickPrompts,
  type AgentContextActionChip,
} from "../../lib/agent-prompts";
import { isRunActiveStatus } from "../../lib/agent-store";
import { safeScrollIntoView } from "../../lib/motion";
import { ChatComposer } from "../chat/ChatComposer";
import { ThinkingBubble } from "../chat/ThinkingBubble";
import { getPreferredScrollBehavior, useChatScroll } from "../chat/useChatScroll";
import { EmptyState } from "../ui/EmptyState";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton } from "../ui/Skeleton";
import { AgentContextCapsule } from "./AgentContextCapsule";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentHitlActionCard } from "./AgentHitlActionCard";
import { AgentResultCardView } from "./AgentResultCardView";
import { AgentReasoningBlock } from "./elements/AgentReasoningBlock";
import { AgentSourcesBar } from "./elements/AgentSourcesBar";
import { AgentToolCallCard } from "./elements/AgentToolCallCard";
import {
  extractRunReasoning,
  extractRunSources,
  extractRunToolCalls,
  useAgentExternalStoreRuntime,
} from "./useAgentExternalStoreRuntime";

const LazySocraticTutorPanel = lazy(() =>
  import("../student/SocraticTutorPanel").then((m) => ({ default: m.SocraticTutorPanel })),
);

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const EMPTY_STEPS: AgentRunStepItem[] = [];
const EMPTY_ACTIONS: AgentPendingActionItem[] = [];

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
  onConfirmAction: (actionId: string, editedParams?: Record<string, unknown>) => Promise<boolean>;
  onCancelAction: (actionId: string, reason?: string) => Promise<boolean>;
  onOpenInWorkspace: (payload: {
    action: { id: string; toolName: string };
    target: { tab: string; formKey: string; labelZh: string; labelEn: string };
    draftValues: Record<string, unknown>;
  }) => Promise<boolean>;
  onExecuteCardAction: (
    action: AgentResultCardAction,
    card?: AgentResultCard,
  ) => Promise<CardActionExecutionResult>;
  onFollowUp: (prompt: string) => void;
  onReconnectRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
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
  onConfirmAction,
  onCancelAction,
  onOpenInWorkspace,
  onExecuteCardAction,
  onFollowUp,
  onReconnectRun,
  onCancelRun,
}: AgentRunRowProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const isActive = isRunActiveStatus(run.status);

  const reasoningText = useMemo(() => extractRunReasoning(steps), [steps]);
  const toolCalls = useMemo(() => extractRunToolCalls(steps), [steps]);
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
        <div className="max-w-[85%] rounded-2xl border border-[var(--role-primary-hover)] bg-[var(--role-primary)] px-3.5 py-2.5 text-xs leading-relaxed text-white sm:text-sm">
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

          {/* Multi-step execution trace */}
          <AgentExecutionTrace status={run.status} steps={steps} />

          {/* Pending / Resolved HITL Action Cards */}
          {actions.map((action) => (
            <AgentHitlActionCard
              key={action.id}
              action={action}
              role={role}
              highlighted={focusedActionId === action.id}
              onConfirm={onConfirmAction}
              onCancel={onCancelAction}
              onOpenInWorkspace={onOpenInWorkspace}
            />
          ))}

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
                  className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] transition hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
                  className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] transition hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
              <p className="mb-1 inline-flex items-center gap-1 text-[10px] font-medium text-[var(--role-primary)]">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                <span>{t.agent.streamingLabel}</span>
              </p>
              <RichContentRenderer content={streamingDraft} />
            </div>
          ) : isActive ? (
            <ThinkingBubble label={t.ai.thinkingLabel} accent={accent} />
          ) : run.errorMessage ? (
            <div className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]">
              {run.errorMessage}
            </div>
          ) : null}

          {/* SSE Reconnecting / Disconnected Recovery Banner */}
          {isActive &&
            (connState === "reconnecting" || connState === "disconnected") && (
              <div
                data-testid={`agent-conn-banner-${run.id}`}
                data-conn-state={connState}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                  connState === "disconnected"
                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {connState === "disconnected" ? (
                    <WifiOff className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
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
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--tone-danger-ink)] transition hover:bg-[var(--surface-hover)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{t.agent.reconnectBtn}</span>
                  </button>
                )}
              </div>
            )}

          {isActive && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onCancelRun(run.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <StopCircle className="h-3 w-3 text-[var(--tone-danger-ink)]" />
                <span>{t.agent.cancelRunBtn}</span>
              </button>
            </div>
          )}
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
  onSubmitted: () => void;
}

const AgentDrawerComposer = memo(function AgentDrawerComposer({
  placeholder,
  accent,
  sending,
  latestActiveRunId,
  onSubmitted,
}: AgentDrawerComposerProps) {
  const { t } = useI18n();
  const draftInput = useGlobalAgentDraft();
  const { setDraftInput, sendMessage, cancelRun } = useGlobalAgentActions();

  const handleSubmit = useCallback(() => {
    void sendMessage().then(() => onSubmitted());
  }, [onSubmitted, sendMessage]);

  const handleStop = useMemo(
    () => (latestActiveRunId ? () => void cancelRun(latestActiveRunId) : undefined),
    [cancelRun, latestActiveRunId],
  );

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
      hintText={t.ai.composerHint}
      sending={sending || Boolean(latestActiveRunId)}
      accent={accent}
    />
  );
});

interface GlobalAgentDrawerProps {
  triggerRef?: RefObject<HTMLButtonElement | null>;
  studentCourses?: CourseItem[];
  studentAssignments?: StudentAssignmentDetail[];
}

export function GlobalAgentDrawer({
  triggerRef,
  studentCourses = [],
  studentAssignments = [],
}: GlobalAgentDrawerProps) {
  const { locale, t } = useI18n();
  const {
    role,
    drawerOpen,
    drawerMode,
    runningCount,
    pendingActionCount,
    sharedTutorSessionId,
    socraticLaunchContext,
  } = useGlobalAgentShell();
  const {
    sessions,
    activeSessionId,
    runs,
    stepsByRunId,
    streamingDraftByRunId,
    connectionStateByRunId,
    pendingActions,
    sending,
    loadingSession,
    error,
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
    reconnectRun,
    selectSession,
    archiveSession,
    startNewSession,
    openAISettings,
    confirmAction,
    cancelAction,
    executeCardAction,
    dispatchWorkspaceAction,
    clearRestoredNotice,
    clearWorkspaceActionNotice,
    clearError,
    detachContextKey,
    restoreAllContext,
    setFocusedEntityKey,
    setSharedTutorSessionId,
    consumeSocraticLaunchContext,
    expandToFocusMode,
  } = useGlobalAgentActions();

  const [showSessionsMenu, setShowSessionsMenu] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const drawerRef = useRef<HTMLElement | null>(null);
  const chipToolbarRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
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

  const latestActiveRun = useMemo(
    () => [...runs].reverse().find((r) => isRunActiveStatus(r.status)) ?? null,
    [runs],
  );

  // Bridge TriEduOS Go /api/agent/* SSE state machine to @assistant-ui/react ExternalStoreRuntime
  const assistantRuntime = useAgentExternalStoreRuntime({
    runs,
    stepsByRunId,
    streamingDraftByRunId,
    sessions,
    activeSessionId,
    sending,
    loadingSession,
    latestActiveRunId: latestActiveRun?.id ?? null,
    agentContext,
    sendMessage,
    cancelRun,
    selectSession,
    startNewSession,
    archiveSession,
  });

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

  // Focus management, mobile scroll lock & Tab trap, focus restoration on close
  useEffect(() => {
    if (!drawerOpen) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        triggerRef?.current?.focus();
      }
      return;
    }
    wasOpenRef.current = true;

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

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Tab" && isMobile && drawerRef.current) {
        const focusables = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((node) => node.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (
            document.activeElement === first ||
            !drawerRef.current.contains(document.activeElement)
          ) {
            e.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !drawerRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      if (isMobile) {
        document.body.style.overflow = prevOverflow;
      }
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [drawerOpen, triggerRef]);

  // Scroll target HITL action or run into view when deep-linked from notification
  useEffect(() => {
    if (!drawerOpen) return;
    const behavior = getPreferredScrollBehavior("smooth");
    if (focusedActionId) {
      const target = document.getElementById(`agent-hitl-card-${focusedActionId}`);
      safeScrollIntoView(target, { behavior, block: "center" });
    } else if (focusedRunId) {
      const target = document.getElementById(`agent-run-${focusedRunId}`);
      safeScrollIntoView(target, { behavior, block: "center" });
    }
  }, [drawerOpen, focusedActionId, focusedRunId, runs.length, pendingActions.length]);

  // Throttled milestone-only screen reader announcements (never triggered on onDelta tokens)
  useEffect(() => {
    if (!drawerOpen) return;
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
  }, [drawerOpen, runs, pendingActions, error, workspaceActionNotice, isEn]);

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
      return res.ok;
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

  const handleComposerSubmitted = useCallback(() => {
    scrollToBottom(getPreferredScrollBehavior("smooth"));
  }, [scrollToBottom]);

  if (!drawerOpen) return null;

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

  return (
    <AssistantRuntimeProvider runtime={assistantRuntime}>
      {/* Mobile-only backdrop so desktop users can still interact with workspace alongside drawer */}
      <div
        className="print-hidden fixed inset-0 z-40 bg-black/45 backdrop-blur-xs lg:hidden"
        aria-hidden="true"
        onClick={closeDrawer}
      />

      <aside
        ref={drawerRef}
        id="global-agent-drawer"
        data-testid="global-agent-drawer"
        data-assistant-runtime="external-store"
        role="dialog"
        aria-modal="false"
        aria-label={t.agent.drawerTitle}
        tabIndex={-1}
        className="print-hidden fixed inset-0 z-50 flex flex-col bg-[var(--surface-card)] shadow-[var(--shadow-elevated)] outline-none lg:inset-y-0 lg:right-0 lg:left-auto lg:w-[460px] lg:max-w-[92vw] lg:border-l lg:border-[var(--surface-border)]"
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] px-4 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--role-primary-hover)] bg-[var(--role-primary)] text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-sm font-bold text-[var(--ink-primary)]">
                  {t.agent.drawerTitle}
                </h2>
                <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)]">
                  {t.roles[role]}
                </span>
                {runningCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-info-ink)] tabular-nums">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    {runningCount}
                  </span>
                )}
                {pendingActionCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--tone-warning-ink)] tabular-nums">
                    <ShieldAlert className="h-2.5 w-2.5" />
                    {pendingActionCount}
                  </span>
                )}
              </div>
              <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--ink-muted)]">
                {drawerSubtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {openAISettings && (
              <button
                type="button"
                data-testid="agent-drawer-ai-settings-btn"
                onClick={openAISettings}
                title={t.agent.aiSettingsShortcut}
                aria-label={t.agent.aiSettingsShortcut}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <Settings2 className="h-4 w-4" />
              </button>
            )}
            {drawerMode === "agent" && (
              <>
                <button
                  type="button"
                  onClick={() => setShowSessionsMenu((v) => !v)}
                  title={t.agent.sessionHistoryLabel}
                  aria-label={t.agent.sessionHistoryLabel}
                  className={`rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] ${
                    showSessionsMenu ? "bg-[var(--surface-hover)] text-[var(--ink-primary)]" : ""
                  }`}
                >
                  <History className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    startNewSession();
                    setShowSessionsMenu(false);
                  }}
                  title={t.agent.newSessionBtn}
                  aria-label={t.agent.newSessionBtn}
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="global-agent-close-btn"
              onClick={closeDrawer}
              title={t.ai.close}
              aria-label={t.ai.close}
              className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Student Mode Switcher (Agent vs Socratic Tutor + Expand to Focus Mode) */}
        {isStudent && (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-4 py-2">
            <div className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-0.5 text-xs font-medium">
              <button
                type="button"
                data-testid="agent-mode-tab-agent"
                onClick={() => setDrawerMode("agent")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  drawerMode === "agent"
                    ? "bg-[var(--role-primary)] text-white"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.agent.modeAgentTab}
              </button>
              <button
                type="button"
                data-testid="agent-mode-tab-socratic"
                onClick={() => setDrawerMode("socratic")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  drawerMode === "socratic"
                    ? "bg-[var(--role-primary)] text-white"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t.agent.modeSocraticTab}
              </button>
            </div>

            <button
              type="button"
              data-testid="agent-expand-focus-mode"
              onClick={expandToFocusMode}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
            >
              <Maximize2 className="h-3 w-3" />
              <span>{t.agent.expandToFocusModeBtn}</span>
            </button>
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
        />

        {/* Session Switcher Dropdown (Agent Mode) */}
        {drawerMode === "agent" && showSessionsMenu && (
          <div className="max-h-48 overflow-y-auto border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3">
            <p className="mb-2 text-[11px] font-semibold text-[var(--ink-muted)]">
              {t.agent.sessionHistoryLabel}
            </p>
            {sessions.length === 0 ? (
              <EmptyState illustration="ai" title={t.agent.noSessionsYet} compact />
            ) : (
              <div className="space-y-1">
                {sessions.map((s) => {
                  const active = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      className={`flex items-center gap-1 rounded-xl transition ${
                        active
                          ? "bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                          : "bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void selectSession(s.id);
                          setShowSessionsMenu(false);
                        }}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left text-xs"
                      >
                        <span className="truncate">{s.title}</span>
                        <span className="shrink-0 text-[10px] text-[var(--ink-muted)]">
                          {new Date(s.updatedAt).toLocaleDateString()}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`archive-session-${s.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void archiveSession(s.id);
                        }}
                        title={t.agent.archiveSessionBtn}
                        aria-label={t.agent.archiveSessionBtn}
                        className="mr-1.5 shrink-0 rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-black/5 hover:text-rose-600"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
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
            className="flex items-center justify-between gap-2 border-b border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-1.5 text-[11px] font-medium text-[var(--tone-success-ink)]"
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
        {isStudent && drawerMode === "socratic" ? (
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
        ) : (
          <>
            <div
              ref={containerRef}
              onScroll={handleScroll}
              className="flex flex-1 flex-col gap-4 overflow-y-auto p-4"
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
                      onOpenInWorkspace={handleHitlOpenInWorkspace}
                    />
                  ))}
                </div>
              )}

              {loadingSession ? (
                <div className="flex flex-1 flex-col justify-center py-4">
                  <CardListSkeleton count={2} />
                </div>
              ) : runs.length === 0 && standalonePendingActions.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center py-4">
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
                <>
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
                        onConfirmAction={confirmAction}
                        onCancelAction={cancelAction}
                        onOpenInWorkspace={handleHitlOpenInWorkspace}
                        onExecuteCardAction={executeCardAction}
                        onFollowUp={handleFollowUp}
                        onReconnectRun={reconnectRun}
                        onCancelRun={handleCancelRun}
                      />
                  ))}
                </>
              )}
            </div>

            {error && (
              <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={clearError}
                  className="rounded p-0.5 hover:bg-[var(--surface-hover)]"
                  aria-label={t.common.dismiss}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="border-t border-[var(--surface-border)] bg-[var(--surface-card)]">
              {/* Dynamic Context Quick Action Chips Bar (visible in both empty & active conversations) */}
              {contextActionChips.length > 0 && (
                <div
                  ref={chipToolbarRef}
                  role="toolbar"
                  aria-label={isEn ? "Contextual quick actions" : "上下文快捷动作"}
                  data-testid="agent-context-action-chips"
                  onKeyDown={handleChipToolbarKeyDown}
                  className="flex min-h-[38px] items-center gap-1.5 overflow-x-auto border-b border-[var(--surface-border)]/70 px-3 py-1.5"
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
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-55 ${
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

              <p className="px-4 pt-2 text-[10px] text-[var(--ink-muted)]">
                {t.agent.backgroundKeptHint}
              </p>
              <AgentDrawerComposer
                placeholder={placeholder}
                accent={accent}
                sending={sending}
                latestActiveRunId={latestActiveRun?.id ?? null}
                onSubmitted={handleComposerSubmitted}
              />
            </div>
          </>
        )}
      </aside>
    </AssistantRuntimeProvider>
  );
}
