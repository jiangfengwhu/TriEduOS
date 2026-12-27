import { forwardRef, type TextareaHTMLAttributes } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const TEXTAREA_INK_PARAMS: UiFrameParams = { corner: 8, tone: "pencil", subtle: true };
const TEXTAREA_INVALID_INK_PARAMS: UiFrameParams = { corner: 8, tone: "danger", subtle: false };

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
  inked?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, hasError = false, inked = true, ...props },
  ref,
) {
  return (
    <div className="relative w-full">
      {inked && (
        <UiInkFrame params={hasError ? TEXTAREA_INVALID_INK_PARAMS : TEXTAREA_INK_PARAMS}
          kind="textarea"
          overlay
        />
      )}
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
    </div>
  );
});
