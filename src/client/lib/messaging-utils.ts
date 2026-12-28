import type { Locale } from "../../shared/types";
import { getUploadRule, validateUploadFile } from "../../shared/upload-rules";

const PLACEHOLDER_SUBJECTS = new Set([
  "家校沟通",
  "家校沟通 / Home-School Message",
  "教师家校沟通 / Teacher Update",
]);

/**
 * Returns true if the message subject is empty or a legacy/system placeholder subject
 * that should not be rendered as a bold heading inside chat bubbles.
 */
export function isPlaceholderSubject(subject: string | null | undefined): boolean {
  const trimmed = (subject ?? "").trim();
  if (!trimmed) return true;
  return PLACEHOLDER_SUBJECTS.has(trimmed);
}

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
 * Exact accept strings aligned with src/shared/upload-rules.ts & server/internal/service/storage_service.go.
 */
export const MESSAGE_ATTACHMENT_ACCEPT = getUploadRule("messages").accept;

export const LEAVE_ATTACHMENT_ACCEPT = getUploadRule("leave-attachments").accept;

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

