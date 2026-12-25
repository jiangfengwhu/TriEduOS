import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prefersReducedMotion,
  resolveScrollBehavior,
  safeScrollIntoView,
  safeScrollTo,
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
    expect(reducedBlock).toContain(".k12-drawer-enter-left");
    expect(reducedBlock).toContain(".k12-drawer-enter-right");
    expect(reducedBlock).toContain(".k12-popover-enter");
    expect(reducedBlock).toContain(".k12-tab-enter");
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
});
