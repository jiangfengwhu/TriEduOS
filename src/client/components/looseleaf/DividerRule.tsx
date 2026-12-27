"use client";

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { InkLayer } from "@client/lib/ink";
import { separatorRecipe, type SeparatorVariant } from "@client/lib/ink/recipes/separator-ink";
import { cn } from "@client/lib/utils";

export interface DividerRuleProps extends HTMLAttributes<HTMLDivElement> {
  label?: ReactNode;
  dashed?: boolean;
  variant?: SeparatorVariant;
  seed?: string | number;
}

export function DividerRule({
  label,
  dashed = false,
  variant,
  seed,
  className,
  style,
  ...rest
}: DividerRuleProps) {
  const resolvedVariant: SeparatorVariant = variant ?? (dashed ? "dashed" : "pencil");
  const inkParams = React.useMemo(
    () => ({ variant: resolvedVariant, orientation: "horizontal" as const }),
    [resolvedVariant],
  );

  if (!label) {
    return (
      <div
        role="separator"
        data-slot="divider-rule"
        style={style}
        className={cn("relative my-1 h-2.5 w-full", className)}
        {...rest}
      >
        <InkLayer recipe={separatorRecipe} params={inkParams} kind="rule" seed={seed} size={[320, 8]} />
      </div>
    );
  }

  return (
    <div
      role="separator"
      data-slot="divider-rule"
      style={style}
      className={cn("flex items-center gap-3 text-xs font-medium text-[var(--ll-ink-muted)]", className)}
      {...rest}
    >
      <span aria-hidden="true" className="relative h-2.5 flex-1">
        <InkLayer recipe={separatorRecipe} params={inkParams} kind="rule" seed={seed ? `${seed}:l` : undefined} size={[120, 8]} />
      </span>
      <span className="shrink-0">{label}</span>
      <span aria-hidden="true" className="relative h-2.5 flex-1">
        <InkLayer recipe={separatorRecipe} params={inkParams} kind="rule" seed={seed ? `${seed}:r` : undefined} size={[120, 8]} />
      </span>
    </div>
  );
}
