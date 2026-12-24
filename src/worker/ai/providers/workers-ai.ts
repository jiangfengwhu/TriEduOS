import type { AIChatRequest, AIProviderStatus, AIToolCall } from "../../../shared/types";
import type { Env } from "../../env";
import {
  buildReactPromptMessages,
  isToolProtocolUnsupportedError,
  isWorkersAINativeToolsSupported,
  parseReactResponse,
  parseToolCallArguments,
} from "../react-fallback";
import type { AIProviderAdapter, AIProviderInvocationResult } from "../types";
import {
  buildInvocationResult,
  buildProviderStatus,
  serializeOpenAIMessages,
  serializeOpenAITools,
} from "./shared";

interface WorkersAIToolCallRaw {
  id?: string;
  name?: string;
  arguments?: unknown;
  function?: {
    name?: string;
    arguments?: unknown;
  };
}

interface WorkersAIRawResponse {
  response?: string;
  tool_calls?: WorkersAIToolCallRaw[];
  result?: {
    response?: string;
    tool_calls?: WorkersAIToolCallRaw[];
  };
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function parseWorkersAIToolCalls(rawCalls: WorkersAIToolCallRaw[] | undefined): AIToolCall[] {
  if (!Array.isArray(rawCalls)) return [];
  const parsed: AIToolCall[] = [];
  for (let i = 0; i < rawCalls.length; i += 1) {
    const item = rawCalls[i];
    const name = (item?.name ?? item?.function?.name ?? "").trim();
    if (!name) continue;
    const rawArgs = item?.function ? item.function.arguments : item?.arguments;
    const parsedArgs = parseToolCallArguments(rawArgs);
    parsed.push({
      id: item?.id?.trim() || `workers_tc_${i}_${crypto.randomUUID().slice(0, 8)}`,
      name,
      arguments: parsedArgs.arguments,
      ...(parsedArgs.rawArguments !== undefined ? { rawArguments: parsedArgs.rawArguments } : {}),
    });
  }
  return parsed;
}

export class WorkersAIProvider implements AIProviderAdapter {
  readonly id = "workers-ai" as const;
  readonly name = "Cloudflare Workers AI";
  readonly mode = "cloud-binding" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 8192,
    toolCalling: true,
    structuredOutput: true,
  };

  private readonly env: Env;

  constructor(env: Env) {
    this.env = env;
    this.defaultModel = env.WORKERS_AI_MODEL || "@cf/meta/llama-3.1-8b-instruct";
  }

  isConfigured(): boolean {
    return Boolean(this.env.AI && typeof this.env.AI.run === "function");
  }

  getStatus(isDefault: boolean): AIProviderStatus {
    return buildProviderStatus(this, isDefault, {
      configured: "Cloudflare Workers AI binding detected",
      unconfigured: "Workers AI binding (env.AI) is not attached in this runtime",
    });
  }

  private async runReactFallback(
    model: string,
    request: AIChatRequest,
  ): Promise<AIProviderInvocationResult> {
    if (!this.env.AI) {
      throw new Error("Cloudflare Workers AI binding (env.AI) is unavailable");
    }
    const reactMessages = buildReactPromptMessages(
      request.messages,
      request.tools ?? [],
      request.toolChoice,
    );
    const raw = (await this.env.AI.run(model, {
      messages: reactMessages,
    })) as WorkersAIRawResponse | string;

    const rawText =
      typeof raw === "string"
        ? raw
        : (raw?.response ?? raw?.result?.response ?? "");

    if (!rawText.trim()) {
      throw new Error("Workers AI returned an empty response");
    }

    const parsed = parseReactResponse(rawText);
    const usage = typeof raw === "string" ? undefined : raw?.usage;

    return buildInvocationResult({
      reply: parsed.reply,
      model,
      messages: reactMessages,
      toolCalls: parsed.toolCalls,
      finishReason: parsed.finishReason,
      usedReactFallback: true,
      usage: usage
        ? {
            promptTokens: usage.prompt_tokens,
            completionTokens: usage.completion_tokens,
            totalTokens: usage.total_tokens,
          }
        : undefined,
    });
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    if (!this.env.AI) {
      throw new Error("Cloudflare Workers AI binding (env.AI) is unavailable");
    }

    const model = request.model || this.defaultModel;
    const hasTools = Boolean(request.tools && request.tools.length > 0 && request.toolChoice !== "none");

    if (hasTools && !isWorkersAINativeToolsSupported(model)) {
      return this.runReactFallback(model, request);
    }

    if (hasTools && request.tools) {
      try {
        const raw = (await this.env.AI.run(model, {
          messages: serializeOpenAIMessages(request.messages),
          tools: serializeOpenAITools(request.tools),
        })) as WorkersAIRawResponse | string;

        const reply =
          typeof raw === "string"
            ? raw.trim()
            : (raw?.response ?? raw?.result?.response ?? "").trim();
        const rawToolCalls =
          typeof raw === "string"
            ? undefined
            : (raw?.tool_calls ?? raw?.result?.tool_calls);
        const toolCalls = parseWorkersAIToolCalls(rawToolCalls);

        if (!reply && toolCalls.length === 0) {
          throw new Error("Workers AI returned an empty response");
        }

        const usage = typeof raw === "string" ? undefined : raw?.usage;
        return buildInvocationResult({
          reply,
          model,
          messages: request.messages,
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
          usage: usage
            ? {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
              }
            : undefined,
        });
      } catch (error) {
        if (isToolProtocolUnsupportedError(error)) {
          return this.runReactFallback(model, request);
        }
        throw error;
      }
    }

    const raw = (await this.env.AI.run(model, {
      messages: request.messages,
    })) as WorkersAIRawResponse | string;

    const reply =
      typeof raw === "string"
        ? raw
        : raw?.response ?? raw?.result?.response ?? "";

    if (!reply) {
      throw new Error("Workers AI returned an empty response");
    }

    return buildInvocationResult({
      reply,
      model,
      messages: request.messages,
      finishReason: "stop",
    });
  }
}
