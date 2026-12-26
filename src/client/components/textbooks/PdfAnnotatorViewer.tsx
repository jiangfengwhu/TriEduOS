import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Highlighter,
  List,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  ScanEye,
  Search,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { toast } from "sonner";
import type {
  AnnotationColor,
  ClientAISettings,
  DocumentAnnotationRect,
  DocumentAnnotationRectBox,
  DocumentOutlineItem,
  TextbookAnnotationItem,
  TextbookChapterNode,
  TextbookDocumentDetailResponse,
  WorkspaceRole,
} from "../../../shared/types";
import {
  flattenTextbookChapters,
  resolveChapterForPage,
} from "../../../shared/textbook-chapter-utils";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentShell,
} from "../../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  buildStorageDownloadUrl,
  createDocumentAnnotationApi,
  createStudentMistake,
  deleteDocumentAnnotationApi,
  fetchDocumentDetailApi,
  submitDocumentOcrPageApi,
} from "../../lib/api";
import { renderPdfPageToImageDataUrl } from "../../lib/client-doc-parser";
import { reportError } from "../../lib/errorReporter";
import { safeScrollIntoView, useOverlayA11y } from "../../lib/motion";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";

// Configure self-hosted PDF.js worker (bundled by Vite as a separate worker chunk).
// Note: pdfjs-dist v5 initializes workerSrc to the bare specifier "pdf.worker.mjs",
// which fails to resolve in browsers unless replaced with the bundled asset URL.
if (
  !pdfjs.GlobalWorkerOptions.workerSrc ||
  pdfjs.GlobalWorkerOptions.workerSrc === "pdf.worker.mjs" ||
  !pdfjs.GlobalWorkerOptions.workerSrc.includes("/")
) {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
}

export const PDF_OPTIONS = {
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  withCredentials: true,
  rangeChunkSize: 262144, // 256 KiB on-demand Range chunks for 6-33 MB textbooks
  disableAutoFetch: true,
  disableStream: false,
};

const COLOR_STYLES: Record<
  AnnotationColor,
  {
    bg: string;
    border: string;
    stripe: string;
    overlay: string;
    dot: string;
    labelZh: string;
    labelEn: string;
  }
> = {
  yellow: {
    bg: "bg-amber-50/70",
    border: "border-amber-200/80",
    stripe: "bg-amber-400",
    overlay: "rgba(250, 204, 21, 0.34)",
    dot: "bg-amber-400",
    labelZh: "重点黄",
    labelEn: "Key",
  },
  green: {
    bg: "bg-emerald-50/70",
    border: "border-emerald-200/80",
    stripe: "bg-emerald-500",
    overlay: "rgba(52, 211, 153, 0.32)",
    dot: "bg-emerald-500",
    labelZh: "掌握绿",
    labelEn: "Mastered",
  },
  blue: {
    bg: "bg-sky-50/70",
    border: "border-sky-200/80",
    stripe: "bg-sky-500",
    overlay: "rgba(56, 189, 248, 0.32)",
    dot: "bg-sky-500",
    labelZh: "思路蓝",
    labelEn: "Insight",
  },
  pink: {
    bg: "bg-rose-50/70",
    border: "border-rose-200/80",
    stripe: "bg-rose-400",
    overlay: "rgba(251, 113, 133, 0.32)",
    dot: "bg-rose-400",
    labelZh: "疑问粉",
    labelEn: "Question",
  },
};

export interface PendingTextSelection {
  pageNumber: number;
  text: string;
  rect: DocumentAnnotationRect;
  toolbarTopPct: number;
  toolbarLeftPct: number;
  placeBelow: boolean;
}

export interface PdfSelectionScrollViewport {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  pageOffsetLeft: number;
  pageOffsetTop: number;
}

export interface PdfSelectionToolbarPositionResult {
  topCss: string;
  leftCss: string;
  topPx?: number;
  leftPx?: number;
  placeBelow: boolean;
}

const DEFAULT_PDF_TOOLBAR_WIDTH_PX = 340;
const DEFAULT_PDF_TOOLBAR_HEIGHT_PX = 44;
const PDF_TOOLBAR_GAP_PX = 10;
const PDF_TOOLBAR_VIEWPORT_PADDING_PX = 12;

/**
 * 基于显式 `placeBelow` 方向标记与当前滚动容器可视视口（scrollLeft/scrollTop/clientWidth/clientHeight），
 * 计算并钳制 PDF 划词工具栏的页面内定位坐标，确保：
 * 1) 页面顶部单行/多行选区时工具栏稳定位于选区下方且不遮挡选中正文；
 * 2) 120%–200% 高倍缩放及横向/纵向滚动时工具栏始终完整处于可视区内。
 */
export function computePdfSelectionToolbarPosition(params: {
  toolbarTopPct: number;
  toolbarLeftPct: number;
  placeBelow: boolean;
  pageWidth?: number;
  pageHeight?: number;
  scrollViewport?: PdfSelectionScrollViewport | null;
  toolbarWidth?: number;
  toolbarHeight?: number;
  gapPx?: number;
  paddingPx?: number;
}): PdfSelectionToolbarPositionResult {
  const {
    toolbarTopPct,
    toolbarLeftPct,
    placeBelow,
    pageWidth = 0,
    pageHeight = 0,
    scrollViewport = null,
    toolbarWidth = DEFAULT_PDF_TOOLBAR_WIDTH_PX,
    toolbarHeight = DEFAULT_PDF_TOOLBAR_HEIGHT_PX,
    gapPx = PDF_TOOLBAR_GAP_PX,
    paddingPx = PDF_TOOLBAR_VIEWPORT_PADDING_PX,
  } = params;

  if (
    scrollViewport &&
    pageWidth > 0 &&
    pageHeight > 0 &&
    scrollViewport.clientWidth > 0 &&
    scrollViewport.clientHeight > 0
  ) {
    const rawLeftPx = (toolbarLeftPct / 100) * pageWidth;
    const rawTopPx = placeBelow
      ? (toolbarTopPct / 100) * pageHeight + gapPx
      : (toolbarTopPct / 100) * pageHeight - toolbarHeight - gapPx;

    const effectiveToolbarWidth = Math.min(
      Math.max(120, toolbarWidth),
      Math.max(120, scrollViewport.clientWidth - paddingPx * 2),
    );
    const halfW = effectiveToolbarWidth / 2;

    const visibleMinLeft = scrollViewport.scrollLeft - scrollViewport.pageOffsetLeft + paddingPx + halfW;
    const visibleMaxLeft =
      scrollViewport.scrollLeft + scrollViewport.clientWidth - scrollViewport.pageOffsetLeft - paddingPx - halfW;
    const clampedLeftPx =
      visibleMinLeft <= visibleMaxLeft
        ? Math.min(visibleMaxLeft, Math.max(visibleMinLeft, rawLeftPx))
        : (visibleMinLeft + visibleMaxLeft) / 2;

    const visibleMinTop = scrollViewport.scrollTop - scrollViewport.pageOffsetTop + paddingPx;
    const visibleMaxTop =
      scrollViewport.scrollTop +
      scrollViewport.clientHeight -
      scrollViewport.pageOffsetTop -
      paddingPx -
      toolbarHeight;
    const clampedTopPx =
      visibleMinTop <= visibleMaxTop
        ? Math.min(visibleMaxTop, Math.max(visibleMinTop, rawTopPx))
        : visibleMinTop;

    const roundedTop = Math.round(clampedTopPx);
    const roundedLeft = Math.round(clampedLeftPx);
    return {
      topCss: `${roundedTop}px`,
      leftCss: `${roundedLeft}px`,
      topPx: roundedTop,
      leftPx: roundedLeft,
      placeBelow,
    };
  }

  return {
    topCss: placeBelow
      ? `calc(${toolbarTopPct}% + ${gapPx}px)`
      : `calc(${toolbarTopPct}% - ${toolbarHeight + gapPx}px)`,
    leftCss: `${Math.min(84, Math.max(16, toolbarLeftPct))}%`,
    placeBelow,
  };
}

export const PDF_FULL_RENDER_THRESHOLD = 12;
export const PDF_WINDOW_MOUNT_RADIUS = 3;
export const PDF_WINDOW_KEEP_RADIUS = 6;
const EMPTY_ANNOTATIONS: TextbookAnnotationItem[] = [];

export function computeVisiblePageWindow(
  currentPage: number,
  totalPages: number,
  radius = 2,
): Set<number> {
  const safeTotal = Math.max(1, Math.floor(totalPages || 1));
  const pages = new Set<number>();
  if (safeTotal <= PDF_FULL_RENDER_THRESHOLD) {
    for (let p = 1; p <= safeTotal; p += 1) {
      pages.add(p);
    }
    return pages;
  }
  const safeCurrent = Math.max(1, Math.min(safeTotal, Math.floor(currentPage || 1)));
  const start = Math.max(1, safeCurrent - radius);
  const end = Math.min(safeTotal, safeCurrent + radius);
  for (let p = start; p <= end; p += 1) {
    pages.add(p);
  }
  return pages;
}

export function areNumberSetsEqual(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const val of a) {
    if (!b.has(val)) return false;
  }
  return true;
}

/**
 * 带滞回缓冲区的滑动窗口协调算法：
 * - 总页数 <= PDF_FULL_RENDER_THRESHOLD (12) 时保持全量挂载；
 * - 总页数 > 12 时：挂载 [currentPage ± mountRadius] 与当前相交页，
 *   并保留已挂载且位于 [currentPage ± keepRadius] 或相交邻域内的页面，
 *   形成滞回死区以彻底避免边界抖动引发的反复卸载/重挂载，同时限制长文档最大显存占用。
 */
export function reconcileMountedPages(params: {
  previousMounted: ReadonlySet<number>;
  currentPage: number;
  intersectingPages: ReadonlySet<number>;
  totalPages: number;
  mountRadius?: number;
  keepRadius?: number;
}): Set<number> {
  const safeTotal = Math.max(1, Math.floor(params.totalPages || 1));
  if (safeTotal <= PDF_FULL_RENDER_THRESHOLD) {
    return computeVisiblePageWindow(params.currentPage, safeTotal);
  }

  const mountRadius = Math.max(1, Math.floor(params.mountRadius ?? PDF_WINDOW_MOUNT_RADIUS));
  const keepRadius = Math.max(
    mountRadius + 1,
    Math.floor(params.keepRadius ?? PDF_WINDOW_KEEP_RADIUS),
  );
  const safeCurrent = Math.max(1, Math.min(safeTotal, Math.floor(params.currentPage || 1)));

  const next = computeVisiblePageWindow(safeCurrent, safeTotal, mountRadius);
  for (const p of params.intersectingPages) {
    if (p >= 1 && p <= safeTotal) {
      next.add(p);
    }
  }

  const keepStart = Math.max(1, safeCurrent - keepRadius);
  const keepEnd = Math.min(safeTotal, safeCurrent + keepRadius);

  for (const p of params.previousMounted) {
    if (p < 1 || p > safeTotal) continue;
    if (p >= keepStart && p <= keepEnd) {
      next.add(p);
      continue;
    }
    if (
      params.intersectingPages.has(p - 1) ||
      params.intersectingPages.has(p + 1)
    ) {
      next.add(p);
    }
  }

  return next;
}

export interface PdfCanvasRenderKeyParams {
  pageNumber: number;
  scale: number;
  dpr: number;
  rotate: number;
  canvasBackground?: string;
  pageColors?: { background: string; foreground: string };
  renderForms?: boolean;
}

export function buildPdfCanvasRenderKey(params: PdfCanvasRenderKeyParams): string {
  const scaleKey = Number.isFinite(params.scale) ? params.scale.toFixed(4) : "1.0000";
  const dprKey = Number.isFinite(params.dpr) ? params.dpr.toFixed(2) : "1.00";
  const bg = params.canvasBackground ?? "";
  const fgColor = params.pageColors?.foreground ?? "";
  const bgColor = params.pageColors?.background ?? "";
  return `${params.pageNumber}|${scaleKey}|${dprKey}|${params.rotate}|${bg}|${bgColor}|${fgColor}|${params.renderForms ? 1 : 0}`;
}

export function shouldSkipCanvasRedraw(params: {
  lastRenderedKey: string | null;
  nextRenderKey: string;
  canvasWidth: number;
  canvasHeight: number;
}): boolean {
  return (
    params.lastRenderedKey === params.nextRenderKey &&
    params.canvasWidth > 0 &&
    params.canvasHeight > 0
  );
}

export function isPdfRenderCancelError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  return name === "RenderingCancelledException" || name === "AbortException";
}

export interface PdfRenderTaskLike {
  promise: Promise<unknown>;
  cancel: () => void;
}

export interface PdfRenderablePageLike {
  getViewport: (params: { scale: number; rotation?: number }) => {
    width: number;
    height: number;
  };
  render: (params: Record<string, unknown>) => PdfRenderTaskLike;
}

export interface DoubleBufferedPdfCanvasProps {
  page: PdfRenderablePageLike;
  pageNumber: number;
  scale: number;
  rotate: number;
  canvasBackground?: string;
  pageColors?: { background: string; foreground: string };
  renderForms?: boolean;
}

/**
 * 双缓冲离屏渲染 PDF 画布：
 * 1. 若当前画布已以相同参数完成绘制且像素有效，直接跳过清空与重绘；
 * 2. 需要重绘或缩放时，先调整可见画布 CSS 尺寸保持上一帧画面可见，再在离屏 canvas 异步渲染；
 * 3. `page.render(...)` 完成后同步一次性 `drawImage` blit 到可见画布并释放离屏显存，
 *    全程不设置 `visibility: hidden`，彻底消除滚动与缩放期间的白屏闪烁。
 */
export const DoubleBufferedPdfCanvas = memo(function DoubleBufferedPdfCanvas({
  page,
  pageNumber,
  scale,
  rotate,
  canvasBackground,
  pageColors,
  renderForms = false,
}: DoubleBufferedPdfCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastRenderedKeyRef = useRef<string | null>(null);
  const lastPageRef = useRef<PdfRenderablePageLike | null>(null);

  const dpr =
    typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
      ? Math.min(Math.max(window.devicePixelRatio, 1), 2)
      : 1;

  const viewport = useMemo(
    () => page.getViewport({ scale, rotation: rotate }),
    [page, rotate, scale],
  );
  const renderViewport = useMemo(
    () => page.getViewport({ scale: scale * dpr, rotation: rotate }),
    [dpr, page, rotate, scale],
  );

  const cssWidth = Math.max(1, Math.floor(viewport.width));
  const cssHeight = Math.max(1, Math.floor(viewport.height));

  useEffect(() => {
    const visibleCanvas = canvasRef.current;
    if (!visibleCanvas || typeof document === "undefined") return;

    visibleCanvas.style.width = `${cssWidth}px`;
    visibleCanvas.style.height = `${cssHeight}px`;

    const renderKey = buildPdfCanvasRenderKey({
      pageNumber,
      scale,
      dpr,
      rotate,
      canvasBackground,
      pageColors,
      renderForms,
    });

    if (
      lastPageRef.current === page &&
      shouldSkipCanvasRedraw({
        lastRenderedKey: lastRenderedKeyRef.current,
        nextRenderKey: renderKey,
        canvasWidth: visibleCanvas.width,
        canvasHeight: visibleCanvas.height,
      })
    ) {
      return;
    }

    const pixelWidth = Math.max(1, Math.floor(renderViewport.width));
    const pixelHeight = Math.max(1, Math.floor(renderViewport.height));

    const offscreen = document.createElement("canvas");
    offscreen.width = pixelWidth;
    offscreen.height = pixelHeight;
    const offscreenCtx = offscreen.getContext("2d", { alpha: false });
    if (!offscreenCtx) {
      offscreen.width = 0;
      offscreen.height = 0;
      return;
    }

    const annotationMode = pdfjs.AnnotationMode
      ? renderForms
        ? pdfjs.AnnotationMode.ENABLE_FORMS
        : pdfjs.AnnotationMode.ENABLE
      : 1;

    const renderContext: Record<string, unknown> = {
      annotationMode,
      canvas: offscreen,
      canvasContext: offscreenCtx,
      pageColors,
      viewport: renderViewport,
    };
    if (canvasBackground) {
      renderContext.background = canvasBackground;
    }

    let cancelled = false;
    const renderTask = page.render(renderContext);

    renderTask.promise
      .then(() => {
        if (cancelled) return;
        const target = canvasRef.current;
        if (!target) return;
        const targetCtx = target.getContext("2d", { alpha: false });
        if (!targetCtx) return;

        // 同步在单帧内完成目标尺寸同步与离屏画面 blit，避免出现空白过渡帧
        if (target.width !== pixelWidth || target.height !== pixelHeight) {
          target.width = pixelWidth;
          target.height = pixelHeight;
        }
        targetCtx.drawImage(offscreen, 0, 0);
        lastRenderedKeyRef.current = renderKey;
        lastPageRef.current = page;
      })
      .catch((err) => {
        if (cancelled || isPdfRenderCancelError(err)) return;
        const errObj = err instanceof Error ? err : undefined;
        reportError({
          error: err,
          errorType: "PdfPageRenderError",
          message: errObj?.message || "PDF page render failed",
          stack: errObj?.stack,
          metadata: {
            pageNumber,
            scale,
          },
        });
      })
      .finally(() => {
        // 立即释放离屏画布显存，避免双倍内存驻留
        offscreen.width = 0;
        offscreen.height = 0;
      });

    return () => {
      cancelled = true;
      try {
        renderTask.cancel();
      } catch {
        // Ignore cancellation races when task already finished
      }
    };
  }, [
    canvasBackground,
    cssHeight,
    cssWidth,
    dpr,
    page,
    pageColors,
    pageNumber,
    renderForms,
    renderViewport,
    rotate,
    scale,
  ]);

  useEffect(() => {
    return () => {
      const target = canvasRef.current;
      if (target) {
        target.width = 0;
        target.height = 0;
      }
      lastRenderedKeyRef.current = null;
      lastPageRef.current = null;
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-testid={`pdf-canvas-${pageNumber}`}
      className="react-pdf__Page__canvas"
      dir="ltr"
      style={{
        display: "block",
        userSelect: "none",
        width: `${cssWidth}px`,
        height: `${cssHeight}px`,
      }}
    />
  );
});

interface PdfPageSlotProps {
  p: number;
  numPages: number;
  shouldRender: boolean;
  scale: number;
  estimatedWidth: number;
  estimatedHeight: number;
  pdfCanvasFilterClass: string;
  annotations: TextbookAnnotationItem[];
  activeAnnotationId: string | null;
  isEn: boolean;
  onSlotRef: (page: number, el: HTMLDivElement | null) => void;
  onPageMeasured: (page: number, width: number, height: number) => void;
  onFocusAnnotation: (ann: TextbookAnnotationItem) => void;
  selectionToolbarNode: ReactNode;
}

const PdfPageSlot = memo(function PdfPageSlot({
  p,
  numPages,
  shouldRender,
  scale,
  estimatedWidth,
  estimatedHeight,
  pdfCanvasFilterClass,
  annotations,
  activeAnnotationId,
  isEn,
  onSlotRef,
  onPageMeasured,
  onFocusAnnotation,
  selectionToolbarNode,
}: PdfPageSlotProps) {
  const handleSlotRef = useCallback(
    (el: HTMLDivElement | null) => {
      onSlotRef(p, el);
    },
    [onSlotRef, p],
  );

  const handleLoadSuccess = useCallback(
    (page: unknown) => {
      const pInfo = page as {
        originalWidth?: number;
        originalHeight?: number;
      };
      if (
        pInfo?.originalWidth &&
        pInfo.originalWidth > 100 &&
        pInfo?.originalHeight &&
        pInfo.originalHeight > 100
      ) {
        onPageMeasured(p, pInfo.originalWidth, pInfo.originalHeight);
      }
    },
    [onPageMeasured, p],
  );

  const handleRenderError = useCallback(
    (err: Error) => {
      reportError({
        error: err,
        errorType: "PdfPageRenderError",
        message: err?.message || "PDF page render failed",
        stack: err?.stack,
        metadata: {
          pageNumber: p,
          scale,
        },
      });
    },
    [p, scale],
  );

  return (
    <div
      ref={handleSlotRef}
      data-page-number={p}
      data-testid={`pdf-page-${p}`}
      className="pdf-page-slot flex flex-col items-center gap-1.5"
    >
      <div
        data-page-surface={p}
        style={
          shouldRender
            ? {
                minWidth: `${estimatedWidth}px`,
                minHeight: `${estimatedHeight}px`,
              }
            : {
                width: `${estimatedWidth}px`,
                height: `${estimatedHeight}px`,
              }
        }
        className="pdf-page-surface relative inline-block max-w-full rounded-lg bg-white"
      >
        {shouldRender ? (
          <>
            <Page
              pageNumber={p}
              scale={scale}
              suspense={false}
              renderMode="none"
              loading={null}
              onLoadSuccess={handleLoadSuccess}
              onRenderError={handleRenderError}
              className={`overflow-hidden rounded-lg border border-[var(--surface-border)] bg-white shadow-sm ${pdfCanvasFilterClass}`}
            >
              {(pageCtx) => (
                <DoubleBufferedPdfCanvas
                  page={pageCtx.page as unknown as PdfRenderablePageLike}
                  pageNumber={p}
                  scale={pageCtx.scale}
                  rotate={pageCtx.rotate}
                  canvasBackground={pageCtx.canvasBackground}
                  pageColors={pageCtx.pageColors}
                  renderForms={pageCtx.renderForms}
                />
              )}
            </Page>

            {/* Coordinate Highlight Overlay Layer (viewport-independent normalized rects) */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-lg"
            >
              {annotations.map((ann) => {
                const boxes = extractAnnotationBoxes(ann.rect);
                if (boxes.length === 0) return null;
                const style = COLOR_STYLES[ann.color] ?? COLOR_STYLES.yellow;
                const isActive = activeAnnotationId === ann.id;
                return boxes.map((box, idx) => (
                  <button
                    key={`${ann.id}-${idx}`}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onFocusAnnotation(ann);
                    }}
                    title={
                      ann.noteContent ||
                      ann.highlightText ||
                      (isEn ? "Highlight" : "高亮批注")
                    }
                    className={`pointer-events-auto absolute cursor-pointer rounded-xs transition ${
                      isActive
                        ? "ring-2 ring-[var(--role-primary)]"
                        : "hover:brightness-95"
                    }`}
                    style={{
                      left: `${box.x * 100}%`,
                      top: `${box.y * 100}%`,
                      width: `${box.width * 100}%`,
                      height: `${box.height * 100}%`,
                      backgroundColor: style.overlay,
                    }}
                  />
                ));
              })}
            </div>

            {selectionToolbarNode}
          </>
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] text-xs text-[var(--ink-muted)] shadow-xs">
            <span>
              {isEn
                ? `Page ${p} / ${numPages}`
                : `第 ${p} 页 / 共 ${numPages} 页`}
            </span>
          </div>
        )}
      </div>
      {numPages > 1 && (
        <span className="rounded-full bg-[var(--surface-card)]/90 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[var(--ink-muted)] shadow-2xs tabular-nums">
          {p} / {numPages}
        </span>
      )}
    </div>
  );
});

interface PdfOutlineRawNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: PdfOutlineRawNode[];
}

interface PdfDocumentProxyLike {
  numPages: number;
  getOutline?: () => Promise<PdfOutlineRawNode[] | null>;
  getDestination?: (id: string) => Promise<unknown[] | null>;
  getPageIndex?: (ref: unknown) => Promise<number>;
}

export function extractAnnotationBoxes(
  rect: DocumentAnnotationRect | null | undefined,
): DocumentAnnotationRectBox[] {
  if (!rect) return [];
  if (Array.isArray(rect.rects) && rect.rects.length > 0) {
    return rect.rects.filter(
      (b) =>
        Number.isFinite(b.x) &&
        Number.isFinite(b.y) &&
        Number.isFinite(b.width) &&
        Number.isFinite(b.height) &&
        b.width > 0 &&
        b.height > 0,
    );
  }
  if (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  ) {
    return [{ x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
  }
  return [];
}

export function formatAnnotationsAsMarkdown(params: {
  title: string;
  annotations: TextbookAnnotationItem[];
  locale?: "zh-CN" | "en";
}): string {
  const isEn = params.locale === "en";
  const sorted = [...params.annotations].sort((a, b) => {
    if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
    return (a.createdAt || "").localeCompare(b.createdAt || "");
  });

  const lines: string[] = [
    `# ${params.title}`,
    "",
    isEn
      ? `> Exported ${sorted.length} reading annotations from TriEduOS Study Workbench`
      : `> 共导出 ${sorted.length} 条研读批注（TriEduOS 教材研读工作台）`,
    "",
  ];

  if (sorted.length === 0) {
    lines.push(isEn ? "_No annotations yet._" : "_暂无批注记录。_");
    return lines.join("\n");
  }

  let currentPage = -1;
  for (const ann of sorted) {
    if (ann.pageNumber !== currentPage) {
      currentPage = ann.pageNumber;
      lines.push(isEn ? `## Page ${currentPage}` : `## 第 ${currentPage} 页`, "");
    }
    const style = COLOR_STYLES[ann.color] ?? COLOR_STYLES.yellow;
    const tag = isEn ? style.labelEn : style.labelZh;
    const author = ann.authorName || ann.userName || "";
    const meta = author ? `\`[${tag}]\` · ${author}` : `\`[${tag}]\``;
    lines.push(`- ${meta}`);
    if (ann.highlightText?.trim()) {
      lines.push(`  > ${ann.highlightText.trim().replace(/\n+/g, "\n  > ")}`);
    }
    if (ann.noteContent?.trim()) {
      lines.push(`  ${ann.noteContent.trim()}`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, Number(val.toFixed(5))));
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  return target.isContentEditable;
}

async function resolvePdfOutlineNodes(
  pdf: PdfDocumentProxyLike,
  nodes: PdfOutlineRawNode[],
  level = 0,
  acc: DocumentOutlineItem[] = [],
  maxItems = 350,
): Promise<DocumentOutlineItem[]> {
  if (level > 4 || acc.length >= maxItems) return acc;
  for (const node of nodes) {
    if (acc.length >= maxItems) break;
    const title = (node.title ?? "").replace(/\s+/g, " ").trim();
    let pageNumber = 1;
    try {
      let destArray: unknown[] | null = null;
      if (typeof node.dest === "string" && pdf.getDestination) {
        destArray = await pdf.getDestination(node.dest);
      } else if (Array.isArray(node.dest)) {
        destArray = node.dest;
      }
      if (destArray && destArray.length > 0) {
        const ref = destArray[0];
        if (typeof ref === "number" && Number.isFinite(ref)) {
          pageNumber = Math.max(1, Math.min(pdf.numPages, Math.floor(ref) + 1));
        } else if (ref && pdf.getPageIndex) {
          const idx = await pdf.getPageIndex(ref);
          if (Number.isFinite(idx)) {
            pageNumber = Math.max(1, Math.min(pdf.numPages, idx + 1));
          }
        }
      }
    } catch {
      // Fall back to page 1 if a malformed bookmark destination fails to resolve
    }
    if (title) {
      acc.push({ title, pageNumber, level });
    }
    if (Array.isArray(node.items) && node.items.length > 0) {
      await resolvePdfOutlineNodes(pdf, node.items, level + 1, acc, maxItems);
    }
  }
  return acc;
}

export function filterValidOutlineItems(
  items: DocumentOutlineItem[] | null | undefined,
): DocumentOutlineItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (item) =>
      Boolean(item?.title?.trim()) &&
      typeof item.pageNumber === "number" &&
      Number.isFinite(item.pageNumber) &&
      item.pageNumber > 0,
  );
}

export function isBuiltinTextbookDocument(
  detail: TextbookDocumentDetailResponse | null | undefined,
): boolean {
  if (!detail) return false;
  const r2Key = (detail.document.r2Key || "").trim();
  if (r2Key.startsWith("builtin-textbooks/")) return true;
  const pdfUrl = (detail.pdfUrl || detail.document.pdfUrl || "").trim();
  return Boolean(
    detail.document.textbookId &&
      detail.document.sourceType === "textbook" &&
      detail.document.wordCount === 0 &&
      pdfUrl.startsWith("/api/textbooks/"),
  );
}

export interface PdfFallbackCardProps {
  heading: string;
  pdfLoadError: string | null;
  pdfFileUrl: string;
  currentChunk: TextbookDocumentDetailResponse["chunks"][number] | null;
  canRunOcr: boolean;
  isBuiltinTextbookDoc: boolean;
  isEn: boolean;
  onRetry: () => void;
}

export function PdfFallbackCard({
  heading,
  pdfLoadError,
  pdfFileUrl,
  currentChunk,
  canRunOcr,
  isBuiltinTextbookDoc,
  isEn,
  onRetry,
}: PdfFallbackCardProps) {
  const showOcrGuidance = Boolean(canRunOcr && !isBuiltinTextbookDoc);

  return (
    <div className="w-full max-w-2xl rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6 shadow-xs">
      <div className="mb-3 flex items-center gap-2 border-b border-[var(--surface-border)] pb-2">
        <FileText className="h-4 w-4 text-[var(--role-primary)]" />
        <h4 className="text-sm font-bold text-[var(--ink-primary)]">{heading}</h4>
      </div>
      {pdfLoadError && (
        <div
          data-testid="pdf-load-error-card"
          className="mb-4 space-y-3 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-3 text-xs text-[var(--tone-warning-ink)]"
        >
          <p className="leading-relaxed">
            {isEn
              ? `PDF stream preview unavailable (${pdfLoadError}). Please retry loading or open the original PDF in a new window.`
              : `PDF 流式预览加载失败（${pdfLoadError}）。您可以点击下方按钮重新加载，或在新窗口中打开原始 PDF。`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="pdf-retry-load-button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{isEn ? "Reload PDF" : "重新加载 PDF"}</span>
            </button>
            {pdfFileUrl && (
              <a
                href={pdfFileUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="pdf-open-original-link"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{isEn ? "Open Original PDF" : "新窗口打开原始 PDF"}</span>
              </a>
            )}
          </div>
        </div>
      )}
      {currentChunk ? (
        <div className="space-y-4">
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--ink-primary)]">
            {currentChunk.content}
          </div>
          {currentChunk.notesText && (
            <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]">
              <p className="mb-1 font-bold">{isEn ? "Speaker Notes" : "教师讲稿备注"}</p>
              <p className="whitespace-pre-wrap leading-relaxed">{currentChunk.notesText}</p>
            </div>
          )}
        </div>
      ) : (
        <p data-testid="pdf-empty-text-hint" className="text-xs leading-relaxed text-[var(--ink-muted)]">
          {showOcrGuidance
            ? isEn
              ? "No extracted text on this page yet. If this is a scanned document, click Visual OCR in the top toolbar."
              : "本页暂无提取文本；如为扫描件，可点击顶部「视觉识别」。"
            : pdfLoadError
              ? isEn
                ? "Network instability may have interrupted the PDF stream. Click \"Reload PDF\" above to retry."
                : "当前网络可能存在波动，可点击上方「重新加载 PDF」重试，或在新窗口打开原始 PDF 阅读。"
              : isEn
                ? "No extracted text on this page yet."
                : "本页暂无提取文本。"}
        </p>
      )}
    </div>
  );
}

// PDF 全屏研读弹窗层级保持在 z-[50]，严格低于全局 AI 伴读抽屉（z-[60]/z-[65]）与确认弹窗（z-[60]）
export const PDF_VIEWER_DIALOG_Z_INDEX_CLASS = "z-[50]";
export const PDF_DESKTOP_BREAKPOINT_PX = 1024;

/**
 * 计算右侧批注栏初始展开状态：
 * - `< 1024px`（移动端与平板端）默认折叠，为 PDF 画布释放完整阅读空间；
 * - `>= 1024px`（桌面端）及 SSR 环境默认展开。
 */
export function getDefaultRightSidebarOpen(viewportWidth?: number): boolean {
  if (typeof viewportWidth === "number" && Number.isFinite(viewportWidth)) {
    return viewportWidth >= PDF_DESKTOP_BREAKPOINT_PX;
  }
  if (typeof window !== "undefined" && Number.isFinite(window.innerWidth)) {
    return window.innerWidth >= PDF_DESKTOP_BREAKPOINT_PX;
  }
  return true;
}

export interface PdfAnnotatorTextbookMeta {
  id?: string;
  title?: string;
  subject?: string;
  subjectCode?: string;
}

export { flattenTextbookChapters, resolveChapterForPage };

export interface PdfAnnotatorViewerProps {
  documentId: string;
  initialDetail?: TextbookDocumentDetailResponse | null;
  initialPage?: number | null;
  initialChapterId?: string | null;
  chapters?: TextbookChapterNode[];
  role?: WorkspaceRole;
  textbookMeta?: PdfAnnotatorTextbookMeta;
  currentUserId?: string;
  canRunOcr?: boolean;
  aiSettings?: ClientAISettings;
  locale?: "zh-CN" | "en";
  onClose: () => void;
  onUpdated?: () => void;
}

export default function PdfAnnotatorViewer({
  documentId,
  initialDetail = null,
  initialPage = null,
  initialChapterId = null,
  chapters,
  role,
  textbookMeta,
  currentUserId,
  canRunOcr = false,
  aiSettings,
  locale = "zh-CN",
  onClose,
  onUpdated,
}: PdfAnnotatorViewerProps) {
  const isEn = locale === "en";
  const agent = useOptionalGlobalAgentActions();
  const agentShell = useOptionalGlobalAgentShell();
  const isAgentDrawerOpen = Boolean(agentShell?.drawerOpen);
  const confirm = useConfirm();

  const matchesInitial = Boolean(initialDetail && initialDetail.document.id === documentId);
  const [detail, setDetail] = useState<TextbookDocumentDetailResponse | null>(
    matchesInitial ? initialDetail : null,
  );
  const [loading, setLoading] = useState(!matchesInitial);
  const [error, setError] = useState<string | null>(null);

  const [pdfNumPages, setPdfNumPages] = useState<number | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scale, setScale] = useState(1.1);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [pageMetrics, setPageMetrics] = useState<{ width: number; ratio: number }>({
    width: 595,
    ratio: 842 / 595,
  });
  const [pageDimensions, setPageDimensions] = useState<
    Record<number, { width: number; height: number }>
  >({});
  const [mountedPages, setMountedPages] = useState<Set<number>>(() => new Set([1, 2, 3, 4]));
  const flatChapters = useMemo(() => flattenTextbookChapters(chapters), [chapters]);
  const initialTargetPage = useMemo(() => {
    if (typeof initialPage === "number" && initialPage > 0) return Math.floor(initialPage);
    if (initialChapterId) {
      const found = flatChapters.find((ch) => ch.id === initialChapterId);
      if (found && typeof found.startPage === "number" && found.startPage > 0) {
        return Math.floor(found.startPage);
      }
    }
    return null;
  }, [flatChapters, initialChapterId, initialPage]);
  const appliedInitialPageRef = useRef<string | null>(null);
  const [mistakeModalDraft, setMistakeModalDraft] = useState<{
    pageNumber: number;
    questionText: string;
    chapterId: string;
    knowledgePoint: string;
  } | null>(null);
  const lastDocumentIdRef = useRef<string>(documentId);
  const pageNumberRef = useRef<number>(1);
  const intersectingPagesRef = useRef<Set<number>>(new Set([1, 2, 3]));
  const pageSlotRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const programmaticScrollLockUntilRef = useRef<number>(0);

  const docMetaPages = useMemo(() => {
    if (!detail) return 1;
    return Math.max(1, detail.document.pageCount || detail.chunks.length || 1);
  }, [detail]);

  const numPages = useMemo(
    () => Math.max(1, pdfNumPages ?? docMetaPages),
    [docMetaPages, pdfNumPages],
  );

  // 侧边栏折叠状态：桌面端默认展开，移动端/平板端（< 1024px）右侧批注栏默认收起
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(
    () => !getDefaultRightSidebarOpen(),
  );
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState<boolean>(() =>
    getDefaultRightSidebarOpen(),
  );

  // Outline: embedded PDF bookmarks + DB outline + live search
  const [pdfBookmarks, setPdfBookmarks] = useState<DocumentOutlineItem[]>([]);
  const [outlineSource, setOutlineSource] = useState<"pdf" | "db">("pdf");
  const [outlineQuery, setOutlineQuery] = useState("");

  // Selection & highlight state
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const basePageWidthRef = useRef<number>(595);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingTextSelection | null>(null);
  const [toolbarScrollTick, setToolbarScrollTick] = useState(0);
  const selectionToolbarRef = useRef<HTMLDivElement | null>(null);
  const [formRect, setFormRect] = useState<DocumentAnnotationRect | null>(null);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);

  // Annotation sidebar filters
  const [pageScope, setPageScope] = useState<"page" | "all">("page");
  const [authorScope, setAuthorScope] = useState<"all" | "mine">("all");
  const [colorFilter, setColorFilter] = useState<"all" | AnnotationColor>("all");

  // Annotation form & mistake capture
  const [highlightText, setHighlightText] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [color, setColor] = useState<AnnotationColor>("yellow");
  const [savingNote, setSavingNote] = useState(false);
  const [savingMistake, setSavingMistake] = useState(false);

  // OCR state
  const [runningOcr, setRunningOcr] = useState(false);
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);

  // 移动端目录抽屉与批注覆盖抽屉（当全局 AI 抽屉打开时暂停响应 Esc，避免误关）
  const [tocDrawerOpen, setTocDrawerOpen] = useState(false);
  const tocDrawerRef = useRef<HTMLDivElement | null>(null);
  const notesDrawerRef = useRef<HTMLDivElement | null>(null);
  const isMobileNotesDrawerOpen = isCompactViewport && rightSidebarOpen;
  useOverlayA11y({
    open: tocDrawerOpen,
    onClose: () => setTocDrawerOpen(false),
    panelRef: tocDrawerRef,
    closeOnEscape: !isAgentDrawerOpen,
  });
  useOverlayA11y({
    open: isMobileNotesDrawerOpen,
    onClose: () => setRightSidebarOpen(false),
    panelRef: notesDrawerRef,
    closeOnEscape: !isAgentDrawerOpen,
  });

  // 监听 < 1024px 视口断点变化：切入移动端/平板端时自动收起右侧批注栏，保障阅读视野
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(`(max-width: ${PDF_DESKTOP_BREAKPOINT_PX - 1}px)`);
    setIsCompactViewport(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setIsCompactViewport(event.matches);
      if (event.matches) {
        setRightSidebarOpen(false);
      }
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);
  const [pageFilterMode, setPageFilterMode] = useState<"auto" | "original" | "eyecare" | "night">(
    "auto",
  );
  const [isDarkTheme, setIsDarkTheme] = useState<boolean>(() => {
    if (typeof document === "undefined") return false;
    return document.documentElement.dataset.theme === "dark";
  });

  // Track document theme changes for "auto" eye-care dark paper filter (SSR-safe, no ThemeProvider required)
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setIsDarkTheme(root.dataset.theme === "dark");
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  // Sync direct page input and ref when pageNumber changes
  useEffect(() => {
    pageNumberRef.current = pageNumber;
    setPageInput(String(pageNumber));
  }, [pageNumber]);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchDocumentDetailApi(documentId);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to load document" : "加载文档失败");
    } finally {
      setLoading(false);
    }
  }, [documentId, isEn]);

  useEffect(() => {
    const docChanged = lastDocumentIdRef.current !== documentId;
    lastDocumentIdRef.current = documentId;

    if (docChanged) {
      setPdfNumPages(null);
      setPdfBookmarks([]);
      setPageNumber(1);
      pageNumberRef.current = 1;
      setPageInput("1");
      setPdfLoadError(null);
      setPageDimensions({});
      intersectingPagesRef.current = new Set([1, 2, 3]);
      setMountedPages(new Set([1, 2, 3, 4]));
      pageSlotRefs.current = {};
    }

    if (initialDetail && initialDetail.document.id === documentId) {
      setDetail(initialDetail);
      setLoading(false);
      setError(null);
      return;
    }

    if (docChanged || !detail || detail.document.id !== documentId) {
      void loadDetail();
    }
  }, [detail, documentId, initialDetail, loadDetail]);

  // Clear pending selection when changing page or scale
  useEffect(() => {
    setPendingSelection(null);
  }, [pageNumber, scale]);

  const isPdf = useMemo(() => {
    if (!detail) return false;
    return (
      detail.document.mimeType === "application/pdf" ||
      detail.document.filename.toLowerCase().endsWith(".pdf") ||
      Boolean(detail.pdfUrl || detail.document.pdfUrl)
    );
  }, [detail]);

  const pdfFileUrl = useMemo(() => {
    if (!detail) return "";
    return (
      detail.pdfUrl ||
      detail.document.pdfUrl ||
      buildStorageDownloadUrl(detail.document.r2Key, "inline")
    );
  }, [detail]);

  const displayTitle = useMemo(() => {
    if (textbookMeta?.title) return textbookMeta.title;
    return detail?.document.filename || (isEn ? "Loading document..." : "正在加载文档…");
  }, [detail?.document.filename, isEn, textbookMeta?.title]);

  const isBuiltinTextbookDoc = useMemo(() => isBuiltinTextbookDocument(detail), [detail]);

  const handleRetryPdfLoad = useCallback(() => {
    setPdfLoadError(null);
    setReloadKey((prev) => prev + 1);
  }, []);

  const dbOutline = useMemo(
    () => filterValidOutlineItems(detail?.document.outline),
    [detail?.document.outline],
  );
  const validPdfBookmarks = useMemo(
    () => filterValidOutlineItems(pdfBookmarks),
    [pdfBookmarks],
  );
  const hasBothOutlines = validPdfBookmarks.length > 0 && dbOutline.length > 0;
  const activeOutlineItems = useMemo(() => {
    const raw =
      hasBothOutlines
        ? outlineSource === "pdf"
          ? validPdfBookmarks
          : dbOutline
        : validPdfBookmarks.length > 0
          ? validPdfBookmarks
          : dbOutline;
    const q = outlineQuery.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((item) => item.title.toLowerCase().includes(q));
  }, [dbOutline, hasBothOutlines, outlineQuery, outlineSource, validPdfBookmarks]);

  const pageAnnotations = useMemo(() => {
    if (!detail) return [];
    return detail.annotations.filter((a) => a.pageNumber === pageNumber);
  }, [detail, pageNumber]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, TextbookAnnotationItem[]>();
    if (!detail) return map;
    for (const ann of detail.annotations) {
      const existing = map.get(ann.pageNumber);
      if (existing) {
        existing.push(ann);
      } else {
        map.set(ann.pageNumber, [ann]);
      }
    }
    return map;
  }, [detail]);

  const renderedPagesSet = useMemo(() => {
    if (numPages <= PDF_FULL_RENDER_THRESHOLD) {
      return computeVisiblePageWindow(pageNumber, numPages, PDF_WINDOW_MOUNT_RADIUS);
    }
    return reconcileMountedPages({
      previousMounted: mountedPages,
      currentPage: pageNumber,
      intersectingPages: intersectingPagesRef.current,
      totalPages: numPages,
    });
  }, [mountedPages, numPages, pageNumber]);

  // Keep mountedPages state synchronized when pageNumber or numPages changes (e.g. jump/TOC)
  useEffect(() => {
    if (numPages <= PDF_FULL_RENDER_THRESHOLD) return;
    setMountedPages((prev) => {
      const next = reconcileMountedPages({
        previousMounted: prev,
        currentPage: pageNumber,
        intersectingPages: intersectingPagesRef.current,
        totalPages: numPages,
      });
      return areNumberSetsEqual(prev, next) ? prev : next;
    });
  }, [numPages, pageNumber]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, idx) => idx + 1),
    [numPages],
  );

  const handleSlotRef = useCallback((p: number, el: HTMLDivElement | null) => {
    pageSlotRefs.current[p] = el;
  }, []);

  const handlePageMeasured = useCallback((p: number, width: number, height: number) => {
    basePageWidthRef.current = width;
    if (p === 1) {
      const ratio = height / width;
      setPageMetrics((prev) =>
        Math.abs(prev.width - width) < 2 && Math.abs(prev.ratio - ratio) < 0.02
          ? prev
          : { width, ratio },
      );
    }
    setPageDimensions((prev) => {
      const existing = prev[p];
      if (
        existing &&
        Math.abs(existing.width - width) < 2 &&
        Math.abs(existing.height - height) < 2
      ) {
        return prev;
      }
      return { ...prev, [p]: { width, height } };
    });
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, behavior?: ScrollBehavior) => {
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      const distance = Math.abs(clamped - pageNumberRef.current);
      const effectiveBehavior: ScrollBehavior =
        behavior ?? (distance > 1 ? "auto" : "smooth");
      programmaticScrollLockUntilRef.current =
        Date.now() + (effectiveBehavior === "smooth" ? 900 : 250);
      if (distance > PDF_WINDOW_KEEP_RADIUS) {
        intersectingPagesRef.current.clear();
      }
      pageNumberRef.current = clamped;
      setPageNumber(clamped);
      setPageInput(String(clamped));
      const container = mainScrollRef.current;
      const slot = pageSlotRefs.current[clamped];
      if (container && slot) {
        const containerRect = container.getBoundingClientRect();
        const slotRect = slot.getBoundingClientRect();
        const targetTop = Math.max(0, container.scrollTop + (slotRect.top - containerRect.top) - 12);
        container.scrollTo({ top: targetTop, behavior: effectiveBehavior });
      } else if (slot) {
        safeScrollIntoView(slot, { behavior: effectiveBehavior, block: "start" });
      }
    },
    [numPages],
  );

  // Sync current page indicator while user continuously scrolls vertically across pages
  useEffect(() => {
    if (!initialTargetPage || initialTargetPage <= 1 || !pdfNumPages || pdfNumPages < 1) return;
    const key = `${documentId}:${initialTargetPage}:${initialChapterId ?? ""}`;
    if (appliedInitialPageRef.current === key) return;
    appliedInitialPageRef.current = key;
    const clamped = Math.max(1, Math.min(pdfNumPages, initialTargetPage));
    setMountedPages((prev) => {
      const next = new Set(prev);
      for (let p = Math.max(1, clamped - 1); p <= Math.min(pdfNumPages, clamped + 2); p += 1) {
        next.add(p);
      }
      return next;
    });
    const timer = window.setTimeout(() => {
      scrollToPage(clamped, "auto");
    }, 80);
    return () => window.clearTimeout(timer);
  }, [documentId, initialChapterId, initialTargetPage, pdfNumPages, scrollToPage]);

  useEffect(() => {
    const container = mainScrollRef.current;
    if (!container || !isPdf || pdfLoadError || numPages <= 1) return;

    let rafId = 0;
    const syncVisiblePage = () => {
      rafId = 0;
      if (Date.now() < programmaticScrollLockUntilRef.current) return;
      const current = pageNumberRef.current;
      if (
        container.scrollHeight > container.clientHeight &&
        container.scrollTop + container.clientHeight >= container.scrollHeight - 24
      ) {
        if (current !== numPages) {
          pageNumberRef.current = numPages;
          setPageNumber(numPages);
        }
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const anchorY = containerRect.top + containerRect.height * 0.35;
      let bestPage = current;
      let bestOverlap = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let p = 1; p <= numPages; p += 1) {
        const slot = pageSlotRefs.current[p];
        if (!slot) continue;
        const rect = slot.getBoundingClientRect();
        const overlap = Math.max(
          0,
          Math.min(rect.bottom, containerRect.bottom) - Math.max(rect.top, containerRect.top),
        );
        const midY = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(midY - anchorY);
        if (overlap > bestOverlap + 8 || (Math.abs(overlap - bestOverlap) <= 8 && dist < bestDist)) {
          bestOverlap = overlap;
          bestDist = dist;
          bestPage = p;
        }
      }
      if (bestPage !== current) {
        pageNumberRef.current = bestPage;
        setPageNumber(bestPage);
      }
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(syncVisiblePage);
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isPdf, numPages, pdfLoadError]);

  // Windowed lazy mount with hysteresis via IntersectionObserver for large PDFs (> 12 pages)
  useEffect(() => {
    const container = mainScrollRef.current;
    if (
      !container ||
      !isPdf ||
      pdfLoadError ||
      numPages <= PDF_FULL_RENDER_THRESHOLD ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        let intersectingChanged = false;
        const intersecting = intersectingPagesRef.current;
        for (const entry of entries) {
          const raw = (entry.target as HTMLElement).dataset.pageNumber;
          const p = raw ? Number.parseInt(raw, 10) : 0;
          if (!p) continue;
          if (entry.isIntersecting) {
            if (!intersecting.has(p)) {
              intersecting.add(p);
              intersectingChanged = true;
            }
          } else if (intersecting.delete(p)) {
            intersectingChanged = true;
          }
        }
        if (!intersectingChanged) return;
        setMountedPages((prev) => {
          const next = reconcileMountedPages({
            previousMounted: prev,
            currentPage: pageNumberRef.current,
            intersectingPages: intersecting,
            totalPages: numPages,
          });
          return areNumberSetsEqual(prev, next) ? prev : next;
        });
      },
      {
        root: container,
        rootMargin: "1200px 0px",
        threshold: 0.01,
      },
    );

    for (let p = 1; p <= numPages; p += 1) {
      const slot = pageSlotRefs.current[p];
      if (slot) observer.observe(slot);
    }

    return () => observer.disconnect();
  }, [isPdf, numPages, pdfLoadError]);

  const visibleSidebarAnnotations = useMemo(() => {
    if (!detail) return [];
    return detail.annotations.filter((a) => {
      if (pageScope === "page" && a.pageNumber !== pageNumber) return false;
      if (authorScope === "mine" && currentUserId && a.userId !== currentUserId) return false;
      if (colorFilter !== "all" && a.color !== colorFilter) return false;
      return true;
    });
  }, [authorScope, colorFilter, currentUserId, detail, pageNumber, pageScope]);

  const currentChunk = useMemo(() => {
    if (!detail) return null;
    return (
      detail.chunks.find((c) => c.pageNumber === pageNumber) ??
      detail.chunks[pageNumber - 1] ??
      null
    );
  }, [detail, pageNumber]);

  const pdfBridgeLayer = useMemo(() => {
    if (!detail) return null;
    const excerpt =
      pendingSelection?.text?.slice(0, 180) ||
      (currentChunk?.content ? currentChunk.content.trim().slice(0, 160) : "");
    return {
      entities: [
        {
          type: "document" as const,
          id: detail.document.id,
          label: displayTitle,
          sublabel: isEn ? `Page ${pageNumber}/${numPages}` : `第 ${pageNumber}/${numPages} 页`,
          metadata: {
            pageNumber,
            numPages,
            annotationCount: pageAnnotations.length,
            selectedText: pendingSelection?.text ?? undefined,
          },
        },
      ],
      summary: `PDF 阅读：《${displayTitle}》第 ${pageNumber}/${numPages} 页（本页批注 ${pageAnnotations.length} 条）${excerpt ? `｜摘录：${excerpt}` : ""}`,
    };
  }, [
    currentChunk?.content,
    detail,
    displayTitle,
    isEn,
    numPages,
    pageAnnotations.length,
    pageNumber,
    pendingSelection?.text,
  ]);

  useAgentContextBridge("pdf-annotator", pdfBridgeLayer);

  const handleFitWidth = useCallback(() => {
    const container = mainScrollRef.current;
    if (!container) return;
    const availableWidth = Math.max(300, container.clientWidth - 48);
    const baseWidth = Math.max(300, basePageWidthRef.current || 595);
    const computed = Number((availableWidth / baseWidth).toFixed(2));
    setScale(Math.max(0.55, Math.min(2.4, computed)));
  }, []);

  const commitPageInput = useCallback(() => {
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(pageNumber));
      return;
    }
    scrollToPage(parsed);
  }, [pageInput, pageNumber, scrollToPage]);

  // Sioyek-style keyboard shortcuts (ignored when AI drawer is open or focused inside inputs/textareas/selects)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (isAgentDrawerOpen) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (isEditableElement(ev.target)) return;

      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        scrollToPage(pageNumber - 1);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        scrollToPage(pageNumber + 1);
      } else if (ev.key === "+" || ev.key === "=") {
        if (!isPdf) return;
        ev.preventDefault();
        setScale((s) => Math.min(2.4, Number((s + 0.15).toFixed(2))));
      } else if (ev.key === "-") {
        if (!isPdf) return;
        ev.preventDefault();
        setScale((s) => Math.max(0.55, Number((s - 0.15).toFixed(2))));
      } else if (ev.key === "[") {
        ev.preventDefault();
        setLeftSidebarOpen((v) => !v);
      } else if (ev.key === "]") {
        ev.preventDefault();
        setRightSidebarOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isAgentDrawerOpen, isPdf, pageNumber, scrollToPage]);

  const captureTextSelection = useCallback(() => {
    if (typeof window === "undefined") return;
    const container = pageContainerRef.current;
    if (!container) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setPendingSelection(null);
      return;
    }

    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (!text) {
      setPendingSelection(null);
      return;
    }

    const range = sel.getRangeAt(0);
    if (
      !container.contains(range.commonAncestorContainer) &&
      !container.contains(range.startContainer)
    ) {
      return;
    }

    const startNode = range.startContainer;
    const startEl =
      startNode.nodeType === Node.ELEMENT_NODE
        ? (startNode as HTMLElement)
        : startNode.parentElement;
    const pageSurfaceEl = startEl?.closest<HTMLElement>("[data-page-surface]");
    const targetBoxEl = pageSurfaceEl ?? container;
    const parsedPage = pageSurfaceEl?.dataset.pageSurface
      ? Number.parseInt(pageSurfaceEl.dataset.pageSurface, 10)
      : pageNumber;
    const selectionPage =
      Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : pageNumber;

    const pageBox = targetBoxEl.getBoundingClientRect();
    if (pageBox.width <= 0 || pageBox.height <= 0) return;

    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1,
    );
    if (rawRects.length === 0) {
      setPendingSelection(null);
      return;
    }

    const normalizedBoxes: DocumentAnnotationRectBox[] = rawRects.map((r) => ({
      x: clamp01((r.left - pageBox.left) / pageBox.width),
      y: clamp01((r.top - pageBox.top) / pageBox.height),
      width: clamp01(r.width / pageBox.width),
      height: clamp01(r.height / pageBox.height),
    }));

    const minX = Math.min(...normalizedBoxes.map((b) => b.x));
    const minY = Math.min(...normalizedBoxes.map((b) => b.y));
    const maxX = Math.max(...normalizedBoxes.map((b) => b.x + b.width));
    const maxY = Math.max(...normalizedBoxes.map((b) => b.y + b.height));

    const rect: DocumentAnnotationRect = {
      x: clamp01(minX),
      y: clamp01(minY),
      width: clamp01(maxX - minX),
      height: clamp01(maxY - minY),
      rects: normalizedBoxes.length > 1 ? normalizedBoxes : undefined,
    };

    const centerX = (minX + maxX) / 2;
    const placeBelow = minY < 0.09;
    setPendingSelection({
      pageNumber: selectionPage,
      text: text.slice(0, 600),
      rect,
      toolbarTopPct: (placeBelow ? Math.min(0.96, maxY) : Math.max(0.02, minY)) * 100,
      toolbarLeftPct: Math.min(0.95, Math.max(0.05, centerX)) * 100,
      placeBelow,
    });
  }, [pageNumber]);

  // 划词工具栏展开期间监听滚动与窗口缩放，实时刷新视口边界钳制坐标
  useEffect(() => {
    if (!pendingSelection) return;
    const scrollEl = mainScrollRef.current;
    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        setToolbarScrollTick((prev) => prev + 1);
      });
    };
    scrollEl?.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scrollEl?.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [pendingSelection]);

  // Debounced document-level selectionchange listener to support mobile touch handle dragging
  useEffect(() => {
    if (typeof document === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleSelectionChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        captureTextSelection();
      }, 180);
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [captureTextSelection]);

  const effectivePaperMode = useMemo<"original" | "eyecare" | "night">(() => {
    if (pageFilterMode === "auto") {
      return isDarkTheme ? "night" : "original";
    }
    return pageFilterMode;
  }, [isDarkTheme, pageFilterMode]);

  const pdfCanvasFilterClass = useMemo(() => {
    if (effectivePaperMode === "night") {
      return "invert hue-rotate-180 brightness-90 contrast-95";
    }
    if (effectivePaperMode === "eyecare") {
      return "sepia-[0.2] brightness-95 contrast-95";
    }
    return "";
  }, [effectivePaperMode]);

  function clearBrowserSelection() {
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
    setPendingSelection(null);
  }

  async function handleQuickHighlight(chosenColor: AnnotationColor) {
    if (!detail || !pendingSelection) return;
    setSavingNote(true);
    setError(null);
    try {
      const res = await createDocumentAnnotationApi(detail.document.id, {
        pageNumber: pendingSelection.pageNumber,
        highlightText: pendingSelection.text,
        noteContent: "",
        color: chosenColor,
        rect: pendingSelection.rect,
      });
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              annotations: [res.annotation, ...prev.annotations],
            }
          : prev,
      );
      setActiveAnnotationId(res.annotation.id);
      clearBrowserSelection();
      toast.success(isEn ? "Highlight saved" : "已保存高亮摘录");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save highlight");
    } finally {
      setSavingNote(false);
    }
  }

  function handleFillNoteFromSelection() {
    if (!pendingSelection) return;
    if (pendingSelection.pageNumber !== pageNumber) {
      setPageNumber(pendingSelection.pageNumber);
    }
    setHighlightText(pendingSelection.text);
    setFormRect(pendingSelection.rect);
    setRightSidebarOpen(true);
    clearBrowserSelection();
    requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });
  }

  function launchSocraticAI(excerpt: string, targetPage: number) {
    if (!detail || !agent) return;
    const matchedChapter = resolveChapterForPage(flatChapters, targetPage);
    const resolvedChapterId = matchedChapter?.id ?? initialChapterId ?? undefined;
    const prompt = isEn
      ? `I'm reading "${displayTitle}" (Page ${targetPage}). Please guide me step by step using Socratic questions without giving away direct answers:\n\n"${excerpt}"`
      : `我正在研读《${displayTitle}》第 ${targetPage} 页，对下面这段内容有疑问，请用苏格拉底启发式提问一步步引导我理解：\n\n“${excerpt}”`;

    agent.openDrawer({
      mode: "socratic",
      autoSend: false,
      socraticContext: {
        title: displayTitle,
        textbookId: textbookMeta?.id || detail.document.textbookId || detail.document.id,
        chapterId: resolvedChapterId,
        initialPrompt: prompt,
      },
      transientEntity: {
        type: "document",
        id: detail.document.id,
        label: displayTitle,
        sublabel: isEn ? `Page ${targetPage}/${numPages}` : `第 ${targetPage}/${numPages} 页`,
        metadata: {
          pageNumber: targetPage,
          chapterId: resolvedChapterId,
          selectedText: excerpt,
        },
      },
    });
  }

  function handleAskAIFromSelection() {
    if (!pendingSelection) return;
    launchSocraticAI(pendingSelection.text, pendingSelection.pageNumber);
    clearBrowserSelection();
  }

  function handleSaveToMistakeNotebook() {
    if (!detail || !pendingSelection || role !== "student") return;
    const targetPage = pendingSelection.pageNumber;
    const matchedChapter = resolveChapterForPage(flatChapters, targetPage);
    const defaultChapterId = matchedChapter?.id ?? initialChapterId ?? "";
    const defaultKnowledgePoint =
      matchedChapter?.keyPoints?.[0]?.trim() ||
      (matchedChapter
        ? isEn
          ? matchedChapter.titleEn || matchedChapter.titleZh
          : matchedChapter.titleZh || matchedChapter.titleEn
        : "") ||
      (isEn ? `${displayTitle} · Page ${targetPage}` : `《${displayTitle}》第 ${targetPage} 页`);

    setMistakeModalDraft({
      pageNumber: targetPage,
      questionText: pendingSelection.text,
      chapterId: defaultChapterId,
      knowledgePoint: defaultKnowledgePoint,
    });
  }

  async function handleConfirmSaveMistake(e?: SubmitEvent<HTMLFormElement>) {
    e?.preventDefault();
    if (!detail || !mistakeModalDraft || role !== "student") return;
    const targetPage = mistakeModalDraft.pageNumber;
    const trimmedKp = mistakeModalDraft.knowledgePoint.trim();
    if (!trimmedKp) {
      toast.error(isEn ? "Please enter a knowledge point" : "请填写知识点名称");
      return;
    }
    setSavingMistake(true);
    try {
      await createStudentMistake({
        textbookId: textbookMeta?.id ?? detail.document.textbookId ?? null,
        chapterId: mistakeModalDraft.chapterId || null,
        sourcePage: targetPage,
        subject: textbookMeta?.subject || (isEn ? "Textbook Study" : "教材研读"),
        knowledgePoint: trimmedKp,
        questionText: mistakeModalDraft.questionText,
        notes: isEn
          ? `Collected from PDF reader (Page ${targetPage}/${numPages})`
          : `来自电子教材研读工作台第 ${targetPage}/${numPages} 页摘录`,
        difficulty: "medium",
        masteryStatus: "reviewing",
      });
      toast.success(
        isEn ? "Saved to Mistake Notebook" : "已收录到错题本，便于后续复习巩固",
      );
      setMistakeModalDraft(null);
      clearBrowserSelection();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : isEn
            ? "Could not save to Mistake Notebook"
            : "收录错题本失败，请稍后重试",
      );
    } finally {
      setSavingMistake(false);
    }
  }

  async function handleExportMarkdown() {
    if (!detail) return;
    const md = formatAnnotationsAsMarkdown({
      title: displayTitle,
      annotations: detail.annotations,
      locale,
    });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md);
        toast.success(
          isEn
            ? `Copied ${detail.annotations.length} annotations as Markdown`
            : `已将 ${detail.annotations.length} 条批注复制为 Markdown`,
        );
        return;
      }
      toast.error(isEn ? "Clipboard API unavailable" : "当前浏览器不支持剪贴板写入");
    } catch {
      toast.error(isEn ? "Failed to copy Markdown" : "复制 Markdown 失败，请检查剪贴板权限");
    }
  }

  const handleFocusAnnotationCard = useCallback(
    (ann: TextbookAnnotationItem) => {
      setActiveAnnotationId(ann.id);
      if (ann.pageNumber !== pageNumberRef.current) {
        scrollToPage(ann.pageNumber);
      }
      setRightSidebarOpen(true);
      requestAnimationFrame(() => {
        safeScrollIntoView(cardRefs.current[ann.id], { behavior: "smooth", block: "nearest" });
      });
    },
    [scrollToPage],
  );

  const handleDocumentLoadSuccess = useCallback(
    async (pdf: { numPages?: number }) => {
      const loadedPages = Math.max(1, pdf.numPages || 1);
      setPdfNumPages(loadedPages);
      setPdfLoadError(null);
      try {
        const proxy = pdf as unknown as PdfDocumentProxyLike;
        if (proxy.getOutline) {
          const rawOutline = await proxy.getOutline();
          if (Array.isArray(rawOutline) && rawOutline.length > 0) {
            const parsed = await resolvePdfOutlineNodes(proxy, rawOutline);
            setPdfBookmarks(parsed);
            setOutlineSource("pdf");
          }
        }
      } catch {
        // Gracefully ignore malformed embedded bookmarks
      }
    },
    [],
  );

  const handleDocumentLoadError = useCallback(
    (err: Error) => {
      setPdfLoadError(err?.message || "PDF render failed");
      reportError({
        error: err,
        errorType: "PdfLoadError",
        message: err?.message || "PDF load failed",
        stack: err?.stack,
        metadata: {
          documentId,
        },
      });
    },
    [documentId],
  );

  const documentLoadingNode = useMemo(
    () => (
      <div className="flex items-center gap-2 py-16 text-xs text-[var(--ink-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--role-primary)]" />
        <span>{isEn ? "Streaming PDF page..." : "正在分片流式加载 PDF 页面…"}</span>
      </div>
    ),
    [isEn],
  );

  async function handleAddAnnotation(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!detail || (!noteContent.trim() && !highlightText.trim())) return;
    setSavingNote(true);
    try {
      const res = await createDocumentAnnotationApi(detail.document.id, {
        pageNumber,
        highlightText: highlightText.trim(),
        noteContent: noteContent.trim(),
        color,
        rect: formRect ?? undefined,
      });
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              annotations: [res.annotation, ...prev.annotations],
            }
          : prev,
      );
      setHighlightText("");
      setNoteContent("");
      setFormRect(null);
      setActiveAnnotationId(res.annotation.id);
      toast.success(isEn ? "Annotation saved" : "批注已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save annotation");
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDeleteAnnotation(ann: TextbookAnnotationItem) {
    if (!detail) return;
    const ok = await confirm({
      title: isEn ? "Delete this annotation?" : "确认删除此条批注？",
      description: isEn
        ? "This highlight and note will be permanently removed."
        : "删除后该条高亮与笔记将无法恢复。",
      confirmLabel: isEn ? "Delete" : "确认删除",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await deleteDocumentAnnotationApi(detail.document.id, ann.id);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              annotations: prev.annotations.filter((item) => item.id !== ann.id),
            }
          : prev,
      );
      if (activeAnnotationId === ann.id) {
        setActiveAnnotationId(null);
      }
      toast.success(isEn ? "Annotation deleted" : "已删除批注");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete annotation");
    }
  }

  async function handleRunScannedPageOcr(targetPage: number) {
    if (!detail || !isPdf) return;
    setRunningOcr(true);
    setOcrNotice(null);
    setError(null);
    try {
      const imageDataUrl = await renderPdfPageToImageDataUrl(pdfFileUrl, targetPage, 1.5);
      const aiConfig = aiSettings ? getActiveProviderRequestConfig(aiSettings) : null;
      const updated = await submitDocumentOcrPageApi(detail.document.id, {
        pageNumber: targetPage,
        imageDataUrl,
        locale,
        provider: aiConfig?.provider,
        apiKey: aiConfig?.apiKey,
        baseUrl: aiConfig?.baseUrl,
        model: aiConfig?.model,
      });
      setDetail(updated);
      setOcrNotice(
        isEn
          ? `Page ${targetPage} recognized via Vision LLM and cached.`
          : `第 ${targetPage} 页已完成视觉识别并缓存。`,
      );
      onUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "OCR failed");
    } finally {
      setRunningOcr(false);
    }
  }

  const handleRequestClose = useCallback(async () => {
    if (runningOcr) {
      const ok = await confirm({
        title: isEn ? "Vision OCR is still running" : "视觉识别正在进行中",
        description: isEn
          ? "Closing the reader now may interrupt page recognition. Close anyway?"
          : "当前正在识别扫描页，现在关闭可能会中断识别结果，确定要关闭吗？",
        confirmLabel: isEn ? "Close Anyway" : "仍然关闭",
        variant: "danger",
      });
      if (!ok) return;
    } else if (noteContent.trim() || highlightText.trim()) {
      const ok = await confirm({
        title: isEn ? "Discard unsaved annotation?" : "放弃未保存的批注内容？",
        description: isEn
          ? "You have an unsaved highlight or note draft. Closing will discard it."
          : "您有尚未保存的摘录或批注草稿，关闭后将丢失。",
        confirmLabel: isEn ? "Discard & Close" : "放弃并关闭",
        variant: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [runningOcr, noteContent, highlightText, isEn, confirm, onClose]);

  const totalAnnotationsCount = detail?.annotations.length ?? 0;

  // Dynamic center column span based on collapsed sidebars
  const centerColSpanClass =
    leftSidebarOpen && rightSidebarOpen
      ? "lg:col-span-6"
      : leftSidebarOpen || rightSidebarOpen
        ? "lg:col-span-9"
        : "lg:col-span-12";

  const paperModeLabel =
    pageFilterMode === "auto"
      ? isEn
        ? isDarkTheme
          ? "Auto (Night)"
          : "Auto"
        : isDarkTheme
          ? "自动·暗夜"
          : "自动纸张"
      : pageFilterMode === "night"
        ? isEn
          ? "Night Paper"
          : "暗夜反色"
        : pageFilterMode === "eyecare"
          ? isEn
            ? "Warm Paper"
            : "护眼暖纸"
          : isEn
            ? "Original"
            : "原色纸张";

  function renderOutlineContent(isMobile: boolean) {
    return (
      <div className="flex h-full flex-col">
        {hasBothOutlines && (
          <div className="mb-2 inline-flex rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setOutlineSource("pdf")}
              className={`flex-1 rounded-md px-2 py-1 font-medium transition ${
                outlineSource === "pdf"
                  ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {isEn ? "PDF Bookmarks" : "PDF 书签"} ({validPdfBookmarks.length})
            </button>
            <button
              type="button"
              onClick={() => setOutlineSource("db")}
              className={`flex-1 rounded-md px-2 py-1 font-medium transition ${
                outlineSource === "db"
                  ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {isEn ? "Textbook TOC" : "教材目录"} ({dbOutline.length})
            </button>
          </div>
        )}

        <div className="relative mb-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={outlineQuery}
            onChange={(e) => setOutlineQuery(e.target.value)}
            placeholder={isEn ? "Filter outline..." : "搜索目录章节…"}
            className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          />
        </div>

        <div className="flex-1 overflow-y-auto pr-0.5">
          {activeOutlineItems.length === 0 ? (
            <p className="px-1 py-3 text-xs leading-relaxed text-[var(--ink-muted)]">
              {outlineQuery.trim()
                ? isEn
                  ? "No outline entries match your filter."
                  : "未找到匹配的目录条目。"
                : isEn
                  ? `No valid page bookmarks found. Use the top page jump box to navigate directly (1–${numPages}).`
                  : `当前文档暂无有效页码书签，可使用顶部页码输入框直达目标页（共 ${numPages} 页）。`}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {activeOutlineItems.map((item, idx) => (
                <li key={`${isMobile ? "m-" : ""}${item.title}-${item.pageNumber}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => {
                      scrollToPage(item.pageNumber);
                      if (isMobile) setTocDrawerOpen(false);
                    }}
                    style={{ paddingLeft: `${8 + Math.min(3, item.level) * 12}px` }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg py-1.5 pr-2 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      pageNumber === item.pageNumber
                        ? "bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <span className="truncate">{item.title}</span>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                      P{item.pageNumber}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  return (
    <Dialog
      open
      onClose={() => void handleRequestClose()}
      ariaLabel={displayTitle}
      zIndexClassName={PDF_VIEWER_DIALOG_Z_INDEX_CLASS}
      closeOnBackdropClick={!runningOcr && !isAgentDrawerOpen}
      closeOnEscape={
        !runningOcr && !isAgentDrawerOpen && !tocDrawerOpen && !isMobileNotesDrawerOpen
      }
      maxWidthClassName="max-w-[96vw]"
      backdropClassName="k12-backdrop-enter flex items-center justify-center bg-slate-950/65 p-1.5 backdrop-blur-xs sm:p-3"
      panelClassName="k12-modal-enter relative flex h-[94vh] w-full max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
    >
      {/* Top Matte Study Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {/* Mobile TOC button */}
          <button
            type="button"
            data-testid="pdf-mobile-toc-button"
            onClick={() => setTocDrawerOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] lg:hidden"
            aria-label={isEn ? "Open document outline" : "打开目录大纲"}
          >
            <List className="h-4 w-4" />
            <span>{isEn ? "Outline" : "目录"}</span>
          </button>

          {/* Desktop left outline collapse toggle */}
          <button
            type="button"
            data-testid="pdf-toggle-left-sidebar"
            onClick={() => setLeftSidebarOpen((v) => !v)}
            title={isEn ? "Toggle outline panel ([)" : "折叠/展开左侧目录 ([)"}
            aria-label={isEn ? "Toggle outline panel" : "折叠/展开左侧目录"}
            className="hidden shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] lg:inline-flex"
          >
            {leftSidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>

          <BookOpen className="hidden h-4 w-4 shrink-0 text-[var(--role-primary)] sm:block" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold tracking-tight text-[var(--ink-primary)]">
              {displayTitle}
            </h3>
            {detail && (
              <p className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)] tabular-nums">
                <span>
                  {numPages} {isEn ? "pages" : "页"}
                </span>
                {detail.document.wordCount > 0 && (
                  <span>
                    · {detail.document.wordCount} {isEn ? "words" : "字"}
                  </span>
                )}
                {detail.document.isScanned && (
                  <span className="inline-flex items-center gap-1 rounded bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-warning-ink)]">
                    <AlertTriangle className="h-3 w-3" />
                    {isEn ? "Scanned" : "扫描页"}
                  </span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Center/Right Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Page navigation with direct jump input */}
          <div className="flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-1 text-xs text-[var(--ink-primary)]">
            <button
              type="button"
              data-testid="pdf-prev-page-btn"
              disabled={pageNumber <= 1}
              onClick={() => scrollToPage(pageNumber - 1)}
              className="rounded p-0.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              title={isEn ? "Previous page (←)" : "上一页 (←)"}
              aria-label={isEn ? "Previous page" : "上一页"}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <input
              type="text"
              inputMode="numeric"
              aria-label={isEn ? "Jump to page" : "页码直达"}
              data-testid="pdf-page-jump-input"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={commitPageInput}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitPageInput();
                  e.currentTarget.blur();
                }
              }}
              className="w-10 rounded border border-[var(--surface-border)] bg-[var(--surface-input)] px-1 py-0.5 text-center font-mono text-xs text-[var(--ink-primary)] tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
            <span
              data-testid="pdf-total-pages"
              className="pr-1 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums"
            >
              / {numPages}
            </span>
            <button
              type="button"
              data-testid="pdf-next-page-btn"
              disabled={pageNumber >= numPages}
              onClick={() => scrollToPage(pageNumber + 1)}
              className="rounded p-0.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              title={isEn ? "Next page (→)" : "下一页 (→)"}
              aria-label={isEn ? "Next page" : "下一页"}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* Zoom + Fit Width */}
          {isPdf && (
            <div className="flex items-center gap-0.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-1 text-[var(--ink-primary)]">
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.55, Number((s - 0.15).toFixed(2))))}
                className="rounded p-0.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                title={isEn ? "Zoom out (-)" : "缩小 (-)"}
                aria-label={isEn ? "Zoom out" : "缩小"}
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-10 text-center font-mono text-[11px] tabular-nums">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(2.4, Number((s + 0.15).toFixed(2))))}
                className="rounded p-0.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                title={isEn ? "Zoom in (+)" : "放大 (+)"}
                aria-label={isEn ? "Zoom in" : "放大"}
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--surface-border)]" />
              <button
                type="button"
                data-testid="pdf-fit-width-button"
                onClick={handleFitWidth}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                title={isEn ? "Fit page width" : "适合页宽"}
              >
                <Maximize2 className="h-3 w-3" />
                <span className="hidden sm:inline">{isEn ? "Fit" : "适宽"}</span>
              </button>
            </div>
          )}

          {/* Paper Eye-Care Filter */}
          {isPdf && (
            <button
              type="button"
              data-testid="pdf-filter-toggle"
              onClick={() =>
                setPageFilterMode((prev) =>
                  prev === "auto"
                    ? "original"
                    : prev === "original"
                      ? "eyecare"
                      : prev === "eyecare"
                        ? "night"
                        : "auto",
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              title={isEn ? "Switch paper eye-care filter" : "切换纸张护眼/暗夜滤镜"}
            >
              <Eye className="h-3.5 w-3.5 text-[var(--role-primary)]" />
              <span>{paperModeLabel}</span>
            </button>
          )}

          {/* Vision OCR */}
          {canRunOcr && isPdf && (
            <button
              type="button"
              disabled={runningOcr}
              onClick={() => void handleRunScannedPageOcr(pageNumber)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-1 text-[11px] font-semibold text-[var(--tone-warning-ink)] hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {runningOcr ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ScanEye className="h-3.5 w-3.5" />
              )}
              <span>{isEn ? "OCR" : "视觉识别"}</span>
            </button>
          )}

          {/* 全视口可见的右侧批注栏折叠/展开切换按钮 */}
          <button
            type="button"
            data-testid="pdf-toggle-right-sidebar"
            aria-expanded={rightSidebarOpen}
            onClick={() => setRightSidebarOpen((v) => !v)}
            title={isEn ? "Toggle notes panel (])" : "折叠/展开右侧研读栏 (])"}
            aria-label={isEn ? "Toggle notes panel" : "折叠/展开右侧研读栏"}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] lg:p-1.5"
          >
            {rightSidebarOpen ? (
              <PanelRightClose className="h-4 w-4" />
            ) : (
              <PanelRightOpen className="h-4 w-4" />
            )}
            <span className="text-[11px] font-semibold lg:hidden">
              {isEn ? "Notes" : "批注"}
              {totalAnnotationsCount > 0 ? ` (${totalAnnotationsCount})` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleRequestClose()}
            className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            aria-label={isEn ? "Close" : "关闭"}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {error && (
        <div className="border-b border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-4 py-2 text-xs font-medium text-[var(--tone-danger-ink)]">
          {error}
        </div>
      )}
      {ocrNotice && (
        <div className="border-b border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-2 text-xs font-medium text-[var(--tone-success-ink)]">
          {ocrNotice}
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[var(--ink-muted)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--role-primary)]" />
          <span>{isEn ? "Loading document..." : "正在按需加载电子教材…"}</span>
        </div>
      ) : !detail ? null : (
        <div className="relative grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-x-hidden overflow-y-hidden lg:grid-cols-12">
          {/* Mobile / Narrow-Screen Slide-out TOC Drawer */}
          {tocDrawerOpen && (
            <div
              ref={tocDrawerRef}
              role="dialog"
              aria-modal="true"
              aria-label={isEn ? "Document Outline" : "目录大纲"}
              data-testid="pdf-mobile-toc-drawer"
              className="absolute inset-0 z-30 flex lg:hidden"
            >
              <div className="flex h-full w-72 max-w-[82vw] flex-col border-r border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xl">
                <div className="mb-2 flex items-center justify-between border-b border-[var(--surface-border)] pb-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                    {isEn ? "Document Outline" : "目录大纲"}
                  </p>
                  <button
                    type="button"
                    onClick={() => setTocDrawerOpen(false)}
                    className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    aria-label={isEn ? "Close outline" : "收起目录"}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="min-h-0 flex-1">{renderOutlineContent(true)}</div>
              </div>
              <button
                type="button"
                aria-label={isEn ? "Close outline backdrop" : "关闭目录遮罩"}
                onClick={() => setTocDrawerOpen(false)}
                className="flex-1 bg-slate-950/45 backdrop-blur-[1px]"
              />
            </div>
          )}

          {/* Left Sidebar: PDF Bookmarks & Textbook Outline (Desktop, Collapsible) */}
          {leftSidebarOpen && (
            <aside className="hidden min-h-0 flex-col border-r border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 lg:col-span-3 lg:flex">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  {isEn ? "Outline & Bookmarks" : "目录与书签"}
                </p>
                <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                  {activeOutlineItems.length}
                </span>
              </div>
              <div className="min-h-0 flex-1">{renderOutlineContent(false)}</div>
            </aside>
          )}

          {/* Center: Continuous Vertical Multi-Page PDF Reader OR Parsed Text/Slide Reader */}
          <main
            ref={mainScrollRef}
            data-testid="pdf-main-scroll"
            className={`pdf-scroll-viewport flex h-full min-h-0 flex-col items-center overflow-y-auto overflow-x-auto bg-[var(--surface-canvas)] p-3 sm:p-5 ${centerColSpanClass}`}
          >
            {isPdf && !pdfLoadError ? (
              <div
                ref={pageContainerRef}
                data-testid="pdf-page-container"
                onMouseUp={captureTextSelection}
                onTouchEnd={captureTextSelection}
                className="relative flex w-full flex-col items-center pb-10"
              >
                <Document
                  key={`${pdfFileUrl}#${reloadKey}`}
                  file={pdfFileUrl}
                  options={PDF_OPTIONS}
                  suspense={false}
                  onLoadSuccess={handleDocumentLoadSuccess}
                  onLoadError={handleDocumentLoadError}
                  loading={documentLoadingNode}
                >
                  <div className="flex flex-col items-center gap-5">
                    {pageNumbers.map((p) => {
                      const shouldRender = renderedPagesSet.has(p);
                      const thisPageAnnotations = annotationsByPage.get(p) ?? EMPTY_ANNOTATIONS;
                      const measured = pageDimensions[p];
                      const estimatedWidth = Math.round((measured?.width ?? pageMetrics.width) * scale);
                      const estimatedHeight = Math.round(
                        measured
                          ? measured.height * scale
                          : pageMetrics.width * scale * pageMetrics.ratio,
                      );
                      const pageActiveAnnotationId =
                        activeAnnotationId &&
                        thisPageAnnotations.some((ann) => ann.id === activeAnnotationId)
                          ? activeAnnotationId
                          : null;

                      let selectionToolbarNode: ReactNode = null;
                      if (shouldRender && pendingSelection && pendingSelection.pageNumber === p) {
                        void toolbarScrollTick;
                        const scrollEl = mainScrollRef.current;
                        const surfaceEl = pageSlotRefs.current[p]?.querySelector<HTMLElement>(
                          "[data-page-surface]",
                        );
                        let pageWidth = 0;
                        let pageHeight = 0;
                        let scrollViewport: PdfSelectionScrollViewport | null = null;
                        if (scrollEl && surfaceEl) {
                          const scrollRect = scrollEl.getBoundingClientRect();
                          const pageRect = surfaceEl.getBoundingClientRect();
                          pageWidth = pageRect.width;
                          pageHeight = pageRect.height;
                          scrollViewport = {
                            scrollLeft: scrollEl.scrollLeft,
                            scrollTop: scrollEl.scrollTop,
                            clientWidth: scrollEl.clientWidth,
                            clientHeight: scrollEl.clientHeight,
                            pageOffsetLeft: pageRect.left - scrollRect.left + scrollEl.scrollLeft,
                            pageOffsetTop: pageRect.top - scrollRect.top + scrollEl.scrollTop,
                          };
                        }
                        const toolbarPos = computePdfSelectionToolbarPosition({
                          toolbarTopPct: pendingSelection.toolbarTopPct,
                          toolbarLeftPct: pendingSelection.toolbarLeftPct,
                          placeBelow: pendingSelection.placeBelow,
                          pageWidth,
                          pageHeight,
                          scrollViewport,
                          toolbarWidth:
                            selectionToolbarRef.current?.offsetWidth ||
                            DEFAULT_PDF_TOOLBAR_WIDTH_PX,
                          toolbarHeight:
                            selectionToolbarRef.current?.offsetHeight ||
                            DEFAULT_PDF_TOOLBAR_HEIGHT_PX,
                        });
                        selectionToolbarNode = (
                          <div
                            ref={selectionToolbarRef}
                            data-testid="pdf-selection-toolbar"
                            data-place-below={pendingSelection.placeBelow ? "true" : "false"}
                            onMouseDown={(ev) => ev.preventDefault()}
                            style={{
                              top: toolbarPos.topCss,
                              left: toolbarPos.leftCss,
                            }}
                            className="absolute z-20 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 shadow-lg"
                          >
                            {(Object.keys(COLOR_STYLES) as AnnotationColor[]).map((c) => (
                              <button
                                key={c}
                                type="button"
                                disabled={savingNote}
                                onClick={() => void handleQuickHighlight(c)}
                                title={
                                  isEn
                                    ? `Highlight (${COLOR_STYLES[c].labelEn})`
                                    : `快速高亮：${COLOR_STYLES[c].labelZh}`
                                }
                                className={`h-5 w-5 rounded-full border border-[var(--surface-border)] transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${COLOR_STYLES[c].dot}`}
                              />
                            ))}
                            <span className="mx-0.5 h-4 w-px bg-[var(--surface-border)]" />
                            <button
                              type="button"
                              onClick={handleFillNoteFromSelection}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                              <span>{isEn ? "Note" : "写批注"}</span>
                            </button>
                            {agent && (
                              <button
                                type="button"
                                onClick={handleAskAIFromSelection}
                                className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <Sparkles className="h-3.5 w-3.5" />
                                <span>{isEn ? "Socratic AI" : "AI 苏格拉底导学"}</span>
                              </button>
                            )}
                            {role === "student" && (
                              <button
                                type="button"
                                disabled={savingMistake}
                                onClick={() => void handleSaveToMistakeNotebook()}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                {savingMistake ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <BookmarkPlus className="h-3.5 w-3.5" />
                                )}
                                <span>{isEn ? "Mistake Book" : "收录错题本"}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={clearBrowserSelection}
                              className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              aria-label={isEn ? "Dismiss selection" : "关闭划词菜单"}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      }

                      return (
                        <PdfPageSlot
                          key={p}
                          p={p}
                          numPages={numPages}
                          shouldRender={shouldRender}
                          scale={scale}
                          estimatedWidth={estimatedWidth}
                          estimatedHeight={estimatedHeight}
                          pdfCanvasFilterClass={pdfCanvasFilterClass}
                          annotations={thisPageAnnotations}
                          activeAnnotationId={pageActiveAnnotationId}
                          isEn={isEn}
                          onSlotRef={handleSlotRef}
                          onPageMeasured={handlePageMeasured}
                          onFocusAnnotation={handleFocusAnnotationCard}
                          selectionToolbarNode={selectionToolbarNode}
                        />
                      );
                    })}
                  </div>
                </Document>
              </div>
            ) : (
              <PdfFallbackCard
                heading={
                  currentChunk?.heading ||
                  `${isEn ? "Page" : "第"} ${pageNumber} ${isEn ? "" : "页"}`
                }
                pdfLoadError={pdfLoadError}
                pdfFileUrl={pdfFileUrl}
                currentChunk={currentChunk}
                canRunOcr={canRunOcr}
                isBuiltinTextbookDoc={isBuiltinTextbookDoc}
                isEn={isEn}
                onRetry={handleRetryPdfLoad}
              />
            )}
          </main>

          {/* 右侧批注栏：移动端/平板端（< 1024px）以右侧覆盖抽屉展示，桌面端（>= 1024px）保持三栏网格布局 */}
          {rightSidebarOpen && (
            <div
              ref={notesDrawerRef}
              role={isCompactViewport ? "dialog" : undefined}
              aria-modal={isCompactViewport ? true : undefined}
              aria-label={isCompactViewport ? (isEn ? "Study Notes" : "研读批注") : undefined}
              data-testid="pdf-notes-drawer-container"
              className="absolute inset-0 z-30 flex justify-end overflow-hidden lg:static lg:inset-auto lg:z-auto lg:col-span-3 lg:flex lg:min-h-0"
            >
              <button
                type="button"
                data-testid="pdf-notes-drawer-backdrop"
                aria-label={isEn ? "Close notes backdrop" : "关闭批注遮罩"}
                onClick={() => setRightSidebarOpen(false)}
                className="flex-1 bg-slate-950/45 backdrop-blur-[1px] lg:hidden"
              />
              <aside
                data-testid="pdf-notes-sidebar"
                className="flex h-full min-h-0 w-full max-w-[min(22rem,92vw)] flex-col border-l border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xl lg:w-full lg:max-w-none lg:shadow-none"
              >
                <div className="space-y-2 border-b border-[var(--surface-border)] px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink-primary)]">
                      <Highlighter className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                      <span>
                        {pageScope === "page"
                          ? isEn
                            ? `Page ${pageNumber} Notes`
                            : `第 ${pageNumber} 页批注`
                          : isEn
                            ? "All Notes"
                            : "全书批注"}{" "}
                        ({visibleSidebarAnnotations.length})
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="pdf-export-markdown-button"
                        disabled={totalAnnotationsCount === 0}
                        onClick={() => void handleExportMarkdown()}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[10px] font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        title={
                          isEn ? "Copy all annotations as Markdown" : "导出批注为 Markdown 并复制"
                        }
                      >
                        <Download className="h-3 w-3" />
                        <span>{isEn ? "Export MD" : "导出笔记"}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="pdf-close-notes-drawer"
                        onClick={() => setRightSidebarOpen(false)}
                        className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] lg:hidden"
                        aria-label={isEn ? "Close notes panel" : "收起批注栏"}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                {/* Scope & Author Filters */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <div className="inline-flex rounded-lg bg-[var(--surface-muted)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setPageScope("page")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        pageScope === "page"
                          ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {isEn ? "This Page" : "本页"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPageScope("all")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        pageScope === "all"
                          ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {isEn ? "All" : "全书"} ({totalAnnotationsCount})
                    </button>
                  </div>

                  {currentUserId && (
                    <div className="inline-flex rounded-lg bg-[var(--surface-muted)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setAuthorScope("all")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          authorScope === "all"
                            ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {isEn ? "All" : "全部"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuthorScope("mine")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          authorScope === "mine"
                            ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {isEn ? "Mine" : "仅看我的"}
                      </button>
                    </div>
                  )}
                </div>

                {/* Color Tag Filter */}
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setColorFilter("all")}
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                      colorFilter === "all"
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {isEn ? "All Colors" : "全部颜色"}
                  </button>
                  {(Object.keys(COLOR_STYLES) as AnnotationColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColorFilter((prev) => (prev === c ? "all" : c))}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                        colorFilter === c
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${COLOR_STYLES[c].dot}`} />
                      <span>{isEn ? COLOR_STYLES[c].labelEn : COLOR_STYLES[c].labelZh}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Annotation Cards */}
              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {visibleSidebarAnnotations.length === 0 ? (
                  <EmptyState
                    illustration="assignments"
                    compact
                    title={isEn ? "No matching annotations yet" : "暂无符合条件的批注"}
                    description={
                      isEn
                        ? "Select text on the PDF or add a study note below."
                        : "在左侧教材划词即可高亮、提问 AI 或在下方记录批注。"
                    }
                  />
                ) : (
                  visibleSidebarAnnotations.map((ann) => {
                    const style = COLOR_STYLES[ann.color] ?? COLOR_STYLES.yellow;
                    const canDelete = Boolean(currentUserId) && ann.userId === currentUserId;
                    const isActive = activeAnnotationId === ann.id;
                    const authorDisplay =
                      ann.authorName || ann.userName || (isEn ? "Note" : "批注");
                    const aiExcerpt = ann.highlightText || ann.noteContent;
                    return (
                      <div
                        key={ann.id}
                        ref={(el) => {
                          cardRefs.current[ann.id] = el;
                        }}
                        onClick={() => handleFocusAnnotationCard(ann)}
                        className={`relative cursor-pointer overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 pl-3.5 text-xs transition ${
                          isActive
                            ? "ring-2 ring-[var(--role-primary)]"
                            : "hover:bg-[var(--surface-muted)]/60"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute inset-y-0 left-0 w-1 ${style.stripe}`}
                        />
                        <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono font-semibold text-[var(--ink-secondary)] tabular-nums">
                              P{ann.pageNumber}
                            </span>
                            <span className="font-medium text-[var(--ink-muted)]">
                              {isEn ? style.labelEn : style.labelZh}
                            </span>
                          </div>
                          {ann.rect && (
                            <span className="text-[10px] text-[var(--role-soft-ink)]">
                              {isEn ? "Pinned" : "坐标定位"}
                            </span>
                          )}
                        </div>
                        {ann.highlightText && (
                          <blockquote className="mb-1.5 border-l-2 border-[var(--surface-border)] pl-2 italic text-[var(--ink-secondary)]">
                            “{ann.highlightText}”
                          </blockquote>
                        )}
                        {ann.noteContent && (
                          <p className="whitespace-pre-wrap text-[var(--ink-primary)]">
                            {ann.noteContent}
                          </p>
                        )}
                        <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
                          <span className="truncate">{authorDisplay}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {agent && aiExcerpt && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  launchSocraticAI(aiExcerpt, ann.pageNumber);
                                }}
                                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-[var(--role-primary)] hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                title={isEn ? "Ask Socratic AI about this note" : "追问 AI 导学"}
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>{isEn ? "Ask AI" : "追问"}</span>
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void handleDeleteAnnotation(ann);
                                }}
                                className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                title={isEn ? "Delete annotation" : "删除批注"}
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* New Annotation Form */}
              <form
                onSubmit={handleAddAnnotation}
                className="space-y-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)] p-3"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {(Object.keys(COLOR_STYLES) as AnnotationColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                        color === c
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${COLOR_STYLES[c].dot}`} />
                      <span>{isEn ? COLOR_STYLES[c].labelEn : COLOR_STYLES[c].labelZh}</span>
                    </button>
                  ))}
                </div>
                {formRect && (
                  <div className="flex items-center justify-between rounded-lg bg-[var(--role-soft)] px-2 py-1 text-[10px] font-medium text-[var(--role-soft-ink)]">
                    <span>
                      {isEn ? "Text selection coordinates attached" : "已关联划词选区坐标"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFormRect(null)}
                      className="text-[var(--role-primary)] hover:underline"
                    >
                      {isEn ? "Clear" : "清除"}
                    </button>
                  </div>
                )}
                <input
                  type="text"
                  value={highlightText}
                  onChange={(e) => setHighlightText(e.target.value)}
                  placeholder={isEn ? "Quoted / highlighted phrase (optional)" : "摘录/高亮原句（可选）"}
                  className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <textarea
                  ref={noteInputRef}
                  rows={2}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder={isEn ? "Write your study note..." : "输入本页批注、疑问或知识点总结…"}
                  className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <button
                  type="submit"
                  disabled={savingNote || (!noteContent.trim() && !highlightText.trim())}
                  className="w-full rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                >
                  {savingNote
                    ? isEn
                      ? "Saving..."
                      : "保存中…"
                    : isEn
                      ? `Save Note on Page ${pageNumber}`
                      : `保存到第 ${pageNumber} 页批注`}
                </button>
              </form>
              </aside>
            </div>
          )}
        </div>
      )}

      {mistakeModalDraft && (
        <Dialog
          open={Boolean(mistakeModalDraft)}
          onClose={() => {
            if (!savingMistake) setMistakeModalDraft(null);
          }}
          aria-label={isEn ? "Save to Mistake Notebook" : "收录到错题本"}
          panelClassName="w-full max-w-md rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-xl"
        >
          <form onSubmit={(e) => void handleConfirmSaveMistake(e)} className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookmarkPlus className="h-4 w-4 text-[var(--role-primary)]" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {isEn ? "Save Selection to Mistake Notebook" : "收录摘录到错题本"}
                </h3>
              </div>
              <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                {isEn
                  ? `Page ${mistakeModalDraft.pageNumber}`
                  : `第 ${mistakeModalDraft.pageNumber} 页`}
              </span>
            </div>

            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-xs text-[var(--ink-secondary)] line-clamp-3">
              {mistakeModalDraft.questionText}
            </div>

            {flatChapters.length > 0 && (
              <div className="space-y-1">
                <label
                  htmlFor="pdf-mistake-chapter-select"
                  className="block text-xs font-medium text-[var(--ink-secondary)]"
                >
                  {isEn ? "Textbook Chapter (Auto-matched)" : "所属教材章节（已按页码自动匹配，可调整）"}
                </label>
                <select
                  id="pdf-mistake-chapter-select"
                  value={mistakeModalDraft.chapterId}
                  onChange={(e) => {
                    const nextChapterId = e.target.value;
                    const chosen = flatChapters.find((c) => c.id === nextChapterId);
                    setMistakeModalDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            chapterId: nextChapterId,
                            knowledgePoint:
                              chosen?.keyPoints?.[0]?.trim() ||
                              (chosen
                                ? isEn
                                  ? chosen.titleEn || chosen.titleZh
                                  : chosen.titleZh || chosen.titleEn
                                : prev.knowledgePoint),
                          }
                        : null,
                    );
                  }}
                  className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                >
                  <option value="">{isEn ? "Unassigned chapter" : "暂不指定章节"}</option>
                  {flatChapters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.nodeType === "section" ? "  └ " : ""}
                      {ch.code ? `${ch.code} ` : ""}
                      {isEn ? ch.titleEn || ch.titleZh : ch.titleZh || ch.titleEn}
                      {typeof ch.startPage === "number" && ch.startPage > 0
                        ? ` (p.${ch.startPage})`
                        : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="pdf-mistake-kp-input"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                {isEn ? "Knowledge Point" : "核心知识点（可编辑）"}
              </label>
              <input
                id="pdf-mistake-kp-input"
                type="text"
                value={mistakeModalDraft.knowledgePoint}
                onChange={(e) =>
                  setMistakeModalDraft((prev) =>
                    prev ? { ...prev, knowledgePoint: e.target.value } : null,
                  )
                }
                placeholder={isEn ? "Enter knowledge point..." : "输入知识点名称…"}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
              {(() => {
                const selectedChapter = flatChapters.find(
                  (c) => c.id === mistakeModalDraft.chapterId,
                );
                if (!selectedChapter?.keyPoints?.length) return null;
                return (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {selectedChapter.keyPoints.slice(0, 6).map((kp) => (
                      <button
                        key={kp}
                        type="button"
                        onClick={() =>
                          setMistakeModalDraft((prev) =>
                            prev ? { ...prev, knowledgePoint: kp } : null,
                          )
                        }
                        className={`rounded-full px-2 py-0.5 text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          mistakeModalDraft.knowledgePoint === kp
                            ? "bg-[var(--role-primary)] text-white"
                            : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                        }`}
                      >
                        {kp}
                      </button>
                    ))}
                  </div>
                );
              })()}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingMistake}
                onClick={() => setMistakeModalDraft(null)}
                className="rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {isEn ? "Cancel" : "取消"}
              </button>
              <button
                type="submit"
                disabled={savingMistake || !mistakeModalDraft.knowledgePoint.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {savingMistake && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {isEn ? "Save to Notebook" : "确认收录错题"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </Dialog>
  );
}
