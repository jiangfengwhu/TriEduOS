import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  normalizeBaseUrl,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";
import { buildProviderStatus, invokeOpenAICompatibleChat } from "./shared";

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
    toolCalling: true,
    structuredOutput: true,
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
    return buildProviderStatus(this, isDefault, {
      configured: "API key configured",
      unconfigured: "OPENAI_API_KEY is not set",
    });
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const apiKey = request.apiKey?.trim() || this.apiKey;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }

    return invokeOpenAICompatibleChat({
      baseUrl: request.baseUrl?.trim() ? normalizeBaseUrl(request.baseUrl) : this.baseUrl,
      apiKey,
      model: request.model?.trim() || this.defaultModel,
      messages: request.messages,
      tools: request.tools,
      toolChoice: request.toolChoice,
      errorLabel: "OpenAI API error",
      emptyReplyMessage: "OpenAI returned an empty completion",
    });
  }
}
