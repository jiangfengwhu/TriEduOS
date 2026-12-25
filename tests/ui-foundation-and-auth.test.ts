import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSonnerTheme } from "../src/client/components/ui/SonnerToaster";
import { cn } from "../src/client/lib/utils";

describe("UI & Motion Foundation Contracts", () => {
  it("merges Tailwind v4 utility classes deterministically via cn()", () => {
    const isHidden = Boolean(0);
    expect(cn("px-2 py-1 text-sm", "px-4", isHidden && "hidden")).toBe("py-1 text-sm px-4");
    expect(cn("rounded-xl border", undefined, "border-indigo-500")).toBe(
      "rounded-xl border border-indigo-500",
    );
  });

  it("maps TriEduOS 3-state appearance themes to Sonner Toaster theme", () => {
    expect(resolveSonnerTheme("light")).toBe("light");
    expect(resolveSonnerTheme("eyecare")).toBe("light");
    expect(resolveSonnerTheme("dark")).toBe("dark");
  });

  it("declares all required UI, motion, and interactive foundation packages in package.json", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };

    for (const dep of [
      "clsx",
      "tailwind-merge",
      "class-variance-authority",
      "@radix-ui/react-slot",
      "@radix-ui/react-tabs",
      "@radix-ui/react-label",
      "motion",
      "cmdk",
      "sonner",
      "vaul",
      "@assistant-ui/react",
    ]) {
      expect(pkg.dependencies[dep], `Missing dependency ${dep}`).toBeTruthy();
    }
  });

  it("mounts global SonnerToaster and MotionConfig reducedMotion='user' in App.tsx", () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/client/App.tsx"), "utf8");
    expect(appSrc).toContain("<SonnerToaster />");
    expect(appSrc).toContain('<MotionConfig reducedMotion="user">');
  });

  it("guards all Magic UI motion components with prefers-reduced-motion fallbacks", () => {
    const blurFadeSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/magicui/BlurFade.tsx"),
      "utf8",
    );
    const gridSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/magicui/AnimatedGridPattern.tsx"),
      "utf8",
    );
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");

    expect(blurFadeSrc).toContain("useReducedMotion");
    expect(gridSrc).toContain("useReducedMotion");
    expect(css).toContain(".magic-border-beam");
    const reducedBlock = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce)"),
      css.indexOf("@media print"),
    );
    expect(reducedBlock).toContain(".magic-border-beam");
  });

  it("preserves AuthScreen Obsidian stage, 3 preview cards, and existing auth/smoke contracts", () => {
    const authSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/client/index.css"), "utf8");

    expect(css).toContain("background-color: #07090f;");
    expect(authSrc).toContain("auth-obsidian-stage");
    expect(authSrc).toContain("previewTeacherTitle");
    expect(authSrc).toContain("previewStudentTitle");
    expect(authSrc).toContain("previewParentTitle");
    expect(authSrc).toContain("BorderBeam");
    expect(authSrc).toContain("SegmentedControl");
    expect(authSrc).toContain('data-testid="auth-trirole-anchor"');
    expect(authSrc).toContain('data-testid="forgot-password-degraded-banner"');
    expect(authSrc).toContain("demoTeacherBtn");
    expect(authSrc).toContain("demoStudentBtn");
    expect(authSrc).toContain("demoParentBtn");
    expect(authSrc).toContain("demoLoginEnabled");
  });
});
