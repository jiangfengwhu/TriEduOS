import type { AIMessage, AIProviderStatus } from "../../../shared/types";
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
  return messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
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
}): AIProviderInvocationResult {
  const promptTokens = params.usage?.promptTokens ?? estimatePromptTokens(params.messages);
  const completionTokens = params.usage?.completionTokens ?? estimateTokens(params.reply);

  return {
    reply: params.reply,
    model: params.model,
    promptTokens,
    completionTokens,
    totalTokens: params.usage?.totalTokens ?? promptTokens + completionTokens,
  };
}

export interface OpenAICompatibleChatParams {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: readonly AIMessage[];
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

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: params.model,
      messages: params.messages,
      temperature: 0.4,
    }),
  });

  if (!response.ok) {
    const errorText = sanitizeSecret(await response.text(), params.apiKey);
    throw new Error(`${params.errorLabel} (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };

  const reply = data.choices?.[0]?.message?.content?.trim() ?? "";
  if (!reply) {
    throw new Error(params.emptyReplyMessage);
  }

  return buildInvocationResult({
    reply,
    model: params.model,
    messages: params.messages,
    usage: {
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
      totalTokens: data.usage?.total_tokens,
    },
  });
}
