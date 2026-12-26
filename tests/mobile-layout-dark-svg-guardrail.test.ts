import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StudentHeroMathVisual } from "../src/client/components/common/EduIllustrations";

const ROOT = path.resolve(process.cwd());

function readFile(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

function hexToRelativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

describe("Mobile 390px Layout Fixes, Dark SVG Semantic Tokens & E2E Guardrails", () => {
  it("ParentWorkbenchShell applies flex-1 min-w-0 and responsive capsule truncation while preserving existing testids & a11y", () => {
    const src = readFile("src/client/components/parent/ParentWorkbenchShell.tsx");

    expect(src).toContain('className="flex min-w-0 flex-1 items-center gap-2 lg:gap-3"');
    expect(src).toContain('data-testid="parent-child-switcher-trigger"');
    expect(src).toContain("inline-flex min-w-0 items-center gap-1.5 rounded-full");
    expect(src).toContain("max-w-[calc(100%-2.25rem)]");
    expect(src).toContain("sm:max-w-[260px]");
    expect(src).toContain('data-testid="parent-header-add-child-btn"');
    expect(src).toContain('data-testid="parent-menu-bind-child-btn"');
    expect(src).toContain('data-testid="command-center-trigger"');
    expect(src).toContain("aria-label={t.parent.bindAnotherChildBtn}");
  });

  it("TextbookLibraryPanel enforces grid-cols-1, min-w-0 split cards, flex-wrap header, and mobile-safe chapter rows", () => {
    const src = readFile("src/client/components/textbooks/TextbookLibraryPanel.tsx");

    expect(src).toContain('className="grid grid-cols-1 gap-6 lg:grid-cols-12"');
    expect(src).toContain('className={`${surfaceClass} min-w-0 p-4 lg:col-span-6`}');
    expect(src).toContain('className="mb-3 flex flex-wrap items-center justify-between gap-2"');
    expect(src).toContain('className={`${surfaceClass} min-w-0 p-5 lg:col-span-6`}');
    expect(src).toContain("min-w-0 flex-1 items-center gap-2 rounded-lg text-left");
    expect(src).toContain("sm:min-w-[200px]");
    expect(src).toContain('className="min-w-0 flex-1 sm:min-w-[200px]"');
  });

  it("EduIllustrations uses semantic --edu-illus-* CSS variables across all 7 subject themes with zero hardcoded hex colors", () => {
    const src = readFile("src/client/components/common/EduIllustrations.tsx");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const subjects: Array<{ input: string; expectedTheme: string }> = [
      { input: "数学", expectedTheme: "math" },
      { input: "物理", expectedTheme: "physics" },
      { input: "化学", expectedTheme: "chemistry" },
      { input: "生物", expectedTheme: "biology" },
      { input: "语文", expectedTheme: "language" },
      { input: "历史", expectedTheme: "humanities" },
      { input: "综合实践", expectedTheme: "general" },
    ];

    for (const { input, expectedTheme } of subjects) {
      const html = renderToStaticMarkup(createElement(StudentHeroMathVisual, { subject: input }));
      expect(html).toContain(`data-subject-theme="${expectedTheme}"`);
      expect(html).toContain(`var(--edu-illus-${expectedTheme}-bg)`);
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it("index.css defines low-glare dark tokens for all 7 subject SVG backdrops and inner surfaces", () => {
    const css = readFile("src/client/index.css");
    const darkBlock = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(darkBlock).toBeTruthy();

    const darkSurfaceTokens = [
      "--edu-illus-surface",
      "--edu-illus-center-dot",
      "--edu-illus-math-bg",
      "--edu-illus-physics-bg",
      "--edu-illus-chemistry-bg",
      "--edu-illus-biology-bg",
      "--edu-illus-language-bg",
      "--edu-illus-humanities-bg",
      "--edu-illus-general-bg",
    ];

    for (const token of darkSurfaceTokens) {
      const match = darkBlock.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
      expect(match, `Missing dark token ${token}`).not.toBeNull();
      const lum = hexToRelativeLuminance(match![1]);
      expect(lum, `Dark token ${token} (${match![1]}) should be low-glare (< 0.15)`).toBeLessThan(
        0.15,
      );
    }
  });

  it("e2e/trirole-smoke.mjs exports reliable 390px overlap and dark SVG glare detectors", async () => {
    const smokeUrl = pathToFileURL(path.resolve(ROOT, "e2e/trirole-smoke.mjs")).href;
    const smokeMod = (await import(smokeUrl)) as {
      MOBILE_LAYOUT_VIEWPORT: { width: number; height: number };
      MOBILE_GUARDRAIL_TABS_BY_ROLE: Record<string, Set<string>>;
      computeBoundingBoxOverlap: (
        a: { left: number; top: number; right: number; bottom: number },
        b: { left: number; top: number; right: number; bottom: number },
      ) => { overlapWidth: number; overlapHeight: number; overlaps: boolean };
      isHighBrightnessDarkSvgFill: (rawFill: string, tagName?: string) => boolean;
    };

    expect(smokeMod.MOBILE_LAYOUT_VIEWPORT).toEqual({ width: 390, height: 844 });
    expect(smokeMod.MOBILE_GUARDRAIL_TABS_BY_ROLE.parent.has("overview")).toBe(true);
    expect(smokeMod.MOBILE_GUARDRAIL_TABS_BY_ROLE.parent.has("weekly-reports")).toBe(true);
    expect(smokeMod.MOBILE_GUARDRAIL_TABS_BY_ROLE.teacher.has("textbooks")).toBe(true);
    expect(smokeMod.MOBILE_GUARDRAIL_TABS_BY_ROLE.student.has("overview")).toBe(true);

    // Positive gap -> zero overlap
    expect(
      smokeMod.computeBoundingBoxOverlap(
        { left: 200, top: 10, right: 228, bottom: 38 },
        { left: 240, top: 10, right: 272, bottom: 42 },
      ),
    ).toEqual({ overlapWidth: 0, overlapHeight: 28, overlaps: false });

    // 13x28px collision (Wave 29 regression case) -> detected
    expect(
      smokeMod.computeBoundingBoxOverlap(
        { left: 220, top: 10, right: 248, bottom: 38 },
        { left: 235, top: 10, right: 267, bottom: 42 },
      ),
    ).toEqual({ overlapWidth: 13, overlapHeight: 28, overlaps: true });

    // Dark SVG glare checks: pure white & pastel backdrops fail, dark matte surfaces & accents pass
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(255, 255, 255)", "path")).toBe(true);
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(236, 253, 245)", "rect")).toBe(true);
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(255, 251, 235)", "rect")).toBe(true);
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(15, 31, 26)", "rect")).toBe(false);
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(24, 24, 29)", "circle")).toBe(false);
    expect(smokeMod.isHighBrightnessDarkSvgFill("rgb(94, 234, 212)", "circle")).toBe(false);
  });
});
