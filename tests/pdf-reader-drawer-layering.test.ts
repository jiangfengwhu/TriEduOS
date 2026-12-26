import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: "" } },
}));
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

import {
  GLOBAL_AGENT_BACKDROP_Z_INDEX_CLASS,
  GLOBAL_AGENT_DRAWER_Z_INDEX_CLASS,
} from "../src/client/components/agent/GlobalAgentDrawer";
import PdfAnnotatorViewer, {
  computePdfSelectionToolbarPosition,
  getDefaultRightSidebarOpen,
  PDF_DESKTOP_BREAKPOINT_PX,
  PDF_VIEWER_DIALOG_Z_INDEX_CLASS,
} from "../src/client/components/textbooks/PdfAnnotatorViewer";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import type { TextbookDocumentDetailResponse } from "../src/shared/types";

const ROOT = resolve(process.cwd());

const SAMPLE_DOC_DETAIL: TextbookDocumentDetailResponse = {
  document: {
    id: "doc_wave22_pdf_1",
    schoolId: "sch_1",
    uploaderUserId: "usr_1",
    classId: null,
    textbookId: "tb_pep_g9_math_1",
    chapterId: null,
    r2Key: "builtin-textbooks/tb_pep_g9_math_1.pdf",
    filename: "人教版数学九年级上册.pdf",
    mimeType: "application/pdf",
    fileSize: 16905079,
    sourceType: "textbook",
    parseStatus: "ready",
    pageCount: 148,
    isScanned: false,
    scannedPages: [],
    outline: [{ title: "第二十一章 一元二次方程", pageNumber: 1, level: 0 }],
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
      id: "ann_wave22_1",
      documentId: "doc_wave22_pdf_1",
      schoolId: "sch_1",
      userId: "stu_1",
      authorName: "张宇涵",
      pageNumber: 1,
      highlightText: "只含有一个未知数，并且未知数的最高次数是 2 的整式方程",
      noteContent: "重点区分一次项与二次项系数",
      color: "yellow",
      rect: { x: 0.1, y: 0.2, width: 0.4, height: 0.04 },
      createdAt: "2026-01-02T08:00:00Z",
      updatedAt: "2026-01-02T08:00:00Z",
    },
  ],
  pdfUrl: "/api/textbooks/tb_pep_g9_math_1/pdf",
};

/** 解析 Tailwind z-index 类名（支持 z-50 或 z-[65]）为整数值 */
function parseTailwindZIndex(className: string): number {
  const match = className.match(/^z-(?:\[(\d+)\]|(\d+))$/);
  if (!match) {
    throw new Error(`无法解析 Tailwind z-index 类名: ${className}`);
  }
  return Number.parseInt(match[1] ?? match[2], 10);
}

describe("Wave 22 Track E：PDF 研读工作台层级、Esc 关闭优先级与移动端批注栏折叠", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("保证 GlobalAgentDrawer 遮罩层与抽屉容器的 z-index 严格高于 PdfAnnotatorViewer 全屏弹窗", () => {
    const pdfZ = parseTailwindZIndex(PDF_VIEWER_DIALOG_Z_INDEX_CLASS);
    const agentBackdropZ = parseTailwindZIndex(GLOBAL_AGENT_BACKDROP_Z_INDEX_CLASS);
    const agentDrawerZ = parseTailwindZIndex(GLOBAL_AGENT_DRAWER_Z_INDEX_CLASS);

    // 抽屉容器 > 抽屉遮罩 > PDF 全屏研读弹窗
    expect(agentBackdropZ).toBeGreaterThan(pdfZ);
    expect(agentDrawerZ).toBeGreaterThan(agentBackdropZ);
    expect(agentDrawerZ).toBeGreaterThan(pdfZ);

    const drawerSrc = readFileSync(
      resolve(ROOT, "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf8",
    );
    const pdfSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );

    // 确认组件实际绑定了导出的层级常量，而非残留旧 z-40 / z-50
    expect(drawerSrc).toContain("${GLOBAL_AGENT_BACKDROP_Z_INDEX_CLASS}");
    expect(drawerSrc).toContain("${GLOBAL_AGENT_DRAWER_Z_INDEX_CLASS}");
    expect(pdfSrc).toContain("zIndexClassName={PDF_VIEWER_DIALOG_Z_INDEX_CLASS}");
  });

  it("校验同时打开 PDF 全屏弹窗与 AI 伴读抽屉时的 Esc 优先关闭与防误关机制", () => {
    const drawerSrc = readFileSync(
      resolve(ROOT, "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf8",
    );
    const pdfSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );

    // PdfAnnotatorViewer 感知 AI 抽屉状态，在抽屉打开时禁止误关 PDF 弹窗与误触快捷键
    expect(pdfSrc).toContain("useOptionalGlobalAgentShell");
    expect(pdfSrc).toContain("const isAgentDrawerOpen = Boolean(agentShell?.drawerOpen)");
    expect(pdfSrc).toContain("closeOnBackdropClick={!runningOcr && !isAgentDrawerOpen}");
    expect(pdfSrc).toMatch(
      /closeOnEscape=\{\s*!runningOcr && !isAgentDrawerOpen && !tocDrawerOpen && !isMobileNotesDrawerOpen\s*\}/,
    );
    expect(pdfSrc).toContain("if (isAgentDrawerOpen) return;");
    expect(pdfSrc).toContain("closeOnEscape: !isAgentDrawerOpen");

    // GlobalAgentDrawer 主动处理顶层 Escape 并调用 stopImmediatePropagation 阻断穿透，同时隔离 Tab 冒泡
    expect(drawerSrc).toContain('if (e.key === "Escape")');
    expect(drawerSrc).toContain("if (e.defaultPrevented) return;");
    expect(drawerSrc).toContain("e.stopImmediatePropagation()");
    expect(drawerSrc).toContain("closeDrawerRef.current()");
    expect(drawerSrc).toContain("handleDrawerKeyDown");
    expect(drawerSrc).toContain("e.stopPropagation()");
  });

  it("在 < 1024px 视口下默认折叠右侧批注栏，在 >= 1024px 桌面端默认展开", () => {
    expect(PDF_DESKTOP_BREAKPOINT_PX).toBe(1024);

    // 手机与平板视口（< 1024px）默认收起
    expect(getDefaultRightSidebarOpen(375)).toBe(false);
    expect(getDefaultRightSidebarOpen(768)).toBe(false);
    expect(getDefaultRightSidebarOpen(1023)).toBe(false);

    // 桌面视口（>= 1024px）默认展开
    expect(getDefaultRightSidebarOpen(1024)).toBe(true);
    expect(getDefaultRightSidebarOpen(1440)).toBe(true);
  });

  it("在移动端/平板端渲染时默认折叠批注栏，且折叠/展开切换按钮不被 hidden lg:... 隐藏", () => {
    // 1. 模拟 390px 移动端视口
    vi.stubGlobal("window", {
      innerWidth: 390,
      localStorage: { getItem: () => null },
      navigator: { language: "zh-CN" },
    });
    const mobileHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: SAMPLE_DOC_DETAIL.document.id,
            initialDetail: SAMPLE_DOC_DETAIL,
            role: "student",
            currentUserId: "stu_1",
            onClose: () => {},
          }),
        ),
      ),
    );

    // 移动端默认收起右侧批注栏
    expect(mobileHtml).not.toContain('data-testid="pdf-notes-sidebar"');
    // 顶部切换按钮在移动端可见且标记 aria-expanded="false"
    expect(mobileHtml).toContain('data-testid="pdf-toggle-right-sidebar"');
    const mobileToggleTag = mobileHtml.match(
      /<button[^>]*data-testid="pdf-toggle-right-sidebar"[^>]*>/,
    )?.[0];
    expect(mobileToggleTag).toBeTruthy();
    expect(mobileToggleTag).toContain('aria-expanded="false"');
    expect(mobileToggleTag).not.toMatch(/\bhidden\b/);
    expect(mobileToggleTag).toContain("inline-flex");

    // 2. 模拟 1280px 桌面端视口
    vi.stubGlobal("window", {
      innerWidth: 1280,
      localStorage: { getItem: () => null },
      navigator: { language: "zh-CN" },
    });
    const desktopHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(PdfAnnotatorViewer, {
            documentId: SAMPLE_DOC_DETAIL.document.id,
            initialDetail: SAMPLE_DOC_DETAIL,
            role: "student",
            currentUserId: "stu_1",
            onClose: () => {},
          }),
        ),
      ),
    );

    // 桌面端默认展开右侧批注栏，并带有覆盖抽屉与防横向溢出结构
    expect(desktopHtml).toContain('data-testid="pdf-notes-sidebar"');
    expect(desktopHtml).toContain('data-testid="pdf-notes-drawer-backdrop"');
    expect(desktopHtml).toContain('data-testid="pdf-close-notes-drawer"');
    expect(desktopHtml).toContain("overflow-x-hidden");
    expect(desktopHtml).toContain("max-w-[min(22rem,92vw)]");

    const desktopToggleTag = desktopHtml.match(
      /<button[^>]*data-testid="pdf-toggle-right-sidebar"[^>]*>/,
    )?.[0];
    expect(desktopToggleTag).toBeTruthy();
    expect(desktopToggleTag).toContain('aria-expanded="true"');
    expect(desktopToggleTag).not.toMatch(/\bhidden\b/);
  });

  it("PDF 划词工具栏依据显式 placeBelow 下置避免遮挡顶部多行选区，并在高倍缩放横向滚动下钳制于可视视口内", () => {
    // 1. 顶部跨 3 行选区：minY = 0.03 < 0.09 -> placeBelow = true，maxY = 0.16 -> toolbarTopPct = 16 (>= 12)
    // 旧逻辑因 toolbarTopPct < 12 冲突会反向拉回 -48px 遮挡原文；新逻辑必须严格下置（topPx > maxY * pageHeight）
    const topMultilinePos = computePdfSelectionToolbarPosition({
      toolbarTopPct: 16,
      toolbarLeftPct: 50,
      placeBelow: true,
      pageWidth: 800,
      pageHeight: 1000,
      scrollViewport: {
        scrollLeft: 0,
        scrollTop: 0,
        clientWidth: 900,
        clientHeight: 800,
        pageOffsetLeft: 50,
        pageOffsetTop: 20,
      },
      toolbarWidth: 340,
      toolbarHeight: 44,
    });
    expect(topMultilinePos.placeBelow).toBe(true);
    expect(topMultilinePos.topPx).toBe(170); // 160px (maxY) + 10px gap，完全位于选区下方不遮挡
    expect(topMultilinePos.topCss).toBe("170px");

    // 无 scrollViewport 兜底路径同样遵循 placeBelow，不误入 -48px 分支
    const topMultilineFallback = computePdfSelectionToolbarPosition({
      toolbarTopPct: 16,
      toolbarLeftPct: 50,
      placeBelow: true,
    });
    expect(topMultilineFallback.topCss).toBe("calc(16% + 10px)");

    // 2. 页面中部常规选区：placeBelow = false -> 位于选区上方
    const midPagePos = computePdfSelectionToolbarPosition({
      toolbarTopPct: 45,
      toolbarLeftPct: 50,
      placeBelow: false,
      pageWidth: 800,
      pageHeight: 1000,
      scrollViewport: {
        scrollLeft: 0,
        scrollTop: 0,
        clientWidth: 900,
        clientHeight: 800,
        pageOffsetLeft: 50,
        pageOffsetTop: 20,
      },
      toolbarWidth: 340,
      toolbarHeight: 44,
    });
    expect(midPagePos.placeBelow).toBe(false);
    expect(midPagePos.topPx).toBe(396); // 450 - 44 - 10

    // 3. 150% 高倍缩放 + 横向滚动（pageWidth = 1200px, clientWidth = 700px, scrollLeft = 400px）
    // 选区靠近最右侧（toolbarLeftPct = 95 -> rawLeftPx = 1140），工具栏左右边缘必须被钳制在可视区域内
    const zoomedRightEdge = computePdfSelectionToolbarPosition({
      toolbarTopPct: 30,
      toolbarLeftPct: 95,
      placeBelow: false,
      pageWidth: 1200,
      pageHeight: 1600,
      scrollViewport: {
        scrollLeft: 400,
        scrollTop: 200,
        clientWidth: 700,
        clientHeight: 600,
        pageOffsetLeft: 20,
        pageOffsetTop: 20,
      },
      toolbarWidth: 340,
      toolbarHeight: 44,
      paddingPx: 12,
    });
    const viewportRightOfToolbar = zoomedRightEdge.leftPx! + 20 + 170 - 400;
    const viewportLeftOfToolbar = zoomedRightEdge.leftPx! + 20 - 170 - 400;
    expect(viewportRightOfToolbar).toBeLessThanOrEqual(700 - 12);
    expect(viewportLeftOfToolbar).toBeGreaterThanOrEqual(12);

    // 选区靠近最左侧但在滚动后偏左（toolbarLeftPct = 10 -> rawLeftPx = 120），工具栏左边缘必须被拉回可视区
    const zoomedLeftEdge = computePdfSelectionToolbarPosition({
      toolbarTopPct: 80,
      toolbarLeftPct: 10,
      placeBelow: true,
      pageWidth: 1200,
      pageHeight: 1600,
      scrollViewport: {
        scrollLeft: 400,
        scrollTop: 200,
        clientWidth: 700,
        clientHeight: 600,
        pageOffsetLeft: 20,
        pageOffsetTop: 20,
      },
      toolbarWidth: 340,
      toolbarHeight: 44,
      paddingPx: 12,
    });
    const leftEdgeInViewport = zoomedLeftEdge.leftPx! + 20 - 170 - 400;
    const bottomEdgeInViewport = zoomedLeftEdge.topPx! + 20 + 44 - 200;
    expect(leftEdgeInViewport).toBeGreaterThanOrEqual(12);
    expect(bottomEdgeInViewport).toBeLessThanOrEqual(600 - 12);

    // 4. 源码守卫：确认 PendingTextSelection 含有 placeBelow 字段且已移除 toolbarTopPct < 12 冲突判断
    const pdfSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );
    expect(pdfSrc).toContain("placeBelow: boolean;");
    expect(pdfSrc).toContain('data-place-below={pendingSelection.placeBelow ? "true" : "false"}');
    expect(pdfSrc).not.toContain("toolbarTopPct < 12");
  });
});
