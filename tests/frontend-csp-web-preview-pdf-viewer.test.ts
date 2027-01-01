import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computePdfTextHighlightRects,
  computeScaledImageLayoutSize,
  findAllPdfPageMatches,
} from "@/features/shared/document-preview-utils";
import { WEB_PREVIEW_LOAD_TIMEOUT_MS } from "@/features/shared/InAppWebPreviewDialog";

const ROOT = resolve(import.meta.dirname, "..");

function readRepo(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("放宽 HTTPS 内嵌策略并全面加固站内预览与 PDF 阅读器", () => {
  describe("1. PDF 多命中检索、高亮坐标与图片真实布局缩放纯函数", () => {
    it("findAllPdfPageMatches 在单页内收集全部命中项与上下文摘要（忽略大小写）", () => {
      const text =
        "第十章 分式与分式方程。掌握可化为一元一次方程的分式方程并验根，强化分式方程应用题。";
      const matches = findAllPdfPageMatches(1, text, "分式方程");
      expect(matches).toHaveLength(3);
      expect(matches.map((m) => m.matchIndexInPage)).toEqual([0, 1, 2]);
      expect(matches[0]!.pageNumber).toBe(1);
      expect(matches[0]!.snippetMatch).toBe("分式方程");
      expect(matches[1]!.snippet).toContain("一元一次方程的分式方程并验根");
      expect(matches[2]!.snippetAfter).not.toBe("");

      const caseMatches = findAllPdfPageMatches(2, "Hello PDF and pdf reader", "PDF");
      expect(caseMatches).toHaveLength(2);
      expect(caseMatches[0]!.snippetMatch).toBe("PDF");
      expect(caseMatches[1]!.snippetMatch).toBe("pdf");
      expect(findAllPdfPageMatches(1, text, "   ")).toEqual([]);
    });

    it("computePdfTextHighlightRects 支持单项与跨 TextItem 拼接命中计算", () => {
      const rects = computePdfTextHighlightRects({
        items: [
          { str: "分式与分式方程", transform: [14, 0, 0, 14, 40, 700], width: 98, height: 14 },
          { str: "分式", transform: [12, 0, 0, 12, 40, 660], width: 24, height: 12 },
          { str: "方程验根", transform: [12, 0, 0, 12, 70, 660], width: 48, height: 12 },
        ],
        query: "分式方程",
        viewportTransform: [1, 0, 0, -1, 0, 800],
        viewportScale: 1,
        viewportWidth: 600,
        viewportHeight: 800,
      });

      // 第一项内部命中 1 次
      expect(rects.length).toBeGreaterThanOrEqual(1);
      expect(rects[0]!.matchIndexInPage).toBe(0);
      expect(rects[0]!.left).toBeGreaterThan(40);
      expect(rects[0]!.top).toBeGreaterThan(0);
      expect(rects[0]!.width).toBeGreaterThan(10);
      expect(rects[0]!.height).toBeGreaterThan(10);

      // 跨空格拼接匹配也应生成两段高亮矩形
      const crossRects = computePdfTextHighlightRects({
        items: [
          { str: "linear", transform: [12, 0, 0, 12, 20, 700], width: 40, height: 12 },
          { str: "equation", transform: [12, 0, 0, 12, 70, 700], width: 55, height: 12 },
        ],
        query: "linear equation",
        viewportTransform: [1, 0, 0, -1, 0, 800],
        viewportScale: 1,
        viewportWidth: 600,
        viewportHeight: 800,
      });
      expect(crossRects).toHaveLength(2);
      expect(crossRects[0]!.matchIndexInPage).toBe(0);
      expect(crossRects[1]!.matchIndexInPage).toBe(0);
    });

    it("computeScaledImageLayoutSize 基于自然尺寸与缩放比例计算真实布局宽高并在 90°/270° 旋转时交换外框尺寸", () => {
      const normal = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 100,
        rotationDeg: 0,
      });
      expect(normal).toEqual({
        imageWidth: 800,
        imageHeight: 400,
        wrapperWidth: 800,
        wrapperHeight: 400,
      });

      const zoomed = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 250,
        rotationDeg: 0,
      });
      expect(zoomed.imageWidth).toBe(2000);
      expect(zoomed.imageHeight).toBe(1000);
      expect(zoomed.wrapperWidth).toBe(2000);
      expect(zoomed.wrapperHeight).toBe(1000);

      const rotated = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 200,
        rotationDeg: 90,
      });
      expect(rotated.imageWidth).toBe(1600);
      expect(rotated.imageHeight).toBe(800);
      expect(rotated.wrapperWidth).toBe(800);
      expect(rotated.wrapperHeight).toBe(1600);
    });
  });

  describe("2. 站内网页预览弹窗 8 秒超时诊断与零外跳守卫", () => {
    it("InAppWebPreviewDialog 配置 8000ms 超时检测、onError 诊断降级卡片与重试/复制按钮", () => {
      expect(WEB_PREVIEW_LOAD_TIMEOUT_MS).toBe(8000);
      const src = readRepo("src/client/features/shared/InAppWebPreviewDialog.tsx");
      expect(src).toContain("WEB_PREVIEW_LOAD_TIMEOUT_MS");
      expect(src).toContain('setLoadState("timeout")');
      expect(src).toContain('onError={() => setLoadState("error")}');
      expect(src).toContain('data-testid={`${testId}-fallback`}');
      expect(src).toContain('data-testid={`${testId}-fallback-reload-btn`}');
      expect(src).toContain('data-testid={`${testId}-fallback-copy-btn`}');
      expect(src).toContain("刷新重试");
      expect(src).toContain("一键复制链接");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("window.open(");
    });
  });

  describe("3. PDF 阅读器切页解耦、单页容错、摘要高亮与移动端覆盖式目录守卫", () => {
    it("InAppPdfViewer 将 initialPage 移出 loadDocument 依赖并具备多命中摘要条、画布高亮层与移动端浮层目录", () => {
      const src = readRepo("src/client/features/shared/InAppPdfViewer.tsx");
      // loadDocument 仅依赖 [url, reloadNonce]，不因 initialPage 变化销毁文档
      expect(src).toContain("initialPageRef.current");
      expect(src).toContain("}, [url, reloadNonce]);");
      expect(src).not.toContain("}, [url, reloadNonce, initialPage]);");

      // 单页错误局部重试 + 下载原文件兜底
      expect(src).toContain('data-testid="in-app-pdf-page-render-error"');
      expect(src).toContain('data-testid="in-app-pdf-page-retry-btn"');
      expect(src).toContain('data-testid="in-app-pdf-page-error-download-btn"');

      // 多命中检索摘要条与轻量画布高亮层
      expect(src).toContain("findAllPdfPageMatches");
      expect(src).toContain("computePdfTextHighlightRects");
      expect(src).toContain('data-testid="in-app-pdf-search-summary-bar"');
      expect(src).toContain('data-testid="in-app-pdf-search-summary-toggle"');
      expect(src).toContain('data-testid="in-app-pdf-highlight-layer"');

      // 移动端覆盖式目录（< md 绝对定位浮层 + 遮罩 + 选章自动关闭）
      expect(src).toContain('data-testid="in-app-pdf-outline-backdrop"');
      expect(src).toContain('data-testid="in-app-pdf-outline-close-btn"');
      expect(src).toContain("absolute inset-y-0 left-0 z-30");
      expect(src).toContain('window.matchMedia("(max-width: 767px)").matches');
    });
  });

  describe("4. 图片缩放裁切修复与遗留文案清理守卫", () => {
    it("InAppDocumentPreviewDialog 改用真实布局宽高缩放且不再叠加 transform: scale", () => {
      const src = readRepo("src/client/features/shared/InAppDocumentPreviewDialog.tsx");
      expect(src).toContain("computeScaledImageLayoutSize");
      expect(src).toContain('data-testid="in-app-image-stage"');
      expect(src).toContain('data-testid="in-app-image-layout-box"');
      expect(src).not.toContain("scale(${imgZoom");
    });

    it("ParentTextbooksView 与 PhotoAnnotationCanvas 不再残留「新窗口/新标签页」旧文案", () => {
      const parentTextbooks = readRepo("src/client/features/parent/ParentTextbooksView.tsx");
      const photoCanvas = readRepo("src/client/components/assignments/PhotoAnnotationCanvas.tsx");
      expect(parentTextbooks).not.toContain("新窗口");
      expect(parentTextbooks).not.toContain("新标签页");
      expect(photoCanvas).not.toContain("新窗口");
      expect(photoCanvas).not.toContain("新标签页");
    });
  });
});
