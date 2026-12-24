import type {
  AIChatRequest,
  AIProviderCapabilities,
  AIProviderId,
  AIProviderStatus,
} from "../../shared/types";

export interface AIProviderInvocationResult {
  reply: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  readonly name: string;
  readonly mode: AIProviderStatus["mode"];
  readonly defaultModel: string;
  readonly capabilities: AIProviderCapabilities;
  isConfigured(): boolean;
  getStatus(isDefault: boolean): AIProviderStatus;
  chat(request: AIChatRequest): Promise<AIProviderInvocationResult>;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Simple cross-script estimate (handles both CJK and Latin reasonably for dev telemetry)
  return Math.max(1, Math.ceil(text.length / 3));
}
