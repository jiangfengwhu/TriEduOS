import type { ChatImageAttachmentPayload, Locale } from "../../shared/types";

export interface ChatImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
}

export const ALLOWED_CHAT_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const CHAT_IMAGE_ACCEPT_ATTR = ALLOWED_CHAT_IMAGE_MIME_TYPES.join(",");

/**
 * Single image raw file limit: 4 MB (~5.33 MB base64 data URL, safely within the
 * backend 6 MB data URL cap and 10 MB LargePayloadMaxJSONBodyBytes limit).
 */
export const DEFAULT_MAX_CHAT_IMAGE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_CHAT_IMAGE_COUNT = 1;

export interface ImageValidationResult {
  ok: boolean;
  errorCode?: "INVALID_IMAGE_FORMAT" | "IMAGE_TOO_LARGE" | "EMPTY_IMAGE";
  errorMessage?: string;
}

export function isAllowedChatImageMimeType(mimeType: string): boolean {
  const normalized = mimeType.trim().toLowerCase();
  return (ALLOWED_CHAT_IMAGE_MIME_TYPES as readonly string[]).includes(normalized);
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateChatImageFile(
  file: Pick<File, "type" | "size" | "name">,
  options?: { maxBytes?: number; locale?: Locale },
): ImageValidationResult {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_CHAT_IMAGE_BYTES;
  const isEn = options?.locale === "en";

  if (!isAllowedChatImageMimeType(file.type)) {
    return {
      ok: false,
      errorCode: "INVALID_IMAGE_FORMAT",
      errorMessage: isEn
        ? "Only PNG, JPEG, and WebP images are supported."
        : "仅支持 PNG、JPEG、WebP 格式的图片附件。",
    };
  }

  if (file.size <= 0) {
    return {
      ok: false,
      errorCode: "EMPTY_IMAGE",
      errorMessage: isEn ? "The selected image file is empty." : "所选图片文件为空，请重新选择。",
    };
  }

  if (file.size > maxBytes) {
    const limitLabel = formatAttachmentSize(maxBytes);
    return {
      ok: false,
      errorCode: "IMAGE_TOO_LARGE",
      errorMessage: isEn
        ? `Image "${file.name || "attachment"}" exceeds the ${limitLabel} size limit.`
        : `图片体积超过上限（单张最大支持 ${limitLabel}），请压缩后重试。`,
    };
  }

  return { ok: true };
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}

export function extractImageFilesFromDataTransfer(
  dataTransfer: Pick<DataTransfer, "items" | "files"> | null | undefined,
): File[] {
  if (!dataTransfer) return [];
  const results: File[] = [];

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (item && item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          results.push(file);
        }
      }
    }
  }

  if (results.length === 0 && dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i += 1) {
      const file = dataTransfer.files[i];
      if (file) {
        results.push(file);
      }
    }
  }

  return results;
}

export function toAttachmentPayloads(
  attachments: readonly ChatImageAttachment[],
): ChatImageAttachmentPayload[] {
  return attachments.map((item) => ({
    name: item.name,
    mimeType: item.mimeType,
    dataUrl: item.dataUrl,
  }));
}

export function getDefaultImagePrompt(mode: "agent" | "tutor", locale: Locale): string {
  if (mode === "tutor") {
    return locale === "en"
      ? "Please look at this problem image and guide me step by step."
      : "请帮我看看这道题的图片，一步步引导我思考。";
  }
  return locale === "en"
    ? "Please analyze this image and answer my question."
    : "请结合这张图片为我解答。";
}
