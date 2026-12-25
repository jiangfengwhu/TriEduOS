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

  it("maps translucent bg-white surface overlays for dark theme", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    for (const alpha of ["60", "70", "80", "85", "90", "95"]) {
      expect(css).toContain(`[data-theme="dark"] .bg-white\\/${alpha}`);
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
});
