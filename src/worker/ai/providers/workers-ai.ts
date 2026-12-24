import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import { estimateTokens, type AIProviderAdapter, type AIProviderInvocationResult } from "../types";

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
        ? "Cloudflare Workers AI binding detected"
        : "Workers AI binding (env.AI) is not attached in this runtime",
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    if (!this.env.AI) {
      throw new Error("Cloudflare Workers AI binding (env.AI) is unavailable");
    }

    const model = request.model || this.defaultModel;
    const raw = (await this.env.AI.run(model, {
      messages: request.messages,
    })) as { response?: string; result?: { response?: string } } | string;

    const reply =
      typeof raw === "string"
        ? raw
        : raw?.response ?? raw?.result?.response ?? "";

    if (!reply) {
      throw new Error("Workers AI returned an empty response");
    }

    const promptTokens = request.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const completionTokens = estimateTokens(reply);

    return {
      reply,
      model,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  }
}
