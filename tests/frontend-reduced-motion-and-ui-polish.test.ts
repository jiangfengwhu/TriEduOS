import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getScrollBehavior, prefersReducedMotion } from "@/lib/scroll-behavior";

const ROOT = resolve(__dirname, "..");
const CLIENT_DIR = resolve(ROOT, "src/client");
const UI_DIR = resolve(CLIENT_DIR, "components/ui");

function walkTsxFiles(dir: string, excludeDirNames: ReadonlySet<string> = new Set()): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      if (excludeDirNames.has(entry)) continue;
      result.push(...walkTsxFiles(fullPath, excludeDirNames));
    } else if (fullPath.endsWith(".ts") || fullPath.endsWith(".tsx")) {
      result.push(fullPath);
    }
  }
  return result;
}

describe("统一减弱动效滚动工具与微交互/原语规范回归护栏", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it("1. getScrollBehavior 与 prefersReducedMotion 同时响应媒体查询与 [data-motion='reduced']", () => {
    // 默认无减弱动效 -> smooth
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: () => null },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    expect(prefersReducedMotion()).toBe(false);
    expect(getScrollBehavior()).toBe("smooth");

    // 仅媒体查询 prefers-reduced-motion: reduce -> auto
    (globalThis as { window?: unknown }).window = {
      matchMedia: (q: string) => ({ matches: q.includes("prefers-reduced-motion: reduce") }),
    };
    expect(prefersReducedMotion()).toBe(true);
    expect(getScrollBehavior()).toBe("auto");

    // 仅 DOM 根节点 [data-motion="reduced"] -> auto
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: (k: string) => (k === "data-motion" ? "reduced" : null) },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    expect(prefersReducedMotion()).toBe(true);
    expect(getScrollBehavior()).toBe("auto");

    // 仅目标元素祖先存在 [data-motion="reduced"] -> auto
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: () => null },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    const fakeEl = {
      closest: (sel: string) => (sel === '[data-motion="reduced"]' ? {} : null),
    } as unknown as Element;
    expect(prefersReducedMotion(fakeEl)).toBe(true);
    expect(getScrollBehavior(fakeEl)).toBe("auto");
  });

  it("2. 全仓 src/client/ 不再存在绕过 getScrollBehavior() 的硬编码 behavior: 'smooth'", () => {
    const violations: string[] = [];
    for (const file of walkTsxFiles(CLIENT_DIR)) {
      const rel = relative(ROOT, file);
      if (rel === "src/client/lib/scroll-behavior.ts") continue;
      const content = readFileSync(file, "utf8");
      if (/behavior\s*:\s*["']smooth["']/.test(content)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("3. tri-edu-theme.css 为 .paper-scan-indeterminate-bar 提供 prefers-reduced-motion 与 [data-motion='reduced'] 静态兜底", () => {
    const css = readFileSync(resolve(CLIENT_DIR, "styles/tri-edu-theme.css"), "utf8");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.paper-scan-indeterminate-bar[\s\S]*animation:\s*none;/);
    expect(css).toMatch(/\[data-motion="reduced"\]\s*\.paper-scan-indeterminate-bar\s*\{[\s\S]*animation:\s*none;/);
  });

  it("4. components/ui/ 零 text-[11px]、零 transition-all，且 sheet.tsx 关闭文案随语言本地化", () => {
    const uiFiles = walkTsxFiles(UI_DIR);
    const tinyFontViolations: string[] = [];
    const transitionAllViolations: string[] = [];

    for (const file of uiFiles) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      if (src.includes("text-[11px]")) tinyFontViolations.push(rel);
      if (/\btransition-all\b/.test(src)) transitionAllViolations.push(rel);
    }

    expect(tinyFontViolations).toEqual([]);
    expect(transitionAllViolations).toEqual([]);

    const sheetSrc = readFileSync(resolve(UI_DIR, "sheet.tsx"), "utf8");
    expect(sheetSrc).toContain("useI18n");
    expect(sheetSrc).toContain('locale === "en" ? "Close" : "关闭"');
    expect(sheetSrc).not.toContain('<span className="sr-only">Close</span>');
  });

  it("5. PhotoAnnotationCanvas 工具栏与预览按钮具备完整中文 aria-label、aria-pressed、按压触感与焦点环，且横向区使用 ScrollCueContainer", () => {
    const src = readFileSync(
      resolve(CLIENT_DIR, "components/assignments/PhotoAnnotationCanvas.tsx"),
      "utf8",
    );
    expect(src).toContain("ScrollCueContainer");
    expect(src).not.toContain("overflow-x-auto");
    expect(src).toContain('aria-label={`选择画笔颜色：${swatch.label}`}');
    expect(src).toContain('aria-label={`选择画笔粗细：${preset.label}`}');
    expect(src).toContain('aria-label="放大查看老师红笔批改图"');
    expect(src).toContain("aria-pressed={color === swatch.value}");
    expect(src).toContain("aria-pressed={strokeWidth === preset.value}");
    expect(src).toContain("active:scale-[0.98]");
    expect(src).toContain("focus-visible:ring-2");
  });

  it("6. 目标骨架屏文件均已接入 <Reveal>，目标空状态均已补齐 <EmptyMedia>", () => {
    const skeletonRevealFiles = [
      "src/client/features/parent/shared.tsx",
      "src/client/features/student/shared.tsx",
      "src/client/features/teacher/shared.tsx",
      "src/client/features/shell/NotificationInboxDrawer.tsx",
      "src/client/features/shell/NotificationPreferencesDialog.tsx",
      "src/client/features/student/TextbookInlineAnalysisCard.tsx",
      "src/client/features/teacher/SubstituteHandoverPackSheet.tsx",
    ];
    for (const rel of skeletonRevealFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应接入 <Reveal>`).toContain("<Reveal");
    }

    const emptyMediaTargets = [
      { file: "src/client/features/teacher/SchoolStaffManagementPanel.tsx", seed: "staff-empty" },
      { file: "src/client/features/teacher/TeacherAssignmentsView.tsx", seed: "question-analytics-empty" },
      { file: "src/client/features/teacher/TeacherClassesView.tsx", seed: "profile360-empty" },
      { file: "src/client/features/teacher/TermReportCardDrawer.tsx", seed: "trc-empty" },
    ];
    for (const { file, seed } of emptyMediaTargets) {
      const src = readFileSync(resolve(ROOT, file), "utf8");
      const idx = src.indexOf(`seed="${seed}"`);
      expect(idx, `${file} 应包含 ${seed}`).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 400);
      expect(block, `${file} (${seed}) 应包含 <EmptyMedia`).toContain("<EmptyMedia");
    }
  });

  it("7. e2e/trirole-smoke.mjs 包含 prefers-reduced-motion: reduce 媒体模拟护栏", () => {
    const smokeSrc = readFileSync(resolve(ROOT, "e2e/trirole-smoke.mjs"), "utf8");
    expect(smokeSrc).toContain("auditReducedMotionCompliance");
    expect(smokeSrc).toContain('emulateMedia({ reducedMotion: "reduce" })');
    expect(smokeSrc).toContain("(prefers-reduced-motion: reduce)");
  });
});
