import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({
  Document: ({ children }: { children?: unknown }) => children ?? null,
  Page: ({ pageNumber }: { pageNumber: number }) =>
    createElement("div", { "data-mock-pdf-page": pageNumber }),
  pdfjs: {
    GlobalWorkerOptions: { workerSrc: "" },
    AnnotationMode: { ENABLE: 1, ENABLE_FORMS: 2 },
  },
}));
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

import PdfAnnotatorViewer, {
  areNumberSetsEqual,
  buildPdfCanvasRenderKey,
  isPdfRenderCancelError,
  PDF_FULL_RENDER_THRESHOLD,
  PDF_WINDOW_KEEP_RADIUS,
  PDF_WINDOW_MOUNT_RADIUS,
  reconcileMountedPages,
  shouldSkipCanvasRedraw,
} from "../src/client/components/textbooks/PdfAnnotatorViewer";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";

const ROOT = resolve(process.cwd());

describe("PDF 预览连续滚动防闪屏回归测试", () => {
  it("滞回滑动窗口：<= 12 页全量挂载，> 12 页在边界抖动时不反复卸载重挂载且远离后释放显存", () => {
    // 1. <= 12 页全量挂载
    const small = reconcileMountedPages({
      previousMounted: new Set([1]),
      currentPage: 1,
      intersectingPages: new Set([1]),
      totalPages: PDF_FULL_RENDER_THRESHOLD,
    });
    expect(small.size).toBe(PDF_FULL_RENDER_THRESHOLD);

    // 2. 长文档（60 页）在 10 <-> 11 页之间来回微调滚动时，滞回缓冲区阻止反复卸载重挂载
    const atPage10 = reconcileMountedPages({
      previousMounted: new Set([7, 8, 9, 10, 11, 12, 13]),
      currentPage: 10,
      intersectingPages: new Set([9, 10, 11]),
      totalPages: 60,
    });
    expect(Array.from(atPage10).sort((a, b) => a - b)).toEqual([7, 8, 9, 10, 11, 12, 13]);

    // 向前滚 1 页到第 11 页：第 7 页仍在 keepRadius (11 - 6 = 5) 内，不应卸载
    const atPage11 = reconcileMountedPages({
      previousMounted: atPage10,
      currentPage: 11,
      intersectingPages: new Set([10, 11, 12]),
      totalPages: 60,
    });
    expect(atPage11.has(7)).toBe(true);
    expect(atPage11.has(14)).toBe(true);

    // 再回滚 1 页到第 10 页：第 14 页仍在 keepRadius (10 + 6 = 16) 内，不应卸载，集合完全一致
    const backToPage10 = reconcileMountedPages({
      previousMounted: atPage11,
      currentPage: 10,
      intersectingPages: new Set([9, 10, 11]),
      totalPages: 60,
    });
    expect(areNumberSetsEqual(atPage11, backToPage10)).toBe(true);

    // 3. 远距离滚动到第 30 页后，远离 keepRadius 的旧页（如 7..14）被回收，控制显存占用
    const jumpedTo30 = reconcileMountedPages({
      previousMounted: backToPage10,
      currentPage: 30,
      intersectingPages: new Set([29, 30, 31]),
      totalPages: 60,
    });
    expect(jumpedTo30.has(7)).toBe(false);
    expect(jumpedTo30.has(14)).toBe(false);
    expect(jumpedTo30.has(30)).toBe(true);
    expect(jumpedTo30.size).toBeLessThanOrEqual(PDF_WINDOW_KEEP_RADIUS * 2 + 3);
    expect(PDF_WINDOW_KEEP_RADIUS).toBeGreaterThan(PDF_WINDOW_MOUNT_RADIUS);
  });

  it("双缓冲画布重绘判定：参数一致且像素非空时跳过重复清空重绘，缩放或旋转变化时触发离屏重绘", () => {
    const key1 = buildPdfCanvasRenderKey({
      pageNumber: 3,
      scale: 1.1,
      dpr: 2,
      rotate: 0,
    });
    const keySame = buildPdfCanvasRenderKey({
      pageNumber: 3,
      scale: 1.1,
      dpr: 2,
      rotate: 0,
    });
    const keyZoomed = buildPdfCanvasRenderKey({
      pageNumber: 3,
      scale: 1.25,
      dpr: 2,
      rotate: 0,
    });
    const keyRotated = buildPdfCanvasRenderKey({
      pageNumber: 3,
      scale: 1.1,
      dpr: 2,
      rotate: 90,
    });

    expect(key1).toBe(keySame);
    expect(key1).not.toBe(keyZoomed);
    expect(key1).not.toBe(keyRotated);

    // 相同 key 且画布已有像素 -> 跳过重绘，避免清空闪屏
    expect(
      shouldSkipCanvasRedraw({
        lastRenderedKey: key1,
        nextRenderKey: keySame,
        canvasWidth: 1309,
        canvasHeight: 1852,
      }),
    ).toBe(true);

    // 首次绘制（width/height 为 0）-> 不跳过
    expect(
      shouldSkipCanvasRedraw({
        lastRenderedKey: key1,
        nextRenderKey: keySame,
        canvasWidth: 0,
        canvasHeight: 0,
      }),
    ).toBe(false);

    // 缩放变化 -> 不跳过，触发离屏重绘
    expect(
      shouldSkipCanvasRedraw({
        lastRenderedKey: key1,
        nextRenderKey: keyZoomed,
        canvasWidth: 1309,
        canvasHeight: 1852,
      }),
    ).toBe(false);

    // 渲染取消异常应被静默识别，非取消异常不吞掉
    expect(isPdfRenderCancelError({ name: "RenderingCancelledException" })).toBe(true);
    expect(isPdfRenderCancelError({ name: "AbortException" })).toBe(true);
    expect(isPdfRenderCancelError(new Error("Network error"))).toBe(false);
    expect(isPdfRenderCancelError(null)).toBe(false);
  });

  it("长文档（24 页）渲染时保留稳定尺寸占位（min-height / height）与合成层隔离类，避免挂载塌陷", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: "doc-long-24",
            role: "student",
            currentUserId: "stu-1",
            onClose: () => {},
            initialDetail: {
              document: {
                id: "doc-long-24",
                schoolId: "sch-1",
                uploaderUserId: "teacher-1",
                classId: null,
                textbookId: "tb-long",
                chapterId: null,
                r2Key: "builtin-textbooks/long-24.pdf",
                filename: "long-24-pages.pdf",
                mimeType: "application/pdf",
                fileSize: 987654,
                sourceType: "textbook",
                parseStatus: "ready",
                pageCount: 24,
                isScanned: false,
                scannedPages: [],
                outline: [],
                summaryText: "",
                wordCount: 0,
                parseError: null,
                pdfUrl: "/api/textbooks/tb-long/pdf",
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
              chunks: [],
              annotations: [],
              pdfUrl: "/api/textbooks/tb-long/pdf",
            },
          }),
        ),
      ),
    );

    expect(html).toContain("pdf-scroll-viewport");
    expect(html).toContain("pdf-page-slot");
    expect(html).toContain("pdf-page-surface");
    // 已挂载页（第 1 页）必须保留 min-width / min-height 占位，防止异步加载期间塌陷
    expect(html).toMatch(/data-page-surface="1"[^>]*style="min-width:\d+px;min-height:\d+px"/);
    // 窗口外占位页（第 24 页）固定 width / height 占位
    expect(html).toMatch(/data-page-surface="24"[^>]*style="width:\d+px;height:\d+px"/);
  });

  it("源码防闪屏契约守卫：禁用 react-pdf Suspense、启用双缓冲离屏绘制、稳定滚动监听与 CSS 合成层隔离", () => {
    const viewerSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );
    const cssSrc = readFileSync(resolve(ROOT, "src/client/index.css"), "utf8");

    // 1. 显式关闭 react-pdf v11 默认的 Suspense，避免滚到新页时挂起整个预览弹窗
    expect(viewerSrc).toContain("suspense={false}");
    // 2. 使用 renderMode="none" + 自定义双缓冲离屏画布，避免内置 Canvas visibility:hidden 白屏闪烁
    expect(viewerSrc).toContain('renderMode="none"');
    expect(viewerSrc).toContain("DoubleBufferedPdfCanvas");
    expect(viewerSrc).toContain('document.createElement("canvas")');
    expect(viewerSrc).toContain("targetCtx.drawImage(offscreen, 0, 0)");
    expect(viewerSrc).toContain("renderTask.cancel()");
    expect(viewerSrc).not.toContain('visibility = "hidden"');
    // 3. 页槽位使用 memo 隔离，滚动监听器不依赖 pageNumber 反复拆装
    expect(viewerSrc).toContain("const PdfPageSlot = memo(");
    expect(viewerSrc).toContain("}, [isPdf, numPages, pdfLoadError]);");
    // 4. CSS 禁用滚动锚定跳变并隔离单页绘制与合成层
    expect(cssSrc).toContain(".pdf-scroll-viewport");
    expect(cssSrc).toContain("overflow-anchor: none");
    expect(cssSrc).toContain(".pdf-page-surface");
    expect(cssSrc).toContain("contain: layout paint style");
    expect(cssSrc).toContain(".pdf-page-surface .textLayer");
  });
});
