"use client";

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import type { HTMLAttributes, ReactNode } from "react";
import { InkLayer } from "@client/lib/ink";
import { stickyNoteRecipe } from "@client/lib/ink/recipes/sticky-note-ink";
import { cn } from "@client/lib/utils";
import { Tape } from "./Tape";

export type StickyNoteColor = "yellow" | "green" | "orange" | "blue" | "pink";

export interface StickyNoteProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  color?: StickyNoteColor;
  tape?: boolean;
  title?: ReactNode;
  checkable?: boolean;
  checked?: boolean;
  seed?: string | number;
  children?: ReactNode;
}

const COLOR_CLASSES: Record<StickyNoteColor, string> = {
  yellow: "bg-[var(--ll-sticky-yellow)] border-[var(--ll-sticky-yellow-border)]",
  green: "bg-[var(--ll-sticky-green)] border-[var(--ll-sticky-green-border)]",
  orange: "bg-[var(--ll-sticky-orange)] border-[var(--ll-sticky-orange-border)]",
  blue: "bg-[var(--ll-sticky-blue)] border-[var(--ll-sticky-blue-border)]",
  pink: "bg-[var(--ll-sticky-pink)] border-[var(--ll-sticky-pink-border)]",
};

const EMPTY_PARAMS: Record<string, never> = {};

export function StickyNote({
  color = "yellow",
  tape = true,
  title,
  checkable = false,
  checked = false,
  seed,
  className,
  children,
  ...rest
}: StickyNoteProps) {
  return (
    <div
      data-slot="sticky-note"
      data-looseleaf-sticky={color}
      data-state={checked ? "checked" : undefined}
      className={cn(
        "ll-sticky relative border p-4 text-sm leading-relaxed text-[var(--ll-ink)]",
        COLOR_CLASSES[color],
        tape && "pt-5",
        className,
      )}
      {...rest}
    >
      {tape && (
        <Tape
          kind="masking"
          length={56}
          height={16}
          angle={-2}
          seed={seed ? `${seed}:tape` : `sticky-${color}-tape`}
          className="pointer-events-none absolute -top-2.5 left-1/2 z-[var(--ll-z-prop)] -ml-7 calm:hidden"
        />
      )}
      {checkable && <InkLayer recipe={stickyNoteRecipe} params={EMPTY_PARAMS} seed={seed} />}
      {title && <div className="mb-1.5 text-xs font-semibold text-[var(--ll-ink)]">{title}</div>}
      <div>{children}</div>
    </div>
  );
}
