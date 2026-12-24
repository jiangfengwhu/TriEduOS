import type {
  AIChatRequest,
  AIFinishReason,
  AIMessage,
  AIProviderStatus,
  AIToolCall,
  AIToolChoice,
} from "../../../shared/types";
import type { Env } from "../../env";
import { isPlainObject, parseToolCallArguments } from "../react-fallback";
import {
  normalizeBaseUrl,
  sanitizeSecret,
  type AIProviderAdapter,
  type AIProviderInvocationResult,
} from "../types";
import { buildInvocationResult, buildProviderStatus } from "./shared";

type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

function wrapGeminiFunctionResponse(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        return parsed;
      }
    } catch {
      // Fall through to wrapped string
    }
  }
  return { result: content };
}

function serializeGeminiContents(messages: readonly AIMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const message of messages) {
    if (message.role === "system") continue;

    if (message.role === "tool") {
      const part: GeminiPart = {
        functionResponse: {
          name: message.toolName || message.toolCallId || "tool",
          response: wrapGeminiFunctionResponse(message.content),
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === "user" && prev.parts.every((p) => "functionResponse" in p)) {
        prev.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
      continue;
    }

    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const parts: GeminiPart[] = [];
      if (message.content) {
        parts.push({ text: message.content });
      }
      for (const tc of message.toolCalls) {
        parts.push({
          functionCall: {
            name: tc.name,
            args: tc.arguments,
          },
        });
      }
      contents.push({ role: "model", parts });
      continue;
    }

    contents.push({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    });
  }

  return contents;
}

function serializeGeminiToolConfig(toolChoice: AIToolChoice) {
  if (toolChoice === "auto") {
    return { functionCallingConfig: { mode: "AUTO" } };
  }
  if (toolChoice === "none") {
    return { functionCallingConfig: { mode: "NONE" } };
  }
  if (toolChoice === "required") {
    return { functionCallingConfig: { mode: "ANY" } };
  }
  return {
    functionCallingConfig: {
      mode: "ANY",
      allowedFunctionNames: [toolChoice.name],
    },
  };
}

function mapGeminiFinishReason(rawReason: string | undefined, hasToolCalls: boolean): AIFinishReason {
  if (hasToolCalls) return "tool_calls";
  if (rawReason === "MAX_TOKENS") return "length";
  return "stop";
}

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
    toolCalling: true,
    structuredOutput: true,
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
    return buildProviderStatus(this, isDefault, {
      configured: "API key configured",
      unconfigured: "GEMINI_API_KEY is not set",
    });
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const apiKey = request.apiKey?.trim() || this.apiKey;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }

    const model = request.model?.trim() || this.defaultModel;
    const systemMessage = request.messages.find((m) => m.role === "system")?.content;
    const contents = serializeGeminiContents(request.messages);

    const hasTools = Boolean(request.tools && request.tools.length > 0);
    const body: Record<string, unknown> = {
      ...(systemMessage ? { systemInstruction: { parts: [{ text: systemMessage }] } } : {}),
      contents,
    };

    if (hasTools && request.tools) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
      if (request.toolChoice !== undefined) {
        body.toolConfig = serializeGeminiToolConfig(request.toolChoice);
      }
    }

    const baseUrl = request.baseUrl?.trim()
      ? normalizeBaseUrl(request.baseUrl)
      : "https://generativelanguage.googleapis.com/v1beta";
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = sanitizeSecret(await response.text(), apiKey);
      throw new Error(`Gemini API error (${response.status}): ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        finishReason?: string;
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name?: string; args?: unknown };
          }>;
        };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const reply = parts
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    const toolCalls: AIToolCall[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const fc = parts[i]?.functionCall;
      const name = fc?.name?.trim();
      if (!name) continue;
      const parsedArgs = parseToolCallArguments(fc?.args);
      toolCalls.push({
        id: `gemini_tc_${i}_${crypto.randomUUID().slice(0, 8)}`,
        name,
        arguments: parsedArgs.arguments,
        ...(parsedArgs.rawArguments !== undefined ? { rawArguments: parsedArgs.rawArguments } : {}),
      });
    }

    if (!reply && toolCalls.length === 0) {
      throw new Error("Gemini returned an empty response");
    }

    return buildInvocationResult({
      reply,
      model,
      messages: request.messages,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason: mapGeminiFinishReason(candidate?.finishReason, toolCalls.length > 0),
      usage: {
        promptTokens: data.usageMetadata?.promptTokenCount,
        completionTokens: data.usageMetadata?.candidatesTokenCount,
        totalTokens: data.usageMetadata?.totalTokenCount,
      },
    });
  }
}
