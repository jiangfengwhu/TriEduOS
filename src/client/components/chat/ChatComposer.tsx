import { Send } from "lucide-react";
import { useEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

export interface ChatScaffoldChip {
  label: string;
  prompt: string;
}

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  sendLabel: string;
  sendingLabel: string;
  hintText?: string;
  disabled?: boolean;
  sending?: boolean;
  accent?: "emerald" | "indigo" | "amber";
  scaffoldChips?: ChatScaffoldChip[];
  onSelectScaffold?: (prompt: string) => void;
  extraActions?: ReactNode;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  placeholder,
  sendLabel,
  sendingLabel,
  hintText,
  disabled = false,
  sending = false,
  accent = "emerald",
  scaffoldChips,
  onSelectScaffold,
  extraActions,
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

  function handleFormSubmit(e: FormEvent) {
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
        ? "focus:border-[#C86D2D]"
        : "focus:border-indigo-500";
  const submitBtnClass =
    accent === "emerald"
      ? "bg-emerald-600 hover:bg-emerald-700"
      : accent === "amber"
        ? "bg-[#C86D2D] hover:bg-[#6E4226]"
        : "bg-indigo-600 hover:bg-indigo-700";
  const chipClass =
    accent === "emerald"
      ? "border-emerald-200 bg-emerald-50/60 text-emerald-800 hover:bg-emerald-100/80"
      : accent === "amber"
        ? "border-[#EAE2D6] bg-[#FAF7F2] text-[#6E4226] hover:bg-[#F4EFE6]"
        : "border-indigo-200 bg-indigo-50/60 text-indigo-700 hover:bg-indigo-100/80";

  return (
    <form onSubmit={handleFormSubmit} className="border-t border-slate-100 p-4">
      {scaffoldChips && scaffoldChips.length > 0 && onSelectScaffold && (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {scaffoldChips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={disabled || sending}
              onClick={() => onSelectScaffold(chip.prompt)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${chipClass}`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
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
          className={`max-h-36 min-h-[42px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none disabled:opacity-60 ${focusBorder}`}
        />
        <div className="flex shrink-0 items-center gap-2">
          {extraActions}
          <button
            type="submit"
            disabled={disabled || sending || !value.trim()}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50 ${submitBtnClass}`}
          >
            <Send className="h-4 w-4" />
            <span>{sending ? sendingLabel : sendLabel}</span>
          </button>
        </div>
      </div>

      {hintText && <p className="mt-1.5 text-[11px] text-slate-400">{hintText}</p>}
    </form>
  );
}
