import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppShell } from "../src/client/components/AppShell";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { ParentWorkbenchShell } from "../src/client/components/parent/ParentWorkbenchShell";
import { SandboxWriteGuard } from "../src/client/components/SandboxWriteGuard";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import { ApiError } from "../src/client/lib/api";
import { getLocalizedErrorMessage } from "../src/client/lib/errors";
import { ThemeProvider } from "../src/client/theme/context";
import { API_ERROR_CODE_SET } from "../src/shared/error-codes";
import type { AuthUser } from "../src/shared/types";

const BASE_AI_SETTINGS = createDefaultAISettings();

function renderWithProviders(
  node: ReturnType<typeof createElement>,
  sandbox?: { isSandbox: boolean },
): string {
  const inner = sandbox
    ? createElement(SandboxProvider, {
        isSandbox: sandbox.isSandbox,
        onUpgradeToAuth: () => {},
        children: node,
      })
    : node;
  return renderToStaticMarkup(
    createElement(ThemeProvider, null, createElement(I18nProvider, null, inner)),
  );
}

describe("Read-only sandbox frontend state, role switching, and conversion guide", () => {
  it("registers SANDBOX_READ_ONLY and localizes 403 sandbox errors instead of falling back to FORBIDDEN", () => {
    expect(API_ERROR_CODE_SET.has("SANDBOX_READ_ONLY")).toBe(true);

    const err = new ApiError(403, "backend message", "SANDBOX_READ_ONLY");
    const zhMsg = getLocalizedErrorMessage(err, zhCN);
    const enMsg = getLocalizedErrorMessage(err, en);

    expect(zhMsg).toBe(zhCN.errors.SANDBOX_READ_ONLY);
    expect(zhMsg).not.toBe(zhCN.errors.FORBIDDEN);
    expect(zhMsg).toContain("只读沙盒");

    expect(enMsg).toBe(en.errors.SANDBOX_READ_ONLY);
    expect(enMsg).not.toBe(en.errors.FORBIDDEN);
    expect(enMsg.toLowerCase()).toContain("sandbox");
  });

  it("App.tsx routes sandbox role switches through startSandboxTour and non-sandbox demo switches through loginDemoAccount", () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/client/App.tsx"), "utf8");
    expect(appSrc).toContain("authUser?.isSandbox");
    expect(appSrc).toContain("await startSandboxTour(nextRole)");
    expect(appSrc).toContain("await loginDemoAccount(nextRole)");
    expect(appSrc).toContain("<SandboxProvider");
  });

  it("AppShell renders read-only sandbox banner & sandbox badge for isSandbox users while preserving demo mode for isDemo && !isSandbox", () => {
    const sandboxUser: AuthUser = {
      id: "sandbox_teacher",
      schoolId: "sch_sandbox",
      email: "sandbox.teacher@trieduos.local",
      displayName: "林梅老师",
      displayNameEn: "Ms. Mei Lin",
      role: "teacher",
      preferredLocale: "zh-CN",
      isDemo: true,
      isSandbox: true,
    };
    const sandboxHtml = renderWithProviders(
      createElement(AppShell, {
        authUser: sandboxUser,
        role: "teacher",
        onSwitchDemoRole: () => {},
        onSignOut: () => {},
        activeTab: "overview",
        onChangeTab: () => {},
        dashboard: null,
        providersData: null,
        aiSettings: BASE_AI_SETTINGS,
        onOpenAIModal: () => {},
        children: createElement("div", null, "workspace"),
      }),
    );

    expect(sandboxHtml).toContain('data-testid="sandbox-readonly-banner"');
    expect(sandboxHtml).toContain('data-testid="sandbox-upgrade-auth-btn"');
    expect(sandboxHtml).toContain('data-testid="sidebar-sandbox-badge"');
    expect(sandboxHtml).toContain(zhCN.auth.sandboxBadge);
    expect(sandboxHtml).toContain(zhCN.auth.sandboxSignInRegisterCta);
    expect(sandboxHtml).not.toContain(zhCN.auth.demoBadge);

    const demoUser: AuthUser = {
      ...sandboxUser,
      id: "demo_teacher",
      isSandbox: false,
    };
    const demoHtml = renderWithProviders(
      createElement(AppShell, {
        authUser: demoUser,
        role: "teacher",
        onSwitchDemoRole: () => {},
        onSignOut: () => {},
        activeTab: "overview",
        onChangeTab: () => {},
        dashboard: null,
        providersData: null,
        aiSettings: BASE_AI_SETTINGS,
        onOpenAIModal: () => {},
        children: createElement("div", null, "workspace"),
      }),
    );

    expect(demoHtml).not.toContain('data-testid="sandbox-readonly-banner"');
    expect(demoHtml).not.toContain('data-testid="sidebar-sandbox-badge"');
    expect(demoHtml).toContain(zhCN.auth.demoBadge);
  });

  it("ParentWorkbenchShell renders read-only sandbox banner with inline 3-role quick switcher for isSandbox users", () => {
    const sandboxParent: AuthUser = {
      id: "sandbox_parent",
      schoolId: "sch_sandbox",
      email: "sandbox.parent@trieduos.local",
      displayName: "张伟",
      displayNameEn: "Wei Zhang",
      role: "parent",
      preferredLocale: "zh-CN",
      isDemo: true,
      isSandbox: true,
    };
    const sandboxHtml = renderWithProviders(
      createElement(ParentWorkbenchShell, {
        authUser: sandboxParent,
        role: "parent",
        onSwitchDemoRole: () => {},
        onSignOut: () => {},
        activeTab: "overview",
        onChangeTab: () => {},
        dashboard: null,
        providersData: null,
        aiSettings: BASE_AI_SETTINGS,
        onOpenAIModal: () => {},
        children: createElement("div", null, "parent-workspace"),
      }),
    );

    expect(sandboxHtml).toContain('data-testid="sandbox-readonly-banner"');
    expect(sandboxHtml).toContain('data-testid="sandbox-banner-role-switcher"');
    expect(sandboxHtml).toContain('data-testid="sandbox-banner-switch-teacher"');
    expect(sandboxHtml).toContain('data-testid="sandbox-banner-switch-student"');
    expect(sandboxHtml).toContain('data-testid="sandbox-banner-switch-parent"');
    expect(sandboxHtml).toContain('data-testid="sandbox-upgrade-auth-btn"');

    const demoParent: AuthUser = {
      ...sandboxParent,
      id: "demo_parent",
      isSandbox: false,
    };
    const demoHtml = renderWithProviders(
      createElement(ParentWorkbenchShell, {
        authUser: demoParent,
        role: "parent",
        onSwitchDemoRole: () => {},
        onSignOut: () => {},
        activeTab: "overview",
        onChangeTab: () => {},
        dashboard: null,
        providersData: null,
        aiSettings: BASE_AI_SETTINGS,
        onOpenAIModal: () => {},
        children: createElement("div", null, "parent-workspace"),
      }),
    );

    expect(demoHtml).not.toContain('data-testid="sandbox-readonly-banner"');
  });

  it("SandboxWriteGuard wraps triggers with tooltip in sandbox mode and passes through outside sandbox mode", () => {
    const guardedHtml = renderWithProviders(
      createElement(SandboxWriteGuard, {
        hint: zhCN.auth.sandboxReadOnlyCreateAssignmentHint,
        children: createElement("button", { type: "button", disabled: true }, "新建作业"),
      }),
      { isSandbox: true },
    );
    expect(guardedHtml).toContain('data-testid="sandbox-write-guard"');
    expect(guardedHtml).toContain('data-testid="sandbox-write-guard-tooltip"');
    expect(guardedHtml).toContain(zhCN.auth.sandboxReadOnlyCreateAssignmentHint);

    const normalHtml = renderWithProviders(
      createElement(SandboxWriteGuard, {
        hint: zhCN.auth.sandboxReadOnlyCreateAssignmentHint,
        children: createElement("button", { type: "button" }, "新建作业"),
      }),
      { isSandbox: false },
    );
    expect(normalHtml).not.toContain('data-testid="sandbox-write-guard"');
    expect(normalHtml).toContain("新建作业");
  });

  it("AuthScreen converges sandbox & demo login entries by collapsing demo accounts behind a secondary toggle by default", () => {
    const html = renderWithProviders(
      createElement(AuthScreen, { onAuthenticated: () => {} }),
    );
    expect(html).toContain('data-testid="auth-sandbox-tour-section"');
    expect(html).toContain('data-testid="auth-sandbox-tour-teacher"');
    expect(html).toContain('data-testid="auth-sandbox-tour-student"');
    expect(html).toContain('data-testid="auth-sandbox-tour-parent"');
    expect(html).toContain('data-testid="auth-demo-accounts-details"');
    expect(html).toContain('data-testid="auth-demo-accounts-toggle"');
    // Demo account disclosure is collapsed (no `open` attribute) by default when both sandbox & demo are enabled
    expect(html).not.toMatch(/data-testid="auth-demo-accounts-details"[^>]*\bopen\b/);
  });
});
