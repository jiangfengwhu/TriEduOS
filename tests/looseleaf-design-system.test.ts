import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Bubble,
  BubbleContent,
  Callout,
  Corkboard,
  CorkboardNote,
  Desk,
  DividerRule,
  Doodle,
  FlipCard,
  FlipCardBack,
  FlipCardFront,
  Folder,
  FolderContent,
  FolderPanelTab,
  FolderTabs,
  FolderTab,
  Highlight,
  IndexCard,
  Marker,
  MarkerContent,
  Notebook,
  NotebookPage,
  Paper,
  PeelCorner,
  PeelCornerPage,
  PeelCornerUnder,
  Quote,
  QuoteAttribution,
  QuoteText,
  Seal,
  Stamp,
  StickyNote,
  Tally,
  Tape,
  Ticket,
  TicketBody,
} from "../src/client/components/looseleaf";
import { Avatar } from "../src/client/components/ui/Avatar";
import { Badge } from "../src/client/components/ui/Badge";
import { Button } from "../src/client/components/ui/Button";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { EmptyState } from "../src/client/components/ui/EmptyState";
import { FileUploadDropzone } from "../src/client/components/ui/FileUploadDropzone";
import { InlineErrorAlert } from "../src/client/components/ui/InlineErrorAlert";
import { Input } from "../src/client/components/ui/Input";
import { Label } from "../src/client/components/ui/Label";
import { Popover, PopoverContent, PopoverTrigger } from "../src/client/components/ui/Popover";
import { ScrollArea } from "../src/client/components/ui/ScrollArea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../src/client/components/ui/Select";
import { Separator } from "../src/client/components/ui/Separator";
import {
  CardListSkeleton,
  Skeleton,
  SplitWorkbenchSkeleton,
  TableSkeleton,
  TimelineSkeleton,
  WorkspaceSkeleton,
} from "../src/client/components/ui/Skeleton";
import { Switch } from "../src/client/components/ui/Switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../src/client/components/ui/Table";
import {
  SegmentedControl,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../src/client/components/ui/Tabs";
import { Textarea } from "../src/client/components/ui/Textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../src/client/components/ui/Tooltip";
import { InkProvider } from "../src/client/lib/ink/react";
import { DEFAULT_KNOBS, runRecipe } from "../src/client/lib/ink/recipes";
import { badgeRecipe } from "../src/client/lib/ink/recipes/badge-ink";
import { separatorRecipe } from "../src/client/lib/ink/recipes/separator-ink";
import { uiFrameRecipe } from "../src/client/lib/ink/recipes/ui-frame-ink";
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

describe("Looseleaf Ink Engine & Component Library (Phase 1B)", () => {
  it("mounts InkProvider with data-ll-scope, density, reduced-motion, InkDefs, and InkTiles", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { theme: "light", density: "calm", motion: "reduced", defs: true, textures: true },
        React.createElement("span", null, "Ink Root"),
      ),
    );

    expect(html).toContain("data-ll-scope");
    expect(html).toContain('data-density="calm"');
    expect(html).toContain('data-motion="reduced"');
    expect(html).toContain("<svg");
    expect(html).toContain("Ink Root");
  });

  it("generates deterministic SVG paths via runRecipe and honors calm density", () => {
    const baseReq = {
      box: { w: 160, h: 40 },
      params: { corner: 8, tone: "ink" as const },
      seed: "seed-ui",
      tier: "hi" as const,
      density: "comfortable" as const,
      dir: "ltr" as const,
      knobs: DEFAULT_KNOBS,
    };
    const uiDefault = runRecipe(uiFrameRecipe, baseReq);
    const uiDefaultRepeat = runRecipe(uiFrameRecipe, baseReq);
    const uiCalm = runRecipe(uiFrameRecipe, { ...baseReq, density: "calm" });

    expect(uiDefault.parts.rest).toBeDefined();
    expect(uiDefault.parts.rest!.length).toBeGreaterThan(0);
    expect(uiDefault.parts.rest).toEqual(uiDefaultRepeat.parts.rest);
    expect(uiCalm.parts.rest).toBeDefined();
    expect(uiCalm.parts.rest!.length).toBeGreaterThan(0);

    const sep = runRecipe(separatorRecipe, {
      box: { w: 240, h: 12 },
      params: { variant: "dashed", orientation: "horizontal" },
      seed: "seed-sep",
      tier: "hi",
      density: "comfortable",
      dir: "ltr",
      knobs: DEFAULT_KNOBS,
    });
    expect(sep.parts.rest).toBeDefined();
    expect(sep.parts.rest!.length).toBeGreaterThan(0);

    const badge = runRecipe(badgeRecipe, {
      box: { w: 88, h: 28 },
      params: { variant: "default", size: "default" },
      seed: "seed-badge",
      tier: "hi",
      density: "comfortable",
      dir: "ltr",
      knobs: DEFAULT_KNOBS,
    });
    expect(badge.parts.rest).toBeDefined();
    expect(badge.parts.rest!.length).toBeGreaterThan(0);
  });

  it("renders all 16 newly ported Looseleaf components cleanly via SSR inside InkProvider", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { theme: "light", defs: true, textures: true },
        React.createElement(
          Desk,
          null,
          React.createElement(
            Notebook,
            { binding: "spiral" },
            React.createElement(NotebookPage, null, "Notebook Page"),
          ),
          React.createElement(
            Folder,
            { defaultValue: "a" },
            React.createElement(
              FolderTabs,
              null,
              React.createElement(FolderPanelTab, { value: "a" }, "Folder Tab A"),
            ),
            React.createElement(FolderContent, { value: "a" }, "Folder Content A"),
          ),
          React.createElement(Seal, { variant: "scallop", mark: "star", tone: "marker", decorative: true }),
          React.createElement(
            Corkboard,
            null,
            React.createElement(CorkboardNote, { id: "pin-1", x: 12, y: 12 }, "Pinned Item"),
          ),
          React.createElement(
            FlipCard,
            null,
            React.createElement(FlipCardFront, null, "Front Face"),
            React.createElement(FlipCardBack, null, "Back Face"),
          ),
          React.createElement(
            Bubble,
            null,
            React.createElement(BubbleContent, null, "Chat Bubble"),
          ),
          React.createElement(Tally, { count: 7, label: "7 items" }),
          React.createElement(
            Ticket,
            null,
            React.createElement(TicketBody, null, "Ticket Main"),
          ),
          React.createElement(
            PeelCorner,
            { size: 28, corner: "bottom-right" },
            React.createElement(PeelCornerUnder, null, "Hidden Under"),
            React.createElement(PeelCornerPage, null, "Peel Page"),
          ),
          React.createElement(Doodle, { name: "sparkle", size: 24, accent: "hi" }),
          React.createElement(
            Marker,
            { variant: "separator", rule: "line" },
            React.createElement(MarkerContent, null, "Section Marker"),
          ),
          React.createElement(Highlight, { tone: "yellow" }, "Highlighted Text"),
          React.createElement(Tape, { kind: "masking" }),
          React.createElement(Callout, { direction: "right" }, "Callout Body"),
          React.createElement(
            Quote,
            null,
            React.createElement(QuoteText, null, "Hand-drawn quote"),
            React.createElement(QuoteAttribution, null, "TriEduOS"),
          ),
        ),
      ),
    );

    expect(html).toContain('data-slot="desk"');
    expect(html).toContain('data-slot="notebook"');
    expect(html).toContain('data-slot="folder"');
    expect(html).toContain('data-slot="seal"');
    expect(html).toContain('data-slot="corkboard"');
    expect(html).toContain('data-slot="flip-card"');
    expect(html).toContain('data-slot="bubble"');
    expect(html).toContain('data-slot="tally"');
    expect(html).toContain('data-slot="ticket"');
    expect(html).toContain('data-slot="peel-corner"');
    expect(html).toContain('data-slot="doodle"');
    expect(html).toContain('data-ink="doodle"');
    expect(html).toContain('data-slot="marker"');
    expect(html).toContain('data-slot="highlight"');
    expect(html).toContain('data-slot="tape"');
    expect(html).toContain('data-slot="callout"');
    expect(html).toContain('data-slot="quote"');
  });

  it("renders upgraded ui/ primitives with ink support cleanly via SSR", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { theme: "light", defs: true },
        React.createElement(Button, { variant: "default" }, "Primary Action"),
        React.createElement(Button, { variant: "outline" }, "Outline Action"),
        React.createElement(Badge, { variant: "default" }, "Status Badge"),
        React.createElement(Input, { "aria-label": "Username", placeholder: "Enter name" }),
        React.createElement(Textarea, { "aria-label": "Bio", placeholder: "Write bio" }),
        React.createElement(EmptyState, { illustration: "assignments", title: "No records", description: "Try again later" }),
        React.createElement(
          Tabs,
          { defaultValue: "one" },
          React.createElement(
            TabsList,
            null,
            React.createElement(TabsTrigger, { value: "one" }, "Tab One"),
          ),
          React.createElement(TabsContent, { value: "one" }, "Tab Content"),
        ),
      ),
    );

    expect(html).toContain("Primary Action");
    expect(html).toContain("Outline Action");
    expect(html).toContain("Status Badge");
    expect(html).toContain("Username");
    expect(html).toContain("No records");
    expect(html).toContain("Tab One");
  });

  it("maintains WCAG 2.1 AA (>= 4.5:1) contrast on expanded Looseleaf ink tokens in light and dark themes", () => {
    const css = readFile("src/client/styles/looseleaf.css");
    const lightBlock = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkBlock = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    const light = extractVars(lightBlock);
    const dark = extractVars(darkBlock);

    const extraPairs: Array<[string, string]> = [
      ["--ll-red", "--ll-paper"],
      ["--ll-green", "--ll-paper"],
      ["--ll-link", "--ll-paper"],
      ["--ll-ink-you", "--ll-paper"],
    ];

    for (const [fg, bg] of extraPairs) {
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

  it("mounts InkProvider in App.tsx and showcases Looseleaf components in AuthScreen.tsx without dropping testids", () => {
    const app = readFile("src/client/App.tsx");
    expect(app).toContain("InkProvider");
    expect(app).toContain("TriEduOSInkBridge");

    const auth = readFile("src/client/components/AuthScreen.tsx");
    expect(auth).toContain("<Desk");
    expect(auth).toContain("<PeelCorner");
    expect(auth).toContain("<Seal");
    expect(auth).toContain("<Highlight");
    expect(auth).toContain("<Doodle");
    expect(auth).toContain("<Bubble");
    expect(auth).toContain("<Tape");
    expect(auth).toContain("<Marker");
    expect(auth).toContain('data-testid="auth-looseleaf-desk"');
    expect(auth).toContain('data-testid="auth-trirole-anchor"');
    expect(auth).toContain('data-testid="auth-sign-in-slip"');
    expect(auth).toContain('data-testid="auth-sandbox-tour-section"');
  });

  it("supports dashed outlines, semantic tones, and compact/calm densities in uiFrameRecipe", () => {
    const tones = ["ink", "pencil", "focus", "danger", "warning", "success"] as const;
    const densities = ["calm", "comfortable", "compact"] as const;

    for (const tone of tones) {
      for (const density of densities) {
        const res = runRecipe(uiFrameRecipe, {
          box: { w: 180, h: 48 },
          params: { corner: 10, tone, dashed: true },
          seed: `frame-${tone}-${density}`,
          tier: "hi",
          density,
          dir: "ltr",
          knobs: DEFAULT_KNOBS,
        });
        expect(res.parts.rest, `Missing rest strokes for ${tone}/${density}`).toBeDefined();
        expect(res.parts.rest!.length).toBeGreaterThan(0);
      }
    }
  });

  it("renders all polished ui/ primitives (Skeleton, Tooltip, Popover, Select, Switch, ConfirmProvider, FileUploadDropzone, Avatar, Label, Separator, InlineErrorAlert, SegmentedControl) cleanly via SSR", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { theme: "light", defs: true },
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(Skeleton, { className: "h-6 w-32" }),
            React.createElement(WorkspaceSkeleton, null),
            React.createElement(CardListSkeleton, { count: 2 }),
            React.createElement(SplitWorkbenchSkeleton, null),
            React.createElement(TimelineSkeleton, { count: 2 }),
            React.createElement(TableSkeleton, { rows: 2, cols: 3 }),
            React.createElement(
              Tooltip,
              null,
              React.createElement(TooltipTrigger, { asChild: true }, React.createElement("button", null, "Hint")),
              React.createElement(TooltipContent, null, "Tooltip Body"),
            ),
            React.createElement(
              Popover,
              null,
              React.createElement(PopoverTrigger, { asChild: true }, React.createElement("button", null, "Open Popover")),
              React.createElement(PopoverContent, null, "Popover Body"),
            ),
            React.createElement(
              Select,
              { defaultValue: "a" },
              React.createElement(
                SelectTrigger,
                { "aria-label": "Subject" },
                React.createElement(SelectValue, { placeholder: "Choose" }),
              ),
              React.createElement(
                SelectContent,
                null,
                React.createElement(SelectItem, { value: "a" }, "Math"),
              ),
            ),
            React.createElement(Switch, {
              "aria-label": "Enable notifications",
              checked: true,
              onCheckedChange: () => {},
            }),
            React.createElement(Badge, { variant: "stamp" }, "Approved"),
            React.createElement(Avatar, { size: "sm", tone: "soft" }, "LL"),
            React.createElement(Label, { htmlFor: "note-input" }, "Field Label"),
            React.createElement(Separator, { dashed: true }),
            React.createElement(InlineErrorAlert, {
              message: "Network timeout",
              onRetry: () => {},
            }),
            React.createElement(SegmentedControl, {
              value: "day",
              onValueChange: () => {},
              ariaLabel: "Range",
              options: [
                { value: "day", label: "Day" },
                { value: "week", label: "Week" },
              ],
            }),
            React.createElement(FileUploadDropzone, {
              category: "homework",
              scopeId: "demo-scope",
              onUploaded: () => {},
              label: "Drop worksheet here",
            }),
          ),
        ),
      ),
    );

    expect(html).toContain("k12-skeleton-shimmer");
    expect(html).toContain("Hint");
    expect(html).toContain("Open Popover");
    expect(html).toContain("Enable notifications");
    expect(html).toContain("Approved");
    expect(html).toContain("Field Label");
    expect(html).toContain("Network timeout");
    expect(html).toContain("Drop worksheet here");
    expect(html).toContain("ll-paper");
  });

  it("contains zero legacy cold Tailwind palette classes or hard bg-black overlays across src/client/components/ui/", () => {
    const uiDir = path.resolve(process.cwd(), "src/client/components/ui");
    const files = fs.readdirSync(uiDir).filter((f) => f.endsWith(".tsx"));
    const forbidden = /\b(?:bg|text|border)-(?:slate|gray|zinc|rose)-\d+|\bbg-black\/\d+/;

    for (const file of files) {
      const content = fs.readFileSync(path.join(uiDir, file), "utf8");
      expect(
        forbidden.test(content),
        `Legacy cold Tailwind class or bg-black/* overlay found in src/client/components/ui/${file}`,
      ).toBe(false);
    }
  });
});
