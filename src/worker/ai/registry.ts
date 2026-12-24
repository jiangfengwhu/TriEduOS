import type {
  AIChatRequest,
  AIChatResponse,
  AIMessage,
  AIProviderId,
  AIProvidersResponse,
  AIProviderStatus,
  Locale,
  WorkspaceRole,
} from "../../shared/types";
import type { Env } from "../env";
import { AnthropicProvider } from "./providers/anthropic";
import { GeminiProvider } from "./providers/gemini";
import { MockAIProvider } from "./providers/mock";
import { OpenAIProvider } from "./providers/openai";
import { WorkersAIProvider } from "./providers/workers-ai";
import type { AIProviderAdapter } from "./types";

const VALID_PROVIDER_IDS: readonly AIProviderId[] = [
  "workers-ai",
  "openai",
  "gemini",
  "anthropic",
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

  async chat(request: AIChatRequest): Promise<AIChatResponse> {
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

    if (!adapter.isConfigured()) {
      if (!allowFallback) {
        throw new Error(`AI provider "${requestedProvider}" is not configured`);
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      return {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        sessionId,
        provider: "mock",
        requestedProvider,
        model: fallbackResult.model,
        reply: fallbackResult.reply,
        usedFallback: true,
        fallbackReason: `Provider "${requestedProvider}" is not configured; using safe local fallback.`,
        usage: {
          promptTokens: fallbackResult.promptTokens,
          completionTokens: fallbackResult.completionTokens,
          totalTokens: fallbackResult.totalTokens,
          latencyMs: Math.max(1, Date.now() - startedAt),
        },
        createdAt: new Date().toISOString(),
      };
    }

    try {
      const result = await adapter.chat(normalizedRequest);
      return {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        sessionId,
        provider: adapter.id,
        requestedProvider,
        model: result.model,
        reply: result.reply,
        usedFallback: adapter.id === "mock" && requestedProvider !== "mock",
        usage: {
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          totalTokens: result.totalTokens,
          latencyMs: Math.max(1, Date.now() - startedAt),
        },
        createdAt: new Date().toISOString(),
      };
    } catch (error) {
      if (!allowFallback || adapter.id === "mock") {
        throw error;
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      const reason = error instanceof Error ? error.message : "Provider invocation failed";
      return {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        sessionId,
        provider: "mock",
        requestedProvider,
        model: fallbackResult.model,
        reply: fallbackResult.reply,
        usedFallback: true,
        fallbackReason: `${reason}; switched to safe local fallback.`,
        usage: {
          promptTokens: fallbackResult.promptTokens,
          completionTokens: fallbackResult.completionTokens,
          totalTokens: fallbackResult.totalTokens,
          latencyMs: Math.max(1, Date.now() - startedAt),
        },
        createdAt: new Date().toISOString(),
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
      new MockAIProvider(),
    ],
    configuredDefault,
  );
}
