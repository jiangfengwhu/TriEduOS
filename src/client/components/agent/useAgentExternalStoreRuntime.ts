import {
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type ExternalStoreAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { useMemo, useRef } from "react";
import type {
  AgentContextPayload,
  AgentRunItem,
  AgentRunStepItem,
  AgentSessionItem,
} from "../../../shared/types";
import { isRunActiveStatus } from "../../lib/agent-store";

export interface AgentToolCallSummary {
  id: string;
  toolName: string;
  title: string;
  status: "running" | "completed" | "error";
  durationMs?: number;
  args?: Record<string, unknown>;
  result?: unknown;
}

export interface AgentSourceItem {
  id: string;
  label: string;
  kind: string;
  sublabel?: string;
}

export interface AgentExternalMessage {
  id: string;
  runId: string;
  role: "user" | "assistant";
  createdAt: Date;
  text: string;
  reasoning?: string;
  toolCalls?: AgentToolCallSummary[];
  sources?: AgentSourceItem[];
  isRunning?: boolean;
  runStatus?: AgentRunItem["status"];
  errorMessage?: string | null;
}

/**
 * Extracts reasoning / planning text from run steps for the AI Elements Reasoning block.
 */
export function extractRunReasoning(steps: readonly AgentRunStepItem[]): string {
  const lines: string[] = [];
  for (const step of steps) {
    const stepType = String(step.stepType ?? "");
    const payload = step.payload ?? {};
    const reasoningText =
      typeof payload.reasoning === "string"
        ? payload.reasoning
        : typeof payload.thought === "string"
          ? payload.thought
          : typeof payload.summary === "string" &&
              (stepType === "thinking" || stepType === "plan" || stepType === "status")
            ? payload.summary
            : "";

    if (reasoningText.trim()) {
      lines.push(reasoningText.trim());
    } else if (stepType === "thinking" || stepType === "plan") {
      if (step.title?.trim()) {
        lines.push(step.title.trim());
      }
    }
  }
  return lines.join("\n\n");
}

/**
 * Pairs tool_call and tool_result steps into structured AI Elements Tool call cards.
 */
export function extractRunToolCalls(steps: readonly AgentRunStepItem[]): AgentToolCallSummary[] {
  const calls: AgentToolCallSummary[] = [];
  const byCallId = new Map<string, AgentToolCallSummary>();

  for (const step of steps) {
    const payload = step.payload ?? {};
    const rawToolName =
      typeof payload.toolName === "string" && payload.toolName.trim()
        ? payload.toolName.trim()
        : undefined;
    const rawCallId =
      typeof payload.toolCallId === "string" && payload.toolCallId.trim()
        ? payload.toolCallId.trim()
        : undefined;
    const durationMs =
      typeof payload.durationMs === "number" ? payload.durationMs : undefined;

    if (step.stepType === "tool_call") {
      const id = rawCallId ?? `${step.runId}-tool-${step.seq}`;
      const args =
        payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
          ? (payload.args as Record<string, unknown>)
          : payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
            ? (payload.input as Record<string, unknown>)
            : undefined;
      const entry: AgentToolCallSummary = {
        id,
        toolName: rawToolName ?? step.title,
        title: step.title,
        status: "running",
        durationMs,
        args,
      };
      calls.push(entry);
      byCallId.set(id, entry);
      if (rawToolName && !byCallId.has(`name:${rawToolName}`)) {
        byCallId.set(`name:${rawToolName}`, entry);
      }
    } else if (step.stepType === "tool_result") {
      const isError =
        payload.ok === false ||
        typeof payload.error === "string" ||
        payload.status === "error";
      const matched =
        (rawCallId ? byCallId.get(rawCallId) : undefined) ??
        (rawToolName
          ? [...calls].reverse().find((c) => c.toolName === rawToolName && c.status === "running")
          : undefined);

      const resultData =
        payload.result !== undefined
          ? payload.result
          : payload.output !== undefined
            ? payload.output
            : payload.summary !== undefined
              ? payload.summary
              : payload.error;

      if (matched) {
        matched.status = isError ? "error" : "completed";
        if (durationMs !== undefined) matched.durationMs = durationMs;
        if (resultData !== undefined) matched.result = resultData;
      } else {
        const id = rawCallId ?? `${step.runId}-tool-res-${step.seq}`;
        calls.push({
          id,
          toolName: rawToolName ?? step.title,
          title: step.title,
          status: isError ? "error" : "completed",
          durationMs,
          result: resultData,
        });
      }
    }
  }

  return calls;
}

/**
 * Derives citation/source capsules from structured result cards and attached context entities.
 */
export function extractRunSources(
  run: AgentRunItem,
  context?: AgentContextPayload | null,
): AgentSourceItem[] {
  const sources: AgentSourceItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(run.resultCards)) {
    for (let i = 0; i < run.resultCards.length; i++) {
      const card = run.resultCards[i];
      const title = String(card.title ?? card.name ?? "").trim();
      const kind = String(card.uiComponent ?? card.cardType ?? card.type ?? "card").trim();
      if (!title) continue;
      const key = `card:${kind}:${title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: card.cardId ?? `card-${i}`,
        label: title,
        kind,
        sublabel: typeof card.summary === "string" ? card.summary.slice(0, 60) : undefined,
      });
    }
  }

  if (context?.className) {
    const key = `class:${context.classId ?? context.className}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push({
        id: key,
        label: context.className,
        kind: "class",
      });
    }
  }

  if (context?.studentName) {
    const key = `student:${context.studentId ?? context.studentName}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push({
        id: key,
        label: context.studentName,
        kind: "student",
      });
    }
  }

  if (Array.isArray(context?.entities)) {
    for (const ent of context.entities) {
      const key = `entity:${ent.type}:${ent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: key,
        label: ent.label,
        kind: ent.type,
        sublabel: ent.sublabel,
      });
    }
  }

  return sources.slice(0, 6);
}

export interface CachedRunExternalMessages {
  run: AgentRunItem;
  steps: readonly AgentRunStepItem[] | undefined;
  streamingDraft: string;
  context: AgentContextPayload | null | undefined;
  userMessage: AgentExternalMessage;
  assistantMessage: AgentExternalMessage;
}

const serializedToolArgsCache = new WeakMap<Record<string, unknown>, string>();
const convertedMessageCache = new WeakMap<AgentExternalMessage, ThreadMessageLike>();

/**
 * Serializes tool call args with WeakMap memoization so repeated renders during
 * streaming never re-run JSON.stringify on unchanged historical tool arguments.
 */
export function serializeToolArgs(args?: Record<string, unknown>): string {
  if (!args) return "{}";
  const cached = serializedToolArgsCache.get(args);
  if (cached !== undefined) return cached;
  const serialized = JSON.stringify(args);
  serializedToolArgsCache.set(args, serialized);
  return serialized;
}

/**
 * Projects TriEduOS AgentRunItem[] into an alternating user/assistant message array
 * consumed by `@assistant-ui/react`'s ExternalStoreRuntime.
 * When `cache` is provided, unchanged historical runs reuse previous message references
 * in O(1) without recomputing reasoning, tool calls, or sources.
 */
export function buildAgentExternalMessages(
  runs: readonly AgentRunItem[],
  stepsByRunId: Readonly<Record<string, AgentRunStepItem[]>>,
  streamingDraftByRunId: Readonly<Record<string, string>>,
  context?: AgentContextPayload | null,
  cache?: Map<string, CachedRunExternalMessages>,
): AgentExternalMessage[] {
  const messages: AgentExternalMessage[] = [];
  const activeIds = cache ? new Set<string>() : null;

  for (const run of runs) {
    activeIds?.add(run.id);
    const stepsRef = stepsByRunId[run.id];
    const isActive = isRunActiveStatus(run.status);
    const effectiveStreamingDraft = isActive ? (streamingDraftByRunId[run.id] ?? "") : "";

    const cached = cache?.get(run.id);
    if (
      cached &&
      cached.run === run &&
      cached.steps === stepsRef &&
      cached.streamingDraft === effectiveStreamingDraft &&
      cached.context === context
    ) {
      messages.push(cached.userMessage, cached.assistantMessage);
      continue;
    }

    const createdAt = run.createdAt ? new Date(run.createdAt) : new Date();
    const steps = stepsRef ?? [];

    const userMessage: AgentExternalMessage = {
      id: `${run.id}:user`,
      runId: run.id,
      role: "user",
      createdAt,
      text: run.inputMessage,
    };

    const assistantText = run.finalOutput || effectiveStreamingDraft || "";
    const reasoning = extractRunReasoning(steps);
    const toolCalls = extractRunToolCalls(steps);
    const sources = extractRunSources(run, context);

    const assistantMessage: AgentExternalMessage = {
      id: `${run.id}:assistant`,
      runId: run.id,
      role: "assistant",
      createdAt: run.completedAt ? new Date(run.completedAt) : createdAt,
      text: assistantText,
      reasoning: reasoning || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      sources: sources.length > 0 ? sources : undefined,
      isRunning: isActive,
      runStatus: run.status,
      errorMessage: run.errorMessage,
    };

    cache?.set(run.id, {
      run,
      steps: stepsRef,
      streamingDraft: effectiveStreamingDraft,
      context,
      userMessage,
      assistantMessage,
    });

    messages.push(userMessage, assistantMessage);
  }

  if (cache && activeIds) {
    for (const cachedRunId of cache.keys()) {
      if (!activeIds.has(cachedRunId)) {
        cache.delete(cachedRunId);
      }
    }
  }

  return messages;
}

/**
 * Converts an AgentExternalMessage into `@assistant-ui/react`'s `ThreadMessageLike`.
 */
export function convertAgentExternalMessage(msg: AgentExternalMessage): ThreadMessageLike {
  const cached = convertedMessageCache.get(msg);
  if (cached) return cached;

  if (msg.role === "user") {
    const convertedUser: ThreadMessageLike = {
      id: msg.id,
      role: "user",
      createdAt: msg.createdAt,
      content: [{ type: "text", text: msg.text }],
      metadata: {
        custom: { runId: msg.runId },
      },
    };
    convertedMessageCache.set(msg, convertedUser);
    return convertedUser;
  }

  const contentParts: Array<
    | { type: "reasoning"; text: string }
    | {
        type: "tool-call";
        toolCallId: string;
        toolName: string;
        argsText: string;
        result?: unknown;
        isError?: boolean;
      }
    | { type: "text"; text: string }
    | { type: "source"; sourceType: "url"; id: string; url: string; title?: string }
  > = [];

  if (msg.reasoning) {
    contentParts.push({
      type: "reasoning",
      text: msg.reasoning,
    });
  }

  if (msg.toolCalls) {
    for (const tc of msg.toolCalls) {
      contentParts.push({
        type: "tool-call",
        toolCallId: tc.id,
        toolName: tc.toolName,
        argsText: serializeToolArgs(tc.args),
        result: tc.result,
        isError: tc.status === "error",
      });
    }
  }

  if (msg.text) {
    contentParts.push({
      type: "text",
      text: msg.text,
    });
  }

  if (msg.sources) {
    for (const src of msg.sources) {
      contentParts.push({
        type: "source",
        sourceType: "url",
        id: src.id,
        url: `#context-${encodeURIComponent(src.id)}`,
        title: src.label,
      });
    }
  }

  const status: ThreadMessageLike["status"] = msg.isRunning
    ? { type: "running" }
    : msg.runStatus === "cancelled"
      ? { type: "incomplete", reason: "cancelled" }
      : msg.runStatus === "failed" || msg.runStatus === "timed_out"
        ? { type: "incomplete", reason: "error", error: msg.errorMessage ?? msg.runStatus }
        : { type: "complete", reason: "stop" };

  const convertedAssistant: ThreadMessageLike = {
    id: msg.id,
    role: "assistant",
    createdAt: msg.createdAt,
    content: contentParts.length > 0 ? contentParts : [{ type: "text", text: "" }],
    status,
    metadata: {
      custom: {
        runId: msg.runId,
        runStatus: msg.runStatus,
      },
    },
  };
  convertedMessageCache.set(msg, convertedAssistant);
  return convertedAssistant;
}

export interface UseAgentExternalStoreRuntimeOptions {
  runs: AgentRunItem[];
  stepsByRunId: Record<string, AgentRunStepItem[]>;
  streamingDraftByRunId: Record<string, string>;
  sessions: AgentSessionItem[];
  activeSessionId: string | null;
  sending: boolean;
  loadingSession: boolean;
  latestActiveRunId: string | null;
  agentContext: AgentContextPayload;
  sendMessage: (overrideInput?: string) => Promise<void>;
  cancelRun: (runId: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  startNewSession: () => void;
  archiveSession: (sessionId: string) => Promise<void>;
}

/**
 * Bridges TriEduOS's existing Go `/api/agent/*` SSE runtime (`GlobalAgentProvider`)
 * to `@assistant-ui/react`'s `ExternalStoreRuntime` with zero backend changes.
 */
export function useAgentExternalStoreRuntime({
  runs,
  stepsByRunId,
  streamingDraftByRunId,
  sessions,
  activeSessionId,
  sending,
  loadingSession,
  latestActiveRunId,
  agentContext,
  sendMessage,
  cancelRun,
  selectSession,
  startNewSession,
  archiveSession,
}: UseAgentExternalStoreRuntimeOptions): AssistantRuntime {
  const runMessageCacheRef = useRef<Map<string, CachedRunExternalMessages>>(new Map());
  const messages = useMemo(
    () =>
      buildAgentExternalMessages(
        runs,
        stepsByRunId,
        streamingDraftByRunId,
        agentContext,
        runMessageCacheRef.current,
      ),
    [runs, stepsByRunId, streamingDraftByRunId, agentContext],
  );

  const isRunning = sending || Boolean(latestActiveRunId);

  const adapter: ExternalStoreAdapter<AgentExternalMessage> = useMemo(
    () => ({
      messages,
      isRunning,
      isLoading: loadingSession,
      convertMessage: convertAgentExternalMessage,
      onNew: async (appendMessage: AppendMessage) => {
        const textParts = appendMessage.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .trim();
        if (textParts) {
          await sendMessage(textParts);
        }
      },
      onCancel: async () => {
        if (latestActiveRunId) {
          await cancelRun(latestActiveRunId);
        }
      },
      onReload: async (parentId: string | null) => {
        const targetRun = parentId
          ? runs.find((r) => `${r.id}:user` === parentId || r.id === parentId)
          : runs[runs.length - 1];
        if (targetRun?.inputMessage) {
          await sendMessage(targetRun.inputMessage);
        }
      },
      adapters: {
        threadList: {
          threadId: activeSessionId ?? undefined,
          threads: sessions.map((s) => ({
            id: s.id,
            status: "regular" as const,
            title: s.title,
          })),
          onSwitchToNewThread: () => {
            startNewSession();
          },
          onSwitchToThread: async (threadId: string) => {
            await selectSession(threadId);
          },
          onArchive: async (threadId: string) => {
            await archiveSession(threadId);
          },
        },
      },
    }),
    [
      messages,
      isRunning,
      loadingSession,
      sendMessage,
      cancelRun,
      latestActiveRunId,
      runs,
      activeSessionId,
      sessions,
      startNewSession,
      selectSession,
      archiveSession,
    ],
  );

  return useExternalStoreRuntime(adapter);
}
