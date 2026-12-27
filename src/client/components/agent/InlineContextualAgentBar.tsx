import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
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
  useOptionalGlobalAgentShell,
  useOptionalGlobalAgentStream,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import {
  isRunActiveStatus,
  type HitlWorkspacePrefillTarget,
} from "../../lib/agent-store";
import { safeScrollIntoView } from "../../lib/motion";
import { AIThreadSurface } from "../chat/AIThreadSurface";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentHitlActionCard } from "./AgentHitlActionCard";
import { AgentResultCardView } from "./AgentResultCardView";
import { useAgentExternalStoreRuntime } from "./useAgentExternalStoreRuntime";

const EMPTY_RUNS: AgentRunItem[] = [];
const EMPTY_STEPS: Record<string, AgentRunStepItem[]> = {};
const EMPTY_DRAFTS: Record<string, string> = {};
const EMPTY_SESSIONS: AgentSessionItem[] = [];

export interface InlineContextualAction {
  id: string;
  label: string;
  prompt: string;
  description?: string;
}

export interface InlineContextualAgentBarProps {
  /** 页面内唯一标识，用于活跃流追踪与 ⌘K 定向唤起 */
  slotId: string;
  role: WorkspaceRole;
  title: string;
  subtitle?: string;
  actions?: InlineContextualAction[];
  /** 便捷字符串列表形式的快捷指令（与 actions 二选一） */
  quickPrompts?: string[];
  transientEntity?: AgentFocusedEntity;
  /** 学生作答/错题场景开启苏格拉底防直接给答案护栏 */
  socraticGuardrail?: boolean;
  /** 可选一键采纳回调（如直接填入批改评语、消息输入框或表单） */
  onApplyResult?: (text: string) => void;
  applyLabel?: string;
  placeholder?: string;
  /** 是否响应 ⌘K 命令面板的当前页上下文 AI 触发（默认 true） */
  acceptGlobalCommand?: boolean;
  compact?: boolean;
  defaultExpanded?: boolean;
  testId?: string;
  className?: string;
}

export function buildInlineContextualPrompt(
  rawPrompt: string,
  options?: { socraticGuardrail?: boolean; locale?: "zh-CN" | "en" },
): string {
  const trimmed = rawPrompt.trim();
  if (!trimmed) return "";
  if (!options?.socraticGuardrail) return trimmed;
  if (options.locale === "en") {
    return `[Socratic Guardrail: Never reveal the final answer directly. Guide the student step by step with concise hints and probing questions.]\n${trimmed}`;
  }
  return `【苏格拉底启发护栏：严禁直接给出最终答案或完整标准解，请仅用分步思路提示与启发式追问引导独立思考】\n${trimmed}`;
}

/**
 * 原位上下文 AI 交互组件（Inline Contextual AI Bar）：
 * - 紧贴各业务功能视觉重心，不遮挡主内容区，彻底取代游离的全局对话抽屉与悬浮球。
 * - 由共享 `@assistant-ui/react` `AIThreadSurface` + `useAgentExternalStoreRuntime` 驱动，
 *   完整保留既有 `/api/agent/*` SSE 批处理与流式响应、生成式卡片（AgentResultCardView）与 HITL 确认（AgentHitlActionCard）。
 * - 遵循日间哑光（#F8F7F4 / #FFFFFF + 1px 细线）与暗夜黑曜石（#09090B）双主题语义 Token。
 */
export function InlineContextualAgentBar({
  slotId,
  role,
  title,
  subtitle,
  actions,
  quickPrompts,
  transientEntity,
  socraticGuardrail = false,
  onApplyResult,
  applyLabel,
  placeholder,
  acceptGlobalCommand = true,
  compact = false,
  defaultExpanded = false,
  testId = "inline-contextual-ai-bar",
  className = "",
}: InlineContextualAgentBarProps) {
  const { locale, t } = useI18n();
  const isEn = locale === "en";
  const agentActions = useOptionalGlobalAgentActions();
  const agentShell = useOptionalGlobalAgentShell();
  const agentStream = useOptionalGlobalAgentStream();

  const containerRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputId = useId();

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [composerOpen, setComposerOpen] = useState(false);
  const [activeActionId, setActiveActionId] = useState<string | null>(null);
  const [baselineRunIds, setBaselineRunIds] = useState<string[] | null>(null);
  const [hasTriggeredLocally, setHasTriggeredLocally] = useState(false);
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);

  const isExamAILocked = Boolean(agentShell?.examLockState?.locked);

  // Sync active inline host registration with GlobalAgentProvider so SSE streams stay alive when expanded
  useEffect(() => {
    if (!agentActions) return;
    const isActive = expanded && hasTriggeredLocally && !isExamAILocked;
    agentActions.setInlineHostActive(slotId, isActive);
    return () => {
      agentActions.setInlineHostActive(slotId, false);
    };
  }, [agentActions, expanded, hasTriggeredLocally, isExamAILocked, slotId]);

  // Collapse automatically if exam lock engages
  useEffect(() => {
    if (isExamAILocked) {
      setExpanded(false);
      setComposerOpen(false);
    }
  }, [isExamAILocked]);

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
      setActiveActionId(actionId ?? null);
      setHasTriggeredLocally(true);
      setExpanded(true);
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
    agentStream?.sending || (activeRun && isRunActiveStatus(activeRun.status)),
  );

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

  // Listen to ⌘K / external inline prompt requests targeting this page or slot
  const pendingInlineRequest = agentShell?.inlinePromptRequest ?? null;
  useEffect(() => {
    if (!pendingInlineRequest || !agentActions || isExamAILocked) return;
    const targetedHere = pendingInlineRequest.targetSlot
      ? pendingInlineRequest.targetSlot === slotId
      : acceptGlobalCommand;
    if (!targetedHere) return;

    agentActions.consumeInlinePromptRequest(pendingInlineRequest.id);
    setExpanded(true);
    setComposerOpen(true);
    safeScrollIntoView(containerRef.current, { behavior: "smooth", block: "nearest" });

    if (pendingInlineRequest.autoSend === false) {
      inlineRuntime.thread.composer.setText(pendingInlineRequest.prompt);
      window.setTimeout(() => inputRef.current?.focus(), 60);
    } else {
      void executePrompt(
        pendingInlineRequest.prompt,
        "command-center",
        pendingInlineRequest.transientEntity,
      );
    }
  }, [
    acceptGlobalCommand,
    agentActions,
    executePrompt,
    inlineRuntime,
    isExamAILocked,
    pendingInlineRequest,
    slotId,
  ]);

  const resolvedActions = useMemo<InlineContextualAction[]>(() => {
    if (actions && actions.length > 0) return actions;
    if (!quickPrompts || quickPrompts.length === 0) return [];
    return quickPrompts
      .map((p) => p.trim())
      .filter(Boolean)
      .map((prompt, idx) => ({
        id: `quick-${idx}`,
        label: prompt,
        prompt,
      }));
  }, [actions, quickPrompts]);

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
              onClick={() => {
                setExpanded(false);
                setActiveActionId(null);
              }}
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
    role,
    testId,
  ]);

  if (isExamAILocked) {
    return (
      <section
        ref={containerRef}
        data-testid={`${testId}-exam-locked`}
        data-inline-contextual-ai="true"
        data-inline-slot={slotId}
        className={`flex items-center gap-2 rounded-[var(--ll-radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-warning-ink)] ${className}`}
      >
        <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>
          {isEn
            ? "Timed quiz in progress — contextual AI assistance is temporarily locked."
            : "限时测验进行中，当前模块的原位 AI 辅助已自动锁定。"}
        </span>
      </section>
    );
  }

  const iconBg =
    role === "parent"
      ? "border border-[var(--role-border)] bg-[var(--parent-soft-pill)] text-[var(--role-primary)]"
      : "border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]";

  return (
    <section
      ref={containerRef}
      data-testid={testId}
      data-inline-contextual-ai="true"
      data-inline-slot={slotId}
      data-inline-ai-focus-target="true"
      data-inline-ai-expanded={expanded ? "true" : "false"}
      aria-label={title}
      className={`rounded-[var(--ll-radius-card)] border border-l-[3px] border-l-[var(--role-primary)] transition-[background-color,border-color,box-shadow] duration-150 ${
        expanded
          ? compact
            ? "border-[var(--ll-border-strong)] bg-[var(--ll-paper-note)] p-3 shadow-[var(--ll-shadow-card)]"
            : "border-[var(--ll-border-strong)] bg-[var(--ll-paper-note)] p-3.5 shadow-[var(--ll-shadow-card)]"
          : "border-[var(--ll-border)] bg-[var(--ll-paper-pad)]/75 px-3 py-2"
      } ${className}`}
    >
      {/* Quiet Looseleaf Margin Annotation Strip + Lightweight Intent Capsules */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex min-w-0 items-center gap-2"
          title={subtitle ?? title}
        >
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${iconBg}`}
          >
            {isRunning ? (
              <Loader2
                className="h-3 w-3 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <Sparkles className="h-3 w-3" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                {title}
              </h3>
              {socraticGuardrail && (
                <span
                  data-testid={`${testId}-socratic-badge`}
                  className="ll-stamp inline-flex items-center gap-1 border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]"
                >
                  <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                  {isEn ? "Socratic Hints Only" : "苏格拉底引导 · 不直接给答案"}
                </span>
              )}
            </div>
            {expanded && subtitle && (
              <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">{subtitle}</p>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {/* Lightweight Inline Intent Capsules */}
          {resolvedActions.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={title}
            >
              {resolvedActions.map((act) => {
                const isSelected = activeActionId === act.id && isRunning;
                const isActiveChip = activeActionId === act.id && expanded;
                return (
                  <button
                    key={act.id}
                    type="button"
                    data-testid={`${testId}-action-${act.id}`}
                    disabled={isRunning && !isSelected}
                    title={act.description ?? act.label}
                    onClick={() => void executePrompt(act.prompt, act.id)}
                    className={`ll-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-left text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] disabled:cursor-not-allowed disabled:opacity-60 ${
                      isActiveChip
                        ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                        : "border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                    }`}
                  >
                    {isSelected && (
                      <Loader2
                        className="h-2.5 w-2.5 shrink-0 animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    )}
                    <span>{act.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            data-testid={`${testId}-ask-toggle`}
            onClick={() => {
              setComposerOpen((prev) => {
                const next = !prev;
                if (next) {
                  setExpanded(true);
                  window.setTimeout(() => inputRef.current?.focus(), 40);
                }
                return next;
              });
            }}
            className="ll-pressable inline-flex items-center gap-1 rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] cursor-pointer hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]"
          >
            <span>{isEn ? "Ask AI" : "追问"}</span>
            <kbd className="hidden font-mono text-xs text-[var(--ink-muted)] sm:inline">⌘J</kbd>
          </button>

          {(hasTriggeredLocally || composerOpen) && (
            <button
              type="button"
              data-testid={`${testId}-expand-toggle`}
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] text-[var(--ink-muted)] cursor-pointer transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]"
              aria-label={
                expanded
                  ? isEn
                    ? "Collapse AI panel"
                    : "收起 AI 面板"
                  : isEn
                    ? "Expand AI panel"
                    : "展开 AI 面板"
              }
            >
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Expandable Shared AIThreadSurface (ThreadPrimitive + MessagePrimitive + ComposerPrimitive) */}
      {expanded && (
        <div
          data-testid={`${testId}-body`}
          aria-live="polite"
          className="mt-3 border-t border-[var(--ll-border)] pt-3"
        >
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
        </div>
      )}
    </section>
  );
}
