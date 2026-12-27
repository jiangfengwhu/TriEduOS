import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  PanelRightClose,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
} from "lucide-react";
import type {
  AgentCitationItem,
  AgentContextPayload,
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunStepItem,
  Locale,
  WorkspaceRole,
} from "@shared/types";
import {
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  EXAM_LOCK_ERROR_MESSAGES,
} from "@shared/error-codes";
import {
  cancelAgentRunApi,
  createAgentRunApi,
  createAgentSessionApi,
  getActiveProviderRequestConfig,
  invokeAgentCardToolApi,
  loadClientAISettings,
  openAISettingsModal,
  streamAgentRunEventsApi,
  submitQuotaExpansionRequest,
} from "@/api";
import { StreamAIChatError, streamContextualAIChat, useIsSandbox } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ui/prompt-input";
import { Stamp } from "@/components/ui/stamp";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import { AgentGenUICards } from "./AgentGenUICards";
import { AgentHitlActionCard, type AgentHitlActionOutcome } from "./AgentHitlActionCard";
import { AgentSourcesBar } from "./AgentSourcesBar";
import {
  buildCitationNavigationPayload,
  extractCitationsFromSteps,
  extractRunSources,
  type AgentSourcePillItem,
} from "./agentCitations";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  type AgentWorkspaceActionEventDetail,
  type AssistantPendingPrompt,
} from "./GlobalAssistantContext";

export { AGENT_WORKSPACE_ACTION_EVENT, type AgentWorkspaceActionEventDetail };

export interface GlobalPersonalAssistantProps {
  open: boolean;
  onClose: () => void;
  role: WorkspaceRole;
  sectionLabel: string;
  activeTab?: string;
  contextSummary?: string;
  classId?: string | null;
  classNameLabel?: string;
  studentId?: string | null;
  studentName?: string | null;
  entities?: AgentFocusedEntity[];
  userId?: string | null;
  locale?: Locale;
  quickPrompts?: string[];
  isExamLocked?: boolean;
  usePersistentAgent?: boolean;
  pendingPrompt?: AssistantPendingPrompt | null;
  onConsumePendingPrompt?: (id: number) => void;
  initialResultCards?: AgentResultCard[];
  initialPendingActions?: AgentPendingActionItem[];
  initialTraceSteps?: AgentRunStepItem[];
  initialErrorState?: InlineAIErrorState | null;
  initialCitations?: AgentCitationItem[];
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => boolean | void;
  onSelectSource?: (source: AgentSourcePillItem) => boolean | void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: AgentCitationItem[];
}

export interface InlineAIErrorState {
  code?: string;
  message: string;
  status?: number;
  requestId?: string;
  recoveryAction?: string;
  allowByok?: boolean;
  resetAt?: string;
}

export interface RoleQuotaErrorGuidance {
  title: string;
  description: string;
  stampText: string;
  showExpansionCta: boolean;
  showByokCta: boolean;
  resetLabel: string;
}

export function resolveQuotaErrorGuidance(
  role: WorkspaceRole | "admin",
  err: InlineAIErrorState,
): RoleQuotaErrorGuidance {
  const isStudentOrParent = role === "student" || role === "parent";
  const resetLabel = err.resetAt
    ? (() => {
        const d = new Date(err.resetAt);
        if (Number.isNaN(d.getTime())) return err.resetAt;
        return d.toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
      })()
    : "明日 00:00（UTC）";

  if (isStudentOrParent) {
    return {
      title: "今日学校 AI 额度已用完",
      description:
        err.message && !/BYOK|API Key|密钥/i.test(err.message)
          ? err.message
          : role === "student"
            ? "今日学校 AI 学习额度已用完，将于明日自动重置。您可以一键向学校申请扩容，或先继续离线浏览作业与教材。"
            : "今日学校 AI 辅导额度已用完，将于明日自动重置。您可以一键向学校申请扩容或联系任课老师。",
      stampText: "QUOTA",
      showExpansionCta: true,
      showByokCta: false,
      resetLabel,
    };
  }

  return {
    title: "今日平台 AI 配额已用尽",
    description:
      err.message ||
      "当前教师或学校今日平台 AI 配额已用尽，建议向学校管理员申请临时扩容，或按需使用个人 BYOK 密钥恢复。",
    stampText: "QUOTA",
    showExpansionCta: true,
    showByokCta: err.allowByok !== false,
    resetLabel,
  };
}

type InlineAIErrorKind = "exam-locked" | "quota-byok" | "scope-conflict" | "generic";

export function isSessionStudentScopeConflictError(err: InlineAIErrorState): boolean {
  const code = (err.code ?? "").toUpperCase();
  return code === "SESSION_STUDENT_SCOPE_CONFLICT" || err.status === 409;
}

export function classifyInlineAIError(err: InlineAIErrorState): InlineAIErrorKind {
  const code = (err.code ?? "").toUpperCase();
  if (code === EXAM_IN_PROGRESS_AI_LOCKED_CODE || code === "EXAM_LOCKED") {
    return "exam-locked";
  }
  if (isSessionStudentScopeConflictError(err)) {
    return "scope-conflict";
  }
  if (
    code === "AI_DAILY_QUOTA_EXCEEDED" ||
    code === "QUOTA_EXCEEDED" ||
    code === "BYOK_REQUIRED" ||
    err.status === 429
  ) {
    return "quota-byok";
  }
  return "generic";
}

export function shouldBlockPersistentAgentFallback(err: unknown, hasPartialOutput = false): boolean {
  if (hasPartialOutput) {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  const extracted = extractInlineAIErrorState(err);
  if (extracted.status === 500) {
    return true;
  }
  const kind = classifyInlineAIError(extracted);
  return kind === "exam-locked" || kind === "quota-byok" || kind === "scope-conflict";
}

function extractInlineAIErrorState(err: unknown): InlineAIErrorState {
  if (err instanceof StreamAIChatError) {
    const details = err.details;
    return {
      code: err.code,
      message: err.message || "AI 助手暂时无法连接，请稍后重试。",
      status: err.status,
      requestId: err.requestId,
      recoveryAction: typeof details?.recoveryAction === "string" ? details.recoveryAction : undefined,
      allowByok: typeof details?.allowByok === "boolean" ? details.allowByok : undefined,
      resetAt: typeof details?.resetAt === "string" ? details.resetAt : undefined,
    };
  }
  if (err && typeof err === "object") {
    const candidate = err as {
      code?: unknown;
      message?: unknown;
      status?: unknown;
      requestId?: unknown;
      details?: Record<string, unknown>;
    };
    const details = candidate.details;
    return {
      code: typeof candidate.code === "string" ? candidate.code : undefined,
      message:
        typeof candidate.message === "string" && candidate.message.trim()
          ? candidate.message
          : "AI 助手暂时无法连接，请稍后重试。",
      status: typeof candidate.status === "number" ? candidate.status : undefined,
      requestId: typeof candidate.requestId === "string" ? candidate.requestId : undefined,
      recoveryAction: typeof details?.recoveryAction === "string" ? details.recoveryAction : undefined,
      allowByok: typeof details?.allowByok === "boolean" ? details.allowByok : undefined,
      resetAt: typeof details?.resetAt === "string" ? details.resetAt : undefined,
    };
  }
  return {
    message: "AI 助手暂时无法连接，请稍后重试。",
  };
}

export const ROLE_QUICK_PROMPTS: Record<WorkspaceRole, string[]> = {
  teacher: [
    "帮我梳理本节课的 3 个核心教学目标",
    "总结当前班级最近的作业提交与薄弱知识点",
    "给未交作业的同学起草一条温和的家校提醒",
  ],
  student: [
    "用苏格拉底提问一步步带我理解今天的重难点",
    "把最近的错题整理成 3 条考前避坑便签",
    "帮我安排今晚 45 分钟的高效自习节奏",
  ],
  parent: [
    "用温暖鼓励的口吻解读孩子本周的学习亮点",
    "今晚在家可以和孩子聊哪两个轻松的学习话题？",
    "帮我起草一条给班主任的礼貌请假留言",
  ],
};

export function GlobalPersonalAssistant({
  open,
  onClose,
  role,
  sectionLabel,
  activeTab,
  contextSummary,
  classId = null,
  classNameLabel,
  studentId = null,
  studentName = null,
  entities,
  userId = null,
  locale = "zh-CN",
  quickPrompts: customQuickPrompts,
  isExamLocked = false,
  usePersistentAgent = true,
  pendingPrompt = null,
  onConsumePendingPrompt,
  initialResultCards = [],
  initialPendingActions = [],
  initialTraceSteps = [],
  initialErrorState = null,
  initialCitations = [],
  onCardAction,
  onSelectSource,
  onActionUpdated,
}: GlobalPersonalAssistantProps) {
  const isSandbox = useIsSandbox();
  const [draft, setDraft] = useState("");
  const [lastPrompt, setLastPrompt] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">(
    initialErrorState ? "error" : "ready",
  );
  const [errorState, setErrorState] = useState<InlineAIErrorState | null>(initialErrorState);
  const [expansionSubmitting, setExpansionSubmitting] = useState(false);
  const [expansionSubmittedMsg, setExpansionSubmittedMsg] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [traceSteps, setTraceSteps] = useState<AgentRunStepItem[]>(initialTraceSteps);
  const [resultCards, setResultCards] = useState<AgentResultCard[]>(initialResultCards);
  const [runCitations, setRunCitations] = useState<AgentCitationItem[]>(initialCitations);
  const [pendingActions, setPendingActions] =
    useState<AgentPendingActionItem[]>(initialPendingActions);
  const [invokingActionId, setInvokingActionId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const activeLastSeqRef = useRef<number>(0);
  const activeAssistantIdRef = useRef<string | null>(null);
  const prevStudentIdRef = useRef<string | null>(studentId);

  const quickPrompts =
    customQuickPrompts && customQuickPrompts.length > 0
      ? customQuickPrompts
      : ROLE_QUICK_PROMPTS[role];

  const cancelActiveBackendRun = useCallback(() => {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    activeRunIdRef.current = null;
    void cancelAgentRunApi(runId).catch(() => {
      // 容忍任务已进入终态或网络瞬断，不阻塞本地停止交互
    });
  }, []);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    cancelActiveBackendRun();
    setStatus("ready");
  }, [cancelActiveBackendRun]);

  // 监听 studentId 变更：立即中止活跃 SSE 流并原子重置所有会话与交互状态，杜绝多子女串扰
  useEffect(() => {
    if (prevStudentIdRef.current !== studentId) {
      prevStudentIdRef.current = studentId;
      handleStop();
      setSessionId(undefined);
      activeLastSeqRef.current = 0;
      activeAssistantIdRef.current = null;
      setTurns([]);
      setTraceSteps([]);
      setResultCards([]);
      setRunCitations([]);
      setPendingActions([]);
      setErrorState(null);
      setDraft("");
      setLastPrompt("");
      setInvokingActionId(null);
      setStatus("ready");
    }
  }, [studentId, handleStop]);

  // 组件卸载时中止可能仍在进行的 SSE 流并在持久化模式下触发后端取消
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      const runId = activeRunIdRef.current;
      activeRunIdRef.current = null;
      if (runId) {
        void cancelAgentRunApi(runId).catch(() => {});
      }
    };
  }, []);

  const openByokRecovery = useCallback(() => {
    openAISettingsModal("personal");
  }, []);

  const handleRequestQuotaExpansion = useCallback(async () => {
    if (isSandbox) {
      setExpansionSubmittedMsg("只读沙盒模式暂不支持提交学校扩容申请。");
      return;
    }
    setExpansionSubmitting(true);
    try {
      const res = await submitQuotaExpansionRequest({
        reason: `在「${sectionLabel}」使用 AI 助教时触达当日配额上限，申请临时扩容。`,
      });
      setExpansionSubmittedMsg(
        res.deduplicated
          ? "您今日已提交扩容申请，学校管理员正在处理中；您可先继续离线浏览作业与教材。"
          : "已通知学校管理员，您可先继续离线浏览作业与教材。",
      );
    } catch (err) {
      setExpansionSubmittedMsg(
        err instanceof Error ? err.message : "提交扩容申请失败，请稍后重试。",
      );
    } finally {
      setExpansionSubmitting(false);
    }
  }, [isSandbox, sectionLabel]);

  const buildAgentContextPayload = useCallback((): AgentContextPayload => {
    return {
      role,
      activeTab: activeTab?.trim() || sectionLabel,
      tabLabel: sectionLabel,
      ...(classId ? { classId } : {}),
      ...(classNameLabel ? { className: classNameLabel } : {}),
      ...(studentId ? { studentId } : {}),
      ...(studentName ? { studentName } : {}),
      ...(entities && entities.length > 0 ? { entities } : {}),
      ...(contextSummary ? { summary: contextSummary } : {}),
    };
  }, [activeTab, classId, classNameLabel, contextSummary, entities, role, sectionLabel, studentId, studentName]);

  const handleSend = useCallback(
    async (rawText: string) => {
      const prompt = rawText.trim();
      if (!prompt) return;

      if (isExamLocked) {
        setErrorState({
          code: EXAM_IN_PROGRESS_AI_LOCKED_CODE,
          message: EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
          status: 403,
        });
        setStatus("error");
        return;
      }

      if (isSandbox) {
        setErrorState({
          code: "SANDBOX_READ_ONLY",
          message:
            "当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），AI 实时生成已暂停；登录正式账号即可开启完整 SSE 对话与工具推演。",
        });
        setStatus("error");
        return;
      }

      abortRef.current?.abort();
      cancelActiveBackendRun();
      const controller = new AbortController();
      abortRef.current = controller;

      const userTurn: ChatTurn = {
        id: `u-${Date.now()}`,
        role: "user",
        content: prompt,
      };
      const assistantId = `a-${Date.now() + 1}`;
      activeAssistantIdRef.current = assistantId;
      activeRunIdRef.current = null;
      activeLastSeqRef.current = 0;

      const historyForApi = [
        ...turns.slice(-6).map((t) => ({ role: t.role, content: t.content })),
        { role: "user" as const, content: prompt },
      ];

      setLastPrompt(prompt);
      setTraceSteps([]);
      setResultCards([]);
      setRunCitations([]);
      setPendingActions([]);
      setTurns((prev) => [...prev, userTurn, { id: assistantId, role: "assistant", content: "" }]);
      setDraft("");
      setErrorState(null);
      setStatus("streaming");

      const agentContext = buildAgentContextPayload();
      const savedAISettings = loadClientAISettings(userId);
      const providerConfig = getActiveProviderRequestConfig(savedAISettings);
      const byokKey = providerConfig.apiKey?.trim() || "";
      const byokPayload = byokKey
        ? {
            provider: providerConfig.provider,
            model: providerConfig.model,
            apiKey: byokKey,
            baseUrl: providerConfig.baseUrl,
          }
        : {};

      const applyRunSnapshotOrSync = (
        run: {
          status: string;
          resultCards?: AgentResultCard[];
          citations?: AgentCitationItem[];
          finalOutput?: string;
          errorCode?: string | null;
          errorMessage?: string | null;
          lastSeq?: number;
        },
        nextPending?: AgentPendingActionItem[],
        lastSeq?: number,
      ): boolean => {
        if (typeof lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
        } else if (typeof run.lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, run.lastSeq);
        }
        let produced = false;
        if (run.resultCards && run.resultCards.length > 0) {
          setResultCards(run.resultCards);
          produced = true;
        }
        if (run.citations && run.citations.length > 0) {
          const nextCitations = run.citations;
          setRunCitations(nextCitations);
          setTurns((prev) =>
            prev.map((item) =>
              item.id === assistantId ? { ...item, citations: nextCitations } : item,
            ),
          );
          produced = true;
        }
        if (nextPending && nextPending.length > 0) {
          setPendingActions(nextPending);
          produced = true;
        }
        if (run.finalOutput) {
          produced = true;
          setTurns((prev) =>
            prev.map((item) =>
              item.id === assistantId ? { ...item, content: run.finalOutput ?? item.content } : item,
            ),
          );
        }
        if (run.status === "failed" || run.status === "timed_out") {
          activeRunIdRef.current = null;
          setErrorState({
            code: run.errorCode || (run.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
            message:
              run.errorMessage ||
              (run.status === "timed_out"
                ? "AI 助手任务执行超时，已保留部分已生成内容，可点击重试。"
                : "AI 助手任务执行失败，请稍后重试。"),
          });
          setStatus("error");
        } else if (run.status === "completed" || run.status === "cancelled" || run.status === "awaiting_confirmation") {
          activeRunIdRef.current = null;
        }
        return produced;
      };

      try {
        if (usePersistentAgent) {
          let hasPartialOutput = false;
          let terminalErrorStatus = false;
          try {
            const created = await createAgentRunApi({
              sessionId,
              studentId,
              message: prompt,
              locale,
              allowFallback: true,
              agentContext,
              ...byokPayload,
            });
            setSessionId(created.session.id);
            activeRunIdRef.current = created.run.id;
            activeLastSeqRef.current = created.lastSeq ?? created.run.lastSeq ?? 0;

            await streamAgentRunEventsApi(created.run.id, activeLastSeqRef.current, {
              signal: controller.signal,
              onSnapshot: ({ run, pendingActions: snapPending, lastSeq }) => {
                if (applyRunSnapshotOrSync(run, snapPending, lastSeq)) {
                  hasPartialOutput = true;
                }
                if (run.status === "failed" || run.status === "timed_out") {
                  terminalErrorStatus = true;
                }
              },
              onDelta: ({ delta }) => {
                if (delta) {
                  hasPartialOutput = true;
                }
                setTurns((prev) =>
                  prev.map((item) =>
                    item.id === assistantId ? { ...item, content: item.content + delta } : item,
                  ),
                );
              },
              onStep: (step) => {
                hasPartialOutput = true;
                if (typeof step.seq === "number") {
                  activeLastSeqRef.current = Math.max(activeLastSeqRef.current, step.seq);
                }
                setTraceSteps((prev) =>
                  prev.some((s) => s.id === step.id) ? prev : [...prev, step],
                );
                const stepCitations = extractCitationsFromSteps([step]);
                if (stepCitations.length > 0) {
                  setRunCitations((prev) => [...prev, ...stepCitations]);
                  setTurns((prev) =>
                    prev.map((item) =>
                      item.id === assistantId
                        ? { ...item, citations: [...(item.citations ?? []), ...stepCitations] }
                        : item,
                    ),
                  );
                }
              },
              onSync: ({ run, pendingActions: nextPending, lastSeq }) => {
                if (applyRunSnapshotOrSync(run, nextPending, lastSeq)) {
                  hasPartialOutput = true;
                }
                if (run.status === "failed" || run.status === "timed_out") {
                  terminalErrorStatus = true;
                }
              },
              onDone: ({ status: doneStatus, lastSeq }) => {
                if (typeof lastSeq === "number") {
                  activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
                }
                activeRunIdRef.current = null;
                if (doneStatus === "failed" || doneStatus === "timed_out") {
                  terminalErrorStatus = true;
                  setStatus("error");
                } else if (!terminalErrorStatus) {
                  setStatus("ready");
                }
              },
            });
            activeRunIdRef.current = null;
            if (!terminalErrorStatus) {
              setStatus("ready");
            }
            return;
          } catch (agentErr) {
            activeRunIdRef.current = null;
            if (agentErr instanceof Error && agentErr.name === "AbortError") {
              setStatus("ready");
              return;
            }
            const extractedAgentErr = extractInlineAIErrorState(agentErr);
            if (isSessionStudentScopeConflictError(extractedAgentErr)) {
              // 作用域冲突（HTTP 409 / SESSION_STUDENT_SCOPE_CONFLICT）：严禁静默降级至无状态聊天
              setSessionId(undefined);
              setErrorState({
                code: extractedAgentErr.code || "SESSION_STUDENT_SCOPE_CONFLICT",
                status: extractedAgentErr.status ?? 409,
                requestId: extractedAgentErr.requestId,
                message:
                  extractedAgentErr.message ||
                  "当前查看的孩子与原助手会话不一致，已自动清空旧会话，请点击下方按钮重试当前孩子的提问。",
              });
              setStatus("error");
              setTurns((prev) =>
                prev.filter((item) => item.id !== assistantId || item.content.length > 0),
              );
              return;
            }
            const agentErrorKind = classifyInlineAIError(extractedAgentErr);
            if (agentErrorKind === "exam-locked" || agentErrorKind === "quota-byok") {
              // 考试锁定或配额/BYOK 错误严禁静默降级至无状态接口，直接上抛展示内联恢复卡
              throw agentErr;
            }
            if (shouldBlockPersistentAgentFallback(agentErr, hasPartialOutput)) {
              // 500 服务端内部异常及已产出部分内容的任务严禁静默降级至无状态接口
              throw agentErr;
            }
            // Fall back to lightweight contextual chat SSE if persistent agent run is unavailable
          }
        }

        await streamContextualAIChat({
          messages: historyForApi,
          role,
          locale,
          studentId: studentId ?? undefined,
          agentContext,
          ...byokPayload,
          signal: controller.signal,
          onToken: (delta) => {
            setTurns((prev) =>
              prev.map((item) =>
                item.id === assistantId ? { ...item, content: item.content + delta } : item,
              ),
            );
          },
          onDone: (fullText) => {
            if (!fullText.trim()) {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === assistantId
                    ? { ...item, content: "已完成上下文分析，可继续追问细节。" }
                    : item,
                ),
              );
            }
            setStatus("ready");
          },
        });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setStatus("ready");
          return;
        }
        setErrorState(extractInlineAIErrorState(err));
        setStatus("error");
        setTurns((prev) => prev.filter((item) => item.id !== assistantId || item.content.length > 0));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [
      buildAgentContextPayload,
      cancelActiveBackendRun,
      isExamLocked,
      isSandbox,
      locale,
      role,
      sessionId,
      studentId,
      turns,
      usePersistentAgent,
      userId,
    ],
  );

  // 响应来自 ⌘K 命令中心或外部事件注入的提示词
  useEffect(() => {
    if (!pendingPrompt || !open) return;
    onConsumePendingPrompt?.(pendingPrompt.id);
    setDraft(pendingPrompt.prompt);
    if (pendingPrompt.autoSend) {
      void handleSend(pendingPrompt.prompt);
    }
  }, [handleSend, onConsumePendingPrompt, open, pendingPrompt]);

  const resumeRunEventStream = useCallback(
    async (runId: string, afterSeq: number) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      activeRunIdRef.current = runId;
      activeLastSeqRef.current = Math.max(activeLastSeqRef.current, afterSeq);

      const resumeAssistantId = activeAssistantIdRef.current ?? `a-resume-${Date.now()}`;
      activeAssistantIdRef.current = resumeAssistantId;
      setTurns((prev) =>
        prev.some((t) => t.id === resumeAssistantId)
          ? prev
          : [...prev, { id: resumeAssistantId, role: "assistant", content: "" }],
      );
      setErrorState(null);
      setStatus("streaming");

      let terminalErrorStatus = false;
      const syncResumedRun = (
        run: {
          status: string;
          resultCards?: AgentResultCard[];
          citations?: AgentCitationItem[];
          finalOutput?: string;
          errorCode?: string | null;
          errorMessage?: string | null;
          lastSeq?: number;
        },
        nextPending?: AgentPendingActionItem[],
        lastSeq?: number,
      ) => {
        if (typeof lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
        } else if (typeof run.lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, run.lastSeq);
        }
        if (run.resultCards && run.resultCards.length > 0) {
          setResultCards(run.resultCards);
        }
        if (run.citations && run.citations.length > 0) {
          const nextCitations = run.citations;
          setRunCitations(nextCitations);
          setTurns((prev) =>
            prev.map((item) =>
              item.id === resumeAssistantId ? { ...item, citations: nextCitations } : item,
            ),
          );
        }
        if (nextPending && nextPending.length > 0) {
          setPendingActions(nextPending);
        }
        if (run.finalOutput) {
          setTurns((prev) =>
            prev.map((item) =>
              item.id === resumeAssistantId
                ? { ...item, content: run.finalOutput ?? item.content }
                : item,
            ),
          );
        }
        if (run.status === "failed" || run.status === "timed_out") {
          terminalErrorStatus = true;
          activeRunIdRef.current = null;
          setErrorState({
            code: run.errorCode || (run.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
            message:
              run.errorMessage ||
              (run.status === "timed_out"
                ? "AI 助手续跑超时，请稍后重试。"
                : "AI 助手续跑失败，请稍后重试。"),
          });
          setStatus("error");
        }
      };

      try {
        await streamAgentRunEventsApi(runId, activeLastSeqRef.current, {
          signal: controller.signal,
          onSnapshot: ({ run, pendingActions: snapPending, lastSeq }) => {
            syncResumedRun(run, snapPending, lastSeq);
          },
          onDelta: ({ delta }) => {
            setTurns((prev) =>
              prev.map((item) =>
                item.id === resumeAssistantId ? { ...item, content: item.content + delta } : item,
              ),
            );
          },
          onStep: (step) => {
            if (typeof step.seq === "number") {
              activeLastSeqRef.current = Math.max(activeLastSeqRef.current, step.seq);
            }
            setTraceSteps((prev) =>
              prev.some((s) => s.id === step.id) ? prev : [...prev, step],
            );
          },
          onSync: ({ run, pendingActions: nextPending, lastSeq }) => {
            syncResumedRun(run, nextPending, lastSeq);
          },
          onDone: ({ status: doneStatus, lastSeq }) => {
            if (typeof lastSeq === "number") {
              activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
            }
            activeRunIdRef.current = null;
            if (doneStatus === "failed" || doneStatus === "timed_out") {
              terminalErrorStatus = true;
              setStatus("error");
            } else if (!terminalErrorStatus) {
              setStatus("ready");
            }
          },
        });
        activeRunIdRef.current = null;
        if (!terminalErrorStatus) {
          setStatus("ready");
        }
      } catch (err) {
        activeRunIdRef.current = null;
        if (err instanceof Error && err.name === "AbortError") {
          setStatus("ready");
          return;
        }
        setErrorState(extractInlineAIErrorState(err));
        setStatus("error");
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [],
  );

  const handleActionStateUpdate = useCallback(
    (updated: AgentPendingActionItem, outcome?: AgentHitlActionOutcome) => {
      setPendingActions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      onActionUpdated?.(updated);
      if (outcome?.shouldResumeRun && outcome.run?.id) {
        void resumeRunEventStream(
          outcome.run.id,
          Math.max(activeLastSeqRef.current, outcome.run.lastSeq ?? 0),
        );
      }
    },
    [onActionUpdated, resumeRunEventStream],
  );

  const handleCardActionDispatch = useCallback(
    async (card: AgentResultCard, action: AgentResultCardAction) => {
      if (onCardAction) {
        const handled = onCardAction(card, action);
        if (handled === true) {
          return;
        }
      }

      const payload =
        action.payload && typeof action.payload === "object"
          ? action.payload
          : {};

      if (action.kind === "prompt") {
        const promptText =
          typeof payload.prompt === "string" && payload.prompt.trim()
            ? payload.prompt.trim()
            : action.label;
        setDraft(promptText);
        await handleSend(promptText);
        return;
      }

      if (action.kind === "navigate" || action.kind === "prefill_form") {
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
              detail: {
                kind: action.kind,
                role,
                cardId: card.cardId,
                actionId: action.id,
                label: action.label,
                payload,
              },
            }),
          );
        }
        return;
      }

      if (action.kind === "invoke_tool") {
        if (isSandbox) {
          setErrorState({
            code: "SANDBOX_READ_ONLY",
            message:
              "当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），无法执行卡片工具操作；登录正式账号即可开启完整闭环。",
          });
          setStatus("error");
          return;
        }

        const cardKey = `${card.cardId ?? "card"}::${action.id}`;
        if (invokingActionId) return;

        const toolName =
          typeof payload.toolName === "string" ? payload.toolName.trim() : "";
        if (!toolName) {
          setErrorState({
            code: "INVALID_CARD_ACTION",
            message: `卡片操作「${action.label}」缺少目标工具定义，请稍后重试。`,
          });
          setStatus("error");
          return;
        }

        const args =
          payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
            ? (payload.args as Record<string, unknown>)
            : {};

        setInvokingActionId(cardKey);
        setErrorState(null);

        try {
          let activeSessionId = sessionId;
          if (!activeSessionId) {
            const created = await createAgentSessionApi({
              title: action.label || card.title || toolName,
              studentId: studentId ?? undefined,
            });
            activeSessionId = created.session.id;
            setSessionId(activeSessionId);
          }

          const res = await invokeAgentCardToolApi(activeSessionId, {
            toolName,
            args,
            cardId: card.cardId,
            actionId: action.id,
            label: action.label,
            locale,
            agentContext: buildAgentContextPayload(),
          });

          if (res.session?.id) {
            setSessionId(res.session.id);
          }
          if (Array.isArray(res.steps) && res.steps.length > 0) {
            setTraceSteps((prev) => {
              const existing = new Set(prev.map((s) => s.id));
              const next = res.steps.filter((s) => !existing.has(s.id));
              return next.length > 0 ? [...prev, ...next] : prev;
            });
          }

          if (res.status === "completed") {
            if (res.resultCard) {
              const newCard = res.resultCard;
              setResultCards((prev) => {
                if (newCard.cardId && prev.some((c) => c.cardId === newCard.cardId)) {
                  return prev.map((c) => (c.cardId === newCard.cardId ? newCard : c));
                }
                return [...prev, newCard];
              });
            }
            setStatus("ready");
          } else if (res.status === "awaiting_confirmation") {
            if (res.pendingAction) {
              const nextAction = res.pendingAction;
              setPendingActions((prev) =>
                prev.some((a) => a.id === nextAction.id)
                  ? prev.map((a) => (a.id === nextAction.id ? nextAction : a))
                  : [...prev, nextAction],
              );
            }
            setStatus("ready");
          } else {
            setErrorState({
              code: res.errorCode || "CARD_ACTION_FAILED",
              message: res.errorMessage || `卡片操作「${action.label}」执行失败，请稍后重试。`,
            });
            setStatus("error");
          }
        } catch (err) {
          const extracted = extractInlineAIErrorState(err);
          if (isSessionStudentScopeConflictError(extracted)) {
            setSessionId(undefined);
            setErrorState({
              code: extracted.code || "SESSION_STUDENT_SCOPE_CONFLICT",
              status: extracted.status ?? 409,
              requestId: extracted.requestId,
              message:
                extracted.message ||
                "当前孩子与原助手会话不一致，已自动重置会话，请重新点击该操作。",
            });
          } else {
            setErrorState(extracted);
          }
          setStatus("error");
        } finally {
          setInvokingActionId(null);
        }
      }
    },
    [
      buildAgentContextPayload,
      handleSend,
      invokingActionId,
      isSandbox,
      locale,
      onCardAction,
      role,
      sessionId,
      studentId,
    ],
  );

  const handleSelectSource = useCallback(
    (source: AgentSourcePillItem) => {
      if (onSelectSource) {
        const handled = onSelectSource(source);
        if (handled === true) {
          return;
        }
      }
      const navPayload = buildCitationNavigationPayload(source, role, studentId);
      if (!navPayload) return;
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
            detail: {
              kind: "navigate",
              role,
              actionId: source.citationId || source.id,
              label: source.label,
              payload: navPayload,
            },
          }),
        );
      }
    },
    [onSelectSource, role, studentId],
  );

  const hasInteractiveContent =
    turns.length > 0 ||
    traceSteps.length > 0 ||
    resultCards.length > 0 ||
    runCitations.length > 0 ||
    pendingActions.length > 0;

  const currentAgentContext = buildAgentContextPayload();
  const standaloneSources =
    turns.length === 0
      ? extractRunSources({
          citations: runCitations,
          steps: traceSteps,
          resultCards,
          agentContext: runCitations.length > 0 || resultCards.length > 0 ? currentAgentContext : null,
          role,
        })
      : [];

  const errorKind = errorState ? classifyInlineAIError(errorState) : null;
  const quotaGuidance =
    errorState && errorKind === "quota-byok" ? resolveQuotaErrorGuidance(role, errorState) : null;

  return (
    <aside
      aria-label="全局个人 AI 助手"
      aria-hidden={!open}
      data-testid="global-personal-assistant"
      data-state={open ? "open" : "closed"}
      data-role={role}
      data-active-tab={activeTab ?? sectionLabel}
      className={
        open
          ? "fixed inset-y-0 right-0 z-30 flex h-svh w-full max-w-[380px] flex-col border-l border-line bg-paper text-ink shadow-lg transition-[width,transform,opacity] duration-200 lg:sticky lg:top-[53px] lg:z-10 lg:h-[calc(100svh-53px)] lg:w-[400px] lg:max-w-[400px] lg:shrink-0 lg:border-line-soft lg:shadow-none xl:w-[420px] xl:max-w-[420px] print:hidden"
          : "hidden"
      }
    >
      {/* 助手顶栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-line-soft px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-marker" />
          <div className="min-w-0">
            <h2 className="truncate font-hand text-base font-bold text-ink">全局个人助手</h2>
          </div>
          <Stamp
            text={
              isExamLocked
                ? "LOCKED"
                : isSandbox
                  ? "READONLY"
                  : status === "streaming"
                    ? "WRITING"
                    : "READY"
            }
            shape="rect"
            ink={isExamLocked ? "red" : isSandbox ? "ink" : "ink-you"}
            w={72}
            h={24}
            tilt={-2}
            seed="global-assistant-status-stamp"
          />
        </div>

        <div className="flex items-center gap-1">
          {hasInteractiveContent ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="global-assistant-clear"
              onClick={() => {
                handleStop();
                setSessionId(undefined);
                setTurns([]);
                setTraceSteps([]);
                setResultCards([]);
                setRunCitations([]);
                setPendingActions([]);
                setErrorState(null);
                setInvokingActionId(null);
              }}
              aria-label="清空对话便签"
            >
              <RotateCcw className="size-3.5" />
              <span className="hidden sm:inline">清空</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="global-assistant-close"
            onClick={onClose}
            aria-label="收起全局个人助手"
          >
            <PanelRightClose className="size-4" />
          </Button>
        </div>
      </div>

      {/* 自动上下文感知胶囊 */}
      <div
        data-testid="global-assistant-context-capsule"
        className="space-y-1.5 border-b border-line-soft bg-paper-shade/40 px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="text-xs font-normal">
            页签：{sectionLabel}
          </Badge>
          {classNameLabel ? (
            <Badge variant="outline" className="text-xs font-normal">
              班级：{classNameLabel}
            </Badge>
          ) : null}
          {studentName ? (
            <Badge variant="outline" className="text-xs font-normal">
              {role === "parent" ? "子女" : "学生"}：{studentName}
            </Badge>
          ) : null}
          {entities && entities.length > 0
            ? entities
                .filter((ent) => {
                  const label = (ent.label ?? "").trim();
                  if (!label) return false;
                  if (classNameLabel && label === classNameLabel.trim()) return false;
                  if (studentName && label === studentName.trim()) return false;
                  return true;
                })
                .slice(0, 2)
                .map((ent) => (
                  <Badge
                    key={`${ent.type}-${ent.id}`}
                    variant="outline"
                    className="max-w-[180px] truncate text-xs font-normal"
                  >
                    {ent.label}
                  </Badge>
                ))
            : null}
        </div>
        {contextSummary ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-ink-muted">{contextSummary}</p>
        ) : null}
      </div>

      {/* 主体对话与结果滚动区 */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {isExamLocked ? (
          <div
            role="alert"
            data-testid="global-assistant-exam-locked"
            className="space-y-2 rounded-sm border border-line bg-paper-shade/50 p-3.5 text-ink"
          >
            <div className="flex items-center gap-2 font-hand text-sm font-bold text-ink">
              <Lock className="size-4 text-red" />
              <span>限时测验进行中 · 全局助手已锁定</span>
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">
              {EXAM_LOCK_ERROR_MESSAGES["zh-CN"]}
            </p>
          </div>
        ) : null}

        {turns.length === 0 &&
        resultCards.length === 0 &&
        runCitations.length === 0 &&
        pendingActions.length === 0 ? (
          <div className="space-y-2.5">
            <p className="text-xs text-ink-muted">
              跨页切换不中断会话，已自动感知当前「{sectionLabel}」上下文。试试直接提问：
            </p>
            <div className="flex flex-wrap gap-1.5" aria-label="快捷上下文提问">
              {quickPrompts.map((q) => (
                <Button
                  key={q}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isExamLocked}
                  className="h-auto whitespace-normal py-1.5 text-left text-xs"
                  onClick={() => {
                    setDraft(q);
                    void handleSend(q);
                  }}
                >
                  {q}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {traceSteps.length > 0 ? (
          <AgentExecutionTrace steps={traceSteps} isRunning={status === "streaming"} />
        ) : null}

        {turns.length > 0 ? (
          <MessageScrollerProvider>
            <MessageScroller className="relative flex-1 rounded-sm border border-line-soft bg-paper/70 p-3">
              <MessageScrollerViewport>
                <MessageScrollerContent className="flex flex-col gap-3">
                  {turns.map((turn, idx) => {
                    const isLatestAssistant =
                      turn.role === "assistant" && idx === turns.length - 1;
                    const turnSources =
                      turn.role === "assistant"
                        ? extractRunSources({
                            citations:
                              turn.citations && turn.citations.length > 0
                                ? turn.citations
                                : isLatestAssistant
                                  ? runCitations
                                  : undefined,
                            steps: isLatestAssistant ? traceSteps : undefined,
                            resultCards: isLatestAssistant ? resultCards : undefined,
                            agentContext: isLatestAssistant ? currentAgentContext : null,
                            role,
                          })
                        : [];

                    return (
                      <MessageScrollerItem key={turn.id}>
                        <BubbleGroup>
                          <Bubble
                            align={turn.role === "user" ? "end" : "start"}
                            variant={turn.role === "user" ? "secondary" : "tinted"}
                            shape={turn.role === "user" ? "cloud" : "note"}
                          >
                            <BubbleContent>
                              <div>{turn.content || "正在结合当前活页上下文思考..."}</div>
                              {turn.role === "assistant" && turnSources.length > 0 ? (
                                <AgentSourcesBar
                                  sources={turnSources}
                                  onSelectSource={handleSelectSource}
                                />
                              ) : null}
                            </BubbleContent>
                          </Bubble>
                        </BubbleGroup>
                      </MessageScrollerItem>
                    );
                  })}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
        ) : null}

        {standaloneSources.length > 0 ? (
          <AgentSourcesBar sources={standaloneSources} onSelectSource={handleSelectSource} />
        ) : null}

        {resultCards.length > 0 ? (
          <AgentGenUICards
            cards={resultCards}
            invokingActionId={invokingActionId}
            onFollowUp={(prompt) => {
              setDraft(prompt);
              void handleSend(prompt);
            }}
            onCardAction={(card, action) => {
              void handleCardActionDispatch(card, action);
            }}
          />
        ) : null}

        {pendingActions.length > 0 ? (
          <div className="flex flex-col gap-3" data-agent-hitl-list="true">
            {pendingActions.map((act) => (
              <AgentHitlActionCard
                key={act.id}
                action={act}
                role={role}
                locale={locale}
                onUpdated={handleActionStateUpdate}
              />
            ))}
          </div>
        ) : null}

        {errorState ? (
          <div
            role="alert"
            data-testid="inline-ai-error-card"
            data-error-kind={errorKind ?? "generic"}
            data-error-code={errorState.code ?? ""}
            className="space-y-2.5 rounded-sm border border-line bg-paper p-3.5 text-ink"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                {errorKind === "exam-locked" ? (
                  <Lock className="mt-0.5 size-4 shrink-0 text-marker" />
                ) : errorKind === "quota-byok" ? (
                  quotaGuidance?.showByokCta ? (
                    <KeyRound className="mt-0.5 size-4 shrink-0 text-marker" />
                  ) : (
                    <Clock className="mt-0.5 size-4 shrink-0 text-marker" />
                  )
                ) : (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red" />
                )}
                <div className="space-y-1">
                  <p className="font-hand text-sm font-bold text-ink">
                    {errorKind === "exam-locked"
                      ? "限时测验进行中 · AI 助手已锁定"
                      : errorKind === "quota-byok" && quotaGuidance
                        ? quotaGuidance.title
                        : errorKind === "scope-conflict"
                          ? "当前孩子上下文已切换 · 会话已自动重置"
                          : "AI 助手响应异常"}
                  </p>
                  <p className="text-xs leading-relaxed text-ink-muted">
                    {errorKind === "exam-locked"
                      ? errorState.message || EXAM_LOCK_ERROR_MESSAGES["zh-CN"]
                      : errorKind === "quota-byok" && quotaGuidance
                        ? quotaGuidance.description
                        : errorState.message}
                  </p>
                  {errorKind === "quota-byok" && quotaGuidance?.resetLabel ? (
                    <p
                      data-testid="inline-ai-quota-reset"
                      className="text-xs font-medium text-ink"
                    >
                      预计重置时间：{quotaGuidance.resetLabel}
                    </p>
                  ) : null}
                  {errorKind === "quota-byok" && expansionSubmittedMsg ? (
                    <p
                      data-testid="inline-ai-expansion-feedback"
                      className="flex items-center gap-1.5 text-xs font-medium text-ink"
                    >
                      <CheckCircle2 className="size-3.5 shrink-0 text-marker" />
                      <span>{expansionSubmittedMsg}</span>
                    </p>
                  ) : null}
                  {errorState.code || errorState.requestId ? (
                    <p className="font-mono text-xs text-ink-muted">
                      {errorState.code ? `错误码：${errorState.code}` : ""}
                      {errorState.code && errorState.requestId ? " · " : ""}
                      {errorState.requestId ? `追踪号：${errorState.requestId}` : ""}
                    </p>
                  ) : null}
                </div>
              </div>

              <Stamp
                text={
                  errorKind === "exam-locked"
                    ? "EXAM LOCK"
                    : errorKind === "quota-byok" && quotaGuidance
                      ? quotaGuidance.stampText
                      : errorKind === "scope-conflict"
                        ? "SCOPE"
                        : "NOTICE"
                }
                shape="rect"
                ink={errorKind === "generic" || errorKind === "scope-conflict" ? "red" : "ink-you"}
                w={84}
                h={26}
                tilt={-2}
                seed={`inline-ai-err-${errorKind ?? "generic"}`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {errorKind === "exam-locked" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setErrorState(null);
                    setStatus("ready");
                  }}
                >
                  知道了，先完成并提交测验
                </Button>
              ) : errorKind === "quota-byok" && quotaGuidance ? (
                <>
                  {quotaGuidance.showExpansionCta ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      data-testid="inline-ai-request-expansion-btn"
                      disabled={expansionSubmitting}
                      onClick={() => void handleRequestQuotaExpansion()}
                    >
                      <Send className="size-3.5" />
                      <span>{expansionSubmitting ? "提交中..." : "向学校申请扩容"}</span>
                    </Button>
                  ) : null}
                  {quotaGuidance.showByokCta ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="inline-ai-byok-trigger"
                      onClick={openByokRecovery}
                    >
                      <KeyRound className="size-3.5" />
                      <span>配置个人 BYOK 密钥</span>
                    </Button>
                  ) : null}
                  {lastPrompt ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleSend(lastPrompt)}
                    >
                      <RefreshCw className="size-3.5" />
                      <span>重试上次提问</span>
                    </Button>
                  ) : null}
                </>
              ) : (
                <>
                  {lastPrompt ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleSend(lastPrompt)}
                    >
                      <RefreshCw className="size-3.5" />
                      <span>重试</span>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setErrorState(null);
                      setStatus("ready");
                    }}
                  >
                    关闭提示
                  </Button>
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* 底部输入区 */}
      <div className="border-t border-line-soft bg-paper px-3.5 py-3">
        <PromptInput
          value={draft}
          onValueChange={setDraft}
          status={status}
          onStop={handleStop}
          onSubmit={(val) => void handleSend(val)}
          stock="paper"
          seed={`global-prompt-input-${role}`}
          className="w-full"
        >
          <PromptInputBody>
            <PromptInputTextarea
              disabled={isExamLocked}
              placeholder={
                isExamLocked
                  ? "限时测验进行中，交卷后恢复提问..."
                  : `结合「${sectionLabel}」向全局个人助手提问（Enter 发送）...`
              }
              aria-label="向全局个人助手提问"
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools>
              <span className="text-xs text-ink-muted">
                {role === "student"
                  ? "跨页助手 · 深度导学请前往「苏格拉底助教」"
                  : "跨页连续会话 · ⌘J 随时呼出或收起"}
              </span>
            </PromptInputTools>
            <PromptInputSubmit disabled={isExamLocked} />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </aside>
  );
}
