import type { Locale } from "../../shared/types";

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
 * Exact accept strings aligned with server/internal/service/storage_service.go whitelists.
 */
export const MESSAGE_ATTACHMENT_ACCEPT =
  "image/png,image/jpeg,image/webp,application/pdf,.doc,.docx,.ppt,.pptx,.txt,.md";

export const LEAVE_ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";

const MESSAGE_ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/markdown",
]);

const MESSAGE_ALLOWED_EXTS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".pdf",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".txt",
  ".md",
];

const LEAVE_ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

const LEAVE_ALLOWED_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".pdf"];

export function validateAttachmentFile(
  file: Pick<File, "name" | "type">,
  kind: "message" | "leave",
): { valid: boolean; reason?: "unsupported_type" } {
  const allowedMimes = kind === "leave" ? LEAVE_ALLOWED_MIMES : MESSAGE_ALLOWED_MIMES;
  const allowedExts = kind === "leave" ? LEAVE_ALLOWED_EXTS : MESSAGE_ALLOWED_EXTS;

  const mime = (file.type || "").split(";")[0].trim().toLowerCase();
  const lowerName = (file.name || "").trim().toLowerCase();
  const extMatch = allowedExts.some((ext) => lowerName.endsWith(ext));

  if (mime) {
    if (allowedMimes.has(mime)) {
      return { valid: true };
    }
    // Some browsers report empty or generic octet-stream for .md / .doc files
    if ((mime === "application/octet-stream" || mime === "") && extMatch) {
      return { valid: true };
    }
    return { valid: false, reason: "unsupported_type" };
  }

  return extMatch ? { valid: true } : { valid: false, reason: "unsupported_type" };
}
