import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  estimateTokens,
  normalizeBaseUrl,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";

export class CustomOpenAIProvider implements AIProviderAdapter {
  readonly id = "custom" as const;
  readonly name = "Custom OpenAI-Compatible";
  readonly mode = "external-api" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 128000,
  };

  private readonly apiKey?: string;
  private readonly baseUrl?: string;

  constructor(env: Env) {
    this.apiKey = env.CUSTOM_AI_API_KEY?.trim() || undefined;
    this.baseUrl = env.CUSTOM_AI_BASE_URL?.trim().replace(/\/+$/, "") || undefined;
    this.defaultModel = env.CUSTOM_AI_MODEL || "gpt-4o-mini";
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  isConfiguredForRequest(request: Pick<AIChatRequest, "apiKey" | "baseUrl">): boolean {
    return Boolean(request.baseUrl?.trim() || this.baseUrl);
  }

  getStatus(isDefault: boolean): AIProviderStatus {
    const configured = this.isConfigured();
    return {
      id: this.id,
      name: this.name,
      model: this.defaultModel,
      configured,
      healthy: configured,
      isDefault,
      mode: this.mode,
      capabilities: this.capabilities,
      reason: configured
        ? "Custom OpenAI-compatible endpoint configured"
        : "Configure Base URL & API Key in AI Settings",
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const rawBaseUrl = request.baseUrl?.trim() || this.baseUrl;
    if (!rawBaseUrl) {
      throw new Error("Custom provider Base URL is not configured");
    }

    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    const endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
    const apiKey = request.apiKey?.trim() || this.apiKey;
    const model = request.model?.trim() || this.defaultModel;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: request.messages,
        temperature: 0.4,
      }),
    });

    if (!response.ok) {
      const errorText = sanitizeSecret(await response.text(), apiKey);
      throw new Error(`Custom LLM API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const reply = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!reply) {
      throw new Error("Custom LLM returned an empty completion");
    }

    const promptTokens =
      data.usage?.prompt_tokens ??
      request.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const completionTokens = data.usage?.completion_tokens ?? estimateTokens(reply);

    return {
      reply,
      model,
      promptTokens,
      completionTokens,
      totalTokens: data.usage?.total_tokens ?? promptTokens + completionTokens,
    };
  }
}
