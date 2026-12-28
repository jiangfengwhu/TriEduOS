import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, ThemeProvider } from "../src/client/core";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";
import {
  buildOAuthStartUrl,
  fetchOAuthProvidersApi,
  fetchUserIdentitiesApi,
  formatOAuthErrorMessage,
  getOAuthProviderDisplayName,
  revokeSessionApi,
  startOAuthBindApi,
  unbindUserIdentityApi,
} from "../src/client/lib/api";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 65：设备会话元数据、单设备精准下线与标准 OIDC/OAuth2 免登", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("buildOAuthStartUrl 生成标准授权跳转路径并防御开放重定向", () => {
    expect(buildOAuthStartUrl("google", "/overview")).toBe(
      "/api/auth/oauth/google/start?mode=login&returnTo=%2Foverview",
    );
    expect(buildOAuthStartUrl("microsoft", "//evil.example.com")).toBe(
      "/api/auth/oauth/microsoft/start?mode=login",
    );
    expect(buildOAuthStartUrl("wechat", "https://evil.example.com")).toBe(
      "/api/auth/oauth/wechat/start?mode=login",
    );
  });

  it("getOAuthProviderDisplayName 与 formatOAuthErrorMessage 返回清晰可恢复的中文提示", () => {
    expect(getOAuthProviderDisplayName("google")).toBe("Google");
    expect(getOAuthProviderDisplayName("microsoft")).toBe("Microsoft");
    expect(getOAuthProviderDisplayName("wechat")).toBe("微信");
    expect(getOAuthProviderDisplayName("dingtalk")).toBe("钉钉");

    expect(formatOAuthErrorMessage("OAUTH_ACCOUNT_NOT_LINKED", "google")).toContain("手动绑定");
    expect(formatOAuthErrorMessage("OAUTH_STATE_INVALID", "wechat")).toContain("已失效");
    expect(formatOAuthErrorMessage("OAUTH_NONCE_MISMATCH", "microsoft")).toContain("安全校验失败");
    expect(formatOAuthErrorMessage("OAUTH_ACCESS_DENIED", "dingtalk")).toContain("取消");
    expect(formatOAuthErrorMessage("OAUTH_PROVIDER_DISABLED", "google")).toContain("未启用");
    expect(formatOAuthErrorMessage("OAUTH_IDENTITY_ALREADY_BOUND", "google")).toContain("已绑定到其他站内用户");
  });

  it("会话精准吊销与 OAuth/身份管理 API 客户端发送正确的请求路径与方法", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ ok: true, providers: [], identities: [], enabledProviders: [], hasLocalPassword: true, isDemo: false, provider: "google", authUrl: "https://idp.example/auth", sessionId: "ses_1", isCurrent: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await revokeSessionApi("ses_room_pc");
    await fetchOAuthProvidersApi();
    await fetchUserIdentitiesApi();
    await startOAuthBindApi("google", "/classes");
    await unbindUserIdentityApi("google");

    expect(calls).toEqual([
      { url: "/api/auth/sessions/ses_room_pc", method: "DELETE" },
      { url: "/api/auth/oauth/providers", method: "GET" },
      { url: "/api/auth/identities", method: "GET" },
      { url: "/api/auth/identities/google/bind/start?returnTo=%2Fclasses", method: "POST" },
      { url: "/api/auth/identities/google", method: "DELETE" },
    ]);
  });

  it("未配置任何第三方提供商时，AuthScreen 不渲染空白免登区块且保留原有登录/认领/注册流程", () => {
    const html = renderToStaticMarkup(
      createElement(ThemeProvider, {
        children: createElement(I18nProvider, {
          children: createElement(AuthScreen, {
            onAuthenticated: () => {},
            demoLoginEnabled: false,
          }),
        }),
      }),
    );

    expect(html).not.toContain("auth-oauth-providers-section");
    expect(html).toContain("auth-tab-login");
    expect(html).toContain("auth-tab-claim");
    expect(html).toContain("auth-tab-register");
    expect(html).toContain("登录工作台");
  });

  it("AccountSecurityDialog 与 AppShell 完整接入设备元数据、单设备下线与第三方身份绑定", () => {
    const dialogSrc = readClient("features/shell/AccountSecurityDialog.tsx");
    const shellSrc = readClient("features/shell/AppShell.tsx");
    const authSrc = readClient("features/auth/AuthScreen.tsx");

    expect(shellSrc).toContain("AccountSecurityDialog");
    expect(shellSrc).toContain("app-shell-account-security");
    expect(shellSrc).toContain("账号安全与设备");

    // 确认不再展示截断随机 ID，而是展示设备元数据与精准下线按钮
    expect(dialogSrc).not.toContain(".id.slice(");
    expect(dialogSrc).toContain("deviceLabel");
    expect(dialogSrc).toContain("未知设备");
    expect(dialogSrc).toContain("当前设备");
    expect(dialogSrc).toContain("下线此设备");
    expect(dialogSrc).toContain("注销其他设备");
    expect(dialogSrc).toContain("全部注销");
    expect(dialogSrc).toContain("oauth-identities-section");
    expect(dialogSrc).toContain("oauth-anti-lockout-hint");
    expect(dialogSrc).toContain("account-security-readonly-alert");

    // 确认 AuthScreen 仅在有已启用提供商时渲染免登区块并处理回调错误
    expect(authSrc).toContain("oauthProviders.length > 0");
    expect(authSrc).toContain("auth-oauth-providers-section");
    expect(authSrc).toContain("oauth_error");
    expect(authSrc).toContain("formatOAuthErrorMessage");
  });
});
