import { AlertCircle, ImagePlus, Send, Square, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SubmitEvent,
} from "react";
import type { Locale } from "../../../shared/types";
import {
  CHAT_IMAGE_ACCEPT_ATTR,
  DEFAULT_MAX_CHAT_IMAGE_BYTES,
  DEFAULT_MAX_CHAT_IMAGE_COUNT,
  extractImageFilesFromDataTransfer,
  formatAttachmentSize,
  readFileAsDataUrl,
  validateChatImageFile,
  type ChatImageAttachment,
} from "../../lib/chat-attachments";

export interface ChatScaffoldChip {
  label: string;
  prompt: string;
}

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  placeholder: string;
  sendLabel: string;
  sendingLabel: string;
  stopLabel?: string;
  hintText?: string;
  disabled?: boolean;
  sending?: boolean;
  accent?: "emerald" | "indigo" | "amber";
  scaffoldChips?: ChatScaffoldChip[];
  onSelectScaffold?: (prompt: string) => void;
  secondaryToolbar?: ReactNode;
  extraActions?: ReactNode;
  containerClassName?: string;
  /** 可选浮层插槽（用于渲染 `@` 跨实体联想或 `/` 斜杠指令面板） */
  popupSlot?: ReactNode;
  /** 可选外部 textarea ref，便于父组件在选中指令/实体后恢复聚焦与光标 */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** 非 IME 组合态下的按键拦截钩子，返回 true 表示已消费该按键 */
  onKeyDownIntercept?: (
    e: KeyboardEvent<HTMLTextAreaElement>,
    meta: { isComposing: boolean },
  ) => boolean;
  /** 文本或光标变更回调（附带当前 IME 组合状态） */
  onSelectionOrValueChange?: (
    value: string,
    selectionStart: number,
    meta: { isComposing: boolean },
  ) => void;
  /** IME 组合态切换回调 */
  onCompositionStateChange?: (isComposing: boolean) => void;
  /** 是否开启图片粘贴、拖拽与选择上传附件能力 */
  enableImageUpload?: boolean;
  /** 当前已附带的图片附件列表 */
  attachments?: ChatImageAttachment[];
  /** 新增通过校验的图片附件回调 */
  onAddAttachments?: (items: ChatImageAttachment[]) => void;
  /** 移除单张图片附件回调 */
  onRemoveAttachment?: (id: string) => void;
  /** 单条消息允许的最大图片附件数（默认 1） */
  maxImageAttachments?: number;
  /** 单张图片最大字节数（默认 4MB） */
  maxImageBytes?: number;
  /** 语言（用于附件校验与无障碍提示文案） */
  locale?: Locale;
  /** 联想浮层展开状态，透传至 textarea 的 aria-expanded */
  ariaExpanded?: boolean;
  /** 联想浮层 listbox 的 id，透传至 textarea 的 aria-controls */
  ariaControls?: string;
  /** 当前高亮选项的 id，透传至 textarea 的 aria-activedescendant */
  ariaActiveDescendant?: string;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  placeholder,
  sendLabel,
  sendingLabel,
  stopLabel,
  hintText,
  disabled = false,
  sending = false,
  accent = "emerald",
  scaffoldChips,
  onSelectScaffold,
  secondaryToolbar,
  extraActions,
  containerClassName,
  popupSlot,
  textareaRef: externalTextareaRef,
  onKeyDownIntercept,
  onSelectionOrValueChange,
  onCompositionStateChange,
  enableImageUpload = false,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
  maxImageAttachments = DEFAULT_MAX_CHAT_IMAGE_COUNT,
  maxImageBytes = DEFAULT_MAX_CHAT_IMAGE_BYTES,
  locale = "zh-CN",
  ariaExpanded,
  ariaControls,
  ariaActiveDescendant,
}: ChatComposerProps) {
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalTextareaRef ?? internalTextareaRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const isEn = locale === "en";
  const imageUploadEnabled = enableImageUpload && Boolean(onAddAttachments);
  const hasAttachments = attachments.length > 0;
  const canSubmit = !disabled && !sending && (Boolean(value.trim()) || hasAttachments);

  // Auto-resize textarea height based on content
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(144, Math.max(42, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [value, textareaRef]);

  async function processIncomingImageFiles(files: File[]) {
    if (!imageUploadEnabled || !onAddAttachments || disabled || sending || files.length === 0) {
      return;
    }

    setAttachmentError(null);

    const remaining = maxImageAttachments - attachments.length;
    if (remaining <= 0) {
      setAttachmentError(
        isEn
          ? `You can attach up to ${maxImageAttachments} image(s) per message. Remove an existing image first.`
          : `单条消息最多附带 ${maxImageAttachments} 张图片，请先删除当前图片后再添加。`,
      );
      return;
    }

    const candidates = files.slice(0, remaining);
    const nextItems: ChatImageAttachment[] = [];
    let firstError: string | null = null;

    if (files.length > remaining) {
      firstError = isEn
        ? `Only the first ${remaining} image(s) were attached (limit: ${maxImageAttachments}).`
        : `单条消息最多附带 ${maxImageAttachments} 张图片，已仅保留前 ${remaining} 张。`;
    }

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const file = candidates[idx];
      const validation = validateChatImageFile(file, { maxBytes: maxImageBytes, locale });
      if (!validation.ok) {
        if (!firstError) {
          firstError = validation.errorMessage ?? null;
        }
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        nextItems.push({
          id: `att_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name || (isEn ? "pasted-image.png" : "粘贴的图片.png"),
          mimeType: file.type,
          sizeBytes: file.size,
          dataUrl,
        });
      } catch {
        if (!firstError) {
          firstError = isEn
            ? "Failed to read the image file. Please try again."
            : "读取图片文件失败，请重试。";
        }
      }
    }

    if (nextItems.length > 0) {
      onAddAttachments(nextItems);
    }
    if (firstError) {
      setAttachmentError(firstError);
    }
  }

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (selected.length > 0) {
      void processIncomingImageFiles(selected);
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (!imageUploadEnabled || disabled || sending) return;
    const files = extractImageFilesFromDataTransfer(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    void processIncomingImageFiles(files);
  }

  function handleDragOver(e: DragEvent<HTMLFormElement>) {
    if (!imageUploadEnabled || disabled || sending) return;
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      if (!isDragOver) {
        setIsDragOver(true);
      }
    }
  }

  function handleDragLeave(e: DragEvent<HTMLFormElement>) {
    if (!isDragOver) return;
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLFormElement>) {
    if (!imageUploadEnabled || disabled || sending) return;
    setIsDragOver(false);
    const files = extractImageFilesFromDataTransfer(e.dataTransfer);
    if (files.length === 0) return;
    e.preventDefault();
    void processIncomingImageFiles(files);
  }

  function handleFormSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canSubmit) return;
    setAttachmentError(null);
    onSubmit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const isComposing = composingRef.current || e.nativeEvent.isComposing;
    if (isComposing) {
      return; // Never intercept or submit during Chinese/Japanese/Korean IME composition
    }
    if (onKeyDownIntercept?.(e, { isComposing })) {
      return;
    }
    if (e.key !== "Enter") return;
    if (e.shiftKey) return; // Shift+Enter inserts newline
    e.preventDefault();
    if (!canSubmit) return;
    setAttachmentError(null);
    onSubmit();
  }

  const focusBorder = "focus:border-[var(--role-primary)]";
  const submitBtnClass = "k12-btn-primary text-white";
  const chipClass =
    accent === "amber"
      ? "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
      : "border-[var(--role-border)] bg-[var(--role-soft)]/70 text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]";

  return (
    <form
      data-agent-popover-scope="true"
      onSubmit={handleFormSubmit}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative border-t border-[var(--surface-border)] bg-[var(--surface-card)] p-3 sm:p-4 transition ${
        isDragOver ? "ring-2 ring-inset ring-[var(--role-primary)] bg-[var(--role-soft)]/25" : ""
      } ${containerClassName ?? ""}`}
    >
      {popupSlot && (
        <div
          data-testid="chat-composer-popup-slot"
          className="absolute bottom-full left-3 right-3 z-30 mb-2 sm:left-4 sm:right-4"
        >
          {popupSlot}
        </div>
      )}

      {scaffoldChips && scaffoldChips.length > 0 && onSelectScaffold && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {scaffoldChips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={disabled || sending}
              onClick={() => onSelectScaffold(chip.prompt)}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${chipClass}`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      {secondaryToolbar && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
          {secondaryToolbar}
        </div>
      )}

      {hasAttachments && (
        <div
          data-testid="chat-attachment-preview-bar"
          className="mb-2 flex flex-wrap items-center gap-2"
        >
          {attachments.map((att) => (
            <div
              key={att.id}
              data-testid={`chat-attachment-item-${att.id}`}
              className="group relative flex items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] p-1.5 pr-7"
            >
              <img
                src={att.dataUrl}
                alt={att.name}
                className="h-11 w-11 shrink-0 rounded-lg border border-[var(--surface-border)] object-cover"
              />
              <div className="min-w-0 max-w-[160px]">
                <p className="truncate text-xs font-medium text-[var(--ink-primary)]">
                  {att.name}
                </p>
                <p className="text-[10px] text-[var(--ink-muted)]">
                  {formatAttachmentSize(att.sizeBytes)}
                </p>
              </div>
              {onRemoveAttachment && (
                <button
                  type="button"
                  data-testid={`chat-attachment-remove-${att.id}`}
                  disabled={disabled || sending}
                  onClick={() => {
                    setAttachmentError(null);
                    onRemoveAttachment(att.id);
                  }}
                  aria-label={isEn ? `Remove ${att.name}` : `移除图片 ${att.name}`}
                  className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--surface-card)] text-[var(--ink-secondary)] shadow-sm ring-1 ring-[var(--surface-border)] transition hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {attachmentError && (
        <div
          role="alert"
          data-testid="chat-attachment-error"
          className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-1.5 text-xs text-[var(--tone-danger-ink)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{attachmentError}</span>
          </span>
          <button
            type="button"
            onClick={() => setAttachmentError(null)}
            aria-label={isEn ? "Dismiss error" : "关闭提示"}
            className="rounded p-0.5 transition hover:opacity-75"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex items-end gap-2">
        {imageUploadEnabled && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept={CHAT_IMAGE_ACCEPT_ATTR}
              multiple={maxImageAttachments > 1}
              onChange={handleFileInputChange}
              data-testid="chat-image-file-input"
              className="hidden"
            />
            <button
              type="button"
              data-testid="chat-image-upload-btn"
              disabled={disabled || sending}
              onClick={() => fileInputRef.current?.click()}
              title={
                isEn
                  ? "Upload image (PNG/JPEG/WebP, or paste / drag & drop)"
                  : "上传图片（支持 PNG/JPEG/WebP，可直接粘贴或拖拽）"
              }
              aria-label={isEn ? "Upload image attachment" : "上传图片附件"}
              className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)]/70 hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ImagePlus className="h-4 w-4" />
            </button>
          </>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          aria-expanded={ariaExpanded}
          aria-controls={ariaControls}
          aria-activedescendant={ariaActiveDescendant}
          onChange={(e) => {
            const nextVal = e.target.value;
            const caret = e.target.selectionStart ?? nextVal.length;
            const isComposing =
              composingRef.current ||
              Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing);
            onChange(nextVal);
            onSelectionOrValueChange?.(nextVal, caret, { isComposing });
          }}
          onSelect={(e) => {
            const el = e.currentTarget;
            onSelectionOrValueChange?.(el.value, el.selectionStart ?? el.value.length, {
              isComposing: composingRef.current,
            });
          }}
          onKeyUp={(e) => {
            if (composingRef.current || e.nativeEvent.isComposing) return;
            const el = e.currentTarget;
            onSelectionOrValueChange?.(el.value, el.selectionStart ?? el.value.length, {
              isComposing: false,
            });
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onCompositionStart={() => {
            composingRef.current = true;
            onCompositionStateChange?.(true);
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            onCompositionStateChange?.(false);
            const el = e.currentTarget;
            onSelectionOrValueChange?.(el.value, el.selectionStart ?? el.value.length, {
              isComposing: false,
            });
          }}
          placeholder={placeholder}
          disabled={disabled || sending}
          className={`max-h-36 min-h-[42px] min-w-0 flex-1 resize-none rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:opacity-60 ${focusBorder}`}
        />
        <div className="flex shrink-0 items-center gap-1.5">
          {extraActions}
          {sending && onStop ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:opacity-90"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>{stopLabel ?? sendingLabel}</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSubmit}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 sm:px-4 ${submitBtnClass}`}
            >
              <Send className="h-4 w-4" />
              <span>{sending ? sendingLabel : sendLabel}</span>
            </button>
          )}
        </div>
      </div>

      {hintText && <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">{hintText}</p>}
    </form>
  );
}
