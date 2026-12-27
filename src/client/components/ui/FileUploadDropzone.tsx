import { AlertCircle, FileUp, Loader2, RotateCcw, Upload, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import type { StorageObjectSummary } from "../../../shared/types";
import {
  formatAllowedExtensionsLabel,
  formatUploadSize,
  getUploadRule,
  validateUploadFile,
  type StorageCategory,
  type UploadValidationResult,
} from "../../../shared/upload-rules";
import { useI18n } from "../../i18n/context";
import type { TranslationDictionary } from "../../i18n/types";
import { uploadStorageFile } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { isAbortError } from "../../lib/useAsyncResource";

const DROPZONE_IDLE_INK: UiFrameParams = { corner: 10, tone: "pencil", dashed: true, subtle: true };
const DROPZONE_ACTIVE_INK: UiFrameParams = { corner: 10, tone: "focus", dashed: true, subtle: false };
const DROPZONE_PROGRESS_INK: UiFrameParams = { corner: 10, tone: "focus", subtle: true };

export function formatUploadValidationError(
  result: UploadValidationResult,
  category: StorageCategory,
  t: TranslationDictionary,
): string {
  if (result.reason === "empty_file") {
    return t.upload.emptyFileError;
  }
  if (result.reason === "file_too_large") {
    const rule = getUploadRule(category);
    const maxSize = formatUploadSize(result.maxBytes ?? rule.maxBytes);
    const actualSize = formatUploadSize(result.actualBytes ?? 0);
    return t.upload.fileTooLargeError
      .replace("{maxSize}", maxSize)
      .replace("{actualSize}", actualSize);
  }
  const formats = formatAllowedExtensionsLabel(category);
  return t.upload.unsupportedTypeError.replace("{formats}", formats);
}

export interface FileUploadDropzoneUploadHelpers {
  onProgress: (percent: number) => void;
  signal: AbortSignal;
}

export interface FileUploadDropzoneProps {
  category: StorageCategory;
  scopeId: string;
  onUploaded: (result: { object: StorageObjectSummary; file: File }) => void | Promise<void>;
  onUploadFile?: (
    file: File,
    helpers: FileUploadDropzoneUploadHelpers,
  ) => Promise<{ object: StorageObjectSummary }>;
  onError?: (message: string | null) => void;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
  label?: string;
  hint?: string;
  className?: string;
  testId?: string;
}

type UploadPhase = "idle" | "uploading" | "error" | "cancelled";

export function FileUploadDropzone({
  category,
  scopeId,
  onUploaded,
  onUploadFile,
  onError,
  onUploadingChange,
  disabled = false,
  compact = false,
  label,
  hint,
  className = "",
  testId,
}: FileUploadDropzoneProps) {
  const { t } = useI18n();
  const rule = getUploadRule(category);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef(0);

  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const [progress, setProgress] = useState(0);
  const [activeFile, setActiveFile] = useState<File | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const reportError = useCallback(
    (msg: string | null) => {
      setErrorMessage(msg);
      onError?.(msg);
    },
    [onError],
  );

  const startUpload = useCallback(
    async (file: File) => {
      if (disabled) return;

      const validation = validateUploadFile(file, category);
      if (!validation.valid) {
        const msg = formatUploadValidationError(validation, category, t);
        setActiveFile(null);
        setPhase("error");
        setProgress(0);
        reportError(msg);
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setActiveFile(file);
      setPhase("uploading");
      setProgress(0);
      reportError(null);
      onUploadingChange?.(true);

      try {
        const uploader = onUploadFile
          ? onUploadFile(file, {
              onProgress: (pct) => setProgress(pct),
              signal: controller.signal,
            })
          : uploadStorageFile({
              file,
              category,
              scopeId,
              onProgress: (pct) => setProgress(pct),
              signal: controller.signal,
            });

        const res = await uploader;
        if (controller.signal.aborted) {
          return;
        }
        setProgress(100);
        await onUploaded({ object: res.object, file });
        setPhase("idle");
        setActiveFile(null);
        setProgress(0);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) {
          setPhase("cancelled");
          setProgress(0);
          return;
        }
        const msg = getLocalizedErrorMessage(err, t, t.errors.UPLOAD_ERROR);
        setPhase("error");
        reportError(msg);
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        onUploadingChange?.(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [category, disabled, onUploadFile, onUploaded, onUploadingChange, reportError, scopeId, t],
  );

  const handleCancel = useCallback(() => {
    abortControllerRef.current?.abort();
    setPhase("cancelled");
    setProgress(0);
  }, []);

  const handleRetry = useCallback(() => {
    if (!activeFile || disabled) return;
    void startUpload(activeFile);
  }, [activeFile, disabled, startUpload]);

  const openFilePicker = useCallback(() => {
    if (disabled || phase === "uploading") return;
    fileInputRef.current?.click();
  }, [disabled, phase]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openFilePicker();
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled || phase === "uploading") return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled || phase === "uploading") return;
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (disabled || phase === "uploading") return;
    const dropped = e.dataTransfer?.files?.[0];
    if (dropped) {
      void startUpload(dropped);
    }
  };

  const defaultFormatsHint = t.upload.formatsLimitHint
    .replace("{formats}", formatAllowedExtensionsLabel(category))
    .replace("{maxSize}", formatUploadSize(rule.maxBytes));

  const primaryLabel =
    label ?? (compact ? t.upload.dropzoneCompactHint : t.upload.dropzoneHint);
  const secondaryHint = hint ?? defaultFormatsHint;
  const isUploading = phase === "uploading";

  return (
    <div className={`space-y-2 ${className}`} data-testid={testId}>
      <input
        ref={fileInputRef}
        type="file"
        accept={rule.accept}
        disabled={disabled || isUploading}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          if (picked) {
            void startUpload(picked);
          }
          e.target.value = "";
        }}
        className="hidden"
      />

      {isUploading && activeFile ? (
        <div
          className="ll-paper relative rounded-[var(--ll-radius-card)] border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-3 text-xs shadow-[var(--ll-shadow-card)]"
          role="status"
          aria-live="polite"
        >
          <UiInkFrame params={DROPZONE_PROGRESS_INK} kind="dropzone-progress" overlay />
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 font-medium text-[var(--ll-ink)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--role-primary)]" />
              <span className="truncate">
                {t.upload.uploadingLabel}: {activeFile.name}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="font-semibold text-[var(--role-soft-ink)] tabular-nums">
                {progress}%
              </span>
              <button
                type="button"
                onClick={handleCancel}
                className="ll-pressable inline-flex items-center gap-1 rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ll-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
              >
                <X className="h-3 w-3" />
                <span>{t.upload.cancelBtn}</span>
              </button>
            </div>
          </div>
          <div
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ll-paper-2)]"
            role="progressbar"
            aria-label={t.upload.progressAriaLabel}
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full rounded-full bg-[var(--role-primary)] transition-[width] duration-150"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      ) : (
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled}
          aria-label={primaryLabel}
          onClick={openFilePicker}
          onKeyDown={handleKeyDown}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`ll-pressable group relative flex cursor-pointer rounded-[var(--ll-radius-card)] border border-dashed transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-1 ${
            compact
              ? "items-center justify-between gap-2.5 px-3 py-2 text-left"
              : "flex-col items-center justify-center px-4 py-4 compact:py-3 calm:py-6 text-center"
          } ${
            disabled
              ? "cursor-not-allowed border-[var(--ll-border)] bg-[var(--ll-paper-2)] opacity-60"
              : isDragging
                ? "border-[var(--role-primary)] bg-[var(--role-soft)] shadow-[var(--ll-shadow-card)]"
                : "border-[var(--ll-border-strong)] bg-[var(--ll-paper-note)] hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)]/60"
          }`}
        >
          <UiInkFrame
            params={isDragging ? DROPZONE_ACTIVE_INK : DROPZONE_IDLE_INK}
            kind="dropzone"
            overlay
          />
          {compact ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                {isDragging ? (
                  <FileUp className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
                ) : (
                  <Upload className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-[var(--ll-ink)]">
                    {isDragging ? t.upload.dragActiveHint : primaryLabel}
                  </p>
                  <p className="truncate text-xs text-[var(--ll-ink-muted)]">{secondaryHint}</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)] tabular-nums">
                {formatUploadSize(rule.maxBytes)}
              </span>
            </>
          ) : (
            <>
              {isDragging ? (
                <FileUp className="h-5 w-5 text-[var(--role-primary)]" />
              ) : (
                <Upload className="h-5 w-5 text-[var(--role-primary)]" />
              )}
              <p className="mt-1.5 text-xs font-semibold text-[var(--ll-ink)]">
                {isDragging ? t.upload.dragActiveHint : primaryLabel}
              </p>
              <p className="mt-0.5 text-xs text-[var(--ll-ink-muted)]">{secondaryHint}</p>
            </>
          )}
        </div>
      )}

      {(phase === "error" || phase === "cancelled") && (errorMessage || phase === "cancelled") && (
        <div
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--ll-radius-control)] border px-3 py-2 text-xs shadow-[var(--ll-shadow-hair)] ${
            phase === "cancelled"
              ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
              : "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
          }`}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">
              {phase === "cancelled" ? t.upload.cancelledNotice : errorMessage}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {activeFile && (
              <button
                type="button"
                onClick={handleRetry}
                className="ll-pressable inline-flex items-center gap-1 rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                <span>{t.upload.retryBtn}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setPhase("idle");
                setActiveFile(null);
                reportError(null);
              }}
              aria-label={t.common.dismiss}
              className="rounded-md p-1 text-current opacity-80 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
