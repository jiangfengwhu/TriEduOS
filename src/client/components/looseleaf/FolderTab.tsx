"use client";

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { InkLayer } from "@client/lib/ink";
import { tabsRecipe, type TabsParams } from "@client/lib/ink/recipes/tabs-ink";
import { cn } from "@client/lib/utils";

export interface FolderTabProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  icon?: ReactNode;
  badge?: ReactNode;
  inked?: boolean;
  seed?: string | number;
}

const FOLDER_TAB_PARAMS: TabsParams = {
  variant: "line",
  orientation: "horizontal",
};

export function FolderTab({
  active = false,
  icon,
  badge,
  inked = true,
  seed,
  className,
  children,
  type = "button",
  ...rest
}: FolderTabProps) {
  return (
    <button
      type={type}
      aria-pressed={active}
      data-slot="folder-tab"
      data-state={active ? "active" : "inactive"}
      data-looseleaf-tab={active ? "active" : "idle"}
      className={cn(
        "ll-folder-tab inline-flex items-center gap-2 border px-3 py-1.5 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
        active
          ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] font-semibold shadow-[var(--ll-shadow-card)]"
          : "border-transparent bg-transparent text-[var(--ll-ink-soft)] hover:border-[var(--ll-border)] hover:bg-[var(--ll-paper-2)]/70 hover:text-[var(--ll-ink)]",
        className,
      )}
      {...rest}
    >
      {inked && <InkLayer recipe={tabsRecipe} params={FOLDER_TAB_PARAMS} kind="folder-tab" seed={seed} />}
      {icon && <span className="shrink-0">{icon}</span>}
      <span className="truncate">{children}</span>
      {badge && <span className="ml-auto shrink-0">{badge}</span>}
    </button>
  );
}
