import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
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
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { isAbortLikeError } from "@/lib/abort";
import { reportClientError } from "@/lib/errorReporter";
import {
  buildPrioritizedPdfSearchOrder,
  clampPdfPage,
  clampPdfZoom,
  computePdfAnnotationHighlightRects,
  computePdfTextHighlightRects,
  computePdfTextLayerSpans,
  findAllPdfPageMatches,
  formatPdfTotalPagesLabel,
  type PdfAnnotationHighlightInput,
  type PdfAnnotationHighlightRect,
  type PdfHighlightRect,
  type PdfPaperTint,
  type PdfPositionedTextItem,
  type PdfSearchMatchItem,
  type PdfTextLayerSpan,
} from "./document-preview-utils";

interface PdfOutlineNode {
  id: string;
  title: string;
  pageNumber: number | null;
  level: number;
}

export interface PdfTextSelectionPayload {
  text: string;
  clientRect: {
    top: number;
    left: number;
    width: number;
    height: number;
  } | null;
}

const PDF_ANNOTATION_HIGHLIGHT_CLASS_MAP: Record<
  PdfAnnotationHighlightRect["color"],
  string
> = {
  yellow: "bg-amber-300/40 border-b border-amber-500/75 dark:bg-amber-400/28 dark:border-amber-400/80",
  green: "bg-emerald-300/40 border-b border-emerald-500/75 dark:bg-emerald-400/28 dark:border-emerald-400/80",
  blue: "bg-sky-300/40 border-b border-sky-500/75 dark:bg-sky-400/28 dark:border-sky-400/80",
  pink: "bg-rose-300/40 border-b border-rose-500/75 dark:bg-rose-400/28 dark:border-rose-400/80",
};

export interface InAppPdfViewerProps {
  url: string;
  downloadUrl?: string;
  filename?: string;
  initialPage?: number;
  /** 受控页码（用于嵌入式主画布无重复工具栏模式） */
  page?: number;
  /** 受控缩放百分比（50–250，用于嵌入式主画布模式） */
  zoom?: number;
  /** 嵌入式模式：隐藏内置重复工具栏与弹窗高度限制 */
  embedded?: boolean;
  /** 纸面护眼滤镜档位 */
  paperTint?: PdfPaperTint;
  /** 是否在 canvas 上方叠加透明可选中文本层 */
  enableTextLayer?: boolean;
  /** 当前页批注高亮摘录 */
  annotationHighlights?: ReadonlyArray<PdfAnnotationHighlightInput>;
  /** 当前聚焦批注 ID */
  focusedAnnotationId?: string | null;
  /** 点击批注高亮矩形时的回调 */
  onAnnotationHighlightClick?: (annotationId: string) => void;
  /** 文本层划词完成回调 */
  onTextSelect?: (payload: PdfTextSelectionPayload) => void;
  /** 暴露当前页 canvas 截图（imageDataUrl）捕获句柄供 OCR 使用 */
  captureCanvasRef?: RefObject<(() => string | null) | null>;
  /** 文档加载失败通知 */
  onLoadError?: (message: string) => void;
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
  page: controlledPage,
  zoom: controlledZoom,
  embedded = false,
  paperTint,
  enableTextLayer = false,
  annotationHighlights,
  focusedAnnotationId = null,
  onAnnotationHighlightClick,
  onTextSelect,
  captureCanvasRef,
  onLoadError,
  compact = false,
  onPageChange,
  className = "",
}: InAppPdfViewerProps) {
  const effectiveInitialPage =
    typeof controlledPage === "number" && Number.isFinite(controlledPage)
      ? controlledPage
      : initialPage;
  const [doc, setDoc] = useState<PdfDocumentProxy | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [numPages, setNumPages] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(() =>
    Math.max(1, Math.floor(effectiveInitialPage || 1)),
  );
  const [pageInput, setPageInput] = useState(() =>
    String(Math.max(1, Math.floor(effectiveInitialPage || 1))),
  );
  const [zoom, setZoom] = useState(() =>
    typeof controlledZoom === "number" && Number.isFinite(controlledZoom)
      ? clampPdfZoom(controlledZoom)
      : 100,
  );
  const [rotation, setRotation] = useState(0);
  const [renderingPage, setRenderingPage] = useState(false);
  const [pageRenderError, setPageRenderError] = useState<string | null>(null);
  const [pageRenderNonce, setPageRenderNonce] = useState(0);

  const [outlineItems, setOutlineItems] = useState<PdfOutlineNode[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [committedSearchQuery, setCommittedSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ scanned: number; total: number } | null>(null);
  const [searchCompleted, setSearchCompleted] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatchItem[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(-1);
  const [searchSummaryOpen, setSearchSummaryOpen] = useState(true);
  const [highlightRects, setHighlightRects] = useState<PdfHighlightRect[]>([]);
  const [textLayerSpans, setTextLayerSpans] = useState<PdfTextLayerSpan[]>([]);
  const [annotationHighlightRects, setAnnotationHighlightRects] = useState<
    PdfAnnotationHighlightRect[]
  >([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<PdfRenderTask | null>(null);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const textItemsCacheRef = useRef<Map<number, PdfPositionedTextItem[]>>(new Map());
  const searchSessionRef = useRef(0);
  const initialPageRef = useRef(effectiveInitialPage);
  initialPageRef.current = effectiveInitialPage;
  const numPagesRef = useRef<number | null>(numPages);
  numPagesRef.current = numPages;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;

  const resolvedDownloadUrl = downloadUrl || url;
  const resolvedFilename = filename || "document.pdf";

  // Sync controlled page or initialPage without tearing down the loaded PDFDocumentProxy or text caches
  useEffect(() => {
    const raw = Math.max(1, Math.floor(effectiveInitialPage || 1));
    const next = numPagesRef.current !== null ? clampPdfPage(raw, numPagesRef.current) : raw;
    setCurrentPage(next);
    setPageInput(String(next));
  }, [url, effectiveInitialPage]);

  // Sync controlled zoom when provided by host toolbar
  useEffect(() => {
    if (typeof controlledZoom === "number" && Number.isFinite(controlledZoom)) {
      setZoom(clampPdfZoom(controlledZoom));
    }
  }, [controlledZoom]);

  // Expose canvas imageDataUrl capture handle for authorized OCR workflows
  useEffect(() => {
    if (!captureCanvasRef) return;
    captureCanvasRef.current = () => {
      const canvas = canvasRef.current;
      if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null;
      try {
        return canvas.toDataURL("image/jpeg", 0.9);
      } catch {
        try {
          return canvas.toDataURL("image/png");
        } catch {
          return null;
        }
      }
    };
    return () => {
      captureCanvasRef.current = null;
    };
  }, [captureCanvasRef]);

  // Load PDF document lazily via pdfjs-dist (decoupled from external initialPage changes)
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
    setCommittedSearchQuery("");
    setSearching(false);
    setSearchProgress(null);
    setSearchCompleted(false);
    setSearchError(null);
    setSearchMatches([]);
    setActiveMatchIdx(-1);
    setHighlightRects([]);
    textCacheRef.current.clear();
    textItemsCacheRef.current.clear();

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
        const safePage = clampPdfPage(initialPageRef.current, total);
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
        onLoadErrorRef.current?.(message);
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
  }, [url, reloadNonce]);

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
        if (!ctx) {
          setPageRenderError("浏览器画布上下文初始化失败，请重试或下载原文件查看。");
          setRenderingPage(false);
          return;
        }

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

  // Compute lightweight keyword highlight rectangles on the current page
  useEffect(() => {
    const query = committedSearchQuery.trim();
    if (!doc || !query || pageRenderError) {
      setHighlightRects([]);
      return;
    }
    const hasMatchOnCurrentPage = searchMatches.some((m) => m.pageNumber === currentPage);
    if (!hasMatchOnCurrentPage) {
      setHighlightRects([]);
      return;
    }

    let cancelled = false;
    async function computeHighlights() {
      if (!doc) return;
      try {
        const safePage = clampPdfPage(currentPage, doc.numPages);
        const page = await doc.getPage(safePage);
        if (cancelled) return;
        let items = textItemsCacheRef.current.get(safePage);
        if (!items) {
          const content = await page.getTextContent();
          if (cancelled) return;
          const extracted: PdfPositionedTextItem[] = [];
          for (const item of content.items) {
            if (
              "str" in item &&
              typeof item.str === "string" &&
              "transform" in item &&
              Array.isArray(item.transform)
            ) {
              extracted.push({
                str: item.str,
                transform: item.transform as number[],
                width: typeof item.width === "number" ? item.width : 0,
                height: typeof item.height === "number" ? item.height : undefined,
              });
            }
          }
          items = extracted;
          textItemsCacheRef.current.set(safePage, items);
        }

        const baseScale = zoom / 100;
        const viewport = page.getViewport({
          scale: baseScale * 1.25,
          rotation,
        });
        const rects = computePdfTextHighlightRects({
          items,
          query,
          viewportTransform: viewport.transform,
          viewportScale: viewport.scale,
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
        });
        if (!cancelled) {
          setHighlightRects(rects);
        }
      } catch {
        if (!cancelled) {
          setHighlightRects([]);
        }
      }
    }

    void computeHighlights();
    return () => {
      cancelled = true;
    };
  }, [doc, currentPage, zoom, rotation, committedSearchQuery, searchMatches, pageRenderError]);

  // Compute transparent selectable text layer spans & annotation highlight rectangles for current page
  useEffect(() => {
    const hasAnnotations = Boolean(annotationHighlights && annotationHighlights.length > 0);
    if (!doc || pageRenderError || (!enableTextLayer && !hasAnnotations)) {
      setTextLayerSpans([]);
      setAnnotationHighlightRects([]);
      return;
    }

    let cancelled = false;
    async function computeInteractiveLayers() {
      if (!doc) return;
      try {
        const safePage = clampPdfPage(currentPage, doc.numPages);
        const page = await doc.getPage(safePage);
        if (cancelled) return;

        let items = textItemsCacheRef.current.get(safePage);
        if (!items) {
          const content = await page.getTextContent();
          if (cancelled) return;
          const extracted: PdfPositionedTextItem[] = [];
          for (const item of content.items) {
            if (
              "str" in item &&
              typeof item.str === "string" &&
              "transform" in item &&
              Array.isArray(item.transform)
            ) {
              extracted.push({
                str: item.str,
                transform: item.transform as number[],
                width: typeof item.width === "number" ? item.width : 0,
                height: typeof item.height === "number" ? item.height : undefined,
              });
            }
          }
          items = extracted;
          textItemsCacheRef.current.set(safePage, items);
        }

        const baseScale = zoom / 100;
        const viewport = page.getViewport({
          scale: baseScale * 1.25,
          rotation,
        });

        const nextSpans = enableTextLayer
          ? computePdfTextLayerSpans({
              items,
              viewportTransform: viewport.transform,
              viewportScale: viewport.scale,
              viewportWidth: viewport.width,
              viewportHeight: viewport.height,
            })
          : [];

        const nextAnnRects = hasAnnotations
          ? computePdfAnnotationHighlightRects({
              items,
              annotations: annotationHighlights!,
              viewportTransform: viewport.transform,
              viewportScale: viewport.scale,
              viewportWidth: viewport.width,
              viewportHeight: viewport.height,
            })
          : [];

        if (!cancelled) {
          setTextLayerSpans(nextSpans);
          setAnnotationHighlightRects(nextAnnRects);
        }
      } catch {
        if (!cancelled) {
          setTextLayerSpans([]);
          setAnnotationHighlightRects([]);
        }
      }
    }

    void computeInteractiveLayers();
    return () => {
      cancelled = true;
    };
  }, [doc, currentPage, zoom, rotation, enableTextLayer, annotationHighlights, pageRenderError]);

  const handleTextLayerSelectionCapture = useCallback(() => {
    if (!onTextSelect || typeof window === "undefined") return;
    const selection = window.getSelection?.();
    const selectedText = selection?.toString().trim() ?? "";
    if (!selectedText) {
      onTextSelect({ text: "", clientRect: null });
      return;
    }
    let clientRect: PdfTextSelectionPayload["clientRect"] = null;
    try {
      const range =
        selection && typeof selection.rangeCount === "number" && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      if (range && typeof range.getBoundingClientRect === "function") {
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          clientRect = {
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          };
        }
      }
    } catch {
      clientRect = null;
    }
    onTextSelect({ text: selectedText, clientRect });
  }, [onTextSelect]);

  const handleTextLayerClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!onAnnotationHighlightClick || annotationHighlightRects.length === 0) return;
      if (typeof window !== "undefined") {
        const sel = window.getSelection?.()?.toString().trim() ?? "";
        if (sel) return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = annotationHighlightRects.find(
        (item) =>
          x >= item.left &&
          x <= item.left + item.width &&
          y >= item.top &&
          y <= item.top + item.height,
      );
      if (hit) {
        onAnnotationHighlightClick(hit.annotationId);
      }
    },
    [annotationHighlightRects, onAnnotationHighlightClick],
  );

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
    const trimmedQuery = searchQuery.trim();
    const query = trimmedQuery.toLowerCase();
    // 发起新搜索时立即终止上一次未完成的扫描任务
    searchSessionRef.current += 1;
    const sessionId = searchSessionRef.current;

    if (!doc || !query) {
      setCommittedSearchQuery("");
      setSearching(false);
      setSearchProgress(null);
      setSearchCompleted(false);
      setSearchError(null);
      setSearchMatches([]);
      setActiveMatchIdx(-1);
      setHighlightRects([]);
      return;
    }

    const totalPages = Math.max(1, doc.numPages);
    const pageOrder = buildPrioritizedPdfSearchOrder(currentPage, totalPages);
    setCommittedSearchQuery(trimmedQuery);
    setSearchSummaryOpen(true);
    setSearching(true);
    setSearchCompleted(false);
    setSearchError(null);
    setSearchMatches([]);
    setActiveMatchIdx(-1);
    setHighlightRects([]);
    setSearchProgress({ scanned: 0, total: totalPages });

    const matches: PdfSearchMatchItem[] = [];
    let selectedMatchId: string | null = null;
    const CHUNK_SIZE = 4;

    const scanSinglePage = async (pageNum: number): Promise<PdfSearchMatchItem[]> => {
      let text = textCacheRef.current.get(pageNum);
      if (text === undefined) {
        const page = await doc.getPage(pageNum);
        const content = await page.getTextContent();
        const positionedItems: PdfPositionedTextItem[] = [];
        const parts: string[] = [];
        for (const item of content.items) {
          if ("str" in item && typeof item.str === "string") {
            parts.push(item.str);
            if ("transform" in item && Array.isArray(item.transform)) {
              positionedItems.push({
                str: item.str,
                transform: item.transform,
                width: typeof item.width === "number" ? item.width : 0,
                height: typeof item.height === "number" ? item.height : undefined,
              });
            }
          }
        }
        text = parts.join(" ");
        textCacheRef.current.set(pageNum, text);
        textItemsCacheRef.current.set(pageNum, positionedItems);
      }
      return findAllPdfPageMatches(pageNum, text, trimmedQuery);
    };

    try {
      for (let i = 0; i < pageOrder.length; i += 1) {
        if (searchSessionRef.current !== sessionId) return;
        const pageNum = pageOrder[i]!;
        const pageMatches = await scanSinglePage(pageNum);
        if (searchSessionRef.current !== sessionId) return;

        if (pageMatches.length > 0) {
          matches.push(...pageMatches);
          matches.sort(
            (a, b) => a.pageNumber - b.pageNumber || a.matchIndexInPage - b.matchIndexInPage,
          );
          if (selectedMatchId === null) {
            const firstHit = pageMatches[0]!;
            selectedMatchId = firstHit.id;
            if (firstHit.pageNumber !== currentPage) {
              goToPage(firstHit.pageNumber);
            }
          }
          const nextIdx = matches.findIndex((m) => m.id === selectedMatchId);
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

  const selectSearchMatchAt = (index: number) => {
    if (index < 0 || index >= searchMatches.length) return;
    setActiveMatchIdx(index);
    const match = searchMatches[index];
    if (match) {
      goToPage(match.pageNumber);
    }
  };

  const jumpToSearchMatch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
    selectSearchMatchAt(nextIdx);
  };

  const activeMatch = activeMatchIdx >= 0 ? searchMatches[activeMatchIdx] : undefined;
  const activeMatchIndexInCurrentPage =
    activeMatch && activeMatch.pageNumber === currentPage ? activeMatch.matchIndexInPage : -1;

  return (
    <div
      data-testid="in-app-pdf-viewer"
      className={`flex min-h-0 flex-col gap-2.5 ${className}`}
    >
      {/* 顶栏阅读工具条（位于宽工作区/主画布内；embedded 模式下交由宿主工具栏统一控制） */}
      {!embedded ? (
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
      ) : null}

      {/* 宽工作区工具栏下方可收起全文检索命中摘要条 */}
      {!embedded && !compact && searchMatches.length > 0 ? (
        <div
          data-testid="in-app-pdf-search-summary-bar"
          className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft px-3 py-1.5"
        >
          {searchSummaryOpen ? (
            <ScrollCueContainer
              direction="horizontal"
              data-testid="in-app-pdf-search-summary-list"
              className="min-w-0 flex-1"
              viewportClassName="flex items-center gap-2 py-0.5"
            >
              {searchMatches.map((match, idx) => {
                const isSelected = idx === activeMatchIdx;
                return (
                  <button
                    key={match.id}
                    type="button"
                    data-testid={`in-app-pdf-search-match-${idx}`}
                    onClick={() => selectSearchMatchAt(idx)}
                    className={`flex shrink-0 items-center gap-1 rounded-sm border px-2.5 py-1 text-left text-xs transition ${
                      isSelected
                        ? "border-ink-you bg-paper-shade font-medium text-ink shadow-xs"
                        : "border-line-soft bg-paper text-ink-soft hover:bg-paper-shade/60"
                    }`}
                  >
                    <span className="shrink-0 font-semibold text-ink-you">第 {match.pageNumber} 页：</span>
                    <span className="max-w-[220px] truncate">
                      {match.snippetBefore}
                      <mark className="rounded-xs bg-[#fde047]/65 px-0.5 font-semibold text-ink">
                        {match.snippetMatch}
                      </mark>
                      {match.snippetAfter}
                    </span>
                  </button>
                );
              })}
            </ScrollCueContainer>
          ) : (
            <span className="truncate text-xs text-ink-muted">
              共找到 {searchMatches.length} 处「{committedSearchQuery}」命中（当前第{" "}
              {Math.max(1, activeMatchIdx + 1)} 处）
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="in-app-pdf-search-summary-toggle"
            className="h-7 shrink-0 gap-1 px-2 text-xs text-ink-muted"
            onClick={() => setSearchSummaryOpen((v) => !v)}
          >
            <span>{searchSummaryOpen ? "收起" : `展开摘要 (${searchMatches.length})`}</span>
            {searchSummaryOpen ? (
              <ChevronUp className="size-3.5" />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </Button>
        </div>
      ) : null}

      {/* 主画布区（桌面端左侧并排目录 / 移动端覆盖式浮层目录 + 中央 .pdf-page-surface 纸面渲染画布） */}
      <div className="relative flex min-h-0 flex-1 gap-3">
        {!compact && outlineOpen && outlineItems.length > 0 ? (
          <>
            <div
              aria-hidden="true"
              data-testid="in-app-pdf-outline-backdrop"
              onClick={() => setOutlineOpen(false)}
              className="absolute inset-0 z-20 rounded-sm bg-ink/25 md:hidden"
            />
            <div
              data-testid="in-app-pdf-outline-panel"
              className="absolute inset-y-0 left-0 z-30 flex max-h-full w-[min(16rem,85%)] flex-col overflow-hidden rounded-sm border border-line-soft bg-paper p-2.5 shadow-lg md:static md:z-auto md:max-h-[65vh] md:w-56 md:shrink-0 md:shadow-none"
            >
              <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                <p className="font-hand text-xs font-bold text-ink-muted">文档目录大纲</p>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="关闭目录"
                  data-testid="in-app-pdf-outline-close-btn"
                  className="size-6 md:hidden"
                  onClick={() => setOutlineOpen(false)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              <ScrollCueContainer
                direction="vertical"
                showScrollButtons={false}
                className="min-h-0 flex-1"
                viewportClassName="space-y-1"
              >
                {outlineItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!item.pageNumber}
                    onClick={() => {
                      if (item.pageNumber) {
                        goToPage(item.pageNumber);
                        if (
                          typeof window !== "undefined" &&
                          window.matchMedia("(max-width: 767px)").matches
                        ) {
                          setOutlineOpen(false);
                        }
                      }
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
              </ScrollCueContainer>
            </div>
          </>
        ) : null}

        <div
          ref={stageRef}
          className={`relative flex min-w-0 flex-1 items-start justify-center overflow-auto ${
            embedded
              ? "min-h-[34rem] p-2 sm:p-4"
              : `rounded-sm border border-line-soft bg-paper-shade/45 p-4 ${
                  compact ? "max-h-[520px] min-h-[300px]" : "max-h-[68vh] min-h-[400px]"
                }`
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
            <div className={`relative inline-block ${pageRenderError ? "min-h-[240px] min-w-[300px]" : ""}`}>
              <canvas
                ref={canvasRef}
                data-testid="in-app-pdf-canvas"
                data-paper-tint={paperTint}
                className="pdf-page-surface block rounded-sm border border-line-soft shadow-sm"
              />
              {!renderingPage && !pageRenderError && annotationHighlightRects.length > 0 ? (
                <div
                  aria-hidden="true"
                  data-testid="in-app-pdf-annotation-highlight-layer"
                  className="pointer-events-none absolute inset-0 z-[1] overflow-hidden rounded-sm"
                >
                  {annotationHighlightRects.map((rect) => {
                    const isFocused = focusedAnnotationId === rect.annotationId;
                    return (
                      <span
                        key={rect.key}
                        data-testid={`in-app-pdf-annotation-highlight-${rect.annotationId}`}
                        data-highlight-color={rect.color}
                        className={`absolute rounded-[2px] transition-shadow ${
                          PDF_ANNOTATION_HIGHLIGHT_CLASS_MAP[rect.color]
                        } ${isFocused ? "ring-2 ring-marker ring-offset-1" : ""}`}
                        style={{
                          left: `${rect.left}px`,
                          top: `${rect.top}px`,
                          width: `${rect.width}px`,
                          height: `${rect.height}px`,
                        }}
                      />
                    );
                  })}
                </div>
              ) : null}
              {!renderingPage && !pageRenderError && highlightRects.length > 0 ? (
                <div
                  aria-hidden="true"
                  data-testid="in-app-pdf-highlight-layer"
                  className="pointer-events-none absolute inset-0 z-[1] overflow-hidden rounded-sm"
                >
                  {highlightRects.map((rect) => {
                    const isActiveRect = rect.matchIndexInPage === activeMatchIndexInCurrentPage;
                    return (
                      <span
                        key={rect.key}
                        data-testid={
                          isActiveRect ? "in-app-pdf-highlight-active" : "in-app-pdf-highlight-item"
                        }
                        className={
                          isActiveRect
                            ? "absolute rounded-[2px] bg-[#facc15]/70 ring-1 ring-amber-600/70"
                            : "absolute rounded-[2px] bg-[#fde047]/55"
                        }
                        style={{
                          left: `${rect.left}px`,
                          top: `${rect.top}px`,
                          width: `${rect.width}px`,
                          height: `${rect.height}px`,
                        }}
                      />
                    );
                  })}
                </div>
              ) : null}
              {!renderingPage && !pageRenderError && enableTextLayer && textLayerSpans.length > 0 ? (
                <div
                  data-testid="in-app-pdf-text-layer"
                  onMouseUp={handleTextLayerSelectionCapture}
                  onTouchEnd={handleTextLayerSelectionCapture}
                  onClick={handleTextLayerClick}
                  className="in-app-pdf-text-layer absolute inset-0 z-[2] overflow-hidden rounded-sm"
                >
                  {textLayerSpans.map((span) => (
                    <span
                      key={span.key}
                      style={{
                        position: "absolute",
                        left: `${span.left}px`,
                        top: `${span.top}px`,
                        minWidth: `${span.width}px`,
                        height: `${span.height}px`,
                        fontSize: `${span.fontSize}px`,
                        transform: span.angleDeg ? `rotate(${span.angleDeg}deg)` : undefined,
                      }}
                    >
                      {span.str}
                    </span>
                  ))}
                </div>
              ) : null}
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
                  <div className="flex flex-wrap items-center justify-center gap-2">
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
                    <Button type="button" size="sm" variant="default" asChild>
                      <a
                        href={resolvedDownloadUrl}
                        download={resolvedFilename}
                        data-testid="in-app-pdf-page-error-download-btn"
                      >
                        <Download className="size-3.5" />
                        <span>下载原文件</span>
                      </a>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
