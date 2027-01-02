import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FileVideo,
  Loader2,
  Lock,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { useCloseOnRouteChange } from "@/hooks/use-close-on-route-change";
import { isAbortLikeError } from "@/lib/abort";
import { reportApiError } from "@/lib/errorReporter";
import {
  computeScaledImageLayoutSize,
  detectDocumentPreviewKind,
  extractFilenameFromUrlOrKey,
  formatFileSizeLabel,
  getPreviewKindLabel,
  type DocumentPreviewKind,
} from "./document-preview-utils";

const LazyInAppPdfViewer = lazy(() => import("./InAppPdfViewer"));

const MAX_INLINE_TEXT_BYTES = 512 * 1024;

export interface InAppDocumentPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string | null;
  downloadUrl?: string | null;
  title?: string;
  filename?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  initialPage?: number;
  readOnlyBadge?: string;
  testId?: string;
}

function renderKindIcon(kind: DocumentPreviewKind) {
  switch (kind) {
    case "pdf":
      return <FileText className="size-4 text-ink-you" />;
    case "image":
      return <FileImage className="size-4 text-ink-you" />;
    case "markdown":
    case "text":
      return <FileCode2 className="size-4 text-ink-you" />;
    case "audio":
      return <FileAudio className="size-4 text-ink-you" />;
    case "video":
      return <FileVideo className="size-4 text-ink-you" />;
    default:
      return <FileArchive className="size-4 text-ink-soft" />;
  }
}

export function InAppDocumentPreviewDialog({
  open,
  onOpenChange,
  url,
  downloadUrl,
  title,
  filename,
  mimeType,
  fileSizeBytes,
  initialPage = 1,
  readOnlyBadge,
  testId = "in-app-document-preview-dialog",
}: InAppDocumentPreviewDialogProps) {
  const resolvedUrl = url?.trim() || "";
  const resolvedDownloadUrl = (downloadUrl?.trim() || resolvedUrl) || "";
  const resolvedFilename =
    filename?.trim() || extractFilenameFromUrlOrKey(resolvedUrl, title?.trim() || "文档附件");
  const resolvedTitle = title?.trim() || resolvedFilename;
  const kind = detectDocumentPreviewKind({
    url: resolvedUrl,
    filename: resolvedFilename,
    mimeType,
  });
  const readableSize = formatFileSizeLabel(fileSizeBytes);

  // Image lightbox state
  const [imgZoom, setImgZoom] = useState(100);
  const [imgRotation, setImgRotation] = useState(0);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgReloadNonce, setImgReloadNonce] = useState(0);
  const [imgNaturalSize, setImgNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [imgStageSize, setImgStageSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 480,
  });
  const imageStageRef = useRef<HTMLDivElement | null>(null);

  // Text / Markdown preview state
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [textTruncated, setTextTruncated] = useState(false);
  const [textReloadNonce, setTextReloadNonce] = useState(0);
  const [copiedText, setCopiedText] = useState(false);

  // 路由（pathname / hash）切换时自动关闭站内文档/PDF 预览弹窗，避免遮挡新页面
  useCloseOnRouteChange(open && Boolean(resolvedUrl), () => {
    onOpenChange(false);
  });

  // Reset local viewer state whenever url or open changes
  useEffect(() => {
    setImgZoom(100);
    setImgRotation(0);
    setImgFailed(false);
    setImgNaturalSize(null);
    setCopiedText(false);
  }, [resolvedUrl, open]);

  useEffect(() => {
    if (!open || kind !== "image") return;
    const syncStageSize = () => {
      const el = imageStageRef.current;
      if (!el) return;
      const nextWidth = Math.max(240, el.clientWidth - 32);
      const nextHeight = Math.max(220, el.clientHeight - 32);
      setImgStageSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };
    syncStageSize();
    window.addEventListener("resize", syncStageSize);
    return () => window.removeEventListener("resize", syncStageSize);
  }, [open, kind, resolvedUrl]);

  const scaledImageLayout = imgNaturalSize
    ? computeScaledImageLayoutSize({
        naturalWidth: imgNaturalSize.width,
        naturalHeight: imgNaturalSize.height,
        stageWidth: imgStageSize.width,
        stageHeight: imgStageSize.height,
        zoomPercent: imgZoom,
        rotationDeg: imgRotation,
      })
    : null;

  // Fetch inline text/markdown when applicable
  useEffect(() => {
    if (!open || !resolvedUrl || (kind !== "text" && kind !== "markdown")) {
      setTextContent(null);
      setTextError(null);
      setTextTruncated(false);
      return;
    }

    const controller = new AbortController();
    setTextLoading(true);
    setTextError(null);
    setTextTruncated(false);

    async function loadText() {
      let httpStatus: number | undefined;
      let requestId: string | undefined;
      try {
        const res = await fetch(resolvedUrl, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!res.ok) {
          httpStatus = res.status;
          requestId = res.headers.get("x-request-id") ?? undefined;
          throw new Error(`HTTP ${res.status}`);
        }
        const raw = await res.text();
        if (controller.signal.aborted) return;
        if (raw.length > MAX_INLINE_TEXT_BYTES) {
          setTextContent(raw.slice(0, MAX_INLINE_TEXT_BYTES));
          setTextTruncated(true);
        } else {
          setTextContent(raw);
          setTextTruncated(false);
        }
      } catch (err) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        const message = err instanceof Error ? err.message : "文本内容加载失败";
        if (httpStatus === undefined || httpStatus >= 500) {
          reportApiError({
            path: resolvedUrl,
            method: "GET",
            status: httpStatus,
            code:
              httpStatus !== undefined
                ? "DOCUMENT_TEXT_PREVIEW_HTTP_ERROR"
                : "DOCUMENT_TEXT_PREVIEW_NETWORK_ERROR",
            message,
            requestId,
            error: err,
          });
        }
        setTextError(message);
      } finally {
        if (!controller.signal.aborted) {
          setTextLoading(false);
        }
      }
    }

    void loadText();
    return () => controller.abort();
  }, [open, resolvedUrl, kind, textReloadNonce]);

  const handleCopyText = async () => {
    if (!textContent || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <Dialog open={open && Boolean(resolvedUrl)} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid={testId}
        data-layout-mode="workspace"
        data-preview-kind={kind}
        className="flex max-h-[92vh] w-[96vw] max-w-[min(96vw,72rem)] flex-col gap-3 overflow-hidden p-5"
      >
        <DialogHeader className="shrink-0 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            {renderKindIcon(kind)}
            <DialogTitle className="max-w-full truncate font-hand text-lg font-bold text-ink">
              {resolvedTitle}
            </DialogTitle>
            <Badge variant="outline" className="text-xs">
              {getPreviewKindLabel(kind)}
            </Badge>
            {readableSize ? (
              <Badge variant="secondary" className="text-xs tabular-nums">
                {readableSize}
              </Badge>
            ) : null}
            {readOnlyBadge ? (
              <Badge variant="secondary" className="gap-1 text-xs">
                <Lock className="size-3" />
                <span>{readOnlyBadge}</span>
              </Badge>
            ) : null}
          </div>
          <DialogDescription className="text-xs text-ink-muted">
            站内文档预览工作台 · 按 Esc 键关闭；如需本地留存可点击「下载原文件」。
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
        >
          {kind === "pdf" ? (
            <ErrorBoundary
              variant="section"
              scope="in-app-document-preview-pdf"
              resetKeys={[resolvedUrl, initialPage, open]}
            >
              <Suspense
                fallback={
                  <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-ink-muted">
                    <Loader2 className="size-6 animate-spin text-ink-you motion-reduce:animate-none" />
                    <span>正在初始化站内 PDF 阅读器...</span>
                  </div>
                }
              >
                <LazyInAppPdfViewer
                  url={resolvedUrl}
                  downloadUrl={resolvedDownloadUrl}
                  filename={resolvedFilename}
                  initialPage={initialPage}
                />
              </Suspense>
            </ErrorBoundary>
          ) : kind === "image" ? (
            <div className="flex flex-col gap-3" data-testid="in-app-image-preview">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="size-8"
                    aria-label="缩小图片"
                    disabled={imgZoom <= 50}
                    onClick={() => setImgZoom((z) => Math.max(50, z - 25))}
                  >
                    <ZoomOut className="size-3.5" />
                  </Button>
                  <span className="min-w-11 text-center text-xs tabular-nums text-ink-muted">
                    {imgZoom}%
                  </span>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="size-8"
                    aria-label="放大图片"
                    disabled={imgZoom >= 250}
                    onClick={() => setImgZoom((z) => Math.min(250, z + 25))}
                  >
                    <ZoomIn className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1 px-2 text-xs"
                    onClick={() => setImgRotation((r) => (r + 90) % 360)}
                  >
                    <RotateCw className="size-3.5" />
                    <span>旋转 90°</span>
                  </Button>
                  {imgZoom !== 100 || imgRotation !== 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-xs"
                      onClick={() => {
                        setImgZoom(100);
                        setImgRotation(0);
                      }}
                    >
                      重置视角
                    </Button>
                  ) : null}
                </div>

                <Button type="button" size="sm" variant="outline" className="h-8 gap-1 px-2.5 text-xs" asChild>
                  <a
                    href={resolvedDownloadUrl}
                    download={resolvedFilename}
                    data-testid="in-app-preview-download-btn"
                  >
                    <Download className="size-3.5" />
                    <span>下载原文件</span>
                  </a>
                </Button>
              </div>

              <div
                ref={imageStageRef}
                data-testid="in-app-image-stage"
                className="flex max-h-[68vh] min-h-[280px] overflow-auto rounded-sm border border-line-soft bg-paper-shade/40 p-4"
              >
                {imgFailed ? (
                  <div className="m-auto flex flex-col items-center justify-center gap-3 py-10 text-center text-xs text-ink-muted">
                    <AlertCircle className="size-8 text-red" />
                    <span>图片加载失败，请重试或下载原文件查看。</span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setImgFailed(false);
                          setImgNaturalSize(null);
                          setImgReloadNonce((n) => n + 1);
                        }}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>重试加载</span>
                      </Button>
                      <Button type="button" size="sm" asChild>
                        <a href={resolvedDownloadUrl} download={resolvedFilename}>
                          <Download className="size-3.5" />
                          <span>下载原文件</span>
                        </a>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="in-app-image-layout-box"
                    className="relative m-auto flex shrink-0 items-center justify-center"
                    style={
                      scaledImageLayout
                        ? {
                            width: `${scaledImageLayout.wrapperWidth}px`,
                            height: `${scaledImageLayout.wrapperHeight}px`,
                          }
                        : undefined
                    }
                  >
                    <img
                      key={`${resolvedUrl}-${imgReloadNonce}`}
                      src={resolvedUrl}
                      alt={resolvedTitle}
                      data-testid="in-app-image-element"
                      onLoad={(e) => {
                        const target = e.currentTarget;
                        if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                          setImgNaturalSize({
                            width: target.naturalWidth,
                            height: target.naturalHeight,
                          });
                        }
                        const stageEl = imageStageRef.current;
                        if (stageEl) {
                          setImgStageSize({
                            width: Math.max(240, stageEl.clientWidth - 32),
                            height: Math.max(220, stageEl.clientHeight - 32),
                          });
                        }
                      }}
                      onError={() => setImgFailed(true)}
                      className={
                        scaledImageLayout
                          ? "block max-w-none shrink-0 rounded-sm object-contain transition-[width,height] duration-150"
                          : "block max-h-[62vh] max-w-full rounded-sm object-contain"
                      }
                      style={
                        scaledImageLayout
                          ? {
                              width: `${scaledImageLayout.imageWidth}px`,
                              height: `${scaledImageLayout.imageHeight}px`,
                              transform: imgRotation !== 0 ? `rotate(${imgRotation}deg)` : undefined,
                              transformOrigin: "center center",
                            }
                          : imgRotation !== 0
                            ? {
                                transform: `rotate(${imgRotation}deg)`,
                                transformOrigin: "center center",
                              }
                            : undefined
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          ) : kind === "text" || kind === "markdown" ? (
            <div className="flex flex-col gap-3" data-testid="in-app-text-preview">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft px-3 py-2">
                <span className="truncate text-xs text-ink-muted">
                  {textTruncated
                    ? "文件较大，仅展示前 512 KB 文本预览，完整内容请下载原文件。"
                    : `站内格式化预览 · ${resolvedFilename}`}
                </span>
                <div className="flex items-center gap-1.5">
                  {textContent ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1 px-2 text-xs"
                      onClick={() => void handleCopyText()}
                    >
                      {copiedText ? <Check className="size-3.5 text-green" /> : <Copy className="size-3.5" />}
                      <span>{copiedText ? "已复制" : "复制全文"}</span>
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" variant="outline" className="h-8 gap-1 px-2.5 text-xs" asChild>
                    <a
                      href={resolvedDownloadUrl}
                      download={resolvedFilename}
                      data-testid="in-app-preview-download-btn"
                    >
                      <Download className="size-3.5" />
                      <span>下载原文件</span>
                    </a>
                  </Button>
                </div>
              </div>

              <div className="max-h-[65vh] min-h-[260px] overflow-auto rounded-sm border border-line-soft bg-paper p-4">
                {textLoading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-ink-muted">
                    <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                    <span>正在读取文本内容...</span>
                  </div>
                ) : textError ? (
                  <div className="flex flex-col items-center justify-center gap-3 py-10 text-center text-xs text-ink-muted">
                    <AlertCircle className="size-7 text-red" />
                    <span>文本读取失败（{textError}）</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setTextReloadNonce((n) => n + 1)}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>重试</span>
                    </Button>
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink">
                    {textContent ?? ""}
                  </pre>
                )}
              </div>
            </div>
          ) : kind === "audio" ? (
            <div
              data-testid="in-app-audio-preview"
              className="flex flex-col items-center justify-center gap-4 rounded-sm border border-line-soft bg-paper-soft px-6 py-12"
            >
              <FileAudio className="size-10 text-ink-you" />
              <p className="font-hand text-base font-bold text-ink">{resolvedFilename}</p>
              <audio controls src={resolvedUrl} className="w-full max-w-lg" />
              <Button type="button" size="sm" variant="outline" asChild>
                <a
                  href={resolvedDownloadUrl}
                  download={resolvedFilename}
                  data-testid="in-app-preview-download-btn"
                >
                  <Download className="size-3.5" />
                  <span>下载原文件</span>
                </a>
              </Button>
            </div>
          ) : kind === "video" ? (
            <div
              data-testid="in-app-video-preview"
              className="flex flex-col items-center justify-center gap-3 rounded-sm border border-line-soft bg-paper-soft p-4"
            >
              <video
                controls
                src={resolvedUrl}
                className="max-h-[65vh] w-full max-w-4xl rounded-sm border border-line-soft bg-ink/5"
              />
              <div className="flex w-full justify-end">
                <Button type="button" size="sm" variant="outline" asChild>
                  <a
                    href={resolvedDownloadUrl}
                    download={resolvedFilename}
                    data-testid="in-app-preview-download-btn"
                  >
                    <Download className="size-3.5" />
                    <span>下载原文件</span>
                  </a>
                </Button>
              </div>
            </div>
          ) : (
            <div
              data-testid="in-app-binary-preview"
              className="flex flex-col items-center justify-center gap-3 rounded-sm border border-line-soft bg-paper-soft px-6 py-14 text-center"
            >
              <FileArchive className="size-10 text-ink-soft" />
              <p className="font-hand text-base font-bold text-ink">{resolvedFilename}</p>
              <p className="max-w-md text-xs leading-relaxed text-ink-muted">
                当前文件格式暂不支持浏览器直接渲染预览，请直接下载原文件后使用本地应用打开。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-ink-muted">
                {mimeType ? <Badge variant="outline">{mimeType}</Badge> : null}
                {readableSize ? <Badge variant="secondary">{readableSize}</Badge> : null}
              </div>
              <Button type="button" size="sm" variant="default" asChild>
                <a
                  href={resolvedDownloadUrl}
                  download={resolvedFilename}
                  data-testid="in-app-preview-download-btn"
                >
                  <Download className="size-4" />
                  <span>下载原文件</span>
                </a>
              </Button>
            </div>
          )}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
