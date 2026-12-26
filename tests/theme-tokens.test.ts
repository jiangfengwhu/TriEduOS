import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStoredTheme } from "../src/client/theme/context";

function walkTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsxFiles(full));
    } else if (full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("Theme Design Tokens, Anti-FOUC & Focus-Visible Guards", () => {
  const clientDir = path.resolve(process.cwd(), "src/client");
  const tsxFiles = walkTsxFiles(clientDir);

  it("contains zero hardcoded focus:bg-white overrides in client components", () => {
    const violations: string[] = [];
    for (const file of tsxFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (source.includes("focus:bg-white")) {
        violations.push(path.relative(process.cwd(), file));
      }
    }
    expect(violations).toEqual([]);
  });

  it("contains zero bare focus:outline-none classes in client components", () => {
    const violations: string[] = [];
    for (const file of tsxFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (source.includes("focus:outline-none")) {
        violations.push(path.relative(process.cwd(), file));
      }
    }
    expect(violations).toEqual([]);
  });

  it("contains zero arbitrary hex Tailwind utility classes in client components", () => {
    const violations: Array<{ file: string; match: string }> = [];
    const hexUtilityRegex = /[a-z0-9:/_-]*\[#[0-9A-Fa-f]{3,8}\]/g;
    for (const file of tsxFiles) {
      const source = fs.readFileSync(file, "utf8");
      const matches = source.match(hexUtilityRegex);
      if (matches) {
        for (const match of matches) {
          violations.push({ file: path.relative(process.cwd(), file), match });
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("initializes theme synchronously via external /theme-init.js to prevent dark-mode FOUC without inline scripts", () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
    const themeScript = fs.readFileSync(
      path.resolve(process.cwd(), "public/theme-init.js"),
      "utf8",
    );
    expect(html).toContain('src="/theme-init.js"');
    expect(html).toContain("data-theme");
    expect(html).not.toMatch(/<script(?:\s+[^>]*)?>\s*\(function/);
    expect(themeScript).toContain("trieduos.theme");
    expect(themeScript).toContain("dataset.theme");
    expect(themeScript).toContain("prefers-color-scheme: dark");
  });

  it("normalizes legacy eyecare / eye-care storage values to light while preserving day and dark themes", () => {
    expect(normalizeStoredTheme("light")).toBe("light");
    expect(normalizeStoredTheme("dark")).toBe("dark");
    expect(normalizeStoredTheme("eyecare")).toBe("light");
    expect(normalizeStoredTheme("eye-care")).toBe("light");
    expect(normalizeStoredTheme("EYE-CARE")).toBe("light");
    expect(normalizeStoredTheme("unknown")).toBeNull();
    expect(normalizeStoredTheme(null)).toBeNull();

    const themeScript = fs.readFileSync(
      path.resolve(process.cwd(), "public/theme-init.js"),
      "utf8",
    );
    expect(themeScript).toContain("eyecare");
    expect(themeScript).toContain("eye-care");
    expect(themeScript).toContain('localStorage.setItem("trieduos.theme", "light")');
  });

  it("defines semantic surface, ink, tone, and chart tokens for merged day (light) and dark themes without legacy eyecare selector", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    for (const selector of ['[data-theme="light"]', '[data-theme="dark"]']) {
      expect(css).toContain(selector);
    }
    expect(css).not.toContain('[data-theme="eyecare"]');
    expect(css).toContain("--surface-canvas: #f8f7f4;");
    expect(css).toContain("--surface-canvas: #09090b;");
    for (const token of [
      "--surface-canvas",
      "--surface-card",
      "--surface-elevated",
      "--surface-input",
      "--surface-input-focus",
      "--surface-border",
      "--ink-primary",
      "--ink-secondary",
      "--tone-danger-bg",
      "--chart-grid",
      "--chart-label",
      "--parent-report-bg",
      "--shadow-card",
      "--shadow-elevated",
      "--surface-highlight-top",
      "--surface-hairline",
      "--role-ambient-glow",
      "--shimmer-base",
      "--shimmer-highlight",
      "--font-display",
      "--text-display",
      "--text-title",
      "--text-body",
      "--text-caption",
    ]) {
      expect(css).toContain(token);
    }
  });

  it("removes obsolete global [data-theme='dark'] .bg-white fallback overrides after semantic token migration", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).not.toContain('[data-theme="dark"] .bg-white,');
    expect(css).not.toContain('[data-theme="dark"] .hover\\:bg-white:hover');
    for (const alpha of ["60", "70", "80", "85", "90", "95"]) {
      expect(css).not.toContain(`[data-theme="dark"] .bg-white\\/${alpha}`);
    }
  });

  it("keeps cross-role components free of hardcoded teacher/student brand colors", () => {
    const crossRoleFiles = [
      "src/client/components/ui/ConfirmDialog.tsx",
      "src/client/components/agent/GlobalAgentFloatingTrigger.tsx",
    ];
    for (const relPath of crossRoleFiles) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source).not.toMatch(/\b(?:bg|text|border|ring)-(?:indigo|emerald)-\d{2,3}\b/);
    }
  });

  it("keeps AuthScreen free of hardcoded light slate/white utility classes", () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/\bbg-white(?:\/\d+)?\b/);
    expect(source).not.toMatch(/\b(?:bg|text|border)-slate-\d{2,3}\b/);
  });

  it("calibrates all --role-primary tokens to meet WCAG 2.1 AA (>= 4.5:1) against white text", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const matches = [...css.matchAll(/--role-primary:\s*(#[0-9a-fA-F]{6})\s*;/g)];
    expect(matches.length).toBeGreaterThanOrEqual(6);

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const contrastAgainstWhite = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
      return (1.0 + 0.05) / (lum + 0.05);
    };

    for (const match of matches) {
      const hex = match[1];
      expect(contrastAgainstWhite(hex), `--role-primary ${hex} must be >= 4.5:1 against #ffffff`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ensures student badges, sidebar active state, and unread badges meet WCAG AA (>= 4.5:1) in both light (#F8F7F4) and dark (#09090B) themes", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const popoverSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/NotificationCenterPopover.tsx"),
      "utf8",
    );

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const parseColor = (
      raw: string,
      backdrop: [number, number, number],
    ): [number, number, number] => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("#")) {
        return [
          parseInt(trimmed.slice(1, 3), 16),
          parseInt(trimmed.slice(3, 5), 16),
          parseInt(trimmed.slice(5, 7), 16),
        ];
      }
      const rgbaMatch = trimmed.match(
        /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)/,
      );
      if (!rgbaMatch) {
        throw new Error(`Unsupported color token: ${raw}`);
      }
      const r = Number(rgbaMatch[1]);
      const g = Number(rgbaMatch[2]);
      const b = Number(rgbaMatch[3]);
      const a = rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1;
      return [
        Math.round(r * a + backdrop[0] * (1 - a)),
        Math.round(g * a + backdrop[1] * (1 - a)),
        Math.round(b * a + backdrop[2] * (1 - a)),
      ];
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const extractBlock = (selectorPattern: RegExp) => {
      const match = css.match(selectorPattern);
      expect(match, `Missing CSS block for ${selectorPattern}`).not.toBeNull();
      return match![1];
    };
    const extractVar = (block: string, varName: string) => {
      const match = block.match(new RegExp(`${varName}:\\s*([^;]+);`));
      expect(match, `Missing ${varName}`).not.toBeNull();
      return match![1].trim();
    };

    const lightRoot = extractBlock(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const darkRoot = extractBlock(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
    const studentLight = extractBlock(/\n\[data-role="student"\]\s*\{([\s\S]*?)\n\}/);
    const studentDark = extractBlock(
      /\[data-theme="dark"\]\[data-role="student"\][^{]*\{([\s\S]*?)\n\}/,
    );

    const lightCanvas = parseColor("#f8f7f4", [255, 255, 255]);
    const lightCard = parseColor("#ffffff", [255, 255, 255]);
    const darkCanvas = parseColor("#09090b", [0, 0, 0]);
    const darkCard = parseColor("#111114", [0, 0, 0]);

    // Student badge & sidebar active state (Light & Dark)
    const studentSoftInkLight = parseColor(extractVar(studentLight, "--role-soft-ink"), lightCard);
    const studentSoftBgLight = parseColor(extractVar(studentLight, "--role-soft"), lightCard);
    expect(contrastRatio(studentSoftInkLight, studentSoftBgLight)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(studentSoftInkLight, lightCanvas)).toBeGreaterThanOrEqual(4.5);

    const studentSoftInkDark = parseColor(extractVar(studentDark, "--role-soft-ink"), darkCard);
    const studentSoftBgDarkOverCard = parseColor(extractVar(studentDark, "--role-soft"), darkCard);
    const studentSoftBgDarkOverCanvas = parseColor(
      extractVar(studentDark, "--role-soft"),
      darkCanvas,
    );
    expect(contrastRatio(studentSoftInkDark, studentSoftBgDarkOverCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(studentSoftInkDark, studentSoftBgDarkOverCanvas)).toBeGreaterThanOrEqual(
      4.5,
    );

    // Sidebar nav unread badge (--tone-danger-ink on --tone-danger-bg)
    const dangerInkLight = parseColor(extractVar(lightRoot, "--tone-danger-ink"), lightCard);
    const dangerBgLight = parseColor(extractVar(lightRoot, "--tone-danger-bg"), lightCard);
    expect(contrastRatio(dangerInkLight, dangerBgLight)).toBeGreaterThanOrEqual(4.5);

    const dangerInkDark = parseColor(extractVar(darkRoot, "--tone-danger-ink"), darkCard);
    const dangerBgDark = parseColor(extractVar(darkRoot, "--tone-danger-bg"), darkCard);
    expect(contrastRatio(dangerInkDark, dangerBgDark)).toBeGreaterThanOrEqual(4.5);

    // Notification bell unread badge (--badge-unread-ink on --badge-unread-bg)
    const unreadInkLight = parseColor(extractVar(lightRoot, "--badge-unread-ink"), lightCard);
    const unreadBgLight = parseColor(extractVar(lightRoot, "--badge-unread-bg"), lightCard);
    expect(contrastRatio(unreadInkLight, unreadBgLight)).toBeGreaterThanOrEqual(4.5);

    const unreadInkDark = parseColor(extractVar(darkRoot, "--badge-unread-ink"), darkCard);
    const unreadBgDark = parseColor(extractVar(darkRoot, "--badge-unread-bg"), darkCard);
    expect(contrastRatio(unreadInkDark, unreadBgDark)).toBeGreaterThanOrEqual(4.5);

    expect(popoverSrc).toContain("bg-[var(--badge-unread-bg)]");
    expect(popoverSrc).toContain("text-[var(--badge-unread-ink)]");
    expect(popoverSrc).not.toContain("bg-rose-500");
  });

  it("maintains 100% custom property key parity between light and dark root theme blocks including --role-ambient-glow", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const lightBlock = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1];
    const darkBlock = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1];
    expect(lightBlock).toBeTruthy();
    expect(darkBlock).toBeTruthy();

    const extractKeys = (block: string) =>
      [...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]).sort();

    const lightKeys = extractKeys(lightBlock!);
    const darkKeys = extractKeys(darkBlock!);
    expect(lightKeys).toContain("--role-ambient-glow");
    expect(darkKeys).toContain("--role-ambient-glow");
    expect(darkKeys).toEqual(lightKeys);
  });

  it("defines light-mode placeholder --ink-muted rule and dark-mode fallback mappings for slate-200, slate-50/40-50, teal-*, and orange-*", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    for (const selector of [
      '[data-theme="light"] input::placeholder',
      '[data-theme="light"] textarea::placeholder',
      '[data-theme="dark"] .bg-slate-200',
      '[data-theme="dark"] .bg-slate-200\\/70',
      '[data-theme="dark"] .bg-slate-50\\/40',
      '[data-theme="dark"] .bg-slate-50\\/50',
      '[data-theme="dark"] .bg-teal-50',
      '[data-theme="dark"] .bg-teal-100',
      '[data-theme="dark"] .text-teal-800',
      '[data-theme="dark"] .bg-orange-50',
      '[data-theme="dark"] .bg-orange-100',
      '[data-theme="dark"] .border-orange-200',
      '[data-theme="dark"] .text-orange-800',
    ]) {
      expect(css, `Missing CSS fallback selector: ${selector}`).toContain(selector);
    }
  });

  it("ensures --ink-muted meets WCAG AA (>= 4.5:1) against input, card, and student soft card surfaces in light and dark themes", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const lightRoot = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkRoot = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const hexToRgb = (hex: string): [number, number, number] => [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const contrast = (a: string, b: string) => {
      const l1 = luminance(hexToRgb(a));
      const l2 = luminance(hexToRgb(b));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const readHex = (block: string, token: string) => {
      const m = block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
      expect(m, `Missing hex token ${token}`).not.toBeNull();
      return m![1];
    };

    const lightMuted = readHex(lightRoot, "--ink-muted");
    expect(contrast(lightMuted, readHex(lightRoot, "--surface-card"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(lightMuted, readHex(lightRoot, "--surface-input"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(lightMuted, readHex(lightRoot, "--student-soft-card"))).toBeGreaterThanOrEqual(4.5);

    const darkMuted = readHex(darkRoot, "--ink-muted");
    expect(contrast(darkMuted, readHex(darkRoot, "--surface-card"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(darkMuted, readHex(darkRoot, "--surface-input"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(darkMuted, readHex(darkRoot, "--student-soft-card"))).toBeGreaterThanOrEqual(4.5);
  });

  it("prevents legacy indigo-* brand classes across governed client TSX modules (excluding parallel Track 15-A files)", () => {
    // Track 15-A is concurrently governing these remaining TSX files; temporarily skipped here to keep parallel CI green.
    const TRACK_15A_SKIP_FILES = new Set([
      "src/client/App.tsx",
      "src/client/components/parent/ParentLinkChildCard.tsx",
      "src/client/views/TeacherWorkspace.tsx",
    ]);

    const indigoClassRegex = /\b[a-z0-9:/_-]*indigo-\d{2,3}(?:\/\d+)?\b/g;
    const violations: Array<{ file: string; count: number; sample: string }> = [];

    for (const file of tsxFiles) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      if (TRACK_15A_SKIP_FILES.has(rel)) {
        continue;
      }
      const source = fs.readFileSync(file, "utf8");
      const matches = source.match(indigoClassRegex);
      if (matches && matches.length > 0) {
        violations.push({ file: rel, count: matches.length, sample: matches[0] });
      }
    }

    expect(violations).toEqual([]);
  });

  it("isolates parent light-mode surface overrides to ancestor light scope so dark mode never leaks light surfaces", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).not.toContain('[data-role="parent"]:not([data-theme="dark"])');
    expect(css).toContain(':root:not([data-theme="dark"]) [data-role="parent"]');
    expect(css).toContain('[data-theme="light"] [data-role="parent"]');
  });

  it("defines --role-primary-ink (#ffffff) and --color-brand-primary-ink while preserving --ink-inverse for neutral inverse surfaces, and satisfies WCAG AA contrast for parent dark surfaces", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const themeBlock = css.match(/@theme\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const lightRoot = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkRoot = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const parentDark =
      css.match(/\[data-theme="dark"\]\[data-role="parent"\][^{]*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const btnPrimaryBlock = css.match(/\.k12-btn-primary\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    expect(themeBlock).toContain("--color-brand-primary-ink: var(--role-primary-ink);");
    expect(lightRoot).toContain("--role-primary-ink: #ffffff;");
    expect(darkRoot).toContain("--role-primary-ink: #ffffff;");
    expect(lightRoot).toContain("--ink-inverse: #ffffff;");
    expect(darkRoot).toContain("--ink-inverse: #09090b;");
    expect(btnPrimaryBlock).toContain("color: var(--role-primary-ink);");

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const parseColor = (
      raw: string,
      backdrop: [number, number, number],
    ): [number, number, number] => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("#")) {
        return [
          parseInt(trimmed.slice(1, 3), 16),
          parseInt(trimmed.slice(3, 5), 16),
          parseInt(trimmed.slice(5, 7), 16),
        ];
      }
      const rgbaMatch = trimmed.match(
        /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)/,
      );
      if (!rgbaMatch) {
        throw new Error(`Unsupported color token: ${raw}`);
      }
      const a = rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1;
      return [
        Math.round(Number(rgbaMatch[1]) * a + backdrop[0] * (1 - a)),
        Math.round(Number(rgbaMatch[2]) * a + backdrop[1] * (1 - a)),
        Math.round(Number(rgbaMatch[3]) * a + backdrop[2] * (1 - a)),
      ];
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const extractVar = (block: string, varName: string) => {
      const match = block.match(new RegExp(`${varName}:\\s*([^;]+);`));
      expect(match, `Missing ${varName}`).not.toBeNull();
      return match![1].trim();
    };

    const darkCard = parseColor(extractVar(darkRoot, "--surface-card"), [0, 0, 0]);
    const darkSubCard = parseColor(extractVar(darkRoot, "--parent-card-sub"), [0, 0, 0]);
    const parentSoftInkDark = parseColor(extractVar(parentDark, "--role-soft-ink"), darkCard);
    const parentSoftBgDark = parseColor(extractVar(parentDark, "--role-soft"), darkCard);
    const parentPillBgDark = parseColor(extractVar(darkRoot, "--parent-soft-pill"), darkCard);
    const parentPillInkDark = parseColor(extractVar(darkRoot, "--parent-soft-pill-ink"), darkCard);
    const rolePrimaryInk = parseColor(extractVar(darkRoot, "--role-primary-ink"), darkCard);
    const parentPrimaryDark = parseColor(extractVar(parentDark, "--role-primary"), darkCard);

    expect(contrastRatio(parentSoftInkDark, parentSoftBgDark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(parentPillInkDark, parentPillBgDark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(parentSoftInkDark, darkSubCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(rolePrimaryInk, parentPrimaryDark)).toBeGreaterThanOrEqual(4.5);
  });

  it("uses text-[var(--role-primary-ink)] instead of text-[var(--ink-inverse)] on bg-[var(--role-primary)] across all 6 global Agent components", () => {
    const agentFiles = [
      "src/client/components/agent/GlobalAgentFloatingTrigger.tsx",
      "src/client/components/agent/InlineContextualAgentBar.tsx",
      "src/client/components/agent/GlobalAgentDrawer.tsx",
      "src/client/components/agent/AgentHitlActionCard.tsx",
      "src/client/components/agent/AgentCardActionBar.tsx",
      "src/client/components/agent/AgentContextCapsule.tsx",
    ];

    for (const relPath of agentFiles) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source, `${relPath} should use --role-primary-ink`).toContain(
        "text-[var(--role-primary-ink)]",
      );
      expect(
        source,
        `${relPath} must not pair bg-[var(--role-primary)] with text-[var(--ink-inverse)]`,
      ).not.toMatch(/bg-\[var\(--role-primary\)\][^\n]*text-\[var\(--ink-inverse\)\]/);
      expect(
        source,
        `${relPath} must not pair k12-btn-primary with text-[var(--ink-inverse)]`,
      ).not.toMatch(/k12-btn-primary[^\n]*text-\[var\(--ink-inverse\)\]/);
    }
  });

  it("keeps SocraticTutorPanel free of hardcoded light-mode Tailwind palette classes", () => {
    const tutorSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/student/SocraticTutorPanel.tsx"),
      "utf8",
    );
    const forbiddenPattern =
      /\b(?:bg-white(?:\/\d+)?|bg-(?:emerald|slate|amber|rose|teal)-(?:50|100|200|600|700|800|900)(?:\/\d+)?|border-(?:emerald|slate|amber|rose)-(?:100|200|300|500)(?:\/\d+)?|text-(?:slate|emerald|amber|rose|teal)-(?:400|500|600|700|800|900))\b/g;
    const matches = tutorSrc.match(forbiddenPattern) ?? [];
    expect(matches).toEqual([]);
  });

  it("hides all visual scrollbars globally and in .k12-scroll-area across WebKit, Firefox, and Legacy Edge while preserving scroll behavior", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).toContain("scrollbar-width: none;");
    expect(css).toContain("-ms-overflow-style: none;");
    expect(css).toMatch(/\*::-webkit-scrollbar\s*\{[^}]*display:\s*none;[^}]*width:\s*0;[^}]*height:\s*0;/);
    expect(css).not.toMatch(/scrollbar-width:\s*thin/);
    expect(css).not.toMatch(/\.k12-scroll-area::-webkit-scrollbar\s*\{[^}]*width:\s*[1-9]/);
  });

  it("defines soft matte input focus tokens and keeps form controls free of heavy focus rings or offsets", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).toContain("--surface-border-focus:");
    expect(css).toContain("--input-focus-ring:");
    expect(css).toMatch(/textarea:focus-visible,\s*select:focus-visible\s*\{[\s\S]*?outline:\s*none;/);

    const inputUiSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/ui/Input.tsx"),
      "utf8",
    );
    expect(inputUiSrc).toContain("focus:border-[var(--surface-border-focus)]");
    expect(inputUiSrc).toContain("focus:ring-1");
    expect(inputUiSrc).not.toMatch(/focus(?:-visible)?:ring-(?:2|3|4)/);

    const heavyFocusRegex =
      /\b(?:focus(?:-visible|-within)?:ring-(?:2|3|4)|focus(?:-visible|-within)?:ring-offset-\d)\b/;
    const tagRe = /<(input|textarea|select|math-field)(?=[\s/>])/g;
    const violations: Array<{ file: string; tag: string; line: number }> = [];

    for (const file of tsxFiles) {
      const source = fs.readFileSync(file, "utf8");
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(source)) !== null) {
        const tag = m[1];
        let i = m.index + m[0].length;
        let braceDepth = 0;
        let inStr: string | null = null;
        while (i < source.length) {
          const ch = source[i];
          if (inStr) {
            if (ch === "\\") {
              i += 2;
              continue;
            }
            if (ch === inStr) inStr = null;
          } else {
            if (ch === '"' || ch === "'" || ch === "`") inStr = ch;
            else if (ch === "{") braceDepth++;
            else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
            else if (ch === ">" && braceDepth === 0) {
              const snippet = source.slice(m.index, i + 1);
              if (
                !(
                  tag === "input" &&
                  /type\s*=\s*["'](?:hidden|checkbox|radio|file)["']/.test(snippet)
                ) &&
                heavyFocusRegex.test(snippet)
              ) {
                const line = source.slice(0, m.index).split("\n").length;
                violations.push({
                  file: path.relative(process.cwd(), file),
                  tag,
                  line,
                });
              }
              break;
            }
          }
          i++;
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("separates foreground accent tokens (--role-accent-fg, --parent-accent-fg) from button background tokens and meets WCAG 2.1 AA (>= 4.5:1) across light and dark surfaces", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const hexToRgb = (hex: string): [number, number, number] => [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const contrast = (a: string, b: string) => {
      const l1 = luminance(hexToRgb(a));
      const l2 = luminance(hexToRgb(b));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const extractBlock = (pattern: RegExp) => {
      const match = css.match(pattern);
      expect(match, `Missing CSS block for ${pattern}`).not.toBeNull();
      return match![1];
    };
    const readHex = (block: string, token: string) => {
      const m = block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
      expect(m, `Missing hex token ${token}`).not.toBeNull();
      return m![1];
    };

    const lightRoot = extractBlock(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const darkRoot = extractBlock(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
    const teacherLight = extractBlock(/:root,\s*\[data-role="teacher"\]\s*\{([\s\S]*?)\n\}/);
    const studentLight = extractBlock(/\n\[data-role="student"\]\s*\{([\s\S]*?)\n\}/);
    const parentLight = extractBlock(/\n\[data-role="parent"\]\s*\{([\s\S]*?)\n\}/);
    const teacherDark = extractBlock(
      /\[data-theme="dark"\]\[data-role="teacher"\][^{]*\{([\s\S]*?)\n\}/,
    );
    const studentDark = extractBlock(
      /\[data-theme="dark"\]\[data-role="student"\][^{]*\{([\s\S]*?)\n\}/,
    );
    const parentDark = extractBlock(
      /\[data-theme="dark"\]\[data-role="parent"\][^{]*\{([\s\S]*?)\n\}/,
    );

    const lightSurfaces = [
      readHex(lightRoot, "--surface-card"),
      readHex(lightRoot, "--surface-canvas"),
      readHex(lightRoot, "--parent-card-sub"),
    ];
    const darkSurfaces = [
      readHex(darkRoot, "--surface-card"),
      readHex(darkRoot, "--parent-card-sub"),
      "#0f172a",
      "#1e293b",
    ];

    // --parent-accent-fg must meet >= 4.5:1 on light and dark surfaces while --parent-accent-bg stays calibrated for white text
    const parentAccentFgLight = readHex(lightRoot, "--parent-accent-fg");
    const parentAccentFgDark = readHex(darkRoot, "--parent-accent-fg");
    const parentAccentBgDark = readHex(darkRoot, "--parent-accent-bg");
    expect(contrast(parentAccentBgDark, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    for (const bg of lightSurfaces) {
      expect(
        contrast(parentAccentFgLight, bg),
        `light --parent-accent-fg ${parentAccentFgLight} on ${bg}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of darkSurfaces) {
      expect(
        contrast(parentAccentFgDark, bg),
        `dark --parent-accent-fg ${parentAccentFgDark} on ${bg}`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // --role-accent-fg across all 3 roles in light and dark themes
    for (const [role, block] of [
      ["teacher", teacherLight],
      ["student", studentLight],
      ["parent", parentLight],
    ] as const) {
      const fg = readHex(block, "--role-accent-fg");
      for (const bg of ["#ffffff", "#f8f7f4"]) {
        expect(contrast(fg, bg), `light ${role} --role-accent-fg ${fg} on ${bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }

    for (const [role, block] of [
      ["teacher", teacherDark],
      ["student", studentDark],
      ["parent", parentDark],
    ] as const) {
      const fg = readHex(block, "--role-accent-fg");
      for (const bg of darkSurfaces) {
        expect(contrast(fg, bg), `dark ${role} --role-accent-fg ${fg} on ${bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }

    // Parent foreground call sites must use --role-accent-fg (not --role-primary)
    const parentShellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/parent/ParentWorkbenchShell.tsx"),
      "utf8",
    );
    const parentWorkspaceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/views/ParentWorkspace.tsx"),
      "utf8",
    );
    expect(parentShellSrc).toContain("text-[var(--role-accent-fg)]");
    expect(parentWorkspaceSrc).toContain("text-[var(--role-accent-fg)]");
  });

  it("ensures --auth-obsidian-muted meets WCAG 2.1 AA (>= 4.5:1) and eliminates legacy indigo residuals in AuthScreen, Button, CSS, and index.html", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const authSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    const buttonSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/ui/Button.tsx"),
      "utf8",
    );
    const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");

    const mutedMatch = css.match(/--auth-obsidian-muted:\s*(#[0-9a-fA-F]{6})\s*;/);
    expect(mutedMatch, "Missing --auth-obsidian-muted token").not.toBeNull();
    const mutedHex = mutedMatch![1];

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };
    const contrast = (a: string, b: string) => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    for (const bg of ["#17171a", "#111114", "#131315"]) {
      expect(
        contrast(mutedHex, bg),
        `--auth-obsidian-muted ${mutedHex} must be >= 4.5:1 on ${bg}`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Zero legacy indigo button & entry branding residuals
    expect(authSrc).not.toContain('variant="indigo"');
    expect(buttonSrc).not.toContain("auth-indigo-btn");
    expect(buttonSrc).not.toMatch(/\bindigo\s*:/);
    expect(css).not.toContain(".auth-indigo-btn");
    expect(css).not.toContain("#3730a3");
    expect(css).not.toContain("#4338ca");
    expect(html.toLowerCase()).not.toContain("#4f46e5");
  });

  it("ensures --ink-muted meets WCAG 2.1 AA (>= 4.5:1) against --surface-muted and --student-soft-card in both light and dark themes", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    const lightRoot = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkRoot = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    const toLinear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const luminance = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };
    const contrast = (a: string, b: string) => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const readHex = (block: string, token: string) => {
      const m = block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
      expect(m, `Missing hex token ${token}`).not.toBeNull();
      return m![1];
    };

    const lightMuted = readHex(lightRoot, "--ink-muted");
    const lightSurfaceMuted = readHex(lightRoot, "--surface-muted");
    const lightStudentSoftCard = readHex(lightRoot, "--student-soft-card");
    expect(
      contrast(lightMuted, lightSurfaceMuted),
      `light --ink-muted ${lightMuted} on --surface-muted ${lightSurfaceMuted}`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(lightMuted, lightStudentSoftCard),
      `light --ink-muted ${lightMuted} on --student-soft-card ${lightStudentSoftCard}`,
    ).toBeGreaterThanOrEqual(4.5);

    const darkMuted = readHex(darkRoot, "--ink-muted");
    const darkSurfaceMuted = readHex(darkRoot, "--surface-muted");
    const darkStudentSoftCard = readHex(darkRoot, "--student-soft-card");
    expect(
      contrast(darkMuted, darkSurfaceMuted),
      `dark --ink-muted ${darkMuted} on --surface-muted ${darkSurfaceMuted}`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(darkMuted, darkStudentSoftCard),
      `dark --ink-muted ${darkMuted} on --student-soft-card ${darkStudentSoftCard}`,
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("forbids low-contrast hardcoded slate-400/slate-500 and emerald-600/teal-600 white-text combinations across the 5 migrated teacher/student panels", () => {
    const migratedPanels = [
      "src/client/components/student/StudentOverviewPanel.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
      "src/client/components/teacher/AssignmentsGradingPanel.tsx",
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/components/student/StudentAssignmentsPanel.tsx",
    ];

    const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
      { name: "text-slate-400", regex: /\btext-slate-400\b/ },
      { name: "text-slate-500", regex: /\btext-slate-500\b/ },
      {
        name: "bg-emerald-600 + text-white",
        regex: /\bbg-emerald-600\b[^\n]*\btext-white\b|\btext-white\b[^\n]*\bbg-emerald-600\b/,
      },
      {
        name: "bg-teal-600 + text-white",
        regex: /\bbg-teal-600\b[^\n]*\btext-white\b|\btext-white\b[^\n]*\bbg-teal-600\b/,
      },
    ];

    const violations: Array<{ file: string; rule: string }> = [];
    for (const relPath of migratedPanels) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      for (const { name, regex } of forbiddenPatterns) {
        if (regex.test(source)) {
          violations.push({ file: relPath, rule: name });
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("upgrades e2e/trirole-smoke.mjs contrast audit to normalize CSS Color 4 (oklch/color()) and fail-closed on unparseable colors", async () => {
    const smokePath = path.resolve(process.cwd(), "e2e/trirole-smoke.mjs");
    const smokeSrc = fs.readFileSync(smokePath, "utf8");

    expect(smokeSrc).toContain("parseCssColor");
    expect(smokeSrc).toContain('getContext("2d", { willReadFrequently: true })');
    expect(smokeSrc).toContain("unparseableColorCount");
    expect(smokeSrc).toContain("unparseableColors");
    expect(smokeSrc).toContain('reason: "unparseable-color"');
    expect(smokeSrc).toContain('reason: "unparseable-background-color"');
    expect(smokeSrc).not.toContain("const parseRgba =");

    const smokeMod = (await import(path.resolve(process.cwd(), "e2e/trirole-smoke.mjs"))) as {
      extractGradientColorStops: (bgImage: string) => string[];
      isTransparentCssColor: (raw: string) => boolean;
    };

    expect(
      smokeMod.extractGradientColorStops(
        "linear-gradient(135deg, oklch(0.55 0.12 165) 0%, color(srgb 0.02 0.47 0.34) 100%)",
      ),
    ).toEqual(["oklch(0.55 0.12 165)", "color(srgb 0.02 0.47 0.34)"]);

    expect(
      smokeMod.extractGradientColorStops("linear-gradient(180deg, #fcfaf6 0%, rgb(246, 241, 232) 100%)"),
    ).toEqual(["#fcfaf6", "rgb(246, 241, 232)"]);

    expect(smokeMod.extractGradientColorStops("none")).toEqual([]);

    expect(smokeMod.isTransparentCssColor("transparent")).toBe(true);
    expect(smokeMod.isTransparentCssColor("rgba(0, 0, 0, 0)")).toBe(true);
    expect(smokeMod.isTransparentCssColor("oklch(0.6 0.1 180 / 0)")).toBe(true);
    expect(smokeMod.isTransparentCssColor("oklch(0.6 0.1 180)")).toBe(false);
    expect(smokeMod.isTransparentCssColor("color(srgb 0.1 0.2 0.3)")).toBe(false);
  });
});
