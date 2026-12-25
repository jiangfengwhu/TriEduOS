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

/**
 * Extracts a password reset token from the browser location, preferring URL fragment
 * (`#resetToken=...` or `#token=...`) over legacy query parameters (`?resetToken=...` or `?token=...`).
 */
export function extractResetTokenFromLocation(loc: {
  hash?: string;
  search?: string;
}): string {
  const rawHash = (loc.hash ?? "").trim();
  if (rawHash) {
    const cleanedHash = rawHash.replace(/^#/, "").replace(/^\?/, "");
    const hashParams = new URLSearchParams(cleanedHash);
    const hashToken = (hashParams.get("resetToken") ?? hashParams.get("token") ?? "").trim();
    if (hashToken) {
      return hashToken;
    }
  }

  const rawSearch = (loc.search ?? "").trim();
  if (rawSearch) {
    const searchParams = new URLSearchParams(rawSearch);
    const searchToken = (searchParams.get("resetToken") ?? searchParams.get("token") ?? "").trim();
    if (searchToken) {
      return searchToken;
    }
  }

  return "";
}

/**
 * Strips `resetToken` and `token` from both URL query parameters and hash fragment so
 * plaintext reset credentials do not linger in the address bar or browser history.
 * Returns the cleaned relative URL (pathname + search + hash) if modified, or null if unchanged.
 */
export function stripResetTokenFromURL(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }

  let changed = false;
  if (url.searchParams.has("resetToken")) {
    url.searchParams.delete("resetToken");
    changed = true;
  }
  if (url.searchParams.has("token")) {
    url.searchParams.delete("token");
    changed = true;
  }

  if (url.hash) {
    const cleanedHash = url.hash.replace(/^#/, "").replace(/^\?/, "");
    const hashParams = new URLSearchParams(cleanedHash);
    if (hashParams.has("resetToken") || hashParams.has("token")) {
      hashParams.delete("resetToken");
      hashParams.delete("token");
      const nextHash = hashParams.toString();
      url.hash = nextHash ? `#${nextHash}` : "";
      changed = true;
    }
  }

  if (!changed) {
    return null;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
