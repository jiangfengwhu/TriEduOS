import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "../../lib/utils";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  leadingIcon?: ReactNode;
  trailingSlot?: ReactNode;
  invalid?: boolean;
}

/**
 * Origin UI–inspired Input with crisp 1px border, semantic focus ring,
 * and optional leading icon / trailing action slot.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, type = "text", leadingIcon, trailingSlot, invalid = false, ...props }, ref) => {
    const baseInputClass = cn(
      "flex h-10.5 w-full rounded-xl border bg-[var(--surface-input)] px-3.5 text-sm text-[var(--ink-primary)] transition-[border-color,background-color,box-shadow] duration-150",
      "placeholder:text-[var(--ink-muted)]",
      "hover:border-[var(--ink-muted)]/40",
      "focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus:ring-1 focus:ring-[var(--input-focus-ring)] focus-visible:outline-none",
      "disabled:cursor-not-allowed disabled:opacity-55",
      invalid
        ? "border-[var(--tone-danger-border)] focus:border-[var(--tone-danger-ink)]/60"
        : "border-[var(--surface-border)]",
      leadingIcon ? "pl-10" : "",
      trailingSlot ? "pr-11" : "",
      className,
    );

    if (!leadingIcon && !trailingSlot) {
      return (
        <input
          ref={ref}
          type={type}
          aria-invalid={invalid || undefined}
          className={baseInputClass}
          {...props}
        />
      );
    }

    return (
      <div className="group/input relative flex items-center">
        {leadingIcon && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-[var(--ink-muted)] transition-colors duration-150 group-focus-within/input:text-[var(--role-primary)]"
          >
            {leadingIcon}
          </span>
        )}
        <input
          ref={ref}
          type={type}
          aria-invalid={invalid || undefined}
          className={baseInputClass}
          {...props}
        />
        {trailingSlot && (
          <div className="absolute inset-y-0 right-0 flex items-center">{trailingSlot}</div>
        )}
      </div>
    );
  },
);

Input.displayName = "Input";
