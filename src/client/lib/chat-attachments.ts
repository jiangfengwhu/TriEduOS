import type { ChatImageAttachmentPayload, Locale } from "../../shared/types";
import { preparseDocxInBrowser } from "./client-doc-parser";

export interface ChatImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
}

export type ChatDocumentKind = "pdf" | "docx" | "txt" | "md" | "csv";

export interface ChatDocumentAttachment {
  id: string;
  name: string;
  kind: ChatDocumentKind;
  mimeType: string;
  sizeBytes: number;
  extractedText: string;
  charCount: number;
  originalCharCount: number;
  truncated: boolean;
  pageCount?: number;
  encoding?: "utf-8" | "gb18030";
}

export const ALLOWED_CHAT_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const ALLOWED_CHAT_DOCUMENT_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".csv",
] as const;

export const CHAT_IMAGE_ACCEPT_ATTR = ALLOWED_CHAT_IMAGE_MIME_TYPES.join(",");
export const CHAT_DOCUMENT_ACCEPT_ATTR = ALLOWED_CHAT_DOCUMENT_EXTENSIONS.join(",");
export const CHAT_ATTACHMENT_ACCEPT_ATTR = [
  ...ALLOWED_CHAT_IMAGE_MIME_TYPES,
  ...ALLOWED_CHAT_DOCUMENT_EXTENSIONS,
].join(",");

/**
 * Single image raw file limit: 4 MB (~5.33 MB base64 data URL, safely within the
 * backend 6 MB data URL cap and 10 MB LargePayloadMaxJSONBodyBytes limit).
 */
export const DEFAULT_MAX_CHAT_IMAGE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_CHAT_IMAGE_COUNT = 4;
/**
 * Aggregate encoded data URL size cap across all images in a single turn,
 * aligned with backend `MaxChatTotalImageDataURLBytes` (9 MB).
 */
export const DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES = 9 * 1024 * 1024;

/**
 * Document attachment limits for browser-side text extraction.
 */
export const DEFAULT_MAX_CHAT_DOCUMENT_COUNT = 3;
export const DEFAULT_MAX_CHAT_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_CHAT_DOCUMENT_CHARS = 12_000;
export const DEFAULT_MAX_CHAT_TOTAL_DOCUMENT_CHARS = 24_000;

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

export function getChatDocumentKind(
  file: Pick<File, "name" | "type">,
): ChatDocumentKind | null {
  const lowerName = (file.name || "").trim().toLowerCase();
  if (lowerName.endsWith(".pdf")) return "pdf";
  if (lowerName.endsWith(".docx")) return "docx";
  if (lowerName.endsWith(".txt")) return "txt";
  if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) return "md";
  if (lowerName.endsWith(".csv")) return "csv";

  const mime = (file.type || "").trim().toLowerCase();
  if (mime === "application/pdf") return "pdf";
  if (
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (mime === "text/markdown" || mime === "text/x-markdown") return "md";
  if (mime === "text/csv" || mime === "application/csv") return "csv";
  if (mime === "text/plain") return "txt";
  return null;
}

export function classifyChatAttachmentFile(
  file: Pick<File, "name" | "type">,
): "image" | "document" | "unsupported" {
  if (isAllowedChatImageMimeType(file.type || "")) {
    return "image";
  }
  const lowerName = (file.name || "").trim().toLowerCase();
  if (
    !file.type &&
    (lowerName.endsWith(".png") ||
      lowerName.endsWith(".jpg") ||
      lowerName.endsWith(".jpeg") ||
      lowerName.endsWith(".webp"))
  ) {
    return "image";
  }
  if (getChatDocumentKind(file) !== null) {
    return "document";
  }
  return "unsupported";
}

export function formatDocumentKindLabel(kind: ChatDocumentKind): string {
  switch (kind) {
    case "pdf":
      return "PDF";
    case "docx":
      return "DOCX";
    case "txt":
      return "TXT";
    case "md":
      return "MD";
    case "csv":
      return "CSV";
  }
}

export function calculateTotalImageDataUrlBytes(
  attachments: readonly Pick<ChatImageAttachment, "dataUrl">[],
): number {
  let total = 0;
  for (const item of attachments) {
    total += item.dataUrl.length;
  }
  return total;
}

export interface MergeChatImagesResult {
  attachments: ChatImageAttachment[];
  addedCount: number;
  skippedDuplicateCount: number;
  rejectedCountLimit: number;
  rejectedBytesLimit: number;
  warningMessage?: string;
}

/**
 * 累加合并多张图片附件，对齐后端 4 张图片与 9 MB 总编码数据上限；
 * 超限时保留已选合法项并返回明确提示信息。
 */
export function mergeChatImageAttachments(
  existing: readonly ChatImageAttachment[],
  incoming: readonly ChatImageAttachment[],
  options?: {
    maxCount?: number;
    maxTotalDataUrlBytes?: number;
    locale?: Locale;
  },
): MergeChatImagesResult {
  const maxCount = options?.maxCount ?? DEFAULT_MAX_CHAT_IMAGE_COUNT;
  const maxTotalBytes =
    options?.maxTotalDataUrlBytes ?? DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES;
  const isEn = options?.locale === "en";

  const next: ChatImageAttachment[] = [...existing];
  const seenDataUrls = new Set(existing.map((item) => item.dataUrl));
  let totalBytes = calculateTotalImageDataUrlBytes(next);
  let addedCount = 0;
  let skippedDuplicateCount = 0;
  let rejectedCountLimit = 0;
  let rejectedBytesLimit = 0;

  for (const item of incoming) {
    if (seenDataUrls.has(item.dataUrl)) {
      skippedDuplicateCount += 1;
      continue;
    }
    if (next.length >= maxCount) {
      rejectedCountLimit += 1;
      continue;
    }
    const itemBytes = item.dataUrl.length;
    if (totalBytes + itemBytes > maxTotalBytes) {
      rejectedBytesLimit += 1;
      continue;
    }
    next.push(item);
    seenDataUrls.add(item.dataUrl);
    totalBytes += itemBytes;
    addedCount += 1;
  }

  const warnings: string[] = [];
  if (rejectedCountLimit > 0) {
    warnings.push(
      isEn
        ? `Up to ${maxCount} images can be attached per message. Kept valid selections and skipped ${rejectedCountLimit} extra image(s).`
        : `单轮提问最多附带 ${maxCount} 张图片，已保留当前合法图片，超出 ${rejectedCountLimit} 张未添加。`,
    );
  }
  if (rejectedBytesLimit > 0) {
    const limitLabel = formatAttachmentSize(maxTotalBytes);
    warnings.push(
      isEn
        ? `Total encoded image size cannot exceed ${limitLabel}. Kept valid selections and skipped ${rejectedBytesLimit} image(s).`
        : `多张图片总编码体积不可超过 ${limitLabel}，已保留当前合法图片，超限的 ${rejectedBytesLimit} 张未添加。`,
    );
  }
  if (warnings.length === 0 && skippedDuplicateCount > 0 && addedCount === 0) {
    warnings.push(
      isEn ? "Duplicate image was already attached." : "该图片已在附件列表中，无需重复添加。",
    );
  }

  return {
    attachments: next,
    addedCount,
    skippedDuplicateCount,
    rejectedCountLimit,
    rejectedBytesLimit,
    warningMessage: warnings.length > 0 ? warnings.join(" ") : undefined,
  };
}

/**
 * 优先以 UTF-8 严格解码纯文本字节；遇到非 UTF-8 序列或替换字符时自动回退至 GB18030，
 * 避免中文成绩单 CSV 等文件出现乱码。
 */
export function decodeTextBytesWithFallback(
  bytes: Uint8Array,
): { text: string; encoding: "utf-8" | "gb18030" } {
  try {
    const utf8Strict = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!utf8Strict.includes("\uFFFD")) {
      return { text: utf8Strict.replace(/^\uFEFF/, ""), encoding: "utf-8" };
    }
  } catch {
    // 非法 UTF-8 字节序列，尝试 GB18030 回退
  }

  try {
    const gbText = new TextDecoder("gb18030", { fatal: false }).decode(bytes);
    return { text: gbText.replace(/^\uFEFF/, ""), encoding: "gb18030" };
  } catch {
    const fallbackText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { text: fallbackText.replace(/^\uFEFF/, ""), encoding: "utf-8" };
  }
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface PdfExtractResult {
  text: string;
  pageCount: number;
}

/**
 * 按需懒加载 pdfjs-dist 在浏览器端提取 PDF 可选中文本。
 */
export async function extractPdfTextInBrowser(
  file: File,
  options?: { maxCharsHint?: number },
): Promise<PdfExtractResult> {
  const pdfjs = await import("pdfjs-dist");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({
    data,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
  });

  const pdf = await loadingTask.promise;
  try {
    const pageCount = pdf.numPages;
    const pageTexts: string[] = [];
    let collectedLength = 0;
    const stopThreshold = (options?.maxCharsHint ?? DEFAULT_MAX_CHAT_DOCUMENT_CHARS) + 1000;
    const maxPagesToScan = Math.min(pageCount, 200);

    for (let pageNum = 1; pageNum <= maxPagesToScan; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = "";

      for (const item of textContent.items) {
        if (!item || typeof item !== "object" || !("str" in item)) continue;
        const str = typeof item.str === "string" ? item.str : "";
        const hasEOL = "hasEOL" in item && Boolean((item as { hasEOL?: boolean }).hasEOL);
        if (str) {
          currentLine += currentLine && !currentLine.endsWith(" ") && !str.startsWith(" ")
            ? ` ${str}`
            : str;
        }
        if (hasEOL) {
          const trimmedLine = currentLine.trim();
          if (trimmedLine) lines.push(trimmedLine);
          currentLine = "";
        }
      }
      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }

      const pageText = lines.join("\n").trim();
      if (pageText) {
        pageTexts.push(pageText);
        collectedLength += pageText.length;
        if (collectedLength >= stopThreshold) {
          break;
        }
      }
    }

    return {
      text: normalizeExtractedText(pageTexts.join("\n\n")),
      pageCount,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export interface PrepareChatDocumentResult {
  ok: boolean;
  attachment?: ChatDocumentAttachment;
  errorCode?:
    | "INVALID_DOCUMENT_FORMAT"
    | "EMPTY_DOCUMENT"
    | "DOCUMENT_TOO_LARGE"
    | "EMPTY_PDF_TEXT"
    | "PARSE_FAILED";
  errorMessage?: string;
}

export interface PrepareChatDocumentOptions {
  maxBytes?: number;
  maxChars?: number;
  locale?: Locale;
  /** 测试可注入自定义 PDF 提取器，默认按需懒加载 pdfjs-dist */
  extractPdfText?: (file: File) => Promise<PdfExtractResult>;
  /** 测试可注入自定义 DOCX 提取器，默认复用 preparseDocxInBrowser */
  parseDocx?: typeof preparseDocxInBrowser;
}

export async function prepareChatDocumentAttachment(
  file: File,
  options?: PrepareChatDocumentOptions,
): Promise<PrepareChatDocumentResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_CHAT_DOCUMENT_BYTES;
  const maxChars = options?.maxChars ?? DEFAULT_MAX_CHAT_DOCUMENT_CHARS;
  const locale = options?.locale ?? "zh-CN";
  const isEn = locale === "en";
  const kind = getChatDocumentKind(file);

  if (!kind) {
    return {
      ok: false,
      errorCode: "INVALID_DOCUMENT_FORMAT",
      errorMessage: isEn
        ? "Only PDF, DOCX, TXT, MD, and CSV documents are supported."
        : "仅支持 PDF、DOCX、TXT、MD、CSV 格式的教学文档附件。",
    };
  }

  if (file.size <= 0) {
    return {
      ok: false,
      errorCode: "EMPTY_DOCUMENT",
      errorMessage: isEn
        ? `Document "${file.name || "attachment"}" is empty.`
        : `所选文档「${file.name || "附件"}」为空文件，请重新选择。`,
    };
  }

  if (file.size > maxBytes) {
    const limitLabel = formatAttachmentSize(maxBytes);
    return {
      ok: false,
      errorCode: "DOCUMENT_TOO_LARGE",
      errorMessage: isEn
        ? `Document "${file.name || "attachment"}" exceeds the ${limitLabel} size limit.`
        : `文档「${file.name || "附件"}」超过单文件上限（最大支持 ${limitLabel}），请拆分后重试。`,
    };
  }

  try {
    let rawText = "";
    let pageCount: number | undefined;
    let encoding: "utf-8" | "gb18030" | undefined;

    if (kind === "pdf") {
      const pdfExtractor =
        options?.extractPdfText ??
        ((targetFile: File) => extractPdfTextInBrowser(targetFile, { maxCharsHint: maxChars }));
      const pdfRes = await pdfExtractor(file);
      rawText = normalizeExtractedText(pdfRes.text);
      pageCount = pdfRes.pageCount;
      if (!rawText) {
        return {
          ok: false,
          errorCode: "EMPTY_PDF_TEXT",
          errorMessage: isEn
            ? `No selectable text found in "${file.name}" (it may be a scanned image PDF). Please take a screenshot or convert pages to images and upload.`
            : `未能从 PDF「${file.name}」中提取到可选中文本（可能是扫描版纯图片 PDF），已阻止发送空白文档；请截图或转为图片后上传。`,
        };
      }
    } else if (kind === "docx") {
      const docxParser = options?.parseDocx ?? preparseDocxInBrowser;
      const docxRes = await docxParser(file);
      pageCount = docxRes.pageCount;
      rawText = normalizeExtractedText(
        docxRes.chunks
          .map((chunk) => {
            const heading = chunk.heading?.trim();
            const content = chunk.content?.trim();
            if (heading && content && heading !== file.name.replace(/\.docx$/i, "")) {
              return `${heading}\n${content}`;
            }
            return content || heading || "";
          })
          .filter(Boolean)
          .join("\n\n"),
      );
      if (!rawText) {
        return {
          ok: false,
          errorCode: "EMPTY_DOCUMENT",
          errorMessage: isEn
            ? `No readable text found in DOCX "${file.name}".`
            : `未能从 DOCX 文档「${file.name}」中提取到有效正文内容。`,
        };
      }
    } else {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeTextBytesWithFallback(bytes);
      encoding = decoded.encoding;
      rawText = normalizeExtractedText(decoded.text);
      if (!rawText) {
        return {
          ok: false,
          errorCode: "EMPTY_DOCUMENT",
          errorMessage: isEn
            ? `Document "${file.name}" contains no readable text.`
            : `文档「${file.name}」中未检测到有效文本内容。`,
        };
      }
    }

    const originalCharCount = rawText.length;
    const truncated = originalCharCount > maxChars;
    const extractedText = truncated ? rawText.slice(0, maxChars) : rawText;

    return {
      ok: true,
      attachment: {
        id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name || `document.${kind}`,
        kind,
        mimeType: file.type || `application/${kind}`,
        sizeBytes: file.size,
        extractedText,
        charCount: extractedText.length,
        originalCharCount,
        truncated,
        ...(pageCount !== undefined ? { pageCount } : {}),
        ...(encoding !== undefined ? { encoding } : {}),
      },
    };
  } catch {
    return {
      ok: false,
      errorCode: "PARSE_FAILED",
      errorMessage: isEn
        ? `Failed to parse "${file.name}". Please check that the file is not corrupted or password-protected.`
        : `解析文档「${file.name}」失败，请确认文件未损坏或未加密后重试。`,
    };
  }
}

/**
 * 对多份文档执行单文档 12,000 字符与合计 24,000 字符的注水式公平预算裁剪，
 * 确保每份已选文档都保留有意义的正文摘要。
 */
export function applyDocumentCharBudget(
  documents: readonly ChatDocumentAttachment[],
  options?: {
    maxSingleChars?: number;
    maxTotalChars?: number;
  },
): { documents: ChatDocumentAttachment[]; anyTruncatedByTotal: boolean } {
  const maxSingleChars = options?.maxSingleChars ?? DEFAULT_MAX_CHAT_DOCUMENT_CHARS;
  const maxTotalChars = options?.maxTotalChars ?? DEFAULT_MAX_CHAT_TOTAL_DOCUMENT_CHARS;

  if (documents.length === 0) {
    return { documents: [], anyTruncatedByTotal: false };
  }

  const singleCapped = documents.map((doc) => {
    const cappedText =
      doc.extractedText.length > maxSingleChars
        ? doc.extractedText.slice(0, maxSingleChars)
        : doc.extractedText;
    return {
      ...doc,
      extractedText: cappedText,
      charCount: cappedText.length,
      truncated: doc.truncated || cappedText.length < doc.originalCharCount,
    };
  });

  const totalChars = singleCapped.reduce((sum, doc) => sum + doc.charCount, 0);
  if (totalChars <= maxTotalChars) {
    return { documents: singleCapped, anyTruncatedByTotal: false };
  }

  // 注水法（water-filling）分配总字符预算
  const allocations = new Array<number>(singleCapped.length).fill(0);
  let remainingBudget = maxTotalChars;
  let activeIndices = singleCapped.map((_, idx) => idx);

  while (activeIndices.length > 0 && remainingBudget > 0) {
    const fairShare = Math.floor(remainingBudget / activeIndices.length);
    if (fairShare <= 0) {
      for (let i = 0; i < activeIndices.length && remainingBudget > 0; i += 1) {
        const idx = activeIndices[i];
        if (allocations[idx] < singleCapped[idx].charCount) {
          allocations[idx] += 1;
          remainingBudget -= 1;
        }
      }
      break;
    }

    const nextActive: number[] = [];
    let progress = false;
    for (const idx of activeIndices) {
      const need = singleCapped[idx].charCount - allocations[idx];
      if (need <= fairShare) {
        allocations[idx] += need;
        remainingBudget -= need;
        progress = true;
      } else {
        allocations[idx] += fairShare;
        remainingBudget -= fairShare;
        nextActive.push(idx);
        progress = true;
      }
    }
    if (!progress) break;
    activeIndices = nextActive;
  }

  const budgeted = singleCapped.map((doc, idx) => {
    const limit = allocations[idx];
    if (doc.extractedText.length <= limit) return doc;
    const sliced = doc.extractedText.slice(0, limit);
    return {
      ...doc,
      extractedText: sliced,
      charCount: sliced.length,
      truncated: true,
    };
  });

  return { documents: budgeted, anyTruncatedByTotal: true };
}

export interface MergeChatDocumentsResult {
  documents: ChatDocumentAttachment[];
  addedCount: number;
  rejectedCountLimit: number;
  truncatedByBudget: boolean;
  warningMessage?: string;
}

export function mergeChatDocumentAttachments(
  existing: readonly ChatDocumentAttachment[],
  incoming: readonly ChatDocumentAttachment[],
  options?: {
    maxCount?: number;
    maxSingleChars?: number;
    maxTotalChars?: number;
    locale?: Locale;
  },
): MergeChatDocumentsResult {
  const maxCount = options?.maxCount ?? DEFAULT_MAX_CHAT_DOCUMENT_COUNT;
  const maxSingleChars = options?.maxSingleChars ?? DEFAULT_MAX_CHAT_DOCUMENT_CHARS;
  const maxTotalChars = options?.maxTotalChars ?? DEFAULT_MAX_CHAT_TOTAL_DOCUMENT_CHARS;
  const isEn = options?.locale === "en";

  const combined: ChatDocumentAttachment[] = [...existing];
  let addedCount = 0;
  let rejectedCountLimit = 0;

  for (const doc of incoming) {
    if (combined.length >= maxCount) {
      rejectedCountLimit += 1;
      continue;
    }
    combined.push(doc);
    addedCount += 1;
  }

  const { documents, anyTruncatedByTotal } = applyDocumentCharBudget(combined, {
    maxSingleChars,
    maxTotalChars,
  });

  const warnings: string[] = [];
  if (rejectedCountLimit > 0) {
    warnings.push(
      isEn
        ? `Up to ${maxCount} documents can be attached per message. Kept valid selections and skipped ${rejectedCountLimit} extra document(s).`
        : `单轮提问最多附带 ${maxCount} 份教学文档，已保留当前合法文档，超出 ${rejectedCountLimit} 份未添加。`,
    );
  }
  if (anyTruncatedByTotal) {
    warnings.push(
      isEn
        ? `Combined document text exceeded ${maxTotalChars.toLocaleString()} characters and was trimmed to fit context.`
        : `多份文档合计文本超过 ${maxTotalChars.toLocaleString()} 字符上限，已自动均衡裁剪以适配对话上下文。`,
    );
  }

  return {
    documents,
    addedCount,
    rejectedCountLimit,
    truncatedByBudget: anyTruncatedByTotal,
    warningMessage: warnings.length > 0 ? warnings.join(" ") : undefined,
  };
}

export function getDefaultDocumentPrompt(mode: "agent" | "tutor", locale: Locale): string {
  if (mode === "tutor") {
    return locale === "en"
      ? "Please review the attached learning document(s) and guide me step by step."
      : "请结合我附带的教学文档，一步步引导我理解和解答。";
  }
  return locale === "en"
    ? "Please read and analyze the attached document(s)."
    : "请阅读并分析我附带的教学文档内容。";
}

const DOC_BLOCK_SECTION_MARKER = "\n\n--- 附带教学文档上下文 ---\n";
const DOC_BLOCK_REGEX =
  /<<<DOC_ATTACHMENT_START name="([^"]*)" kind="(pdf|docx|txt|md|csv)" size="([^"]*)" chars="(\d+)" truncated="([01])">>>\n([\s\S]*?)\n<<<DOC_ATTACHMENT_END>>>/g;

function escapeAttrValue(value: string): string {
  return value.replace(/"/g, "'").replace(/[\r\n]+/g, " ").trim();
}

/**
 * 将已提取的教学文档文本以结构化分隔块附带至发送给助手的请求内容中。
 */
export function buildPromptWithDocumentAttachments(
  prompt: string,
  documents: readonly ChatDocumentAttachment[],
): string {
  if (!documents || documents.length === 0) {
    return prompt;
  }
  const blocks = documents.map((doc) => {
    const safeName = escapeAttrValue(doc.name);
    const sizeLabel = formatAttachmentSize(doc.sizeBytes);
    const truncFlag = doc.truncated ? "1" : "0";
    return [
      `<<<DOC_ATTACHMENT_START name="${safeName}" kind="${doc.kind}" size="${sizeLabel}" chars="${doc.charCount}" truncated="${truncFlag}">>>`,
      doc.extractedText,
      "<<<DOC_ATTACHMENT_END>>>",
    ].join("\n");
  });
  return `${prompt.trim()}${DOC_BLOCK_SECTION_MARKER}${blocks.join("\n\n")}`;
}

export interface ParsedPromptDocumentItem {
  id: string;
  name: string;
  kind: ChatDocumentKind;
  sizeLabel: string;
  charCount: number;
  truncated: boolean;
  extractedText: string;
}

/**
 * 从历史持久化消息中分离用户原始提问与结构化文档分隔块，
 * 以便用户气泡仅展示简洁文档卡片并支持点击预览提取文本。
 */
export function parsePromptWithDocumentBlocks(rawContent: string): {
  displayContent: string;
  documents: ParsedPromptDocumentItem[];
} {
  if (!rawContent || !rawContent.includes("<<<DOC_ATTACHMENT_START ")) {
    return { displayContent: rawContent, documents: [] };
  }

  const documents: ParsedPromptDocumentItem[] = [];
  let idx = 0;
  for (const match of rawContent.matchAll(DOC_BLOCK_REGEX)) {
    idx += 1;
    documents.push({
      id: `parsed-doc-${idx}`,
      name: match[1] || `文档 ${idx}`,
      kind: match[2] as ChatDocumentKind,
      sizeLabel: match[3] || "",
      charCount: Number(match[4] || 0),
      truncated: match[5] === "1",
      extractedText: (match[6] || "").trim(),
    });
  }

  if (documents.length === 0) {
    return { displayContent: rawContent, documents: [] };
  }

  const markerIndex = rawContent.indexOf(DOC_BLOCK_SECTION_MARKER);
  const displayContent =
    markerIndex >= 0
      ? rawContent.slice(0, markerIndex).trim()
      : rawContent.replace(DOC_BLOCK_REGEX, "").trim();

  return { displayContent, documents };
}



