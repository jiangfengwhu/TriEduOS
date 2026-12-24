import { afterEach, describe, expect, it, vi } from "vitest";
import { AIProviderRegistry, createAIRegistry } from "../src/worker/ai/registry";
import { estimateTokens, type AIProviderAdapter } from "../src/worker/ai/types";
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

  it("preserves provider-specific error prefixes, secret redaction, and 200-char truncation for OpenAI and Custom providers", async () => {
    const openaiSecret = "sk-openai-secret-987654";
    const customSecret = "sk-custom-secret-654321";
    const longDetail = "x".repeat(260);

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(`Upstream rejected ${openaiSecret} ${longDetail}`, { status: 500 }),
      )
      .mockResolvedValueOnce(
        new Response(`Upstream rejected ${customSecret} ${longDetail}`, { status: 502 }),
      );

    const registry = createAIRegistry({});

    let openaiError = "";
    try {
      await registry.chat({
        provider: "openai",
        apiKey: openaiSecret,
        allowFallback: false,
        messages: [{ role: "user", content: "Ping" }],
      });
    } catch (error) {
      openaiError = error instanceof Error ? error.message : String(error);
    }

    expect(openaiError).toMatch(/^OpenAI API error \(500\): /);
    expect(openaiError).not.toContain(openaiSecret);
    expect(openaiError).toContain("[REDACTED]");
    expect(openaiError.length).toBeLessThanOrEqual("OpenAI API error (500): ".length + 200);

    let customError = "";
    try {
      await registry.chat({
        provider: "custom",
        baseUrl: "https://llm.example.com/v1",
        apiKey: customSecret,
        allowFallback: false,
        messages: [{ role: "user", content: "Ping" }],
      });
    } catch (error) {
      customError = error instanceof Error ? error.message : String(error);
    }

    expect(customError).toMatch(/^Custom LLM API error \(502\): /);
    expect(customError).not.toContain(customSecret);
    expect(customError).toContain("[REDACTED]");
    expect(customError.length).toBeLessThanOrEqual("Custom LLM API error (502): ".length + 200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("omits Authorization header for Custom provider when apiKey is not supplied and preserves empty-reply errors", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Local vLLM reply" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const registry = createAIRegistry({});

    const customRes = await registry.chat({
      provider: "custom",
      baseUrl: "http://localhost:8000/v1/chat/completions",
      model: "qwen2.5-7b",
      messages: [{ role: "user", content: "Explain photosynthesis" }],
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:8000/v1/chat/completions");
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(customRes.reply).toBe("Local vLLM reply");

    await expect(
      registry.chat({
        provider: "openai",
        apiKey: "sk-test-openai-1234",
        allowFallback: false,
        messages: [{ role: "user", content: "Hello" }],
      }),
    ).rejects.toThrow("OpenAI returned an empty completion");

    await expect(
      registry.chat({
        provider: "custom",
        baseUrl: "http://localhost:8000/v1",
        allowFallback: false,
        messages: [{ role: "user", content: "Hello" }],
      }),
    ).rejects.toThrow("Custom LLM returned an empty completion");
  });

  it("falls back to estimateTokens when upstream providers omit usage metadata", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "OpenAI estimated reply." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: "text", text: "Anthropic estimated reply." }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Gemini estimated reply." }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const registry = createAIRegistry({});
    const messages = [
      { role: "system" as const, content: "You are a tutor." },
      { role: "user" as const, content: "What is 2 + 2?" },
    ];
    const expectedPromptTokens =
      estimateTokens(messages[0].content) + estimateTokens(messages[1].content);

    const openaiRes = await registry.chat({
      provider: "openai",
      apiKey: "sk-openai-usage-1234",
      messages,
    });
    expect(openaiRes.usage.promptTokens).toBe(expectedPromptTokens);
    expect(openaiRes.usage.completionTokens).toBe(estimateTokens("OpenAI estimated reply."));
    expect(openaiRes.usage.totalTokens).toBe(
      openaiRes.usage.promptTokens + openaiRes.usage.completionTokens,
    );

    const anthropicRes = await registry.chat({
      provider: "anthropic",
      apiKey: "sk-ant-usage-1234",
      messages,
    });
    expect(anthropicRes.usage.promptTokens).toBe(expectedPromptTokens);
    expect(anthropicRes.usage.completionTokens).toBe(estimateTokens("Anthropic estimated reply."));
    expect(anthropicRes.usage.totalTokens).toBe(
      anthropicRes.usage.promptTokens + anthropicRes.usage.completionTokens,
    );

    const geminiRes = await registry.chat({
      provider: "gemini",
      apiKey: "gem-usage-1234",
      messages,
    });
    expect(geminiRes.usage.promptTokens).toBe(expectedPromptTokens);
    expect(geminiRes.usage.completionTokens).toBe(estimateTokens("Gemini estimated reply."));
    expect(geminiRes.usage.totalTokens).toBe(
      geminiRes.usage.promptTokens + geminiRes.usage.completionTokens,
    );
  });

  it("handles chatStream fallback to mock with sanitized reason when streaming fails before emission", async () => {
    const streamSecret = "sk-stream-secret-5555";
    const failingStreamAdapter: AIProviderAdapter = {
      id: "openai",
      name: "Mock Streaming OpenAI",
      mode: "external-api",
      defaultModel: "gpt-4o-mini",
      capabilities: {
        chat: true,
        streaming: true,
        systemPrompt: true,
        maxContextTokens: 128000,
      },
      isConfigured: () => true,
      getStatus: (isDefault) => ({
        id: "openai",
        name: "Mock Streaming OpenAI",
        model: "gpt-4o-mini",
        configured: true,
        healthy: true,
        isDefault,
        mode: "external-api",
        capabilities: {
          chat: true,
          streaming: true,
          systemPrompt: true,
          maxContextTokens: 128000,
        },
        reason: "Configured for stream test",
      }),
      chat: async () => {
        throw new Error("Should not call non-streaming chat");
      },
      chatStream: async () => {
        throw new Error(`OpenAI stream failed for Bearer ${streamSecret}`);
      },
    };

    const registry = new AIProviderRegistry([failingStreamAdapter], "openai");
    const chunks: Array<{ delta: string; provider?: string }> = [];

    const response = await registry.chatStream(
      {
        provider: "openai",
        apiKey: streamSecret,
        role: "student",
        locale: "en",
        messages: [{ role: "user", content: "Help me with fractions" }],
      },
      (delta, meta) => {
        chunks.push({ delta, provider: meta?.provider });
      },
    );

    expect(response.provider).toBe("mock");
    expect(response.requestedProvider).toBe("openai");
    expect(response.usedFallback).toBe(true);
    expect(response.fallbackReason).toContain("switched to safe local fallback.");
    expect(response.fallbackReason).not.toContain(streamSecret);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.provider === "mock")).toBe(true);
    expect(chunks.map((c) => c.delta).join("")).toBe(response.reply);
  });
});
