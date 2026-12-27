import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AgentFocusedEntity, WorkspaceRole } from "../../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentShell,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { safeScrollIntoView } from "../../lib/motion";
import type { InlinePendingCommand } from "./InlineContextualAgentExpandedThread";

const loadExpandedThread = () => import("./InlineContextualAgentExpandedThread");
const LazyInlineContextualAgentExpandedThread = lazy(loadExpandedThread);

const BTN_FOCUS =
  "rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]";
const ICON_BTN_BASE = `${BTN_FOCUS} border-[var(--ll-border)] bg-[var(--ll-paper-elevated)]`;
const SPIN_CLS = "animate-spin motion-reduce:animate-none";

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

interface InlineThreadLoadErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface InlineThreadLoadErrorBoundaryState {
  hasError: boolean;
}

class InlineThreadLoadErrorBoundary extends Component<
  InlineThreadLoadErrorBoundaryProps,
  InlineThreadLoadErrorBoundaryState
> {
  constructor(props: InlineThreadLoadErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): InlineThreadLoadErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

/**
 * 原位上下文 AI 交互组件（Inline Contextual AI Bar · 轻量折叠外壳）：
 * - 紧贴各业务功能视觉重心，不遮挡主内容区，彻底取代游离的全局对话抽屉与悬浮球。
 * - 默认折叠态零重型对话运行时静态依赖且不订阅高频 SSE 流；仅在首次展开、点击快捷胶囊、
 *   收到 ⌘K 触发或 `defaultExpanded` 为真时通过 `React.lazy` 按需加载展开态线程模块。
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
  const { locale } = useI18n();
  const isEn = locale === "en";
  const agentActions = useOptionalGlobalAgentActions();
  const agentShell = useOptionalGlobalAgentShell();

  const containerRef = useRef<HTMLElement | null>(null);
  const requestIdRef = useRef(0);

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [composerOpen, setComposerOpen] = useState(false);
  const [activeActionId, setActiveActionId] = useState<string | null>(null);
  const [hasTriggeredLocally, setHasTriggeredLocally] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [pendingCommand, setPendingCommand] = useState<InlinePendingCommand | null>(null);
  const [focusComposerNonce, setFocusComposerNonce] = useState(0);
  const [loadRetryNonce, setLoadRetryNonce] = useState(0);

  const isExamAILocked = Boolean(agentShell?.examLockState?.locked);

  // Collapse automatically if exam lock engages
  useEffect(() => {
    if (isExamAILocked) {
      setExpanded(false);
      setComposerOpen(false);
      setIsRunning(false);
      setPendingCommand(null);
    }
  }, [isExamAILocked]);

  const queuePromptCommand = useCallback(
    (
      rawPrompt: string,
      options?: {
        actionId?: string;
        overrideEntity?: AgentFocusedEntity;
        autoSend?: boolean;
      },
    ) => {
      if (isExamAILocked) return;
      const autoSend = options?.autoSend !== false;
      if (autoSend && !rawPrompt.trim()) return;

      requestIdRef.current += 1;
      const nextRequestId = requestIdRef.current;

      setPendingCommand({
        requestId: nextRequestId,
        rawPrompt,
        actionId: options?.actionId,
        overrideEntity: options?.overrideEntity,
        autoSend,
      });

      if (autoSend) {
        setActiveActionId(options?.actionId ?? null);
        setHasTriggeredLocally(true);
      }
      setExpanded(true);
    },
    [isExamAILocked],
  );

  // Listen to ⌘K / external inline prompt requests targeting this page or slot
  const pendingInlineRequest = agentShell?.inlinePromptRequest ?? null;
  useEffect(() => {
    if (!pendingInlineRequest || !agentActions || isExamAILocked) return;
    const targetedHere = pendingInlineRequest.targetSlot
      ? pendingInlineRequest.targetSlot === slotId
      : acceptGlobalCommand;
    if (!targetedHere) return;

    agentActions.consumeInlinePromptRequest(pendingInlineRequest.id);
    setComposerOpen(true);
    safeScrollIntoView(containerRef.current, { behavior: "smooth", block: "nearest" });

    const autoSend = pendingInlineRequest.autoSend !== false;
    queuePromptCommand(pendingInlineRequest.prompt, {
      actionId: autoSend ? "command-center" : undefined,
      overrideEntity: pendingInlineRequest.transientEntity,
      autoSend,
    });
  }, [
    acceptGlobalCommand,
    agentActions,
    isExamAILocked,
    pendingInlineRequest,
    queuePromptCommand,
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

  const handleConsumePendingCommand = useCallback((requestId: number) => {
    setPendingCommand((current) => (current?.requestId === requestId ? null : current));
  }, []);

  const handleTriggeredLocally = useCallback((actionId: string | null) => {
    setActiveActionId(actionId);
    setHasTriggeredLocally(true);
  }, []);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
    setActiveActionId(null);
  }, []);

  const ExpandedThreadComponent = useMemo(
    () => (loadRetryNonce === 0 ? LazyInlineContextualAgentExpandedThread : lazy(loadExpandedThread)),
    [loadRetryNonce],
  );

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

  const shouldMountExpandedThread = expanded || isRunning;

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
              <Loader2 className={`h-3 w-3 ${SPIN_CLS}`} aria-hidden="true" />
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
                    onClick={() =>
                      queuePromptCommand(act.prompt, {
                        actionId: act.id,
                        autoSend: true,
                      })
                    }
                    className={`ll-pressable inline-flex items-center gap-1 px-2.5 py-0.5 text-left text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60 ${BTN_FOCUS} ${
                      isActiveChip
                        ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                        : "border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                    }`}
                  >
                    {isSelected && (
                      <Loader2 className={`h-2.5 w-2.5 shrink-0 ${SPIN_CLS}`} aria-hidden="true" />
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
                  setFocusComposerNonce((n) => n + 1);
                }
                return next;
              });
            }}
            className={`ll-pressable inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] ${ICON_BTN_BASE}`}
          >
            <span>{isEn ? "Ask AI" : "追问"}</span>
            <kbd className="hidden font-mono text-xs text-[var(--ink-muted)] sm:inline">⌘J</kbd>
          </button>

          {(hasTriggeredLocally || composerOpen || expanded) && (
            <button
              type="button"
              data-testid={`${testId}-expand-toggle`}
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className={`inline-flex h-6 w-6 items-center justify-center text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] ${ICON_BTN_BASE}`}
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

      {/* On-Demand Lazy-Loaded Expanded Thread Module */}
      {shouldMountExpandedThread && (
        <div
          data-testid={`${testId}-body`}
          aria-live="polite"
          hidden={!expanded}
          className={expanded ? "mt-3 border-t border-[var(--ll-border)] pt-3" : "hidden"}
        >
          <InlineThreadLoadErrorBoundary
            key={loadRetryNonce}
            fallback={
              <div
                role="alert"
                data-testid={`${testId}-load-error`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ll-radius-card)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {isEn ? "Failed to load AI thread." : "AI 对话模块加载失败，请重试。"}
                </span>
                <button
                  type="button"
                  data-testid={`${testId}-load-retry`}
                  onClick={() => setLoadRetryNonce((n) => n + 1)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] ${ICON_BTN_BASE}`}
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  {isEn ? "Retry" : "重试"}
                </button>
              </div>
            }
          >
            <Suspense
              fallback={
                <div
                  role="status"
                  data-testid={`${testId}-loading`}
                  className="flex items-center gap-2 rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-3 py-2.5 text-xs text-[var(--ink-secondary)]"
                >
                  <Loader2
                    className={`h-3.5 w-3.5 shrink-0 text-[var(--role-primary)] ${SPIN_CLS}`}
                    aria-hidden="true"
                  />
                  <span>{isEn ? "Loading AI workspace..." : "正在加载原位 AI 对话…"}</span>
                </div>
              }
            >
              <ExpandedThreadComponent
                slotId={slotId}
                role={role}
                title={title}
                transientEntity={transientEntity}
                socraticGuardrail={socraticGuardrail}
                onApplyResult={onApplyResult}
                applyLabel={applyLabel}
                placeholder={placeholder}
                testId={testId}
                expanded={expanded}
                composerOpen={composerOpen}
                hasTriggeredLocally={hasTriggeredLocally}
                isExamAILocked={isExamAILocked}
                pendingCommand={pendingCommand}
                focusComposerNonce={focusComposerNonce}
                onConsumePendingCommand={handleConsumePendingCommand}
                onTriggeredLocally={handleTriggeredLocally}
                onRunningChange={setIsRunning}
                onCollapse={handleCollapse}
              />
            </Suspense>
          </InlineThreadLoadErrorBoundary>
        </div>
      )}
    </section>
  );
}
