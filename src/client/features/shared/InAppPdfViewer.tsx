import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  ListTree,
  Loader2,
  Maximize2,
  RotateCcw,
  RotateCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { isAbortLikeError } from "@/lib/abort";
import { reportClientError } from "@/lib/errorReporter";
import {
  buildPrioritizedPdfSearchOrder,
  clampPdfPage,
  clampPdfZoom,
  formatPdfTotalPagesLabel,
} from "./document-preview-utils";

interface PdfOutlineNode {
  id: string;
  title: string;
  pageNumber: number | null;
  level: number;
}

interface PdfSearchMatch {
  pageNumber: number;
  snippet: string;
}

export interface InAppPdfViewerProps {
  url: string;
  downloadUrl?: string;
  filename?: string;
  initialPage?: number;
  compact?: boolean;
  onPageChange?: (page: number, totalPages: number) => void;
  className?: string;
}

type PdfDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type PdfRenderTask = { cancel: () => void; promise: Promise<void> };

interface RawOutlineItem {
  title?: string;
  dest?: string | unknown[] | null;
  items?: RawOutlineItem[];
}

export default function InAppPdfViewer({
  url,
  downloadUrl,
  filename,
  initialPage = 1,
  compact = false,
  onPageChange,
  className = "",
}: InAppPdfViewerProps) {
  const [doc, setDoc] = useState<PdfDocumentProxy | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [numPages, setNumPages] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(() => Math.max(1, Math.floor(initialPage || 1)));
  const [pageInput, setPageInput] = useState(() => String(Math.max(1, Math.floor(initialPage || 1))));
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [renderingPage, setRenderingPage] = useState(false);
  const [pageRenderError, setPageRenderError] = useState<string | null>(null);
  const [pageRenderNonce, setPageRenderNonce] = useState(0);

  const [outlineItems, setOutlineItems] = useState<PdfOutlineNode[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ scanned: number; total: number } | null>(null);
  const [searchCompleted, setSearchCompleted] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(-1);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<PdfRenderTask | null>(null);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const searchSessionRef = useRef(0);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  const resolvedDownloadUrl = downloadUrl || url;
  const resolvedFilename = filename || "document.pdf";

  // Sync initialPage when url or initialPage changes
  useEffect(() => {
    const next = Math.max(1, Math.floor(initialPage || 1));
    setCurrentPage(next);
    setPageInput(String(next));
  }, [url, initialPage]);

  // Load PDF document lazily via pdfjs-dist
  useEffect(() => {
    let cancelled = false;
    let activeTask: ReturnType<typeof import("pdfjs-dist").getDocument> | null = null;

    searchSessionRef.current += 1;
    setLoading(true);
    setErrorMsg(null);
    setPageRenderError(null);
    setDoc(null);
    setNumPages(null);
    setOutlineItems([]);
    setSearching(false);
    setSearchProgress(null);
    setSearchCompleted(false);
    setSearchError(null);
    setSearchMatches([]);
    setActiveMatchIdx(-1);
    textCacheRef.current.clear();

    async function loadDocument() {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            "pdfjs-dist/build/pdf.worker.min.mjs",
            import.meta.url,
          ).toString();
        }

        const loadingTask = pdfjs.getDocument({
          url,
          withCredentials: true,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
        });
        activeTask = loadingTask;

        const pdf = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy().catch(() => undefined);
          return;
        }

        const total = Math.max(1, pdf.numPages);
        const safePage = clampPdfPage(initialPage, total);
        setNumPages(total);
        setCurrentPage(safePage);
        setPageInput(String(safePage));
        setDoc(pdf);
        setLoading(false);
        onPageChangeRef.current?.(safePage, total);

        // Load PDF outline/TOC asynchronously (best-effort)
        try {
          const rawOutline = (await pdf.getOutline()) as RawOutlineItem[] | null;
          if (!cancelled && Array.isArray(rawOutline) && rawOutline.length > 0) {
            const flattened: PdfOutlineNode[] = [];
            const walk = async (nodes: RawOutlineItem[], level: number) => {
              for (let i = 0; i < nodes.length; i += 1) {
                const node = nodes[i];
                if (!node) continue;
                let pageNumber: number | null = null;
                try {
                  const dest =
                    typeof node.dest === "string"
                      ? await pdf.getDestination(node.dest)
                      : Array.isArray(node.dest)
                        ? node.dest
                        : null;
                  if (Array.isArray(dest) && dest[0]) {
                    const idx = await pdf.getPageIndex(dest[0] as Parameters<PdfDocumentProxy["getPageIndex"]>[0]);
                    pageNumber = idx + 1;
                  }
                } catch {
                  // Some PDF outline entries have external or unsupported destinations
                }
                flattened.push({
                  id: `${level}-${flattened.length}`,
                  title: (node.title || "未命名章节").trim(),
                  pageNumber,
                  level,
                });
                if (Array.isArray(node.items) && node.items.length > 0 && level < 3) {
                  await walk(node.items, level + 1);
                }
              }
            };
            await walk(rawOutline, 0);
            if (!cancelled) {
              setOutlineItems(flattened);
            }
          }
        } catch {
          // Outline is optional
        }
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : "PDF 文件加载失败，请确认网络或文件权限后重试。";
        if (!isAbortLikeError(err)) {
          reportClientError({
            error: err,
            errorType: "PdfLoadError",
            message,
            metadata: {
              scope: "in-app-pdf-viewer",
              stage: "load-document",
            },
          });
        }
        setErrorMsg(message);
        setLoading(false);
      }
    }

    void loadDocument();

    return () => {
      cancelled = true;
      searchSessionRef.current += 1;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      if (activeTask) {
        void activeTask.destroy().catch(() => undefined);
      }
    };
  }, [url, reloadNonce, initialPage]);

  // Render current page onto canvas
  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    let cancelled = false;

    async function renderPage() {
      if (!doc || !canvasRef.current) return;
      setRenderingPage(true);
      setPageRenderError(null);
      try {
        renderTaskRef.current?.cancel();
        const safePage = clampPdfPage(currentPage, doc.numPages);
        const page = await doc.getPage(safePage);
        if (cancelled || !canvasRef.current) return;

        const baseScale = zoom / 100;
        const outputScale = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
        const viewport = page.getViewport({
          scale: baseScale * 1.25,
          rotation,
        });

        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
        const task = page.render({
          canvasContext: ctx,
          viewport,
          transform,
          canvas,
        }) as unknown as PdfRenderTask;
        renderTaskRef.current = task;
        await task.promise;
        if (!cancelled) {
          setRenderingPage(false);
        }
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : "";
        if (name === "RenderingCancelledException") return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : "当前 PDF 页面渲染失败，请点击重试。";
        if (!isAbortLikeError(err)) {
          reportClientError({
            error: err,
            errorType: "PdfRenderPageError",
            message,
            metadata: {
              scope: "in-app-pdf-viewer",
              stage: "render-page",
              pageNumber: currentPage,
              zoom,
              rotation,
            },
          });
        }
        setPageRenderError(message);
        setRenderingPage(false);
      }
    }

    void renderPage();
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [doc, currentPage, zoom, rotation, pageRenderNonce]);

  const goToPage = useCallback(
    (nextPage: number) => {
      if (numPages === null) return;
      const clamped = clampPdfPage(nextPage, numPages);
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      onPageChangeRef.current?.(clamped, numPages);
    },
    [numPages],
  );

  const handleFitWidth = useCallback(async () => {
    if (!doc || !stageRef.current) return;
    try {
      const page = await doc.getPage(clampPdfPage(currentPage, doc.numPages));
      const baseViewport = page.getViewport({ scale: 1.25, rotation });
      const availableWidth = Math.max(280, stageRef.current.clientWidth - 40);
      const nextZoom = clampPdfZoom((availableWidth / baseViewport.width) * 100);
      setZoom(nextZoom);
    } catch {
      setZoom(100);
    }
  }, [doc, currentPage, rotation]);

  const handlePageJumpSubmit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = Number.parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      goToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const handleCancelSearch = useCallback(() => {
    searchSessionRef.current += 1;
    setSearching(false);
    setSearchProgress(null);
    setSearchError(null);
  }, []);

  const handleSearchSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const query = searchQuery.trim().toLowerCase();
    // 发起新搜索时立即终止上一次未完成的扫描任务
    searchSessionRef.current += 1;
    const sessionId = searchSessionRef.current;

    if (!doc || !query) {
      setSearching(false);
      setSearchProgress(null);
      setSearchCompleted(false);
      setSearchError(null);
      setSearchMatches([]);
      setActiveMatchIdx(-1);
      return;
    }

    const totalPages = Math.max(1, doc.numPages);
    const pageOrder = buildPrioritizedPdfSearchOrder(currentPage, totalPages);
    setSearching(true);
    setSearchCompleted(false);
    setSearchError(null);
    setSearchMatches([]);
    setActiveMatchIdx(-1);
    setSearchProgress({ scanned: 0, total: totalPages });

    const matches: PdfSearchMatch[] = [];
    let selectedPageNumber: number | null = null;
    const CHUNK_SIZE = 4;

    const scanSinglePage = async (pageNum: number): Promise<PdfSearchMatch | null> => {
      let text = textCacheRef.current.get(pageNum);
      if (text === undefined) {
        const page = await doc.getPage(pageNum);
        const content = await page.getTextContent();
        text = content.items
          .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
          .join(" ");
        textCacheRef.current.set(pageNum, text);
      }
      const lower = text.toLowerCase();
      const hitIdx = lower.indexOf(query);
      if (hitIdx === -1) return null;
      const start = Math.max(0, hitIdx - 18);
      const end = Math.min(text.length, hitIdx + query.length + 28);
      return {
        pageNumber: pageNum,
        snippet: text.slice(start, end).trim(),
      };
    };

    try {
      for (let i = 0; i < pageOrder.length; i += 1) {
        if (searchSessionRef.current !== sessionId) return;
        const pageNum = pageOrder[i]!;
        const match = await scanSinglePage(pageNum);
        if (searchSessionRef.current !== sessionId) return;

        if (match) {
          matches.push(match);
          matches.sort((a, b) => a.pageNumber - b.pageNumber);
          if (selectedPageNumber === null) {
            selectedPageNumber = match.pageNumber;
            if (match.pageNumber !== currentPage) {
              goToPage(match.pageNumber);
            }
          }
          const nextIdx = matches.findIndex((m) => m.pageNumber === selectedPageNumber);
          setSearchMatches([...matches]);
          setActiveMatchIdx(nextIdx >= 0 ? nextIdx : 0);
        }

        const scanned = i + 1;
        // 优先页（第 1 步）或每完成一个分片立即刷新进度并让出主线程，避免界面卡顿
        if (i === 0 || scanned % CHUNK_SIZE === 0 || scanned === pageOrder.length) {
          setSearchProgress({ scanned, total: totalPages });
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
        }
      }

      if (searchSessionRef.current === sessionId) {
        setSearchCompleted(true);
      }
    } catch (err) {
      if (searchSessionRef.current !== sessionId) return;
      const message =
        err instanceof Error && err.message
          ? err.message
          : "PDF 全文检索失败，请重试";
      if (!isAbortLikeError(err)) {
        reportClientError({
          error: err,
          errorType: "PdfSearchError",
          message,
          metadata: {
            scope: "in-app-pdf-viewer",
            stage: "search",
          },
        });
      }
      setSearchError("全文检索失败，请重试");
    } finally {
      if (searchSessionRef.current === sessionId) {
        setSearching(false);
        setSearchProgress(null);
      }
    }
  };

  const jumpToSearchMatch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
    setActiveMatchIdx(nextIdx);
    const match = searchMatches[nextIdx];
    if (match) {
      goToPage(match.pageNumber);
    }
  };

  return (
    <div
      data-testid="in-app-pdf-viewer"
      className={`flex min-h-0 flex-col gap-2.5 ${className}`}
    >
      {/* 顶栏阅读工具条（位于宽工作区/主画布内） */}
      <div
        data-testid="in-app-pdf-toolbar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft px-3 py-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {!compact && outlineItems.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant={outlineOpen ? "secondary" : "outline"}
              data-testid="in-app-pdf-outline-toggle"
              onClick={() => setOutlineOpen((v) => !v)}
              className="h-8 gap-1 px-2 text-xs"
            >
              <ListTree className="size-3.5" />
              <span>目录</span>
            </Button>
          ) : null}

          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label="上一页"
            data-testid="in-app-pdf-prev-btn"
            disabled={loading || currentPage <= 1}
            onClick={() => goToPage(currentPage - 1)}
          >
            <ChevronLeft className="size-4" />
          </Button>

          <form onSubmit={handlePageJumpSubmit} className="flex items-center gap-1">
            <Input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              aria-label="跳转到指定页码"
              data-testid="in-app-pdf-page-input"
              className="h-8 w-14 text-center text-xs tabular-nums"
              disabled={loading}
            />
            <span
              data-testid="in-app-pdf-page-indicator"
              className="text-xs tabular-nums text-ink-muted"
            >
              / {formatPdfTotalPagesLabel(numPages)} 页
            </span>
          </form>

          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label="下一页"
            data-testid="in-app-pdf-next-btn"
            disabled={loading || numPages === null || currentPage >= numPages}
            onClick={() => goToPage(currentPage + 1)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label="缩小"
            data-testid="in-app-pdf-zoom-out-btn"
            disabled={loading || zoom <= 50}
            onClick={() => setZoom((z) => clampPdfZoom(z - 15))}
          >
            <ZoomOut className="size-3.5" />
          </Button>
          <span
            data-testid="in-app-pdf-zoom-value"
            className="min-w-11 text-center text-xs tabular-nums text-ink-muted"
          >
            {zoom}%
          </span>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label="放大"
            data-testid="in-app-pdf-zoom-in-btn"
            disabled={loading || zoom >= 250}
            onClick={() => setZoom((z) => clampPdfZoom(z + 15))}
          >
            <ZoomIn className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1 px-2 text-xs"
            data-testid="in-app-pdf-fit-width-btn"
            disabled={loading}
            onClick={() => void handleFitWidth()}
          >
            <Maximize2 className="size-3.5" />
            <span>适应宽度</span>
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label="顺时针旋转 90 度"
            data-testid="in-app-pdf-rotate-btn"
            disabled={loading}
            onClick={() => setRotation((r) => (r + 90) % 360)}
          >
            <RotateCw className="size-3.5" />
          </Button>

          {!compact ? (
            <form
              onSubmit={(e) => void handleSearchSubmit(e)}
              className="flex items-center gap-1"
            >
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="查找文档文字..."
                aria-label="搜索 PDF 正文"
                data-testid="in-app-pdf-search-input"
                className="h-8 w-36 text-xs sm:w-44"
                disabled={loading}
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="h-8 gap-1 px-2 text-xs"
                disabled={loading || !searchQuery.trim()}
                data-testid="in-app-pdf-search-btn"
              >
                {searching ? (
                  <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Search className="size-3.5" />
                )}
                <span>查找</span>
              </Button>
              {searching && searchProgress ? (
                <div className="flex items-center gap-1" data-testid="in-app-pdf-search-progress">
                  <Badge variant="outline" className="text-xs tabular-nums text-ink-muted">
                    搜索中 {searchProgress.scanned}/{searchProgress.total}
                  </Badge>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label="取消搜索"
                    data-testid="in-app-pdf-search-cancel-btn"
                    onClick={handleCancelSearch}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              ) : null}
              {searchMatches.length > 0 ? (
                <div className="flex items-center gap-1">
                  <Badge variant="secondary" className="text-xs tabular-nums">
                    {activeMatchIdx + 1}/{searchMatches.length}
                  </Badge>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label="上一处匹配"
                    onClick={() => jumpToSearchMatch(-1)}
                  >
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label="下一处匹配"
                    onClick={() => jumpToSearchMatch(1)}
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              ) : searchError && !searching ? (
                <span
                  role="alert"
                  className="text-xs text-red"
                  data-testid="in-app-pdf-search-error"
                >
                  {searchError}
                </span>
              ) : searchCompleted && !searching && searchQuery.trim() ? (
                <span className="text-xs text-ink-muted" data-testid="in-app-pdf-search-empty">
                  未找到匹配
                </span>
              ) : null}
            </form>
          ) : null}

          <Button type="button" size="sm" variant="outline" className="h-8 gap-1 px-2 text-xs" asChild>
            <a
              href={resolvedDownloadUrl}
              download={resolvedFilename}
              data-testid="in-app-pdf-download-btn"
            >
              <Download className="size-3.5" />
              <span>下载原文件</span>
            </a>
          </Button>
        </div>
      </div>

      {/* 主画布区（可选左侧目录大纲 + 中央 .pdf-page-surface 纸面渲染画布） */}
      <div className="flex min-h-0 flex-1 gap-3">
        {!compact && outlineOpen && outlineItems.length > 0 ? (
          <div
            data-testid="in-app-pdf-outline-panel"
            className="max-h-[65vh] w-56 shrink-0 overflow-y-auto rounded-sm border border-line-soft bg-paper p-2.5"
          >
            <p className="mb-2 font-hand text-xs font-bold text-ink-muted">文档目录大纲</p>
            <div className="space-y-1">
              {outlineItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={!item.pageNumber}
                  onClick={() => {
                    if (item.pageNumber) goToPage(item.pageNumber);
                  }}
                  style={{ paddingLeft: `${8 + item.level * 12}px` }}
                  className={`flex w-full items-center justify-between gap-2 rounded-sm py-1.5 pr-2 text-left text-xs transition hover:bg-paper-shade ${
                    item.pageNumber === currentPage
                      ? "bg-paper-shade font-bold text-ink"
                      : "text-ink-soft"
                  }`}
                >
                  <span className="truncate">{item.title}</span>
                  {item.pageNumber ? (
                    <span className="shrink-0 font-mono text-xs text-ink-muted">
                      P{item.pageNumber}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div
          ref={stageRef}
          className={`relative flex min-w-0 flex-1 items-start justify-center overflow-auto rounded-sm border border-line-soft bg-paper-shade/45 p-4 ${
            compact ? "max-h-[520px] min-h-[300px]" : "max-h-[68vh] min-h-[400px]"
          }`}
        >
          {loading ? (
            <div
              data-testid="in-app-pdf-loading"
              className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-ink-muted"
            >
              <Loader2 className="size-6 animate-spin text-ink-you motion-reduce:animate-none" />
              <span>正在站内加载 PDF 文档...</span>
            </div>
          ) : errorMsg ? (
            <div
              data-testid="in-app-pdf-error"
              className="flex max-w-md flex-col items-center justify-center gap-3 py-12 text-center"
            >
              <AlertCircle className="size-8 text-red" />
              <p className="font-hand text-base font-bold text-ink">PDF 站内渲染失败</p>
              <p className="text-xs leading-relaxed text-ink-muted">{errorMsg}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="in-app-pdf-retry-btn"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  <RotateCcw className="size-3.5" />
                  <span>重试加载</span>
                </Button>
                <Button type="button" size="sm" variant="default" asChild>
                  <a
                    href={resolvedDownloadUrl}
                    download={resolvedFilename}
                    data-testid="in-app-pdf-error-download-btn"
                  >
                    <Download className="size-3.5" />
                    <span>下载原文件</span>
                  </a>
                </Button>
              </div>
            </div>
          ) : (
            <div className="relative inline-block">
              <canvas
                ref={canvasRef}
                data-testid="in-app-pdf-canvas"
                className="pdf-page-surface block rounded-sm border border-line-soft shadow-sm"
              />
              {renderingPage ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-paper/45">
                  <Loader2 className="size-5 animate-spin text-ink-you motion-reduce:animate-none" />
                </div>
              ) : pageRenderError ? (
                <div
                  role="alert"
                  data-testid="in-app-pdf-page-render-error"
                  className="absolute inset-0 flex min-h-[220px] flex-col items-center justify-center gap-2.5 rounded-sm border border-line-soft bg-paper/95 p-6 text-center"
                >
                  <AlertCircle className="size-7 text-red" />
                  <p className="font-hand text-sm font-bold text-ink">第 {currentPage} 页渲染失败</p>
                  <p className="max-w-xs text-xs leading-relaxed text-ink-muted">{pageRenderError}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="in-app-pdf-page-retry-btn"
                    onClick={() => setPageRenderNonce((n) => n + 1)}
                  >
                    <RotateCcw className="size-3.5" />
                    <span>重试渲染本页</span>
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
