/**
 * Headless SSE (Server-Sent Events) stream parser & consumer for TriEduOS AI & Agent endpoints.
 * Zero UI dependencies. Works with POST /api/ai/chat (stream: true) and GET /api/agent/runs/:runId/events.
 */

export interface SSEEventFrame {
  event: string;
  data: string;
  id?: string;
}

export interface StreamAIChatOptions {
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  context?: Record<string, unknown>;
  provider?: string;
  model?: string;
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
  onEvent?: (frame: SSEEventFrame) => void;
  onDone?: (fullText: string) => void;
  onError?: (error: Error) => void;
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
 * Streams a contextual AI chat turn from POST /api/ai/chat with graceful JSON fallback.
 */
export async function streamContextualAIChat(options: StreamAIChatOptions): Promise<string> {
  const { messages, context, provider, model, signal, onToken, onEvent, onDone, onError } = options;

  try {
    const response = await fetch("/api/ai/chat", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify({
        messages,
        stream: true,
        ...(context ? { context } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
      }),
      signal,
    });

    if (!response.ok) {
      let message = `AI 请求失败 (${response.status})`;
      try {
        const errJson = (await response.json()) as { error?: { message?: string; code?: string } };
        if (errJson.error?.message) {
          message = errJson.error.message;
        }
      } catch {
        // ignore JSON parse failure
      }
      throw new Error(message);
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

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let fullText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, remainder } = parseSSEBuffer(buffer);
      buffer = remainder;

      for (const frame of frames) {
        onEvent?.(frame);
        if (frame.event === "error") {
          throw new Error(extractSSETextDelta(frame.data) || "AI 流式响应中断");
        }
        if (frame.data.trim() === "[DONE]" || frame.event === "done") {
          continue;
        }
        const delta = extractSSETextDelta(frame.data);
        if (delta) {
          fullText += delta;
          onToken?.(delta);
        }
      }
    }

    onDone?.(fullText);
    return fullText;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    if (error.name !== "AbortError") {
      onError?.(error);
    }
    throw error;
  }
}
