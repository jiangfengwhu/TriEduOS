import type {
  AIChatRequest,
  AIChatResponse,
  AIMessage,
  AIProviderId,
  AIProvidersResponse,
  AIProviderStatus,
  AITestConnectionRequest,
  AITestConnectionResponse,
  Locale,
  WorkspaceRole,
} from "../../shared/types";
import type { Env } from "../env";
import { AnthropicProvider } from "./providers/anthropic";
import { CustomOpenAIProvider } from "./providers/custom";
import { GeminiProvider } from "./providers/gemini";
import { MockAIProvider } from "./providers/mock";
import { OpenAIProvider } from "./providers/openai";
import { WorkersAIProvider } from "./providers/workers-ai";
import {
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "./types";

const VALID_PROVIDER_IDS: readonly AIProviderId[] = [
  "workers-ai",
  "openai",
  "gemini",
  "anthropic",
  "custom",
  "mock",
];

export function isValidProviderId(value: string | undefined): value is AIProviderId {
  return Boolean(value && VALID_PROVIDER_IDS.includes(value as AIProviderId));
}

export class AIProviderRegistry {
  private readonly providers: Map<AIProviderId, AIProviderAdapter>;
  private readonly defaultProviderId: AIProviderId;
  private readonly mockProvider: MockAIProvider;

  constructor(adapters: AIProviderAdapter[], defaultProviderId: AIProviderId) {
    this.providers = new Map(adapters.map((a) => [a.id, a]));
    const mock = this.providers.get("mock");
    this.mockProvider = mock instanceof MockAIProvider ? mock : new MockAIProvider();
    if (!this.providers.has("mock")) {
      this.providers.set("mock", this.mockProvider);
    }
    this.defaultProviderId = this.providers.has(defaultProviderId)
      ? defaultProviderId
      : "workers-ai";
  }

  getDefaultProviderId(): AIProviderId {
    return this.defaultProviderId;
  }

  getActiveProviderId(): AIProviderId {
    const preferred = this.providers.get(this.defaultProviderId);
    if (preferred?.isConfigured()) {
      return preferred.id;
    }
    for (const provider of this.providers.values()) {
      if (provider.id !== "mock" && provider.isConfigured()) {
        return provider.id;
      }
    }
    return "mock";
  }

  listProviders(): AIProvidersResponse {
    const providers: AIProviderStatus[] = [];
    for (const adapter of this.providers.values()) {
      providers.push(adapter.getStatus(adapter.id === this.defaultProviderId));
    }
    return {
      defaultProvider: this.defaultProviderId,
      activeProvider: this.getActiveProviderId(),
      providers,
    };
  }

  private prepareChatRequest(request: AIChatRequest): {
    startedAt: number;
    requestedProvider: AIProviderId;
    adapter: AIProviderAdapter;
    allowFallback: boolean;
    sessionId: string;
    normalizedRequest: AIChatRequest;
    isConfigured: boolean;
  } {
    const startedAt = Date.now();
    const requestedProvider = request.provider ?? this.defaultProviderId;
    const adapter = this.providers.get(requestedProvider);
    const allowFallback = request.allowFallback !== false;
    const sessionId = request.sessionId || `ais_${crypto.randomUUID().slice(0, 12)}`;
    const normalizedRequest: AIChatRequest = {
      ...request,
      sessionId,
      messages: injectK12SystemPrompt(
        request.messages,
        request.role ?? "student",
        request.locale ?? "zh-CN",
      ),
    };

    if (!adapter) {
      throw new Error(`Unknown AI provider: ${requestedProvider}`);
    }

    const isConfigured = adapter.isConfiguredForRequest
      ? adapter.isConfiguredForRequest(normalizedRequest)
      : adapter.isConfigured();

    return {
      startedAt,
      requestedProvider,
      adapter,
      allowFallback,
      sessionId,
      normalizedRequest,
      isConfigured,
    };
  }

  private buildChatResponse(params: {
    sessionId: string;
    provider: AIProviderId;
    requestedProvider: AIProviderId;
    result: AIProviderInvocationResult;
    usedFallback: boolean;
    fallbackReason?: string;
    startedAt: number;
  }): AIChatResponse {
    return {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: params.sessionId,
      provider: params.provider,
      requestedProvider: params.requestedProvider,
      model: params.result.model,
      reply: params.result.reply,
      usedFallback: params.usedFallback,
      ...(params.fallbackReason !== undefined ? { fallbackReason: params.fallbackReason } : {}),
      usage: {
        promptTokens: params.result.promptTokens,
        completionTokens: params.result.completionTokens,
        totalTokens: params.result.totalTokens,
        latencyMs: Math.max(1, Date.now() - params.startedAt),
      },
      createdAt: new Date().toISOString(),
    };
  }

  async chat(request: AIChatRequest): Promise<AIChatResponse> {
    const {
      startedAt,
      requestedProvider,
      adapter,
      allowFallback,
      sessionId,
      normalizedRequest,
      isConfigured,
    } = this.prepareChatRequest(request);

    if (!isConfigured) {
      if (!allowFallback) {
        throw new Error(`AI provider "${requestedProvider}" is not configured`);
      }
      const workersAdapter = this.providers.get("workers-ai");
      if (requestedProvider !== "workers-ai" && workersAdapter?.isConfigured()) {
        try {
          const workersResult = await workersAdapter.chat(normalizedRequest);
          return this.buildChatResponse({
            sessionId,
            provider: "workers-ai",
            requestedProvider,
            result: workersResult,
            usedFallback: true,
            fallbackReason: `Provider "${requestedProvider}" is not configured; fell back to Cloudflare Workers AI.`,
            startedAt,
          });
        } catch {
          // Continue to local mock fallback
        }
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      return this.buildChatResponse({
        sessionId,
        provider: "mock",
        requestedProvider,
        result: fallbackResult,
        usedFallback: true,
        fallbackReason: `Provider "${requestedProvider}" is not configured; using safe local fallback.`,
        startedAt,
      });
    }

    try {
      const result = await adapter.chat(normalizedRequest);
      return this.buildChatResponse({
        sessionId,
        provider: adapter.id,
        requestedProvider,
        result,
        usedFallback: adapter.id === "mock" && requestedProvider !== "mock",
        startedAt,
      });
    } catch (error) {
      const rawReason = error instanceof Error ? error.message : "Provider invocation failed";
      const safeReason = sanitizeSecret(rawReason, request.apiKey);
      if (!allowFallback || adapter.id === "mock") {
        throw new Error(safeReason);
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      return this.buildChatResponse({
        sessionId,
        provider: "mock",
        requestedProvider,
        result: fallbackResult,
        usedFallback: true,
        fallbackReason: `${safeReason}; switched to safe local fallback.`,
        startedAt,
      });
    }
  }

  async chatStream(
    request: AIChatRequest,
    onDelta: (delta: string, meta?: { provider: AIProviderId }) => void,
  ): Promise<AIChatResponse> {
    const {
      startedAt,
      requestedProvider,
      adapter,
      allowFallback,
      sessionId,
      normalizedRequest,
      isConfigured,
    } = this.prepareChatRequest(request);

    if (isConfigured && adapter.chatStream) {
      let emitted = false;
      try {
        const result = await adapter.chatStream(normalizedRequest, (chunk) => {
          if (chunk) {
            emitted = true;
            onDelta(chunk, { provider: adapter.id });
          }
        });
        if (!emitted && result.reply) {
          emitTextInChunks(result.reply, (chunk) => onDelta(chunk, { provider: adapter.id }));
        }
        return this.buildChatResponse({
          sessionId,
          provider: adapter.id,
          requestedProvider,
          result,
          usedFallback: adapter.id === "mock" && requestedProvider !== "mock",
          startedAt,
        });
      } catch (error) {
        const rawReason = error instanceof Error ? error.message : "Provider invocation failed";
        const safeReason = sanitizeSecret(rawReason, request.apiKey);
        if (emitted || !allowFallback || adapter.id === "mock") {
          throw new Error(safeReason);
        }
        const fallbackResult = await this.mockProvider.chat(normalizedRequest);
        emitTextInChunks(fallbackResult.reply, (chunk) => onDelta(chunk, { provider: "mock" }));
        return this.buildChatResponse({
          sessionId,
          provider: "mock",
          requestedProvider,
          result: fallbackResult,
          usedFallback: true,
          fallbackReason: `${safeReason}; switched to safe local fallback.`,
          startedAt,
        });
      }
    }

    const response = await this.chat(request);
    emitTextInChunks(response.reply, (chunk) => onDelta(chunk, { provider: response.provider }));
    return response;
  }

  async testConnection(request: AITestConnectionRequest): Promise<AITestConnectionResponse> {
    const startedAt = Date.now();
    const adapter = this.providers.get(request.provider);
    if (!adapter) {
      return {
        ok: false,
        provider: request.provider,
        model: request.model || "",
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: `Unknown AI provider: ${request.provider}`,
      };
    }

    const model = request.model?.trim() || adapter.defaultModel;
    const isConfigured = adapter.isConfiguredForRequest
      ? adapter.isConfiguredForRequest(request)
      : adapter.isConfigured();

    if (!isConfigured) {
      return {
        ok: false,
        provider: request.provider,
        model,
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: `AI provider "${request.provider}" is not configured`,
      };
    }

    try {
      const result = await adapter.chat({
        provider: request.provider,
        model,
        apiKey: request.apiKey,
        baseUrl: request.baseUrl,
        allowFallback: false,
        messages: [{ role: "user", content: "Reply with OK." }],
      });
      return {
        ok: true,
        provider: request.provider,
        model: result.model,
        latencyMs: Math.max(1, Date.now() - startedAt),
        message: result.reply.slice(0, 120),
      };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "Connection test failed";
      return {
        ok: false,
        provider: request.provider,
        model,
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: sanitizeSecret(rawMessage, request.apiKey),
      };
    }
  }
}

function injectK12SystemPrompt(
  messages: AIMessage[],
  role: WorkspaceRole,
  locale: Locale,
): AIMessage[] {
  if (messages.some((m) => m.role === "system")) {
    return messages;
  }

  const languageDirective =
    locale === "zh-CN"
      ? "Respond in clear, encouraging Simplified Chinese."
      : "Respond in clear, encouraging English.";

  const roleDirective: Record<WorkspaceRole, string> = {
    teacher:
      "You are TriEduOS Teacher Copilot, assisting K12 educators with lesson design, differentiated exercises, grading rubrics, and class management.",
    student:
      "You are TriEduOS AI Tutor for K12 students. Guide students step-by-step with Socratic hints instead of simply giving away final answers.",
    parent:
      "You are TriEduOS Parent Advisor, helping parents understand learning progress and offering constructive, stress-free home support tips.",
  };

  return [
    { role: "system", content: `${roleDirective[role]} ${languageDirective}` },
    ...messages,
  ];
}

export function emitTextInChunks(text: string, onDelta: (delta: string) => void, chunkSize = 24): void {
  if (!text) return;
  for (let i = 0; i < text.length; i += chunkSize) {
    onDelta(text.slice(i, i + chunkSize));
  }
}

export function createAIRegistry(env: Env): AIProviderRegistry {
  const configuredDefault = isValidProviderId(env.AI_DEFAULT_PROVIDER)
    ? env.AI_DEFAULT_PROVIDER
    : "workers-ai";

  return new AIProviderRegistry(
    [
      new WorkersAIProvider(env),
      new OpenAIProvider(env),
      new GeminiProvider(env),
      new AnthropicProvider(env),
      new CustomOpenAIProvider(env),
      new MockAIProvider(),
    ],
    configuredDefault,
  );
}
