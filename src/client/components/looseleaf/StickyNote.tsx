import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export type StickyNoteColor = "yellow" | "green" | "orange" | "blue" | "pink";

export interface StickyNoteProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  color?: StickyNoteColor;
  tape?: boolean;
  title?: ReactNode;
  children?: ReactNode;
}

const COLOR_CLASSES: Record<StickyNoteColor, string> = {
  yellow: "bg-[var(--ll-sticky-yellow)] border-[var(--ll-sticky-yellow-border)]",
  green: "bg-[var(--ll-sticky-green)] border-[var(--ll-sticky-green-border)]",
  orange: "bg-[var(--ll-sticky-orange)] border-[var(--ll-sticky-orange-border)]",
  blue: "bg-[var(--ll-sticky-blue)] border-[var(--ll-sticky-blue-border)]",
  pink: "bg-[var(--ll-sticky-pink)] border-[var(--ll-sticky-pink-border)]",
};

export function StickyNote({
  color = "yellow",
  tape = true,
  title,
  className,
  children,
  ...rest
}: StickyNoteProps) {
  return (
    <div
      data-looseleaf-sticky={color}
      className={cn(
        "ll-sticky relative border p-4 text-sm leading-relaxed text-[var(--ll-ink)]",
        COLOR_CLASSES[color],
        tape && "pt-5",
        className,
      )}
      {...rest}
    >
      {tape && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-2 left-1/2 h-4 w-14 -translate-x-1/2 rounded-[2px] border border-[var(--ll-tape-border)] bg-[var(--ll-tape)]"
        />
      )}
      {title && <div className="mb-1.5 text-xs font-semibold text-[var(--ll-ink)]">{title}</div>}
      <div>{children}</div>
    </div>
  );
}
