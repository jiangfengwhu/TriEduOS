import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export interface SwitchProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  size?: "sm" | "md";
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(
  (
    {
      checked,
      onCheckedChange,
      disabled = false,
      size = "md",
      className,
      onClick,
      ...props
    },
    ref,
  ) => {
    const isSm = size === "sm";
    return (
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        data-state={checked ? "checked" : "unchecked"}
        disabled={disabled}
        onClick={(e) => {
          onClick?.(e);
          if (!e.defaultPrevented && !disabled) {
            onCheckedChange(!checked);
          }
        }}
        className={cn(
          "peer inline-flex shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-card)]",
          "disabled:cursor-not-allowed disabled:opacity-50",
          isSm ? "h-4.5 w-8 p-0.5" : "h-5.5 w-9.5 p-0.5",
          checked
            ? "border-[var(--role-primary-hover)] bg-[var(--role-primary)]"
            : "border-[var(--surface-border)] bg-[var(--surface-muted)]",
          className,
        )}
        {...props}
      >
        <span
          data-state={checked ? "checked" : "unchecked"}
          className={cn(
            "pointer-events-none block rounded-full bg-[var(--surface-card)] shadow-2xs ring-0 transition-transform duration-150",
            isSm ? "h-3.5 w-3.5" : "h-4 w-4",
            checked ? (isSm ? "translate-x-3.5" : "translate-x-4") : "translate-x-0",
          )}
        />
      </button>
    );
  },
);

Switch.displayName = "Switch";
