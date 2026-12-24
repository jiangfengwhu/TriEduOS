import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  estimateTokens,
  normalizeBaseUrl,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";

export class OpenAIProvider implements AIProviderAdapter {
  readonly id = "openai" as const;
  readonly name = "OpenAI";
  readonly mode = "external-api" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 128000,
  };

  private readonly apiKey?: string;
  private readonly baseUrl: string;

  constructor(env: Env) {
    this.apiKey = env.OPENAI_API_KEY?.trim() || undefined;
    this.baseUrl = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    this.defaultModel = env.OPENAI_MODEL || "gpt-4o-mini";
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  isConfiguredForRequest(request: Pick<AIChatRequest, "apiKey" | "baseUrl">): boolean {
    return Boolean(request.apiKey?.trim() || this.apiKey);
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
      reason: configured ? "API key configured" : "OPENAI_API_KEY is not set",
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const apiKey = request.apiKey?.trim() || this.apiKey;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }

    const baseUrl = request.baseUrl?.trim() ? normalizeBaseUrl(request.baseUrl) : this.baseUrl;
    const endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
    const model = request.model?.trim() || this.defaultModel;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: request.messages,
        temperature: 0.4,
      }),
    });

    if (!response.ok) {
      const errorText = sanitizeSecret(await response.text(), apiKey);
      throw new Error(`OpenAI API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const reply = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!reply) {
      throw new Error("OpenAI returned an empty completion");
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
