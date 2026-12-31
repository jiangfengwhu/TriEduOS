/**
 * Pure utilities for in-app document & attachment preview classification,
 * filename extraction, PDF pagination/zoom clamping, and in-page downloads.
 */

export type DocumentPreviewKind =
  | "pdf"
  | "image"
  | "markdown"
  | "text"
  | "audio"
  | "video"
  | "binary";

const PDF_EXT_RE = /\.pdf$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;
const TEXT_EXT_RE =
  /\.(txt|csv|tsv|json|xml|ya?ml|log|ini|conf|env|js|mjs|cjs|ts|tsx|jsx|py|go|java|c|cc|cpp|h|hpp|rs|rb|php|css|scss|less|html?|sql|sh|bash|zsh)$/i;
const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|ogv|webm|mkv)$/i;

function stripQueryAndHash(raw: string): string {
  const withoutHash = raw.split("#")[0] ?? raw;
  return withoutHash.split("?")[0] ?? withoutHash;
}

function extractKeyParamFromUrl(url: string): string {
  try {
    const parsed = new URL(url, "http://localhost");
    const keyParam = parsed.searchParams.get("key");
    if (keyParam) {
      return decodeURIComponent(keyParam);
    }
    return decodeURIComponent(parsed.pathname);
  } catch {
    return stripQueryAndHash(url);
  }
}

export function extractFilenameFromUrlOrKey(
  urlOrKey: string | null | undefined,
  fallback = "未命名文件",
): string {
  const trimmed = (urlOrKey ?? "").trim();
  if (!trimmed) return fallback;

  const candidate = trimmed.includes("?") ? extractKeyParamFromUrl(trimmed) : trimmed;
  const cleaned = stripQueryAndHash(candidate);
  const segments = cleaned.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return fallback;

  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export function detectDocumentPreviewKind(input: {
  url?: string | null;
  filename?: string | null;
  mimeType?: string | null;
}): DocumentPreviewKind {
  const mime = (input.mimeType ?? "").trim().toLowerCase().split(";")[0]?.trim() ?? "";

  if (mime) {
    if (mime === "application/pdf") return "pdf";
    if (mime.startsWith("image/")) return "image";
    if (mime === "text/markdown" || mime === "text/x-markdown") return "markdown";
    if (
      mime.startsWith("text/") ||
      mime === "application/json" ||
      mime === "application/xml" ||
      mime === "application/javascript" ||
      mime === "application/x-javascript"
    ) {
      return "text";
    }
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("video/")) return "video";
  }

  const candidates = [
    input.filename ? stripQueryAndHash(input.filename.trim()) : "",
    input.url ? stripQueryAndHash(extractKeyParamFromUrl(input.url.trim())) : "",
    input.url ? stripQueryAndHash(input.url.trim()) : "",
  ].filter(Boolean);

  for (const target of candidates) {
    if (PDF_EXT_RE.test(target) || /\/api\/textbooks\/[^/]+\/pdf$/i.test(target)) {
      return "pdf";
    }
    if (IMAGE_EXT_RE.test(target)) return "image";
    if (MARKDOWN_EXT_RE.test(target)) return "markdown";
    if (TEXT_EXT_RE.test(target)) return "text";
    if (AUDIO_EXT_RE.test(target)) return "audio";
    if (VIDEO_EXT_RE.test(target)) return "video";
  }

  return "binary";
}

export function formatFileSizeLabel(bytes?: number | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function clampPdfPage(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(totalPages || 1));
  if (!Number.isFinite(page)) return 1;
  return Math.min(safeTotal, Math.max(1, Math.floor(page)));
}

/**
 * 格式化 PDF 总页数文案：总页数未加载完成时返回 "—"，避免出现 "10 / 1 页" 的逻辑错乱。
 */
export function formatPdfTotalPagesLabel(totalPages: number | null | undefined): string {
  if (typeof totalPages !== "number" || !Number.isFinite(totalPages) || totalPages < 1) {
    return "—";
  }
  return String(Math.floor(totalPages));
}

/**
 * 生成当前页优先的 PDF 全文检索页码序列：
 * 先扫描 currentPage 以便即时反馈当前页命中，再按页码顺序扫描其余全部页面。
 */
export function buildPrioritizedPdfSearchOrder(currentPage: number, totalPages: number): number[] {
  const safeTotal = Math.max(0, Math.floor(totalPages || 0));
  if (safeTotal === 0) return [];
  const startPage = clampPdfPage(currentPage, safeTotal);
  const order: number[] = [startPage];
  for (let p = 1; p <= safeTotal; p += 1) {
    if (p !== startPage) {
      order.push(p);
    }
  }
  return order;
}

export function clampPdfZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 100;
  return Math.min(250, Math.max(50, Math.round(zoom)));
}

export function getPreviewKindLabel(kind: DocumentPreviewKind): string {
  switch (kind) {
    case "pdf":
      return "PDF 文档";
    case "image":
      return "图片原件";
    case "markdown":
      return "Markdown 文档";
    case "text":
      return "文本文档";
    case "audio":
      return "音频文件";
    case "video":
      return "视频文件";
    default:
      return "附件文件";
  }
}

/**
 * Triggers a direct file download inside the current page without calling
 * window.open(..., "_blank").
 */
export function triggerInAppFileDownload(url: string, filename?: string): void {
  if (typeof document === "undefined" || !url.trim()) return;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename?.trim() || "";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}
