import { API_ERROR_CODE_SET, type ApiErrorCode } from "../../shared/error-codes";
import type { TranslationDictionary } from "../i18n/types";
import { ApiError } from "./api";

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
