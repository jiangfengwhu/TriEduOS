import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as errorReporter from "../src/client/lib/errorReporter";
import {
  extractSSEErrorPayload,
  StreamAIChatError,
  streamContextualAIChat,
} from "../src/client/core/sse";

const ROOT = resolve(process.cwd());

function createSSEStreamResponse(
  chunks: string[],
  options?: { status?: number; headers?: Record<string, string>; onReleaseLock?: () => void },
): Response {
  const encoder = new TextEncoder();
  let idx = 0;

  const reader = {
    read: vi.fn(async () => {
      if (idx < chunks.length) {
        const value = encoder.encode(chunks[idx++]);
        return { value, done: false };
      }
      return { value: undefined, done: true };
    }),
    releaseLock: vi.fn(() => {
      options?.onReleaseLock?.();
    }),
  };

  return {
    ok: (options?.status ?? 200) >= 200 && (options?.status ?? 200) < 300,
    status: options?.status ?? 200,
    headers: new Headers({
      "content-type": "text/event-stream; charset=utf-8",
      ...(options?.headers ?? {}),
    }),
    body: {
      getReader: () => reader,
    },
  } as unknown as Response;
}

describe("内联 AI 助教 SSE 契约、BYOK 透传、结构化错误与遥测（Wave 50B）", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. agentContext 契约发送与 X-AI-BYOK 请求头条件透传", () => {
    it("发送 agentContext（而非旧 context 键）及顶层 role/locale，无 apiKey 时不附带 X-AI-BYOK", async () => {
      let releaseCalled = false;
      const fetchMock = vi.fn(async () =>
        createSSEStreamResponse(
          ['event: delta\ndata: {"delta":"你好，"}\n\n', 'event: delta\ndata: {"delta":"请先审题。"}\n\n', 'event: done\ndata: [DONE]\n\n'],
          { onReleaseLock: () => { releaseCalled = true; } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const tokens: string[] = [];
      const fullText = await streamContextualAIChat({
        messages: [{ role: "user", content: "这道二次函数怎么做？" }],
        role: "student",
        locale: "zh-CN",
        agentContext: {
          role: "student",
          activeTab: "assignments",
          tabLabel: "作业本",
          summary: "九年级数学 · 二次函数专题",
          entities: [{ type: "assignment", id: "asg_001", label: "二次函数综合练习" }],
        },
        onToken: (delta) => tokens.push(delta),
      });

      expect(fullText).toBe("你好，请先审题。");
      expect(tokens).toEqual(["你好，", "请先审题。"]);
      expect(releaseCalled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/ai/chat");
      expect(init.method).toBe("POST");

      const headers = init.headers as Record<string, string>;
      expect(headers["X-AI-BYOK"]).toBeUndefined();

      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.context).toBeUndefined();
      expect(body.role).toBe("student");
      expect(body.locale).toBe("zh-CN");
      expect(body.apiKey).toBeUndefined();
      expect(body.agentContext).toEqual({
        role: "student",
        activeTab: "assignments",
        tabLabel: "作业本",
        summary: "九年级数学 · 二次函数专题",
        entities: [{ type: "assignment", id: "asg_001", label: "二次函数综合练习" }],
      });
    });

    it("兼容旧版 context 参数并自动规范化映射为 agentContext", async () => {
      const fetchMock = vi.fn(async () =>
        createSSEStreamResponse(['event: delta\ndata: {"delta":"概念拆解"}\n\n']),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await streamContextualAIChat({
        messages: [{ role: "user", content: "解释这一页" }],
        context: {
          role: "student",
          section: "教材页边伴学",
          summary: "人教版数学九年级 · 第 12 页",
        },
      });

      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.context).toBeUndefined();
      expect(body.role).toBe("student");
      expect(body.agentContext).toEqual({
        role: "student",
        activeTab: "教材页边伴学",
        tabLabel: "教材页边伴学",
        summary: "人教版数学九年级 · 第 12 页",
      });
    });

    it("配置有效 apiKey 时自动透传 X-AI-BYOK: 1 与 apiKey/baseUrl，空白密钥则不发送", async () => {
      const fetchMock = vi.fn(async () =>
        createSSEStreamResponse(['event: delta\ndata: {"delta":"BYOK 回复"}\n\n']),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await streamContextualAIChat({
        messages: [{ role: "user", content: "继续辅导" }],
        role: "student",
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "  sk-student-byok-12345  ",
        baseUrl: " https://api.openai.com/v1 ",
        agentContext: { role: "student", activeTab: "mistakes", tabLabel: "错题本" },
      });

      const [, init1] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      const headers1 = init1.headers as Record<string, string>;
      const body1 = JSON.parse(String(init1.body)) as Record<string, unknown>;
      expect(headers1["X-AI-BYOK"]).toBe("1");
      expect(body1.apiKey).toBe("sk-student-byok-12345");
      expect(body1.baseUrl).toBe("https://api.openai.com/v1");
      expect(body1.provider).toBe("openai");
      expect(body1.model).toBe("gpt-4o-mini");

      // 空白 apiKey 不应触发 X-AI-BYOK 头
      await streamContextualAIChat({
        messages: [{ role: "user", content: "测试空白密钥" }],
        apiKey: "   ",
      });

      const [, init2] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
      const headers2 = init2.headers as Record<string, string>;
      const body2 = JSON.parse(String(init2.body)) as Record<string, unknown>;
      expect(headers2["X-AI-BYOK"]).toBeUndefined();
      expect(body2.apiKey).toBeUndefined();
    });
  });

  describe("2. 结构化 HTTP 与 SSE event: error 解析、reader.releaseLock 与 reportApiError 遥测", () => {
    it("extractSSEErrorPayload 正确解析嵌套与扁平错误结构", () => {
      expect(
        extractSSEErrorPayload(
          JSON.stringify({
            error: {
              code: "EXAM_LOCKED",
              message: "测验进行中，AI 助手已锁定",
              requestId: "req-exam-01",
            },
          }),
        ),
      ).toEqual({
        code: "EXAM_LOCKED",
        message: "测验进行中，AI 助手已锁定",
        requestId: "req-exam-01",
        details: undefined,
      });

      expect(
        extractSSEErrorPayload(
          JSON.stringify({
            code: "BYOK_REQUIRED",
            message: "请配置自有 API Key",
          }),
        ),
      ).toEqual({
        code: "BYOK_REQUIRED",
        message: "请配置自有 API Key",
        requestId: undefined,
        details: undefined,
      });
    });

    it("HTTP 403 EXAM_IN_PROGRESS_AI_LOCKED 抛出 StreamAIChatError 并触发 reportApiError", async () => {
      const reportSpy = vi.spyOn(errorReporter, "reportApiError").mockReturnValue("evt_mock_403");
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "EXAM_IN_PROGRESS_AI_LOCKED",
              message: "限时测验进行中，AI 助手已锁定。请先提交测验。",
              requestId: "req-lock-403",
            },
          }),
          {
            status: 403,
            headers: {
              "content-type": "application/json",
              "x-request-id": "req-lock-403",
            },
          },
        ),
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await streamContextualAIChat({
          messages: [{ role: "user", content: "帮我做题" }],
          agentContext: { role: "student", activeTab: "assignments" },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(StreamAIChatError);
      const streamErr = caught as StreamAIChatError;
      expect(streamErr.code).toBe("EXAM_IN_PROGRESS_AI_LOCKED");
      expect(streamErr.status).toBe(403);
      expect(streamErr.requestId).toBe("req-lock-403");
      expect(streamErr.message).toContain("限时测验进行中");

      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/api/ai/chat",
          method: "POST",
          status: 403,
          code: "EXAM_IN_PROGRESS_AI_LOCKED",
          requestId: "req-lock-403",
        }),
      );
    });

    it("SSE event: error 帧（QUOTA_EXCEEDED / BYOK_REQUIRED / EXAM_LOCKED）不被吞没，释放 reader 锁并上报遥测", async () => {
      const reportSpy = vi.spyOn(errorReporter, "reportApiError").mockReturnValue("evt_mock_sse");
      let releaseCalled = false;

      globalThis.fetch = vi.fn(async () =>
        createSSEStreamResponse(
          [
            'event: error\ndata: {"error":{"code":"BYOK_REQUIRED","message":"今日平台配额已用尽，请配置个人 BYOK 密钥。","requestId":"req-byok-sse"}}\n\n',
          ],
          {
            headers: { "x-request-id": "req-byok-sse" },
            onReleaseLock: () => {
              releaseCalled = true;
            },
          },
        ),
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await streamContextualAIChat({
          messages: [{ role: "user", content: "继续讲解" }],
          agentContext: { role: "student", activeTab: "mistakes" },
        });
      } catch (err) {
        caught = err;
      }

      expect(releaseCalled).toBe(true);
      expect(caught).toBeInstanceOf(StreamAIChatError);
      const streamErr = caught as StreamAIChatError;
      expect(streamErr.code).toBe("BYOK_REQUIRED");
      expect(streamErr.requestId).toBe("req-byok-sse");
      expect(streamErr.message).toBe("今日平台配额已用尽，请配置个人 BYOK 密钥。");

      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/api/ai/chat",
          method: "POST",
          code: "BYOK_REQUIRED",
          requestId: "req-byok-sse",
        }),
      );
    });

    it("流读取异常时安全释放 reader.releaseLock() 并触发 reportApiError", async () => {
      const reportSpy = vi.spyOn(errorReporter, "reportApiError").mockReturnValue("evt_mock_drop");
      const releaseLock = vi.fn();

      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: {
          getReader: () => ({
            read: vi.fn(async () => {
              throw new Error("socket hang up");
            }),
            releaseLock,
          }),
        },
      })) as unknown as typeof fetch;

      await expect(
        streamContextualAIChat({
          messages: [{ role: "user", content: "你好" }],
        }),
      ).rejects.toThrow("socket hang up");

      expect(releaseLock).toHaveBeenCalledTimes(1);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/api/ai/chat",
          method: "POST",
          code: "STREAM_ERROR",
          message: "socket hang up",
        }),
      );
    });
  });

  describe("3. GlobalPersonalAssistant 结构化错误卡片、BYOK 引导与 Looseleaf 规范检查", () => {
    it("GlobalPersonalAssistant 发送 agentContext、读取会话级 BYOK 并渲染 EXAM_LOCKED / QUOTA_EXCEEDED / BYOK_REQUIRED 恢复卡片", () => {
      const assistantSrc = readFileSync(
        resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
        "utf8",
      );

      expect(assistantSrc).toContain("agentContext");
      expect(assistantSrc).toContain("loadClientAISettings");
      expect(assistantSrc).toContain("getActiveProviderRequestConfig");
      expect(assistantSrc).toContain("openAISettingsModal");
      expect(assistantSrc).toContain("EXAM_IN_PROGRESS_AI_LOCKED_CODE");
      expect(assistantSrc).toContain("EXAM_LOCKED");
      expect(assistantSrc).toContain("AI_DAILY_QUOTA_EXCEEDED");
      expect(assistantSrc).toContain("QUOTA_EXCEEDED");
      expect(assistantSrc).toContain("BYOK_REQUIRED");
      expect(assistantSrc).toContain('data-testid="inline-ai-error-card"');
      expect(assistantSrc).toContain('data-testid="inline-ai-byok-trigger"');
      expect(assistantSrc).not.toContain('data-testid="inline-ai-byok-form"');
      expect(assistantSrc).not.toContain("saveClientAISettings");
      // 严格遵守 Looseleaf 零红线与隐藏滚动条规范
      expect(assistantSrc).not.toContain("backdrop-blur");
      expect(assistantSrc).not.toMatch(/scrollbar-width:\s*(?:thin|auto)/i);
    });
  });
});
