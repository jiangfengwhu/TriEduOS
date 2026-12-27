import { useCallback, useEffect, useState } from "react";
import Cropper, { type Area, type MediaSize } from "react-easy-crop";
import {
  Camera,
  Check,
  Crop,
  Loader2,
  RotateCw,
  Sparkles,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import {
  processCapturedPhoto,
  type CropAreaPixels,
  type ProcessedPhotoResult,
} from "../../lib/image-preprocess";
import { Dialog } from "./Dialog";

type AspectPresetKey = "free" | "4:3" | "3:4" | "16:9";

const ASPECT_PRESETS: Array<{ key: AspectPresetKey; labelZh: string; labelEn: string; value?: number }> = [
  { key: "free", labelZh: "自由比例", labelEn: "Free" },
  { key: "4:3", labelZh: "4:3", labelEn: "4:3", value: 4 / 3 },
  { key: "3:4", labelZh: "3:4", labelEn: "3:4", value: 3 / 4 },
  { key: "16:9", labelZh: "16:9", labelEn: "16:9", value: 16 / 9 },
];

interface PhotoCaptureModalProps {
  open: boolean;
  locale: "zh-CN" | "en";
  title?: string;
  initialFile?: File | null;
  onClose: () => void;
  onConfirm: (result: ProcessedPhotoResult) => void | Promise<void>;
}

export function PhotoCaptureModal({
  open,
  locale,
  title,
  initialFile,
  onClose,
  onConfirm,
}: PhotoCaptureModalProps) {
  // Focus trap, Escape & backdrop handled by Radix Dialog
  const isZh = locale === "zh-CN";
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("mistake-photo.jpg");
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [aspectPreset, setAspectPreset] = useState<AspectPresetKey>("free");
  const [freeAspect, setFreeAspect] = useState<number>(4 / 3);
  const [naturalAspect, setNaturalAspect] = useState<number>(4 / 3);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<CropAreaPixels | null>(null);
  const [enhanceShadowRemoval, setEnhanceShadowRemoval] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setImageSrc(null);
      setZoom(1);
      setRotation(0);
      setCrop({ x: 0, y: 0 });
      setAspectPreset("free");
      setFreeAspect(4 / 3);
      setNaturalAspect(4 / 3);
      setCroppedAreaPixels(null);
      setError(null);
      return;
    }
    if (initialFile) {
      const reader = new FileReader();
      reader.onload = () => {
        setImageSrc(String(reader.result ?? ""));
        setFileName(initialFile.name || "photo.jpg");
      };
      reader.readAsDataURL(initialFile);
    }
  }, [open, initialFile]);

  const onMediaLoaded = useCallback((mediaSize: MediaSize) => {
    if (mediaSize.naturalWidth > 0 && mediaSize.naturalHeight > 0) {
      const ratio = Math.max(0.4, Math.min(2.5, mediaSize.naturalWidth / mediaSize.naturalHeight));
      setNaturalAspect(ratio);
      setFreeAspect(ratio);
    }
  }, []);

  const effectiveAspect = (() => {
    if (aspectPreset === "free") {
      return freeAspect;
    }
    const found = ASPECT_PRESETS.find((p) => p.key === aspectPreset);
    return found?.value ?? 4 / 3;
  })();

  const handleRotate = () => {
    setRotation((r) => {
      const next = (r + 90) % 360;
      if (aspectPreset === "free") {
        setFreeAspect((prev) => Math.max(0.4, Math.min(2.5, Number((1 / prev).toFixed(2)))));
      }
      return next;
    });
  };

  const onCropComplete = useCallback((_area: Area, pixels: Area) => {
    setCroppedAreaPixels(pixels);
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError(isZh ? "请选择 PNG、JPG 或 WebP 图片文件" : "Please select a PNG, JPG, or WebP image");
      return;
    }
    setError(null);
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setImageSrc(String(reader.result ?? ""));
      setZoom(1);
      setRotation(0);
      setCrop({ x: 0, y: 0 });
    };
    reader.readAsDataURL(file);
  };

  const handleConfirm = async () => {
    if (!imageSrc) return;
    setProcessing(true);
    setError(null);
    try {
      const result = await processCapturedPhoto({
        imageSrc,
        cropPixels: croppedAreaPixels,
        rotation,
        enhanceShadowRemoval,
        filename: fileName,
      });
      await onConfirm(result);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isZh
            ? "图片处理失败，请重试"
            : "Failed to process image, please try again",
      );
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel={title || (isZh ? "拍照裁剪与去阴影增强" : "Photo Crop & Enhance")}
      maxWidthClassName="max-w-2xl"
      panelClassName="ll-paper-slip flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] shadow-[var(--ll-shadow-slip)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-2"
    >
        <div className="flex items-center justify-between border-b border-[var(--ll-border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Camera className="h-5 w-5 text-[var(--role-soft-ink)]" />
            <h3 className="text-base font-semibold text-[var(--ll-ink)]">
              {title || (isZh ? "拍照裁剪与去阴影增强" : "Crop, Enhance & Compress Photo")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--ll-radius-control)] p-1.5 text-[var(--ll-ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ll-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
            aria-label={isZh ? "关闭" : "Close"}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="k12-scroll-area ll-scroll-area flex-1 overflow-y-auto p-5">
          {!imageSrc ? (
            <label className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-[var(--ll-radius-paper)] border-2 border-dashed border-[var(--ll-border-strong)] bg-[var(--ll-paper-note)] px-6 py-14 text-center transition hover:border-[var(--role-primary)] hover:bg-[var(--role-soft)]/60">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <Upload className="h-6 w-6" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[var(--ll-ink)]">
                  {isZh ? "点击拍照或从相册选择题目照片" : "Take a photo or choose an image"}
                </p>
                <p className="mt-1 text-xs text-[var(--ll-ink-muted)]">
                  {isZh
                    ? "支持自动裁剪、90° 旋转、去阴影提亮并压缩至 ≤400KB（不卡顿）"
                    : "Supports crop, 90° rotation, shadow removal & Web Worker compression (≤400KB)"}
                </p>
              </div>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                capture="environment"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          ) : (
            <div className="space-y-4">
              <div className="relative h-80 w-full overflow-hidden rounded-[var(--ll-radius-card)] border border-[var(--ll-border-strong)] bg-[rgb(var(--ll-shade)/0.95)]">
                <div
                  className="h-full w-full"
                  style={{
                    filter: enhanceShadowRemoval
                      ? "contrast(1.18) brightness(1.08)"
                      : "none",
                  }}
                >
                  <Cropper
                    image={imageSrc}
                    crop={crop}
                    zoom={zoom}
                    rotation={rotation}
                    aspect={effectiveAspect}
                    onCropChange={setCrop}
                    onZoomChange={setZoom}
                    onMediaLoaded={onMediaLoaded}
                    onCropComplete={onCropComplete}
                  />
                </div>
              </div>

              {/* Aspect Ratio Presets + Free Ratio Slider */}
              <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                    <Crop className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                    <span>{isZh ? "裁剪比例" : "Crop Ratio"}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ASPECT_PRESETS.map((preset) => {
                      const active = aspectPreset === preset.key;
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => {
                            setAspectPreset(preset.key);
                            if (preset.key === "free") {
                              const rotNatural =
                                rotation % 180 === 0
                                  ? naturalAspect
                                  : Math.max(0.4, Math.min(2.5, 1 / naturalAspect));
                              setFreeAspect(Number(rotNatural.toFixed(2)));
                            }
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                            active
                              ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                              : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                          }`}
                        >
                          {isZh ? preset.labelZh : preset.labelEn}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {aspectPreset === "free" && (
                  <div className="flex items-center gap-2 pt-1">
                    <span className="shrink-0 text-xs text-[var(--ink-muted)]">
                      {isZh ? "竖版" : "Tall"}
                    </span>
                    <input
                      type="range"
                      min={0.4}
                      max={2.5}
                      step={0.05}
                      value={freeAspect}
                      onChange={(e) => setFreeAspect(Number(e.target.value))}
                      aria-label={isZh ? "自由调整裁剪宽高比" : "Adjust free crop aspect ratio"}
                      className="flex-1 accent-[var(--role-primary)]"
                    />
                    <span className="shrink-0 text-xs text-[var(--ink-muted)]">
                      {isZh ? "横版" : "Wide"}
                    </span>
                    <span className="w-11 text-right text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                      {freeAspect.toFixed(2)}
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2">
                  <ZoomIn className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                  <span className="text-xs font-medium text-[var(--ink-secondary)]">
                    {isZh ? "缩放" : "Zoom"}
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.1}
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="flex-1 accent-[var(--role-primary)]"
                  />
                  <span className="w-9 text-right text-xs text-[var(--ink-muted)]">
                    {zoom.toFixed(1)}x
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleRotate}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    <RotateCw className="h-4 w-4" />
                    {isZh ? "旋转 90°" : "Rotate 90°"}
                  </button>

                  <button
                    type="button"
                    onClick={() => setEnhanceShadowRemoval((v) => !v)}
                    className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                      enhanceShadowRemoval
                        ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <Sparkles className="h-4 w-4" />
                    {isZh
                      ? enhanceShadowRemoval
                        ? "去阴影增强：开"
                        : "去阴影增强：关"
                      : enhanceShadowRemoval
                        ? "Shadow Removal: ON"
                        : "Shadow Removal: OFF"}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
                <label className="cursor-pointer font-medium text-[var(--role-soft-ink)] hover:underline">
                  {isZh ? "重新选择图片" : "Choose another image"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    capture="environment"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
                <span>
                  {isZh
                    ? "保存时自动压缩为 WebP/JPEG (≤400KB)"
                    : "Auto-compressed to WebP/JPEG (≤400KB) on save"}
                </span>
              </div>
            </div>
          )}

          {error && (
            <div className="mt-3 rounded-[var(--ll-radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--ll-border-subtle)] bg-[var(--ll-paper-2)]/70 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={processing}
            className="ll-pressable rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-4 py-2 text-sm font-medium text-[var(--ll-ink-soft)] hover:bg-[var(--surface-hover)] hover:text-[var(--ll-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] disabled:opacity-50 cursor-pointer"
          >
            {isZh ? "取消" : "Cancel"}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!imageSrc || processing}
            className="ll-pressable k12-btn-primary inline-flex items-center gap-1.5 rounded-[var(--ll-radius-control)] px-4 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] disabled:opacity-50 cursor-pointer"
          >
            {processing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {isZh ? "增强压缩中..." : "Processing..."}
              </>
            ) : (
              <>
                <Check className="h-4 w-4" />
                {isZh ? "确认并使用照片" : "Confirm & Use Photo"}
              </>
            )}
          </button>
        </div>
    </Dialog>
  );
}
