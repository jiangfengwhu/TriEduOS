import { useCallback, useRef, useState } from "react";
import { ChevronDown, ChevronUp, RotateCcw, Sparkles } from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunStepItem,
  WorkspaceRole,
} from "@shared/types";
import { createAgentRunApi, streamAgentRunEventsApi } from "@/api";
import { streamContextualAIChat, useIsSandbox } from "@/core";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
import { AgentHitlActionCard } from "./AgentHitlActionCard";

export interface InlineContextualAgentBarProps {
  role: WorkspaceRole;
  sectionLabel: string;
  contextSummary?: string;
  quickPrompts?: string[];
  defaultExpanded?: boolean;
  studentId?: string | null;
  usePersistentAgent?: boolean;
  initialResultCards?: AgentResultCard[];
  initialPendingActions?: AgentPendingActionItem[];
  initialTraceSteps?: AgentRunStepItem[];
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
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
  contextSummary,
  quickPrompts: customQuickPrompts,
  defaultExpanded = true,
  studentId = null,
  usePersistentAgent = false,
  initialResultCards = [],
  initialPendingActions = [],
  initialTraceSteps = [],
  onCardAction,
  onActionUpdated,
}: InlineContextualAgentBarProps) {
  const isSandbox = useIsSandbox();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [traceSteps, setTraceSteps] = useState<AgentRunStepItem[]>(initialTraceSteps);
  const [resultCards, setResultCards] = useState<AgentResultCard[]>(initialResultCards);
  const [pendingActions, setPendingActions] =
    useState<AgentPendingActionItem[]>(initialPendingActions);
  const abortRef = useRef<AbortController | null>(null);

  const quickPrompts =
    customQuickPrompts && customQuickPrompts.length > 0
      ? customQuickPrompts
      : ROLE_QUICK_PROMPTS[role];

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus("ready");
  }, []);

  const handleSend = useCallback(
    async (rawText: string) => {
      const prompt = rawText.trim();
      if (!prompt) return;

      if (isSandbox) {
        setErrorText(
          "当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），AI 实时生成已暂停；登录正式账号即可开启完整 SSE 对话与工具推演。",
        );
        setStatus("error");
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const userTurn: ChatTurn = {
        id: `u-${Date.now()}`,
        role: "user",
        content: prompt,
      };
      const assistantId = `a-${Date.now() + 1}`;
      const historyForApi = [
        ...turns.slice(-6).map((t) => ({ role: t.role, content: t.content })),
        { role: "user" as const, content: prompt },
      ];

      setTurns((prev) => [...prev, userTurn, { id: assistantId, role: "assistant", content: "" }]);
      setDraft("");
      setErrorText(null);
      setExpanded(true);
      setStatus("streaming");

      try {
        if (usePersistentAgent) {
          try {
            const created = await createAgentRunApi({
              sessionId,
              studentId,
              message: prompt,
              locale: "zh-CN",
              allowFallback: true,
            });
            setSessionId(created.session.id);

            await streamAgentRunEventsApi(created.run.id, created.lastSeq ?? 0, {
              signal: controller.signal,
              onDelta: ({ delta }) => {
                setTurns((prev) =>
                  prev.map((item) =>
                    item.id === assistantId ? { ...item, content: item.content + delta } : item,
                  ),
                );
              },
              onStep: (step) => {
                setTraceSteps((prev) =>
                  prev.some((s) => s.id === step.id) ? prev : [...prev, step],
                );
              },
              onSync: ({ run, pendingActions: nextPending }) => {
                if (run.resultCards && run.resultCards.length > 0) {
                  setResultCards(run.resultCards);
                }
                if (nextPending && nextPending.length > 0) {
                  setPendingActions(nextPending);
                }
                if (run.finalOutput) {
                  setTurns((prev) =>
                    prev.map((item) =>
                      item.id === assistantId ? { ...item, content: run.finalOutput } : item,
                    ),
                  );
                }
              },
              onDone: () => {
                setStatus("ready");
              },
            });
            setStatus("ready");
            return;
          } catch (agentErr) {
            if (agentErr instanceof Error && agentErr.name === "AbortError") {
              setStatus("ready");
              return;
            }
            // Fall back to lightweight contextual chat SSE if persistent agent run is unavailable
          }
        }

        await streamContextualAIChat({
          messages: historyForApi,
          context: {
            role,
            section: sectionLabel,
            summary: contextSummary ?? "",
          },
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
        const message = err instanceof Error ? err.message : "AI 助教暂时无法连接，请稍后重试。";
        setErrorText(message);
        setStatus("error");
        setTurns((prev) => prev.filter((item) => item.id !== assistantId || item.content.length > 0));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [contextSummary, isSandbox, role, sectionLabel, sessionId, studentId, turns, usePersistentAgent],
  );

  const handleActionStateUpdate = useCallback(
    (updated: AgentPendingActionItem) => {
      setPendingActions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      onActionUpdated?.(updated);
    },
    [onActionUpdated],
  );

  const hasInteractiveContent =
    turns.length > 0 ||
    traceSteps.length > 0 ||
    resultCards.length > 0 ||
    pendingActions.length > 0;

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
                  setTurns([]);
                  setTraceSteps([]);
                  setResultCards([]);
                  setPendingActions([]);
                  setErrorText(null);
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
              onFollowUp={(prompt) => {
                setDraft(prompt);
                void handleSend(prompt);
              }}
              onCardAction={onCardAction}
            />
          ) : null}

          {pendingActions.length > 0 ? (
            <div className="flex flex-col gap-3" data-agent-hitl-list="true">
              {pendingActions.map((act) => (
                <AgentHitlActionCard
                  key={act.id}
                  action={act}
                  onUpdated={handleActionStateUpdate}
                />
              ))}
            </div>
          ) : null}

          {errorText ? (
            <p role="alert" className="text-sm font-medium text-red">
              {errorText}
            </p>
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
