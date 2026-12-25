import {
  Archive,
  Bot,
  History,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sparkles,
  StopCircle,
  User,
  WifiOff,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CourseItem, StudentAssignmentDetail } from "../../../shared/types";
import { useGlobalAgent } from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { buildDynamicQuickPrompts } from "../../lib/agent-prompts";
import { isRunActiveStatus } from "../../lib/agent-store";
import { ChatComposer } from "../chat/ChatComposer";
import { ThinkingBubble } from "../chat/ThinkingBubble";
import { useChatScroll } from "../chat/useChatScroll";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { AgentContextCapsule } from "./AgentContextCapsule";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentHitlActionCard } from "./AgentHitlActionCard";
import { AgentResultCardView } from "./AgentResultCardView";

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
    sessions,
    activeSessionId,
    runs,
    stepsByRunId,
    streamingDraftByRunId,
    connectionStateByRunId,
    pendingActions,
    runningCount,
    pendingActionCount,
    sending,
    loadingSession,
    draftInput,
    error,
    restoredNotice,
    focusedRunId,
    focusedActionId,
    agentContext,
    allContextEntities,
    detachedContextKeys,
    focusedEntityKey,
    sharedTutorSessionId,
    socraticLaunchContext,
    aiSettings,
    setDraftInput,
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
    clearRestoredNotice,
    clearError,
    detachContextKey,
    restoreAllContext,
    setFocusedEntityKey,
    setSharedTutorSessionId,
    consumeSocraticLaunchContext,
    expandToFocusMode,
  } = useGlobalAgent();

  const [showSessionsMenu, setShowSessionsMenu] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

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

  // Actions not tied to any currently displayed run (e.g. from another background run)
  const runIdSet = useMemo(() => new Set(runs.map((r) => r.id)), [runs]);
  const standalonePendingActions = useMemo(
    () => pendingActions.filter((a) => a.status === "pending" && !runIdSet.has(a.runId)),
    [pendingActions, runIdSet],
  );

  const { containerRef, handleScroll, scrollToBottom } = useChatScroll([
    activeSessionId,
    runs.length,
    Object.keys(stepsByRunId).length,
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
    if (focusedActionId) {
      const target = document.getElementById(`agent-hitl-card-${focusedActionId}`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else if (focusedRunId) {
      const target = document.getElementById(`agent-run-${focusedRunId}`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [drawerOpen, focusedActionId, focusedRunId, runs.length, pendingActions.length]);

  const quickPrompts = useMemo(
    () =>
      buildDynamicQuickPrompts(role, agentContext, locale, [
        t.ai.quickPromptStudent1,
        t.ai.quickPromptStudent2,
      ]),
    [role, agentContext, locale, t.ai.quickPromptStudent1, t.ai.quickPromptStudent2],
  );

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

  const handleSubmit = () => {
    void sendMessage().then(() => scrollToBottom("smooth"));
  };

  return (
    <>
      {/* Mobile-only backdrop so desktop users can still interact with workspace alongside drawer */}
      <div
        className="print-hidden fixed inset-0 z-40 bg-slate-950/45 backdrop-blur-xs lg:hidden"
        aria-hidden="true"
        onClick={closeDrawer}
      />

      <aside
        ref={drawerRef}
        id="global-agent-drawer"
        data-testid="global-agent-drawer"
        role="dialog"
        aria-modal="false"
        aria-label={t.agent.drawerTitle}
        tabIndex={-1}
        className="print-hidden fixed inset-0 z-50 flex flex-col bg-[var(--surface-card)] shadow-2xl outline-none lg:inset-y-0 lg:right-0 lg:left-auto lg:w-[460px] lg:max-w-[92vw] lg:border-l lg:border-[var(--surface-border)]"
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] px-4 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white ${
                isStudent
                  ? "bg-emerald-600"
                  : isParent
                    ? "bg-[var(--role-primary)]"
                    : "bg-indigo-600"
              }`}
            >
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
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 tabular-nums">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    {runningCount}
                  </span>
                )}
                {pendingActionCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 tabular-nums">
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
                    ? "bg-emerald-600 text-white shadow-2xs"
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
                    ? "bg-emerald-600 text-white shadow-2xs"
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
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100"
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
              <p className="text-xs text-[var(--ink-muted)]">{t.agent.noSessionsYet}</p>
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

        {/* Notification Deep-Link Restored Banner */}
        {restoredNotice && (
          <div
            data-testid="agent-restored-banner"
            className="flex items-center justify-between gap-2 border-b border-violet-200 bg-violet-50 px-4 py-2 text-xs font-medium text-violet-800"
          >
            <span className="truncate">{restoredNotice}</span>
            <button
              type="button"
              onClick={clearRestoredNotice}
              className="rounded p-0.5 hover:bg-violet-100"
              aria-label={t.common.dismiss}
            >
              <X className="h-3.5 w-3.5" />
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
                      highlighted={focusedActionId === action.id}
                      onConfirm={confirmAction}
                      onCancel={cancelAction}
                    />
                  ))}
                </div>
              )}

              {loadingSession ? (
                <div className="flex flex-1 items-center justify-center py-10 text-xs text-[var(--ink-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t.common.loading}
                </div>
              ) : runs.length === 0 && standalonePendingActions.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
                  <div
                    className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
                      isStudent
                        ? "bg-emerald-50 text-emerald-600"
                        : isParent
                          ? "bg-[var(--parent-soft-pill)] text-[var(--role-primary)]"
                          : "bg-indigo-50 text-indigo-600"
                    }`}
                  >
                    <Bot className="h-6 w-6" />
                  </div>
                  <p className="max-w-xs text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {drawerSubtitle}
                  </p>
                  <p className="text-[11px] text-[var(--ink-muted)]">{t.agent.emptyStateHint}</p>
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
                </div>
              ) : (
                <>
                  {runs.map((run) => {
                    const runSteps = stepsByRunId[run.id] ?? [];
                    const runActions = pendingActions.filter((a) => a.runId === run.id);
                    const isActive = isRunActiveStatus(run.status);
                    const streamingDraft = streamingDraftByRunId[run.id] ?? "";
                    const connState = connectionStateByRunId[run.id] ?? "idle";

                    return (
                      <div
                        key={run.id}
                        id={`agent-run-${run.id}`}
                        data-testid={`agent-run-${run.id}`}
                        className={`space-y-3 rounded-2xl transition ${
                          focusedRunId === run.id
                            ? "ring-2 ring-[var(--role-primary)]/40 ring-offset-2"
                            : ""
                        }`}
                      >
                        {/* User Prompt Bubble */}
                        <div className="flex justify-end gap-2.5">
                          <div
                            className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed text-white sm:text-sm ${
                              isParent ? "bg-[var(--parent-accent-bg)]" : "bg-slate-900"
                            }`}
                          >
                            <RichContentRenderer content={run.inputMessage} inverted />
                          </div>
                          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-700">
                            <User className="h-3.5 w-3.5" />
                          </div>
                        </div>

                        {/* Assistant Execution Trace + Result Cards + HITL Cards + Reply */}
                        <div className="flex justify-start gap-2.5">
                          <div
                            className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white ${
                              isStudent
                                ? "bg-emerald-600"
                                : isParent
                                  ? "bg-[var(--role-primary)]"
                                  : "bg-indigo-600"
                            }`}
                          >
                            <Bot className="h-3.5 w-3.5" />
                          </div>

                          <div className="min-w-0 flex-1 space-y-2.5">
                            {/* Multi-step execution trace */}
                            <AgentExecutionTrace status={run.status} steps={runSteps} />

                            {/* Pending / Resolved HITL Action Cards */}
                            {runActions.map((action) => (
                              <AgentHitlActionCard
                                key={action.id}
                                action={action}
                                highlighted={focusedActionId === action.id}
                                onConfirm={confirmAction}
                                onCancel={cancelAction}
                              />
                            ))}

                            {/* Structured Result Cards */}
                            {run.resultCards && run.resultCards.length > 0 && (
                              <AgentResultCardView cards={run.resultCards} />
                            )}

                            {/* Final Assistant Output or Live Streaming Draft */}
                            {run.finalOutput ? (
                              <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ink-primary)] sm:text-sm">
                                <RichContentRenderer content={run.finalOutput} />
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
                              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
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
                                      ? "border-rose-200 bg-rose-50 text-rose-800"
                                      : "border-amber-200 bg-amber-50 text-amber-800"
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
                                      onClick={() => reconnectRun(run.id)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-700"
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
                                  onClick={() => void cancelRun(run.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                                >
                                  <StopCircle className="h-3 w-3 text-rose-500" />
                                  <span>{t.agent.cancelRunBtn}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>

            {error && (
              <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={clearError}
                  className="rounded p-0.5 hover:bg-rose-100"
                  aria-label={t.common.dismiss}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="border-t border-[var(--surface-border)] bg-[var(--surface-card)]">
              <p className="px-4 pt-2 text-[10px] text-[var(--ink-muted)]">
                {t.agent.backgroundKeptHint}
              </p>
              <ChatComposer
                value={draftInput}
                onChange={setDraftInput}
                onSubmit={handleSubmit}
                onStop={latestActiveRun ? () => void cancelRun(latestActiveRun.id) : undefined}
                placeholder={placeholder}
                sendLabel={t.ai.send}
                sendingLabel={t.ai.sending}
                stopLabel={t.agent.cancelRunBtn}
                hintText={t.ai.composerHint}
                sending={sending || Boolean(latestActiveRun)}
                accent={accent}
              />
            </div>
          </>
        )}
      </aside>
    </>
  );
}
