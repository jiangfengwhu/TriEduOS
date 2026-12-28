/**
 * Headless SSE (Server-Sent Events) stream parser & consumer for TriEduOS AI & Agent endpoints.
 * Zero UI dependencies. Works with POST /api/ai/chat (stream: true) and GET /api/agent/runs/:runId/events.
 */

import type { AgentContextPayload, Locale, WorkspaceRole } from "../../shared/types";
import { isAbortError } from "../lib/abort";
import { API_BASE, notifyUnauthorized } from "../lib/api-config";
import { reportApiError } from "../lib/errorReporter";

export interface SSEEventFrame {
  event: string;
  data: string;
  id?: string;
}

export interface SSEErrorPayload {
  code?: string;
  message?: string;
  requestId?: string;
  details?: Record<string, unknown>;
}

export class StreamAIChatError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    options?: {
      code?: string;
      status?: number;
      requestId?: string;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "StreamAIChatError";
    this.code = options?.code?.trim() || "AI_ERROR";
    this.status = options?.status;
    this.requestId = options?.requestId?.trim() || undefined;
    this.details = options?.details;
  }
}

export interface StreamAIChatOptions {
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  agentContext?: AgentContextPayload;
  /**
   * Legacy fallback context object; automatically normalized into `agentContext` in the outgoing
   * request payload so existing callers never emit an invalid `context` JSON key.
   */
  context?: Record<string, unknown>;
  role?: WorkspaceRole | string;
  locale?: Locale | string;
  studentId?: string;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
  onEvent?: (frame: SSEEventFrame) => void;
  onDone?: (fullText: string) => void;
  onError?: (error: Error) => void;
}

function normalizeLegacyContext(
  legacyContext?: Record<string, unknown>,
  fallbackRole?: WorkspaceRole | string,
): AgentContextPayload | undefined {
  if (!legacyContext) return undefined;
  const rawRole = typeof legacyContext.role === "string" ? legacyContext.role : fallbackRole;
  const role: WorkspaceRole =
    rawRole === "teacher" || rawRole === "student" || rawRole === "parent" ? rawRole : "student";
  const activeTab =
    typeof legacyContext.activeTab === "string" && legacyContext.activeTab.trim()
      ? legacyContext.activeTab.trim()
      : typeof legacyContext.section === "string" && legacyContext.section.trim()
        ? legacyContext.section.trim()
        : "overview";
  const tabLabel =
    typeof legacyContext.tabLabel === "string" && legacyContext.tabLabel.trim()
      ? legacyContext.tabLabel.trim()
      : typeof legacyContext.section === "string" && legacyContext.section.trim()
        ? legacyContext.section.trim()
        : undefined;
  const summary = typeof legacyContext.summary === "string" ? legacyContext.summary : undefined;
  const classId = typeof legacyContext.classId === "string" ? legacyContext.classId : undefined;
  const className =
    typeof legacyContext.className === "string" ? legacyContext.className : undefined;
  const studentId =
    typeof legacyContext.studentId === "string" ? legacyContext.studentId : undefined;
  const studentName =
    typeof legacyContext.studentName === "string" ? legacyContext.studentName : undefined;
  const entities = Array.isArray(legacyContext.entities)
    ? (legacyContext.entities as AgentContextPayload["entities"])
    : undefined;

  return {
    role,
    activeTab,
    ...(tabLabel ? { tabLabel } : {}),
    ...(classId ? { classId } : {}),
    ...(className ? { className } : {}),
    ...(studentId ? { studentId } : {}),
    ...(studentName ? { studentName } : {}),
    ...(entities && entities.length > 0 ? { entities } : {}),
    ...(summary ? { summary } : {}),
  };
}

function defaultErrorCodeForStatus(status: number): string {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "INTERNAL_ERROR";
  return "AI_ERROR";
}

/**
 * Parses a raw SSE text buffer into complete frames and returns any trailing incomplete chunk.
 */
export function parseSSEBuffer(buffer: string): { frames: SSEEventFrame[]; remainder: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const frames: SSEEventFrame[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = "message";
    let id: string | undefined;
    const dataLines: string[] = [];

    for (const rawLine of block.split("\n")) {
      if (rawLine.startsWith(":")) continue; // heartbeat comment
      const colonIdx = rawLine.indexOf(":");
      if (colonIdx === -1) continue;
      const field = rawLine.slice(0, colonIdx).trim();
      const value = rawLine.slice(colonIdx + 1).replace(/^ /, "");
      if (field === "event") {
        event = value || "message";
      } else if (field === "data") {
        dataLines.push(value);
      } else if (field === "id") {
        id = value;
      }
    }

    if (dataLines.length > 0) {
      frames.push({ event, data: dataLines.join("\n"), id });
    }
  }

  return { frames, remainder };
}

/**
 * Reads a raw SSE ReadableStream using `parseSSEBuffer`, handling UTF-8 chunk boundaries,
 * trailing incomplete buffers, and safe `reader.releaseLock()` cleanup.
 */
export async function readSSEStream(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: SSEEventFrame) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, remainder } = parseSSEBuffer(buffer);
      buffer = remainder;
      for (const frame of frames) {
        onFrame(frame);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const { frames } = parseSSEBuffer(`${buffer}\n\n`);
      for (const frame of frames) {
        onFrame(frame);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore releaseLock errors when reader is already detached
    }
  }
}

/**
 * Extracts text delta from a parsed SSE data payload (supports OpenAI-like delta,
 * TriEduOS `{ delta }`, `{ content }`, `{ text }`, or plain text).
 */
export function extractSSETextDelta(rawData: string): string {
  const trimmed = rawData.trim();
  if (!trimmed || trimmed === "[DONE]") return "";
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.delta === "string") return parsed.delta;
    if (typeof parsed.content === "string") return parsed.content;
    if (typeof parsed.text === "string") return parsed.text;
    const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
    if (Array.isArray(choices) && typeof choices[0]?.delta?.content === "string") {
      return choices[0].delta.content;
    }
    return "";
  } catch {
    return rawData;
  }
}

/**
 * Extracts structured error details from an SSE `event: error` frame or JSON error body.
 * Supports `{ error: { code, message, requestId, details } }`, `{ code, message, requestId }`,
 * `{ error: "..." }`, or plain text fallback.
 */
export function extractSSEErrorPayload(rawData: string): SSEErrorPayload | null {
  const trimmed = rawData.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const nested =
      parsed.error && typeof parsed.error === "object"
        ? (parsed.error as Record<string, unknown>)
        : undefined;

    const code =
      typeof nested?.code === "string" && nested.code.trim()
        ? nested.code.trim()
        : typeof parsed.code === "string" && parsed.code.trim()
          ? parsed.code.trim()
          : undefined;

    const message =
      typeof nested?.message === "string" && nested.message.trim()
        ? nested.message.trim()
        : typeof parsed.error === "string" && parsed.error.trim()
          ? parsed.error.trim()
          : typeof parsed.message === "string" && parsed.message.trim()
            ? parsed.message.trim()
            : undefined;

    const requestId =
      typeof nested?.requestId === "string" && nested.requestId.trim()
        ? nested.requestId.trim()
        : typeof parsed.requestId === "string" && parsed.requestId.trim()
          ? parsed.requestId.trim()
          : undefined;

    const details =
      nested?.details && typeof nested.details === "object"
        ? (nested.details as Record<string, unknown>)
        : parsed.details && typeof parsed.details === "object"
          ? (parsed.details as Record<string, unknown>)
          : undefined;

    if (code || message || requestId || details) {
      return { code, message, requestId, details };
    }
    return null;
  } catch {
    return { message: trimmed };
  }
}

/**
 * Streams a contextual AI chat turn from POST /api/ai/chat with graceful JSON fallback.
 */
export async function streamContextualAIChat(options: StreamAIChatOptions): Promise<string> {
  const {
    messages,
    agentContext,
    context,
    role,
    locale,
    studentId,
    provider,
    model,
    apiKey,
    baseUrl,
    signal,
    onToken,
    onEvent,
    onDone,
    onError,
  } = options;

  const startedAt = Date.now();
  let errorReported = false;

  const resolvedAgentContext = agentContext ?? normalizeLegacyContext(context, role);
  const resolvedRole = role ?? resolvedAgentContext?.role;
  const trimmedApiKey = apiKey?.trim() || "";
  const trimmedBaseUrl = baseUrl?.trim() || "";
  const trimmedProvider = provider?.trim() || "";
  const trimmedModel = model?.trim() || "";
  const trimmedLocale = locale?.trim() || "";
  const trimmedStudentId = studentId?.trim() || resolvedAgentContext?.studentId?.trim() || "";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
  };
  // Anti-spoofing guardrail: only declare X-AI-BYOK when caller provides a non-empty apiKey.
  if (trimmedApiKey) {
    headers["X-AI-BYOK"] = "1";
  }

  const chatEndpoint = `${API_BASE}/ai/chat`;

  try {
    const response = await fetch(chatEndpoint, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({
        messages,
        stream: true,
        ...(resolvedRole ? { role: resolvedRole } : {}),
        ...(trimmedLocale ? { locale: trimmedLocale } : {}),
        ...(trimmedStudentId ? { studentId: trimmedStudentId } : {}),
        ...(resolvedAgentContext ? { agentContext: resolvedAgentContext } : {}),
        ...(trimmedProvider ? { provider: trimmedProvider } : {}),
        ...(trimmedModel ? { model: trimmedModel } : {}),
        ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
        ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
      }),
      signal,
    });

    const headerRequestId = response.headers.get("x-request-id")?.trim() || undefined;

    if (!response.ok) {
      let parsedErr: SSEErrorPayload | null = null;
      try {
        const rawBody = await response.text();
        parsedErr = extractSSEErrorPayload(rawBody);
      } catch {
        // ignore body read failure
      }
      const code = parsedErr?.code || defaultErrorCodeForStatus(response.status);
      const message = parsedErr?.message || `AI 请求失败 (${response.status})`;
      const requestId = parsedErr?.requestId || headerRequestId;
      const streamErr = new StreamAIChatError(message, {
        code,
        status: response.status,
        requestId,
        details: parsedErr?.details,
      });
      if (response.status === 401) {
        notifyUnauthorized();
      }
      if (response.status >= 500) {
        reportApiError({
          path: chatEndpoint,
          method: "POST",
          status: response.status,
          code,
          message,
          requestId,
          durationMs: Date.now() - startedAt,
          error: streamErr,
        });
      }
      errorReported = true;
      throw streamErr;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !response.body) {
      const json = (await response.json()) as {
        reply?: string;
        content?: string;
        message?: { content?: string };
      };
      const text = json.reply ?? json.content ?? json.message?.content ?? "";
      if (text) onToken?.(text);
      onDone?.(text);
      return text;
    }

    let fullText = "";

    await readSSEStream(response.body, (frame) => {
      onEvent?.(frame);
      if (frame.event === "error") {
        const parsedErr = extractSSEErrorPayload(frame.data);
        const code = parsedErr?.code || "AI_ERROR";
        const message = parsedErr?.message || "AI 流式响应中断";
        const requestId = parsedErr?.requestId || headerRequestId;
        const streamErr = new StreamAIChatError(message, {
          code,
          status: 502,
          requestId,
          details: parsedErr?.details,
        });
        reportApiError({
          path: chatEndpoint,
          method: "POST",
          status: 502,
          code,
          message,
          requestId,
          durationMs: Date.now() - startedAt,
          error: streamErr,
        });
        errorReported = true;
        throw streamErr;
      }
      if (frame.data.trim() === "[DONE]" || frame.event === "done") {
        return;
      }
      const delta = extractSSETextDelta(frame.data);
      if (delta) {
        fullText += delta;
        onToken?.(delta);
      }
    });

    onDone?.(fullText);
    return fullText;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    if (!isAbortError(error)) {
      if (!errorReported) {
        reportApiError({
          path: chatEndpoint,
          method: "POST",
          code: error instanceof StreamAIChatError ? error.code : "STREAM_ERROR",
          status: error instanceof StreamAIChatError ? error.status : undefined,
          message: error.message || "AI 流式连接异常",
          requestId: error instanceof StreamAIChatError ? error.requestId : undefined,
          durationMs: Date.now() - startedAt,
          error,
        });
      }
      onError?.(error);
    }
    throw error;
  }
}
