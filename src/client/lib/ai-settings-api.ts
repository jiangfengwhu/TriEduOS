import type { AIProviderId, AITestConnectionResponse } from "../../shared/types";

const API_BASE =
  (import.meta as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL || "/api";

export type ExternalAIProviderId = Exclude<AIProviderId, "mock">;

export interface AIModelPreset {
  id: string;
  label: string;
}

export const AI_PROVIDER_MODEL_PRESETS: Record<ExternalAIProviderId, ReadonlyArray<AIModelPreset>> =
  {
    openai: [
      { id: "gpt-4o-mini", label: "GPT-4o mini（推荐 · 均衡高速）" },
      { id: "gpt-4o", label: "GPT-4o（旗舰多模态）" },
      { id: "gpt-4.1-mini", label: "GPT-4.1 mini（代码与逻辑）" },
    ],
    gemini: [
      { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash（推荐 · 低延迟）" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash（推理增强）" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro（复杂学科深度）" },
    ],
    anthropic: [
      { id: "claude-3-5-sonnet-latest", label: "Claude 3.5 Sonnet（推荐 · 教学写作）" },
      { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku（极速响应）" },
      { id: "claude-3-7-sonnet-latest", label: "Claude 3.7 Sonnet（深度推理）" },
    ],
    custom: [
      { id: "gpt-4o-mini", label: "gpt-4o-mini（OpenAI 兼容默认）" },
      { id: "deepseek-chat", label: "DeepSeek Chat（兼容接口）" },
      { id: "qwen-plus", label: "Qwen Plus（兼容接口）" },
    ],
  };

export interface AIStatusResponse {
  ready: boolean;
  mode: "live" | "mock";
  source: "school" | "env" | "mock";
  degraded: boolean;
  degradeReason?: string;
  provider: AIProviderId | string;
  model: string;
  schoolConfigured: boolean;
}

export interface SchoolAISettingsView {
  schoolId: string;
  configured: boolean;
  provider: ExternalAIProviderId | string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  keyHint: string;
  isEnabled: boolean;
  lastTestedAt?: string | null;
  lastTestStatus: "" | "ok" | "failed" | string;
  updatedBy?: string | null;
  updatedAt?: string | null;
  effectiveSource: "school" | "env" | "mock";
}

export interface UpsertSchoolAISettingsInput {
  provider: ExternalAIProviderId;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  isEnabled: boolean;
}

export interface TestSchoolAISettingsInput {
  provider: ExternalAIProviderId;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export interface AIDegradationInfo {
  degraded: boolean;
  reason?: string;
  provider?: string;
  model?: string;
}

export class SchoolAISettingsApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "SchoolAISettingsApiError";
    this.status = status;
    this.code = code;
  }
}

async function requestSchoolAIJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers ?? {});
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const obj = parsed as {
      error?: string | { code?: string; message?: string };
      message?: string;
      code?: string;
    } | null;
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    if (obj?.error && typeof obj.error === "object") {
      message = obj.error.message || message;
      code = obj.error.code;
    } else if (typeof obj?.error === "string" && obj.error.trim()) {
      message = obj.error;
      code = obj.code;
    } else if (typeof obj?.message === "string" && obj.message.trim()) {
      message = obj.message;
      code = obj.code;
    }
    throw new SchoolAISettingsApiError(message, res.status, code);
  }
  return parsed as T;
}

export function fetchAIStatus(signal?: AbortSignal): Promise<AIStatusResponse> {
  return requestSchoolAIJson<AIStatusResponse>("/ai/status", {
    method: "GET",
    signal,
  });
}

export function fetchSchoolAISettings(signal?: AbortSignal): Promise<SchoolAISettingsView> {
  return requestSchoolAIJson<SchoolAISettingsView>("/school/ai-settings", {
    method: "GET",
    signal,
  });
}

export function saveSchoolAISettings(
  input: UpsertSchoolAISettingsInput,
): Promise<SchoolAISettingsView> {
  return requestSchoolAIJson<SchoolAISettingsView>("/school/ai-settings", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteSchoolAISettings(): Promise<{ deleted: boolean }> {
  return requestSchoolAIJson<{ deleted: boolean }>("/school/ai-settings", {
    method: "DELETE",
  });
}

export function testSchoolAISettings(
  input: TestSchoolAISettingsInput,
): Promise<AITestConnectionResponse> {
  return requestSchoolAIJson<AITestConnectionResponse>("/school/ai-settings/test", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * 从任意 AI 响应对象中提取统一的降级态可观测元数据。
 */
export function extractAIDegradation(
  res:
    | {
        degraded?: boolean;
        usedFallback?: boolean;
        degradeReason?: string;
        fallbackReason?: string;
        provider?: string;
        model?: string;
      }
    | null
    | undefined,
): AIDegradationInfo | null {
  if (!res) return null;
  const degraded = Boolean(res.degraded || res.usedFallback || res.provider === "mock");
  if (!degraded) return null;
  return {
    degraded: true,
    reason: res.degradeReason || res.fallbackReason || undefined,
    provider: res.provider || undefined,
    model: res.model || undefined,
  };
}
