import type {
  DocumentChunkItem,
  SubmitOcrPageRequest,
  TextbookDocumentDetailResponse,
  TextbookDocumentItem,
} from "@shared/types";
import { requestJson } from "./api";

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

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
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
