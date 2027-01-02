import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRunSteeredEvent } from "../src/shared/types";
import {
  clearAgentSessionQueueApi,
  createAgentRunApi,
  deleteAgentSessionQueueItemApi,
  enqueueAgentSessionMessageApi,
  listAgentSessionQueueApi,
  steerAgentRunApi,
  streamAgentRunEventsApi,
  updateAgentSessionQueueItemApi,
} from "../src/client/lib/api";

const ROOT = resolve(__dirname, "..");

function createMockStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
        return;
      }
      controller.close();
    },
  });
}

describe("Agent 运行中纠偏注入与会话级追问队列前端契约测试", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. SSE run.steered 事件解析", () => {
    it("streamAgentRunEventsApi 正确解析 run.steered 事件并回调 onRunSteered", async () => {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
        body: createMockStream([
          'id: ephemeral:5\nevent: run.steered\ndata: {"seq":5,"runId":"agrun_1","eventType":"run.steered","runSteered":{"steerId":"agst_1","runId":"agrun_1","message":"按薄弱知识点分组并排除请假学生","step":2,"injectedAt":"2027-01-01T10:00:00Z"}}\n\n',
          'id: 6\nevent: done\ndata: {"runId":"agrun_1","status":"completed","lastSeq":6}\n\n',
        ]),
      })) as unknown as typeof fetch;

      const steeredEvents: AgentRunSteeredEvent[] = [];
      const result = await streamAgentRunEventsApi("agrun_1", 0, {
        onRunSteered: ({ runSteered, seq, eventId }) => {
          expect(seq).toBe(5);
          expect(eventId).toBe("ephemeral:5");
          steeredEvents.push(runSteered);
        },
      });

      expect(steeredEvents).toHaveLength(1);
      expect(steeredEvents[0]).toMatchObject({
        steerId: "agst_1",
        runId: "agrun_1",
        message: "按薄弱知识点分组并排除请假学生",
        step: 2,
      });
      expect(result.status).toBe("completed");
      expect(result.lastSeq).toBe(6);
    });
  });

  describe("2. Steer 与 Session Queue REST API 契约", () => {
    it("steerAgentRunApi 支持 buffered 与 terminal 响应", async () => {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method, body: String(init?.body ?? "") });
        const isTerminal = String(url).includes("agrun_done");
        return {
          ok: true,
          status: isTerminal ? 200 : 202,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () =>
            isTerminal
              ? { runId: "agrun_done", status: "terminal", runStatus: "completed" }
              : {
                  runId: "agrun_live",
                  steerId: "agst_live",
                  status: "buffered",
                  runStatus: "running",
                  message: "排除请假学生",
                  bufferedCount: 1,
                },
        } as unknown as Response;
      }) as typeof fetch;

      const buffered = await steerAgentRunApi("agrun_live", { message: "排除请假学生" });
      expect(buffered.status).toBe("buffered");
      expect(buffered.steerId).toBe("agst_live");

      const terminal = await steerAgentRunApi("agrun_done", { message: "补一句" });
      expect(terminal.status).toBe("terminal");
      expect(terminal.runStatus).toBe("completed");

      expect(calls[0].url).toContain("/agent/runs/agrun_live/steer");
      expect(calls[0].method).toBe("POST");
    });

    it("会话队列增删改查清空 API 发送正确路径与方法", async () => {
      const calls: Array<{ url: string; method?: string }> = [];
      globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method ?? "GET" });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({
            sessionId: "ags_1",
            maxSize: 5,
            items: [{ id: "agq_1", sessionId: "ags_1", message: "下一题", createdAt: "", updatedAt: "" }],
            item: { id: "agq_1", sessionId: "ags_1", message: "下一题", createdAt: "", updatedAt: "" },
          }),
        } as unknown as Response;
      }) as typeof fetch;

      await enqueueAgentSessionMessageApi("ags_1", { message: "下一题" });
      await listAgentSessionQueueApi("ags_1");
      await updateAgentSessionQueueItemApi("ags_1", "agq_1", { message: "下一题（改）" });
      await deleteAgentSessionQueueItemApi("ags_1", "agq_1");
      await clearAgentSessionQueueApi("ags_1");

      expect(calls.map((c) => `${c.method} ${c.url.replace(/^.*\/api/, "")}`)).toEqual([
        "POST /agent/sessions/ags_1/queue",
        "GET /agent/sessions/ags_1/queue",
        "PATCH /agent/sessions/ags_1/queue/agq_1",
        "DELETE /agent/sessions/ags_1/queue/agq_1",
        "DELETE /agent/sessions/ags_1/queue",
      ]);
    });
  });

  describe("3. GlobalPersonalAssistant 流式输入解锁、双模式操作条与队列管理", () => {
    const gpaSrc = readFileSync(
      resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
      "utf-8",
    );
    const traceSrc = readFileSync(
      resolve(ROOT, "src/client/features/agent/AgentExecutionTrace.tsx"),
      "utf-8",
    );

    it("流式运行期间解除传图、拍照与语音按钮禁用，同时保留 isExamLocked 与 !speech.isSupported 校验", () => {
      const uploadBlock = gpaSrc.slice(
        gpaSrc.indexOf('data-testid="assistant-upload-image-btn"') - 450,
        gpaSrc.indexOf('data-testid="assistant-upload-image-btn"') + 80,
      );
      expect(uploadBlock).toContain("disabled={isExamLocked}");
      expect(uploadBlock).not.toContain('status === "streaming"');

      const cameraBlock = gpaSrc.slice(
        gpaSrc.indexOf('data-testid="assistant-camera-image-btn"') - 220,
        gpaSrc.indexOf('data-testid="assistant-camera-image-btn"') + 80,
      );
      expect(cameraBlock).toContain("disabled={isExamLocked}");
      expect(cameraBlock).not.toContain('status === "streaming"');

      const voiceBlock = gpaSrc.slice(
        gpaSrc.indexOf('data-testid="assistant-voice-input-btn"') - 1200,
        gpaSrc.indexOf('data-testid="assistant-voice-input-btn"') + 100,
      );
      expect(voiceBlock).toContain("disabled={isExamLocked || !speech.isSupported}");
      expect(voiceBlock).not.toContain('status === "streaming"');

      // useSpeechRecognition hook must also stay enabled during streaming
      expect(gpaSrc).toContain("useSpeechRecognition({\n      locale,\n      disabled: isExamLocked,");
    });

    it("handleSend 移除流式期间无条件中断行为，并在流式输入区提供补充纠偏、加入队列与显式停止生成按钮", () => {
      const handleSendStart = gpaSrc.indexOf("const handleSend = useCallback(");
      const handleSendHead = gpaSrc.slice(handleSendStart, handleSendStart + 1800);
      expect(handleSendHead).toContain('if (statusRef.current === "streaming" && !forceInterrupt');
      expect(handleSendHead).toContain("await handleEnqueueFollowUp(");
      expect(handleSendHead).toContain("if (forceInterrupt) {");

      expect(gpaSrc).toContain('data-testid="assistant-streaming-actions"');
      expect(gpaSrc).toContain('data-testid="assistant-steer-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-enqueue-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-stop-streaming-btn"');
      expect(gpaSrc).toContain("补充纠偏");
      expect(gpaSrc).toContain("加入队列");
      expect(gpaSrc).toContain("停止生成");
    });

    it("待发追问队列条支持编辑、移除、清空、隐藏滚动条，且完成后自动衔接 drainNextQueuedFollowUp", () => {
      expect(gpaSrc).toContain('data-testid="assistant-queue-bar"');
      expect(gpaSrc).toContain('data-testid="assistant-queue-item"');
      expect(gpaSrc).toContain('data-testid="assistant-queue-edit-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-queue-remove-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-queue-clear-btn"');
      expect(gpaSrc).toContain("[scrollbar-width:none] [&::-webkit-scrollbar]:hidden");
      expect(gpaSrc).toContain("drainNextQueuedFollowUp(sendSessionGeneration)");
      expect(gpaSrc).toContain("onRunSteered:");
    });

    it("AgentExecutionTrace 支持即时回显 run.steered 纠偏轨迹节点", () => {
      expect(traceSrc).toContain('step.payload?.kind === "run.steered"');
      expect(traceSrc).toContain("已注入中途纠偏");
      expect(traceSrc).toContain('data-testid={isSteerStep ? "agent-trace-steer-step" : undefined}');
    });

    it("createAgentRunApi 透传 AbortSignal 以防会话切换后产生幽灵任务", async () => {
      const controller = new AbortController();
      let abortedDuringFetch = false;
      globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const sig = init?.signal;
        expect(sig).toBeDefined();
        expect(sig?.aborted).toBe(false);
        controller.abort();
        abortedDuringFetch = sig?.aborted === true;
        return {
          ok: true,
          status: 202,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({
            session: { id: "ags_1", title: "新会话" },
            run: { id: "agrun_1", sessionId: "ags_1", status: "running" },
            lastSeq: 0,
          }),
        } as unknown as Response;
      }) as typeof fetch;

      await createAgentRunApi({ message: "你好", sessionId: "ags_1" }, controller.signal);
      expect(abortedDuringFetch).toBe(true);
    });

    it("resumeRunEventStream 补齐 onRunSteered 回调、steerId 去重集合、代际校验与流结束队列认领", () => {
      const resumeStart = gpaSrc.indexOf("const resumeRunEventStream = useCallback(");
      const resumeEnd = gpaSrc.indexOf("const loadSessionById = useCallback(");
      const resumeBlock = gpaSrc.slice(resumeStart, resumeEnd);

      expect(resumeBlock).toContain("const resumeSessionGeneration = sessionGenerationRef.current;");
      expect(resumeBlock).toContain("onRunSteered: ({ runSteered }) =>");
      expect(resumeBlock).toContain("upsertSteeredTraceStep(resumeAssistantId, runId, runSteered)");
      expect(resumeBlock).toContain("seenSteerIdsRef.current.add(");
      expect(resumeBlock).toContain("if (sessionGenerationRef.current !== resumeSessionGeneration) return;");
      expect(resumeBlock).toContain("void drainNextQueuedFollowUp(resumeSessionGeneration);");
    });

    it("loadSessionById 切换会话时立即清空本地队列并按代际拉取目标会话队列，handleSend 与 drainNextQueuedFollowUp 遵循服务端单一权威", () => {
      const loadStart = gpaSrc.indexOf("const loadSessionById = useCallback(");
      const loadBlock = gpaSrc.slice(loadStart, loadStart + 6500);
      expect(loadBlock).toContain("setQueuedFollowUps([]);");
      expect(loadBlock).toContain("queuedFollowUpsRef.current = [];");
      expect(loadBlock).toContain("seenSteerIdsRef.current.clear();");
      expect(loadBlock).toContain("listAgentSessionQueueApi(detail.session.id, loadController.signal)");
      expect(loadBlock).toContain("syncLocalQueueFromServer(queueState.items ?? []);");

      const drainStart = gpaSrc.indexOf("const drainNextQueuedFollowUp = useCallback(");
      const drainEnd = gpaSrc.indexOf("const handleSend = useCallback(");
      const drainBlock = gpaSrc.slice(drainStart, drainEnd);
      expect(drainBlock).toContain("listAgentSessionQueueApi(currentSessionId)");
      expect(drainBlock).toContain("queueState.lastDispatchError");
      expect(drainBlock).toContain("attachRun: dispatchedRun");
      // 持久化模式下不再删除并并发发起前端 createAgentRunApi
      expect(drainBlock).not.toContain("deleteAgentSessionQueueItemApi(");

      const handleSendStart = gpaSrc.indexOf("const handleSend = useCallback(");
      const handleSendBlock = gpaSrc.slice(handleSendStart, handleSendStart + 9500);
      expect(handleSendBlock).toContain("controller.signal,");
      expect(handleSendBlock).toContain("sessionGenerationRef.current !== sendSessionGeneration");
    });
  });
});
