import * as SeparatorPrimitive from "@radix-ui/react-separator";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { cn } from "../../lib/utils";

export interface SeparatorProps
  extends ComponentPropsWithoutRef<typeof SeparatorPrimitive.Root> {
  dashed?: boolean;
}

export const Separator = forwardRef<
  ComponentRef<typeof SeparatorPrimitive.Root>,
  SeparatorProps
>(
  (
    { className, orientation = "horizontal", decorative = true, dashed = false, style, ...props },
    ref,
  ) => (
    <SeparatorPrimitive.Root
      ref={ref}
      decorative={decorative}
      orientation={orientation}
      style={
        dashed
          ? {
              backgroundImage:
                orientation === "horizontal"
                  ? "repeating-linear-gradient(to right, var(--ll-border-strong) 0 6px, transparent 6px 10px)"
                  : "repeating-linear-gradient(to bottom, var(--ll-border-strong) 0 6px, transparent 6px 10px)",
              ...style,
            }
          : style
      }
      className={cn(
        "shrink-0",
        dashed ? "" : "bg-[var(--ll-border)]",
        orientation === "horizontal" ? "h-px w-full" : "h-full w-px",
        className,
      )}
      {...props}
    />
  ),
);

Separator.displayName = "Separator";
