/**
 * Single source of truth for TriEduOS file upload rules across all 8 storage categories.
 * Strictly aligned with `server/internal/service/storage_service.go` and
 * `server/internal/storage/storage.go`.
 */

export const STORAGE_CATEGORIES = [
  "homework",
  "lesson-materials",
  "textbook-docs",
  "avatars",
  "announcements",
  "mistake-photos",
  "leave-attachments",
  "messages",
] as const;

export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const TEXTBOOK_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export interface UploadCategoryRule {
  readonly category: StorageCategory;
  readonly maxBytes: number;
  readonly mimeTypes: readonly string[];
  readonly extensions: readonly string[];
  readonly accept: string;
}

const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"] as const;

const IMAGE_AND_PDF_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;
const IMAGE_AND_PDF_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".pdf"] as const;

const TEXTBOOK_DOC_MIME_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/markdown",
  "text/plain",
] as const;
const TEXTBOOK_DOC_EXTENSIONS = [
  ".pdf",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".md",
  ".markdown",
  ".txt",
] as const;

const AUDIO_MIME_TYPES = [
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
] as const;

const AUDIO_EXTENSIONS = [
  ".webm",
  ".ogg",
  ".m4a",
  ".mp3",
  ".wav",
] as const;

const ALL_BACKEND_MIME_TYPES = [
  "application/pdf",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/markdown",
  "text/plain",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

const ALL_BACKEND_EXTENSIONS = [
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".txt",
  ".md",
  ".markdown",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
] as const;

const HOMEWORK_AND_MESSAGE_MIME_TYPES = [
  ...ALL_BACKEND_MIME_TYPES,
  ...AUDIO_MIME_TYPES,
] as const;

const HOMEWORK_AND_MESSAGE_EXTENSIONS = [
  ...ALL_BACKEND_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
] as const;

function buildAcceptString(extensions: readonly string[]): string {
  return extensions.join(",");
}

export const UPLOAD_RULES: Readonly<Record<StorageCategory, UploadCategoryRule>> = {
  homework: {
    category: "homework",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: HOMEWORK_AND_MESSAGE_MIME_TYPES,
    extensions: HOMEWORK_AND_MESSAGE_EXTENSIONS,
    accept: buildAcceptString(HOMEWORK_AND_MESSAGE_EXTENSIONS),
  },
  "lesson-materials": {
    category: "lesson-materials",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: ALL_BACKEND_MIME_TYPES,
    extensions: ALL_BACKEND_EXTENSIONS,
    accept: buildAcceptString(ALL_BACKEND_EXTENSIONS),
  },
  "textbook-docs": {
    category: "textbook-docs",
    maxBytes: TEXTBOOK_MAX_UPLOAD_BYTES,
    mimeTypes: TEXTBOOK_DOC_MIME_TYPES,
    extensions: TEXTBOOK_DOC_EXTENSIONS,
    accept: buildAcceptString(TEXTBOOK_DOC_EXTENSIONS),
  },
  avatars: {
    category: "avatars",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: IMAGE_MIME_TYPES,
    extensions: IMAGE_EXTENSIONS,
    accept: "image/png,image/jpeg,image/webp",
  },
  announcements: {
    category: "announcements",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: IMAGE_AND_PDF_MIME_TYPES,
    extensions: IMAGE_AND_PDF_EXTENSIONS,
    accept: "image/png,image/jpeg,image/webp,application/pdf",
  },
  "mistake-photos": {
    category: "mistake-photos",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: IMAGE_MIME_TYPES,
    extensions: IMAGE_EXTENSIONS,
    accept: "image/png,image/jpeg,image/webp",
  },
  "leave-attachments": {
    category: "leave-attachments",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: IMAGE_AND_PDF_MIME_TYPES,
    extensions: IMAGE_AND_PDF_EXTENSIONS,
    accept: "image/png,image/jpeg,image/webp,application/pdf",
  },
  messages: {
    category: "messages",
    maxBytes: DEFAULT_MAX_UPLOAD_BYTES,
    mimeTypes: HOMEWORK_AND_MESSAGE_MIME_TYPES,
    extensions: HOMEWORK_AND_MESSAGE_EXTENSIONS,
    accept:
      "image/png,image/jpeg,image/webp,application/pdf,.doc,.docx,.ppt,.pptx,.txt,.md,.markdown,.webm,.ogg,.m4a,.mp3,.wav",
  },
};

export function getUploadRule(category: StorageCategory): UploadCategoryRule {
  return UPLOAD_RULES[category];
}

export type UploadValidationErrorReason =
  | "empty_file"
  | "file_too_large"
  | "unsupported_type";

export interface UploadValidationResult {
  valid: boolean;
  reason?: UploadValidationErrorReason;
  maxBytes?: number;
  actualBytes?: number;
  allowedExtensions?: readonly string[];
}

export interface FileLikeForValidation {
  name: string;
  type: string;
  size?: number;
}

const MIME_TO_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "application/pdf": [".pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "application/msword": [".doc"],
  "application/vnd.ms-powerpoint": [".ppt"],
  "text/plain": [".txt", ".md", ".markdown"],
  "text/markdown": [".md", ".markdown", ".txt"],
  "audio/webm": [".webm"],
  "audio/ogg": [".ogg"],
  "audio/mp4": [".m4a"],
  "audio/x-m4a": [".m4a"],
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
  "audio/x-wav": [".wav"],
  "audio/wave": [".wav"],
};

function extractExtension(filename: string): string {
  const trimmed = (filename || "").trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(lastDot);
}

/**
 * Validates a file client-side against the canonical backend rules for `category`.
 * Rejects empty files, oversized files, and disallowed extensions/MIME types
 * (such as .csv, .json, .xls, .xlsx, .svg, .html, .js).
 */
export function validateUploadFile(
  file: FileLikeForValidation,
  category: StorageCategory,
): UploadValidationResult {
  const rule = UPLOAD_RULES[category];

  if (typeof file.size === "number") {
    if (file.size <= 0) {
      return { valid: false, reason: "empty_file", actualBytes: file.size };
    }
    if (file.size > rule.maxBytes) {
      return {
        valid: false,
        reason: "file_too_large",
        maxBytes: rule.maxBytes,
        actualBytes: file.size,
      };
    }
  }

  const rawMime = (file.type || "").split(";")[0].trim().toLowerCase();
  const mime =
    rawMime === "audio/x-m4a"
      ? "audio/mp4"
      : rawMime === "audio/x-wav" || rawMime === "audio/wave"
        ? "audio/wav"
        : rawMime;
  const ext = extractExtension(file.name);
  const extAllowed = ext !== "" && rule.extensions.includes(ext);
  const mimeAllowed = mime !== "" && rule.mimeTypes.includes(mime);

  // If the file has an explicit extension, it must be in the category's whitelist
  if (ext !== "" && !extAllowed) {
    return {
      valid: false,
      reason: "unsupported_type",
      allowedExtensions: rule.extensions,
    };
  }

  if (mime !== "") {
    if (mimeAllowed) {
      if (ext !== "") {
        const compatibleExts = MIME_TO_EXTENSIONS[mime];
        if (compatibleExts && !compatibleExts.includes(ext)) {
          return {
            valid: false,
            reason: "unsupported_type",
            allowedExtensions: rule.extensions,
          };
        }
      }
      return { valid: true };
    }
    // Browsers sometimes report application/octet-stream for .md, .doc, .docx, etc.
    if (mime === "application/octet-stream" && extAllowed) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: "unsupported_type",
      allowedExtensions: rule.extensions,
    };
  }

  return extAllowed
    ? { valid: true }
    : {
        valid: false,
        reason: "unsupported_type",
        allowedExtensions: rule.extensions,
      };
}

export function formatUploadSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function formatAllowedExtensionsLabel(category: StorageCategory): string {
  const rule = UPLOAD_RULES[category];
  return rule.extensions
    .filter((ext) => ext !== ".markdown" && ext !== ".jpeg")
    .map((ext) => ext.replace(/^\./, "").toUpperCase())
    .join(" / ");
}
