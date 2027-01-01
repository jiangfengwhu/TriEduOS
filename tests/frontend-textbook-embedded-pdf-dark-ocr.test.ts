import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { DocumentChunkItem, TextbookDocumentItem } from "../src/shared/types";
import {
  computePdfAnnotationHighlightRects,
  computePdfTextLayerSpans,
  type PdfPositionedTextItem,
} from "../src/client/features/shared/document-preview-utils";
import {
  canTriggerTextbookPageOcr,
  isBuiltinTextbookR2Key,
  resolveDefaultTextbookReaderMode,
  resolveTextbookPdfUrl,
} from "../src/client/features/student/textbook-reader-utils";

const ROOT = resolve(process.cwd());

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function makeDoc(overrides: Partial<TextbookDocumentItem> = {}): TextbookDocumentItem {
  return {
    id: "doc_custom_1",
    schoolId: "school_1",
    uploaderUserId: "teacher_1",
    classId: null,
    textbookId: null,
    chapterId: null,
    r2Key: "schools/school_1/textbook-docs/tb-1/1700000000-notes.pdf",
    filename: "notes.pdf",
    mimeType: "application/pdf",
    fileSize: 102400,
    sourceType: "textbook",
    parseStatus: "ready",
    pageCount: 10,
    isScanned: true,
    scannedPages: [1, 2],
    outline: [],
    summaryText: "扫描讲义",
    wordCount: 0,
    parseError: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    ...overrides,
  };
}

function makeChunk(pageNumber: number, content: string): DocumentChunkItem {
  return {
    id: `chk_${pageNumber}`,
    documentId: "doc_custom_1",
    chunkIndex: pageNumber - 1,
    pageNumber,
    chapterId: null,
    heading: `第 ${pageNumber} 页`,
    content,
    notesText: "",
    isOcr: false,
    createdAt: "2026-12-30T00:00:00.000Z",
  };
}

describe("主画布内嵌原版 PDF、深色护眼纸面与 OCR 权限收口回归测试", () => {
  it("computePdfTextLayerSpans 与 computePdfAnnotationHighlightRects 正确计算透明文本层与 CJK 批注高亮矩形", () => {
    const items: PdfPositionedTextItem[] = [
      { str: "如果", transform: [14, 0, 0, 14, 60, 700], width: 28, height: 14 },
      { str: "A、B表示两个整式", transform: [14, 0, 0, 14, 92, 700], width: 140, height: 14 },
      { str: "，且 B ≠ 0。", transform: [14, 0, 0, 14, 236, 700], width: 84, height: 14 },
    ];
    // Standard top-down PDF viewport transform (scale = 1, height = 800)
    const viewportTransform = [1, 0, 0, -1, 0, 800];

    const spans = computePdfTextLayerSpans({
      items,
      viewportTransform,
      viewportScale: 1,
      viewportWidth: 600,
      viewportHeight: 800,
    });
    expect(spans).toHaveLength(3);
    expect(spans[0]).toMatchObject({ str: "如果", left: 60 });
    expect(spans[0]!.top).toBeGreaterThanOrEqual(80);
    expect(spans[0]!.top).toBeLessThanOrEqual(110);

    // Exact match across items
    const exactRects = computePdfAnnotationHighlightRects({
      items,
      annotations: [{ id: "ann-1", highlightText: "A、B表示两个整式", color: "yellow" }],
      viewportTransform,
      viewportScale: 1,
      viewportWidth: 600,
      viewportHeight: 800,
    });
    expect(exactRects.length).toBeGreaterThan(0);
    expect(exactRects[0]).toMatchObject({ annotationId: "ann-1", color: "yellow" });

    // CJK whitespace-tolerant fallback across split items ("如果A、B表示两个整式")
    const compactRects = computePdfAnnotationHighlightRects({
      items,
      annotations: [{ id: "ann-2", highlightText: "如果A、B表示两个整式", color: "green" }],
      viewportTransform,
      viewportScale: 1,
      viewportWidth: 600,
      viewportHeight: 800,
    });
    expect(compactRects.length).toBeGreaterThanOrEqual(2);
    expect(compactRects.every((r) => r.annotationId === "ann-2" && r.color === "green")).toBe(true);
  });

  it("isBuiltinTextbookR2Key、resolveDefaultTextbookReaderMode 与 resolveTextbookPdfUrl 逻辑准确", () => {
    expect(isBuiltinTextbookR2Key("builtin-textbooks/tb_bj_mid_8_math_1.pdf")).toBe(true);
    expect(isBuiltinTextbookR2Key("schools/s1/textbook-docs/u1/custom.pdf")).toBe(false);
    expect(isBuiltinTextbookR2Key("")).toBe(false);
    expect(isBuiltinTextbookR2Key(null)).toBe(false);

    expect(resolveDefaultTextbookReaderMode(true)).toBe("pdf");
    expect(resolveDefaultTextbookReaderMode(false)).toBe("text");

    expect(resolveTextbookPdfUrl({ id: "tb_math_8a", hasPdf: true }, null)).toBe(
      "/api/textbooks/tb_math_8a/pdf",
    );
    expect(resolveTextbookPdfUrl({ id: "tb_outline_only", hasPdf: false }, null)).toBeNull();
    expect(
      resolveTextbookPdfUrl(
        { id: "tb_math_8a", hasPdf: true },
        {
          document: makeDoc({ pdfUrl: "/api/storage/download?key=custom.pdf" }),
          chunks: [],
          annotations: [],
        },
      ),
    ).toBe("/api/storage/download?key=custom.pdf");
  });

  it("canTriggerTextbookPageOcr 严格拦截内置教材、非拥有者学生与考试锁定态，放行有权限的非锁定扫描页", () => {
    const teacherDocDetail = {
      document: makeDoc({ uploaderUserId: "teacher_1", scannedPages: [1] }),
      chunks: [],
      annotations: [],
    };
    const studentPersonalDetail = {
      document: makeDoc({ uploaderUserId: "student_1", scannedPages: [1] }),
      chunks: [],
      annotations: [],
    };
    const builtinDetail = {
      document: makeDoc({
        r2Key: "builtin-textbooks/tb_bj_mid_8_math_1.pdf",
        uploaderUserId: "teacher_1",
        scannedPages: [1],
      }),
      chunks: [],
      annotations: [],
    };

    // 内置教材：任何角色均返回 false
    for (const role of ["student", "teacher", "admin", "parent"] as const) {
      expect(
        canTriggerTextbookPageOcr({
          docDetail: builtinDetail,
          currentPage: 1,
          activeChunk: null,
          chunkLoadingPage: null,
          userRole: role,
          currentUserId: "teacher_1",
          isExamLocked: false,
        }),
      ).toBe(false);
    }

    // 教师自己上传的扫描文档：非锁定允许，锁定禁止
    expect(
      canTriggerTextbookPageOcr({
        docDetail: teacherDocDetail,
        currentPage: 1,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "teacher",
        currentUserId: "teacher_1",
        isExamLocked: false,
      }),
    ).toBe(true);
    expect(
      canTriggerTextbookPageOcr({
        docDetail: teacherDocDetail,
        currentPage: 1,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "teacher",
        currentUserId: "teacher_1",
        isExamLocked: true,
      }),
    ).toBe(false);

    // 管理员对非内置扫描文档：非锁定允许
    expect(
      canTriggerTextbookPageOcr({
        docDetail: teacherDocDetail,
        currentPage: 1,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "admin",
        currentUserId: "admin_1",
        isExamLocked: false,
      }),
    ).toBe(true);

    // 学生对个人上传文档：仅本人非锁定允许，他人禁止
    expect(
      canTriggerTextbookPageOcr({
        docDetail: studentPersonalDetail,
        currentPage: 1,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "student_1",
        isExamLocked: false,
      }),
    ).toBe(true);
    expect(
      canTriggerTextbookPageOcr({
        docDetail: studentPersonalDetail,
        currentPage: 1,
        activeChunk: null,
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "student_2",
        isExamLocked: false,
      }),
    ).toBe(false);

    // 非扫描页且已有正文时不显示
    expect(
      canTriggerTextbookPageOcr({
        docDetail: studentPersonalDetail,
        currentPage: 5,
        activeChunk: makeChunk(5, "已有正文"),
        chunkLoadingPage: null,
        userRole: "student",
        currentUserId: "student_1",
        isExamLocked: false,
      }),
    ).toBe(false);
  });

  it("InAppPdfViewer 支持嵌入式无重复工具栏模式、透明文本层、批注高亮层与 canvas imageDataUrl 抓图", () => {
    const src = readRepoFile("src/client/features/shared/InAppPdfViewer.tsx");
    expect(src).toContain("embedded?: boolean");
    expect(src).toContain("enableTextLayer?: boolean");
    expect(src).toContain("annotationHighlights?:");
    expect(src).toContain("captureCanvasRef?:");
    expect(src).toContain('data-testid="in-app-pdf-text-layer"');
    expect(src).toContain('data-testid="in-app-pdf-annotation-highlight-layer"');
    expect(src).toContain("data-paper-tint={paperTint}");
    expect(src).toContain("canvas.toDataURL(");
    expect(src).toContain('await import("pdfjs-dist")');
    expect(src).not.toMatch(/^import\s+.*from\s+["']pdfjs-dist["']/m);
  });

  it("StudentTextbooksView 主画布内嵌原版 PDF、双模式与护眼滤镜切换、原位便签 rules='none' 且收口 OCR", () => {
    const src = readRepoFile("src/client/features/student/StudentTextbooksView.tsx");
    expect(src).toContain('lazy(() => import("@/features/shared/InAppPdfViewer"))');
    expect(src).toContain('data-testid="textbook-reader-mode-toggle"');
    expect(src).toContain('data-testid="textbook-mode-pdf-btn"');
    expect(src).toContain('data-testid="textbook-mode-text-btn"');
    expect(src).toContain('data-testid="textbook-paper-tint-btn"');
    expect(src).toContain('data-testid="textbook-embedded-pdf-stage"');
    expect(src).toContain('data-testid="textbook-scanned-page-readonly-hint"');
    expect(src).toContain("useGlobalAssistantExamLocked");
    expect(src).toContain("imageDataUrl");
    // 原位便签编辑器 Paper 必须显式设置 rules="none"
    const composerIdx = src.indexOf('data-testid="textbook-inline-note-composer"');
    expect(composerIdx).toBeGreaterThan(-1);
    const composerHead = src.slice(composerIdx, composerIdx + 350);
    expect(composerHead).toContain('stock="index-card"');
    expect(composerHead).toContain('rules="none"');
  });

  it("tri-edu-theme.css 为 .pdf-page-surface 补充深色暖炭适配与三档护眼纸面滤镜", () => {
    const css = readRepoFile("src/client/styles/tri-edu-theme.css");
    expect(css).toContain('[data-theme="dark"] .pdf-page-surface');
    expect(css).toContain(".dark .pdf-page-surface");
    expect(css).toContain("background-color: #1c1b18;");
    expect(css).toContain("color: #efe9dc;");
    expect(css).toContain('canvas.pdf-page-surface[data-paper-tint="warm-charcoal"]');
    expect(css).toContain('canvas.pdf-page-surface[data-paper-tint="eye-care-cream"]');
    expect(css).toContain('canvas.pdf-page-surface[data-paper-tint="original"]');
    expect(css).toContain(".in-app-pdf-text-layer");
  });
});
