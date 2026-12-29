import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentCardPreviewEvent,
  AgentCitationItem,
  AgentResultCard,
  AgentRunStepItem,
} from "../src/shared/types";
import {
  readSseResponseStream,
  streamAgentRunEventsApi,
} from "../src/client/lib/api";
import { extractCitationsFromSteps } from "../src/client/features/agent/agentCitations";
import {
  mergeAgentCitations,
  mergeCardPreviewIntoResultCards,
  reconcilePersistedResultCards,
} from "../src/client/features/agent/agentStreamMerge";

const ROOT = resolve(__dirname, "..");

function createMockStream(chunks: string[], errorAfterChunks?: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
        return;
      }
      if (errorAfterChunks) {
        controller.error(errorAfterChunks);
        return;
      }
      controller.close();
    },
  });
}

describe("Agent SSE 渐进式卡片、引用事件契约与断点续传", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. readSseResponseStream 透传 frame.id", () => {
    it("正确透传 ephemeral:<seq> 与数值型 step id", async () => {
      const received: Array<{ event: string; id?: string; parsed: Record<string, unknown> }> = [];
      const stream = createMockStream([
        'id: ephemeral:1\nevent: delta\ndata: {"seq":1,"runId":"run_1","delta":"你"}\n\n',
        'id: ephemeral:2\nevent: card_preview\ndata: {"seq":2,"runId":"run_1","cardPreview":{"previewId":"p1","title":"加载中","status":"loading"}}\n\n',
        'id: 3\nevent: step\ndata: {"id":"s3","seq":3,"stepType":"tool_result"}\n\n',
      ]);

      await readSseResponseStream(stream, (eventName, parsed, eventId) => {
        received.push({ event: eventName, id: eventId, parsed });
      });

      expect(received).toHaveLength(3);
      expect(received[0]).toMatchObject({ event: "delta", id: "ephemeral:1" });
      expect(received[1]).toMatchObject({ event: "card_preview", id: "ephemeral:2" });
      expect(received[2]).toMatchObject({ event: "step", id: "3" });
    });
  });

  describe("2. streamAgentRunEventsApi 携带 Last-Event-ID、消费增量事件与指数退避重连", () => {
    it("发送初始 Last-Event-ID 并分发 card_preview 与 citation_delta 回调", async () => {
      const capturedHeaders: Array<Record<string, string>> = [];
      globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedHeaders.push((init?.headers as Record<string, string>) ?? {});
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
          body: createMockStream([
            'id: ephemeral:11\nevent: citation_delta\ndata: {"seq":11,"runId":"run_2","toolCallId":"tc_1","toolName":"get_grades","citations":[{"citationId":"cit_1","entityType":"gradebook","entityId":"gb_1","label":"高一(2)班成绩单"}]}\n\n',
            'id: ephemeral:12\nevent: card_preview\ndata: {"seq":12,"runId":"run_2","toolCallId":"tc_1","toolName":"get_grades","cardPreview":{"previewId":"preview_tc_1","title":"成绩分析预览","summary":"正在汇总均分","status":"streaming","progress":60}}\n\n',
            'id: 4\nevent: done\ndata: {"runId":"run_2","status":"completed","lastSeq":4}\n\n',
          ]),
        } as unknown as Response;
      }) as typeof fetch;

      const previews: AgentCardPreviewEvent[] = [];
      const citationBatches: AgentCitationItem[][] = [];
      const result = await streamAgentRunEventsApi("run_2", 2, {
        lastEventId: "ephemeral:10",
        onCardPreview: ({ cardPreview, eventId, seq }) => {
          expect(eventId).toBe("ephemeral:12");
          expect(seq).toBe(12);
          previews.push(cardPreview);
        },
        onCitationDelta: ({ citations, eventId, seq }) => {
          expect(eventId).toBe("ephemeral:11");
          expect(seq).toBe(11);
          citationBatches.push(citations);
        },
      });

      expect(capturedHeaders).toHaveLength(1);
      expect(capturedHeaders[0]["Last-Event-ID"]).toBe("ephemeral:10");
      expect(previews).toHaveLength(1);
      expect(previews[0].previewId).toBe("preview_tc_1");
      expect(citationBatches).toHaveLength(1);
      expect(citationBatches[0][0].citationId).toBe("cit_1");
      expect(result.status).toBe("completed");
      expect(result.lastSeq).toBe(4);
      expect(result.lastEventId).toBe("4");
    });

    it("弱网中断后按指数退避携带最新 ephemeral:<seq> 自动重连并在 done 后停止", async () => {
      const requests: Array<{ url: string; lastEventId?: string }> = [];
      let callCount = 0;

      globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        callCount += 1;
        const headers = (init?.headers as Record<string, string>) ?? {};
        requests.push({
          url: String(url),
          lastEventId: headers["Last-Event-ID"],
        });

        if (callCount === 1) {
          // First connection emits snapshot + delta(ephemeral:1), then drops mid-stream
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
            body: createMockStream(
              [
                'event: snapshot\ndata: {"run":{"id":"run_reconnect","status":"running","lastSeq":1},"pendingActions":[],"lastSeq":1}\n\n',
                'id: ephemeral:1\nevent: delta\ndata: {"seq":1,"runId":"run_reconnect","delta":"第一段"}\n\n',
              ],
              new TypeError("network reset"),
            ),
          } as unknown as Response;
        }

        if (callCount === 2) {
          // Second connection fails transiently at fetch level
          throw new TypeError("Failed to fetch");
        }

        // Third connection resumes from ephemeral:1 and finishes with done
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
          body: createMockStream([
            'id: ephemeral:2\nevent: delta\ndata: {"seq":2,"runId":"run_reconnect","delta":"第二段"}\n\n',
            'id: 2\nevent: done\ndata: {"runId":"run_reconnect","status":"completed","lastSeq":2}\n\n',
          ]),
        } as unknown as Response;
      }) as typeof fetch;

      const deltas: string[] = [];
      const result = await streamAgentRunEventsApi("run_reconnect", 0, {
        maxReconnectAttempts: 3,
        reconnectBaseDelayMs: 5,
        reconnectMaxDelayMs: 20,
        onDelta: ({ delta }) => deltas.push(delta),
      });

      expect(callCount).toBe(3);
      expect(requests[0].lastEventId).toBeUndefined();
      expect(requests[1].lastEventId).toBe("ephemeral:1");
      expect(requests[1].url).toContain("afterSeq=1");
      expect(requests[2].lastEventId).toBe("ephemeral:1");
      expect(deltas).toEqual(["第一段", "第二段"]);
      expect(result.status).toBe("completed");
      expect(result.lastSeq).toBe(2);
    });

    it("达到重连上限后停止重连而不陷入死循环", async () => {
      let callCount = 0;
      globalThis.fetch = vi.fn(async () => {
        callCount += 1;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
          body: createMockStream([
            'event: snapshot\ndata: {"run":{"id":"run_eof","status":"running","lastSeq":1},"pendingActions":[],"lastSeq":1}\n\n',
          ]),
        } as unknown as Response;
      }) as typeof fetch;

      const result = await streamAgentRunEventsApi("run_eof", 0, {
        maxReconnectAttempts: 2,
        reconnectBaseDelayMs: 1,
        reconnectMaxDelayMs: 5,
      });

      expect(callCount).toBe(3); // initial + 2 reconnect attempts
      expect(result.status).toBe("running");
    });

    it("用户主动 Abort 时立即中止且不触发重连", async () => {
      const controller = new AbortController();
      let callCount = 0;

      globalThis.fetch = vi.fn(async () => {
        callCount += 1;
        controller.abort();
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }) as typeof fetch;

      await expect(
        streamAgentRunEventsApi("run_abort", 0, {
          signal: controller.signal,
          maxReconnectAttempts: 3,
          reconnectBaseDelayMs: 1,
        }),
      ).rejects.toThrow("Aborted");

      expect(callCount).toBe(1);
    });
  });

  describe("3. card_preview 幂等合并、持久化卡片平滑替换与引用去重", () => {
    it("按 previewId 原地更新渐进式卡片并在持久化结果到达时平滑替换预览态", () => {
      const loadingPreview: AgentCardPreviewEvent = {
        previewId: "preview_tc_1",
        toolCallId: "tc_1",
        toolName: "get_grade_analytics",
        cardType: "grade_analytics",
        title: "成绩分布预览",
        summary: "正在读取成绩...",
        status: "loading",
        progress: 20,
      };
      const streamingPreview: AgentCardPreviewEvent = {
        previewId: "preview_tc_1",
        toolCallId: "tc_1",
        toolName: "get_grade_analytics",
        title: "成绩分布预览",
        summary: "已完成 80% 班级统计",
        status: "streaming",
        progress: 80,
        metrics: [{ label: "平均分", value: 86.5 }],
      };
      const secondPreview: AgentCardPreviewEvent = {
        previewId: "preview_tc_2",
        toolCallId: "tc_2",
        title: "错题统计预览",
        summary: "正在检索高频错题...",
        status: "streaming",
      };

      let cards: AgentResultCard[] = [];
      cards = mergeCardPreviewIntoResultCards(cards, loadingPreview);
      expect(cards).toHaveLength(1);
      expect(cards[0].isPreview).toBe(true);
      expect(cards[0].previewProgress).toBe(20);

      // Idempotent in-place update for same previewId
      cards = mergeCardPreviewIntoResultCards(cards, streamingPreview);
      expect(cards).toHaveLength(1);
      expect(cards[0].summary).toBe("已完成 80% 班级统计");
      expect(cards[0].metrics).toEqual([{ label: "平均分", value: 86.5 }]);

      // Second independent tool preview appends cleanly
      cards = mergeCardPreviewIntoResultCards(cards, secondPreview);
      expect(cards).toHaveLength(2);

      // Mid-run sync persists card for tc_1 while tc_2 is still streaming
      const persistedCard1: AgentResultCard = {
        cardId: "card_persisted_1",
        toolCallId: "tc_1",
        title: "高一(2)班期中成绩分析",
        summary: "全班 42 人，平均分 86.5",
        status: "ok",
      };
      const midRunReconciled = reconcilePersistedResultCards(cards, [persistedCard1], "running");
      expect(midRunReconciled).toHaveLength(2);
      expect(midRunReconciled[0].cardId).toBe("card_persisted_1");
      expect(midRunReconciled[1].previewId).toBe("preview_tc_2");

      // Terminal sync replaces all previews with authoritative persisted cards
      const persistedCard2: AgentResultCard = {
        cardId: "card_persisted_2",
        toolCallId: "tc_2",
        title: "高频错题汇总",
        summary: "共 5 道高频错题",
        status: "ok",
      };
      const finalCards = reconcilePersistedResultCards(
        midRunReconciled,
        [persistedCard1, persistedCard2],
        "completed",
      );
      expect(finalCards).toHaveLength(2);
      expect(finalCards.every((c) => !c.isPreview)).toBe(true);
      expect(finalCards.map((c) => c.cardId)).toEqual(["card_persisted_1", "card_persisted_2"]);
    });

    it("按 citationId 与 entityType::entityId 幂等去重合并来源引用（含步骤级引用提取）", () => {
      const citA: AgentCitationItem = {
        citationId: "cit_1",
        entityType: "assignment",
        entityId: "asg_1",
        label: "三角函数作业",
      };
      const citADupByEntity: AgentCitationItem = {
        citationId: "cit_1_alias",
        entityType: "assignment",
        entityId: "asg_1",
        label: "三角函数作业",
      };
      const step: AgentRunStepItem = {
        id: "step_2",
        runId: "run_1",
        seq: 2,
        stepType: "tool_result",
        title: "作业查询完成",
        payload: {
          citations: [
            citADupByEntity,
            {
              citationId: "cit_2",
              entityType: "student",
              entityId: "stu_9",
              label: "林同学",
            },
          ],
        },
        createdAt: "2026-12-29T00:00:00Z",
      };

      const extracted = extractCitationsFromSteps([step]);
      expect(extracted).toHaveLength(2);

      const merged = mergeAgentCitations([citA], extracted);
      expect(merged).toHaveLength(2);
      expect(merged.map((c) => c.entityId)).toEqual(["asg_1", "stu_9"]);
    });
  });

  describe("4. GlobalPersonalAssistant 主流程与 resumeRunEventStream 契约对齐", () => {
    it("主流程与 resumeRunEventStream 均消费 onCardPreview、onCitationDelta 且恢复流补齐 extractCitationsFromSteps", () => {
      const src = readFileSync(
        resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
        "utf8",
      );

      const onCardPreviewMatches = src.match(/onCardPreview:\s*\(\{/g) ?? [];
      const onCitationDeltaMatches = src.match(/onCitationDelta:\s*\(\{/g) ?? [];
      const extractStepCitationsMatches = src.match(/extractCitationsFromSteps\(\[step\]\)/g) ?? [];

      expect(onCardPreviewMatches.length).toBeGreaterThanOrEqual(2);
      expect(onCitationDeltaMatches.length).toBeGreaterThanOrEqual(2);
      expect(extractStepCitationsMatches.length).toBeGreaterThanOrEqual(2);
      expect(src).toContain("mergeCardPreviewIntoResultCards");
      expect(src).toContain("reconcilePersistedResultCards");
      expect(src).toContain("mergeAgentCitations");
    });
  });
});
