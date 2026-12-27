import {
  AlertCircle,
  Check,
  Copy,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  AgentSessionItem,
  WorkspaceRole,
} from "../../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentStream,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import {
  isRunActiveStatus,
  type HitlWorkspacePrefillTarget,
} from "../../lib/agent-store";
import { AIThreadSurface } from "../chat/AIThreadSurface";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentHitlActionCard } from "./AgentHitlActionCard";
import { AgentResultCardView } from "./AgentResultCardView";
import { buildInlineContextualPrompt } from "./InlineContextualAgentBar";
import { useAgentExternalStoreRuntime } from "./useAgentExternalStoreRuntime";

const EMPTY_RUNS: AgentRunItem[] = [];
const EMPTY_STEPS: Record<string, AgentRunStepItem[]> = {};
const EMPTY_DRAFTS: Record<string, string> = {};
const EMPTY_SESSIONS: AgentSessionItem[] = [];

export interface InlinePendingCommand {
  requestId: number;
  rawPrompt: string;
  actionId?: string;
  overrideEntity?: AgentFocusedEntity;
  autoSend: boolean;
}

export interface InlineContextualAgentExpandedThreadProps {
  slotId: string;
  role: WorkspaceRole;
  title: string;
  transientEntity?: AgentFocusedEntity;
  socraticGuardrail: boolean;
  onApplyResult?: (text: string) => void;
  applyLabel?: string;
  placeholder?: string;
  testId: string;
  expanded: boolean;
  composerOpen: boolean;
  hasTriggeredLocally: boolean;
  isExamAILocked: boolean;
  pendingCommand: InlinePendingCommand | null;
  focusComposerNonce: number;
  onConsumePendingCommand: (requestId: number) => void;
  onTriggeredLocally: (actionId: string | null) => void;
  onRunningChange: (running: boolean) => void;
  onCollapse: () => void;
}

/**
 * 按需懒加载的内联上下文 AI 展开态线程模块：
 * - 仅在用户首次展开、点击快捷意图胶囊、收到 ⌘K 触发或显式传入 defaultExpanded 时加载。
 * - 承担 @assistant-ui/react `AIThreadSurface`、`useAgentExternalStoreRuntime`、
 *   `useOptionalGlobalAgentStream` 订阅以及执行轨迹、生成式卡片、HITL 确认卡与一键采纳栏渲染。
 */
export function InlineContextualAgentExpandedThread({
  slotId,
  role,
  title,
  transientEntity,
  socraticGuardrail,
  onApplyResult,
  applyLabel,
  placeholder,
  testId,
  expanded,
  composerOpen,
  hasTriggeredLocally,
  isExamAILocked,
  pendingCommand,
  focusComposerNonce,
  onConsumePendingCommand,
  onTriggeredLocally,
  onRunningChange,
  onCollapse,
}: InlineContextualAgentExpandedThreadProps) {
  const { locale, t } = useI18n();
  const isEn = locale === "en";
  const agentActions = useOptionalGlobalAgentActions();
  const agentStream = useOptionalGlobalAgentStream();

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputId = useId();
  const lastConsumedRequestIdRef = useRef<number | null>(null);

  const [baselineRunIds, setBaselineRunIds] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);

  const executePrompt = useCallback(
    async (rawPrompt: string, actionId?: string, overrideEntity?: AgentFocusedEntity) => {
      if (!agentActions || isExamAILocked) return;
      const finalPrompt = buildInlineContextualPrompt(rawPrompt, {
        socraticGuardrail,
        locale,
      });
      if (!finalPrompt) return;

      const entityToAttach = overrideEntity ?? transientEntity;
      if (entityToAttach) {
        agentActions.registerContextLayer(`__inline_${slotId}__`, {
          entities: [entityToAttach],
        });
      }

      const existingIds = (agentStream?.runs ?? []).map((r) => r.id);
      setBaselineRunIds(existingIds);
      onTriggeredLocally(actionId ?? null);
      setApplied(false);
      agentActions.setInlineHostActive(slotId, true);
      agentActions.clearError();

      await agentActions.sendMessage(finalPrompt);
    },
    [
      agentActions,
      agentStream?.runs,
      isExamAILocked,
      locale,
      onTriggeredLocally,
      slotId,
      socraticGuardrail,
      transientEntity,
    ],
  );

  // Clean up transient context layer on unmount
  useEffect(() => {
    return () => {
      agentActions?.unregisterContextLayer(`__inline_${slotId}__`);
    };
  }, [agentActions, slotId]);

  // Resolve the latest run produced after this inline bar was triggered
  const activeRun: AgentRunItem | null = useMemo(() => {
    if (!hasTriggeredLocally || !agentStream?.runs.length) return null;
    const runs = agentStream.runs;
    if (baselineRunIds) {
      const baselineSet = new Set(baselineRunIds);
      const newerRuns = runs.filter((r) => !baselineSet.has(r.id));
      if (newerRuns.length > 0) {
        return newerRuns[newerRuns.length - 1];
      }
      if (agentStream.sending) {
        return null;
      }
    }
    return runs[runs.length - 1] ?? null;
  }, [agentStream?.runs, agentStream?.sending, baselineRunIds, hasTriggeredLocally]);

  const activeRunSteps = useMemo(
    () => (activeRun ? (agentStream?.stepsByRunId[activeRun.id] ?? []) : []),
    [activeRun, agentStream?.stepsByRunId],
  );

  const activeRunStreamingText = activeRun
    ? (agentStream?.streamingDraftByRunId[activeRun.id] ?? "")
    : "";

  const displayOutput = activeRun
    ? activeRun.finalOutput || activeRunStreamingText || ""
    : "";

  const isRunning = Boolean(
    hasTriggeredLocally &&
      (agentStream?.sending || (activeRun && isRunActiveStatus(activeRun.status))),
  );

  // Sync running state back to the collapsed shell so header spinner remains accurate even if temporarily collapsed
  useEffect(() => {
    onRunningChange(isRunning);
  }, [isRunning, onRunningChange]);

  useEffect(() => {
    return () => {
      onRunningChange(false);
    };
  }, [onRunningChange]);

  // Sync active inline host registration with GlobalAgentProvider so SSE streams stay alive while expanded or running
  useEffect(() => {
    if (!agentActions) return;
    const isActive = (expanded || isRunning) && hasTriggeredLocally && !isExamAILocked;
    agentActions.setInlineHostActive(slotId, isActive);
    return () => {
      agentActions.setInlineHostActive(slotId, false);
    };
  }, [agentActions, expanded, hasTriggeredLocally, isExamAILocked, isRunning, slotId]);

  const activePendingActions: AgentPendingActionItem[] = useMemo(() => {
    if (!agentStream?.pendingActions.length) return [];
    if (activeRun) {
      return agentStream.pendingActions.filter((a) => a.runId === activeRun.id);
    }
    return [];
  }, [activeRun, agentStream?.pendingActions]);

  // Scope `@assistant-ui/react` ExternalStoreRuntime to the active inline contextual run
  const scopedRuns = useMemo(
    () => (hasTriggeredLocally && activeRun ? [activeRun] : EMPTY_RUNS),
    [activeRun, hasTriggeredLocally],
  );

  const handleRuntimeSend = useCallback(
    async (text?: string) => {
      if (text) {
        await executePrompt(text, "custom");
      }
    },
    [executePrompt],
  );

  const handleRuntimeCancel = useCallback(
    async (runId: string) => {
      await agentActions?.cancelRun(runId);
    },
    [agentActions],
  );

  const noopAsync = useCallback(async () => {}, []);
  const noop = useCallback(() => {}, []);

  const inlineAgentContext = useMemo(
    () => ({
      role,
      activeTab: slotId,
      entities: transientEntity ? [transientEntity] : [],
    }),
    [role, slotId, transientEntity],
  );

  const inlineRuntime = useAgentExternalStoreRuntime({
    runs: scopedRuns,
    stepsByRunId: agentStream?.stepsByRunId ?? EMPTY_STEPS,
    streamingDraftByRunId: agentStream?.streamingDraftByRunId ?? EMPTY_DRAFTS,
    sessions: EMPTY_SESSIONS,
    activeSessionId: agentStream?.activeSessionId ?? null,
    sending: Boolean(agentStream?.sending && hasTriggeredLocally),
    loadingSession: false,
    latestActiveRunId:
      hasTriggeredLocally && activeRun && isRunActiveStatus(activeRun.status)
        ? activeRun.id
        : null,
    agentContext: inlineAgentContext,
    sendMessage: handleRuntimeSend,
    cancelRun: handleRuntimeCancel,
    selectSession: noopAsync,
    startNewSession: noop,
    archiveSession: noopAsync,
  });

  // Consume queued command from the collapsed shell once mounted (lossless handoff for quick capsules & ⌘K)
  useEffect(() => {
    if (!pendingCommand || isExamAILocked) return;
    if (lastConsumedRequestIdRef.current === pendingCommand.requestId) return;

    lastConsumedRequestIdRef.current = pendingCommand.requestId;
    onConsumePendingCommand(pendingCommand.requestId);

    if (pendingCommand.autoSend === false) {
      inlineRuntime.thread.composer.setText(pendingCommand.rawPrompt);
      window.setTimeout(() => inputRef.current?.focus(), 60);
    } else {
      void executePrompt(
        pendingCommand.rawPrompt,
        pendingCommand.actionId,
        pendingCommand.overrideEntity,
      );
    }
  }, [
    executePrompt,
    inlineRuntime,
    isExamAILocked,
    onConsumePendingCommand,
    pendingCommand,
  ]);

  // Focus composer when "Ask AI" toggle opens it
  useEffect(() => {
    if (!composerOpen || focusComposerNonce <= 0) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [composerOpen, focusComposerNonce]);

  const handleOpenInWorkspace = useCallback(
    async (payload: {
      action: AgentPendingActionItem;
      target: HitlWorkspacePrefillTarget;
      draftValues: Record<string, unknown>;
    }) => {
      if (!agentActions) return { ok: false };
      return agentActions.dispatchWorkspaceAction({
        type: "prefillForm",
        targetTab: payload.target.tab,
        targetFormKey: payload.target.formKey,
        draftValues: payload.draftValues,
        sourceActionId: payload.action.id,
        label: payload.target.labelZh,
      });
    },
    [agentActions],
  );

  const handleCopyOutput = useCallback(async () => {
    if (!displayOutput || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(displayOutput);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  }, [displayOutput]);

  const handleApplyOutput = useCallback(() => {
    if (!displayOutput || !onApplyResult) return;
    onApplyResult(displayOutput);
    setApplied(true);
    window.setTimeout(() => setApplied(false), 2000);
  }, [displayOutput, onApplyResult]);

  const renderInlineUserMessage = useCallback(() => null, []);

  const renderInlineAssistantMessage = useCallback(() => {
    if (!hasTriggeredLocally) return null;
    return (
      <div className="ll-paper-ruled space-y-2.5 rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] p-3.5 shadow-[var(--ll-shadow-card)]">
        {/* Execution Trace */}
        {activeRunSteps.length > 0 && (
          <AgentExecutionTrace
            status={activeRun?.status ?? (isRunning ? "running" : "completed")}
            steps={activeRunSteps}
          />
        )}

        {/* Streamed / Final Rich Content */}
        {displayOutput && (
          <div
            data-testid={`${testId}-output`}
            className="text-xs leading-relaxed text-[var(--ink-primary)]"
          >
            <RichContentRenderer content={displayOutput} compact />
          </div>
        )}

        {/* Generative UI Cards */}
        {activeRun && Array.isArray(activeRun.resultCards) && activeRun.resultCards.length > 0 && (
          <AgentResultCardView
            cards={activeRun.resultCards}
            onAction={(action, card) =>
              agentActions
                ? agentActions.executeCardAction(action, card)
                : Promise.resolve({ ok: false })
            }
            onFollowUp={(followUpPrompt) => void executePrompt(followUpPrompt, "followup")}
          />
        )}

        {/* HITL Confirmation Cards */}
        {activePendingActions.length > 0 && agentActions && (
          <div className="space-y-2">
            {activePendingActions.map((act) => (
              <AgentHitlActionCard
                key={act.id}
                action={act}
                role={role}
                onConfirm={agentActions.confirmAction}
                onCancel={agentActions.cancelAction}
                onExpired={(id) => void agentActions.syncActionExpiry(id)}
                onReinitiate={agentActions.reinitiateExpiredAction}
                onOpenInWorkspace={handleOpenInWorkspace}
              />
            ))}
          </div>
        )}

        {/* Result Action Footer (Adopt / Copy / Retry / Collapse) */}
        {!isRunning && (displayOutput || activeRun?.status === "failed") && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {onApplyResult && displayOutput && (
                <button
                  type="button"
                  data-testid={`${testId}-apply`}
                  onClick={handleApplyOutput}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {applied
                      ? isEn
                        ? "Applied"
                        : "已采纳"
                      : applyLabel ?? (isEn ? "Apply Result" : "一键采纳")}
                  </span>
                </button>
              )}

              {displayOutput && (
                <button
                  type="button"
                  data-testid={`${testId}-copy`}
                  onClick={() => void handleCopyOutput()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-[var(--tone-success-ink)]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>
                    {copied
                      ? isEn
                        ? "Copied"
                        : "已复制"
                      : isEn
                        ? "Copy"
                        : "复制"}
                  </span>
                </button>
              )}

              {activeRun && (activeRun.status === "failed" || activeRun.status === "cancelled") && (
                <button
                  type="button"
                  onClick={() => void agentActions?.retryRun(activeRun.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{isEn ? "Retry" : "重试"}</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onCollapse}
              className="text-xs font-medium text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)]"
            >
              {isEn ? "Hide" : "收起"}
            </button>
          </div>
        )}
      </div>
    );
  }, [
    activePendingActions,
    activeRun,
    activeRunSteps,
    agentActions,
    applied,
    applyLabel,
    copied,
    displayOutput,
    executePrompt,
    handleApplyOutput,
    handleCopyOutput,
    handleOpenInWorkspace,
    hasTriggeredLocally,
    isEn,
    isRunning,
    onApplyResult,
    onCollapse,
    role,
    testId,
  ]);

  return (
    <AIThreadSurface
      runtime={inlineRuntime}
      variant="inline"
      dataTestId={`${testId}-thread`}
      ariaLabel={title}
      showComposer={composerOpen}
      composerInputId={inputId}
      composerInputRef={inputRef}
      composerInputTestId={`${testId}-input`}
      composerSendTestId={`${testId}-submit`}
      composerCancelTestId={`${testId}-stop`}
      composerDisabled={isRunning}
      composerPlaceholder={
        placeholder ??
        (isEn
          ? "Ask AI directly in this context..."
          : "结合当前内容输入追问或指令，结果原位呈现…")
      }
      composerSendLabel={isEn ? "Run" : "生成"}
      composerCancelLabel={isEn ? "Stop" : "停止"}
      beforeMessagesSlot={
        <>
          {agentStream?.error && hasTriggeredLocally && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{agentStream.error}</span>
              </div>
              <button
                type="button"
                onClick={() => agentActions?.clearError()}
                aria-label={t.common.dismiss}
                className="rounded p-0.5 hover:bg-black/5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {agentStream?.workspaceActionNotice && hasTriggeredLocally && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs text-[var(--tone-success-ink)]">
              <span>{agentStream.workspaceActionNotice}</span>
              <button
                type="button"
                onClick={() => agentActions?.clearWorkspaceActionNotice()}
                aria-label={t.common.dismiss}
                className="rounded p-0.5 hover:bg-black/5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </>
      }
      renderUserMessage={renderInlineUserMessage}
      renderAssistantMessage={renderInlineAssistantMessage}
      runningIndicator={
        hasTriggeredLocally && isRunning && !displayOutput ? (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3 text-xs text-[var(--ink-secondary)]">
            <Loader2
              className="h-3.5 w-3.5 animate-spin text-[var(--role-primary)] motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span>
              {isEn
                ? "Analyzing current context and generating..."
                : "正在结合当前业务上下文思考与生成…"}
            </span>
          </div>
        ) : null
      }
    />
  );
}

export default InlineContextualAgentExpandedThread;
