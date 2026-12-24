import { Bot, Send, Sparkles, User } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AIProviderId, ClientAISettings, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import { getActiveProviderRequestConfig } from "../lib/ai-settings";
import { sendAIChat } from "../lib/api";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  meta?: {
    provider: AIProviderId;
    model: string;
    totalTokens: number;
    latencyMs: number;
    usedFallback: boolean;
  };
}

interface AIChatPanelProps {
  workspaceRole: WorkspaceRole;
  aiSettings: ClientAISettings;
  title: string;
  subtitle: string;
}

export function AIChatPanel({
  workspaceRole,
  aiSettings,
  title,
  subtitle,
}: AIChatPanelProps) {
  const { locale, t } = useI18n();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const showDevMeta = import.meta.env.DEV;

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

  async function submitPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    setError(null);
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    setInput("");
    setLoading(true);

    try {
      const providerConfig = getActiveProviderRequestConfig(aiSettings);
      const response = await sendAIChat({
        provider: providerConfig.provider,
        model: providerConfig.model,
        apiKey: providerConfig.apiKey,
        baseUrl: providerConfig.baseUrl,
        role: workspaceRole,
        locale,
        sessionId,
        messages: nextTurns.map((item) => ({
          role: item.role,
          content: item.content,
        })),
      });

      setSessionId(response.sessionId);
      setTurns((prev) => [
        ...prev,
        {
          id: response.id,
          role: "assistant",
          content: response.reply,
          meta: {
            provider: response.provider,
            model: response.model,
            totalTokens: response.usage.totalTokens,
            latencyMs: response.usage.latencyMs,
            usedFallback: response.usedFallback,
          },
        },
      ]);
    } catch {
      setError(t.ai.errorMessage);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitPrompt(input);
  }

  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>{t.ai.friendlyEngineName}</span>
        </span>
      </div>

      <div className="flex min-h-[280px] max-h-[420px] flex-1 flex-col gap-3 overflow-y-auto p-5">
        {turns.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 py-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
              <Bot className="h-6 w-6" />
            </div>
            <p className="max-w-md text-sm text-slate-600">{emptyState}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void submitPrompt(prompt)}
                  className="rounded-full border border-indigo-200 bg-indigo-50/50 px-3.5 py-1.5 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn) => (
            <div
              key={turn.id}
              className={`flex gap-3 ${turn.role === "user" ? "justify-end" : "justify-start"}`}
            >
              {turn.role === "assistant" && (
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
                  <Bot className="h-4 w-4" />
                </div>
              )}
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                  turn.role === "user"
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-800"
                }`}
              >
                {turn.content}
                {turn.meta && (showDevMeta || turn.meta.usedFallback) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2 text-[11px] text-slate-500">
                    {showDevMeta && (
                      <>
                        <span className="font-mono">{turn.meta.provider}</span>
                        <span>·</span>
                        <span className="font-mono">{turn.meta.model}</span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {t.ai.tokensMeta}: {turn.meta.totalTokens}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {t.ai.latencyMeta}: {turn.meta.latencyMs}ms
                        </span>
                      </>
                    )}
                    {turn.meta.usedFallback && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                        {t.ai.fallbackBadge}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {turn.role === "user" && (
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-700">
                  <User className="h-4 w-4" />
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {error && (
        <div className="mx-5 mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-slate-100 p-4"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={placeholder}
          disabled={loading}
          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          <span>{loading ? t.ai.sending : t.ai.send}</span>
        </button>
      </form>
    </section>
  );
}
