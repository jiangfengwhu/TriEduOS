import type { TranslationDictionary } from "../i18n/types";
import { ApiError } from "./api";

type ErrorCodeKey = keyof TranslationDictionary["errors"];

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<ErrorCodeKey>([
  "GENERIC",
  "NETWORK_ERROR",
  "INVALID_JSON",
  "INVALID_EMAIL",
  "WEAK_PASSWORD",
  "INVALID_NAME",
  "INVALID_ROLE",
  "EMAIL_EXISTS",
  "MISSING_CREDENTIALS",
  "INVALID_CREDENTIALS",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "INVALID_SCORE",
  "INVALID_CODE",
  "EXPIRED_CODE",
  "DEMO_ACCOUNT_RESTRICTED",
  "INVALID_RESET_TOKEN",
  "EXPIRED_RESET_TOKEN",
  "INVALID_CURRENT_PASSWORD",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
]);

export function getLocalizedErrorMessage(
  error: unknown,
  t: TranslationDictionary,
  fallback?: string,
): string {
  if (error instanceof ApiError) {
    if (error.code && KNOWN_ERROR_CODES.has(error.code)) {
      return t.errors[error.code as ErrorCodeKey];
    }
    if (error.status === 401) return t.errors.UNAUTHORIZED;
    if (error.status === 403) return t.errors.FORBIDDEN;
    if (error.status === 404) return t.errors.NOT_FOUND;
    if (error.status === 429) return t.errors.RATE_LIMITED;
    if (error.status >= 500) return t.errors.INTERNAL_ERROR;
    return fallback ?? t.errors.GENERIC;
  }

  if (error instanceof TypeError) {
    return t.errors.NETWORK_ERROR;
  }

  return fallback ?? t.errors.GENERIC;
}
