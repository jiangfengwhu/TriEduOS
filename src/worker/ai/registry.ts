import type {
  AIChatRequest,
  AIChatResponse,
  AIFinishReason,
  AIMessage,
  AIProviderId,
  AIProvidersResponse,
  AIProviderStatus,
  AITestConnectionRequest,
  AITestConnectionResponse,
  AIToolCall,
  AIToolDefinition,
  AIToolExecutionTraceStep,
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
import { isPlainObject, parseToolCallArguments } from "./react-fallback";
import {
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
  type AIToolExecutor,
} from "./types";

const DEFAULT_MAX_TOOL_STEPS = 5;
const MAX_ALLOWED_TOOL_STEPS = 10;
const DEFAULT_MAX_DUPLICATE_CALLS = 2;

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
    toolTrace?: AIToolExecutionTraceStep[];
    finishReasonOverride?: AIFinishReason;
    usageOverride?: { promptTokens: number; completionTokens: number; totalTokens: number };
  }): AIChatResponse {
    const finishReason = params.finishReasonOverride ?? params.result.finishReason;
    return {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: params.sessionId,
      provider: params.provider,
      requestedProvider: params.requestedProvider,
      model: params.result.model,
      reply: params.result.reply,
      ...(params.result.toolCalls && params.result.toolCalls.length > 0
        ? { toolCalls: params.result.toolCalls }
        : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
      ...(params.toolTrace && params.toolTrace.length > 0 ? { toolTrace: params.toolTrace } : {}),
      usedFallback: params.usedFallback,
      ...(params.fallbackReason !== undefined ? { fallbackReason: params.fallbackReason } : {}),
      usage: {
        promptTokens: params.usageOverride?.promptTokens ?? params.result.promptTokens,
        completionTokens: params.usageOverride?.completionTokens ?? params.result.completionTokens,
        totalTokens: params.usageOverride?.totalTokens ?? params.result.totalTokens,
        latencyMs: Math.max(1, Date.now() - params.startedAt),
      },
      createdAt: new Date().toISOString(),
    };
  }

  private async invokeSingleStep(request: AIChatRequest): Promise<{
    response: AIChatResponse;
    usedReactFallback?: boolean;
  }> {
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
          return {
            response: this.buildChatResponse({
              sessionId,
              provider: "workers-ai",
              requestedProvider,
              result: workersResult,
              usedFallback: true,
              fallbackReason: `Provider "${requestedProvider}" is not configured; fell back to Cloudflare Workers AI.`,
              startedAt,
            }),
            usedReactFallback: workersResult.usedReactFallback,
          };
        } catch {
          // Continue to local mock fallback
        }
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      return {
        response: this.buildChatResponse({
          sessionId,
          provider: "mock",
          requestedProvider,
          result: fallbackResult,
          usedFallback: true,
          fallbackReason: `Provider "${requestedProvider}" is not configured; using safe local fallback.`,
          startedAt,
        }),
        usedReactFallback: fallbackResult.usedReactFallback,
      };
    }

    try {
      const result = await adapter.chat(normalizedRequest);
      return {
        response: this.buildChatResponse({
          sessionId,
          provider: adapter.id,
          requestedProvider,
          result,
          usedFallback: adapter.id === "mock" && requestedProvider !== "mock",
          startedAt,
        }),
        usedReactFallback: result.usedReactFallback,
      };
    } catch (error) {
      const rawReason = error instanceof Error ? error.message : "Provider invocation failed";
      const safeReason = sanitizeSecret(rawReason, request.apiKey);
      if (!allowFallback || adapter.id === "mock") {
        throw new Error(safeReason);
      }
      const fallbackResult = await this.mockProvider.chat(normalizedRequest);
      return {
        response: this.buildChatResponse({
          sessionId,
          provider: "mock",
          requestedProvider,
          result: fallbackResult,
          usedFallback: true,
          fallbackReason: `${safeReason}; switched to safe local fallback.`,
          startedAt,
        }),
        usedReactFallback: fallbackResult.usedReactFallback,
      };
    }
  }

  async chat(request: AIChatRequest): Promise<AIChatResponse> {
    const { response } = await this.invokeSingleStep(request);
    return response;
  }

  async chatWithTools(request: AIChatRequest, executor: AIToolExecutor): Promise<AIChatResponse> {
    if (!request.tools || request.tools.length === 0 || request.toolChoice === "none") {
      return this.chat(request);
    }

    const startedAt = Date.now();
    const locale: Locale = request.locale ?? "zh-CN";
    const sessionId = request.sessionId || `ais_${crypto.randomUUID().slice(0, 12)}`;
    const requestedProvider = request.provider ?? this.defaultProviderId;
    const maxSteps = clampMaxSteps(request);
    const maxDuplicateCalls = clampMaxDuplicateCalls(request);
    const allowedToolsMap = new Map<string, AIToolDefinition>(
      request.tools.map((tool) => [tool.name, tool]),
    );

    const conversationMessages: AIMessage[] = injectK12SystemPrompt(
      request.messages,
      request.role ?? "student",
      locale,
    ).map((m) => ({ ...m }));

    const toolTrace: AIToolExecutionTraceStep[] = [];
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalTokens = 0;
    let lastProvider: AIProviderId = requestedProvider;
    let lastModel = request.model ?? "";
    let usedFallback = false;
    let fallbackReason: string | undefined;
    let lastBatchSignature = "";
    let consecutiveDuplicates = 0;
    let lastPartialReply = "";

    for (let step = 1; step <= maxSteps; step += 1) {
      const stepToolChoice =
        step === 1
          ? request.toolChoice
          : request.toolChoice === "required" ||
              (request.toolChoice && typeof request.toolChoice === "object")
            ? "auto"
            : request.toolChoice;

      const { response: stepResponse, usedReactFallback } = await this.invokeSingleStep({
        ...request,
        sessionId,
        toolChoice: stepToolChoice,
        messages: conversationMessages,
      });

      totalPromptTokens += stepResponse.usage.promptTokens;
      totalCompletionTokens += stepResponse.usage.completionTokens;
      totalTokens += stepResponse.usage.totalTokens;
      lastProvider = stepResponse.provider;
      lastModel = stepResponse.model;
      if (stepResponse.usedFallback) {
        usedFallback = true;
        if (stepResponse.fallbackReason) {
          fallbackReason = sanitizeSecret(stepResponse.fallbackReason, request.apiKey);
        }
      }
      if (stepResponse.reply) {
        lastPartialReply = sanitizeSecret(stepResponse.reply, request.apiKey);
      }

      const toolCalls = stepResponse.toolCalls;
      if (!toolCalls || toolCalls.length === 0) {
        return {
          ...stepResponse,
          sessionId,
          requestedProvider,
          reply: sanitizeSecret(stepResponse.reply, request.apiKey),
          finishReason: stepResponse.finishReason ?? "stop",
          ...(toolTrace.length > 0 ? { toolTrace } : {}),
          usedFallback,
          ...(fallbackReason !== undefined ? { fallbackReason } : {}),
          usage: {
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            totalTokens,
            latencyMs: Math.max(1, Date.now() - startedAt),
          },
        };
      }

      const batchSignature = buildToolBatchSignature(toolCalls);
      if (batchSignature === lastBatchSignature) {
        consecutiveDuplicates += 1;
        if (consecutiveDuplicates >= maxDuplicateCalls) {
          const repeatedNames = [...new Set(toolCalls.map((tc) => tc.name))].join(", ");
          const summaryReply = buildConvergenceSummary({
            reason: "loop_detected",
            locale,
            maxSteps,
            repeatedTools: repeatedNames,
            toolTrace,
            partialReply: lastPartialReply,
          });
          return {
            id: `msg_${crypto.randomUUID().slice(0, 12)}`,
            sessionId,
            provider: lastProvider,
            requestedProvider,
            model: lastModel,
            reply: sanitizeSecret(summaryReply, request.apiKey),
            finishReason: "loop_detected",
            toolTrace,
            usedFallback,
            ...(fallbackReason !== undefined ? { fallbackReason } : {}),
            usage: {
              promptTokens: totalPromptTokens,
              completionTokens: totalCompletionTokens,
              totalTokens,
              latencyMs: Math.max(1, Date.now() - startedAt),
            },
            createdAt: new Date().toISOString(),
          };
        }

        // Inject corrective hint instead of re-executing identical tool call
        conversationMessages.push({
          role: "assistant",
          content: stepResponse.reply,
          toolCalls,
        });
        for (const tc of toolCalls) {
          const duplicateMsg =
            "Duplicate tool call with identical name and arguments detected. Use the existing tool results to produce a final answer, or call a different tool/arguments.";
          toolTrace.push({
            step,
            toolCallId: tc.id,
            toolName: tc.name,
            arguments: tc.arguments,
            error: duplicateMsg,
            durationMs: 0,
            ...(usedReactFallback ? { usedReactFallback: true } : {}),
          });
          conversationMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({
              ok: false,
              error: "DUPLICATE_TOOL_CALL",
              message: duplicateMsg,
            }),
          });
        }
        continue;
      }

      lastBatchSignature = batchSignature;
      consecutiveDuplicates = 0;

      conversationMessages.push({
        role: "assistant",
        content: stepResponse.reply,
        toolCalls,
      });

      for (const tc of toolCalls) {
        const callStartedAt = Date.now();
        const validation = validateToolCall(tc, allowedToolsMap);
        if (!validation.ok) {
          const safeError = sanitizeSecret(validation.message, request.apiKey);
          const errorPayload = JSON.stringify({
            ok: false,
            error: validation.errorType,
            message: safeError,
            ...(validation.details ? { details: validation.details } : {}),
          });
          toolTrace.push({
            step,
            toolCallId: tc.id,
            toolName: tc.name,
            arguments: tc.arguments,
            error: safeError,
            durationMs: Math.max(0, Date.now() - callStartedAt),
            ...(usedReactFallback ? { usedReactFallback: true } : {}),
          });
          conversationMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: errorPayload,
          });
          continue;
        }

        try {
          const rawOutcome = await executor(tc, { step, sessionId });
          const durationMs = Math.max(0, Date.now() - callStartedAt);
          const normalizedOutput =
            typeof rawOutcome === "string"
              ? { output: rawOutcome, isError: false, stopLoop: false }
              : {
                  output: rawOutcome.output,
                  isError: Boolean(rawOutcome.isError),
                  stopLoop: Boolean(rawOutcome.stopLoop),
                };
          const safeOutput = sanitizeSecret(normalizedOutput.output, request.apiKey);

          toolTrace.push({
            step,
            toolCallId: tc.id,
            toolName: tc.name,
            arguments: tc.arguments,
            ...(normalizedOutput.isError ? { error: safeOutput } : { result: safeOutput }),
            durationMs,
            ...(usedReactFallback ? { usedReactFallback: true } : {}),
          });
          conversationMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: safeOutput,
          });

          if (normalizedOutput.stopLoop) {
            return {
              ...stepResponse,
              sessionId,
              requestedProvider,
              reply: sanitizeSecret(stepResponse.reply, request.apiKey),
              finishReason: "tool_calls",
              toolTrace,
              usedFallback,
              ...(fallbackReason !== undefined ? { fallbackReason } : {}),
              usage: {
                promptTokens: totalPromptTokens,
                completionTokens: totalCompletionTokens,
                totalTokens,
                latencyMs: Math.max(1, Date.now() - startedAt),
              },
            };
          }
        } catch (error) {
          const durationMs = Math.max(0, Date.now() - callStartedAt);
          const rawMessage = error instanceof Error ? error.message : "Tool execution failed";
          const safeError = sanitizeSecret(rawMessage, request.apiKey);
          toolTrace.push({
            step,
            toolCallId: tc.id,
            toolName: tc.name,
            arguments: tc.arguments,
            error: safeError,
            durationMs,
            ...(usedReactFallback ? { usedReactFallback: true } : {}),
          });
          conversationMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({
              ok: false,
              error: "TOOL_EXECUTION_ERROR",
              message: safeError,
            }),
          });
        }
      }
    }

    const summaryReply = buildConvergenceSummary({
      reason: "max_steps",
      locale,
      maxSteps,
      toolTrace,
      partialReply: lastPartialReply,
    });

    return {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId,
      provider: lastProvider,
      requestedProvider,
      model: lastModel,
      reply: sanitizeSecret(summaryReply, request.apiKey),
      finishReason: "max_steps",
      toolTrace,
      usedFallback,
      ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      usage: {
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        totalTokens,
        latencyMs: Math.max(1, Date.now() - startedAt),
      },
      createdAt: new Date().toISOString(),
    };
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

function clampMaxSteps(request: AIChatRequest): number {
  const raw = request.toolLoopConfig?.maxSteps ?? request.maxSteps ?? DEFAULT_MAX_TOOL_STEPS;
  const numeric = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_MAX_TOOL_STEPS;
  return Math.min(MAX_ALLOWED_TOOL_STEPS, Math.max(1, numeric));
}

function clampMaxDuplicateCalls(request: AIChatRequest): number {
  const raw = request.toolLoopConfig?.maxDuplicateCalls ?? DEFAULT_MAX_DUPLICATE_CALLS;
  const numeric =
    typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_MAX_DUPLICATE_CALLS;
  return Math.min(5, Math.max(1, numeric));
}

function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`).join(",")}}`;
}

function buildToolBatchSignature(toolCalls: readonly AIToolCall[]): string {
  return toolCalls
    .map((tc) => `${tc.name}:${stableJsonStringify(tc.arguments)}`)
    .sort()
    .join("|");
}

function validateToolCall(
  toolCall: AIToolCall,
  allowedToolsMap: Map<string, AIToolDefinition>,
): { ok: true } | { ok: false; errorType: string; message: string; details?: Record<string, unknown> } {
  const toolDef = allowedToolsMap.get(toolCall.name);
  if (!toolDef) {
    return {
      ok: false,
      errorType: "UNKNOWN_TOOL",
      message: `Tool "${toolCall.name}" is not in the allowed tool list.`,
      details: { allowedTools: [...allowedToolsMap.keys()] },
    };
  }

  if (toolCall.rawArguments !== undefined) {
    const parsed = parseToolCallArguments(toolCall.rawArguments);
    if (!parsed.isValid) {
      return {
        ok: false,
        errorType: "INVALID_ARGUMENTS",
        message: parsed.error || `Tool "${toolCall.name}" received invalid JSON arguments.`,
      };
    }
  }

  if (!isPlainObject(toolCall.arguments)) {
    return {
      ok: false,
      errorType: "INVALID_ARGUMENTS",
      message: `Tool "${toolCall.name}" arguments must be a valid JSON object.`,
    };
  }

  const required = toolDef.parameters.required ?? [];
  const missing = required.filter(
    (key) => !(key in toolCall.arguments) || toolCall.arguments[key] === undefined,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      errorType: "MISSING_REQUIRED_PARAMETERS",
      message: `Tool "${toolCall.name}" is missing required parameters: ${missing.join(", ")}.`,
      details: { missing },
    };
  }

  return { ok: true };
}

function buildConvergenceSummary(params: {
  reason: "max_steps" | "loop_detected";
  locale: Locale;
  maxSteps: number;
  repeatedTools?: string;
  toolTrace: readonly AIToolExecutionTraceStep[];
  partialReply?: string;
}): string {
  const successfulResults = params.toolTrace
    .filter((step) => step.result)
    .map((step) => `- ${step.toolName}: ${(step.result ?? "").slice(0, 160)}`);

  if (params.locale === "en") {
    const header =
      params.reason === "loop_detected"
        ? `Stopped tool execution loop because repeated identical calls were detected (${params.repeatedTools || "unknown tool"}).`
        : `Stopped tool execution after reaching the maximum step limit (${params.maxSteps} steps).`;
    return [
      header,
      params.partialReply ? `Latest model note: ${params.partialReply}` : "",
      successfulResults.length > 0
        ? `Collected tool results:\n${successfulResults.join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const header =
    params.reason === "loop_detected"
      ? `检测到连续重复调用相同工具与参数（${params.repeatedTools || "未知工具"}），已触发防死锁熔断并提前收敛。`
      : `已达到最大工具执行步数上限（${params.maxSteps} 步），已安全终止循环并汇总已有结果。`;

  return [
    header,
    params.partialReply ? `模型最新说明：${params.partialReply}` : "",
    successfulResults.length > 0 ? `已获取的工具结果：\n${successfulResults.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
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
