import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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

  it("initializes theme synchronously in index.html to prevent dark-mode FOUC", () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
    expect(html).toContain("trieduos.theme");
    expect(html).toContain("data-theme");
    expect(html).toContain("prefers-color-scheme: dark");
  });

  it("defines semantic surface, ink, tone, and chart tokens for light, eyecare, and dark themes", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    for (const selector of ['[data-theme="light"]', '[data-theme="eyecare"]', '[data-theme="dark"]']) {
      expect(css).toContain(selector);
    }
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
    ]) {
      expect(css).toContain(token);
    }
  });
});
