import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export type IndexCardRibbon = "pen" | "accent" | "green" | "amber" | "red";

export interface IndexCardProps extends HTMLAttributes<HTMLDivElement> {
  ribbon?: IndexCardRibbon;
  ruled?: boolean;
  header?: ReactNode;
  children?: ReactNode;
}

const RIBBON_CLASSES: Record<IndexCardRibbon, string> = {
  pen: "bg-[var(--ll-pen)]",
  accent: "bg-[var(--ll-accent)]",
  green: "bg-[var(--ll-stamp-green)]",
  amber: "bg-[var(--ll-stamp-amber)]",
  red: "bg-[var(--ll-stamp-red)]",
};

export function IndexCard({
  ribbon = "pen",
  ruled = true,
  header,
  className,
  children,
  ...rest
}: IndexCardProps) {
  return (
    <div
      data-looseleaf-index-card={ribbon}
      className={cn(
        "relative overflow-hidden rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] shadow-[var(--ll-shadow-card)] text-[var(--ll-ink)]",
        ruled ? "ll-index-card" : "bg-[var(--ll-paper-index)]",
        className,
      )}
      {...rest}
    >
      <div aria-hidden="true" className={cn("h-1.5 w-full", RIBBON_CLASSES[ribbon])} />
      {header && (
        <div className="border-b border-[var(--ll-border-subtle)] bg-[var(--ll-paper-note)]/85 px-4 py-2.5">
          {header}
        </div>
      )}
      <div className="p-[var(--ll-space-card-pad)]">{children}</div>
    </div>
  );
}
