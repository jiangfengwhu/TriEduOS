import { forwardRef, type TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, hasError = false, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      aria-invalid={hasError || undefined}
      className={cn(
        "w-full rounded-[var(--ll-radius-control)] border bg-[var(--surface-input)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] shadow-[inset_0_1px_2px_rgba(42,36,32,0.05)] transition-colors duration-150 focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus:ring-1 focus:ring-[var(--input-focus-ring)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-55",
        hasError ? "border-[var(--tone-danger-border)]" : "border-[var(--surface-border)]",
        className,
      )}
      {...props}
    />
  );
});
