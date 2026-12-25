import { ChevronDown } from "lucide-react";
import { forwardRef, type SelectHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  options?: readonly SelectOption[];
  placeholder?: string;
  selectSize?: "sm" | "md";
  wrapperClassName?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      className,
      wrapperClassName,
      options,
      placeholder,
      selectSize = "md",
      children,
      disabled,
      ...props
    },
    ref,
  ) => (
    <div className={cn("relative inline-flex w-full items-center", wrapperClassName)}>
      <select
        ref={ref}
        disabled={disabled}
        className={cn(
          "w-full appearance-none rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] pr-9 text-[var(--ink-primary)] transition-colors duration-150",
          "hover:border-[var(--role-border)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--surface-card)]",
          "disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:opacity-55",
          selectSize === "sm" ? "h-8 pl-2.5 text-xs" : "h-10 pl-3.5 text-sm",
          className,
        )}
        {...props}
      >
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options
          ? options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))
          : children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--ink-muted)]"
      />
    </div>
  ),
);

Select.displayName = "Select";
