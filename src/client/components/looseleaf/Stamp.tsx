"use client";

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import type { HTMLAttributes, ReactNode } from "react";
import { InkLayer } from "@client/lib/ink";
import { badgeRecipe, type BadgeParams } from "@client/lib/ink/recipes/badge-ink";
import { cn } from "@client/lib/utils";

export type StampTone = "red" | "green" | "blue" | "amber" | "ink";

export interface StampProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StampTone;
  /** Enable hand-drawn <svg data-ink> stamp outline. */
  inked?: boolean;
  seed?: string | number;
  children?: ReactNode;
}

const TONE_CLASSES: Record<StampTone, string> = {
  red: "border-[var(--ll-stamp-red)] bg-[var(--ll-stamp-red-bg)] text-[var(--ll-stamp-red)]",
  green: "border-[var(--ll-stamp-green)] bg-[var(--ll-stamp-green-bg)] text-[var(--ll-stamp-green)]",
  blue: "border-[var(--ll-stamp-blue)] bg-[var(--ll-stamp-blue-bg)] text-[var(--ll-stamp-blue)]",
  amber: "border-[var(--ll-stamp-amber)] bg-[var(--ll-stamp-amber-bg)] text-[var(--ll-stamp-amber)]",
  ink: "border-[var(--ll-border-strong)] bg-[var(--ll-paper-2)] text-[var(--ll-ink-soft)]",
};

const STAMP_INK_PARAMS: BadgeParams = {
  variant: "outline",
  size: "sm",
};

export function Stamp({ tone = "red", inked = false, seed, className, children, ...rest }: StampProps) {
  return (
    <span
      data-slot="stamp"
      data-looseleaf-stamp={tone}
      className={cn("ll-stamp px-2 py-0.5 text-xs", TONE_CLASSES[tone], className)}
      {...rest}
    >
      {inked && <InkLayer recipe={badgeRecipe} params={STAMP_INK_PARAMS} kind="stamp" seed={seed} />}
      {children}
    </span>
  );
}
