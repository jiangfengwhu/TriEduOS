import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  buildReactPromptMessages,
  isToolProtocolUnsupportedError,
  parseReactResponse,
} from "../react-fallback";
import {
  normalizeBaseUrl,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";
import { buildInvocationResult, buildProviderStatus, invokeOpenAICompatibleChat } from "./shared";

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
    toolCalling: true,
    structuredOutput: true,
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

    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    const apiKey = request.apiKey?.trim() || this.apiKey;
    const model = request.model?.trim() || this.defaultModel;
    const hasTools = Boolean(request.tools && request.tools.length > 0 && request.toolChoice !== "none");

    try {
      return await invokeOpenAICompatibleChat({
        baseUrl,
        apiKey,
        model,
        messages: request.messages,
        tools: request.tools,
        toolChoice: request.toolChoice,
        errorLabel: "Custom LLM API error",
        emptyReplyMessage: "Custom LLM returned an empty completion",
      });
    } catch (error) {
      if (!hasTools || !request.tools || !isToolProtocolUnsupportedError(error)) {
        throw error;
      }

      const reactMessages = buildReactPromptMessages(
        request.messages,
        request.tools,
        request.toolChoice,
      );
      const rawResult = await invokeOpenAICompatibleChat({
        baseUrl,
        apiKey,
        model,
        messages: reactMessages,
        errorLabel: "Custom LLM API error",
        emptyReplyMessage: "Custom LLM returned an empty completion",
      });
      const parsed = parseReactResponse(rawResult.reply);

      return buildInvocationResult({
        reply: parsed.reply,
        model: rawResult.model,
        messages: reactMessages,
        toolCalls: parsed.toolCalls,
        finishReason: parsed.finishReason,
        usedReactFallback: true,
        usage: {
          promptTokens: rawResult.promptTokens,
          completionTokens: rawResult.completionTokens,
          totalTokens: rawResult.totalTokens,
        },
      });
    }
  }
}
