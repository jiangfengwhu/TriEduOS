import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AUTH_CAROUSEL_INTERVAL_MS,
  AUTH_SHOWCASE_ORDER,
  AuthScreen,
  shouldShowRoleSelector,
} from "../src/client/components/AuthScreen";
import { resolveSonnerTheme } from "../src/client/components/ui/SonnerToaster";
import { I18nProvider } from "../src/client/i18n/context";
import { cn } from "../src/client/lib/utils";
import { ThemeProvider } from "../src/client/theme/context";

describe("UI & Motion Foundation Contracts", () => {
  it("merges Tailwind v4 utility classes deterministically via cn()", () => {
    const isHidden = Boolean(0);
    expect(cn("px-2 py-1 text-sm", "px-4", isHidden && "hidden")).toBe("py-1 text-sm px-4");
    expect(cn("rounded-xl border", undefined, "border-indigo-500")).toBe(
      "rounded-xl border border-indigo-500",
    );
  });

  it("maps TriEduOS 2-state appearance themes to Sonner Toaster theme", () => {
    expect(resolveSonnerTheme("light")).toBe("light");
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
      "@radix-ui/react-label",
      "motion",
      "cmdk",
      "sonner",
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
    expect(reducedBlock).toContain(".auth-carousel-progress-fill");
  });

  it("preserves AuthScreen Looseleaf Teaching Desk showcase carousel and existing auth/smoke contracts", () => {
    const authSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    const looseleafCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/styles/looseleaf.css"),
      "utf8",
    );

    expect(looseleafCss).toContain("--ll-desk: #dce0d8;");
    expect(looseleafCss).toContain("--ll-desk: #141210;");
    expect(authSrc).toContain("ll-desk-surface");
    expect(authSrc).toContain('data-testid="auth-sign-in-slip"');
    expect(authSrc).toContain("previewTeacherTitle");
    expect(authSrc).toContain("previewStudentTitle");
    expect(authSrc).toContain("previewParentTitle");
    expect(authSrc).toContain("Paper");
    expect(authSrc).toContain("Stamp");
    expect(authSrc).toContain("AnimatePresence");
    expect(authSrc).toContain("useReducedMotion");
    expect(authSrc).toContain("SegmentedControl");
    expect(authSrc).toContain('data-testid="auth-trirole-anchor"');
    expect(authSrc).toContain('data-testid="auth-role-carousel"');
    expect(authSrc).toContain('data-testid="forgot-password-degraded-banner"');
    expect(authSrc).toContain("demoTeacherBtn");
    expect(authSrc).toContain("demoStudentBtn");
    expect(authSrc).toContain("demoParentBtn");
    expect(authSrc).toContain("demoLoginEnabled");
    expect(AUTH_SHOWCASE_ORDER).toEqual(["teacher", "student", "parent"]);
    expect(AUTH_CAROUSEL_INTERVAL_MS).toBeGreaterThanOrEqual(4500);
    expect(AUTH_CAROUSEL_INTERVAL_MS).toBeLessThanOrEqual(5500);
  });

  it("hides tri-role selector in login/forgot/reset modes and renders it exclusively in register mode", () => {
    expect(shouldShowRoleSelector("login")).toBe(false);
    expect(shouldShowRoleSelector("forgot")).toBe(false);
    expect(shouldShowRoleSelector("reset")).toBe(false);
    expect(shouldShowRoleSelector("register")).toBe(true);

    const renderMode = (initialMode: "login" | "register" | "forgot" | "reset") =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(
            ThemeProvider,
            null,
            createElement(AuthScreen, {
              onAuthenticated: () => {},
              initialMode,
            }),
          ),
        ),
      );

    const loginHtml = renderMode("login");
    expect(loginHtml).not.toContain('data-testid="register-role-selector"');
    expect(loginHtml).not.toContain('role="radiogroup"');
    // Demo mode quick-entry buttons stay intact for trirole-smoke
    expect(loginHtml).toContain("演示教师");
    expect(loginHtml).toContain("演示学生");
    expect(loginHtml).toContain("演示家长");
    // Left Obsidian auto-rotating role showcase renders clean role tabs without 01 / 02 / 03 telemetry noise
    expect(loginHtml).toContain('data-testid="auth-role-carousel"');
    expect(loginHtml).toContain('aria-roledescription="carousel"');
    expect(loginHtml).toContain("教师端");
    expect(loginHtml).toContain("学生端");
    expect(loginHtml).toContain("家长端");
    expect(loginHtml).not.toContain("K12 · OS");
    expect(loginHtml).not.toContain("01 / 03");

    const forgotHtml = renderMode("forgot");
    expect(forgotHtml).not.toContain('data-testid="register-role-selector"');
    expect(forgotHtml).not.toContain('role="radiogroup"');

    const registerHtml = renderMode("register");
    expect(registerHtml).toContain('data-testid="register-role-selector"');
    expect(registerHtml).toContain('role="radiogroup"');
    expect(registerHtml).toContain('role="radio"');
    expect(registerHtml).toContain("学生端");
    expect(registerHtml).toContain("家长端");
    expect(registerHtml).toContain('data-testid="teacher-admin-provision-notice"');
    expect(registerHtml).toContain("教师账号由学校管理员统一开通");
    const radioGroupMatch = registerHtml.match(/role="radiogroup"[\s\S]*?<\/div>/);
    expect(radioGroupMatch?.[0] ?? "").not.toContain("教师端");
  });
});
