import type { HomeSchoolThreadMessage, Locale } from "../../shared/types";
import { getUploadRule, validateUploadFile } from "../../shared/upload-rules";

const TRANSLATABLE_LETTER_RE = /[\u4e00-\u9fffA-Za-z]/;
const AUTO_TRANSLATE_STORAGE_PREFIX = "trieduos.messaging.autoTranslate.";

/**
 * Detects whether a message is predominantly Chinese ("zh-CN") or English ("en").
 * Handles mixed sentences (e.g. Chinese text containing English course names or numbers)
 * by measuring CJK character ratio against total CJK + Latin characters.
 */
export function detectMessageSourceLocale(text: string): Locale {
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g);
  const latinMatches = text.match(/[A-Za-z]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinCount = latinMatches ? latinMatches.length : 0;

  if (cjkCount === 0) return "en";
  if (latinCount === 0) return "zh-CN";

  const totalLetters = cjkCount + latinCount;
  // A Chinese sentence with a few English words (e.g. "今天 Unit 3 测验不错") has >= 20% CJK characters
  return cjkCount / totalLetters >= 0.2 ? "zh-CN" : "en";
}

/**
 * Resolves the default translation target locale:
 * - If the message source language differs from the current UI locale, translate INTO the UI locale.
 * - If the message is already in the UI locale, translate into the opposite locale.
 */
export function resolveDefaultTranslationTargetLocale(text: string, uiLocale: Locale): Locale {
  const sourceLocale = detectMessageSourceLocale(text);
  if (sourceLocale !== uiLocale) {
    return uiLocale;
  }
  return uiLocale === "zh-CN" ? "en" : "zh-CN";
}

/**
 * Determines whether an incoming message should be automatically translated
 * when the thread-level auto-translate toggle is enabled.
 * Only returns true for non-self, non-recalled, non-blank messages whose
 * detected source language differs from the current UI locale.
 */
export function shouldAutoTranslateMessage(
  msg: Pick<HomeSchoolThreadMessage, "body" | "isRecalled">,
  uiLocale: Locale,
  isMine: boolean,
): boolean {
  if (isMine || msg.isRecalled) {
    return false;
  }
  const trimmed = (msg.body ?? "").trim();
  if (!trimmed || !TRANSLATABLE_LETTER_RE.test(trimmed)) {
    return false;
  }
  return detectMessageSourceLocale(trimmed) !== uiLocale;
}

export function getAutoTranslateStorageKey(userId?: string | null): string {
  const normalized = (userId ?? "").trim() || "default";
  return `${AUTO_TRANSLATE_STORAGE_PREFIX}${normalized}`;
}

export function loadAutoTranslatePreference(userId?: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(getAutoTranslateStorageKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function saveAutoTranslatePreference(
  userId: string | null | undefined,
  enabled: boolean,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getAutoTranslateStorageKey(userId), enabled ? "1" : "0");
  } catch {
    // Ignore storage quota or private mode errors
  }
}

/**
 * Exact accept strings aligned with src/shared/upload-rules.ts & server/internal/service/storage_service.go.
 */
export const MESSAGE_ATTACHMENT_ACCEPT = getUploadRule("messages").accept;

export function validateAttachmentFile(
  file: Pick<File, "name" | "type"> & { size?: number },
  kind: "message" | "leave",
): { valid: boolean; reason?: "unsupported_type" | "file_too_large" | "empty_file" } {
  const category = kind === "leave" ? "leave-attachments" : "messages";
  const result = validateUploadFile(file, category);
  return result.valid ? { valid: true } : { valid: false, reason: result.reason };
}

const AUDIO_EXT_RE = /\.(webm|ogg|m4a|mp3|wav)$/i;

/**
 * Returns true if the message attachment is an audio voice message based on MIME type or file extension.
 */
export function isAudioAttachmentMime(
  mime?: string | null,
  filename?: string | null,
): boolean {
  const normalizedMime = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (normalizedMime.startsWith("audio/")) {
    return true;
  }
  const normalizedName = (filename ?? "").trim();
  return normalizedName !== "" && AUDIO_EXT_RE.test(normalizedName);
}

/**
 * Formats a concise localized preview label for conversation list items.
 */
export function formatMessagePreviewLabel(
  options: {
    body?: string | null;
    attachmentMime?: string | null;
    attachmentName?: string | null;
    isRecalled?: boolean;
  },
  locale: Locale = "zh-CN",
): string {
  if (options.isRecalled) {
    return locale === "en" ? "[Message recalled]" : "[消息已撤回]";
  }
  const trimmed = (options.body ?? "").trim();
  if (trimmed) {
    return trimmed.length > 60 ? `${trimmed.slice(0, 60)}...` : trimmed;
  }
  if (isAudioAttachmentMime(options.attachmentMime, options.attachmentName)) {
    return locale === "en" ? "[Voice message]" : "[语音消息]";
  }
  if (options.attachmentName?.trim()) {
    return locale === "en"
      ? `[Attachment] ${options.attachmentName.trim()}`
      : `[附件] ${options.attachmentName.trim()}`;
  }
  return "";
}

