import type { AIProviderId, AITestConnectionResponse } from "../../shared/types";
import { ApiError, requestJson, type RequestJsonInit } from "./api";

export type ExternalAIProviderId = Exclude<AIProviderId, "mock">;

export interface AIModelPreset {
  id: string;
  label: string;
}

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

async function requestSchoolAISettings<T>(path: string, init?: RequestJsonInit): Promise<T> {
  try {
    return await requestJson<T>(path, init);
  } catch (err) {
    if (err instanceof ApiError) {
      throw new SchoolAISettingsApiError(err.message, err.status, err.code);
    }
    throw err;
  }
}

export function fetchSchoolAISettings(signal?: AbortSignal): Promise<SchoolAISettingsView> {
  return requestSchoolAISettings<SchoolAISettingsView>("/school/ai-settings", {
    method: "GET",
    signal,
  });
}

export function saveSchoolAISettings(
  input: UpsertSchoolAISettingsInput,
): Promise<SchoolAISettingsView> {
  return requestSchoolAISettings<SchoolAISettingsView>("/school/ai-settings", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function testSchoolAISettings(
  input: TestSchoolAISettingsInput,
): Promise<AITestConnectionResponse> {
  return requestSchoolAISettings<AITestConnectionResponse>("/school/ai-settings/test", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
