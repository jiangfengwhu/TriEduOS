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

export interface PdfSearchMatchItem {
  id: string;
  pageNumber: number;
  matchIndexInPage: number;
  startOffset: number;
  endOffset: number;
  snippetBefore: string;
  snippetMatch: string;
  snippetAfter: string;
  snippet: string;
}

/**
 * 在单页 PDF 文本中收集全部大小写不敏感命中项及上下文摘要。
 */
export function findAllPdfPageMatches(
  pageNumber: number,
  pageText: string,
  rawQuery: string,
  maxPerPage = 50,
): PdfSearchMatchItem[] {
  const query = rawQuery.trim();
  if (!query || !pageText) return [];
  const lowerText = pageText.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const step = Math.max(1, lowerQuery.length);
  const results: PdfSearchMatchItem[] = [];

  let cursor = 0;
  let matchIndexInPage = 0;
  while (cursor <= lowerText.length - lowerQuery.length && results.length < maxPerPage) {
    const hitIdx = lowerText.indexOf(lowerQuery, cursor);
    if (hitIdx === -1) break;
    const endIdx = hitIdx + lowerQuery.length;
    const ctxStart = Math.max(0, hitIdx - 14);
    const ctxEnd = Math.min(pageText.length, endIdx + 20);
    const beforeRaw = pageText.slice(ctxStart, hitIdx).replace(/\s+/g, " ");
    const matchRaw = pageText.slice(hitIdx, endIdx);
    const afterRaw = pageText.slice(endIdx, ctxEnd).replace(/\s+/g, " ");
    const snippetBefore = `${ctxStart > 0 ? "…" : ""}${beforeRaw}`;
    const snippetAfter = `${afterRaw}${ctxEnd < pageText.length ? "…" : ""}`;

    results.push({
      id: `p${pageNumber}-m${matchIndexInPage}-${hitIdx}`,
      pageNumber,
      matchIndexInPage,
      startOffset: hitIdx,
      endOffset: endIdx,
      snippetBefore,
      snippetMatch: matchRaw,
      snippetAfter,
      snippet: `${snippetBefore}${matchRaw}${snippetAfter}`.trim(),
    });

    matchIndexInPage += 1;
    cursor = hitIdx + step;
  }

  return results;
}

export interface PdfPositionedTextItem {
  str: string;
  transform: number[];
  width: number;
  height?: number;
}

export interface PdfHighlightRect {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
  matchIndexInPage: number;
}

export type PdfPaperTint = "warm-charcoal" | "eye-care-cream" | "original";

export interface PdfTextLayerSpan {
  key: string;
  str: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  angleDeg: number;
}

export interface PdfAnnotationHighlightInput {
  id: string;
  highlightText: string;
  color: "yellow" | "green" | "blue" | "pink";
}

export interface PdfAnnotationHighlightRect {
  key: string;
  annotationId: string;
  color: "yellow" | "green" | "blue" | "pink";
  left: number;
  top: number;
  width: number;
  height: number;
}

function multiplyAffineTransform(m1: readonly number[], m2: readonly number[]): [number, number, number, number, number, number] {
  const a1 = m1[0] ?? 1;
  const b1 = m1[1] ?? 0;
  const c1 = m1[2] ?? 0;
  const d1 = m1[3] ?? 1;
  const e1 = m1[4] ?? 0;
  const f1 = m1[5] ?? 0;

  const a2 = m2[0] ?? 1;
  const b2 = m2[1] ?? 0;
  const c2 = m2[2] ?? 0;
  const d2 = m2[3] ?? 1;
  const e2 = m2[4] ?? 0;
  const f2 = m2[5] ?? 0;

  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/**
 * 基于 pdfjs-dist 文本项几何信息与当前视口矩阵，计算当前页全部命中关键词的叠加高亮矩形（支持跨 TextItem 拼接命中）。
 */
export function computePdfTextHighlightRects(params: {
  items: PdfPositionedTextItem[];
  query: string;
  viewportTransform: readonly number[];
  viewportScale: number;
  viewportWidth: number;
  viewportHeight: number;
  maxMatches?: number;
}): PdfHighlightRect[] {
  const query = params.query.trim().toLowerCase();
  if (!query || params.items.length === 0) return [];

  const maxMatches = params.maxMatches ?? 50;
  interface SpanEntry {
    item: PdfPositionedTextItem;
    start: number;
    end: number;
  }

  const spans: SpanEntry[] = [];
  const parts: string[] = [];
  let offset = 0;

  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i]!;
    const text = item.str ?? "";
    if (i > 0) {
      parts.push(" ");
      offset += 1;
    }
    const start = offset;
    parts.push(text);
    offset += text.length;
    if (text.length > 0) {
      spans.push({ item, start, end: offset });
    }
  }

  const fullTextLower = parts.join("").toLowerCase();
  const rects: PdfHighlightRect[] = [];
  const step = Math.max(1, query.length);
  let cursor = 0;
  let matchIndexInPage = 0;

  while (cursor <= fullTextLower.length - query.length && matchIndexInPage < maxMatches) {
    const hitStart = fullTextLower.indexOf(query, cursor);
    if (hitStart === -1) break;
    const hitEnd = hitStart + query.length;

    for (let s = 0; s < spans.length; s += 1) {
      const span = spans[s]!;
      if (span.end <= hitStart) continue;
      if (span.start >= hitEnd) break;

      const overlapStart = Math.max(hitStart, span.start) - span.start;
      const overlapEnd = Math.min(hitEnd, span.end) - span.start;
      const charCount = Math.max(1, span.item.str.length);
      const fracStart = overlapStart / charCount;
      const fracWidth = Math.max(0.05, (overlapEnd - overlapStart) / charCount);

      const tx = multiplyAffineTransform(params.viewportTransform, span.item.transform);
      const fontHeight = Math.max(
        10,
        Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || (span.item.height ?? 12) * params.viewportScale,
      );
      const totalItemWidth = Math.max(
        fontHeight * 0.5,
        Math.abs((span.item.width || 0) * params.viewportScale) || charCount * fontHeight * 0.58,
      );

      const rawLeft = tx[4] + fracStart * totalItemWidth;
      const rawTop = tx[5] - fontHeight * 0.92;
      const rawWidth = Math.max(8, fracWidth * totalItemWidth);
      const rawHeight = Math.max(12, fontHeight * 1.15);

      const left = Math.max(0, Math.min(params.viewportWidth - 4, rawLeft));
      const top = Math.max(0, Math.min(params.viewportHeight - 4, rawTop));
      const width = Math.min(params.viewportWidth - left, rawWidth);
      const height = Math.min(params.viewportHeight - top, rawHeight);

      if (width > 1 && height > 1) {
        rects.push({
          key: `hl-${matchIndexInPage}-${s}`,
          left,
          top,
          width,
          height,
          matchIndexInPage,
        });
      }
    }

    matchIndexInPage += 1;
    cursor = hitStart + step;
  }

  return rects;
}

/**
 * 基于 pdfjs-dist 文本项仿射矩阵与当前视口矩阵，计算透明可选中文本层中每个 span 的像素定位。
 */
export function computePdfTextLayerSpans(params: {
  items: PdfPositionedTextItem[];
  viewportTransform: readonly number[];
  viewportScale: number;
  viewportWidth: number;
  viewportHeight: number;
}): PdfTextLayerSpan[] {
  if (!params.items.length || params.viewportWidth <= 0 || params.viewportHeight <= 0) {
    return [];
  }

  const spans: PdfTextLayerSpan[] = [];
  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i]!;
    const str = item.str ?? "";
    if (!str) continue;

    const tx = multiplyAffineTransform(params.viewportTransform, item.transform);
    const fontHeight = Math.max(
      9,
      Math.hypot(tx[2], tx[3]) ||
        Math.hypot(tx[0], tx[1]) ||
        (item.height ?? 12) * params.viewportScale,
    );
    const angleRad = Math.atan2(tx[1], tx[0]);
    const angleDeg = Math.abs(angleRad) > 0.01 ? (angleRad * 180) / Math.PI : 0;
    const rawWidth = Math.max(
      fontHeight * 0.4,
      Math.abs((item.width || 0) * params.viewportScale) || str.length * fontHeight * 0.56,
    );
    const rawLeft = tx[4];
    const rawTop = tx[5] - fontHeight * 0.88;
    const left = Math.max(0, Math.min(params.viewportWidth - 2, rawLeft));
    const top = Math.max(0, Math.min(params.viewportHeight - 2, rawTop));
    const width = Math.max(4, Math.min(params.viewportWidth - left, rawWidth));
    const height = Math.max(10, Math.min(params.viewportHeight - top, fontHeight * 1.12));

    spans.push({
      key: `tl-${i}`,
      str,
      left,
      top,
      width,
      height,
      fontSize: fontHeight,
      angleDeg,
    });
  }

  return spans;
}

/**
 * 基于当前页批注摘录与 pdfjs-dist 文本坐标计算叠加高亮矩形（兼容 CJK 分词空格差异）。
 */
export function computePdfAnnotationHighlightRects(params: {
  items: PdfPositionedTextItem[];
  annotations: ReadonlyArray<PdfAnnotationHighlightInput>;
  viewportTransform: readonly number[];
  viewportScale: number;
  viewportWidth: number;
  viewportHeight: number;
}): PdfAnnotationHighlightRect[] {
  if (!params.items.length || !params.annotations.length) return [];

  const results: PdfAnnotationHighlightRect[] = [];
  for (const ann of params.annotations) {
    const rawNeedle = (ann.highlightText ?? "").trim();
    if (!rawNeedle) continue;

    const rects = computePdfTextHighlightRects({
      items: params.items,
      query: rawNeedle,
      viewportTransform: params.viewportTransform,
      viewportScale: params.viewportScale,
      viewportWidth: params.viewportWidth,
      viewportHeight: params.viewportHeight,
      maxMatches: 8,
    });

    // 若 PDF 文本项切分导致空格差异，尝试按去空白匹配回退
    if (rects.length === 0) {
      const compactNeedle = rawNeedle.replace(/\s+/g, "").toLowerCase();
      if (compactNeedle.length >= 2) {
        const compactCharEntries: Array<{ item: PdfPositionedTextItem; charIdx: number }> = [];
        const compactChars: string[] = [];
        for (const item of params.items) {
          const text = item.str ?? "";
          for (let c = 0; c < text.length; c += 1) {
            const ch = text[c]!;
            if (!/\s/.test(ch)) {
              compactChars.push(ch.toLowerCase());
              compactCharEntries.push({ item, charIdx: c });
            }
          }
        }
        const compactFull = compactChars.join("");
        const hitIdx = compactFull.indexOf(compactNeedle);
        if (hitIdx !== -1) {
          const hitEnd = hitIdx + compactNeedle.length;
          const byItem = new Map<PdfPositionedTextItem, { minChar: number; maxChar: number }>();
          for (let pos = hitIdx; pos < hitEnd; pos += 1) {
            const entry = compactCharEntries[pos];
            if (!entry) continue;
            const prev = byItem.get(entry.item);
            if (!prev) {
              byItem.set(entry.item, { minChar: entry.charIdx, maxChar: entry.charIdx + 1 });
            } else {
              prev.minChar = Math.min(prev.minChar, entry.charIdx);
              prev.maxChar = Math.max(prev.maxChar, entry.charIdx + 1);
            }
          }
          let rectIdx = 0;
          for (const [item, range] of byItem.entries()) {
            const charCount = Math.max(1, item.str.length);
            const fracStart = range.minChar / charCount;
            const fracWidth = Math.max(0.05, (range.maxChar - range.minChar) / charCount);
            const tx = multiplyAffineTransform(params.viewportTransform, item.transform);
            const fontHeight = Math.max(
              10,
              Math.hypot(tx[2], tx[3]) ||
                Math.hypot(tx[0], tx[1]) ||
                (item.height ?? 12) * params.viewportScale,
            );
            const totalItemWidth = Math.max(
              fontHeight * 0.5,
              Math.abs((item.width || 0) * params.viewportScale) || charCount * fontHeight * 0.58,
            );
            const left = Math.max(0, Math.min(params.viewportWidth - 4, tx[4] + fracStart * totalItemWidth));
            const top = Math.max(0, Math.min(params.viewportHeight - 4, tx[5] - fontHeight * 0.92));
            const width = Math.min(params.viewportWidth - left, Math.max(8, fracWidth * totalItemWidth));
            const height = Math.min(params.viewportHeight - top, Math.max(12, fontHeight * 1.15));
            if (width > 1 && height > 1) {
              rects.push({
                key: `compact-${rectIdx}`,
                left,
                top,
                width,
                height,
                matchIndexInPage: 0,
              });
              rectIdx += 1;
            }
          }
        }
      }
    }

    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i]!;
      results.push({
        key: `ann-${ann.id}-${i}-${r.key}`,
        annotationId: ann.id,
        color: ann.color,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
    }
  }

  return results;
}

export interface ScaledImageLayoutSize {
  imageWidth: number;
  imageHeight: number;
  wrapperWidth: number;
  wrapperHeight: number;
}

/**
 * 基于图片自然尺寸、容器基准尺寸、缩放百分比与旋转角度计算真实布局宽高，
 * 避免使用 transform: scale() 在居中容器放大时造成顶部与左侧不可滚动裁切。
 */
export function computeScaledImageLayoutSize(params: {
  naturalWidth: number;
  naturalHeight: number;
  stageWidth: number;
  stageHeight: number;
  zoomPercent: number;
  rotationDeg: number;
}): ScaledImageLayoutSize {
  const safeNatW = Math.max(1, params.naturalWidth || 1);
  const safeNatH = Math.max(1, params.naturalHeight || 1);
  const safeStageW = Math.max(200, params.stageWidth || 720);
  const safeStageH = Math.max(200, params.stageHeight || 480);
  const zoomScale = Math.min(250, Math.max(50, Number.isFinite(params.zoomPercent) ? params.zoomPercent : 100)) / 100;

  const baseFitScale = Math.min(1, safeStageW / safeNatW, safeStageH / safeNatH);
  const imageWidth = Math.max(1, Math.round(safeNatW * baseFitScale * zoomScale));
  const imageHeight = Math.max(1, Math.round(safeNatH * baseFitScale * zoomScale));
  const isQuarterTurn = Math.abs(Math.round(params.rotationDeg / 90)) % 2 === 1;

  return {
    imageWidth,
    imageHeight,
    wrapperWidth: isQuarterTurn ? imageHeight : imageWidth,
    wrapperHeight: isQuarterTurn ? imageWidth : imageHeight,
  };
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
