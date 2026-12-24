import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import type { Env } from "../../env";
import {
  estimateTokens,
  normalizeBaseUrl,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";

export class GeminiProvider implements AIProviderAdapter {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";
  readonly mode = "external-api" as const;
  readonly defaultModel: string;
  readonly capabilities = {
    chat: true,
    streaming: true,
    systemPrompt: true,
    maxContextTokens: 1000000,
  };

  private readonly apiKey?: string;

  constructor(env: Env) {
    this.apiKey = env.GEMINI_API_KEY?.trim() || undefined;
    this.defaultModel = env.GEMINI_MODEL || "gemini-2.0-flash";
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  isConfiguredForRequest(request: Pick<AIChatRequest, "apiKey" | "baseUrl">): boolean {
    return Boolean(request.apiKey?.trim() || this.apiKey);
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
      reason: configured ? "API key configured" : "GEMINI_API_KEY is not set",
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const apiKey = request.apiKey?.trim() || this.apiKey;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }

    const model = request.model?.trim() || this.defaultModel;
    const systemMessage = request.messages.find((m) => m.role === "system")?.content;
    const contents = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    const baseUrl = request.baseUrl?.trim()
      ? normalizeBaseUrl(request.baseUrl)
      : "https://generativelanguage.googleapis.com/v1beta";
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(systemMessage ? { systemInstruction: { parts: [{ text: systemMessage }] } } : {}),
        contents,
      }),
    });

    if (!response.ok) {
      const errorText = sanitizeSecret(await response.text(), apiKey);
      throw new Error(`Gemini API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const reply =
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("")
        .trim() ?? "";

    if (!reply) {
      throw new Error("Gemini returned an empty response");
    }

    const promptTokens =
      data.usageMetadata?.promptTokenCount ??
      request.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const completionTokens = data.usageMetadata?.candidatesTokenCount ?? estimateTokens(reply);

    return {
      reply,
      model,
      promptTokens,
      completionTokens,
      totalTokens: data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens,
    };
  }
}
