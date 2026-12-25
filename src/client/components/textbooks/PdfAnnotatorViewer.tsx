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
  ScanEye,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type SubmitEvent } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import type {
  AnnotationColor,
  TextbookAnnotationItem,
  TextbookDocumentDetailResponse,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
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

const COLOR_STYLES: Record<AnnotationColor, { bg: string; border: string; labelZh: string; labelEn: string }> = {
  yellow: { bg: "bg-amber-100", border: "border-amber-300", labelZh: "重点黄", labelEn: "Yellow" },
  green: { bg: "bg-emerald-100", border: "border-emerald-300", labelZh: "掌握绿", labelEn: "Green" },
  blue: { bg: "bg-sky-100", border: "border-sky-300", labelZh: "思路蓝", labelEn: "Blue" },
  pink: { bg: "bg-rose-100", border: "border-rose-300", labelZh: "疑问粉", labelEn: "Pink" },
};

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
  const [detail, setDetail] = useState<TextbookDocumentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [numPages, setNumPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1.1);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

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
    const excerpt = currentChunk?.content ? currentChunk.content.trim().slice(0, 160) : "";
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
          },
        },
      ],
      summary: `PDF 课件阅读：《${docTitle}》第 ${pageNumber}/${numPages} 页（本页批注 ${pageAnnotations.length} 条）${excerpt ? `｜页内摘录：${excerpt}` : ""}`,
    };
  }, [currentChunk?.content, detail, isEn, numPages, pageAnnotations.length, pageNumber]);

  useAgentContextBridge("pdf-annotator", pdfBridgeLayer);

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
              <div className="border-b border-slate-100 px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                  <Highlighter className="h-3.5 w-3.5 text-amber-500" />
                  <span>
                    {isEn ? `Page ${pageNumber} Annotations` : `第 ${pageNumber} 页批注`} (
                    {pageAnnotations.length})
                  </span>
                </div>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {pageAnnotations.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
                    {isEn
                      ? "No annotations on this page yet. Add one below."
                      : "本页暂无批注，可在下方记录划词高亮或读书笔记。"}
                  </p>
                ) : (
                  pageAnnotations.map((ann) => {
                    const style = COLOR_STYLES[ann.color] ?? COLOR_STYLES.yellow;
                    return (
                      <div
                        key={ann.id}
                        className={`rounded-xl border p-2.5 text-xs ${style.border} ${style.bg}/45`}
                      >
                        {ann.highlightText && (
                          <blockquote className="mb-1.5 border-l-2 border-slate-400 pl-2 italic text-slate-700">
                            “{ann.highlightText}”
                          </blockquote>
                        )}
                        {ann.noteContent && (
                          <p className="whitespace-pre-wrap text-slate-900">{ann.noteContent}</p>
                        )}
                        <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                          <span>{ann.authorName || (isEn ? "Note" : "批注")}</span>
                          {(!currentUserId || ann.userId === currentUserId) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteAnnotation(ann)}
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
                <input
                  type="text"
                  value={highlightText}
                  onChange={(e) => setHighlightText(e.target.value)}
                  placeholder={isEn ? "Quoted / highlighted phrase (optional)" : "摘录/高亮原句（可选）"}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <textarea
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
                      ? "Add Annotation"
                      : "添加本页批注"}
                </button>
              </form>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
