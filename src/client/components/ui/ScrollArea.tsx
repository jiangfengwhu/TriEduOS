import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  orientation?: "vertical" | "horizontal" | "both";
  children?: ReactNode;
}

export function ScrollArea({
  orientation = "vertical",
  className,
  children,
  ...props
}: ScrollAreaProps) {
  const overflowClass =
    orientation === "horizontal"
      ? "overflow-x-auto overflow-y-hidden"
      : orientation === "both"
        ? "overflow-auto"
        : "overflow-y-auto overflow-x-hidden";

  return (
    <div
      data-looseleaf-scroll-area={orientation}
      className={cn(
        "k12-scroll-area ll-scroll-area relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
        overflowClass,
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
