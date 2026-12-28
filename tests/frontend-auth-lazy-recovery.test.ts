import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider, ThemeProvider } from "../src/client/core";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";
import { PasswordRecoveryPanel } from "../src/client/features/auth/PasswordRecoveryPanel";
import {
  extractPasswordResetTokenFromLocation,
  resolveAuthEntryDeepLink,
  stripPasswordResetTokenFromURL,
} from "../src/client/features/auth/auth-deeplinks";

const ROOT = resolve(process.cwd());

function readFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function renderAuthScreen(props: {
  demoLoginEnabled?: boolean;
  sandboxTourEnabled?: boolean;
  emailResetEnabled?: boolean;
}) {
  return renderToStaticMarkup(
    createElement(ThemeProvider, {
      children: createElement(I18nProvider, {
        children: createElement(AuthScreen, {
          onAuthenticated: () => {},
          ...props,
        }),
      }),
    }),
  );
}

describe("认证页按业务域懒加载拆分、单一角色体验条与找回密码闭环", () => {
  it("AuthScreen 通过 React.lazy + Suspense 懒加载四大低频子模块并收口为双一级页签", () => {
    const authSrc = readFile("src/client/features/auth/AuthScreen.tsx");
    expect(authSrc).toContain('lazy(() => import("./SchoolBootstrapPanel"))');
    expect(authSrc).toContain('lazy(() => import("./TeacherActivationPanel"))');
    expect(authSrc).toContain('lazy(() => import("./StudentClaimPanel"))');
    expect(authSrc).toContain('lazy(() => import("./PasswordRecoveryPanel"))');
    expect(authSrc).toContain("<Suspense");

    const html = renderAuthScreen({
      demoLoginEnabled: false,
      sandboxTourEnabled: true,
      emailResetEnabled: false,
    });

    // 仅 2 个一级页签（账号登录 / 新用户注册），学生认领与忘记密码为清晰辅助入口
    const tabMatches = html.match(/role="tab"/g) ?? [];
    expect(tabMatches.length).toBe(2);
    expect(html).toContain('data-testid="auth-tab-login"');
    expect(html).toContain('data-testid="auth-tab-register"');
    expect(html).toContain('data-testid="auth-tab-claim"');
    expect(html).toContain('data-testid="auth-forgot-password-trigger"');
  });

  it("单一角色体验条在 4 种 (sandboxTourEnabled, demoLoginEnabled) 组合下至多展示 3 个角色按钮", () => {
    // 1. 两者均关闭：完全不渲染
    const noneHtml = renderAuthScreen({
      sandboxTourEnabled: false,
      demoLoginEnabled: false,
      emailResetEnabled: false,
    });
    expect(noneHtml).not.toContain('data-testid="auth-sandbox-card"');
    expect(noneHtml).not.toContain('data-testid="auth-demo-folder"');
    expect(noneHtml).not.toContain('data-testid="auth-demo-accounts-toggle"');

    // 2. 仅开启沙盒：3 个沙盒按钮，无演示账号切换开关
    const sandboxOnlyHtml = renderAuthScreen({
      sandboxTourEnabled: true,
      demoLoginEnabled: false,
      emailResetEnabled: false,
    });
    expect(sandboxOnlyHtml).toContain('data-testid="auth-sandbox-card"');
    expect(sandboxOnlyHtml).toContain('data-testid="auth-sandbox-teacher"');
    expect(sandboxOnlyHtml).toContain('data-testid="auth-sandbox-student"');
    expect(sandboxOnlyHtml).toContain('data-testid="auth-sandbox-parent"');
    expect(sandboxOnlyHtml).not.toContain('data-testid="auth-demo-folder"');
    expect(sandboxOnlyHtml).not.toContain('data-testid="auth-demo-accounts-toggle"');

    // 3. 仅开启演示账号：3 个演示角色按钮，无沙盒卡片
    const demoOnlyHtml = renderAuthScreen({
      sandboxTourEnabled: false,
      demoLoginEnabled: true,
      emailResetEnabled: false,
    });
    expect(demoOnlyHtml).toContain('data-testid="auth-demo-folder"');
    expect(demoOnlyHtml).toContain('data-testid="auth-demo-teacher"');
    expect(demoOnlyHtml).toContain('data-testid="auth-demo-student"');
    expect(demoOnlyHtml).toContain('data-testid="auth-demo-parent"');
    expect(demoOnlyHtml).not.toContain('data-testid="auth-sandbox-card"');

    // 4. 两者同时开启：默认展示 3 个沙盒按钮 + 右上角紧凑切换开关，不并存 6 个按钮
    const bothHtml = renderAuthScreen({
      sandboxTourEnabled: true,
      demoLoginEnabled: true,
      emailResetEnabled: false,
    });
    expect(bothHtml).toContain('data-testid="auth-sandbox-card"');
    expect(bothHtml).toContain('data-testid="auth-sandbox-teacher"');
    expect(bothHtml).toContain('data-testid="auth-demo-accounts-toggle"');
    expect(bothHtml).not.toContain('data-testid="auth-demo-teacher"');
    expect(bothHtml).not.toContain('data-testid="auth-demo-student"');
    expect(bothHtml).not.toContain('data-testid="auth-demo-parent"');
  });

  it("深链解析严格遵循优先级：教师激活 > 邮件重置密码 > 学生扫码认领 > 家长绑定码，并擦除敏感哈希令牌", () => {
    expect(
      extractPasswordResetTokenFromLocation({ hash: "#resetToken=rst_abc123" }),
    ).toBe("rst_abc123");
    expect(
      stripPasswordResetTokenFromURL("https://eduos.297782.xyz/?foo=1#resetToken=rst_abc123"),
    ).toBe("/?foo=1");
    expect(
      stripPasswordResetTokenFromURL("https://eduos.297782.xyz/#resetToken=rst_abc123&bar=2"),
    ).toBe("/#bar=2");

    // 教师激活优先于一切
    const activateWins = resolveAuthEntryDeepLink(
      {
        href: "https://eduos.297782.xyz/?tab=claim&joinCode=CLS-01&studentNo=202501#activateToken=act_999",
        search: "?tab=claim&joinCode=CLS-01&studentNo=202501",
        hash: "#activateToken=act_999",
      },
      "FAM-888",
    );
    expect(activateWins.kind).toBe("activate");

    // 邮件重置令牌优先于学生扫码认领与家长绑定码
    const resetWins = resolveAuthEntryDeepLink(
      {
        href: "https://eduos.297782.xyz/?tab=claim&joinCode=CLS-01&studentNo=202501#resetToken=rst_777",
        search: "?tab=claim&joinCode=CLS-01&studentNo=202501",
        hash: "#resetToken=rst_777",
      },
      "FAM-888",
    );
    expect(resetWins.kind).toBe("reset");
    if (resetWins.kind === "reset") {
      expect(resetWins.token).toBe("rst_777");
      expect(resetWins.cleanedUrl).not.toContain("resetToken");
    }

    // 学生扫码认领优先于家长绑定码
    const claimWins = resolveAuthEntryDeepLink(
      {
        href: "https://eduos.297782.xyz/?tab=claim&joinCode=CLS-DEMO&studentNo=202501",
        search: "?tab=claim&joinCode=CLS-DEMO&studentNo=202501",
        hash: "",
      },
      "FAM-888",
    );
    expect(claimWins).toEqual({
      kind: "claim",
      joinCode: "CLS-DEMO",
      studentNo: "202501",
    });

    // 仅家长绑定码时锁定家长注册
    const parentLink = resolveAuthEntryDeepLink(
      {
        href: "https://eduos.297782.xyz/",
        search: "",
        hash: "",
      },
      "fam-888",
    );
    expect(parentLink).toEqual({
      kind: "parent-link",
      linkCode: "FAM-888",
    });
  });

  it("PasswordRecoveryPanel 在 emailResetEnabled 开启与关闭两种状态下均提供完整重置路径", () => {
    const mailEnabledHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        children: createElement(PasswordRecoveryPanel, {
          emailResetEnabled: true,
          onBackToLogin: () => {},
        }),
      }),
    );
    expect(mailEnabledHtml).toContain('data-testid="auth-forgot-email-input"');
    expect(mailEnabledHtml).toContain('data-testid="auth-forgot-submit-btn"');
    expect(mailEnabledHtml).toContain('data-testid="auth-recovery-have-token-btn"');

    const mailDisabledHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        children: createElement(PasswordRecoveryPanel, {
          emailResetEnabled: false,
          onBackToLogin: () => {},
        }),
      }),
    );
    expect(mailDisabledHtml).toContain('data-testid="auth-forgot-mail-disabled-notice"');
    expect(mailDisabledHtml).not.toContain('data-testid="auth-forgot-submit-btn"');
    expect(mailDisabledHtml).toContain('data-testid="auth-reset-token-input"');
    expect(mailDisabledHtml).toContain('data-testid="auth-reset-password-input"');
    expect(mailDisabledHtml).toContain('data-testid="auth-reset-submit-btn"');

    const linkTokenHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        children: createElement(PasswordRecoveryPanel, {
          emailResetEnabled: true,
          initialToken: "rst_from_mail_123",
          onBackToLogin: () => {},
        }),
      }),
    );
    expect(linkTokenHtml).toContain('data-testid="auth-reset-token-link-notice"');
    expect(linkTokenHtml).toContain('value="rst_from_mail_123"');
  });

  it("api.ts 导出 requestPasswordReset 与 resetPassword 且中英词典 1:1 对齐", () => {
    const apiSrc = readFile("src/client/lib/api.ts");
    expect(apiSrc).toContain("export function requestPasswordReset(");
    expect(apiSrc).toContain('"/auth/forgot-password"');
    expect(apiSrc).toContain("export function resetPassword(");
    expect(apiSrc).toContain('"/auth/reset-password"');

    expect(Object.keys(en.auth).sort()).toEqual(Object.keys(zhCN.auth).sort());
  });
});
