import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import { estimateTokens, type AIProviderAdapter, type AIProviderInvocationResult } from "../types";

export class AnthropicProvider implements AIProviderAdapter {
  readonly id = "anthropic" as const;
  readonly name = "Anthropic Claude";
  readonly mode = "external-api" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 200000,
  };

  private readonly apiKey?: string;

  constructor(env: Env) {
    this.apiKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
    this.defaultModel = env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest";
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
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
      reason: configured ? "API key configured" : "ANTHROPIC_API_KEY is not set",
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    if (!this.apiKey) {
      throw new Error("ANTHROPIC_API_KEY is not configured");
    }

    const model = request.model || this.defaultModel;
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role,
        content: m.content,
      }));

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        ...(system ? { system } : {}),
        messages,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const reply =
      data.content
        ?.filter((c) => c.type === "text")
        .map((c) => c.text ?? "")
        .join("")
        .trim() ?? "";

    if (!reply) {
      throw new Error("Anthropic returned an empty response");
    }

    const promptTokens =
      data.usage?.input_tokens ??
      request.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const completionTokens = data.usage?.output_tokens ?? estimateTokens(reply);

    return {
      reply,
      model,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  }
}
