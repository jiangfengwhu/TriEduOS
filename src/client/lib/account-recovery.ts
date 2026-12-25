import type { TranslationDictionary } from "../i18n/types";
import { ApiError } from "./api";
import { getLocalizedErrorMessage } from "./errors";

export interface ForgotPasswordErrorClassification {
  kind: "degraded" | "error";
  message: string;
  code?: string;
}

export const DEGRADED_MAIL_ERROR_CODES: ReadonlySet<string> = new Set([
  "MAIL_SERVICE_UNCONFIGURED",
  "MAIL_DELIVERY_FAILED",
]);

/**
 * Classifies an error from POST /api/auth/forgot-password so AuthScreen can render
 * an honest amber degradation notice (with guidance to contact a teacher/admin and use
 * a delegated reset token) rather than a misleading success or generic error banner.
 */
export function classifyForgotPasswordError(
  error: unknown,
  t: TranslationDictionary,
): ForgotPasswordErrorClassification {
  const message = getLocalizedErrorMessage(error, t);
  if (error instanceof ApiError && error.code && DEGRADED_MAIL_ERROR_CODES.has(error.code)) {
    return {
      kind: "degraded",
      message,
      code: error.code,
    };
  }
  return {
    kind: "error",
    message,
    code: error instanceof ApiError ? error.code : undefined,
  };
}
