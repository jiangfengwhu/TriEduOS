import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readSSEStream,
  streamContextualAIChat,
  type SSEEventFrame,
} from "../src/client/core/sse";
import {
  createAbortError,
  isAbortError,
  isAbortLikeError,
} from "../src/client/lib/abort";
import { ApiError, streamAgentRunEventsApi } from "../src/client/lib/api";
import { listAssignmentCommentsApi } from "../src/client/lib/class-comments-api";
import { createPaperScanBatchApi } from "../src/client/lib/paper-scan-worksheet-api";
import { isAbortError as textbookIsAbortError } from "../src/client/lib/textbook-chunks-api";

const ROOT = resolve(process.cwd());

function createMockStream(
  chunks: string[],
  onReleaseLock?: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let idx = 0;
  return {
    getReader: () => ({
      read: vi.fn(async () => {
        if (idx < chunks.length) {
          return { value: encoder.encode(chunks[idx++]), done: false };
        }
        return { value: undefined, done: true };
      }),
      releaseLock: vi.fn(() => {
        onReleaseLock?.();
      }),
    }),
  } as unknown as ReadableStream<Uint8Array>;
}

describe("Wave 70E：前端传输层收敛（requestJson / readSSEStream / abort）", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. 共享 readSSEStream 与 api.ts / core/sse.ts 流式分帧一致性", () => {
    it("readSSEStream 正确过滤心跳注释、处理 CRLF 换行、解析 id 字段并冲刷尾部不完整分块", async () => {
      let released = false;
      const stream = createMockStream(
        [
          ": heartbeat keepalive\r\n\r\n",
          "id: evt-1\r\nevent: delta\r\ndata: {\"delta\":\"第一",
          "段\"}\r\n\r\n: ping\r\nid: evt-2\r\nevent: delta\r\ndata: {\"delta\":\"第二段\"}",
        ],
        () => {
          released = true;
        },
      );

      const frames: SSEEventFrame[] = [];
      await readSSEStream(stream, (frame) => frames.push(frame));

      expect(released).toBe(true);
      expect(frames).toEqual([
        { event: "delta", id: "evt-1", data: "{\"delta\":\"第一段\"}" },
        { event: "delta", id: "evt-2", data: "{\"delta\":\"第二段\"}" },
      ]);
    });

    it("streamContextualAIChat 与 streamAgentRunEventsApi 均一致处理心跳注释、CRLF 与尾部分块", async () => {
      // 1) core/sse.ts: streamContextualAIChat
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
        body: createMockStream([
          ": keep-alive\r\n\r\n",
          "id: 1\r\nevent: delta\r\ndata: {\"delta\":\"你好\"}\r\n\r\n",
          "id: 2\r\nevent: delta\r\ndata: {\"delta\":\"世界\"}",
        ]),
      })) as unknown as typeof fetch;

      const chatText = await streamContextualAIChat({
        messages: [{ role: "user", content: "hi" }],
      });
      expect(chatText).toBe("你好世界");

      // 2) lib/api.ts: streamAgentRunEventsApi (via readSseResponseStream -> readSSEStream)
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
        body: createMockStream([
          ": heartbeat\r\n\r\n",
          "event: meta\r\ndata: not-valid-json\r\n\r\n",
          "id: 10\r\nevent: done\r\ndata: {\"runId\":\"run_1\",\"status\":\"completed\",\"lastSeq\":10}",
        ]),
      })) as unknown as typeof fetch;

      let doneSeq = 0;
      const result = await streamAgentRunEventsApi("run_1", 0, {
        onDone: (d) => {
          doneSeq = d.lastSeq;
        },
      });
      expect(doneSeq).toBe(10);
      expect(result.lastSeq).toBe(10);
      expect(result.status).toBe("completed");
    });
  });

  describe("2. 共享 abort.ts 构造与判定及向后兼容重导出", () => {
    it("createAbortError / isAbortError / isAbortLikeError 语义准确且 textbook-chunks-api 兼容重导出", () => {
      const abortErr = createAbortError("cancelled");
      expect(abortErr.name).toBe("AbortError");
      expect(isAbortError(abortErr)).toBe(true);
      expect(textbookIsAbortError(abortErr)).toBe(true);
      expect(isAbortLikeError(abortErr)).toBe(true);

      const messageAborted = new Error("The user aborted a request.");
      expect(isAbortError(messageAborted)).toBe(false);
      expect(isAbortLikeError(messageAborted)).toBe(true);

      const normalErr = new Error("network timeout");
      expect(isAbortError(normalErr)).toBe(false);
      expect(isAbortLikeError(normalErr)).toBe(false);
      expect(isAbortError(null)).toBe(false);

      expect(existsSync(resolve(ROOT, "src/client/lib/useAsyncResource.ts"))).toBe(false);
    });
  });

  describe("3. class-comments-api 与 paper-scan-worksheet-api 统一经由 requestJson", () => {
    it("两模块不再保留独立 fetch 封装，正确抛出 ApiError 并透传超时与凭据", async () => {
      const commentsSrc = readFileSync(
        resolve(ROOT, "src/client/lib/class-comments-api.ts"),
        "utf8",
      );
      const paperScanSrc = readFileSync(
        resolve(ROOT, "src/client/lib/paper-scan-worksheet-api.ts"),
        "utf8",
      );

      expect(commentsSrc).not.toContain("commentRequestJson");
      expect(commentsSrc).not.toContain('const API_BASE = "/api"');
      expect(commentsSrc).toContain("requestJson");

      expect(paperScanSrc).not.toContain("worksheetRequestJson");
      expect(paperScanSrc).not.toContain('const API_BASE = "/api"');
      expect(paperScanSrc).toContain("requestJson");
      expect(paperScanSrc).toContain("DEFAULT_UPLOAD_TIMEOUT_MS");

      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: "FORBIDDEN", message: "无权查看评论" },
          }),
          {
            status: 403,
            headers: {
              "content-type": "application/json",
              "x-request-id": "req-cmt-403",
            },
          },
        ),
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await listAssignmentCommentsApi("asg_1");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).status).toBe(403);
      expect((caught as ApiError).code).toBe("FORBIDDEN");
      expect((caught as ApiError).requestId).toBe("req-cmt-403");

      // Verify createPaperScanBatchApi routes through requestJson with POST + credentials
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            batch: { id: "batch_1", status: "processing" },
            pages: [],
            roster: [],
            summary: { autoMatched: 0, lowConfidence: 0, unmatched: 0, manualAssigned: 0, skipped: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const detail = await createPaperScanBatchApi("asg_1", [
        { fileKey: "k1", filename: "p1.jpg", contentType: "image/jpeg" },
      ]);
      expect(detail.batch.id).toBe("batch_1");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/assignments/asg_1/paper-scans");
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect(init.signal).toBeDefined();
    });
  });
});
