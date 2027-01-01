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
import {
  buildHighlightedTextSegments,
  buildTextbookAssistantContext,
  canTriggerTextbookPageOcr,
  shouldOpenTextbookPdfReader,
} from "../src/client/features/student/textbook-reader-utils";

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
    // Wave 72C: 严格门控 hasPdf、消除死代码、行内高亮、逐页 OCR 与全局助手上下文
    expect(viewSrc).toContain("shouldOpenTextbookPdfReader");
    expect(viewSrc).toContain("章节精读模式");
    expect(viewSrc).toContain("buildHighlightedTextSegments");
    expect(viewSrc).toContain("<mark");
    expect(viewSrc).not.toContain("dangerouslySetInnerHTML");
    expect(viewSrc).not.toContain("void applyOcrPageResponse");
    expect(viewSrc).toContain("submitDocumentOcrPageLightApi");
    expect(viewSrc).toContain("OCR 补识本页");
    expect(viewSrc).toContain("useRegisterAssistantContext");

    const inlineCardSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/TextbookInlineAnalysisCard.tsx"),
      "utf8",
    );
    expect(inlineCardSrc).toContain("useGlobalAssistantExamLocked");
    expect(inlineCardSrc).toContain("textbook-inline-exam-lock-notice");
  });

  it("严格按 hasPdf 门控 PDF 阅读器初始化，无 PDF 教材不发起 open-reader", () => {
    expect(shouldOpenTextbookPdfReader(true, undefined)).toBe(true);
    expect(shouldOpenTextbookPdfReader(false, undefined)).toBe(false);
    expect(shouldOpenTextbookPdfReader(undefined, undefined)).toBe(false);
    expect(shouldOpenTextbookPdfReader(undefined, true)).toBe(true);
    expect(shouldOpenTextbookPdfReader(undefined, false)).toBe(false);
    // 详情接口明确返回 false 时覆盖列表态
    expect(shouldOpenTextbookPdfReader(true, false)).toBe(false);
  });

  it("安全切分正文行内批注高亮片段，支持多颜色、长片段优先防重叠且不做 HTML 拼接", () => {
    const content = "直角三角形中，勾股定理表达式为 a²+b²=c²，其中勾股定理适用于所有平面直角三角形。";
    const segments = buildHighlightedTextSegments(content, [
      { id: "ann_short", highlightText: "勾股", color: "blue" },
      { id: "ann_long", highlightText: "勾股定理", color: "yellow" },
      { id: "ann_formula", highlightText: "a²+b²=c²", color: "green" },
      { id: "ann_missing", highlightText: "不存在的摘录", color: "pink" },
    ]);

    const highlighted = segments.filter((s) => s.annotationId);
    expect(highlighted).toEqual([
      { text: "勾股定理", annotationId: "ann_long", color: "yellow" },
      { text: "a²+b²=c²", annotationId: "ann_formula", color: "green" },
      { text: "勾股定理", annotationId: "ann_long", color: "yellow" },
    ]);
    // 拼接所有分段必须完整还原原文
    expect(segments.map((s) => s.text).join("")).toBe(content);

    // 无批注或空正文回退安全
    expect(buildHighlightedTextSegments("", [])).toEqual([]);
    expect(buildHighlightedTextSegments("<script>alert(1)</script>", [])).toEqual([
      { text: "<script>alert(1)</script>" },
    ]);
  });

  it("准确判断单页 OCR 补识按钮的权限、考试锁定与页面展示时机", () => {
    const builtinDetail = {
      document: makeDoc({
        r2Key: "builtin-textbooks/tb_math_8a.pdf",
        uploaderUserId: "teacher_1",
        scannedPages: [3, 5],
      }),
      chunks: [],
      annotations: [],
    };
    const personalDetail = {
      document: makeDoc({
        r2Key: "schools/school_1/textbook-docs/student-tb-1/1700000000-scan.pdf",
        uploaderUserId: "stu_1",
        scannedPages: [3, 5],
      }),
      chunks: [],
      annotations: [],
    };

    // 无文档时不显示
    expect(
      canTriggerTextbookPageOcr({
        docDetail: null,
        currentPage: 3,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "teacher",
        currentUserId: "teacher_1",
      }),
    ).toBe(false);

    // 内置教材一律禁止触发 OCR（即使角色为学生、教师或管理员）
    expect(
      canTriggerTextbookPageOcr({
        docDetail: builtinDetail,
        currentPage: 3,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_1",
      }),
    ).toBe(false);
    expect(
      canTriggerTextbookPageOcr({
        docDetail: builtinDetail,
        currentPage: 3,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "admin",
        currentUserId: "admin_1",
      }),
    ).toBe(false);

    // 个人上传扫描件：拥有者在非考试锁定时允许在 scannedPages 或缺失分块页触发
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 3,
        activeChunk: makeChunk(3, "已有粗略文本"),
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_1",
        isExamLocked: false,
      }),
    ).toBe(true);
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 4,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_1",
        isExamLocked: false,
      }),
    ).toBe(true);

    // 考试锁定态一律禁止触发
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 3,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_1",
        isExamLocked: true,
      }),
    ).toBe(false);

    // 非文档拥有者的学生禁止触发
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 3,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_other",
        isExamLocked: false,
      }),
    ).toBe(false);

    // 正在加载当前页分块时不闪烁显示
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 4,
        activeChunk: null,
        chunkLoadingPage: 4,
        userRole: "student",
        currentUserId: "stu_1",
      }),
    ).toBe(false);

    // 非扫描页且已有正文时不显示
    expect(
      canTriggerTextbookPageOcr({
        docDetail: personalDetail,
        currentPage: 4,
        activeChunk: makeChunk(4, "完整正文内容"),
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "stu_1",
      }),
    ).toBe(false);
  });

  it("正确构造教材阅读态与书架概览态的全局助手上下文", () => {
    const shelfCtx = buildTextbookAssistantContext({
      activeBook: null,
      currentPage: 1,
      totalPages: 12,
      selectedExcerpt: "",
      shelfCount: 4,
      subjectTab: "数学",
    });
    expect(shelfCtx.sectionLabel).toBe("电子教材书架");
    expect(shelfCtx.entities).toEqual([]);
    expect(shelfCtx.contextSummary).toContain("4 本教材");
    expect(shelfCtx.contextSummary).toContain("数学");

    const readingCtx = buildTextbookAssistantContext({
      activeBook: {
        id: "tb_bj_mid_8_math_1",
        regionCode: "bj",
        regionNameZh: "北京",
        regionNameEn: "Beijing",
        stage: "middle",
        schoolSystem: "6-3",
        gradeLevel: 8,
        semester: "上册",
        semesterEn: "Term 1",
        subjectCode: "math",
        subjectZh: "数学",
        subjectEn: "Math",
        titleZh: "八年级数学上册",
        titleEn: "Grade 8 Math",
        editionName: "人教版",
        publisher: "人民教育出版社",
        revisionYear: 2024,
        curriculumStandardZh: "义务教育数学课程标准",
        curriculumStandardEn: "Math Standard",
        chapterCount: 5,
        hasPdf: false,
      },
      activeChapter: {
        id: "ch_11_1",
        textbookId: "tb_bj_mid_8_math_1",
        parentId: null,
        sortOrder: 1,
        nodeType: "section",
        code: "11.1",
        titleZh: "与三角形有关的线段",
        titleEn: "Segments in Triangles",
        learningObjectives: "掌握三角形三边关系",
        keyPoints: ["两边之和大于第三边"],
        curriculumStandard: "",
        startPage: 1,
        endPage: 6,
        children: [],
      },
      currentPage: 2,
      totalPages: 24,
      selectedExcerpt: "三角形任意两边之和大于第三边",
      shelfCount: 4,
      subjectTab: "all",
    });

    expect(readingCtx.sectionLabel).toContain("八年级数学上册");
    expect(readingCtx.entities).toHaveLength(2);
    expect(readingCtx.entities?.[0]).toMatchObject({
      type: "textbook",
      id: "tb_bj_mid_8_math_1",
      label: "八年级数学上册",
    });
    expect(readingCtx.entities?.[1]).toMatchObject({
      type: "chapter",
      id: "ch_11_1",
      sublabel: "第 2 页",
    });
    expect(readingCtx.contextSummary).toContain("第 2/24 页");
    expect(readingCtx.contextSummary).toContain("三角形任意两边之和大于第三边");
  });
});
