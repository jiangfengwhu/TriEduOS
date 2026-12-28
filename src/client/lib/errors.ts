import { API_ERROR_CODE_SET, type ApiErrorCode } from "../../shared/error-codes";
import type { TranslationDictionary } from "../i18n/types";
import { ApiError } from "./api";

export interface LocalizedErrorInfo {
  message: string;
  requestId?: string;
  status?: number;
  code?: string;
  isQuotaExceeded?: boolean;
}

export const OPEN_AI_SETTINGS_EVENT = "trieduos:open-ai-settings";

export type AISettingsModalTab = "school" | "personal" | "instructions";

let pendingAISettingsTab: AISettingsModalTab | null = null;

export function consumePendingAISettingsTab(): AISettingsModalTab | null {
  const next = pendingAISettingsTab;
  pendingAISettingsTab = null;
  return next;
}

export function isAIDailyQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof ApiError) {
    return error.code === "AI_DAILY_QUOTA_EXCEEDED";
  }
  const candidate = error as { code?: unknown };
  return candidate.code === "AI_DAILY_QUOTA_EXCEEDED";
}

export function openAISettingsModal(tab: AISettingsModalTab = "personal"): void {
  pendingAISettingsTab = tab;
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ tab: AISettingsModalTab }>(OPEN_AI_SETTINGS_EVENT, {
      detail: { tab },
    }),
  );
}

export function extractErrorRequestId(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if (error instanceof ApiError) {
    if (error.requestId && error.requestId.trim()) {
      return error.requestId.trim();
    }
    const detailId = error.details?.requestId;
    if (typeof detailId === "string" && detailId.trim()) {
      return detailId.trim();
    }
    return undefined;
  }
  const candidate = error as { requestId?: unknown; details?: { requestId?: unknown } };
  if (typeof candidate.requestId === "string" && candidate.requestId.trim()) {
    return candidate.requestId.trim();
  }
  if (typeof candidate.details?.requestId === "string" && candidate.details.requestId.trim()) {
    return candidate.details.requestId.trim();
  }
  return undefined;
}

export function getRoleAwareQuotaExceededMessage(
  role: string | undefined,
  t: TranslationDictionary,
): string {
  switch ((role ?? "").toLowerCase()) {
    case "student":
      return t.ai.quotaExceededStudent;
    case "parent":
      return t.ai.quotaExceededParent;
    case "teacher":
      return t.ai.quotaExceededTeacher;
    case "admin":
      return t.ai.quotaExceededAdmin;
    default:
      return t.errors.AI_DAILY_QUOTA_EXCEEDED;
  }
}

export function getLocalizedErrorMessage(
  error: unknown,
  t: TranslationDictionary,
  fallback?: string,
): string {
  if (error instanceof ApiError) {
    if (error.code && API_ERROR_CODE_SET.has(error.code)) {
      return t.errors[error.code as ApiErrorCode];
    }
    if (error.status === 401) return t.errors.UNAUTHORIZED;
    if (error.status === 403) return t.errors.FORBIDDEN;
    if (error.status === 404) return t.errors.NOT_FOUND;
    if (error.status === 408) return t.errors.REQUEST_TIMEOUT;
    if (error.status === 413) return t.errors.FILE_TOO_LARGE;
    if (error.status === 429) return t.errors.RATE_LIMITED;
    if (error.status >= 500) return t.errors.INTERNAL_ERROR;
    return fallback ?? t.errors.GENERIC;
  }

  if (error instanceof TypeError) {
    return t.errors.NETWORK_ERROR;
  }

  return fallback ?? t.errors.GENERIC;
}

export function getLocalizedErrorInfo(
  error: unknown,
  t: TranslationDictionary,
  fallback?: string,
): LocalizedErrorInfo {
  const message = getLocalizedErrorMessage(error, t, fallback);
  const requestId = extractErrorRequestId(error);
  if (error instanceof ApiError) {
    return {
      message,
      requestId,
      status: error.status,
      code: error.code,
      isQuotaExceeded: error.code === "AI_DAILY_QUOTA_EXCEEDED",
    };
  }
  return {
    message,
    requestId,
    isQuotaExceeded: isAIDailyQuotaExceededError(error),
  };
}
