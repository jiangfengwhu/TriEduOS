import {
  createContext,
  useContext,
  useId,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";

interface TooltipContextValue {
  open: boolean;
  setOpen: (next: boolean) => void;
  tooltipId: string;
}

const TooltipContext = createContext<TooltipContextValue | null>(null);

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export interface TooltipProps {
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

export function Tooltip({ children, defaultOpen = false, className }: TooltipProps) {
  const [open, setOpen] = useState(defaultOpen);
  const tooltipId = useId();

  return (
    <TooltipContext.Provider value={{ open, setOpen, tooltipId }}>
      <span
        className={cn("relative inline-flex items-center", className)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        {children}
      </span>
    </TooltipContext.Provider>
  );
}

export function TooltipTrigger({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ctx = useContext(TooltipContext);
  return (
    <span
      aria-describedby={ctx?.open ? ctx.tooltipId : undefined}
      className={cn("inline-flex items-center", className)}
    >
      {children}
    </span>
  );
}

export interface TooltipContentProps extends HTMLAttributes<HTMLSpanElement> {
  side?: "top" | "bottom" | "left" | "right";
}

export function TooltipContent({
  side = "top",
  className,
  children,
  ...props
}: TooltipContentProps) {
  const ctx = useContext(TooltipContext);
  if (!ctx?.open) return null;

  const sideClass =
    side === "bottom"
      ? "top-full left-1/2 mt-1.5 -translate-x-1/2"
      : side === "left"
        ? "right-full top-1/2 mr-1.5 -translate-y-1/2"
        : side === "right"
          ? "left-full top-1/2 ml-1.5 -translate-y-1/2"
          : "bottom-full left-1/2 mb-1.5 -translate-x-1/2";

  return (
    <span
      id={ctx.tooltipId}
      role="tooltip"
      className={cn(
        "pointer-events-none absolute z-[65] whitespace-nowrap rounded-lg border border-[var(--surface-border)] bg-[var(--ink-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-inverse)] shadow-md",
        sideClass,
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
