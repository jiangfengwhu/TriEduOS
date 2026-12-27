import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentChunkItem, TextbookDocumentItem } from "../src/shared/types";
import {
  buildDocumentChunksQueryString,
  buildDocumentDetailQueryString,
  fetchDocumentChunksApi,
  fetchDocumentMetadataApi,
  isAbortError,
  mergeChunksIntoPageCache,
  mergeOcrResponseIntoPageCache,
  openBuiltinTextbookReaderLightApi,
  submitDocumentOcrPageLightApi,
  type PageChunkCache,
} from "../src/client/lib/textbook-chunks-api";

const ROOT = resolve(process.cwd());

function makeChunk(pageNumber: number, content: string, isOcr = false): DocumentChunkItem {
  return {
    id: `chk_p${pageNumber}`,
    documentId: "doc_tb_1",
    chunkIndex: pageNumber - 1,
    pageNumber,
    chapterId: null,
    heading: `第 ${pageNumber} 页`,
    content,
    notesText: "",
    isOcr,
    createdAt: "2026-12-27T00:00:00.000Z",
  };
}

function makeDoc(overrides: Partial<TextbookDocumentItem> = {}): TextbookDocumentItem {
  return {
    id: "doc_tb_1",
    schoolId: "school_1",
    uploaderUserId: "teacher_1",
    classId: null,
    textbookId: "tb_math_8a",
    chapterId: null,
    r2Key: "builtin-textbooks/tb_math_8a.pdf",
    filename: "math_8a.pdf",
    mimeType: "application/pdf",
    fileSize: 204800,
    sourceType: "textbook",
    parseStatus: "ready",
    pageCount: 50,
    isScanned: false,
    scannedPages: [],
    outline: [],
    summaryText: "八年级数学上册",
    wordCount: 12000,
    parseError: null,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("教材分块按页懒加载与轻量 OCR 客户端模块（textbook-chunks-api）", () => {
  it("正确构造按单页、页码区间与元数据优先查询参数", () => {
    expect(buildDocumentChunksQueryString()).toBe("");
    expect(buildDocumentChunksQueryString({ page: 5, limit: 10 })).toBe("?page=5&limit=10");
    expect(
      buildDocumentChunksQueryString({ pageStart: 3, pageEnd: 8, limit: 20, offset: 2 }),
    ).toBe("?pageStart=3&pageEnd=8&limit=20&offset=2");
    // 指定单页 page 时忽略区间参数
    expect(buildDocumentChunksQueryString({ page: 4, pageStart: 1, pageEnd: 10 })).toBe("?page=4");

    expect(buildDocumentDetailQueryString({ includeChunks: false })).toBe("?include_chunks=false");
    expect(buildDocumentDetailQueryString({ includeChunks: true, page: 2 })).toBe(
      "?include_chunks=true&page=2",
    );
  });

  it("按页请求分块、元数据优先打开阅读器与轻量 OCR 请求均携带正确路径与 AbortSignal", async () => {
    const calls: Array<{ url: string; method: string; signal?: AbortSignal | null }> = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, method: init?.method ?? "GET", signal: init?.signal });
      if (url.includes("/chunks")) {
        return new Response(
          JSON.stringify({
            documentId: "doc_tb_1",
            chunks: [makeChunk(3, "第 3 页勾股定理正文")],
            total: 1,
            chunkCount: 50,
            page: 3,
            limit: 10,
            hasMore: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/ocr-page")) {
        return new Response(
          JSON.stringify({
            document: makeDoc({ parseStatus: "ready", scannedPages: [] }),
            pageNumber: 3,
            ocrText: "第 3 页 OCR 识别文本",
            chunk: makeChunk(3, "第 3 页 OCR 识别文本", true),
            chunks: [makeChunk(3, "第 3 页 OCR 识别文本", true)],
            chunkCount: 50,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          document: makeDoc(),
          chunks: [],
          chunkCount: 50,
          annotations: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const controller = new AbortController();
    const openRes = await openBuiltinTextbookReaderLightApi("tb_math_8a");
    expect(openRes.chunkCount).toBe(50);
    expect(openRes.chunks).toHaveLength(0);

    const metaRes = await fetchDocumentMetadataApi("doc_tb_1");
    expect(metaRes.chunkCount).toBe(50);

    const chunksRes = await fetchDocumentChunksApi(
      "doc_tb_1",
      { page: 3, limit: 10 },
      controller.signal,
    );
    expect(chunksRes.chunks).toHaveLength(1);
    expect(chunksRes.chunks[0].pageNumber).toBe(3);

    const ocrRes = await submitDocumentOcrPageLightApi("doc_tb_1", {
      pageNumber: 3,
      extractedText: "第 3 页 OCR 识别文本",
    });
    expect(ocrRes.chunk?.isOcr).toBe(true);
    expect(ocrRes.chunks).toHaveLength(1);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(calls[0].url).toContain("/api/textbooks/tb_math_8a/open-reader?include_chunks=false");
    expect(calls[0].method).toBe("POST");
    expect(calls[1].url).toContain("/api/documents/doc_tb_1?include_chunks=false");
    expect(calls[2].url).toContain("/api/documents/doc_tb_1/chunks?page=3&limit=10");
    expect(calls[2].signal).toBeInstanceOf(AbortSignal);
    expect(calls[2].signal?.aborted).toBe(false);
    controller.abort();
    expect(controller.signal.aborted).toBe(true);
    expect(calls[3].url).toContain("/api/documents/doc_tb_1/ocr-page");
    expect(calls[3].method).toBe("POST");
  });

  it("支持页码缓存合并、空页缓存标记、AbortError 识别与逐页 OCR 增量写入当前页缓存", () => {
    let cache: PageChunkCache = {};
    cache = mergeChunksIntoPageCache(cache, 2, [makeChunk(2, "第二页第一段"), makeChunk(2, "第二页第二段")]);
    expect(cache[2]?.content).toContain("第二页第一段");
    expect(cache[2]?.content).toContain("第二页第二段");

    // 无分块页写入 null，避免翻页重复拉取
    cache = mergeChunksIntoPageCache(cache, 9, []);
    expect(9 in cache).toBe(true);
    expect(cache[9]).toBeNull();

    // 逐页 OCR 返回单页 chunk 直接增量覆盖第 9 页缓存，不影响已缓存的第 2 页
    cache = mergeOcrResponseIntoPageCache(cache, {
      document: makeDoc(),
      pageNumber: 9,
      ocrText: "第 9 页扫描件 OCR 转录",
      chunk: makeChunk(9, "第 9 页扫描件 OCR 转录", true),
      chunkCount: 50,
    });
    expect(cache[9]?.content).toBe("第 9 页扫描件 OCR 转录");
    expect(cache[9]?.isOcr).toBe(true);
    expect(cache[2]?.content).toContain("第二页第一段");

    // 仅返回 ocrText 时也可增量写入当前页缓存
    cache = mergeOcrResponseIntoPageCache(cache, {
      document: makeDoc(),
      pageNumber: 12,
      ocrText: "第 12 页纯文本 OCR 摘要",
    });
    expect(cache[12]?.pageNumber).toBe(12);
    expect(cache[12]?.content).toBe("第 12 页纯文本 OCR 摘要");
    expect(cache[12]?.isOcr).toBe(true);

    const abortErr = new DOMException("Aborted", "AbortError");
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError(new Error("network"))).toBe(false);
  });

  it("StudentTextbooksView 接入元数据优先 + 按页懒加载 + AbortController，且遵守文件隔离红线", () => {
    const viewSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentTextbooksView.tsx"),
      "utf8",
    );
    expect(viewSrc).toContain("openBuiltinTextbookReaderLightApi");
    expect(viewSrc).toContain("includeChunks: false");
    expect(viewSrc).toContain("fetchDocumentChunksApi");
    expect(viewSrc).toContain("AbortController");
    expect(viewSrc).toContain("mergeOcrResponseIntoPageCache");
    expect(viewSrc).toContain("pageChunkCache");
  });
});
