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
      className={cn("relative", overflowClass, className)}
      {...props}
    >
      {children}
    </div>
  );
}
