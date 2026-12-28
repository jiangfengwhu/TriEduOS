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

export interface PrepareChatImageResult {
  ok: boolean;
  attachment?: ChatImageAttachment;
  compressed?: boolean;
  errorCode?: ImageValidationResult["errorCode"] | "READ_FAILED";
  errorMessage?: string;
}

const DEFAULT_COMPRESS_MAX_DIMENSION = 1600;
const DEFAULT_COMPRESS_QUALITY = 0.82;

/**
 * 当移动端拍照得到的合法图片超过体积上限时，尝试使用浏览器 Canvas 等比缩放并压缩为 JPEG/WebP。
 * 在不支持 Canvas 的环境（如 Node 单测）或压缩失败时安全回退到原始文件。
 */
export async function compressImageFileIfNeeded(
  file: File,
  options?: {
    maxBytes?: number;
    maxDimension?: number;
    quality?: number;
  },
): Promise<{ file: File; compressed: boolean }> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_CHAT_IMAGE_BYTES;
  if (file.size <= maxBytes) {
    return { file, compressed: false };
  }
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    typeof Image === "undefined"
  ) {
    return { file, compressed: false };
  }

  const maxDimension = options?.maxDimension ?? DEFAULT_COMPRESS_MAX_DIMENSION;
  const quality = options?.quality ?? DEFAULT_COMPRESS_QUALITY;
  const objectUrl = URL.createObjectURL(file);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image for compression"));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      return { file, compressed: false };
    }

    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { file, compressed: false };
    }

    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    const targetMime = file.type === "image/webp" ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), targetMime, quality);
    });

    if (!blob || blob.size <= 0 || blob.size >= file.size) {
      return { file, compressed: false };
    }

    const nextExt = targetMime === "image/webp" ? ".webp" : ".jpg";
    const baseName = (file.name || "problem-image").replace(/\.[^.]+$/, "");
    const compressedFile = new File([blob], `${baseName}${nextExt}`, {
      type: targetMime,
      lastModified: file.lastModified || Date.now(),
    });
    return { file: compressedFile, compressed: true };
  } catch {
    return { file, compressed: false };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function prepareChatImageAttachment(
  file: File,
  options?: { maxBytes?: number; locale?: Locale },
): Promise<PrepareChatImageResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_CHAT_IMAGE_BYTES;
  const locale = options?.locale ?? "zh-CN";
  const isEn = locale === "en";

  if (!isAllowedChatImageMimeType(file.type)) {
    const check = validateChatImageFile(file, { maxBytes, locale });
    return {
      ok: false,
      errorCode: check.errorCode,
      errorMessage: check.errorMessage,
    };
  }

  if (file.size <= 0) {
    const check = validateChatImageFile(file, { maxBytes, locale });
    return {
      ok: false,
      errorCode: check.errorCode,
      errorMessage: check.errorMessage,
    };
  }

  const { file: candidateFile, compressed } = await compressImageFileIfNeeded(file, { maxBytes });
  const validation = validateChatImageFile(candidateFile, { maxBytes, locale });
  if (!validation.ok) {
    return {
      ok: false,
      errorCode: validation.errorCode,
      errorMessage: validation.errorMessage,
    };
  }

  try {
    const dataUrl = await readFileAsDataUrl(candidateFile);
    if (!dataUrl.startsWith("data:image/")) {
      return {
        ok: false,
        errorCode: "READ_FAILED",
        errorMessage: isEn
          ? "Failed to read the selected image. Please try again."
          : "读取图片失败，请重新选择图片。",
      };
    }

    return {
      ok: true,
      compressed,
      attachment: {
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: candidateFile.name || (isEn ? "problem-image.jpg" : "题目图片.jpg"),
        mimeType: candidateFile.type,
        sizeBytes: candidateFile.size,
        dataUrl,
      },
    };
  } catch {
    return {
      ok: false,
      errorCode: "READ_FAILED",
      errorMessage: isEn
        ? "Failed to read the selected image. Please try again."
        : "读取图片失败，请重新选择图片。",
    };
  }
}

export function buildMultimodalRequestFields(
  attachments: readonly ChatImageAttachment[],
): { imageDataUrl?: string; attachments?: ChatImageAttachmentPayload[] } {
  if (!attachments || attachments.length === 0) {
    return {};
  }
  return {
    imageDataUrl: attachments[0].dataUrl,
    attachments: toAttachmentPayloads(attachments),
  };
}

export function isVisionModelUnsupportedError(input: {
  code?: string | null;
  message?: string | null;
}): boolean {
  const code = (input.code ?? "").toUpperCase();
  if (
    code === "VISION_NOT_CONFIGURED" ||
    code === "VISION_NOT_SUPPORTED" ||
    code === "MODEL_VISION_UNSUPPORTED"
  ) {
    return true;
  }
  const msg = (input.message ?? "").toLowerCase();
  return (
    msg.includes("不支持视觉") ||
    msg.includes("不支持图片") ||
    msg.includes("未配置视觉") ||
    msg.includes("does not support vision") ||
    msg.includes("vision is not supported") ||
    msg.includes("vision not configured")
  );
}

export function appendTranscriptText(existing: string, transcript: string): string {
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) return existing;
  if (!existing.trim()) return cleanTranscript;
  const needsSpace = /[a-zA-Z0-9]$/.test(existing) && /^[a-zA-Z0-9]/.test(cleanTranscript);
  return needsSpace ? `${existing} ${cleanTranscript}` : `${existing}${cleanTranscript}`;
}

export const STOP_READ_ALOUD_EVENT = "trieduos:stop-read-aloud";

/**
 * 广播停止朗读事件并取消浏览器 speechSynthesis 队列。
 */
export function requestStopReadAloud(): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(STOP_READ_ALOUD_EVENT));
    } catch {
      // 忽略不支持 CustomEvent 的环境
    }
    if (
      "speechSynthesis" in window &&
      typeof window.speechSynthesis?.cancel === "function"
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略浏览器 speechSynthesis 取消异常
      }
    }
  }
}


