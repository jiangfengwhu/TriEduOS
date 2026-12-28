import type {
  ClassTextbookBindingItem,
  CustomTextbookChapterDraft,
  DocumentChunkItem,
  SubmitOcrPageRequest,
  TextbookDocumentDetailResponse,
  TextbookDocumentItem,
} from "@shared/types";
import { ApiError, requestJson } from "./api";
import { isAbortError } from "./abort";

export interface DocumentChunksQueryParams {
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  limit?: number;
  offset?: number;
}

export interface DocumentDetailQueryOptions extends DocumentChunksQueryParams {
  includeChunks?: boolean;
}

export interface DocumentChunksPageResponse {
  documentId: string;
  chunks: DocumentChunkItem[];
  total: number;
  chunkCount: number;
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  limit?: number;
  offset?: number;
  hasMore: boolean;
}

export interface LightweightDocumentDetailResponse extends TextbookDocumentDetailResponse {
  chunkCount?: number;
}

export interface DocumentOcrPageLightResponse {
  document: TextbookDocumentItem;
  pageNumber?: number;
  ocrText?: string;
  chunk?: DocumentChunkItem;
  chunks?: DocumentChunkItem[];
  chunkCount?: number;
  pdfUrl?: string;
}

export type PageChunkCache = Record<number, DocumentChunkItem | null>;

export function buildDocumentChunksQueryString(params?: DocumentChunksQueryParams): string {
  if (!params) return "";
  const qs = new URLSearchParams();
  if (typeof params.page === "number" && params.page > 0) {
    qs.set("page", String(Math.floor(params.page)));
  } else {
    if (typeof params.pageStart === "number" && params.pageStart > 0) {
      qs.set("pageStart", String(Math.floor(params.pageStart)));
    }
    if (typeof params.pageEnd === "number" && params.pageEnd > 0) {
      qs.set("pageEnd", String(Math.floor(params.pageEnd)));
    }
  }
  if (typeof params.limit === "number" && params.limit > 0) {
    qs.set("limit", String(Math.floor(params.limit)));
  }
  if (typeof params.offset === "number" && params.offset > 0) {
    qs.set("offset", String(Math.floor(params.offset)));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

export function buildDocumentDetailQueryString(options?: DocumentDetailQueryOptions): string {
  if (!options) return "";
  const qs = new URLSearchParams();
  if (typeof options.includeChunks === "boolean") {
    qs.set("include_chunks", options.includeChunks ? "true" : "false");
  }
  if (typeof options.page === "number" && options.page > 0) {
    qs.set("page", String(Math.floor(options.page)));
  } else {
    if (typeof options.pageStart === "number" && options.pageStart > 0) {
      qs.set("pageStart", String(Math.floor(options.pageStart)));
    }
    if (typeof options.pageEnd === "number" && options.pageEnd > 0) {
      qs.set("pageEnd", String(Math.floor(options.pageEnd)));
    }
  }
  if (typeof options.limit === "number" && options.limit > 0) {
    qs.set("limit", String(Math.floor(options.limit)));
  }
  if (typeof options.offset === "number" && options.offset > 0) {
    qs.set("offset", String(Math.floor(options.offset)));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

/**
 * 按页或页码区间懒加载教材文档分块（GET /api/documents/:id/chunks）。
 */
export function fetchDocumentChunksApi(
  documentId: string,
  params?: DocumentChunksQueryParams,
  signal?: AbortSignal,
): Promise<DocumentChunksPageResponse> {
  const suffix = buildDocumentChunksQueryString(params);
  return requestJson<DocumentChunksPageResponse>(
    `/documents/${encodeURIComponent(documentId)}/chunks${suffix}`,
    { signal },
  );
}

/**
 * 元数据优先加载文档详情（默认 include_chunks=false，不拉取全本分块）。
 */
export function fetchDocumentMetadataApi(
  documentId: string,
  options: DocumentDetailQueryOptions = { includeChunks: false },
  signal?: AbortSignal,
): Promise<LightweightDocumentDetailResponse> {
  const merged: DocumentDetailQueryOptions = {
    includeChunks: false,
    ...options,
  };
  const suffix = buildDocumentDetailQueryString(merged);
  return requestJson<LightweightDocumentDetailResponse>(
    `/documents/${encodeURIComponent(documentId)}${suffix}`,
    { signal },
  );
}

/**
 * 元数据优先打开内置教材阅读器（POST /api/textbooks/:id/open-reader?include_chunks=false）。
 */
export function openBuiltinTextbookReaderLightApi(
  textbookId: string,
  options: DocumentDetailQueryOptions = { includeChunks: false },
  signal?: AbortSignal,
): Promise<LightweightDocumentDetailResponse> {
  const merged: DocumentDetailQueryOptions = {
    includeChunks: false,
    ...options,
  };
  const suffix = buildDocumentDetailQueryString(merged);
  return requestJson<LightweightDocumentDetailResponse>(
    `/textbooks/${encodeURIComponent(textbookId)}/open-reader${suffix}`,
    {
      method: "POST",
      signal,
    },
  );
}

/**
 * 轻量级逐页 OCR 提交（POST /api/documents/:id/ocr-page），仅接收更新后的元数据与当前页分块摘要。
 */
export function submitDocumentOcrPageLightApi(
  documentId: string,
  payload: SubmitOcrPageRequest,
  signal?: AbortSignal,
): Promise<DocumentOcrPageLightResponse> {
  return requestJson<DocumentOcrPageLightResponse>(
    `/documents/${encodeURIComponent(documentId)}/ocr-page`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    },
  );
}

export { isAbortError };

// ==================== Class Textbook Bindings API (GET/POST/DELETE /api/textbooks/bindings) ====================

export interface TextbookBindingsListResponse {
  bindings: ClassTextbookBindingItem[];
}

export interface UpsertTextbookBindingRequest {
  classId: string;
  textbookId: string;
  subjectCode?: string;
  note?: string;
}

export interface UpsertTextbookBindingResponse {
  binding: ClassTextbookBindingItem;
}

export interface DeleteTextbookBindingResponse {
  deleted: boolean;
}

/**
 * 查询班级教材绑定列表（GET /api/textbooks/bindings）。
 */
export function fetchTextbookBindingsApi(
  params?: { classId?: string; studentId?: string },
  signal?: AbortSignal,
): Promise<TextbookBindingsListResponse> {
  const qs = new URLSearchParams();
  if (params?.classId?.trim()) qs.set("classId", params.classId.trim());
  if (params?.studentId?.trim()) qs.set("studentId", params.studentId.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<TextbookBindingsListResponse>(`/textbooks/bindings${suffix}`, { signal });
}

/**
 * 新增或更新班级教材绑定（POST /api/textbooks/bindings）。
 */
export function upsertTextbookBindingApi(
  payload: UpsertTextbookBindingRequest,
): Promise<UpsertTextbookBindingResponse> {
  return requestJson<UpsertTextbookBindingResponse>("/textbooks/bindings", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * 删除指定班级教材绑定（DELETE /api/textbooks/bindings/:id）。
 */
export function deleteTextbookBindingApi(
  bindingId: string,
): Promise<DeleteTextbookBindingResponse> {
  return requestJson<DeleteTextbookBindingResponse>(
    `/textbooks/bindings/${encodeURIComponent(bindingId)}`,
    {
      method: "DELETE",
    },
  );
}

// ==================== Scanned PDF Visual TOC Extraction & Rate-Limited Batch OCR ====================

export interface OcrPageTextResult {
  pageNumber: number;
  text: string;
}

export interface BatchOcrProgress {
  completed: number;
  total: number;
  succeeded: number;
  failed: number;
  currentPage: number;
  lastError?: string;
}

export interface BatchOcrResult {
  pages: OcrPageTextResult[];
  succeeded: number;
  failed: number;
  cancelled: boolean;
  visionNotConfigured: boolean;
  lastError?: string;
}

export interface BatchOcrOptions {
  pageNumbers: number[];
  renderPage: (pageNumber: number, signal: AbortSignal) => Promise<string>;
  submitOcr: (
    pageNumber: number,
    imageDataUrl: string,
    signal: AbortSignal,
  ) => Promise<DocumentOcrPageLightResponse>;
  concurrency?: number;
  pageTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (progress: BatchOcrProgress) => void;
}

export function isVisionNotConfiguredError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.code === "VISION_NOT_CONFIGURED" || err.status === 503) {
      return true;
    }
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes("vision_not_configured") ||
      msg.includes("vision ocr service is not configured") ||
      msg.includes("vision ocr service is unavailable") ||
      msg.includes("未配置视觉模型")
    ) {
      return true;
    }
  }
  return false;
}

const RE_ZH_UNIT = /^(第[一二三四五六七八九十百千万0-9]+[章单元篇部分][\s：:·._-]*.*)$/;
const RE_ZH_SECTION = /^(第[一二三四五六七八九十百千万0-9]+[节课讲][\s：:·._-]*.*)$/;
const RE_EN_UNIT = /^((?:Unit|Chapter|Module|Part)\s+\d+[\s:.-]*.*)$/i;
const RE_NUM_SECTION = /^(\d+\.\d+(?:\.\d+)?\s+.+)$/;
const RE_TRAILING_PAGE = /[\s.·…\-—]+(\d{1,4})\s*$/;
const RE_LEADING_CODE =
  /^((?:第[一二三四五六七八九十百千万0-9]+[章单元节课讲篇部分])|(?:(?:Unit|Chapter|Module|Lesson)\s+\d+)|(?:\d+(?:\.\d+)+))[\s：:·._-]*(.*)$/i;

/**
 * 从扫描版 PDF 前部页面 OCR 识别得到的 Markdown 文本中提取结构化章节目录草案。
 */
export function extractOutlineDraftsFromOcrPages(
  pages: OcrPageTextResult[],
  totalPages: number,
): CustomTextbookChapterDraft[] {
  const safeTotal = Math.max(1, totalPages || 1);
  const rawEntries: Array<{
    nodeType: "unit" | "section";
    code: string;
    titleZh: string;
    startPage: number;
  }> = [];
  const seen = new Set<string>();

  const sortedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  for (const pg of sortedPages) {
    const lines = pg.text.replace(/\r\n/g, "\n").split("\n");
    for (const rawLine of lines) {
      const cleaned = rawLine
        .replace(/^#+\s*/, "")
        .replace(/^[-*•]\s+/, "")
        .replace(/\*\*/g, "")
        .trim();
      if (!cleaned || cleaned.length < 3 || cleaned.length > 80) continue;

      let nodeType: "unit" | "section" | null = null;
      if (RE_ZH_UNIT.test(cleaned) || RE_EN_UNIT.test(cleaned)) {
        nodeType = "unit";
      } else if (RE_ZH_SECTION.test(cleaned) || RE_NUM_SECTION.test(cleaned)) {
        nodeType = "section";
      }
      if (!nodeType) continue;

      let startPage = Math.max(1, pg.pageNumber);
      let titleText = cleaned;
      const pageMatch = RE_TRAILING_PAGE.exec(cleaned);
      if (pageMatch) {
        const parsed = Number.parseInt(pageMatch[1], 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= Math.max(safeTotal, 2000)) {
          startPage = parsed;
          titleText = cleaned.replace(RE_TRAILING_PAGE, "").trim();
        }
      }
      titleText = titleText.replace(/[.·…\-—]+$/, "").trim();
      if (titleText.length < 2) continue;

      const normKey = titleText.toLowerCase().replace(/\s+/g, "");
      if (seen.has(normKey)) continue;
      seen.add(normKey);

      let code = "";
      let titleZh = titleText;
      const codeMatch = RE_LEADING_CODE.exec(titleText);
      if (codeMatch) {
        code = codeMatch[1].trim();
        const rest = codeMatch[2].trim();
        titleZh = rest || code;
      }

      rawEntries.push({
        nodeType,
        code,
        titleZh: titleZh.slice(0, 100),
        startPage,
      });
      if (rawEntries.length >= 60) break;
    }
    if (rawEntries.length >= 60) break;
  }

  if (rawEntries.length === 0) return [];

  // Infer endPage from the next sibling/unit startPage - 1
  return rawEntries.map((entry, idx) => {
    let nextStart = safeTotal + 1;
    for (let j = idx + 1; j < rawEntries.length; j += 1) {
      const candidate = rawEntries[j];
      if (candidate.startPage <= entry.startPage) continue;
      if (entry.nodeType === "unit" ? candidate.nodeType === "unit" : true) {
        nextStart = candidate.startPage;
        break;
      }
    }
    const endPage = Math.max(entry.startPage, Math.min(safeTotal, nextStart - 1));
    return {
      nodeType: entry.nodeType,
      code: entry.code,
      titleZh: entry.titleZh,
      startPage: entry.startPage,
      endPage,
    };
  });
}

/**
 * 限流分批执行扫描页渲染与视觉 OCR（并发严格 ≤ 2、支持单页超时、可取消与未配置视觉模型提前降级）。
 */
export async function runBatchOcrPages(options: BatchOcrOptions): Promise<BatchOcrResult> {
  const uniquePages = Array.from(
    new Set(options.pageNumbers.filter((p) => Number.isInteger(p) && p > 0)),
  ).sort((a, b) => a - b);

  const total = uniquePages.length;
  if (total === 0) {
    return {
      pages: [],
      succeeded: 0,
      failed: 0,
      cancelled: false,
      visionNotConfigured: false,
    };
  }

  const maxConcurrency = Math.min(2, Math.max(1, Math.floor(options.concurrency ?? 2)));
  const pageTimeoutMs = Math.max(1000, Math.floor(options.pageTimeoutMs ?? 45_000));
  const internalAbort = new AbortController();

  const onExternalAbort = () => {
    internalAbort.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      return {
        pages: [],
        succeeded: 0,
        failed: 0,
        cancelled: true,
        visionNotConfigured: false,
      };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let cursor = 0;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let visionNotConfigured = false;
  let lastError: string | undefined;
  const pages: OcrPageTextResult[] = [];

  const runWorker = async () => {
    while (true) {
      if (internalAbort.signal.aborted || options.signal?.aborted || visionNotConfigured) {
        return;
      }
      const idx = cursor;
      cursor += 1;
      if (idx >= total) return;

      const pageNumber = uniquePages[idx];
      const pageController = new AbortController();
      const abortPage = () => pageController.abort();
      internalAbort.signal.addEventListener("abort", abortPage, { once: true });
      const timer = setTimeout(() => pageController.abort(), pageTimeoutMs);

      try {
        const imageDataUrl = await options.renderPage(pageNumber, pageController.signal);
        if (pageController.signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const resp = await options.submitOcr(pageNumber, imageDataUrl, pageController.signal);
        const text = (
          resp.ocrText ??
          resp.chunk?.content ??
          resp.chunks?.[0]?.content ??
          ""
        ).trim();
        if (text) {
          pages.push({ pageNumber, text });
        }
        succeeded += 1;
        completed += 1;
        options.onProgress?.({
          completed,
          total,
          succeeded,
          failed,
          currentPage: pageNumber,
        });
      } catch (err) {
        if (options.signal?.aborted || internalAbort.signal.aborted) {
          return;
        }
        if (isVisionNotConfiguredError(err)) {
          visionNotConfigured = true;
          lastError = err instanceof Error ? err.message : "当前环境未配置多模态视觉模型";
          internalAbort.abort();
          return;
        }
        failed += 1;
        completed += 1;
        lastError = isAbortError(err)
          ? `第 ${pageNumber} 页识别超时`
          : err instanceof Error
            ? err.message
            : `第 ${pageNumber} 页识别失败`;
        options.onProgress?.({
          completed,
          total,
          succeeded,
          failed,
          currentPage: pageNumber,
          lastError,
        });
      } finally {
        clearTimeout(timer);
        internalAbort.signal.removeEventListener("abort", abortPage);
      }
    }
  };

  try {
    const workerCount = Math.min(maxConcurrency, total);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  pages.sort((a, b) => a.pageNumber - b.pageNumber);
  return {
    pages,
    succeeded,
    failed,
    cancelled: Boolean(options.signal?.aborted) && !visionNotConfigured,
    visionNotConfigured,
    lastError,
  };
}

/**
 * 将按页查询返回的分块合并进页码缓存；若同一页含多条分块则合并正文，若请求页无分块则记录为 null 防止重复请求。
 */
export function mergeChunksIntoPageCache(
  prev: PageChunkCache,
  requestedPage: number,
  chunks: DocumentChunkItem[],
): PageChunkCache {
  const next: PageChunkCache = { ...prev };
  const grouped = new Map<number, DocumentChunkItem[]>();
  for (const ch of chunks) {
    const p = ch.pageNumber > 0 ? ch.pageNumber : requestedPage;
    const list = grouped.get(p);
    if (list) {
      list.push(ch);
    } else {
      grouped.set(p, [ch]);
    }
  }
  for (const [page, list] of grouped.entries()) {
    if (list.length === 1) {
      next[page] = list[0];
    } else {
      const first = list[0];
      next[page] = {
        ...first,
        content: list
          .map((item) => item.content.trim())
          .filter(Boolean)
          .join("\n\n"),
        notesText: list
          .map((item) => item.notesText.trim())
          .filter(Boolean)
          .join("\n"),
      };
    }
  }
  if (requestedPage > 0 && !(requestedPage in next)) {
    next[requestedPage] = null;
  }
  return next;
}

/**
 * 逐页 OCR 返回后直接增量写入当前页分块缓存，无需重新拉取整本分块。
 */
export function mergeOcrResponseIntoPageCache(
  prev: PageChunkCache,
  response: DocumentOcrPageLightResponse,
  fallbackPage?: number,
): PageChunkCache {
  const targetPage =
    response.chunk?.pageNumber ??
    response.pageNumber ??
    response.chunks?.[0]?.pageNumber ??
    fallbackPage ??
    0;
  if (targetPage <= 0) return prev;

  if (response.chunk) {
    return mergeChunksIntoPageCache(prev, targetPage, [response.chunk]);
  }
  if (response.chunks && response.chunks.length > 0) {
    const matched = response.chunks.filter((c) => c.pageNumber === targetPage);
    return mergeChunksIntoPageCache(prev, targetPage, matched.length > 0 ? matched : [response.chunks[0]]);
  }
  if (response.ocrText && response.ocrText.trim()) {
    const existing = prev[targetPage];
    const now = new Date().toISOString();
    return {
      ...prev,
      [targetPage]: {
        id: existing?.id ?? `ocr-page-${targetPage}`,
        documentId: response.document?.id ?? existing?.documentId ?? "",
        chunkIndex: existing?.chunkIndex ?? Math.max(0, targetPage - 1),
        pageNumber: targetPage,
        chapterId: response.document?.chapterId ?? existing?.chapterId ?? null,
        heading: existing?.heading || `第 ${targetPage} 页（OCR 识别）`,
        content: response.ocrText.trim(),
        notesText: existing?.notesText ?? "",
        isOcr: true,
        createdAt: existing?.createdAt ?? now,
      },
    };
  }
  return prev;
}
