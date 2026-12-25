import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AIFallbackBanner } from "../src/client/components/AIFallbackBanner";
import { AIProviderModal } from "../src/client/components/AIProviderModal";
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

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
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

  it("AIProviderModal renders school shared config tab and model preset selector", () => {
    const html = renderToStaticMarkup(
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
            onClose: () => {},
            onSaveSettings: () => {},
          }),
        ),
      ),
    );
    expect(html).toContain("主流模型快捷预设");
    expect(html).toContain("gpt-4o-mini");
    expect(html).toContain("启用学校级共享 AI 配置");
    expect(html).toContain("保存并全校生效");
    expect(html).toContain("清除学校配置");
  });
});
