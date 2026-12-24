import { afterEach, describe, expect, it, vi } from "vitest";
import type { AIToolDefinition } from "../src/shared/types";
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

const SAMPLE_TOOLS: AIToolDefinition[] = [
  {
    name: "get_class_weak_points",
    description: "Fetch top weak knowledge points for a class.",
    parameters: {
      type: "object",
      properties: {
        classId: { type: "string", description: "Target class ID" },
        subject: { type: "string", description: "Subject name" },
      },
      required: ["classId"],
    },
  },
  {
    name: "get_textbook_outline",
    description: "Fetch textbook chapter outline for a topic.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Topic or knowledge point" },
      },
      required: ["topic"],
    },
  },
];

describe("Multi-Provider Tool Calling & ReAct Loop", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exposes accurate capabilities.toolCalling and structuredOutput metadata for all 6 providers", () => {
    const registry = createAIRegistry({});
    const providers = registry.listProviders().providers;
    const capMap = Object.fromEntries(
      providers.map((p) => [
        p.id,
        {
          toolCalling: p.capabilities.toolCalling,
          structuredOutput: p.capabilities.structuredOutput,
        },
      ]),
    );

    expect(capMap).toEqual({
      "workers-ai": { toolCalling: true, structuredOutput: true },
      openai: { toolCalling: true, structuredOutput: true },
      gemini: { toolCalling: true, structuredOutput: true },
      anthropic: { toolCalling: true, structuredOutput: true },
      custom: { toolCalling: true, structuredOutput: true },
      mock: { toolCalling: false, structuredOutput: false },
    });
  });

  it("sends OpenAI native tools/tool_choice and parses tool_calls with null content", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "call_oa_1",
                    type: "function",
                    function: {
                      name: "get_class_weak_points",
                      arguments: JSON.stringify({ classId: "cls_8a", subject: "Math" }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const registry = createAIRegistry({});
    const response = await registry.chat({
      provider: "openai",
      apiKey: "sk-openai-tool-test",
      model: "gpt-4o-mini",
      tools: SAMPLE_TOOLS,
      toolChoice: { type: "function", name: "get_class_weak_points" },
      messages: [
        { role: "user", content: "Query weak points for class cls_8a" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call_prev",
              name: "get_textbook_outline",
              arguments: { topic: "Linear Functions" },
            },
          ],
        },
        {
          role: "tool",
          toolCallId: "call_prev",
          toolName: "get_textbook_outline",
          content: '{"chapter":"Ch.4"}',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(Array.isArray(body.tools)).toBe(true);
    expect((body.tools as Array<{ type: string; function: { name: string } }>)[0]?.function.name).toBe(
      "get_class_weak_points",
    );
    expect(body.tool_choice).toEqual({
      type: "function",
      function: { name: "get_class_weak_points" },
    });
    const sentMessages = body.messages as Array<Record<string, unknown>>;
    expect(sentMessages.some((m) => m.role === "tool" && m.tool_call_id === "call_prev")).toBe(true);
    expect(sentMessages.some((m) => m.role === "assistant" && Array.isArray(m.tool_calls))).toBe(true);

    expect(response.reply).toBe("");
    expect(response.finishReason).toBe("tool_calls");
    expect(response.toolCalls).toEqual([
      {
        id: "call_oa_1",
        name: "get_class_weak_points",
        arguments: { classId: "cls_8a", subject: "Math" },
        rawArguments: '{"classId":"cls_8a","subject":"Math"}',
      },
    ]);
    expect(response.usage.totalTokens).toBe(58);
  });

  it("falls back to ReAct JSON planner when a Custom OpenAI endpoint rejects the tools parameter", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { message: "Invalid request: tools parameter is not supported by this model" },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content:
                    '```json\n{"type":"tool_call","tool":"get_class_weak_points","arguments":{"classId":"cls_9b"}}\n```',
                },
              },
            ],
            usage: { prompt_tokens: 55, completion_tokens: 22, total_tokens: 77 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const registry = createAIRegistry({});
    const response = await registry.chat({
      provider: "custom",
      baseUrl: "https://custom-llm.example.com/v1",
      apiKey: "sk-custom-react-1234",
      model: "legacy-chat-7b",
      tools: SAMPLE_TOOLS,
      toolChoice: "auto",
      allowFallback: false,
      messages: [{ role: "user", content: "Check weak points for cls_9b" }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(firstBody.tools).toBeDefined();
    expect(secondBody.tools).toBeUndefined();
    expect(secondBody.tool_choice).toBeUndefined();

    expect(response.provider).toBe("custom");
    expect(response.finishReason).toBe("tool_calls");
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls?.[0]?.name).toBe("get_class_weak_points");
    expect(response.toolCalls?.[0]?.arguments).toEqual({ classId: "cls_9b" });
  });

  it("maps Anthropic input_schema, tool_choice, tool_use, and merged tool_result blocks", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          stop_reason: "tool_use",
          content: [
            {
              type: "tool_use",
              id: "toolu_01",
              name: "get_class_weak_points",
              input: { classId: "cls_7a" },
            },
          ],
          usage: { input_tokens: 60, output_tokens: 25 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const registry = createAIRegistry({});
    const response = await registry.chat({
      provider: "anthropic",
      apiKey: "sk-ant-tool-test",
      tools: SAMPLE_TOOLS,
      toolChoice: "required",
      messages: [
        { role: "system", content: "Teacher helper" },
        { role: "user", content: "Analyze cls_7a" },
        {
          role: "assistant",
          content: "Let me inspect the outline first.",
          toolCalls: [
            { id: "toolu_prev_1", name: "get_textbook_outline", arguments: { topic: "Fractions" } },
            { id: "toolu_prev_2", name: "get_class_weak_points", arguments: { classId: "cls_7a" } },
          ],
        },
        { role: "tool", toolCallId: "toolu_prev_1", toolName: "get_textbook_outline", content: "Unit 2" },
        { role: "tool", toolCallId: "toolu_prev_2", toolName: "get_class_weak_points", content: "Fractions" },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect((body.tools as Array<{ name: string; input_schema: unknown }>)[0]?.input_schema).toEqual(
      SAMPLE_TOOLS[0].parameters,
    );
    expect(body.tool_choice).toEqual({ type: "any" });
    const sentMessages = body.messages as Array<{ role: string; content: unknown }>;
    // Consecutive tool messages should be merged into a single user turn with two tool_result blocks
    const lastMsg = sentMessages[sentMessages.length - 1];
    expect(lastMsg?.role).toBe("user");
    expect(Array.isArray(lastMsg?.content)).toBe(true);
    expect((lastMsg?.content as Array<{ type: string }>).map((b) => b.type)).toEqual([
      "tool_result",
      "tool_result",
    ]);

    expect(response.reply).toBe("");
    expect(response.finishReason).toBe("tool_calls");
    expect(response.toolCalls).toEqual([
      {
        id: "toolu_01",
        name: "get_class_weak_points",
        arguments: { classId: "cls_7a" },
      },
    ]);
  });

  it("maps Gemini functionDeclarations, toolConfig, functionCall, and functionResponse parts", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    functionCall: {
                      name: "get_textbook_outline",
                      args: { topic: "Quadratic Equations" },
                    },
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 42,
            candidatesTokenCount: 16,
            totalTokenCount: 58,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const registry = createAIRegistry({});
    const response = await registry.chat({
      provider: "gemini",
      apiKey: "gem-tool-test-key",
      tools: SAMPLE_TOOLS,
      toolChoice: { type: "function", name: "get_textbook_outline" },
      messages: [
        { role: "user", content: "Prepare lesson on Quadratic Equations" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "g_1", name: "get_class_weak_points", arguments: { classId: "cls_9a" } }],
        },
        {
          role: "tool",
          toolCallId: "g_1",
          toolName: "get_class_weak_points",
          content: '{"weakPoints":["Discriminant"]}',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    const toolsPayload = body.tools as Array<{ functionDeclarations: Array<{ name: string }> }>;
    expect(toolsPayload[0]?.functionDeclarations.map((d) => d.name)).toEqual([
      "get_class_weak_points",
      "get_textbook_outline",
    ]);
    expect(body.toolConfig).toEqual({
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["get_textbook_outline"],
      },
    });
    const contents = body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents[1]?.role).toBe("model");
    expect(contents[1]?.parts[0]).toEqual({
      functionCall: { name: "get_class_weak_points", args: { classId: "cls_9a" } },
    });
    expect(contents[2]?.parts[0]).toEqual({
      functionResponse: {
        name: "get_class_weak_points",
        response: { weakPoints: ["Discriminant"] },
      },
    });

    expect(response.finishReason).toBe("tool_calls");
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls?.[0]?.name).toBe("get_textbook_outline");
    expect(response.toolCalls?.[0]?.arguments).toEqual({ topic: "Quadratic Equations" });
  });

  it("supports Workers AI native tools on capable models and auto-falls back to ReAct JSON on small models", async () => {
    const runMock = vi
      .fn()
      .mockResolvedValueOnce({
        tool_calls: [
          {
            name: "get_class_weak_points",
            arguments: { classId: "cls_8b" },
          },
        ],
      })
      .mockResolvedValueOnce({
        response: JSON.stringify({
          type: "tool_call",
          tool: "get_textbook_outline",
          arguments: { topic: "Slope" },
        }),
      });

    const registry = createAIRegistry({
      AI_DEFAULT_PROVIDER: "workers-ai",
      AI: { run: runMock },
    });

    // 1) Capable model uses native tools
    const nativeRes = await registry.chat({
      provider: "workers-ai",
      model: "@cf/meta/llama-3.1-8b-instruct",
      tools: SAMPLE_TOOLS,
      messages: [{ role: "user", content: "Check cls_8b weak points" }],
    });

    expect(runMock).toHaveBeenNthCalledWith(
      1,
      "@cf/meta/llama-3.1-8b-instruct",
      expect.objectContaining({
        tools: expect.any(Array),
      }),
    );
    expect(nativeRes.finishReason).toBe("tool_calls");
    expect(nativeRes.toolCalls?.[0]?.name).toBe("get_class_weak_points");
    expect(nativeRes.toolCalls?.[0]?.arguments).toEqual({ classId: "cls_8b" });

    // 2) Small model falls back to ReAct JSON without passing `tools`
    const reactRes = await registry.chat({
      provider: "workers-ai",
      model: "@cf/meta/llama-3.2-1b-instruct",
      tools: SAMPLE_TOOLS,
      messages: [{ role: "user", content: "Fetch textbook outline for Slope" }],
    });

    const secondCallInput = runMock.mock.calls[1]?.[1] as Record<string, unknown>;
    expect(secondCallInput.tools).toBeUndefined();
    expect(reactRes.finishReason).toBe("tool_calls");
    expect(reactRes.toolCalls?.[0]?.name).toBe("get_textbook_outline");
    expect(reactRes.toolCalls?.[0]?.arguments).toEqual({ topic: "Slope" });
  });

  it("executes multi-step chained tool calls via MockAIProvider ReAct fallback without external keys", async () => {
    const registry = createAIRegistry({});
    const executor = vi.fn().mockResolvedValue('{"weakPoints":["一次函数斜率","不等式变号"]}');

    const response = await registry.chatWithTools(
      {
        provider: "mock",
        role: "teacher",
        locale: "zh-CN",
        tools: SAMPLE_TOOLS,
        messages: [{ role: "user", content: "查询班级薄弱知识点 get_class_weak_points" }],
      },
      executor,
    );

    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]?.[0]?.name).toBe("get_class_weak_points");
    expect(response.provider).toBe("mock");
    expect(response.finishReason).toBe("stop");
    expect(response.reply).toContain("一次函数斜率");
    expect(response.toolTrace).toHaveLength(1);
    expect(response.toolTrace?.[0]?.usedReactFallback).toBe(true);
  });

  it("completes a 2-step chained tool execution loop and accumulates token usage across all rounds", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_step_1",
                      type: "function",
                      function: {
                        name: "get_class_weak_points",
                        arguments: JSON.stringify({ classId: "cls_8a" }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_step_2",
                      type: "function",
                      function: {
                        name: "get_textbook_outline",
                        arguments: JSON.stringify({ topic: "Linear Functions" }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 140, completion_tokens: 25, total_tokens: 165 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: "已结合班级薄弱点「一次函数」与教材大纲生成 45 分钟分层教案。",
                },
              },
            ],
            usage: { prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const executor = vi.fn(async (tc) => {
      if (tc.name === "get_class_weak_points") {
        return JSON.stringify({ weakPoints: ["Linear Functions"] });
      }
      if (tc.name === "get_textbook_outline") {
        return JSON.stringify({ chapter: "Ch.4 Linear Functions", duration: 45 });
      }
      return "{}";
    });

    const registry = createAIRegistry({});
    const response = await registry.chatWithTools(
      {
        provider: "openai",
        apiKey: "sk-chain-test-1234",
        role: "teacher",
        locale: "zh-CN",
        tools: SAMPLE_TOOLS,
        messages: [{ role: "user", content: "结合 cls_8a 错题生成 45 分钟教案" }],
      },
      executor,
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(response.finishReason).toBe("stop");
    expect(response.reply).toContain("45 分钟分层教案");
    expect(response.toolTrace).toHaveLength(2);
    expect(response.toolTrace?.map((t) => t.toolName)).toEqual([
      "get_class_weak_points",
      "get_textbook_outline",
    ]);
    expect(response.usage.promptTokens).toBe(440);
    expect(response.usage.completionTokens).toBe(105);
    expect(response.usage.totalTokens).toBe(545);
  });

  it("feeds structured validation errors back to the model for unknown tools and malformed JSON arguments", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_bad_1",
                      type: "function",
                      function: { name: "drop_all_tables", arguments: "{}" },
                    },
                    {
                      id: "call_bad_2",
                      type: "function",
                      function: { name: "get_class_weak_points", arguments: "{not-valid-json" },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_good_1",
                      type: "function",
                      function: {
                        name: "get_class_weak_points",
                        arguments: JSON.stringify({ classId: "cls_8a" }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 15, total_tokens: 65 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { content: "Recovered after correcting tool call arguments." },
              },
            ],
            usage: { prompt_tokens: 70, completion_tokens: 12, total_tokens: 82 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const executor = vi.fn().mockResolvedValue('{"weakPoints":["Geometry"]}');
    const registry = createAIRegistry({});

    const response = await registry.chatWithTools(
      {
        provider: "openai",
        apiKey: "sk-self-correct-1234",
        locale: "en",
        tools: SAMPLE_TOOLS,
        messages: [{ role: "user", content: "Check weak points" }],
      },
      executor,
    );

    // Executor must only be called once (for the valid call after self-correction)
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]?.[0]?.name).toBe("get_class_weak_points");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Verify structured error tool messages were sent on round 2
    const round2Body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const toolMsgs = round2Body.messages.filter((m) => m.role === "tool");
    expect(toolMsgs[0]?.content).toContain("UNKNOWN_TOOL");
    expect(toolMsgs[1]?.content).toContain("INVALID_ARGUMENTS");

    expect(response.finishReason).toBe("stop");
    expect(response.reply).toBe("Recovered after correcting tool call arguments.");
    expect(response.toolTrace).toHaveLength(3);
    expect(response.toolTrace?.[0]?.error).toContain("not in the allowed tool list");
    expect(response.toolTrace?.[1]?.error).toBeTruthy();
    expect(response.toolTrace?.[2]?.result).toBe('{"weakPoints":["Geometry"]}');
  });

  it("enforces maxSteps limit and returns finishReason max_steps", async () => {
    let callNum = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callNum += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `call_step_${callNum}`,
                    type: "function",
                    function: {
                      name: "get_class_weak_points",
                      arguments: JSON.stringify({ classId: `cls_${callNum}` }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const executor = vi.fn().mockResolvedValue('{"ok":true}');
    const registry = createAIRegistry({});

    const response = await registry.chatWithTools(
      {
        provider: "openai",
        apiKey: "sk-max-steps-1234",
        locale: "zh-CN",
        tools: SAMPLE_TOOLS,
        maxSteps: 2,
        messages: [{ role: "user", content: "Keep querying classes" }],
      },
      executor,
    );

    expect(callNum).toBe(2);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(response.finishReason).toBe("max_steps");
    expect(response.reply).toContain("2 步");
    expect(response.toolTrace).toHaveLength(2);
    expect(response.usage.totalTokens).toBe(60);
  });

  it("triggers loop_detected circuit breaker on consecutive duplicate tool calls with reordered JSON keys", async () => {
    let callNum = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callNum += 1;
      // Alternate key ordering to prove canonical argument signature catches semantic duplicates
      const args =
        callNum % 2 === 1
          ? { classId: "cls_8a", subject: "Math" }
          : { subject: "Math", classId: "cls_8a" };
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `dup_call_${callNum}`,
                    type: "function",
                    function: {
                      name: "get_class_weak_points",
                      arguments: JSON.stringify(args),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 25, completion_tokens: 10, total_tokens: 35 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const executor = vi.fn().mockResolvedValue('{"weakPoints":["Slope"]}');
    const registry = createAIRegistry({});

    const response = await registry.chatWithTools(
      {
        provider: "openai",
        apiKey: "sk-deadlock-1234",
        locale: "zh-CN",
        tools: SAMPLE_TOOLS,
        maxSteps: 5,
        messages: [{ role: "user", content: "Analyze cls_8a" }],
      },
      executor,
    );

    // Step 1 executes, Step 2 injects duplicate nudge, Step 3 trips loop_detected
    expect(callNum).toBe(3);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(response.finishReason).toBe("loop_detected");
    expect(response.reply).toContain("防死锁熔断");
    expect(response.usage.totalTokens).toBe(105);
  });

  it("redacts API keys from tool execution errors and trace outputs via sanitizeSecret", async () => {
    const secretKey = "sk-ultra-secret-tool-key-9999";
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_sec_1",
                      type: "function",
                      function: {
                        name: "get_class_weak_points",
                        arguments: JSON.stringify({ classId: "cls_8a" }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: `Tool failed with secret ${secretKey}, please retry.`,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const executor = vi.fn().mockRejectedValue(
      new Error(`Downstream auth failed for Bearer ${secretKey}`),
    );

    const registry = createAIRegistry({});
    const response = await registry.chatWithTools(
      {
        provider: "openai",
        apiKey: secretKey,
        tools: SAMPLE_TOOLS,
        messages: [{ role: "user", content: "Query cls_8a" }],
      },
      executor,
    );

    expect(response.finishReason).toBe("stop");
    expect(response.reply).not.toContain(secretKey);
    expect(response.reply).toContain("[REDACTED]");
    expect(response.toolTrace?.[0]?.error).not.toContain(secretKey);
    expect(response.toolTrace?.[0]?.error).toContain("[REDACTED]");
  });
});
