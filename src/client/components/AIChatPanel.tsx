import { AlertCircle, Bot, MessageSquarePlus, RotateCcw, Sparkles, Undo2, User } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
  AIProviderId,
  ClientAISettings,
  ParentAIChatContext,
  WorkspaceRole,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import { getActiveProviderRequestConfig } from "../lib/ai-settings";
import { streamAIChat } from "../lib/api";
import { createDeltaBatcher, type DeltaBatcher } from "../lib/rafBatcher";
import { isAbortError } from "../lib/useAsyncResource";
import { ChatComposer } from "./chat/ChatComposer";
import { ThinkingBubble } from "./chat/ThinkingBubble";
import { useChatScroll } from "./chat/useChatScroll";
import { RichContentRenderer } from "./ui/RichContentRenderer";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  failed?: boolean;
  streaming?: boolean;
  stopped?: boolean;
  meta?: {
    provider: AIProviderId;
    model: string;
    totalTokens: number;
    latencyMs: number;
    usedFallback: boolean;
  };
}

interface ChatTurnItemProps {
  turn: ChatTurn;
  isStudent: boolean;
  isParent: boolean;
  loading: boolean;
  stoppedNotice: string;
  fallbackBadge: string;
  sendFailedTag: string;
  retrySendBtn: string;
  restoreDraftBtn: string;
  onRetry: (content: string, turnId: string) => void;
  onRestoreDraft: (turn: ChatTurn) => void;
}

const ChatTurnItem = memo(function ChatTurnItem({
  turn,
  isStudent,
  isParent,
  loading,
  stoppedNotice,
  fallbackBadge,
  sendFailedTag,
  retrySendBtn,
  restoreDraftBtn,
  onRetry,
  onRestoreDraft,
}: ChatTurnItemProps) {
  return (
    <div
      className={`flex gap-3 ${turn.role === "user" ? "justify-end" : "justify-start"}`}
    >
      {turn.role === "assistant" && (
        <div
          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white ${
            isStudent
              ? "bg-emerald-600"
              : isParent
                ? "bg-[var(--role-primary)]"
                : "bg-indigo-600"
          }`}
        >
          <Bot className="h-4 w-4" />
        </div>
      )}
      <div className="max-w-[85%] space-y-1.5">
        <div
          className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
            turn.role === "user"
              ? turn.failed
                ? "border border-rose-300 bg-slate-800 text-white"
                : isParent
                  ? "bg-[var(--parent-accent-bg)] text-white"
                  : "bg-slate-900 text-white"
              : isParent
                ? "border border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-slate-800"
                : "border border-slate-200 bg-slate-50 text-slate-800"
          }`}
        >
          <RichContentRenderer content={turn.content} inverted={turn.role === "user"} />
          {turn.stopped && (
            <p className="mt-2 text-[11px] font-medium text-slate-400">{stoppedNotice}</p>
          )}
          {!isParent && turn.meta?.usedFallback && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2 text-[11px] text-slate-500">
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                {fallbackBadge}
              </span>
            </div>
          )}
        </div>

        {turn.failed && turn.role === "user" && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-rose-600">
              <AlertCircle className="h-3.5 w-3.5" />
              {sendFailedTag}
            </span>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRetry(turn.content, turn.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              {retrySendBtn}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRestoreDraft(turn)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              <Undo2 className="h-3 w-3" />
              {restoreDraftBtn}
            </button>
          </div>
        )}
      </div>
      {turn.role === "user" && (
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-700">
          <User className="h-4 w-4" />
        </div>
      )}
    </div>
  );
});

interface AIChatPanelProps {
  workspaceRole: WorkspaceRole;
  aiSettings: ClientAISettings;
  title: string;
  subtitle: string;
  studentId?: string;
  parentContext?: ParentAIChatContext;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
}

export function AIChatPanel({
  workspaceRole,
  aiSettings,
  title,
  subtitle,
  studentId,
  parentContext,
  initialPrompt,
  onConsumeInitialPrompt,
}: AIChatPanelProps) {
  const { locale, t } = useI18n();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const streamAbortRef = useRef<AbortController | null>(null);
  const deltaBatcherRef = useRef<DeltaBatcher | null>(null);
  const prevStudentIdRef = useRef<string | undefined>(studentId);
  const turnsRef = useRef<ChatTurn[]>(turns);
  turnsRef.current = turns;
  const loadingRef = useRef<boolean>(loading);
  loadingRef.current = loading;

  const isStudent = workspaceRole === "student";
  const isParent = workspaceRole === "parent";
  const accent: "emerald" | "indigo" | "amber" = isStudent
    ? "emerald"
    : isParent
      ? "amber"
      : "indigo";
  const lastTurnLen = turns[turns.length - 1]?.content.length ?? 0;
  const { containerRef, handleScroll, scrollToBottom } = useChatScroll([
    turns.length,
    lastTurnLen,
    loading,
  ]);

  useEffect(() => {
    return () => {
      deltaBatcherRef.current?.cancel();
      deltaBatcherRef.current = null;
      streamAbortRef.current?.abort();
    };
  }, []);

  // Reset conversation when parent switches active child
  useEffect(() => {
    if (prevStudentIdRef.current !== studentId) {
      prevStudentIdRef.current = studentId;
      deltaBatcherRef.current?.cancel();
      deltaBatcherRef.current = null;
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      setTurns([]);
      setSessionId(undefined);
      setError(null);
      setLoading(false);
    }
  }, [studentId]);

  // Prefill prompt when launched from textbook library or other panels
  useEffect(() => {
    if (!initialPrompt) return;
    setInput(initialPrompt);
    onConsumeInitialPrompt?.();
  }, [initialPrompt, onConsumeInitialPrompt]);

  const placeholder =
    workspaceRole === "teacher"
      ? t.ai.chatPlaceholderTeacher
      : workspaceRole === "student"
        ? t.ai.chatPlaceholderStudent
        : t.ai.chatPlaceholderParent;

  const emptyState =
    workspaceRole === "teacher"
      ? t.ai.emptyStateTeacher
      : workspaceRole === "student"
        ? t.ai.emptyStateStudent
        : t.ai.emptyStateParent;

  const quickPrompts =
    workspaceRole === "teacher"
      ? [t.ai.quickPromptTeacher1, t.ai.quickPromptTeacher2]
      : workspaceRole === "student"
        ? [t.ai.quickPromptStudent1, t.ai.quickPromptStudent2]
        : [t.ai.quickPromptParent1, t.ai.quickPromptParent2];

  const handleStop = useCallback(() => {
    deltaBatcherRef.current?.flush();
    streamAbortRef.current?.abort();
  }, []);

  const submitPrompt = useCallback(
    async (promptText: string, retryTurnId?: string) => {
      const trimmed = promptText.trim();
      if (!trimmed || loadingRef.current) return;

      deltaBatcherRef.current?.cancel();
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      setError(null);
      const turnId = retryTurnId ?? `u_${Date.now()}`;
      const assistantTurnId = `a_stream_${Date.now()}`;
      let historyForRequest: ChatTurn[];

      if (retryTurnId) {
        historyForRequest = turnsRef.current.map((item) =>
          item.id === retryTurnId ? { ...item, failed: false } : item,
        );
      } else {
        const userTurn: ChatTurn = {
          id: turnId,
          role: "user",
          content: trimmed,
        };
        historyForRequest = [...turnsRef.current.filter((item) => !item.failed), userTurn];
        setInput("");
      }

      const streamingPlaceholder: ChatTurn = {
        id: assistantTurnId,
        role: "assistant",
        content: "",
        streaming: true,
      };
      setTurns([...historyForRequest, streamingPlaceholder]);

      setLoading(true);
      scrollToBottom("smooth");

      const batcher = createDeltaBatcher((chunk) => {
        setTurns((prev) =>
          prev.map((item) =>
            item.id === assistantTurnId ? { ...item, content: item.content + chunk } : item,
          ),
        );
      });
      deltaBatcherRef.current = batcher;

      try {
        const providerConfig = getActiveProviderRequestConfig(aiSettings);
        const response = await streamAIChat(
          {
            provider: providerConfig.provider,
            model: providerConfig.model,
            apiKey: providerConfig.apiKey,
            baseUrl: providerConfig.baseUrl,
            role: workspaceRole,
            locale,
            sessionId,
            studentId,
            parentContext,
            messages: historyForRequest
              .filter((item) => !item.failed)
              .map((item) => ({
                role: item.role,
                content: item.content,
              })),
          },
          {
            signal: controller.signal,
            onDelta: (delta) => {
              batcher.push(delta);
            },
          },
        );

        batcher.flush();
        setSessionId(response.sessionId);
        setTurns((prev) =>
          prev.map((item) => {
            if (item.id === turnId) return { ...item, failed: false };
            if (item.id === assistantTurnId) {
              return {
                id: response.id,
                role: "assistant",
                content: response.reply,
                streaming: false,
                meta: {
                  provider: response.provider,
                  model: response.model,
                  totalTokens: response.usage.totalTokens,
                  latencyMs: response.usage.latencyMs,
                  usedFallback: response.usedFallback,
                },
              };
            }
            return item;
          }),
        );
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          batcher.flush();
          setTurns((prev) =>
            prev
              .map((item) =>
                item.id === assistantTurnId
                  ? { ...item, streaming: false, stopped: true }
                  : item,
              )
              .filter((item) => !(item.id === assistantTurnId && !item.content.trim())),
          );
        } else {
          batcher.cancel();
          setError(t.ai.errorMessage);
          setTurns((prev) =>
            prev
              .filter((item) => item.id !== assistantTurnId)
              .map((item) => (item.id === turnId ? { ...item, failed: true } : item)),
          );
        }
      } finally {
        if (deltaBatcherRef.current === batcher) {
          deltaBatcherRef.current = null;
        }
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
        }
        setLoading(false);
      }
    },
    [aiSettings, locale, parentContext, scrollToBottom, sessionId, studentId, t.ai.errorMessage, workspaceRole],
  );

  const handleRetryTurn = useCallback(
    (content: string, turnId: string) => {
      void submitPrompt(content, turnId);
    },
    [submitPrompt],
  );

  const handleRestoreDraft = useCallback((turn: ChatTurn) => {
    setInput(turn.content);
    setTurns((prev) => prev.filter((item) => item.id !== turn.id));
    setError(null);
  }, []);

  function handleNewChat() {
    if (loading) return;
    setTurns([]);
    setSessionId(undefined);
    setError(null);
  }

  const hasStreamingContent = turns.some(
    (item) => item.role === "assistant" && item.streaming && item.content.length > 0,
  );

  return (
    <section
      className={`flex flex-col rounded-2xl border bg-white shadow-xs ${
        isParent ? "border-[var(--surface-border)]" : "border-slate-200"
      }`}
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4 ${
          isParent ? "border-[var(--surface-border)]" : "border-slate-100"
        }`}
      >
        <div className="flex items-center gap-2.5">
          <div
            className={`flex h-9 w-9 items-center justify-center rounded-xl ${
              isStudent
                ? "bg-emerald-50 text-emerald-600"
                : isParent
                  ? "bg-[var(--parent-soft-pill)] text-[var(--role-primary)]"
                  : "bg-indigo-50 text-indigo-600"
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {turns.length > 0 && (
            <button
              type="button"
              disabled={loading}
              onClick={handleNewChat}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>{t.ai.newChatBtn}</span>
            </button>
          )}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              isParent
                ? "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)]"
                : "bg-emerald-50 text-emerald-700"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isParent ? "bg-[var(--role-primary)]" : "bg-emerald-500"
              }`}
            />
            <span>{t.ai.friendlyEngineName}</span>
          </span>
        </div>
      </div>

      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex min-h-[280px] max-h-[460px] flex-1 flex-col gap-3 overflow-y-auto p-5"
      >
        {turns.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 py-6 text-center">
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
            <p className="max-w-md text-sm text-slate-600">{emptyState}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void submitPrompt(prompt)}
                  className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                    isStudent
                      ? "border-emerald-200 bg-emerald-50/50 text-emerald-700 hover:bg-emerald-100"
                      : isParent
                        ? "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
                        : "border-indigo-200 bg-indigo-50/50 text-indigo-700 hover:bg-indigo-100"
                  }`}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {turns
              .filter((turn) => !(turn.role === "assistant" && turn.streaming && !turn.content))
              .map((turn) => (
                <ChatTurnItem
                  key={turn.id}
                  turn={turn}
                  isStudent={isStudent}
                  isParent={isParent}
                  loading={loading}
                  stoppedNotice={t.ai.stoppedNotice}
                  fallbackBadge={t.ai.fallbackBadge}
                  sendFailedTag={t.ai.sendFailedTag}
                  retrySendBtn={t.ai.retrySendBtn}
                  restoreDraftBtn={t.ai.restoreDraftBtn}
                  onRetry={handleRetryTurn}
                  onRestoreDraft={handleRestoreDraft}
                />
              ))}
            {loading && !hasStreamingContent && (
              <ThinkingBubble label={t.ai.thinkingLabel} accent={accent} />
            )}
          </>
        )}
      </div>

      {error && (
        <div className="mx-5 mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <ChatComposer
        value={input}
        onChange={setInput}
        onSubmit={() => void submitPrompt(input)}
        onStop={handleStop}
        placeholder={placeholder}
        sendLabel={t.ai.send}
        sendingLabel={t.ai.sending}
        stopLabel={t.ai.stopGenerating}
        hintText={t.ai.composerHint}
        sending={loading}
        accent={accent}
      />
    </section>
  );
}
