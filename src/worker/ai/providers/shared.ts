import type {
  AIFinishReason,
  AIMessage,
  AIProviderStatus,
  AIToolCall,
  AIToolChoice,
  AIToolDefinition,
} from "../../../shared/types";
import { parseToolCallArguments } from "../react-fallback";
import {
  estimateTokens,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";

export interface ProviderStatusReasons {
  configured: string;
  unconfigured: string;
}

export function buildProviderStatus(
  adapter: Pick<
    AIProviderAdapter,
    "id" | "name" | "defaultModel" | "mode" | "capabilities" | "isConfigured"
  >,
  isDefault: boolean,
  reasons: ProviderStatusReasons | string,
): AIProviderStatus {
  const configured = adapter.isConfigured();
  const reason =
    typeof reasons === "string"
      ? reasons
      : configured
        ? reasons.configured
        : reasons.unconfigured;

  return {
    id: adapter.id,
    name: adapter.name,
    model: adapter.defaultModel,
    configured,
    healthy: configured,
    isDefault,
    mode: adapter.mode,
    capabilities: adapter.capabilities,
    reason,
  };
}

export function estimatePromptTokens(messages: readonly AIMessage[]): number {
  return messages.reduce((sum, message) => {
    let tokens = estimateTokens(message.content);
    if (message.toolCalls && message.toolCalls.length > 0) {
      tokens += estimateTokens(JSON.stringify(message.toolCalls));
    }
    return sum + tokens;
  }, 0);
}

export interface TokenUsageHints {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export function buildInvocationResult(params: {
  reply: string;
  model: string;
  messages: readonly AIMessage[];
  usage?: TokenUsageHints;
  toolCalls?: AIToolCall[];
  finishReason?: AIFinishReason;
  usedReactFallback?: boolean;
}): AIProviderInvocationResult {
  const promptTokens = params.usage?.promptTokens ?? estimatePromptTokens(params.messages);
  const estimatedCompletion = params.reply
    ? estimateTokens(params.reply)
    : params.toolCalls && params.toolCalls.length > 0
      ? estimateTokens(JSON.stringify(params.toolCalls))
      : 0;
  const completionTokens = params.usage?.completionTokens ?? estimatedCompletion;

  return {
    reply: params.reply,
    model: params.model,
    promptTokens,
    completionTokens,
    totalTokens: params.usage?.totalTokens ?? promptTokens + completionTokens,
    ...(params.toolCalls && params.toolCalls.length > 0 ? { toolCalls: params.toolCalls } : {}),
    ...(params.finishReason !== undefined ? { finishReason: params.finishReason } : {}),
    ...(params.usedReactFallback !== undefined
      ? { usedReactFallback: params.usedReactFallback }
      : {}),
  };
}

export function serializeOpenAITools(tools: readonly AIToolDefinition[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export function serializeOpenAIToolChoice(toolChoice: AIToolChoice) {
  if (typeof toolChoice === "string") {
    return toolChoice;
  }
  return {
    type: "function" as const,
    function: {
      name: toolChoice.name,
    },
  };
}

export function serializeOpenAIMessages(messages: readonly AIMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: message.content || null,
        tool_calls: message.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.rawArguments ?? JSON.stringify(tc.arguments ?? {}),
          },
        })),
      };
    }

    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.toolCallId ?? "",
        ...(message.toolName ? { name: message.toolName } : {}),
        content: message.content,
      };
    }

    return {
      role: message.role,
      content: message.content,
    };
  });
}

function mapOpenAIFinishReason(rawReason: string | undefined, hasToolCalls: boolean): AIFinishReason {
  if (rawReason === "tool_calls" || rawReason === "function_call") return "tool_calls";
  if (rawReason === "length") return "length";
  if (rawReason === "stop") return hasToolCalls ? "tool_calls" : "stop";
  return hasToolCalls ? "tool_calls" : "stop";
}

export interface OpenAICompatibleChatParams {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: readonly AIMessage[];
  tools?: readonly AIToolDefinition[];
  toolChoice?: AIToolChoice;
  errorLabel: string;
  emptyReplyMessage: string;
}

export async function invokeOpenAICompatibleChat(
  params: OpenAICompatibleChatParams,
): Promise<AIProviderInvocationResult> {
  const endpoint = params.baseUrl.endsWith("/chat/completions")
    ? params.baseUrl
    : `${params.baseUrl}/chat/completions`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const hasTools = Boolean(params.tools && params.tools.length > 0);
  const requestBody: Record<string, unknown> = {
    model: params.model,
    messages: serializeOpenAIMessages(params.messages),
    temperature: 0.4,
  };
  if (hasTools && params.tools) {
    requestBody.tools = serializeOpenAITools(params.tools);
    if (params.toolChoice !== undefined) {
      requestBody.tool_choice = serializeOpenAIToolChoice(params.toolChoice);
    }
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = sanitizeSecret(await response.text(), params.apiKey);
    throw new Error(`${params.errorLabel} (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          type?: string;
          function?: {
            name?: string;
            arguments?: string | Record<string, unknown>;
          };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };

  const choice = data.choices?.[0];
  const reply = choice?.message?.content?.trim() ?? "";
  const rawToolCalls = choice?.message?.tool_calls ?? [];
  const toolCalls: AIToolCall[] = [];

  for (let i = 0; i < rawToolCalls.length; i += 1) {
    const tc = rawToolCalls[i];
    const name = tc?.function?.name?.trim();
    if (!name) continue;
    const parsedArgs = parseToolCallArguments(tc.function?.arguments);
    toolCalls.push({
      id: tc.id?.trim() || `openai_tc_${i}_${crypto.randomUUID().slice(0, 8)}`,
      name,
      arguments: parsedArgs.arguments,
      ...(parsedArgs.rawArguments !== undefined ? { rawArguments: parsedArgs.rawArguments } : {}),
    });
  }

  if (!reply && toolCalls.length === 0) {
    throw new Error(params.emptyReplyMessage);
  }

  return buildInvocationResult({
    reply,
    model: params.model,
    messages: params.messages,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    finishReason: mapOpenAIFinishReason(choice?.finish_reason, toolCalls.length > 0),
    usage: {
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
      totalTokens: data.usage?.total_tokens,
    },
  });
}
