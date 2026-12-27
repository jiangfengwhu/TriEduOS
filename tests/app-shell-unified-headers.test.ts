import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppShell } from "../src/client/components/AppShell";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import {
  resetFeatureFlagOverrides,
  setFeatureFlagOverrides,
} from "../src/client/lib/featureFlags";
import { ThemeProvider } from "../src/client/theme/context";
import type { AuthUser, WorkspaceRole } from "../src/shared/types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

const mockAISettings = createDefaultAISettings();

function renderShellForRole(role: WorkspaceRole): string {
  const authUser: AuthUser = {
    id: `user-${role}`,
    schoolId: "school-1",
    role,
    email: `audit.${role}.20261225@trieduos.test`,
    displayName: role === "teacher" ? "陈老师" : role === "student" ? "张宇涵" : "林妈妈",
    displayNameEn: role === "teacher" ? "Ms. Chen" : role === "student" ? "Yuhan Zhang" : "Ms. Lin",
    preferredLocale: "zh-CN",
    isDemo: false,
  };

  return renderToStaticMarkup(
    createElement(
      ThemeProvider,
      null,
      createElement(
        I18nProvider,
        null,
        createElement(AppShell, {
          authUser,
          role,
          onSwitchDemoRole: () => {},
          onSignOut: () => {},
          activeTab: "overview",
          onChangeTab: () => {},
          dashboard: null,
          providersData: null,
          aiSettings: mockAISettings,
          onOpenAIModal: () => {},
          onOpenChangePassword: () => {},
          unreadMessageCount: 3,
          unreadAttendanceCount: 2,
          unreadNotificationCount: 1,
          children: createElement("div", null, "workspace-body"),
        }),
      ),
    ),
  );
}

describe("Unified Three-Role AppShell & Lightweight Workspace Headers", () => {
  it("consolidates desktop topbar into role avatar menu for teacher, student, and parent while applying progressive disclosure for Cmd+K and BYOK", () => {
    resetFeatureFlagOverrides();
    try {
      for (const role of ["teacher", "student", "parent"] as const) {
        const html = renderShellForRole(role);
        expect(html).toContain('data-testid="desktop-account-menu-btn"');
        expect(html).toContain(`audit.${role}.20261225@trieduos.test`);
        // Inline sign-out button is hidden on mobile (< sm) and desktop (lg+)
        expect(html).toContain("sm:inline-flex lg:hidden");

        if (role === "teacher") {
          expect(html).toContain('data-testid="command-center-trigger"');
          expect(html).toContain('data-testid="topbar-ai-settings-btn"');
        } else {
          expect(html).not.toContain('data-testid="command-center-trigger"');
          expect(html).not.toContain('data-testid="topbar-ai-settings-btn"');
        }
      }

      setFeatureFlagOverrides({ showDevShortcuts: true, showTopbarAiSettings: true });
      for (const role of ["student", "parent"] as const) {
        const html = renderShellForRole(role);
        expect(html).toContain('data-testid="command-center-trigger"');
        expect(html).toContain('data-testid="topbar-ai-settings-btn"');
      }
    } finally {
      resetFeatureFlagOverrides();
    }

    const shellSrc = readSource("src/client/components/AppShell.tsx");
    expect(shellSrc).not.toContain("isTeacherDesktopConsolidated");
    expect(shellSrc).toContain('const THEME_CYCLE: readonly AppearanceTheme[] = ["light", "dark"];');
    expect(shellSrc).not.toContain('"eyecare"');
    expect(shellSrc).toContain('data-testid="topbar-brand-name"');
    expect(shellSrc).toContain("shrink-0 whitespace-nowrap");
  });

  it("uses hairline soft-pill active nav items and WCAG AA high-contrast role/unread badges across all roles", () => {
    const shellSrc = readSource("src/client/components/AppShell.tsx");

    expect(shellSrc).not.toContain("bg-emerald-600");
    expect(shellSrc).not.toContain("bg-rose-500");
    expect(shellSrc).toContain(
      'bg-[var(--role-soft)] text-[var(--role-soft-ink)] border border-[var(--role-border)] font-semibold',
    );
    expect(shellSrc).toContain("bg-[var(--tone-danger-bg)]");
    expect(shellSrc).toContain("text-[var(--tone-danger-ink)]");

    for (const role of ["teacher", "student", "parent"] as const) {
      const html = renderShellForRole(role);
      const navMatch = html.match(/<nav[\s\S]*?<\/nav>/);
      expect(navMatch).not.toBeNull();
      const navHtml = navMatch?.[0] ?? "";
      expect(navHtml).toContain(
        "bg-[var(--role-soft)] text-[var(--role-soft-ink)] border border-[var(--role-border)] font-semibold",
      );
      expect(navHtml).not.toContain("bg-emerald-600");
      expect(navHtml).not.toContain("bg-rose-500");
    }
  });

  it("hides duplicate inline sign-out button on < sm mobile topbar while keeping drawer footer sign-out", () => {
    const shellSrc = readSource("src/client/components/AppShell.tsx");

    // Topbar sign-out uses hidden ... sm:inline-flex lg:hidden and preserves PR #97 testids
    expect(shellSrc).toContain('data-testid="topbar-signout-button"');
    expect(shellSrc).toContain('data-testid="mobile-drawer-signout-button"');
    expect(shellSrc).toMatch(
      /data-testid="topbar-signout-button"[\s\S]*?hidden\s+[^`"']*sm:inline-flex lg:hidden/,
    );
    // Mobile drawer footer retains sign-out button
    expect(shellSrc).toContain("Mobile Drawer Footer Utilities");
    expect(shellSrc).toContain("<span>{t.auth.signOut}</span>");
  });

  it("converges ParentWorkspace overview into low-anxiety growth journal header and subpages into a single-row neutral context bar with preserved testids", () => {
    const parentSrc = readSource("src/client/views/ParentWorkspace.tsx");

    // Overview replaces legacy dark brown hero with matte growth journal header
    expect(parentSrc).not.toContain("parent-warm-hero");
    expect(parentSrc).toContain('data-testid="parent-growth-journal-header"');
    expect(parentSrc).toContain('data-testid="parent-textbooks-quick-entry"');
    // Non-overview uses single-row neutral context bar
    expect(parentSrc).toContain('data-testid="parent-subpage-header"');
    expect(parentSrc).toContain("bg-[var(--surface-card)]");
    expect(parentSrc).toContain("border-[var(--surface-border)]");
    // Preserves interactive child badge and manage children button testids
    expect(parentSrc).toContain('data-testid="parent-hero-child-badge"');
    expect(parentSrc).toContain('data-testid={isActive ? "parent-hero-child-badge" : undefined}');
    expect(parentSrc).toContain('data-testid="manage-children-button"');
    // High-contrast semantic unread badge (no bg-rose-500)
    expect(parentSrc).not.toContain("bg-rose-500");
    expect(parentSrc).toContain("bg-[var(--badge-unread-bg)]");
  });

  it("aligns StudentWorkspace overview and subpage headers to dual-theme semantic tokens without hardcoded white/slate classes", () => {
    const studentSrc = readSource("src/client/views/StudentWorkspace.tsx");

    const headerStart = studentSrc.indexOf('data-testid="student-overview-header"');
    const headerEnd = studentSrc.indexOf("{hubError && (");
    expect(headerStart).toBeGreaterThan(-1);
    expect(headerEnd).toBeGreaterThan(headerStart);

    const headerBlock = studentSrc.slice(headerStart, headerEnd);
    expect(headerBlock).toContain('data-testid="student-overview-header"');
    expect(headerBlock).toContain('data-testid="student-subpage-header"');
    expect(headerBlock).toContain("bg-[var(--surface-card)]");
    expect(headerBlock).toContain("text-[var(--ink-primary)]");
    expect(headerBlock).toContain("text-[var(--ink-muted)]");
    expect(headerBlock).not.toContain("bg-white");
    expect(headerBlock).not.toContain("text-slate-900");
    expect(headerBlock).not.toContain("text-slate-500");
  });
});
