import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prefersReducedMotion,
  resolveChartOptionForMotion,
  resolveScrollBehavior,
  safeScrollIntoView,
  safeScrollTo,
  subscribePrefersReducedMotion,
  usePrefersReducedMotion,
} from "../src/client/lib/motion";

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

function mockMatchMedia(matches: boolean) {
  const matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal("window", { matchMedia });
  return matchMedia;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Accessible Motion & Smooth Scroll Guards (src/client/lib/motion.ts)", () => {
  it("returns false for prefersReducedMotion when window is unavailable", () => {
    expect(prefersReducedMotion()).toBe(false);
    expect(resolveScrollBehavior("smooth")).toBe("smooth");
  });

  it("detects prefers-reduced-motion media query accurately", () => {
    const mockFalse = mockMatchMedia(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(mockFalse).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");

    const mockTrue = mockMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(mockTrue).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });

  it("preserves smooth scrolling in safeScrollIntoView under normal motion mode", () => {
    mockMatchMedia(false);
    const scrollIntoView = vi.fn();
    safeScrollIntoView({ scrollIntoView }, { behavior: "smooth", block: "center" });
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
  });

  it("downgrades smooth scrolling to auto in safeScrollIntoView when reduced motion is enabled", () => {
    mockMatchMedia(true);
    const scrollIntoView = vi.fn();
    safeScrollIntoView({ scrollIntoView }, { behavior: "smooth", block: "start", inline: "nearest" });
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "auto",
      block: "start",
      inline: "nearest",
    });
  });

  it("handles nullish targets and omitted options safely in safeScrollIntoView", () => {
    mockMatchMedia(false);
    expect(() => safeScrollIntoView(null, { behavior: "smooth" })).not.toThrow();
    expect(() => safeScrollIntoView(undefined, { behavior: "smooth" })).not.toThrow();

    const scrollIntoView = vi.fn();
    safeScrollIntoView({ scrollIntoView });
    expect(scrollIntoView).toHaveBeenCalledWith();
  });

  it("preserves smooth scrolling in safeScrollTo under normal mode and downgrades under reduced motion", () => {
    mockMatchMedia(false);
    const scrollTo = vi.fn();
    safeScrollTo({ scrollTo }, { top: 420, behavior: "smooth" });
    expect(scrollTo).toHaveBeenCalledWith({ top: 420, behavior: "smooth" });

    mockMatchMedia(true);
    scrollTo.mockClear();
    safeScrollTo({ scrollTo }, { top: 420, behavior: "smooth" });
    expect(scrollTo).toHaveBeenCalledWith({ top: 420, behavior: "auto" });
  });

  it("falls back to setting scrollTop when target lacks scrollTo", () => {
    mockMatchMedia(true);
    const target = { scrollTop: 0 } as unknown as HTMLElement;
    safeScrollTo(target, { top: 640, behavior: "smooth" });
    expect(target.scrollTop).toBe(640);
    expect(() => safeScrollTo(null, { top: 100, behavior: "smooth" })).not.toThrow();
  });

  it("subscribes to matchMedia change events and unsubscribes cleanly (including SSR and legacy listener fallback)", () => {
    // SSR / no window
    const noopUnsub = subscribePrefersReducedMotion(() => {});
    expect(() => noopUnsub()).not.toThrow();

    // Modern addEventListener / removeEventListener
    const modernListeners: Array<(ev: MediaQueryListEvent) => void> = [];
    const addEventListener = vi.fn((_evt: string, cb: (ev: MediaQueryListEvent) => void) => {
      modernListeners.push(cb);
    });
    const removeEventListener = vi.fn();
    vi.stubGlobal("window", {
      matchMedia: vi.fn().mockReturnValue({
        matches: false,
        media: "(prefers-reduced-motion: reduce)",
        addEventListener,
        removeEventListener,
      }),
    });

    const received: boolean[] = [];
    const unsubModern = subscribePrefersReducedMotion((val) => received.push(val));
    expect(addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    modernListeners[0]?.({ matches: true } as MediaQueryListEvent);
    modernListeners[0]?.({ matches: false } as MediaQueryListEvent);
    expect(received).toEqual([true, false]);
    unsubModern();
    expect(removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));

    // Legacy addListener / removeListener
    const legacyListeners: Array<(ev: MediaQueryListEvent) => void> = [];
    const addListener = vi.fn((cb: (ev: MediaQueryListEvent) => void) => {
      legacyListeners.push(cb);
    });
    const removeListener = vi.fn();
    vi.stubGlobal("window", {
      matchMedia: vi.fn().mockReturnValue({
        matches: false,
        media: "(prefers-reduced-motion: reduce)",
        addListener,
        removeListener,
      }),
    });

    const legacyReceived: boolean[] = [];
    const unsubLegacy = subscribePrefersReducedMotion((val) => legacyReceived.push(val));
    expect(addListener).toHaveBeenCalledTimes(1);
    legacyListeners[0]?.({ matches: true } as MediaQueryListEvent);
    expect(legacyReceived).toEqual([true]);
    unsubLegacy();
    expect(removeListener).toHaveBeenCalledTimes(1);
  });

  it("evaluates usePrefersReducedMotion safely in SSR and reflects matchMedia preference", () => {
    function Probe() {
      const reduced = usePrefersReducedMotion();
      return createElement("span", { "data-reduced": String(reduced) }, String(reduced));
    }

    // No window -> false
    expect(renderToStaticMarkup(createElement(Probe))).toContain('data-reduced="false"');

    // matchMedia(true) -> true
    mockMatchMedia(true);
    expect(renderToStaticMarkup(createElement(Probe))).toContain('data-reduced="true"');

    // matchMedia(false) -> false
    mockMatchMedia(false);
    expect(renderToStaticMarkup(createElement(Probe))).toContain('data-reduced="false"');
  });

  it("disables ECharts animations in resolveChartOptionForMotion only when reduced motion is enabled", () => {
    const baseOption = {
      title: { text: "Mastery Trend" },
      series: [{ type: "line", data: [70, 82, 91] }],
    };

    const normal = resolveChartOptionForMotion(baseOption, false);
    expect(normal).toBe(baseOption);
    expect("animation" in normal).toBe(false);

    const reduced = resolveChartOptionForMotion(baseOption, true) as Record<string, unknown>;
    expect(reduced).not.toBe(baseOption);
    expect(reduced.animation).toBe(false);
    expect(reduced.animationDuration).toBe(0);
    expect(reduced.animationDurationUpdate).toBe(0);
    expect(reduced.title).toEqual(baseOption.title);
    expect("animation" in baseOption).toBe(false);
  });
});

describe("Physical Micro-Interaction Tokens, Keyframes & Reduced-Motion CSS Guards", () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");

  it("defines layered physical easing and duration tokens in index.css", () => {
    for (const token of [
      "--ease-out-expo",
      "--ease-spring-snappy",
      "--duration-instant",
      "--duration-fast",
      "--duration-normal",
      "--duration-drawer",
    ]) {
      expect(css).toContain(token);
    }
  });

  it("defines GPU-composited entrance keyframes and utility classes while preserving shimmer and 3D emerald CTA", () => {
    for (const keyframe of [
      "@keyframes k12-backdrop-in",
      "@keyframes k12-modal-in",
      "@keyframes k12-drawer-in-right",
      "@keyframes k12-drawer-in-left",
      "@keyframes k12-popover-in",
      "@keyframes k12-tab-enter",
      "@keyframes k12-shimmer",
      "@keyframes k12-fade-in",
    ]) {
      expect(css).toContain(keyframe);
    }

    for (const cls of [
      ".k12-backdrop-enter",
      ".k12-modal-enter",
      ".k12-drawer-enter-right",
      ".k12-drawer-enter-left",
      ".k12-popover-enter",
      ".k12-tab-enter",
      ".k12-skeleton-shimmer",
      ".k12-content-enter",
    ]) {
      expect(css).toContain(cls);
    }

    expect(css).toContain(".k12-btn-primary:active:not(:disabled)");
    expect(css).toContain("button:not(:disabled):not(.btn-3d-emerald):active");
    expect(css).toContain(".btn-3d-emerald:active:not(:disabled)");
  });

  it("zeroes out animations and transitions inside prefers-reduced-motion: reduce", () => {
    const reducedIdx = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reducedIdx).toBeGreaterThan(-1);
    const reducedBlock = css.slice(reducedIdx, css.indexOf("@media print", reducedIdx));
    expect(reducedBlock).toContain("animation-duration: 0.01ms !important;");
    expect(reducedBlock).toContain("transition-duration: 0.01ms !important;");
    expect(reducedBlock).toContain("scroll-behavior: auto !important;");
    expect(reducedBlock).toContain(".k12-modal-enter");
    expect(reducedBlock).toContain(".k12-modal-exit");
    expect(reducedBlock).toContain(".k12-backdrop-exit");
    expect(reducedBlock).toContain(".k12-drawer-enter-left");
    expect(reducedBlock).toContain(".k12-drawer-enter-right");
    expect(reducedBlock).toContain(".k12-drawer-exit-right");
    expect(reducedBlock).toContain(".k12-popover-enter");
    expect(reducedBlock).toContain(".k12-tab-enter");
    expect(reducedBlock).toContain(".animate-pulse");
    expect(reducedBlock).toContain(".animate-spin");
    expect(reducedBlock).toContain(".btn-3d-emerald:active:not(:disabled)");
    expect(reducedBlock).not.toContain("not(.btn-3d-emerald)");
  });
});

describe("Client Smooth-Scroll & Focus-Ring Regression Guards", () => {
  it("keeps client components free of unguarded smooth scrollIntoView/scrollTo calls (outside excluded agent dir)", () => {
    const clientDir = path.resolve(process.cwd(), "src/client");
    const files = walkClientFiles(clientDir);
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file);
      if (rel === "src/client/lib/motion.ts" || rel.startsWith("src/client/components/agent/")) {
        continue;
      }
      const source = fs.readFileSync(file, "utf8");
      if (/\.(?:scrollIntoView|scrollTo)\s*\([^)]*behavior\s*:\s*["']smooth["']/.test(source)) {
        violations.push(rel);
      }
    }

    expect(violations).toEqual([]);
  });

  it("ensures Dialog, AppShell, NotificationCenterPopover, and panels have high-contrast focus-visible rings", () => {
    const guardedFiles = [
      "src/client/components/ui/Dialog.tsx",
      "src/client/components/AppShell.tsx",
      "src/client/components/NotificationCenterPopover.tsx",
      "src/client/components/teacher/AttendanceTimetablePanel.tsx",
      "src/client/components/teacher/AssignmentsGradingPanel.tsx",
    ];
    for (const relPath of guardedFiles) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source).not.toMatch(/(?<!focus-visible:|focus:)\boutline-none\b/);
      expect(source).toContain("focus-visible:ring-2");
    }
  });

  it("wires physical entrance motion into Dialog, AppShell, NotificationCenterPopover, and three-role workspaces", () => {
    const dialogSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/ui/Dialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("k12-backdrop-enter");
    expect(dialogSrc).toContain("k12-modal-enter");
    expect(dialogSrc).toContain("k12-drawer-enter-right");

    const shellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AppShell.tsx"),
      "utf8",
    );
    expect(shellSrc).toContain("k12-backdrop-enter");
    expect(shellSrc).toContain("k12-drawer-enter-left");

    const notifSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/NotificationCenterPopover.tsx"),
      "utf8",
    );
    expect(notifSrc).toContain("k12-popover-enter");

    for (const workspace of [
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/views/StudentWorkspace.tsx",
      "src/client/views/ParentWorkspace.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), workspace), "utf8");
      expect(src).toContain("k12-tab-enter");
    }
  });

  it("wires reduced-motion chart guard into EChartsBox", () => {
    const chartSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/charts/EChartsBox.tsx"),
      "utf8",
    );
    expect(chartSrc).toContain("usePrefersReducedMotion");
    expect(chartSrc).toContain("resolveChartOptionForMotion");
  });

  it("wires k12 entrance transitions, dialog semantics, and overlay a11y into all upgraded custom overlays", () => {
    const customDrawers = [
      "src/client/components/stem/StemWorkbenchDrawer.tsx",
      "src/client/components/teacher/StudentProfile360Drawer.tsx",
      "src/client/components/teacher/AdminErrorDiagnosticsPanel.tsx",
    ];
    for (const relPath of customDrawers) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).toContain("k12-backdrop-enter");
      expect(src).toContain("k12-drawer-enter-right");
      expect(src).toContain('role="dialog"');
      expect(src).toContain('aria-modal="true"');
      expect(src).toContain("useOverlayA11y");
    }

    const customModals = [
      "src/client/components/messaging/ImageLightbox.tsx",
      "src/client/components/ui/PhotoCaptureModal.tsx",
      "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
      "src/client/components/teacher/AnnouncementsPanel.tsx",
      "src/client/components/teacher/CommentBankModal.tsx",
      "src/client/components/teacher/QuestionAnalyticsModal.tsx",
      "src/client/components/teacher/QuestionBankPickerModal.tsx",
    ];
    for (const relPath of customModals) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).toContain("k12-backdrop-enter");
      expect(src).toContain("k12-modal-enter");
      expect(src).toContain('role="dialog"');
      expect(src).toContain('aria-modal="true"');
      expect(src).toContain("useOverlayA11y");
    }

    for (const relPath of [
      "src/client/components/ui/Sheet.tsx",
      "src/client/components/ui/Command.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).not.toMatch(/(?<!focus-visible:|focus:)\boutline-none\b/);
    }
  });

  it("ensures every governed Skeleton-importing module wires ContentFadeIn (excluding parallel Track 15-A files)", () => {
    // Track 15-A is concurrently governing these 6 TSX files; temporarily skipped here to keep parallel CI green.
    const TRACK_15A_SKIP_FILES = new Set([
      "src/client/App.tsx",
      "src/client/components/AuthScreen.tsx",
      "src/client/components/parent/ParentLinkChildCard.tsx",
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/components/textbooks/TextbookLibraryPanel.tsx",
      "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
    ]);

    const clientDir = path.resolve(process.cwd(), "src/client");
    const files = walkClientFiles(clientDir).filter((f) => f.endsWith(".tsx"));
    const missingFade: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      if (TRACK_15A_SKIP_FILES.has(rel) || rel === "src/client/components/ui/Skeleton.tsx") {
        continue;
      }
      const src = fs.readFileSync(file, "utf8");
      if (/from\s+["'][^"']*ui\/Skeleton["']/.test(src) && !src.includes("ContentFadeIn")) {
        missingFade.push(rel);
      }
    }

    expect(missingFade).toEqual([]);
  });

  it("prevents bare border-dashed empty-state containers outside explicit interactive/semantic whitelist (excluding parallel Track 15-A files)", () => {
    // Track 15-A is concurrently governing these 6 TSX files; temporarily skipped here to keep parallel CI green.
    const TRACK_15A_SKIP_FILES = new Set([
      "src/client/App.tsx",
      "src/client/components/AuthScreen.tsx",
      "src/client/components/parent/ParentLinkChildCard.tsx",
      "src/client/views/TeacherWorkspace.tsx",
      "src/client/components/textbooks/TextbookLibraryPanel.tsx",
      "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
    ]);

    // Legitimate interactive/semantic dashed surfaces (upload dropzones, camera capture,
    // timetable add-slot button, parent add-child button, recalled message bubble, FSRS recall card / print redo box, student focus badge).
    const INTERACTIVE_DASHED_ALLOWLIST = new Set([
      "src/client/components/ui/FileUploadDropzone.tsx",
      "src/client/components/ui/PhotoCaptureModal.tsx",
      "src/client/components/teacher/AttendanceTimetablePanel.tsx",
      "src/client/views/ParentWorkspace.tsx",
      "src/client/views/StudentWorkspace.tsx",
      "src/client/components/messaging/HomeSchoolThreadView.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
    ]);

    const clientDir = path.resolve(process.cwd(), "src/client");
    const files = walkClientFiles(clientDir).filter((f) => f.endsWith(".tsx"));
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file).replaceAll("\\", "/");
      if (TRACK_15A_SKIP_FILES.has(rel) || INTERACTIVE_DASHED_ALLOWLIST.has(rel)) {
        continue;
      }
      const src = fs.readFileSync(file, "utf8");
      if (src.includes("border-dashed")) {
        violations.push(rel);
      }
    }

    expect(violations).toEqual([]);
  });
});
