"use client";

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react";
import type { HTMLAttributes, ReactNode } from "react";
import type { Accent } from "@client/lib/ink/paper/props";
import { InkLayer } from "@client/lib/ink";
import { indexCardRecipe } from "@client/lib/ink/recipes/index-card-ink";
import { cn } from "@client/lib/utils";

export type IndexCardRibbon = "pen" | "accent" | "green" | "amber" | "red";

export interface IndexCardProps extends HTMLAttributes<HTMLDivElement> {
  ribbon?: IndexCardRibbon;
  ruled?: boolean;
  header?: ReactNode;
  hole?: boolean;
  flag?: Accent | "none";
  stack?: number;
  seed?: string | number;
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
  hole = false,
  flag = "none",
  stack = 0,
  seed,
  className,
  children,
  ...rest
}: IndexCardProps) {
  const showDecor = hole || flag !== "none" || stack > 0;
  const decorParams = React.useMemo(() => ({ hole, flag, stack }), [hole, flag, stack]);

  return (
    <div
      data-slot="index-card"
      data-looseleaf-index-card={ribbon}
      className={cn(
        "relative rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] shadow-[var(--ll-shadow-card)] text-[var(--ll-ink)]",
        !showDecor && "overflow-hidden",
        ruled ? "ll-index-card" : "bg-[var(--ll-paper-index)]",
        className,
      )}
      {...rest}
    >
      {showDecor && <InkLayer recipe={indexCardRecipe} params={decorParams} seed={seed} />}
      <div
        aria-hidden="true"
        className={cn("h-1.5 w-full rounded-t-[var(--ll-radius-card)]", RIBBON_CLASSES[ribbon])}
      />
      {header && (
        <div className="border-b border-[var(--ll-border-subtle)] bg-[var(--ll-paper-note)]/85 px-4 py-2.5">
          {header}
        </div>
      )}
      <div className="p-[var(--ll-space-card-pad)]">{children}</div>
    </div>
  );
}
