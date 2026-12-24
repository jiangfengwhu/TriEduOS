import { describe, expect, it, vi } from "vitest";
import { createAIRegistry } from "../src/worker/ai/registry";
import type { Env } from "../src/worker/env";

describe("Multi-Provider AI Engine", () => {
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
