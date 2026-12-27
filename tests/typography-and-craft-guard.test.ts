import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TINY_FONT_SIZE_RE = /\btext-\[(?:[0-9]|10|11)(?:\.\d+)?px\]/;
const UPPERCASE_RE = /\buppercase\b/;
const WIDE_TRACKING_RE = /\btracking-(?:wide|wider|widest)\b/;
const PERSISTENT_PULSE_RE = /\banimate-pulse\b/;

function walkClientFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkClientFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function hasWhitelistComment(lines: string[], idx: number, marker: string): boolean {
  const cur = lines[idx] ?? "";
  const prev = idx > 0 ? (lines[idx - 1] ?? "") : "";
  return cur.includes(marker) || prev.includes(marker);
}

export function scanTinyFontSizes(source: string, fileLabel = "<input>"): string[] {
  const violations: string[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = line.match(TINY_FONT_SIZE_RE);
    if (match && !hasWhitelistComment(lines, i, "typography-allow:")) {
      violations.push(`${fileLabel}:${i + 1}: ${match[0]}`);
    }
  }
  return violations;
}

export function scanDecorativeUppercaseTracking(source: string, fileLabel = "<input>"): string[] {
  const violations: string[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      UPPERCASE_RE.test(line) &&
      WIDE_TRACKING_RE.test(line) &&
      !hasWhitelistComment(lines, i, "typography-allow:")
    ) {
      violations.push(`${fileLabel}:${i + 1}: ${line.trim()}`);
    }
  }
  return violations;
}

export function scanPersistentPulse(source: string, fileLabel = "<input>"): string[] {
  const violations: string[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (PERSISTENT_PULSE_RE.test(line) && !hasWhitelistComment(lines, i, "motion-allow:")) {
      violations.push(`${fileLabel}:${i + 1}: ${line.trim()}`);
    }
  }
  return violations;
}

describe("Site-Wide Typography Scale & Visual Craft Static Guards", () => {
  const clientDir = path.resolve(process.cwd(), "src/client");
  const clientFiles = walkClientFiles(clientDir);

  it("consolidates CJK-Latin typography scale tokens with 12px caption floor and tabular-nums in index.css", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");
    expect(css).toContain("--text-display: 2rem;");
    expect(css).toContain("--text-title: 1.125rem;");
    expect(css).toContain("--text-body: 0.875rem;");
    expect(css).toContain("--text-lead: 0.8125rem;");
    expect(css).toContain("--text-caption: 0.75rem;");
    expect(css).toContain("font-variant-numeric: tabular-nums;");
  });

  it("enforces zero hardcoded <12px font sizes (text-[9px]/text-[10px]/text-[11px]) across src/client", () => {
    const violations: string[] = [];
    for (const file of clientFiles) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      const source = fs.readFileSync(file, "utf8");
      violations.push(...scanTinyFontSizes(source, rel));
    }
    expect(violations).toEqual([]);
  });

  it("enforces zero non-code decorative uppercase + wide-tracking micro-labels across src/client", () => {
    const violations: string[] = [];
    for (const file of clientFiles) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      const source = fs.readFileSync(file, "utf8");
      violations.push(...scanDecorativeUppercaseTracking(source, rel));
    }
    expect(violations).toEqual([]);
  });

  it("enforces zero persistent animate-pulse animations across src/client", () => {
    const violations: string[] = [];
    for (const file of clientFiles) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      const source = fs.readFileSync(file, "utf8");
      violations.push(...scanPersistentPulse(source, rel));
    }
    expect(violations).toEqual([]);
  });

  it("preserves AuthScreen visual craft contracts (no telemetry noise, no non-code mono KPIs, no mobile subtitle clip)", () => {
    const authSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );

    expect(authSrc).not.toContain("K12 · OS");
    expect(authSrc).not.toContain("/ 03");
    expect(authSrc).not.toContain("t.brand.k12Badge");
    expect(authSrc).not.toContain("transition-all");
    expect(authSrc).toContain("transition-[width]");

    // Only the reset token input should use font-mono in AuthScreen
    const monoMatches = authSrc.match(/\bfont-mono\b/g) ?? [];
    expect(monoMatches.length).toBe(1);

    // Mobile subtitle should not be truncated with ellipsis
    expect(authSrc).not.toMatch(/truncate[^>]*>\s*\{t\.brand\.subtitle\}/);
  });

  it("keeps TextbookLibraryPanel primary/secondary reading CTAs at >=12px", () => {
    const tbSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/textbooks/TextbookLibraryPanel.tsx"),
      "utf8",
    );
    expect(tbSrc).toContain("开始阅读");
    expect(tbSrc).toContain("查看目录");
    expect(scanTinyFontSizes(tbSrc, "TextbookLibraryPanel.tsx")).toEqual([]);
  });

  it("detects regressions and respects explicit whitelist comments in unit checks", () => {
    const badTiny = '<span className="text-[10px] font-medium">tiny</span>';
    expect(scanTinyFontSizes(badTiny)).toHaveLength(1);

    const allowedKbd =
      '/* typography-allow: kbd */\n<kbd className="font-mono text-[10px]">⌘K</kbd>';
    expect(scanTinyFontSizes(allowedKbd)).toEqual([]);

    const badUpper = '<p className="text-xs font-bold uppercase tracking-wider">Label</p>';
    expect(scanDecorativeUppercaseTracking(badUpper)).toHaveLength(1);

    const allowedCode =
      '// typography-allow: code\n<code className="font-mono uppercase tracking-wider">CLS-8821</code>';
    expect(scanDecorativeUppercaseTracking(allowedCode)).toEqual([]);

    const badPulse = '<span className="h-2 w-2 rounded-full animate-pulse" />';
    expect(scanPersistentPulse(badPulse)).toHaveLength(1);

    const allowedPulse =
      '/* motion-allow: pulse */\n<span className="h-2 w-2 rounded-full animate-pulse" />';
    expect(scanPersistentPulse(allowedPulse)).toEqual([]);
  });
});
