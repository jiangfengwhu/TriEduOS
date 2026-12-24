import type {
  AIChatRequest,
  AIFinishReason,
  AIMessage,
  AIProviderStatus,
  AIToolCall,
  AIToolChoice,
} from "../../../shared/types";
import type { Env } from "../../env";
import { parseToolCallArguments } from "../react-fallback";
import {
  normalizeBaseUrl,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";
import { buildInvocationResult, buildProviderStatus } from "./shared";

type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

function serializeAnthropicMessages(messages: readonly AIMessage[]): AnthropicMessage[] {
  const result: AnthropicMessage[] = [];

  for (const message of messages) {
    if (message.role === "system") continue;

    if (message.role === "tool") {
      const toolResultBlock: AnthropicContentBlock = {
        type: "tool_result",
        tool_use_id: message.toolCallId ?? "",
        content: message.content,
      };
      const prev = result[result.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        prev.content.push(toolResultBlock);
      } else {
        result.push({ role: "user", content: [toolResultBlock] });
      }
      continue;
    }

    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const blocks: AnthropicContentBlock[] = [];
      if (message.content) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const tc of message.toolCalls) {
        blocks.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: tc.arguments,
        });
      }
      result.push({ role: "assistant", content: blocks });
      continue;
    }

    if (message.role === "user") {
      const prev = result[result.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        prev.content.push({ type: "text", text: message.content });
      } else {
        result.push({ role: "user", content: message.content });
      }
      continue;
    }

    result.push({
      role: "assistant",
      content: message.content,
    });
  }

  return result;
}

function serializeAnthropicToolChoice(toolChoice: AIToolChoice) {
  if (toolChoice === "auto") return { type: "auto" };
  if (toolChoice === "required") return { type: "any" };
  if (toolChoice === "none") return { type: "none" };
  return { type: "tool", name: toolChoice.name };
}

function mapAnthropicStopReason(stopReason: string | undefined, hasToolCalls: boolean): AIFinishReason {
  if (stopReason === "tool_use") return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "end_turn") return hasToolCalls ? "tool_calls" : "stop";
  return hasToolCalls ? "tool_calls" : "stop";
}

export class AnthropicProvider implements AIProviderAdapter {
  readonly id = "anthropic" as const;
  readonly name = "Anthropic Claude";
  readonly mode = "external-api" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 200000,
    toolCalling: true,
    structuredOutput: true,
  };

  private readonly apiKey?: string;

  constructor(env: Env) {
    this.apiKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
    this.defaultModel = env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest";
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  isConfiguredForRequest(request: Pick<AIChatRequest, "apiKey" | "baseUrl">): boolean {
    return Boolean(request.apiKey?.trim() || this.apiKey);
  }

  getStatus(isDefault: boolean): AIProviderStatus {
    return buildProviderStatus(this, isDefault, {
      configured: "API key configured",
      unconfigured: "ANTHROPIC_API_KEY is not set",
    });
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const apiKey = request.apiKey?.trim() || this.apiKey;
    if (!apiKey) {
      throw new Error("ANTHROPIC_API_KEY is not configured");
    }

    const model = request.model?.trim() || this.defaultModel;
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = serializeAnthropicMessages(request.messages);

    const hasTools = Boolean(request.tools && request.tools.length > 0);
    const body: Record<string, unknown> = {
      model,
      max_tokens: 1024,
      ...(system ? { system } : {}),
      messages,
    };

    if (hasTools && request.tools) {
      body.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
      if (request.toolChoice !== undefined) {
        body.tool_choice = serializeAnthropicToolChoice(request.toolChoice);
      }
    }

    const baseUrl = request.baseUrl?.trim()
      ? normalizeBaseUrl(request.baseUrl)
      : "https://api.anthropic.com/v1";
    const endpoint = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = sanitizeSecret(await response.text(), apiKey);
      throw new Error(`Anthropic API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      stop_reason?: string;
      content?: Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: unknown;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const reply =
      data.content
        ?.filter((c) => c.type === "text")
        .map((c) => c.text ?? "")
        .join("")
        .trim() ?? "";

    const toolCalls: AIToolCall[] = [];
    const blocks = data.content ?? [];
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (block.type !== "tool_use") continue;
      const name = block.name?.trim();
      if (!name) continue;
      const parsedArgs = parseToolCallArguments(block.input);
      toolCalls.push({
        id: block.id?.trim() || `anthropic_tc_${i}_${crypto.randomUUID().slice(0, 8)}`,
        name,
        arguments: parsedArgs.arguments,
        ...(parsedArgs.rawArguments !== undefined ? { rawArguments: parsedArgs.rawArguments } : {}),
      });
    }

    if (!reply && toolCalls.length === 0) {
      throw new Error("Anthropic returned an empty response");
    }

    return buildInvocationResult({
      reply,
      model,
      messages: request.messages,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason: mapAnthropicStopReason(data.stop_reason, toolCalls.length > 0),
      usage: {
        promptTokens: data.usage?.input_tokens,
        completionTokens: data.usage?.output_tokens,
      },
    });
  }
}
