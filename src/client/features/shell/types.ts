import type { ReactNode } from "react";

export interface ShellNavItem {
  id: string;
  label: string;
  keywords?: string[];
  badge?: number;
  statusTag?: string;
  statusTone?: "readonly" | "restricted";
  icon: ReactNode;
  group?: "primary" | "admin";
  matchTabs?: string[];
}

export interface ShellCommandItem {
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  icon?: ReactNode;
  shortcut?: string;
  onSelect: () => void;
}

export interface ShellCommandGroup {
  id: string;
  heading: string;
  items: ShellCommandItem[];
}
