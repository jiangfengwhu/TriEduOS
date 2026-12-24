import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  normalizeBaseUrl,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";
import { buildProviderStatus, invokeOpenAICompatibleChat } from "./shared";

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
    return buildProviderStatus(this, isDefault, {
      configured: "Custom OpenAI-compatible endpoint configured",
      unconfigured: "Configure Base URL & API Key in AI Settings",
    });
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const rawBaseUrl = request.baseUrl?.trim() || this.baseUrl;
    if (!rawBaseUrl) {
      throw new Error("Custom provider Base URL is not configured");
    }

    return invokeOpenAICompatibleChat({
      baseUrl: normalizeBaseUrl(rawBaseUrl),
      apiKey: request.apiKey?.trim() || this.apiKey,
      model: request.model?.trim() || this.defaultModel,
      messages: request.messages,
      errorLabel: "Custom LLM API error",
      emptyReplyMessage: "Custom LLM returned an empty completion",
    });
  }
}
