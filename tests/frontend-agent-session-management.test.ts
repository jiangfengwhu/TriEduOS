import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveAgentSessionApi,
  renameAgentSessionApi,
  retryAgentRunApi,
} from "../src/client/lib/api";
import {
  AssistantTurnItem,
  convertAttachmentPayloadsToChatAttachments,
  filterSocraticSessions,
  HISTORY_SEARCH_DEBOUNCE_MS,
  isRetryableAgentRunStatus,
  MAX_AGENT_SESSION_TITLE_LENGTH,
  validateAgentSessionTitle,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "../src/client/components/ui/message-scroller";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function renderTurnItem(props: Parameters<typeof AssistantTurnItem>[0]): string {
  return renderToStaticMarkup(
    createElement(
      MessageScrollerProvider,
      null,
      createElement(
        MessageScroller,
        null,
        createElement(
          MessageScrollerViewport,
          null,
          createElement(MessageScrollerContent, null, createElement(AssistantTurnItem, props)),
        ),
      ),
    ),
  );
}

describe("全局 AI 助手：会话搜索整理、内联重命名、归档删除与一键重新生成", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. 前端 API 封装（rename / archive / retry）", () => {
    it("renameAgentSessionApi 使用 PATCH 方法与 URL 编码路径并提交 title", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess/01", title: "期中数学复习计划", status: "active" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await renameAgentSessionApi("sess/01", "期中数学复习计划");
      expect(res.session.title).toBe("期中数学复习计划");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/agent/sessions/sess%2F01");
      expect(init.method).toBe("PATCH");
      expect(JSON.parse(String(init.body))).toEqual({ title: "期中数学复习计划" });
    });

    it("archiveAgentSessionApi 使用 DELETE 方法与 URL 编码路径归档会话", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess/02", title: "旧会话", status: "archived" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await archiveAgentSessionApi("sess/02");
      expect(res.session.status).toBe("archived");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/agent/sessions/sess%2F02");
      expect(init.method).toBe("DELETE");
    });

    it("retryAgentRunApi 使用 POST 方法并在携带非空 apiKey 时透传 X-AI-BYOK 与模型参数", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess_1", title: "函数专题" },
            run: { id: "run_retry_2", status: "running" },
            lastSeq: 0,
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await retryAgentRunApi("run/failed/1", {
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "sk-retry-byok-key",
        baseUrl: "https://api.openai.com/v1",
        allowFallback: true,
        maxSteps: 6,
        agentContext: {
          role: "teacher",
          activeTab: "lesson-prep",
          tabLabel: "AI 备课",
        },
      });

      expect(res.run.id).toBe("run_retry_2");
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/agent/runs/run%2Ffailed%2F1/retry");
      expect(init.method).toBe("POST");

      const headers = init.headers as Record<string, string>;
      expect(headers["X-AI-BYOK"]).toBe("1");

      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.provider).toBe("openai");
      expect(body.model).toBe("gpt-4o-mini");
      expect(body.apiKey).toBe("sk-retry-byok-key");
      expect(body.baseUrl).toBe("https://api.openai.com/v1");
      expect(body.allowFallback).toBe(true);
      expect(body.maxSteps).toBe(6);
      expect(body.agentContext).toEqual({
        role: "teacher",
        activeTab: "lesson-prep",
        tabLabel: "AI 备课",
      });
    });

    it("retryAgentRunApi 未提供 apiKey 或仅空白时不附带 X-AI-BYOK 请求头", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            session: { id: "sess_1" },
            run: { id: "run_retry_3", status: "running" },
            lastSeq: 0,
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await retryAgentRunApi("run_1");
      const [, init1] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect((init1.headers as Record<string, string>)["X-AI-BYOK"]).toBeUndefined();

      await retryAgentRunApi("run_2", { apiKey: "   \n\t  ", allowFallback: true });
      const [, init2] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
      expect((init2.headers as Record<string, string>)["X-AI-BYOK"]).toBeUndefined();
    });
  });

  describe("2. 会话标题校验、苏格拉底过滤与重试状态判定纯函数", () => {
    it("validateAgentSessionTitle 校验非空与 ≤ 120 字符限制", () => {
      expect(MAX_AGENT_SESSION_TITLE_LENGTH).toBe(120);
      expect(HISTORY_SEARCH_DEBOUNCE_MS).toBe(250);

      expect(validateAgentSessionTitle("")).toEqual({ ok: false, error: "会话标题不能为空" });
      expect(validateAgentSessionTitle("   \t  ")).toEqual({
        ok: false,
        error: "会话标题不能为空",
      });
      expect(validateAgentSessionTitle("  二次函数错题复盘  ")).toEqual({
        ok: true,
        title: "二次函数错题复盘",
      });

      const exact120 = "数".repeat(120);
      expect(validateAgentSessionTitle(exact120)).toEqual({ ok: true, title: exact120 });

      const over120 = "数".repeat(121);
      expect(validateAgentSessionTitle(over120)).toEqual({
        ok: false,
        error: "会话标题不能超过 120 个字符",
      });
    });

    it("filterSocraticSessions 按标题与学科不区分大小写过滤", () => {
      const sessions = [
        { id: "1", title: "二次函数顶点式推导", subject: "数学" },
        { id: "2", title: "Past Tense Reading Practice", subject: "英语" },
        { id: "3", title: "牛顿第二定律受力分析", subject: "物理" },
      ];

      expect(filterSocraticSessions(sessions, "")).toHaveLength(3);
      expect(filterSocraticSessions(sessions, "   ")).toHaveLength(3);
      expect(filterSocraticSessions(sessions, "物理").map((s) => s.id)).toEqual(["3"]);
      expect(filterSocraticSessions(sessions, "past tense").map((s) => s.id)).toEqual(["2"]);
      expect(filterSocraticSessions(sessions, "顶点式").map((s) => s.id)).toEqual(["1"]);
      expect(filterSocraticSessions(sessions, "不存在的关键词")).toEqual([]);
    });

    it("isRetryableAgentRunStatus 仅允许 failed / timed_out / cancelled 状态重试", () => {
      expect(isRetryableAgentRunStatus("failed")).toBe(true);
      expect(isRetryableAgentRunStatus("timed_out")).toBe(true);
      expect(isRetryableAgentRunStatus("cancelled")).toBe(true);

      expect(isRetryableAgentRunStatus("completed")).toBe(false);
      expect(isRetryableAgentRunStatus("running")).toBe(false);
      expect(isRetryableAgentRunStatus("queued")).toBe(false);
      expect(isRetryableAgentRunStatus("awaiting_confirmation")).toBe(false);
      expect(isRetryableAgentRunStatus(undefined)).toBe(false);
    });

    it("convertAttachmentPayloadsToChatAttachments 保留有效图片附件并过滤空 dataUrl", () => {
      const converted = convertAttachmentPayloadsToChatAttachments([
        { name: "q1.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAA" },
        { name: "empty.png", dataUrl: "" },
      ]);
      expect(converted).toHaveLength(1);
      expect(converted[0].name).toBe("q1.png");
      expect(converted[0].mimeType).toBe("image/png");
      expect(converted[0].dataUrl).toBe("data:image/png;base64,AAA");
    });
  });

  describe("3. AssistantTurnItem 回复操作栏重新生成按钮渲染与禁用边界", () => {
    const baseProps: Parameters<typeof AssistantTurnItem>[0] = {
      turn: {
        id: "a-1",
        role: "assistant",
        content: "这是针对二次函数的分步讲解。",
        runId: "run_completed_1",
        runStatus: "completed",
      },
      isLatestAssistant: true,
      isStreaming: false,
      isBusy: false,
      precedingUserPrompt: "请讲解二次函数配方法",
      isHighlightedRun: false,
      isExamLocked: false,
      role: "student",
      onSelectSource: () => {},
      onCopyReply: () => {},
      onEditAndResend: () => {},
      onRegenerate: () => {},
    };

    it("已完成回复同时渲染「重新生成」与「编辑并重发」按钮", () => {
      const html = renderTurnItem(baseProps);
      expect(html).toContain('data-testid="assistant-reply-actions"');
      expect(html).toContain('data-testid="assistant-regenerate-btn"');
      expect(html).toContain("重新生成");
      expect(html).toContain('data-testid="assistant-edit-resend-btn"');
      expect(html).toContain("编辑并重发");
      expect(html).not.toMatch(/disabled=""[^>]*data-testid="assistant-regenerate-btn"/);
    });

    it("isExamLocked 或 isBusy 时禁用「重新生成」按钮", () => {
      const lockedHtml = renderTurnItem({ ...baseProps, isExamLocked: true });
      expect(lockedHtml).toMatch(/disabled=""[^>]*data-testid="assistant-regenerate-btn"|data-testid="assistant-regenerate-btn"[^>]*disabled=""/);

      const busyHtml = renderTurnItem({ ...baseProps, isBusy: true });
      expect(busyHtml).toMatch(/disabled=""[^>]*data-testid="assistant-regenerate-btn"|data-testid="assistant-regenerate-btn"[^>]*disabled=""/);
    });

    it("流式输出中隐藏回复操作栏", () => {
      const streamingHtml = renderTurnItem({ ...baseProps, isStreaming: true });
      expect(streamingHtml).not.toContain('data-testid="assistant-reply-actions"');
    });

    it("失败但无文本内容的运行轮次仍渲染「重新生成」重试入口", () => {
      const failedHtml = renderTurnItem({
        ...baseProps,
        turn: {
          id: "a-failed",
          role: "assistant",
          content: "",
          runId: "run_failed_1",
          runStatus: "failed",
        },
      });
      expect(failedHtml).toContain('data-testid="assistant-reply-actions"');
      expect(failedHtml).toContain('data-testid="assistant-regenerate-btn"');
    });
  });

  describe("4. GlobalPersonalAssistant 会话搜索、内联重命名、归档删除与沙箱拦截契约核验", () => {
    it("历史面板具备搜索框、防抖 + AbortController、内联重命名、归档删除前停止流、以及沙箱拦截", () => {
      const src = readClient("features/agent/GlobalPersonalAssistant.tsx");

      expect(src).toContain('data-testid="global-assistant-history-search-input"');
      expect(src).toContain('data-testid="global-assistant-history-search-clear"');
      expect(src).toContain("HISTORY_SEARCH_DEBOUNCE_MS");
      expect(src).toContain("historySearchAbortRef");
      expect(src).toContain('data-testid="global-assistant-history-rename-btn"');
      expect(src).toContain('data-testid="global-assistant-history-rename-input"');
      expect(src).toContain('data-testid="global-assistant-history-archive-btn"');
      expect(src).toContain("renameAgentSessionApi");
      expect(src).toContain("archiveAgentSessionApi");
      expect(src).toContain("retryAgentRunApi");

      // 归档当前活动会话前必须调用 handleStop() 终止 SSE
      const archiveFnIdx = src.indexOf("const handleArchiveHistorySession = useCallback");
      const archiveApiIdx = src.indexOf("await archiveAgentSessionApi(sess.id)", archiveFnIdx);
      const handleStopBeforeArchiveIdx = src.indexOf("handleStop();", archiveFnIdx);
      expect(archiveFnIdx).toBeGreaterThan(-1);
      expect(handleStopBeforeArchiveIdx).toBeGreaterThan(archiveFnIdx);
      expect(handleStopBeforeArchiveIdx).toBeLessThan(archiveApiIdx);

      // 样式红线核验
      expect(/\bfixed\s+inset-0\b/.test(src)).toBe(false);
      expect(/\bslate-[0-9]+\b/.test(src)).toBe(false);
      expect(/\btransition-all\b/.test(src)).toBe(false);
      expect(/\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/.test(src)).toBe(false);
    });
  });
});
