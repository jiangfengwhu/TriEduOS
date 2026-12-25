import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import {
  AlertTriangle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  Highlighter,
  Loader2,
  MessageSquarePlus,
  ScanEye,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import type {
  AnnotationColor,
  DocumentAnnotationRect,
  DocumentAnnotationRectBox,
  TextbookAnnotationItem,
  TextbookDocumentDetailResponse,
} from "../../../shared/types";
import { useOptionalGlobalAgentActions } from "../../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { safeScrollIntoView } from "../../lib/motion";
import {
  buildStorageDownloadUrl,
  createDocumentAnnotationApi,
  deleteDocumentAnnotationApi,
  fetchDocumentDetailApi,
  submitDocumentOcrPageApi,
} from "../../lib/api";
import { renderPdfPageToImageDataUrl } from "../../lib/client-doc-parser";

// Configure self-hosted PDF.js worker (bundled by Vite as a separate worker chunk)
if (!pdfjs.GlobalWorkerOptions.workerSrc) {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
}

const PDF_OPTIONS = {
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  withCredentials: true,
};

const COLOR_STYLES: Record<
  AnnotationColor,
  { bg: string; border: string; overlay: string; dot: string; labelZh: string; labelEn: string }
> = {
  yellow: {
    bg: "bg-amber-100",
    border: "border-amber-300",
    overlay: "rgba(250, 204, 21, 0.36)",
    dot: "bg-amber-400",
    labelZh: "重点黄",
    labelEn: "Yellow",
  },
  green: {
    bg: "bg-emerald-100",
    border: "border-emerald-300",
    overlay: "rgba(52, 211, 153, 0.34)",
    dot: "bg-emerald-400",
    labelZh: "掌握绿",
    labelEn: "Green",
  },
  blue: {
    bg: "bg-sky-100",
    border: "border-sky-300",
    overlay: "rgba(56, 189, 248, 0.34)",
    dot: "bg-sky-400",
    labelZh: "思路蓝",
    labelEn: "Blue",
  },
  pink: {
    bg: "bg-rose-100",
    border: "border-rose-300",
    overlay: "rgba(251, 113, 133, 0.34)",
    dot: "bg-rose-400",
    labelZh: "疑问粉",
    labelEn: "Pink",
  },
};

interface PendingTextSelection {
  text: string;
  rect: DocumentAnnotationRect;
  toolbarTopPct: number;
  toolbarLeftPct: number;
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

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, Number(val.toFixed(5))));
}

export interface PdfAnnotatorViewerProps {
  documentId: string;
  currentUserId?: string;
  canRunOcr?: boolean;
  locale?: "zh-CN" | "en";
  onClose: () => void;
  onUpdated?: () => void;
}

export default function PdfAnnotatorViewer({
  documentId,
  currentUserId,
  canRunOcr = false,
  locale = "zh-CN",
  onClose,
  onUpdated,
}: PdfAnnotatorViewerProps) {
  const isEn = locale === "en";
  const agent = useOptionalGlobalAgentActions();

  const [detail, setDetail] = useState<TextbookDocumentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [numPages, setNumPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1.1);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  // Selection & highlight state
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingTextSelection | null>(null);
  const [formRect, setFormRect] = useState<DocumentAnnotationRect | null>(null);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);

  // Annotation sidebar filters
  const [pageScope, setPageScope] = useState<"page" | "all">("page");
  const [authorScope, setAuthorScope] = useState<"all" | "mine">("all");

  // Annotation form
  const [highlightText, setHighlightText] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [color, setColor] = useState<AnnotationColor>("yellow");
  const [savingNote, setSavingNote] = useState(false);

  // OCR state
  const [runningOcr, setRunningOcr] = useState(false);
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchDocumentDetailApi(documentId);
      setDetail(res);
      setNumPages(Math.max(1, res.document.pageCount || res.chunks.length || 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to load document" : "加载文档失败");
    } finally {
      setLoading(false);
    }
  }, [documentId, isEn]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  // Clear pending selection when changing page or scale
  useEffect(() => {
    setPendingSelection(null);
  }, [pageNumber, scale]);

  const isPdf = useMemo(() => {
    if (!detail) return false;
    return (
      detail.document.mimeType === "application/pdf" ||
      detail.document.filename.toLowerCase().endsWith(".pdf")
    );
  }, [detail]);

  const pdfFileUrl = useMemo(() => {
    if (!detail) return "";
    return buildStorageDownloadUrl(detail.document.r2Key, "inline");
  }, [detail]);

  const pageAnnotations = useMemo(() => {
    if (!detail) return [];
    return detail.annotations.filter((a) => a.pageNumber === pageNumber);
  }, [detail, pageNumber]);

  const visibleSidebarAnnotations = useMemo(() => {
    if (!detail) return [];
    return detail.annotations.filter((a) => {
      if (pageScope === "page" && a.pageNumber !== pageNumber) return false;
      if (authorScope === "mine" && currentUserId && a.userId !== currentUserId) return false;
      return true;
    });
  }, [authorScope, currentUserId, detail, pageNumber, pageScope]);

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
    const docTitle = detail.document.filename;
    const excerpt =
      pendingSelection?.text?.slice(0, 180) ||
      (currentChunk?.content ? currentChunk.content.trim().slice(0, 160) : "");
    return {
      entities: [
        {
          type: "document" as const,
          id: detail.document.id,
          label: docTitle,
          sublabel: isEn ? `Page ${pageNumber}/${numPages}` : `第 ${pageNumber}/${numPages} 页`,
          metadata: {
            pageNumber,
            numPages,
            annotationCount: pageAnnotations.length,
            selectedText: pendingSelection?.text ?? undefined,
          },
        },
      ],
      summary: `PDF 阅读：《${docTitle}》第 ${pageNumber}/${numPages} 页（本页批注 ${pageAnnotations.length} 条）${excerpt ? `｜摘录：${excerpt}` : ""}`,
    };
  }, [
    currentChunk?.content,
    detail,
    isEn,
    numPages,
    pageAnnotations.length,
    pageNumber,
    pendingSelection?.text,
  ]);

  useAgentContextBridge("pdf-annotator", pdfBridgeLayer);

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

    const pageBox = container.getBoundingClientRect();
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
    setPendingSelection({
      text: text.slice(0, 600),
      rect,
      toolbarTopPct: Math.max(0.02, minY) * 100,
      toolbarLeftPct: Math.min(0.86, Math.max(0.14, centerX)) * 100,
    });
  }, []);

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
        pageNumber,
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save highlight");
    } finally {
      setSavingNote(false);
    }
  }

  function handleFillNoteFromSelection() {
    if (!pendingSelection) return;
    setHighlightText(pendingSelection.text);
    setFormRect(pendingSelection.rect);
    clearBrowserSelection();
    requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });
  }

  function handleAskAIFromSelection() {
    if (!detail || !pendingSelection) return;
    const docTitle = detail.document.filename;
    const excerpt = pendingSelection.text;
    const prompt = isEn
      ? `I'm reading "${docTitle}" (Page ${pageNumber}). Please explain this excerpt and guide me step by step:\n\n"${excerpt}"`
      : `我正在阅读《${docTitle}》第 ${pageNumber} 页，对下面这段内容有疑问，请结合知识点一步步帮我讲解：\n\n“${excerpt}”`;

    if (agent) {
      agent.openDrawer({
        mode: "socratic",
        prompt,
        autoSend: false,
        socraticContext: {
          title: docTitle,
          textbookId: detail.document.id,
          initialPrompt: prompt,
        },
        transientEntity: {
          type: "document",
          id: detail.document.id,
          label: docTitle,
          sublabel: isEn ? `Page ${pageNumber}/${numPages}` : `第 ${pageNumber}/${numPages} 页`,
          metadata: {
            pageNumber,
            selectedText: excerpt,
          },
        },
      });
    }
    clearBrowserSelection();
  }

  function handleFocusAnnotationCard(ann: TextbookAnnotationItem) {
    setActiveAnnotationId(ann.id);
    if (ann.pageNumber !== pageNumber) {
      setPageNumber(ann.pageNumber);
    }
    requestAnimationFrame(() => {
      safeScrollIntoView(cardRefs.current[ann.id], { behavior: "smooth", block: "nearest" });
    });
  }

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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save annotation");
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDeleteAnnotation(ann: TextbookAnnotationItem) {
    if (!detail) return;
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
      const updated = await submitDocumentOcrPageApi(detail.document.id, {
        pageNumber: targetPage,
        imageDataUrl,
        locale,
      });
      setDetail(updated);
      setOcrNotice(
        isEn
          ? `Page ${targetPage} recognized via Vision LLM and cached to database.`
          : `第 ${targetPage} 页已完成视觉模型识别并回写缓存。`,
      );
      onUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "OCR failed");
    } finally {
      setRunningOcr(false);
    }
  }

  const totalAnnotationsCount = detail?.annotations.length ?? 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={detail?.document.filename || (isEn ? "Document Reader" : "教材讲义在线阅读与批注")}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs sm:p-5"
    >
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Top Toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BookOpen className="h-5 w-5 shrink-0 text-indigo-600" />
            <div className="min-w-0">
              <h3 className="truncate text-sm font-bold text-slate-900">
                {detail?.document.filename || (isEn ? "Loading document..." : "正在加载文档…")}
              </h3>
              {detail && (
                <p className="text-[11px] text-slate-500">
                  {detail.document.pageCount || numPages} {isEn ? "pages" : "页"} ·{" "}
                  {detail.document.wordCount} {isEn ? "words extracted" : "字已提取"}
                  {detail.document.isScanned && (
                    <span className="ml-2 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      <AlertTriangle className="h-3 w-3" />
                      {isEn ? "Scanned pages detected" : "检测到扫描页"}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Pagination */}
            <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs">
              <button
                type="button"
                disabled={pageNumber <= 1}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                className="rounded p-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title={isEn ? "Previous page" : "上一页"}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-1.5 font-mono text-xs tabular-nums">
                {pageNumber} / {numPages}
              </span>
              <button
                type="button"
                disabled={pageNumber >= numPages}
                onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
                className="rounded p-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title={isEn ? "Next page" : "下一页"}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {isPdf && (
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                  className="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                  title={isEn ? "Zoom out" : "缩小"}
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-10 text-center font-mono text-[11px] tabular-nums">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
                  className="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                  title={isEn ? "Zoom in" : "放大"}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {canRunOcr && isPdf && (
              <button
                type="button"
                disabled={runningOcr}
                onClick={() => void handleRunScannedPageOcr(pageNumber)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                {runningOcr ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ScanEye className="h-3.5 w-3.5" />
                )}
                <span>{isEn ? "Vision OCR Page" : "视觉识别本页"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100"
              aria-label={isEn ? "Close" : "关闭"}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {error && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700">
            {error}
          </div>
        )}
        {ocrNotice && (
          <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-700">
            {ocrNotice}
          </div>
        )}

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
            <span>{isEn ? "Loading document..." : "正在加载教材讲义…"}</span>
          </div>
        ) : !detail ? null : (
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
            {/* Left Sidebar: Extracted TOC Outline */}
            <aside className="hidden overflow-y-auto border-r border-slate-200 bg-slate-50/70 p-3 lg:col-span-3 lg:block">
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                {isEn ? "Document Outline" : "目录大纲"}
              </p>
              {detail.document.outline.length === 0 ? (
                <p className="text-xs text-slate-400">
                  {isEn ? "No embedded bookmarks found." : "文档未包含书签目录，可使用上方翻页器浏览。"}
                </p>
              ) : (
                <ul className="space-y-1">
                  {detail.document.outline.map((item, idx) => (
                    <li key={`${item.title}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => setPageNumber(Math.max(1, item.pageNumber))}
                        style={{ paddingLeft: `${8 + Math.min(3, item.level) * 12}px` }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg py-1.5 pr-2 text-left text-xs transition ${
                          pageNumber === item.pageNumber
                            ? "bg-indigo-100 font-semibold text-indigo-900"
                            : "text-slate-700 hover:bg-slate-200/60"
                        }`}
                      >
                        <span className="truncate">{item.title}</span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          P{item.pageNumber}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>

            {/* Center: Paginated PDF Reader OR Parsed Text/Slide Reader */}
            <main className="flex min-h-0 flex-col items-center overflow-auto bg-slate-100/80 p-4 lg:col-span-6">
              {isPdf && !pdfLoadError ? (
                <div
                  ref={pageContainerRef}
                  onMouseUp={captureTextSelection}
                  className="relative inline-block"
                >
                  <Document
                    file={pdfFileUrl}
                    options={PDF_OPTIONS}
                    onLoadSuccess={({ numPages: loadedPages }) => {
                      setNumPages(Math.max(1, loadedPages));
                      setPdfLoadError(null);
                    }}
                    onLoadError={(err) => {
                      setPdfLoadError(err?.message || "PDF render failed");
                    }}
                    loading={
                      <div className="flex items-center gap-2 py-12 text-xs text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                        <span>{isEn ? "Rendering PDF page..." : "正在渲染 PDF 页面…"}</span>
                      </div>
                    }
                  >
                    <Page
                      pageNumber={pageNumber}
                      scale={scale}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-md"
                    />
                  </Document>

                  {/* Coordinate Highlight Overlay Layer (pointer-events-none container, clickable highlight boxes) */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-lg"
                  >
                    {pageAnnotations.map((ann) => {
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
                            handleFocusAnnotationCard(ann);
                          }}
                          title={ann.noteContent || ann.highlightText || (isEn ? "Highlight" : "高亮批注")}
                          className={`pointer-events-auto absolute cursor-pointer rounded-xs transition ${
                            isActive ? "ring-2 ring-indigo-600" : "hover:brightness-95"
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

                  {/* Floating Selection Toolbar */}
                  {pendingSelection && (
                    <div
                      onMouseDown={(ev) => ev.preventDefault()}
                      style={{
                        top: `calc(${pendingSelection.toolbarTopPct}% - 44px)`,
                        left: `${pendingSelection.toolbarLeftPct}%`,
                      }}
                      className="absolute z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-slate-200 bg-white/95 px-2 py-1.5 shadow-lg backdrop-blur-xs"
                    >
                      {(Object.keys(COLOR_STYLES) as AnnotationColor[]).map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={savingNote}
                          onClick={() => void handleQuickHighlight(c)}
                          title={isEn ? `Highlight ${COLOR_STYLES[c].labelEn}` : `一键高亮：${COLOR_STYLES[c].labelZh}`}
                          className={`h-5 w-5 rounded-full border border-slate-300 transition hover:scale-110 ${COLOR_STYLES[c].dot}`}
                        />
                      ))}
                      <span className="mx-0.5 h-4 w-px bg-slate-200" />
                      <button
                        type="button"
                        onClick={handleFillNoteFromSelection}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5 text-indigo-600" />
                        <span>{isEn ? "Note" : "写笔记"}</span>
                      </button>
                      {agent && (
                        <button
                          type="button"
                          onClick={handleAskAIFromSelection}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{isEn ? "Ask AI" : "问 AI"}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={clearBrowserSelection}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                        aria-label={isEn ? "Dismiss selection" : "关闭划词菜单"}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
                  <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-2">
                    <FileText className="h-4 w-4 text-indigo-600" />
                    <h4 className="text-sm font-bold text-slate-900">
                      {currentChunk?.heading || `${isEn ? "Page" : "第"} ${pageNumber} ${isEn ? "" : "页"}`}
                    </h4>
                  </div>
                  {currentChunk ? (
                    <div className="space-y-4">
                      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                        {currentChunk.content}
                      </div>
                      {currentChunk.notesText && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900">
                          <p className="mb-1 font-bold">
                            {isEn ? "Speaker Notes" : "教师讲稿备注"}
                          </p>
                          <p className="whitespace-pre-wrap leading-relaxed">
                            {currentChunk.notesText}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      {isEn
                        ? "No extracted text on this page yet."
                        : "本页暂无提取文本；如为扫描件，可点击右上角「视觉识别本页」。"}
                    </p>
                  )}
                </div>
              )}
            </main>

            {/* Right Sidebar: Online Reading Highlights & Annotations */}
            <aside className="flex min-h-0 flex-col border-l border-slate-200 bg-white lg:col-span-3">
              <div className="space-y-2 border-b border-slate-100 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Highlighter className="h-3.5 w-3.5 text-amber-500" />
                    <span>
                      {pageScope === "page"
                        ? isEn
                          ? `Page ${pageNumber} Notes`
                          : `第 ${pageNumber} 页批注`
                        : isEn
                          ? "All Document Notes"
                          : "整本批注"}{" "}
                      ({visibleSidebarAnnotations.length})
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    {isEn ? `${totalAnnotationsCount} total` : `共 ${totalAnnotationsCount} 条`}
                  </span>
                </div>

                {/* Page scope & author filters */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
                    <button
                      type="button"
                      onClick={() => setPageScope("page")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        pageScope === "page"
                          ? "bg-white text-indigo-700 shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {isEn ? "This Page" : "仅看当前页"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPageScope("all")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        pageScope === "all"
                          ? "bg-white text-indigo-700 shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {isEn ? "All Pages" : "整本批注"}
                    </button>
                  </div>

                  {currentUserId && (
                    <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
                      <button
                        type="button"
                        onClick={() => setAuthorScope("all")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          authorScope === "all"
                            ? "bg-white text-indigo-700 shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {isEn ? "All" : "全部"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuthorScope("mine")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          authorScope === "mine"
                            ? "bg-white text-indigo-700 shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {isEn ? "Mine" : "仅看我的"}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {visibleSidebarAnnotations.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
                    {isEn
                      ? "No matching annotations yet. Select text on the PDF or add a note below."
                      : "暂无符合条件的批注，可在左侧划词高亮或直接在下方添加笔记。"}
                  </p>
                ) : (
                  visibleSidebarAnnotations.map((ann) => {
                    const style = COLOR_STYLES[ann.color] ?? COLOR_STYLES.yellow;
                    const canDelete = Boolean(currentUserId) && ann.userId === currentUserId;
                    const isActive = activeAnnotationId === ann.id;
                    const authorDisplay = ann.authorName || ann.userName || (isEn ? "Note" : "批注");
                    return (
                      <div
                        key={ann.id}
                        ref={(el) => {
                          cardRefs.current[ann.id] = el;
                        }}
                        onClick={() => handleFocusAnnotationCard(ann)}
                        className={`cursor-pointer rounded-xl border p-2.5 text-xs transition ${style.border} ${style.bg}/45 ${
                          isActive ? "ring-2 ring-indigo-500" : "hover:brightness-98"
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                          <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
                            P{ann.pageNumber}
                          </span>
                          {ann.rect && (
                            <span className="text-[10px] text-indigo-600">
                              {isEn ? "Pinned highlight" : "坐标高亮"}
                            </span>
                          )}
                        </div>
                        {ann.highlightText && (
                          <blockquote className="mb-1.5 border-l-2 border-slate-400 pl-2 italic text-slate-700">
                            “{ann.highlightText}”
                          </blockquote>
                        )}
                        {ann.noteContent && (
                          <p className="whitespace-pre-wrap text-slate-900">{ann.noteContent}</p>
                        )}
                        <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                          <span>{authorDisplay}</span>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void handleDeleteAnnotation(ann);
                              }}
                              className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              title={isEn ? "Delete annotation" : "删除批注"}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* New Annotation Form */}
              <form onSubmit={handleAddAnnotation} className="space-y-2 border-t border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center gap-1.5">
                  {(Object.keys(COLOR_STYLES) as AnnotationColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                        COLOR_STYLES[c].bg
                      } ${
                        color === c
                          ? "border-slate-900 ring-1 ring-slate-900"
                          : COLOR_STYLES[c].border
                      }`}
                    >
                      {isEn ? COLOR_STYLES[c].labelEn : COLOR_STYLES[c].labelZh}
                    </button>
                  ))}
                </div>
                {formRect && (
                  <div className="flex items-center justify-between rounded-lg bg-indigo-50 px-2 py-1 text-[10px] font-medium text-indigo-700">
                    <span>{isEn ? "Text selection coordinates attached" : "已关联划词选区坐标"}</span>
                    <button
                      type="button"
                      onClick={() => setFormRect(null)}
                      className="text-indigo-500 hover:text-indigo-800"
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
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <textarea
                  ref={noteInputRef}
                  rows={2}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder={isEn ? "Write your study note..." : "输入本页批注、疑问或知识点总结…"}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <button
                  type="submit"
                  disabled={savingNote || (!noteContent.trim() && !highlightText.trim())}
                  className="w-full rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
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
    </div>
  );
}
