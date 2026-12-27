import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import type {
  AIProviderId,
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
  saveClientAISettings,
  streamAgentRunEventsApi,
} from "@/api";
import { StreamAIChatError, streamContextualAIChat, useIsSandbox } from "@/core";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Paper } from "@/components/ui/paper";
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

export interface InlineContextualAgentBarProps {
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
  defaultExpanded?: boolean;
  usePersistentAgent?: boolean;
  initialResultCards?: AgentResultCard[];
  initialPendingActions?: AgentPendingActionItem[];
  initialTraceSteps?: AgentRunStepItem[];
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => boolean | void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
}

interface InlineAIErrorState {
  code?: string;
  message: string;
  status?: number;
  requestId?: string;
}

type InlineAIErrorKind = "exam-locked" | "quota-byok" | "scope-conflict" | "generic";
type ExternalBYOKProvider = Exclude<AIProviderId, "mock">;

export const AGENT_WORKSPACE_ACTION_EVENT = "trieduos:agent-workspace-action";

export interface AgentWorkspaceActionEventDetail {
  kind: string;
  role: WorkspaceRole;
  cardId?: string;
  actionId: string;
  label: string;
  payload: Record<string, unknown>;
}

const BYOK_PROVIDER_OPTIONS: Array<{
  id: ExternalBYOKProvider;
  label: string;
  defaultModel: string;
}> = [
  { id: "openai", label: "OpenAI", defaultModel: "gpt-4o-mini" },
  { id: "gemini", label: "Google Gemini", defaultModel: "gemini-2.0-flash" },
  { id: "anthropic", label: "Anthropic Claude", defaultModel: "claude-3-5-sonnet-latest" },
  { id: "custom", label: "自定义兼容接口", defaultModel: "gpt-4o-mini" },
];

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
    return {
      code: err.code,
      message: err.message || "AI 助教暂时无法连接，请稍后重试。",
      status: err.status,
      requestId: err.requestId,
    };
  }
  if (err && typeof err === "object") {
    const candidate = err as {
      code?: unknown;
      message?: unknown;
      status?: unknown;
      requestId?: unknown;
    };
    return {
      code: typeof candidate.code === "string" ? candidate.code : undefined,
      message:
        typeof candidate.message === "string" && candidate.message.trim()
          ? candidate.message
          : "AI 助教暂时无法连接，请稍后重试。",
      status: typeof candidate.status === "number" ? candidate.status : undefined,
      requestId: typeof candidate.requestId === "string" ? candidate.requestId : undefined,
    };
  }
  return {
    message: "AI 助教暂时无法连接，请稍后重试。",
  };
}

const ROLE_QUICK_PROMPTS: Record<WorkspaceRole, string[]> = {
  teacher: [
    "帮我梳理本节课的 3 个核心教学目标",
    "把今天的作业说明改写成更清晰的课堂板书",
    "给未交作业的同学起草一条温和的家校提醒",
  ],
  student: [
    "用苏格拉底提问一步步带我理解这道二次函数题",
    "把今天的错题整理成 3 条考前避坑便签",
    "帮我安排今晚 45 分钟的高效自习节奏",
  ],
  parent: [
    "用温暖鼓励的口吻解读孩子本周的学习亮点",
    "今晚在家可以和孩子聊哪两个轻松的学习话题？",
    "帮我起草一条给班主任的礼貌请假留言",
  ],
};

export function InlineContextualAgentBar({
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
  defaultExpanded = true,
  usePersistentAgent = true,
  initialResultCards = [],
  initialPendingActions = [],
  initialTraceSteps = [],
  onCardAction,
  onActionUpdated,
}: InlineContextualAgentBarProps) {
  const isSandbox = useIsSandbox();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [draft, setDraft] = useState("");
  const [lastPrompt, setLastPrompt] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [errorState, setErrorState] = useState<InlineAIErrorState | null>(null);
  const [byokFormOpen, setByokFormOpen] = useState(false);
  const [byokProvider, setByokProvider] = useState<ExternalBYOKProvider>("openai");
  const [byokApiKey, setByokApiKey] = useState("");
  const [byokBaseUrl, setByokBaseUrl] = useState("");
  const [byokModel, setByokModel] = useState("gpt-4o-mini");
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [traceSteps, setTraceSteps] = useState<AgentRunStepItem[]>(initialTraceSteps);
  const [resultCards, setResultCards] = useState<AgentResultCard[]>(initialResultCards);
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
      setPendingActions([]);
      setErrorState(null);
      setDraft("");
      setLastPrompt("");
      setByokFormOpen(false);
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
    const saved = loadClientAISettings(userId);
    const active: ExternalBYOKProvider =
      saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
    const cfg = saved.providers[active];
    setByokProvider(active);
    setByokApiKey(cfg?.apiKey ?? "");
    setByokBaseUrl(cfg?.baseUrl ?? "");
    setByokModel(cfg?.model || "gpt-4o-mini");
    setByokFormOpen((prev) => !prev);
    openAISettingsModal("personal");
  }, [userId]);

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
      setPendingActions([]);
      setTurns((prev) => [...prev, userTurn, { id: assistantId, role: "assistant", content: "" }]);
      setDraft("");
      setErrorState(null);
      setByokFormOpen(false);
      setExpanded(true);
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
                ? "AI 助教任务执行超时，已保留部分已生成内容，可点击重试。"
                : "AI 助教任务执行失败，请稍后重试。"),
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
                  "当前查看的孩子与原助教会话不一致，已自动清空旧会话，请点击下方按钮重试当前孩子的提问。",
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

  const handleSaveByokAndRetry = useCallback(() => {
    const trimmedKey = byokApiKey.trim();
    if (!trimmedKey) return;
    const saved = loadClientAISettings(userId);
    saveClientAISettings(
      {
        activeProvider: byokProvider,
        providers: {
          ...saved.providers,
          [byokProvider]: {
            apiKey: trimmedKey,
            model: byokModel.trim() || "gpt-4o-mini",
            baseUrl: byokBaseUrl.trim(),
          },
        },
      },
      userId,
    );
    setByokFormOpen(false);
    setErrorState(null);
    const retryText = lastPrompt || draft.trim();
    if (retryText) {
      void handleSend(retryText);
    }
  }, [byokApiKey, byokBaseUrl, byokModel, byokProvider, draft, handleSend, lastPrompt, userId]);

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
                ? "AI 助教续跑超时，请稍后重试。"
                : "AI 助教续跑失败，请稍后重试。"),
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
        setExpanded(true);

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
                "当前孩子与原助教会话不一致，已自动重置会话，请重新点击该操作。",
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

  const hasInteractiveContent =
    turns.length > 0 ||
    traceSteps.length > 0 ||
    resultCards.length > 0 ||
    pendingActions.length > 0;

  const errorKind = errorState ? classifyInlineAIError(errorState) : null;

  return (
    <Paper
      stock="slip"
      tape="top"
      seed={`inline-agent-${role}`}
      className="w-full p-4 sm:p-5"
      aria-label="嵌入式上下文 AI 助教条"
      data-inline-contextual-ai="true"
    >
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <Sparkles className="size-4 text-marker" />
            <span className="font-hand text-base font-bold text-ink">
              活页 AI 助教 · {sectionLabel}
            </span>
            <Stamp
              text={isSandbox ? "READONLY" : status === "streaming" ? "WRITING" : "AI READY"}
              shape="rect"
              ink={isSandbox ? "ink" : "ink-you"}
              w={82}
              h={30}
              tilt={-2}
              seed="agent-status-stamp"
            />
          </div>

          <div className="flex items-center gap-1.5">
            {hasInteractiveContent ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  handleStop();
                  setSessionId(undefined);
                  setTurns([]);
                  setTraceSteps([]);
                  setResultCards([]);
                  setPendingActions([]);
                  setErrorState(null);
                  setByokFormOpen(false);
                  setInvokingActionId(null);
                }}
              >
                <RotateCcw className="size-3.5" />
                <span>清空便签</span>
              </Button>
            ) : null}
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm">
                {expanded ? (
                  <>
                    <ChevronUp className="size-4" />
                    <span>收起</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="size-4" />
                    <span>展开助教条</span>
                  </>
                )}
              </Button>
            </CollapsibleTrigger>
          </div>
        </div>

        <CollapsibleContent className="mt-3 space-y-3">
          {contextSummary ? (
            <p className="w-full rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-1.5 font-hand text-sm text-ink-you">
              当前上下文：{contextSummary}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2" aria-label="快捷上下文提问">
            {quickPrompts.map((q) => (
              <Button
                key={q}
                type="button"
                variant="outline"
                size="sm"
                className="h-auto whitespace-normal py-1 text-left text-xs"
                onClick={() => {
                  setDraft(q);
                  void handleSend(q);
                }}
              >
                {q}
              </Button>
            ))}
          </div>

          {traceSteps.length > 0 ? (
            <AgentExecutionTrace steps={traceSteps} isRunning={status === "streaming"} />
          ) : null}

          {turns.length > 0 ? (
            <MessageScrollerProvider>
              <MessageScroller className="relative max-h-64 rounded-sm border border-line-soft bg-paper/70 p-3">
                <MessageScrollerViewport>
                  <MessageScrollerContent className="flex flex-col gap-3">
                    {turns.map((turn) => (
                      <MessageScrollerItem key={turn.id}>
                        <BubbleGroup>
                          <Bubble
                            align={turn.role === "user" ? "end" : "start"}
                            variant={turn.role === "user" ? "secondary" : "tinted"}
                            shape={turn.role === "user" ? "cloud" : "note"}
                          >
                            <BubbleContent>
                              {turn.content || "正在结合当前活页上下文思考..."}
                            </BubbleContent>
                          </Bubble>
                        </BubbleGroup>
                      </MessageScrollerItem>
                    ))}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            </MessageScrollerProvider>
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
                    <KeyRound className="mt-0.5 size-4 shrink-0 text-marker" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red" />
                  )}
                  <div className="space-y-1">
                    <p className="font-hand text-sm font-bold text-ink">
                      {errorKind === "exam-locked"
                        ? "限时测验进行中 · AI 助教已锁定"
                        : errorKind === "quota-byok"
                          ? "今日平台 AI 配额已用尽 · 可使用个人 BYOK 密钥恢复"
                          : errorKind === "scope-conflict"
                            ? "当前孩子上下文已切换 · 会话已自动重置"
                            : "AI 助教响应异常"}
                    </p>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {errorKind === "exam-locked"
                        ? errorState.message || EXAM_LOCK_ERROR_MESSAGES["zh-CN"]
                        : errorState.message}
                    </p>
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
                      : errorKind === "quota-byok"
                        ? "BYOK"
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
                ) : errorKind === "quota-byok" ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      data-testid="inline-ai-byok-trigger"
                      onClick={openByokRecovery}
                    >
                      <KeyRound className="size-3.5" />
                      <span>{byokFormOpen ? "收起密钥配置" : "配置个人 BYOK 密钥"}</span>
                    </Button>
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

              {errorKind === "quota-byok" && byokFormOpen ? (
                <div
                  data-testid="inline-ai-byok-form"
                  className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
                >
                  <p className="text-xs text-ink-muted">
                    个人 API Key 仅保存在当前浏览器会话（sessionStorage），退出登录或关闭标签页后自动清除，请求时将自动附带 X-AI-BYOK 恢复流式辅导。
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor={`byok-provider-${role}`} className="text-xs">
                        服务商
                      </Label>
                      <select
                        id={`byok-provider-${role}`}
                        value={byokProvider}
                        onChange={(e) => {
                          const next = e.target.value as ExternalBYOKProvider;
                          setByokProvider(next);
                          const opt = BYOK_PROVIDER_OPTIONS.find((item) => item.id === next);
                          if (opt) setByokModel(opt.defaultModel);
                        }}
                        className="h-8 w-full rounded-sm border border-line bg-paper px-2 text-xs text-ink"
                      >
                        {BYOK_PROVIDER_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`byok-model-${role}`} className="text-xs">
                        模型名称（可选）
                      </Label>
                      <Input
                        id={`byok-model-${role}`}
                        value={byokModel}
                        onChange={(e) => setByokModel(e.target.value)}
                        placeholder="gpt-4o-mini"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor={`byok-key-${role}`} className="text-xs">
                        个人 API Key
                      </Label>
                      <Input
                        id={`byok-key-${role}`}
                        type="password"
                        autoComplete="off"
                        value={byokApiKey}
                        onChange={(e) => setByokApiKey(e.target.value)}
                        placeholder="sk-..."
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor={`byok-baseurl-${role}`} className="text-xs">
                        自定义 Base URL（可选）
                      </Label>
                      <Input
                        id={`byok-baseurl-${role}`}
                        value={byokBaseUrl}
                        onChange={(e) => setByokBaseUrl(e.target.value)}
                        placeholder="https://api.openai.com/v1"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={!byokApiKey.trim()}
                      onClick={handleSaveByokAndRetry}
                    >
                      保存会话密钥并重试
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setByokFormOpen(false)}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <PromptInput
            value={draft}
            onValueChange={setDraft}
            status={status}
            onStop={handleStop}
            onSubmit={(val) => void handleSend(val)}
            stock="paper"
            seed={`prompt-input-${role}`}
            className="w-full"
          >
            <PromptInputBody>
              <PromptInputTextarea
                placeholder={`针对「${sectionLabel}」向活页 AI 助教提问（Enter 发送，Shift+Enter 换行）...`}
                aria-label="向活页 AI 助教提问"
              />
            </PromptInputBody>
            <PromptInputFooter>
              <PromptInputTools>
                <span className="text-xs text-ink-muted">
                  嵌入式纸条 · 仅作用于当前「{sectionLabel}」上下文
                </span>
              </PromptInputTools>
              <PromptInputSubmit />
            </PromptInputFooter>
          </PromptInput>
        </CollapsibleContent>
      </Collapsible>
    </Paper>
  );
}
