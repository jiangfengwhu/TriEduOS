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
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return; // Never submit during Chinese/Japanese/Korean IME composition
    }
    e.preventDefault();
    if (disabled || sending || !value.trim()) return;
    onSubmit();
  }

  const focusBorder =
    accent === "emerald"
      ? "focus:border-emerald-500"
      : accent === "amber"
        ? "focus:border-[var(--role-primary)]"
        : "focus:border-indigo-500";
  const submitBtnClass =
    accent === "emerald"
      ? "bg-emerald-600 hover:bg-emerald-700"
      : accent === "amber"
        ? "bg-[var(--role-primary)] hover:bg-[var(--parent-accent-hover)]"
        : "bg-indigo-600 hover:bg-indigo-700";
  const chipClass =
    accent === "emerald"
      ? "border-emerald-200 bg-emerald-50/60 text-emerald-800 hover:bg-emerald-100/80"
      : accent === "amber"
        ? "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
        : "border-indigo-200 bg-indigo-50/60 text-indigo-700 hover:bg-indigo-100/80";

  return (
    <form
      onSubmit={handleFormSubmit}
      className={`border-t border-slate-100 p-3 sm:p-4 ${containerClassName ?? ""}`}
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
          className={`max-h-36 min-h-[42px] min-w-0 flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60 ${focusBorder}`}
        />
        <div className="flex shrink-0 items-center gap-1.5">
          {extraActions}
          {sending && onStop ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>{stopLabel ?? sendingLabel}</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={disabled || sending || !value.trim()}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50 sm:px-4 ${submitBtnClass}`}
            >
              <Send className="h-4 w-4" />
              <span>{sending ? sendingLabel : sendLabel}</span>
            </button>
          )}
        </div>
      </div>

      {hintText && <p className="mt-1.5 text-[11px] text-slate-400">{hintText}</p>}
    </form>
  );
}
