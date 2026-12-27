import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export type StampTone = "red" | "green" | "blue" | "amber" | "ink";

export interface StampProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StampTone;
  children?: ReactNode;
}

const TONE_CLASSES: Record<StampTone, string> = {
  red: "border-[var(--ll-stamp-red)] bg-[var(--ll-stamp-red-bg)] text-[var(--ll-stamp-red)]",
  green: "border-[var(--ll-stamp-green)] bg-[var(--ll-stamp-green-bg)] text-[var(--ll-stamp-green)]",
  blue: "border-[var(--ll-stamp-blue)] bg-[var(--ll-stamp-blue-bg)] text-[var(--ll-stamp-blue)]",
  amber: "border-[var(--ll-stamp-amber)] bg-[var(--ll-stamp-amber-bg)] text-[var(--ll-stamp-amber)]",
  ink: "border-[var(--ll-border-strong)] bg-[var(--ll-paper-2)] text-[var(--ll-ink-soft)]",
};

export function Stamp({ tone = "red", className, children, ...rest }: StampProps) {
  return (
    <span
      data-looseleaf-stamp={tone}
      className={cn("ll-stamp px-2 py-0.5 text-xs", TONE_CLASSES[tone], className)}
      {...rest}
    >
      {children}
    </span>
  );
}
