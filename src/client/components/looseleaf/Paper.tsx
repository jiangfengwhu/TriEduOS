import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export type PaperVariant = "plain" | "ruled" | "graph" | "pad" | "kraft";
export type PaperElevation = "paper" | "slip" | "card" | "flat";

export interface PaperProps extends HTMLAttributes<HTMLDivElement> {
  variant?: PaperVariant;
  elevation?: PaperElevation;
  punchedMargin?: boolean;
  children?: ReactNode;
}

const VARIANT_CLASSES: Record<PaperVariant, string> = {
  plain: "ll-paper",
  ruled: "ll-paper-ruled",
  graph: "ll-paper-graph",
  pad: "ll-paper-pad border rounded-[var(--ll-radius-paper)]",
  kraft: "ll-paper-kraft",
};

const ELEVATION_CLASSES: Record<PaperElevation, string> = {
  paper: "shadow-[var(--ll-shadow-paper)]",
  slip: "shadow-[var(--ll-shadow-slip)]",
  card: "shadow-[var(--ll-shadow-card)]",
  flat: "shadow-none",
};

export function Paper({
  variant = "plain",
  elevation = "paper",
  punchedMargin = false,
  className,
  children,
  ...rest
}: PaperProps) {
  return (
    <div
      data-looseleaf-paper={variant}
      className={cn(
        VARIANT_CLASSES[variant],
        ELEVATION_CLASSES[elevation],
        punchedMargin && "ll-punched-margin pl-12",
        className,
      )}
      {...rest}
    >
      {punchedMargin && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-4 left-2.5 flex flex-col justify-between"
        >
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
        </span>
      )}
      {children}
    </div>
  );
}
