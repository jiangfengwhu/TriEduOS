import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const INPUT_INK_PARAMS: UiFrameParams = { corner: 8, tone: "pencil", subtle: true };
const INPUT_INVALID_INK_PARAMS: UiFrameParams = { corner: 8, tone: "danger", subtle: false };

export type InputSize = "xs" | "sm" | "default";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  leadingIcon?: ReactNode;
  trailingSlot?: ReactNode;
  invalid?: boolean;
  inputSize?: InputSize;
  errorMessage?: string;
  helperText?: string;
}

const INPUT_SIZE_CLASS: Record<InputSize, string> = {
  xs: "h-8 rounded-[var(--ll-radius-control)] px-2.5 text-xs",
  sm: "h-9 rounded-[var(--ll-radius-control)] px-3 text-xs",
  default: "h-[var(--ll-control-h)] rounded-[var(--ll-radius-control)] px-3.5 text-sm",
};

/**
 * Origin UI–inspired Input with crisp 1px border, semantic focus ring,
 * compact density variants, validation state, and optional leading/trailing slots.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      type = "text",
      leadingIcon,
      trailingSlot,
      invalid = false,
      inputSize = "default",
      errorMessage,
      helperText,
      id,
      "aria-describedby": ariaDescribedBy,
      ...props
    },
    ref,
  ) => {
    const isInvalid = invalid || Boolean(errorMessage);
    const feedbackId = id && (errorMessage || helperText) ? `${id}-feedback` : undefined;
    const describedBy = [ariaDescribedBy, feedbackId].filter(Boolean).join(" ") || undefined;

    const baseInputClass = cn(
      "flex w-full border bg-[var(--surface-input)] text-[var(--ll-ink)] shadow-[inset_0_1px_2px_rgba(42,36,32,0.05)] transition-[border-color,background-color,box-shadow] duration-150",
      "placeholder:text-[var(--ll-ink-muted)]",
      "hover:border-[var(--ll-border-strong)]",
      "focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus:ring-1 focus:ring-[var(--input-focus-ring)] focus-visible:outline-none",
      "disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:opacity-55",
      "read-only:bg-[var(--surface-muted)]/60",
      INPUT_SIZE_CLASS[inputSize],
      isInvalid
        ? "border-[var(--tone-danger-border)] focus:border-[var(--tone-danger-ink)]/70 focus:ring-[var(--tone-danger-border)]"
        : "border-[var(--ll-border)]",
      leadingIcon ? (inputSize === "xs" ? "pl-8" : "pl-10") : "",
      trailingSlot ? (inputSize === "xs" ? "pr-8" : "pr-11") : "",
      className,
    );

    const inputNode = (
      <div className="group/input relative flex w-full items-center">
        <UiInkFrame params={isInvalid ? INPUT_INVALID_INK_PARAMS : INPUT_INK_PARAMS}
          kind="input"
          overlay
        />
        {leadingIcon && (
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-y-0 left-0 flex items-center text-[var(--ink-muted)] transition-colors duration-150 group-focus-within/input:text-[var(--role-primary)]",
              inputSize === "xs" ? "pl-2.5" : "pl-3.5",
            )}
          >
            {leadingIcon}
          </span>
        )}
        <input
          ref={ref}
          id={id}
          type={type}
          aria-invalid={isInvalid || undefined}
          aria-describedby={describedBy}
          className={baseInputClass}
          {...props}
        />
        {trailingSlot && (
          <div className="absolute inset-y-0 right-0 flex items-center">{trailingSlot}</div>
        )}
      </div>
    );

    if (!errorMessage && !helperText) {
      return inputNode;
    }

    return (
      <div className="w-full space-y-1">
        {inputNode}
        {errorMessage ? (
          <p
            id={feedbackId}
            role="alert"
            className="text-xs font-medium text-[var(--tone-danger-ink)]"
          >
            {errorMessage}
          </p>
        ) : helperText ? (
          <p id={feedbackId} className="text-xs text-[var(--ink-muted)]">
            {helperText}
          </p>
        ) : null}
      </div>
    );
  },
);

Input.displayName = "Input";
