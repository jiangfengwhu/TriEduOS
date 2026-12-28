import { useCallback, useEffect, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Camera,
  Check,
  ImagePlus,
  Loader2,
  Lock,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  enhanceDocumentImageData,
  processCapturedPhoto,
  type CropAreaPixels,
  type ProcessedPhotoResult,
} from "@/lib/image-preprocess";

export interface NormalizedCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CropHandle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

export const DEFAULT_CROP_RECT: NormalizedCropRect = {
  x: 0.06,
  y: 0.1,
  width: 0.88,
  height: 0.76,
};

const MIN_CROP_SIZE = 0.08;
const PREVIEW_MAX_EDGE = 720;

export function computeRotatedDimensions(
  naturalWidth: number,
  naturalHeight: number,
  rotation: number,
): { width: number; height: number } {
  const normalizedRot = ((rotation % 360) + 360) % 360;
  if (normalizedRot === 90 || normalizedRot === 270) {
    return {
      width: Math.max(1, Math.round(naturalHeight)),
      height: Math.max(1, Math.round(naturalWidth)),
    };
  }
  const rad = (normalizedRot * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad));
  const cos = Math.abs(Math.cos(rad));
  return {
    width: Math.max(1, Math.round(naturalWidth * cos + naturalHeight * sin)),
    height: Math.max(1, Math.round(naturalWidth * sin + naturalHeight * cos)),
  };
}

export function clampNormalizedCrop(
  rect: NormalizedCropRect,
  minSize = MIN_CROP_SIZE,
): NormalizedCropRect {
  const safeMin = Math.max(0.04, Math.min(0.5, minSize));
  const width = Math.max(safeMin, Math.min(1, rect.width));
  const height = Math.max(safeMin, Math.min(1, rect.height));
  const x = Math.max(0, Math.min(1 - width, rect.x));
  const y = Math.max(0, Math.min(1 - height, rect.y));
  return { x, y, width, height };
}

export function applyCropPointerDelta(
  start: NormalizedCropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  minSize = MIN_CROP_SIZE,
): NormalizedCropRect {
  const safeMin = Math.max(0.04, Math.min(0.5, minSize));
  if (handle === "move") {
    return clampNormalizedCrop(
      {
        x: start.x + dx,
        y: start.y + dy,
        width: start.width,
        height: start.height,
      },
      safeMin,
    );
  }

  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;

  if (handle.includes("w")) {
    left = Math.max(0, Math.min(right - safeMin, start.x + dx));
  }
  if (handle.includes("e")) {
    right = Math.min(1, Math.max(left + safeMin, start.x + start.width + dx));
  }
  if (handle.includes("n")) {
    top = Math.max(0, Math.min(bottom - safeMin, start.y + dy));
  }
  if (handle.includes("s")) {
    bottom = Math.min(1, Math.max(top + safeMin, start.y + start.height + dy));
  }

  return clampNormalizedCrop(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    },
    safeMin,
  );
}

export function normalizedCropToPixels(
  rect: NormalizedCropRect,
  rotatedWidth: number,
  rotatedHeight: number,
): CropAreaPixels {
  const safeW = Math.max(1, Math.round(rotatedWidth));
  const safeH = Math.max(1, Math.round(rotatedHeight));
  const clamped = clampNormalizedCrop(rect, 0.04);
  const x = Math.max(0, Math.min(safeW - 1, Math.round(clamped.x * safeW)));
  const y = Math.max(0, Math.min(safeH - 1, Math.round(clamped.y * safeH)));
  const width = Math.max(1, Math.min(safeW - x, Math.round(clamped.width * safeW)));
  const height = Math.max(1, Math.min(safeH - y, Math.round(clamped.height * safeH)));
  return { x, y, width, height };
}

export interface MistakePhotoCropperProps {
  examLocked?: boolean;
  recognizing?: boolean;
  statusNote?: string | null;
  onRecognize: (processed: ProcessedPhotoResult) => Promise<void> | void;
  onError?: (message: string) => void;
}

interface DragState {
  handle: CropHandle;
  pointerId: number;
  startX: number;
  startY: number;
  startCrop: NormalizedCropRect;
  boxWidth: number;
  boxHeight: number;
}

export function MistakePhotoCropper({
  examLocked = false,
  recognizing = false,
  statusNote,
  onRecognize,
  onError,
}: MistakePhotoCropperProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const loadedImageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("mistake-capture.jpg");
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [rotation, setRotation] = useState<number>(0);
  const [enhanceShadowRemoval, setEnhanceShadowRemoval] = useState<boolean>(true);
  const [crop, setCrop] = useState<NormalizedCropRect>(DEFAULT_CROP_RECT);
  const [processing, setProcessing] = useState<boolean>(false);
  const [lastCompressedKb, setLastCompressedKb] = useState<number | null>(null);

  // Revoke object URLs on replacement or unmount so images never linger in memory.
  useEffect(() => {
    return () => {
      if (imageSrc && imageSrc.startsWith("blob:")) {
        URL.revokeObjectURL(imageSrc);
      }
    };
  }, [imageSrc]);

  const drawPreviewCanvas = useCallback(
    (img: HTMLImageElement, nextRotation: number, deshadow: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const rotDims = computeRotatedDimensions(img.naturalWidth, img.naturalHeight, nextRotation);
      const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(rotDims.width, rotDims.height, 1));
      const drawW = Math.max(1, Math.round(rotDims.width * scale));
      const drawH = Math.max(1, Math.round(rotDims.height * scale));

      canvas.width = drawW;
      canvas.height = drawH;
      ctx.save();
      ctx.fillStyle = "#faf6ec";
      ctx.fillRect(0, 0, drawW, drawH);
      ctx.translate(drawW / 2, drawH / 2);
      ctx.rotate((((nextRotation % 360) + 360) % 360 * Math.PI) / 180);
      ctx.drawImage(
        img,
        (-img.naturalWidth * scale) / 2,
        (-img.naturalHeight * scale) / 2,
        img.naturalWidth * scale,
        img.naturalHeight * scale,
      );
      ctx.restore();

      if (deshadow) {
        try {
          const imageData = ctx.getImageData(0, 0, drawW, drawH);
          const enhanced = enhanceDocumentImageData(imageData);
          ctx.putImageData(enhanced, 0, 0);
        } catch {
          // Graceful fallback in non-canvas/mock environments
        }
      }
    },
    [],
  );

  // Load image element whenever imageSrc changes
  useEffect(() => {
    if (!imageSrc) {
      loadedImageRef.current = null;
      setNaturalSize(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      loadedImageRef.current = img;
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
      drawPreviewCanvas(img, rotation, enhanceShadowRemoval);
    };
    img.onerror = () => {
      if (cancelled) return;
      loadedImageRef.current = null;
      setNaturalSize(null);
      onError?.("图片加载失败，请重新选择清晰的错题照片");
    };
    img.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [imageSrc, drawPreviewCanvas, enhanceShadowRemoval, onError, rotation]);

  // Redraw preview when rotation or deshadow changes
  useEffect(() => {
    const img = loadedImageRef.current;
    if (!img) return;
    drawPreviewCanvas(img, rotation, enhanceShadowRemoval);
  }, [rotation, enhanceShadowRemoval, drawPreviewCanvas]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      onError?.("请选择 JPG、PNG 或 WebP 格式的错题图片");
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setImageSrc((prev) => {
      if (prev && prev.startsWith("blob:")) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
    setFileName(file.name || "mistake-capture.jpg");
    setRotation(0);
    setCrop(DEFAULT_CROP_RECT);
    setLastCompressedKb(null);
  };

  const handleRotate90 = () => {
    setRotation((prev) => (prev + 90) % 360);
    setCrop(DEFAULT_CROP_RECT);
  };

  const handlePointerDown = (
    handle: CropHandle,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (processing || recognizing) return;
    const overlay = overlayRef.current;
    if (!overlay) return;
    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported in synthetic events
    }
    dragRef.current = {
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: crop,
      boxWidth: rect.width,
      boxHeight: rect.height,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.preventDefault();
    const dx = (e.clientX - drag.startX) / drag.boxWidth;
    const dy = (e.clientY - drag.startY) / drag.boxHeight;
    setCrop(applyCropPointerDelta(drag.startCrop, drag.handle, dx, dy));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleConfirmRecognize = async () => {
    if (examLocked || !imageSrc || processing || recognizing) return;
    setProcessing(true);
    try {
      let cropPixels: CropAreaPixels | null = null;
      if (naturalSize) {
        const rotDims = computeRotatedDimensions(naturalSize.width, naturalSize.height, rotation);
        cropPixels = normalizedCropToPixels(crop, rotDims.width, rotDims.height);
      }
      const processed = await processCapturedPhoto({
        imageSrc,
        cropPixels,
        rotation,
        enhanceShadowRemoval,
        filename: fileName,
      });
      setLastCompressedKb(Math.max(1, Math.round(processed.compressedBytes / 1024)));
      await onRecognize(processed);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "图片裁剪压缩失败，请重试");
    } finally {
      setProcessing(false);
    }
  };

  const busy = processing || recognizing;

  return (
    <div className="flex flex-col gap-3" data-testid="mistake-photo-cropper">
      {/* 隐藏文件选择器：本地选图 + 移动端拍照 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        disabled={examLocked || busy}
        data-testid="mistake-photo-file-input"
        onChange={handleFileChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        disabled={examLocked || busy}
        data-testid="mistake-photo-camera-input"
        onChange={handleFileChange}
      />

      <div className="flex flex-col rounded-md border border-line-soft bg-paper-shade/40 p-3">
        {examLocked ? (
          <div
            className="flex h-[260px] flex-col items-center justify-center gap-2 rounded border border-dashed border-line bg-paper px-4 text-center sm:h-[300px]"
            data-testid="mistake-photo-exam-locked"
          >
            <Lock className="size-7 text-ink-muted" />
            <p className="text-sm font-semibold text-ink">考试锁定期间已暂停拍照识题</p>
            <p className="max-w-xs text-xs text-ink-muted">
              交卷或考试结束后自动恢复，当前可切换至「纯文本录入」手动整理错题。
            </p>
          </div>
        ) : !imageSrc ? (
          <div
            className="flex h-[260px] flex-col items-center justify-center gap-3 rounded border border-dashed border-line bg-paper px-4 text-center sm:h-[300px]"
            data-testid="mistake-photo-empty-picker"
          >
            <div className="flex size-11 items-center justify-center rounded-full border border-line bg-paper-shade/60 text-green">
              <Camera className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink">拍摄试卷或选择错题照片</p>
              <p className="text-xs text-ink-muted">
                支持四角自由框选单道错题、90° 旋转与台灯去阴影增强
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={examLocked || busy}
                data-testid="mistake-photo-camera-btn"
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera className="size-3.5" />
                <span>拍照识题</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={examLocked || busy}
                data-testid="mistake-photo-select-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="size-3.5" />
                <span>本地选图</span>
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* 裁剪与去阴影预览画布 */}
            <div className="relative flex h-[260px] w-full items-center justify-center overflow-hidden rounded border border-line-soft bg-paper-shade/70 sm:h-[300px]">
              <div
                ref={overlayRef}
                className="relative inline-flex max-h-full max-w-full touch-none select-none items-center justify-center"
                data-testid="mistake-photo-crop-stage"
              >
                <canvas
                  ref={canvasRef}
                  className="block max-h-[256px] max-w-full rounded-xs object-contain sm:max-h-[296px]"
                  aria-label="错题拍照裁剪预览"
                />

                {/* 裁剪框外四向半透明遮罩 */}
                <div
                  className="pointer-events-none absolute left-0 right-0 top-0 bg-ink/35"
                  style={{ height: `${crop.y * 100}%` }}
                />
                <div
                  className="pointer-events-none absolute bottom-0 left-0 right-0 bg-ink/35"
                  style={{ height: `${Math.max(0, (1 - crop.y - crop.height) * 100)}%` }}
                />
                <div
                  className="pointer-events-none absolute left-0 bg-ink/35"
                  style={{
                    top: `${crop.y * 100}%`,
                    height: `${crop.height * 100}%`,
                    width: `${crop.x * 100}%`,
                  }}
                />
                <div
                  className="pointer-events-none absolute right-0 bg-ink/35"
                  style={{
                    top: `${crop.y * 100}%`,
                    height: `${crop.height * 100}%`,
                    width: `${Math.max(0, (1 - crop.x - crop.width) * 100)}%`,
                  }}
                />

                {/* 墨绿自由裁剪框与四角/四边手柄 */}
                <div
                  role="region"
                  aria-label="拖动调整错题裁剪区域"
                  data-testid="mistake-photo-crop-frame"
                  className="absolute cursor-move border-2 border-green bg-green/5"
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.width * 100}%`,
                    height: `${crop.height * 100}%`,
                  }}
                  onPointerDown={(e) => handlePointerDown("move", e)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                >
                  {/* 四边拖拽条 */}
                  <div
                    className="absolute -top-1.5 left-2 right-2 h-3 cursor-ns-resize"
                    onPointerDown={(e) => handlePointerDown("n", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    className="absolute -bottom-1.5 left-2 right-2 h-3 cursor-ns-resize"
                    onPointerDown={(e) => handlePointerDown("s", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    className="absolute -left-1.5 bottom-2 top-2 w-3 cursor-ew-resize"
                    onPointerDown={(e) => handlePointerDown("w", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    className="absolute -right-1.5 bottom-2 top-2 w-3 cursor-ew-resize"
                    onPointerDown={(e) => handlePointerDown("e", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />

                  {/* 四角手柄 */}
                  <div
                    data-testid="crop-handle-nw"
                    className="absolute -left-2 -top-2 size-3.5 cursor-nwse-resize rounded-xs border-2 border-green bg-paper"
                    onPointerDown={(e) => handlePointerDown("nw", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    data-testid="crop-handle-ne"
                    className="absolute -right-2 -top-2 size-3.5 cursor-nesw-resize rounded-xs border-2 border-green bg-paper"
                    onPointerDown={(e) => handlePointerDown("ne", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    data-testid="crop-handle-sw"
                    className="absolute -bottom-2 -left-2 size-3.5 cursor-nesw-resize rounded-xs border-2 border-green bg-paper"
                    onPointerDown={(e) => handlePointerDown("sw", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  <div
                    data-testid="crop-handle-se"
                    className="absolute -bottom-2 -right-2 size-3.5 cursor-nwse-resize rounded-xs border-2 border-green bg-paper"
                    onPointerDown={(e) => handlePointerDown("se", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                </div>
              </div>
            </div>

            {/* 紧凑纸质工具栏 */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5" data-testid="mistake-photo-toolbar">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                data-testid="mistake-photo-reselect-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                重选照片
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                data-testid="mistake-photo-rotate-btn"
                onClick={handleRotate90}
              >
                <RotateCw className="size-3.5" />
                <span>旋转 90°</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-pressed={enhanceShadowRemoval}
                disabled={busy}
                data-testid="mistake-photo-deshadow-toggle"
                className={
                  enhanceShadowRemoval
                    ? "rounded-full border-green bg-green/10 text-green hover:bg-green/15"
                    : "rounded-full text-ink-muted"
                }
                onClick={() => setEnhanceShadowRemoval((prev) => !prev)}
              >
                {enhanceShadowRemoval ? <Check className="size-3.5" /> : null}
                <span>
                  {enhanceShadowRemoval ? "去阴影增强（已开启）" : "去阴影增强（已关闭）"}
                </span>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={examLocked || busy}
                data-testid="mistake-photo-recognize-btn"
                className="ml-auto bg-green text-paper hover:bg-green/90"
                onClick={() => void handleConfirmRecognize()}
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                <span>{busy ? "正在识题..." : "AI 识题预填"}</span>
              </Button>
            </div>
          </>
        )}
      </div>

      {/* 静谧虚线纸签提示 */}
      <div
        className="rounded-md border border-dashed border-line bg-paper-shade/30 px-3 py-2 text-center text-xs text-ink-muted"
        data-testid="mistake-photo-status-note"
      >
        {statusNote
          ? statusNote
          : lastCompressedKb !== null
            ? `已完成去阴影压缩（约 ${lastCompressedKb} KB），识别结果已填入右侧表单`
            : "已自动去阴影并压缩，识别结果将填入右侧表单（图片仅用于本次识别，不落盘缓存）"}
      </div>
    </div>
  );
}
