import { Send, Square } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type SubmitEvent } from "react";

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
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  // Auto-resize textarea height based on content
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(144, Math.max(42, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [value]);

  function handleFormSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || sending || !value.trim()) return;
    onSubmit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter") return;
    if (e.shiftKey) return; // Shift+Enter inserts newline
    if (composingRef.current || e.nativeEvent.isComposing) {
      return; // Never submit during Chinese/Japanese/Korean IME composition
    }
    e.preventDefault();
    if (disabled || sending || !value.trim()) return;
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
      onSubmit={handleFormSubmit}
      className={`border-t border-[var(--surface-border)] bg-[var(--surface-card)] p-3 sm:p-4 ${containerClassName ?? ""}`}
    >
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

      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          placeholder={placeholder}
          disabled={disabled || sending}
          className={`max-h-36 min-h-[42px] min-w-0 flex-1 resize-none rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60 ${focusBorder}`}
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
              disabled={disabled || sending || !value.trim()}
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
