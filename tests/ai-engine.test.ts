import { afterEach, describe, expect, it, vi } from "vitest";
import { createAIRegistry } from "../src/worker/ai/registry";
import type { Env } from "../src/worker/env";

describe("Multi-Provider AI Engine", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports all providers with health/capability metadata and falls back safely when keys are absent", async () => {
    const registry = createAIRegistry({});
    const list = registry.listProviders();

    expect(list.defaultProvider).toBe("workers-ai");
    expect(list.activeProvider).toBe("mock");
    expect(list.providers.map((p) => p.id)).toEqual([
      "workers-ai",
      "openai",
      "gemini",
      "anthropic",
      "custom",
      "mock",
    ]);

    const response = await registry.chat({
      provider: "openai",
      role: "student",
      locale: "zh-CN",
      messages: [{ role: "user", content: "什么是斜率？" }],
    });

    expect(response.provider).toBe("mock");
    expect(response.requestedProvider).toBe("openai");
    expect(response.usedFallback).toBe(true);
    expect(response.fallbackReason).toContain("not configured");
    expect(response.reply).toContain("TriEduOS");
    expect(response.usage.totalTokens).toBeGreaterThan(0);
  });

  it("invokes Cloudflare Workers AI binding when env.AI is attached", async () => {
    const runMock = vi.fn().mockResolvedValue({ response: "Slope measures steepness of a line." });
    const env: Env = {
      AI_DEFAULT_PROVIDER: "workers-ai",
      AI: { run: runMock },
    };

    const registry = createAIRegistry(env);
    expect(registry.getActiveProviderId()).toBe("workers-ai");

    const response = await registry.chat({
      role: "student",
      locale: "en",
      messages: [{ role: "user", content: "Explain slope" }],
    });

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(response.provider).toBe("workers-ai");
    expect(response.usedFallback).toBe(false);
    expect(response.reply).toBe("Slope measures steepness of a line.");
  });

  it("routes frontend-configured custom OpenAI-compatible provider using request apiKey, model, and baseUrl", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          model: "deepseek-chat",
          choices: [{ message: { content: "Custom LLM response ready." } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const registry = createAIRegistry({});
    const response = await registry.chat({
      provider: "custom",
      apiKey: "sk-custom-secret-key-999",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com/v1/",
      role: "teacher",
      locale: "en",
      messages: [{ role: "user", content: "Draft a short quiz" }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-custom-secret-key-999");
    expect(response.provider).toBe("custom");
    expect(response.model).toBe("deepseek-chat");
    expect(response.reply).toBe("Custom LLM response ready.");
    expect(response.usedFallback).toBe(false);
  });

  it("never leaks frontend API keys in fallbackReason or testConnection error messages", async () => {
    const secretKey = "sk-super-secret-value-123456";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(`Unauthorized for key ${secretKey}`, { status: 401 }),
    );

    const registry = createAIRegistry({});
    const chatRes = await registry.chat({
      provider: "openai",
      apiKey: secretKey,
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "Hello" }],
    });

    expect(chatRes.usedFallback).toBe(true);
    expect(chatRes.fallbackReason).not.toContain(secretKey);
    expect(chatRes.reply).not.toContain(secretKey);

    const testRes = await registry.testConnection({
      provider: "openai",
      apiKey: secretKey,
      model: "gpt-4o-mini",
    });

    expect(testRes.ok).toBe(false);
    expect(testRes.error ?? "").not.toContain(secretKey);
  });

  it("throws when provider is unconfigured and allowFallback is false", async () => {
    const registry = createAIRegistry({});

    await expect(
      registry.chat({
        provider: "anthropic",
        allowFallback: false,
        messages: [{ role: "user", content: "Hello" }],
      }),
    ).rejects.toThrow('AI provider "anthropic" is not configured');
  });
});
