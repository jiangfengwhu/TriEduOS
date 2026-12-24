import type {
  AIChatRequest,
  AIFinishReason,
  AIProviderCapabilities,
  AIProviderId,
  AIProviderStatus,
  AIToolCall,
} from "../../shared/types";

export interface AIToolCallStreamDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

export interface AIToolExecutionResult {
  output: string;
  isError?: boolean;
  /** When true, chatWithTools stops the loop immediately after recording this tool result (e.g. HITL confirmation pause or run cancel). */
  stopLoop?: boolean;
}

export type AIToolExecutor = (
  toolCall: AIToolCall,
  context: { step: number; sessionId: string },
) => Promise<string | AIToolExecutionResult> | string | AIToolExecutionResult;

export interface AIProviderInvocationResult {
  reply: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  toolCalls?: AIToolCall[];
  finishReason?: AIFinishReason;
  usedReactFallback?: boolean;
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  readonly name: string;
  readonly mode: AIProviderStatus["mode"];
  readonly defaultModel: string;
  readonly capabilities: AIProviderCapabilities;
  isConfigured(): boolean;
  isConfiguredForRequest?(request: Pick<AIChatRequest, "apiKey" | "baseUrl">): boolean;
  getStatus(isDefault: boolean): AIProviderStatus;
  chat(request: AIChatRequest): Promise<AIProviderInvocationResult>;
  chatStream?(
    request: AIChatRequest,
    onDelta: (delta: string) => void,
    onToolCallDelta?: (delta: AIToolCallStreamDelta) => void,
  ): Promise<AIProviderInvocationResult>;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Simple cross-script estimate (handles both CJK and Latin reasonably for dev telemetry)
  return Math.max(1, Math.ceil(text.length / 3));
}

export function sanitizeSecret(text: string, secret?: string): string {
  let cleaned = text.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]");
  cleaned = cleaned.replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, "$1[REDACTED]");
  const trimmedSecret = secret?.trim();
  if (trimmedSecret && trimmedSecret.length >= 4) {
    cleaned = cleaned.split(trimmedSecret).join("[REDACTED]");
  }
  return cleaned;
}

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Base URL format. Expected an http:// or https:// URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Base URL must use http:// or https:// protocol.");
  }
  return trimmed.replace(/\/+$/, "");
}
