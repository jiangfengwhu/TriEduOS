import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import type { AIProviderAdapter, AIProviderInvocationResult } from "../types";
import { buildInvocationResult, buildProviderStatus } from "./shared";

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
    return buildProviderStatus(this, isDefault, {
      configured: "Cloudflare Workers AI binding detected",
      unconfigured: "Workers AI binding (env.AI) is not attached in this runtime",
    });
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

    return buildInvocationResult({
      reply,
      model,
      messages: request.messages,
    });
  }
}
