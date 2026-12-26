import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AIFallbackBanner } from "../src/client/components/AIFallbackBanner";
import {
  AIProviderModal,
  requiresApiKeyForSchoolEndpointChange,
} from "../src/client/components/AIProviderModal";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { ThemeProvider } from "../src/client/theme/context";
import {
  AI_PROVIDER_MODEL_PRESETS,
  deleteSchoolAISettings,
  extractAIDegradation,
  fetchAIStatus,
  fetchSchoolAISettings,
  saveSchoolAISettings,
  SchoolAISettingsApiError,
  testSchoolAISettings,
} from "../src/client/lib/ai-settings-api";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import { DEFAULT_REQUEST_TIMEOUT_MS, setUnauthorizedHandler } from "../src/client/lib/api";
import {
  __resetErrorReporterForTests,
  flushErrorReports,
} from "../src/client/lib/errorReporter";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setUnauthorizedHandler(null);
  __resetErrorReporterForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ai-settings-api helpers & HTTP client", () => {
  it("provides model presets for all external AI providers", () => {
    expect(AI_PROVIDER_MODEL_PRESETS.openai.length).toBeGreaterThanOrEqual(2);
    expect(AI_PROVIDER_MODEL_PRESETS.gemini.length).toBeGreaterThanOrEqual(2);
    expect(AI_PROVIDER_MODEL_PRESETS.anthropic.length).toBeGreaterThanOrEqual(2);
    expect(AI_PROVIDER_MODEL_PRESETS.custom.length).toBeGreaterThanOrEqual(2);
  });

  it("extracts degradation metadata consistently from degraded/fallback/mock responses", () => {
    expect(extractAIDegradation(null)).toBeNull();
    expect(extractAIDegradation({ degraded: false, usedFallback: false, provider: "openai" })).toBeNull();

    expect(
      extractAIDegradation({
        degraded: true,
        degradeReason: "未配置可用外部 AI Key",
        provider: "mock",
        model: "mock-edu-v1",
      }),
    ).toEqual({
      degraded: true,
      reason: "未配置可用外部 AI Key",
      provider: "mock",
      model: "mock-edu-v1",
    });

    expect(
      extractAIDegradation({
        usedFallback: true,
        fallbackReason: "upstream_timeout",
        provider: "mock",
      }),
    ).toEqual({
      degraded: true,
      reason: "upstream_timeout",
      provider: "mock",
      model: undefined,
    });
  });

  it("calls /api/ai/status and /api/school/ai-settings endpoints with credentials: include", async () => {
    const calls: Array<{ url: string; method: string; credentials?: RequestCredentials; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        credentials: init?.credentials,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.endsWith("/ai/status")) {
        return new Response(
          JSON.stringify({
            ready: false,
            mode: "mock",
            source: "mock",
            degraded: true,
            degradeReason: "未配置学校级或环境变量外部 AI 模型",
            provider: "mock",
            model: "mock-edu-v1",
            schoolConfigured: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/school/ai-settings/test")) {
        return new Response(
          JSON.stringify({ ok: true, provider: "openai", model: "gpt-4o-mini", latencyMs: 120 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/school/ai-settings") && init?.method === "DELETE") {
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          schoolId: "sch-1",
          configured: true,
          provider: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          hasApiKey: true,
          keyHint: "sk-t...7890",
          isEnabled: true,
          lastTestStatus: "ok",
          effectiveSource: "school",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const status = await fetchAIStatus();
    expect(status.mode).toBe("mock");
    expect(status.degraded).toBe(true);

    const view = await fetchSchoolAISettings();
    expect(view.keyHint).toBe("sk-t...7890");
    expect(view.effectiveSource).toBe("school");

    const saved = await saveSchoolAISettings({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-secret-1234567890",
      isEnabled: true,
    });
    expect(saved.configured).toBe(true);

    const tested = await testSchoolAISettings({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    });
    expect(tested.ok).toBe(true);

    const deleted = await deleteSchoolAISettings();
    expect(deleted.deleted).toBe(true);

    expect(calls.every((c) => c.credentials === "include")).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/ai/status",
      "GET /api/school/ai-settings",
      "PUT /api/school/ai-settings",
      "POST /api/school/ai-settings/test",
      "DELETE /api/school/ai-settings",
    ]);
  });

  it("throws structured SchoolAISettingsApiError on HTTP error", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "仅教师或管理员可配置" } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(fetchSchoolAISettings()).rejects.toMatchObject({
      name: SchoolAISettingsApiError.name,
      status: 403,
      code: "FORBIDDEN",
      message: "仅教师或管理员可配置",
    });
  });

  it("reuses api.ts requestJson without duplicate API_BASE or requestSchoolAIJson", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/lib/ai-settings-api.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/\bconst\s+API_BASE\b/);
    expect(src).not.toContain("requestSchoolAIJson");
    expect(src).toContain('from "./api"');
  });

  it("retries GET endpoints on 502/503/504 and preserves SchoolAISettingsApiError on 401/5xx/timeout", async () => {
    vi.useFakeTimers();
    let statusCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      statusCalls += 1;
      if (statusCalls === 1) {
        return new Response(JSON.stringify({ error: "Service unavailable" }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          ready: true,
          mode: "live",
          source: "school",
          degraded: false,
          provider: "openai",
          model: "gpt-4o-mini",
          schoolConfigured: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const statusPromise = fetchAIStatus();
    await vi.runAllTimersAsync();
    const status = await statusPromise;
    expect(statusCalls).toBe(2);
    expect(status.ready).toBe(true);

    vi.useRealTimers();

    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "UNAUTHORIZED", message: "未登录" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(fetchSchoolAISettings()).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof SchoolAISettingsApiError &&
        err.name === "SchoolAISettingsApiError" &&
        err.status === 401 &&
        err.code === "UNAUTHORIZED" &&
        err.message === "未登录"
      );
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    const telemetryUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryUrls.push(url);
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      }
      return new Response(
        JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "内部错误" } }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(deleteSchoolAISettings()).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof SchoolAISettingsApiError &&
        err.status === 500 &&
        err.code === "INTERNAL_ERROR" &&
        err.message === "内部错误"
      );
    });
    flushErrorReports(false);
    expect(telemetryUrls).toContain("/api/v1/telemetry/client-errors");

    vi.useFakeTimers();
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }) as typeof fetch;

    const timeoutPromise = fetchSchoolAISettings();
    const assertion = expect(timeoutPromise).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof SchoolAISettingsApiError &&
        err.status === 408 &&
        err.code === "REQUEST_TIMEOUT"
      );
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS + 10);
    await assertion;
  });
});

describe("AIFallbackBanner, AuthScreen, and AIProviderModal observability UI", () => {
  it("renders AIFallbackBanner only when degraded and shows config CTA only when permitted", () => {
    const hiddenHtml = renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(AIFallbackBanner, { degraded: false })),
    );
    expect(hiddenHtml).toBe("");

    const studentHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(AIFallbackBanner, {
          degraded: true,
          reason: "学校尚未配置外部 AI Key",
          provider: "mock",
          model: "mock-edu-v1",
          canConfigure: false,
        }),
      ),
    );
    expect(studentHtml).toContain('data-testid="ai-fallback-banner"');
    expect(studentHtml).toContain("学校尚未配置外部 AI Key");
    expect(studentHtml).toContain("mock · mock-edu-v1");
    expect(studentHtml).not.toContain("<button");

    const teacherHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(AIFallbackBanner, {
          degraded: true,
          canConfigure: true,
          onOpenConfig: () => {},
        }),
      ),
    );
    expect(teacherHtml).toContain("<button");

    const warmHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(AIFallbackBanner, {
          degraded: true,
          variant: "warm",
        }),
      ),
    );
    expect(warmHtml).toContain("tone-info");
  });

  it("AuthScreen renders live-probed AI status badge instead of hardcoded green ready badge", () => {
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(AuthScreen, { onAuthenticated: () => {} }),
        ),
      ),
    );
    expect(html).toContain('data-testid="auth-ai-status-badge"');
    expect(html).not.toContain("AI 引擎已就绪");

    const src = readFileSync(
      resolve(process.cwd(), "src/client/components/AuthScreen.tsx"),
      "utf8",
    );
    expect(src).toContain("fetchAIStatus");
  });

  it("AIProviderModal renders school shared config tab only for admin and enforces endpoint-change API key re-entry", () => {
    const adminHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(AIProviderModal, {
            open: true,
            providersData: null,
            aiSettings: createDefaultAISettings(),
            userRole: "admin",
            onClose: () => {},
            onSaveSettings: () => {},
          }),
        ),
      ),
    );
    expect(adminHtml).toContain("主流模型快捷预设");
    expect(adminHtml).toContain("gpt-4o-mini");
    expect(adminHtml).toContain("启用学校级共享 AI 配置");
    expect(adminHtml).toContain("保存并全校生效");
    expect(adminHtml).toContain("清除学校配置");

    // 普通教师不可见学校级共享配置页签
    const teacherHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(AIProviderModal, {
            open: true,
            providersData: null,
            aiSettings: createDefaultAISettings(),
            userRole: "teacher",
            onClose: () => {},
            onSaveSettings: () => {},
          }),
        ),
      ),
    );
    expect(teacherHtml).not.toContain("保存并全校生效");
    expect(teacherHtml).not.toContain("学校级共享配置");

    // 端点变更必须重新输入 API Key
    const savedView = {
      configured: true,
      hasApiKey: true,
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
    };
    expect(
      requiresApiKeyForSchoolEndpointChange(savedView, {
        provider: "openai",
        baseUrl: "https://api.openai.com/v1/",
        apiKey: "",
      }),
    ).toBe(false);
    expect(
      requiresApiKeyForSchoolEndpointChange(savedView, {
        provider: "openai",
        baseUrl: "https://attacker.example.com/v1",
        apiKey: "",
      }),
    ).toBe(true);
    expect(
      requiresApiKeyForSchoolEndpointChange(savedView, {
        provider: "gemini",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
      }),
    ).toBe(true);
    expect(
      requiresApiKeyForSchoolEndpointChange(savedView, {
        provider: "openai",
        baseUrl: "https://new-gateway.example.com/v1",
        apiKey: "sk-new-key-1234",
      }),
    ).toBe(false);
  });
});
