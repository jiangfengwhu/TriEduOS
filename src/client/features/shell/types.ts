import type { ReactNode } from "react";

export interface ShellNavItem {
  id: string;
  label: string;
  badge?: number;
  icon: ReactNode;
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
