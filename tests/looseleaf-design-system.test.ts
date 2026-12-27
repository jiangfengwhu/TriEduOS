import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DividerRule,
  FolderTab,
  IndexCard,
  Paper,
  Stamp,
  StickyNote,
} from "../src/client/components/looseleaf";
import { ScrollArea } from "../src/client/components/ui/ScrollArea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../src/client/components/ui/Table";
import { Textarea } from "../src/client/components/ui/Textarea";
import {
  DENSITY_STORAGE_KEY,
  normalizeStoredDensity,
} from "../src/client/theme/context";

function readFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexLuminance(hex: string): number {
  const clean = hex.trim();
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hex1: string, hex2: string): number {
  const l1 = hexLuminance(hex1);
  const l2 = hexLuminance(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of block.matchAll(/(--ll-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

describe("Looseleaf Paper-and-Ink Design System (Phase 1)", () => {
  it("defines 100% symmetric --ll-* token keys across day (light) and warm-night (dark) themes", () => {
    const css = readFile("src/client/styles/looseleaf.css");
    const lightBlock = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkBlock = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    const lightVars = extractVars(lightBlock);
    const darkVars = extractVars(darkBlock);

    const lightColorKeys = Object.keys(lightVars)
      .filter((k) => !k.startsWith("--ll-radius") && !k.startsWith("--ll-space") && !k.startsWith("--ll-font"))
      .sort();
    const darkKeys = Object.keys(darkVars).sort();

    for (const key of darkKeys) {
      expect(lightVars[key], `Dark token ${key} missing in light theme`).toBeDefined();
    }
    for (const key of lightColorKeys) {
      expect(darkVars[key], `Light token ${key} missing in dark theme`).toBeDefined();
    }
  });

  it("satisfies WCAG 2.1 AA (>= 4.5:1) contrast for all foreground/background --ll-* pairs in light and dark themes", () => {
    const css = readFile("src/client/styles/looseleaf.css");
    const lightBlock = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkBlock = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    const light = extractVars(lightBlock);
    const dark = extractVars(darkBlock);

    const pairs: Array<[string, string]> = [
      ["--ll-ink", "--ll-paper"],
      ["--ll-ink", "--ll-desk"],
      ["--ll-ink-soft", "--ll-paper"],
      ["--ll-ink-muted", "--ll-paper"],
      ["--ll-ink-muted", "--ll-paper-note"],
      ["--ll-pen", "--ll-paper"],
      ["--ll-stamp-green", "--ll-paper"],
      ["--ll-stamp-red", "--ll-paper"],
      ["--ll-stamp-amber", "--ll-paper"],
    ];

    for (const [fg, bg] of pairs) {
      expect(
        contrastRatio(light[fg], light[bg]),
        `Light ${fg} (${light[fg]}) on ${bg} (${light[bg]}) < 4.5`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(dark[fg], dark[bg]),
        `Dark ${fg} (${dark[fg]}) on ${bg} (${dark[bg]}) < 4.5`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("supports calm/default/compact densities in CSS, theme-init.js anti-FOUC script, and ThemeProvider", () => {
    const css = readFile("src/client/styles/looseleaf.css");
    expect(css).toContain('html[data-density="calm"]');
    expect(css).toContain('html[data-density="compact"]');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");

    const themeInit = readFile("public/theme-init.js");
    expect(themeInit).toContain(DENSITY_STORAGE_KEY);
    expect(themeInit).toContain("document.documentElement.dataset.density = d");

    expect(normalizeStoredDensity("calm")).toBe("calm");
    expect(normalizeStoredDensity("compact")).toBe("compact");
    expect(normalizeStoredDensity("default")).toBe("default");
    expect(normalizeStoredDensity("unknown")).toBe("default");
    expect(normalizeStoredDensity(null)).toBe("default");
  });

  it("renders all Looseleaf primitives and newly added ui/ primitives cleanly via SSR", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(Paper, { variant: "ruled", punchedMargin: true, elevation: "slip" }, "Looseleaf Sheet"),
        React.createElement(IndexCard, { ribbon: "pen", header: "Index Title" }, "Index Body"),
        React.createElement(StickyNote, { color: "yellow", title: "Note" }, "Sticky Body"),
        React.createElement(Stamp, { tone: "green" }, "Stamped"),
        React.createElement(FolderTab, { active: true, badge: "3" }, "Tab Item"),
        React.createElement(DividerRule, { label: "Section", dashed: true }),
        React.createElement(Textarea, { "aria-label": "Notes", placeholder: "Write..." }),
        React.createElement(
          ScrollArea,
          null,
          React.createElement(
            Table,
            null,
            React.createElement(
              TableHeader,
              null,
              React.createElement(TableRow, null, React.createElement(TableHead, null, "Column")),
            ),
            React.createElement(
              TableBody,
              null,
              React.createElement(TableRow, null, React.createElement(TableCell, null, "Value")),
            ),
          ),
        ),
      ),
    );

    expect(html).toContain("ll-paper-ruled");
    expect(html).toContain("ll-punched-margin");
    expect(html).toContain("ll-index-card");
    expect(html).toContain("ll-sticky");
    expect(html).toContain("ll-stamp");
    expect(html).toContain("ll-folder-tab");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Looseleaf Sheet");
    expect(html).toContain("Notes");
    expect(html).toContain("Column");
  });

  it("wires global focus mode, collapsible sidebar, and 3-state density controls in AppShell, ParentWorkbenchShell, and CommandCenterDialog", () => {
    const appShell = readFile("src/client/components/AppShell.tsx");
    expect(appShell).toContain('data-testid="desktop-sidebar-toggle"');
    expect(appShell).toContain('data-testid="topbar-focus-mode-toggle"');
    expect(appShell).toContain("ll-folder-tab");
    expect(appShell).toContain("desktop-density-");

    const parentShell = readFile("src/client/components/parent/ParentWorkbenchShell.tsx");
    expect(parentShell).toContain("ll-folder-tab");
    expect(parentShell).toContain("parent-density-");

    const commandCenter = readFile("src/client/components/CommandCenterDialog.tsx");
    expect(commandCenter).toContain("command-density-${item.id}");
    expect(commandCenter).toContain('id: "calm"');
    expect(commandCenter).toContain('id: "default"');
    expect(commandCenter).toContain('id: "compact"');
  });
});
