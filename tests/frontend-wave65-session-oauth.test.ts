import { readdirSync, readFileSync } from "node:fs";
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

  it("AccountSecurityPanel 与 UnifiedPreferencesDrawer/AppShell 完整接入设备元数据、单设备下线与第三方身份绑定", () => {
    const dialogSrc = readClient("features/shell/AccountSecurityDialog.tsx");
    const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
    const shellSrc = readClient("features/shell/AppShell.tsx");
    const authSrc = readClient("features/auth/AuthScreen.tsx");

    expect(shellSrc).toContain("UnifiedPreferencesDrawer");
    expect(shellSrc).toContain('data-testid="app-shell-open-preferences"');
    expect(prefsSrc).toContain("AccountSecurityPanel");
    expect(prefsSrc).toContain('data-testid={`preferences-tab-${sec.id}`}');
    expect(prefsSrc).toContain('id: "security"');
    expect(prefsSrc).toContain("账号与安全");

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

  it("修复验证：TeacherOverviewView 移除硬编码 98%，AuthScreen 统一 8 位密码与沙盒按钮单行防裁切", () => {
    const teacherOverviewSrc = readClient("features/teacher/TeacherOverviewView.tsx");
    const authDir = resolve(ROOT, "src/client/features/auth");
    const authSrc = readdirSync(authDir)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .sort()
      .map((name) => readFileSync(resolve(authDir, name), "utf8"))
      .join("\n");

    expect(teacherOverviewSrc).not.toContain('?? "98%"');
    expect(teacherOverviewSrc).toContain('stats?.tertiaryValue ?? "--"');

    // 注册表单密码规则统一为 8 位
    expect(authSrc).toContain("设置密码（至少 8 位）");
    expect(authSrc).not.toContain("设置密码（至少 6 位）");
    expect(authSrc).not.toContain("minLength={6}");

    // 沙盒按钮采用独立行 + shrink-0 whitespace-nowrap 防止 1280x800 折行裁切
    expect(authSrc).toContain("shrink-0 whitespace-nowrap");
    expect(authSrc).toContain("sm:flex-nowrap");
  });

  it("修复验证：AccountSecurityDialog 支持纯 OAuth 首设密码、停用渠道展示与全部注销二次确认，App.tsx 消费已登录态 oauth_error", () => {
    const dialogSrc = readClient("features/shell/AccountSecurityDialog.tsx");
    const appSrc = readClient("App.tsx");

    // 纯 OAuth 首次设置本地密码闭环
    expect(dialogSrc).toContain("oauth-goto-set-password-btn");
    expect(dialogSrc).toContain("前往设置本地密码");
    expect(dialogSrc).toContain("security-initial-password-hint");
    expect(dialogSrc).toContain("设置本地密码");
    expect(dialogSrc).toContain("currentPassword: isInitialSetup ? \"\" : currentPassword");

    // 展示已停用渠道的历史绑定并支持解绑
    expect(dialogSrc).toContain("渠道已停用");
    expect(dialogSrc).toContain("oauth-provider-disabled-badge-");

    // 全部注销二次确认对话框
    expect(dialogSrc).toContain("revoke-all-confirm-dialog");
    expect(dialogSrc).toContain("确认注销全部设备？");
    expect(dialogSrc).toContain("setConfirmRevokeAllOpen(true)");

    // 已登录态 App.tsx 消费 oauth_error 与 oauth_provider 并清理 URL
    expect(appSrc).toContain("formatOAuthErrorMessage");
    expect(appSrc).toContain('params.get("oauth_error")');
    expect(appSrc).toContain('params.get("oauth_provider")');
    expect(appSrc).toContain('params.delete("oauth_error")');
    expect(appSrc).toContain('params.delete("oauth_provider")');
    expect(appSrc).toContain("toast.error(formatOAuthErrorMessage(oauthError, oauthProvider))");
  });
});
