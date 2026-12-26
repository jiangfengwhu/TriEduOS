import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: "" } },
}));
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

import PdfAnnotatorViewer, {
  extractAnnotationBoxes,
  filterValidOutlineItems,
  formatAnnotationsAsMarkdown,
  isBuiltinTextbookDocument,
  PDF_OPTIONS,
  PdfFallbackCard,
} from "../src/client/components/textbooks/PdfAnnotatorViewer";
import {
  formatPdfFileSize,
  SUBJECT_OPTIONS,
  TextbookLibraryPanel,
} from "../src/client/components/textbooks/TextbookLibraryPanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import type {
  TextbookAnnotationItem,
  TextbookChapterNode,
  TextbookDetailResponse,
  TextbookDocumentDetailResponse,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

const SAMPLE_DETAIL: TextbookDocumentDetailResponse = {
  document: {
    id: "doc_pep_math_1",
    schoolId: "sch_1",
    uploaderUserId: "usr_1",
    classId: null,
    textbookId: "tb_pep_g9_math_1",
    chapterId: null,
    r2Key: "",
    filename: "义务教育教科书·数学_九年级上册（2022版课标修订）.pdf",
    mimeType: "application/pdf",
    fileSize: 17284611,
    sourceType: "textbook",
    parseStatus: "ready",
    pageCount: 148,
    isScanned: false,
    scannedPages: [],
    outline: [
      { title: "第二十一章 一元二次方程", pageNumber: 1, level: 0 },
      { title: "21.1 一元二次方程", pageNumber: 2, level: 1 },
    ],
    summaryText: "人教版数学九年级上册",
    wordCount: 0,
    parseError: null,
    pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
  chunks: [],
  annotations: [
    {
      id: "ann_1",
      documentId: "doc_pep_math_1",
      schoolId: "sch_1",
      userId: "stu_1",
      authorName: "张宇涵",
      pageNumber: 5,
      highlightText: "一元二次方程的一般形式为 ax² + bx + c = 0 (a ≠ 0)",
      noteContent: "注意二次项系数 a 不能为 0",
      color: "yellow",
      rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.04 },
      createdAt: "2026-01-02T08:00:00Z",
      updatedAt: "2026-01-02T08:00:00Z",
    },
  ],
  pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
};

describe("Stage 2 Textbook Bookshelf & Three-Column PDF Workbench", () => {
  it("renders TextbookLibraryPanel and PdfAnnotatorViewer safely on SSR without ThemeProvider", () => {
    const libraryHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(TextbookLibraryPanel, {
            role: "teacher",
            currentUserId: "tch_1",
          }),
        ),
      ),
    );
    expect(libraryHtml).toContain("textbook-has-pdf-toggle");
    expect(libraryHtml).toContain("textbook-view-shelf");
    expect(libraryHtml).toContain("textbook-view-list");

    const readerHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: SAMPLE_DETAIL.document.id,
            initialDetail: SAMPLE_DETAIL,
            role: "student",
            currentUserId: "stu_1",
            textbookMeta: {
              id: "tb_pep_g9_math_1",
              title: "人教版数学九年级上册（2022版课标修订）",
              subject: "数学",
              subjectCode: "math",
            },
            onClose: () => {},
          }),
        ),
      ),
    );
    expect(readerHtml).toContain("pdf-page-jump-input");
    expect(readerHtml).toContain("pdf-fit-width-button");
    expect(readerHtml).toContain("pdf-export-markdown-button");
    expect(readerHtml).toContain("人教版数学九年级上册");
  });

  it("enables PDF.js Range streaming options (disableAutoFetch + 256 KiB rangeChunkSize)", () => {
    expect(PDF_OPTIONS.disableAutoFetch).toBe(true);
    expect(PDF_OPTIONS.disableStream).toBe(false);
    expect(PDF_OPTIONS.rangeChunkSize).toBe(262144);
    expect(PDF_OPTIONS.withCredentials).toBe(true);
  });

  it("formats annotations into clean sorted Markdown in both zh-CN and en", () => {
    const emptyMd = formatAnnotationsAsMarkdown({
      title: "人教版物理九年级全一册",
      annotations: [],
      locale: "zh-CN",
    });
    expect(emptyMd).toContain("# 人教版物理九年级全一册");
    expect(emptyMd).toContain("暂无批注记录");

    const items: TextbookAnnotationItem[] = [
      {
        id: "a2",
        documentId: "d1",
        schoolId: "sch_1",
        userId: "u1",
        authorName: "林梅老师",
        pageNumber: 12,
        highlightText: "欧姆定律：I = U / R",
        noteContent: "中考高频考点",
        color: "blue",
        rect: null,
        createdAt: "2026-01-03T10:00:00Z",
        updatedAt: "2026-01-03T10:00:00Z",
      },
      {
        id: "a1",
        documentId: "d1",
        schoolId: "sch_1",
        userId: "u2",
        authorName: "张宇涵",
        pageNumber: 3,
        highlightText: "分子在不停地做无规则运动",
        noteContent: "扩散现象说明分子热运动",
        color: "yellow",
        rect: null,
        createdAt: "2026-01-02T09:00:00Z",
        updatedAt: "2026-01-02T09:00:00Z",
      },
    ];

    const zhMd = formatAnnotationsAsMarkdown({
      title: "人教版物理九年级全一册",
      annotations: items,
      locale: "zh-CN",
    });
    expect(zhMd.indexOf("## 第 3 页")).toBeLessThan(zhMd.indexOf("## 第 12 页"));
    expect(zhMd).toContain("`[重点黄]` · 张宇涵");
    expect(zhMd).toContain("> 分子在不停地做无规则运动");
    expect(zhMd).toContain("`[思路蓝]` · 林梅老师");

    const enMd = formatAnnotationsAsMarkdown({
      title: "PEP Physics Grade 9",
      annotations: items,
      locale: "en",
    });
    expect(enMd).toContain("## Page 3");
    expect(enMd).toContain("## Page 12");
    expect(enMd).toContain("`[Key]`");
    expect(enMd).toContain("`[Insight]`");
  });

  it("formats PDF file sizes cleanly and aligns subject chips with migration 0040", () => {
    expect(formatPdfFileSize(0)).toBe("");
    expect(formatPdfFileSize(undefined)).toBe("");
    expect(formatPdfFileSize(16905079)).toBe("16.1 MB");
    expect(formatPdfFileSize(33133768)).toBe("31.6 MB");
    expect(formatPdfFileSize(512 * 1024)).toBe("512 KB");

    const codes = new Set(SUBJECT_OPTIONS.map((s) => s.code));
    for (const requiredCode of [
      "chinese",
      "math",
      "english",
      "physics",
      "chemistry",
      "history",
      "morality_politics",
      "biology",
      "geography",
      "japanese",
      "russian",
      "art",
      "music",
      "art_performing",
    ]) {
      expect(codes.has(requiredCode), `Missing subject code ${requiredCode}`).toBe(true);
    }
  });

  it("enforces zero indigo-* classes, lazy PdfAnnotatorViewer boundary, and Phase 2 API wiring", () => {
    const librarySrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/TextbookLibraryPanel.tsx"),
      "utf8",
    );
    const readerSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );

    const indigoRegex = /\b[a-z0-9:/_-]*indigo-\d{2,3}(?:\/\d+)?\b/g;
    expect(librarySrc.match(indigoRegex)).toBeNull();
    expect(readerSrc.match(indigoRegex)).toBeNull();

    expect(librarySrc).toContain('lazy(() => import("./PdfAnnotatorViewer"))');
    expect(librarySrc).toContain("openBuiltinTextbookReaderApi");
    expect(librarySrc).toContain("hasPdf: hasPdfOnly ? true : undefined");
    expect(librarySrc).toContain("national_pep");

    expect(readerSrc).toContain("proxy.getOutline");
    expect(readerSrc).toContain("createStudentMistake");
    expect(readerSrc).toContain("Boolean(currentUserId) && ann.userId === currentUserId");
    expect(readerSrc).toContain("key={`${pdfFileUrl}#${reloadKey}`}");
    expect(readerSrc).toContain("handleRetryPdfLoad");
    expect(extractAnnotationBoxes(SAMPLE_DETAIL.annotations[0].rect)).toHaveLength(1);
  });

  it("renders TextbookLibraryPanel without crashing when backend omits chapter children or keyPoints", () => {
    const malformedChapter = {
      id: "ch_pep_g9_u1",
      textbookId: "tb_pep_g9_math_1",
      parentId: null,
      sortOrder: 1,
      nodeType: "unit",
      code: "第二十一章",
      titleZh: "一元二次方程",
      titleEn: "Quadratic Equations",
      learningObjectives: "掌握一元二次方程的解法",
      curriculumStandard: "课标要求",
      // Intentionally omit children and keyPoints to simulate legacy/malformed API payload
    } as unknown as TextbookChapterNode;

    const detailWithMissingArrays: TextbookDetailResponse = {
      textbook: {
        id: "tb_pep_g9_math_1",
        regionCode: "national_pep",
        regionNameZh: "人教版",
        regionNameEn: "PEP",
        stage: "middle",
        schoolSystem: "6-3",
        gradeLevel: 9,
        semester: "上册",
        semesterEn: "Semester 1",
        subjectCode: "math",
        subjectZh: "数学",
        subjectEn: "Mathematics",
        titleZh: "义务教育教科书·数学九年级上册",
        titleEn: "PEP Math Grade 9 Semester 1",
        editionName: "人教版",
        publisher: "人民教育出版社",
        revisionYear: 2024,
        curriculumStandardZh: "义务教育数学课程标准（2022年版）",
        curriculumStandardEn: "Math Standards 2022",
        coverAccent: "math",
        chapterCount: 1,
        hasPdf: true,
        pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
        pdfFileSize: 17284611,
      },
      chapters: [malformedChapter],
    };

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(TextbookLibraryPanel, {
            role: "student",
            currentUserId: "stu_1",
            initialDetail: detailWithMissingArrays,
          }),
        ),
      ),
    );
    expect(html).toContain("第二十一章");
    expect(html).toContain("一元二次方程");
  });

  it("filters out invalid outline items (pageNumber <= 0) and shows page jump guidance", () => {
    const filtered = filterValidOutlineItems([
      { title: "伪造零页章节", pageNumber: 0, level: 0 },
      { title: "无效负页章节", pageNumber: -2, level: 1 },
      { title: "第二十一章 一元二次方程", pageNumber: 12, level: 0 },
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].title).toBe("第二十一章 一元二次方程");
    expect(filtered[0].pageNumber).toBe(12);

    const zeroPageDetail: TextbookDocumentDetailResponse = {
      ...SAMPLE_DETAIL,
      document: {
        ...SAMPLE_DETAIL.document,
        r2Key: "builtin-textbooks/tb_pep_g9_math_1.pdf",
        outline: [
          { title: "无页码章节A", pageNumber: 0, level: 0 },
          { title: "无页码章节B", pageNumber: -1, level: 1 },
        ],
      },
    };
    const readerHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: zeroPageDetail.document.id,
            initialDetail: zeroPageDetail,
            role: "student",
            currentUserId: "stu_1",
            onClose: () => {},
          }),
        ),
      ),
    );
    expect(readerHtml).not.toContain("无页码章节A");
    expect(readerHtml).not.toContain("无页码章节B");
    expect(readerHtml).toContain("顶部页码输入框直达目标页");
  });

  it("renders retry & open-original controls on PDF load error and hides OCR guidance for students or built-in textbooks", () => {
    const retrySpy = vi.fn();

    // 1. Student (canRunOcr=false) on built-in textbook PDF load failure: no OCR guidance, shows retry + open original
    const studentFallbackHtml = renderToStaticMarkup(
      createElement(PdfFallbackCard, {
        heading: "第 1 页",
        pdfLoadError: "Network timeout",
        pdfFileUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
        currentChunk: null,
        canRunOcr: false,
        isBuiltinTextbookDoc: true,
        isEn: false,
        onRetry: retrySpy,
      }),
    );
    expect(studentFallbackHtml).toContain("pdf-retry-load-button");
    expect(studentFallbackHtml).toContain("重新加载 PDF");
    expect(studentFallbackHtml).toContain("pdf-open-original-link");
    expect(studentFallbackHtml).toContain("新窗口打开原始 PDF");
    expect(studentFallbackHtml).not.toContain("视觉识别");

    // 2. Teacher (canRunOcr=true) on built-in zero-word textbook: still hides OCR guidance
    const teacherBuiltinHtml = renderToStaticMarkup(
      createElement(PdfFallbackCard, {
        heading: "第 1 页",
        pdfLoadError: "502 Bad Gateway",
        pdfFileUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
        currentChunk: null,
        canRunOcr: true,
        isBuiltinTextbookDoc: true,
        isEn: false,
        onRetry: retrySpy,
      }),
    );
    expect(teacherBuiltinHtml).toContain("重新加载 PDF");
    expect(teacherBuiltinHtml).not.toContain("视觉识别");

    // 3. Teacher (canRunOcr=true) on uploaded BYOD scanned PDF: shows OCR guidance
    const teacherByodHtml = renderToStaticMarkup(
      createElement(PdfFallbackCard, {
        heading: "第 1 页",
        pdfLoadError: null,
        pdfFileUrl: "/api/storage/download?key=sch_1/textbook-docs/scan.pdf",
        currentChunk: null,
        canRunOcr: true,
        isBuiltinTextbookDoc: false,
        isEn: false,
        onRetry: retrySpy,
      }),
    );
    expect(teacherByodHtml).toContain("视觉识别");

    // 4. Built-in textbook detection helper
    expect(
      isBuiltinTextbookDocument({
        ...SAMPLE_DETAIL,
        document: { ...SAMPLE_DETAIL.document, r2Key: "builtin-textbooks/tb_pep_g9_math_1.pdf" },
      }),
    ).toBe(true);
    expect(
      isBuiltinTextbookDocument({
        ...SAMPLE_DETAIL,
        pdfUrl: undefined,
        document: {
          ...SAMPLE_DETAIL.document,
          textbookId: null,
          r2Key: "sch_1/textbook-docs/custom.pdf",
          sourceType: "courseware",
          wordCount: 520,
          pdfUrl: undefined,
        },
      }),
    ).toBe(false);
  });
});
