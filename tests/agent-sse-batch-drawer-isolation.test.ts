import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildHydratedStreamingDrafts,
  GlobalAgentProvider,
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentBridge,
} from "../src/client/agent/GlobalAgentProvider";
import { GlobalAgentDrawer } from "../src/client/components/agent/GlobalAgentDrawer";
import {
  buildAgentExternalMessages,
  convertAgentExternalMessage,
  serializeToolArgs,
  type CachedRunExternalMessages,
} from "../src/client/components/agent/useAgentExternalStoreRuntime";
import { I18nProvider } from "../src/client/i18n/context";
import {
  rebuildStreamingDraftFromSteps,
  reconcileStreamingDraft,
} from "../src/client/lib/agent-store";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import {
  ApiError,
  setUnauthorizedHandler,
  streamAIChat,
  streamAgentRunEventsApi,
} from "../src/client/lib/api";
import { createKeyedDeltaBatcher } from "../src/client/lib/rafBatcher";
import type {
  AgentContextPayload,
  AgentRunItem,
  AgentRunStepItem,
  AuthUser,
} from "../src/shared/types";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeRun(overrides: Partial<AgentRunItem> & { id: string }): AgentRunItem {
  return {
    id: overrides.id,
    sessionId: overrides.sessionId ?? "sess-1",
    schoolId: overrides.schoolId ?? "sch-1",
    userId: overrides.userId ?? "u-1",
    role: overrides.role ?? "teacher",
    studentId: overrides.studentId ?? null,
    provider: overrides.provider ?? "mock",
    model: overrides.model ?? "mock-model",
    locale: overrides.locale ?? "zh-CN",
    inputMessage: overrides.inputMessage ?? `Prompt for ${overrides.id}`,
    status: overrides.status ?? "completed",
    finalOutput: overrides.finalOutput ?? "",
    resultCards: overrides.resultCards ?? [],
    errorCode: overrides.errorCode ?? null,
    errorMessage: overrides.errorMessage ?? null,
    lastSeq: overrides.lastSeq ?? 1,
    heartbeatAt: overrides.heartbeatAt ?? "2026-12-25T10:00:01.000Z",
    timeoutAt: overrides.timeoutAt ?? "2026-12-25T10:05:00.000Z",
    startedAt: overrides.startedAt ?? "2026-12-25T10:00:00.100Z",
    createdAt: overrides.createdAt ?? "2026-12-25T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-25T10:00:01.000Z",
    completedAt: overrides.completedAt ?? null,
  };
}

function makeToolStep(
  runId: string,
  seq: number,
  args: Record<string, unknown>,
): AgentRunStepItem {
  return {
    id: `${runId}-step-${seq}`,
    runId,
    seq,
    stepType: "tool_call",
    title: "查询班级错题",
    payload: {
      toolCallId: `tc-${runId}-${seq}`,
      toolName: "query_class_mistakes",
      args,
    },
    createdAt: "2026-12-25T10:00:00.500Z",
  };
}

const sampleAuthUser: AuthUser = {
  id: "stu-1",
  schoolId: "sch-1",
  email: "stu1@example.com",
  displayName: "张同学",
  displayNameEn: "Student Zhang",
  role: "student",
  preferredLocale: "zh-CN",
};

const sampleAiSettings = createDefaultAISettings();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("GlobalAgentProvider SSE rAF delta batching (createKeyedDeltaBatcher)", () => {
  it("coalesces high-frequency multi-run SSE deltas into a single animation frame commit", () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });

    const flushRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(performance.now());
    };

    const commits: Array<Record<string, string>> = [];
    const batcher = createKeyedDeltaBatcher((deltas) => commits.push(deltas));

    // Simulate 50 rapid SSE tokens across two runs within one frame
    for (let i = 0; i < 25; i++) {
      batcher.push("run-1", `a${i}`);
      batcher.push("run-2", `b${i}`);
    }

    expect(rafQueue.size).toBe(1);
    expect(commits).toHaveLength(0);
    expect(batcher.hasPending("run-1")).toBe(true);
    expect(batcher.hasPending("run-2")).toBe(true);

    flushRaf();

    expect(commits).toHaveLength(1);
    expect(commits[0]["run-1"]).toBe(Array.from({ length: 25 }, (_, i) => `a${i}`).join(""));
    expect(commits[0]["run-2"]).toBe(Array.from({ length: 25 }, (_, i) => `b${i}`).join(""));
    expect(batcher.hasPending()).toBe(false);
  });

  it("supports immediate per-run flush on stream done/error and per-run/global cancel without leaks", () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });

    const flushRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(performance.now());
    };

    const commits: Array<Record<string, string>> = [];
    const batcher = createKeyedDeltaBatcher((deltas) => commits.push(deltas));

    batcher.push("run-done", "hello ");
    batcher.push("run-done", "world");
    batcher.push("run-other", "still streaming");

    // Immediate flush for run-done (e.g. onDone / SSE error) commits only run-done
    batcher.flush("run-done");
    expect(commits).toEqual([{ "run-done": "hello world" }]);
    expect(batcher.hasPending("run-done")).toBe(false);
    expect(batcher.hasPending("run-other")).toBe(true);
    expect(rafQueue.size).toBe(1);

    // Cancelling run-other discards its buffer and clears the scheduled rAF
    batcher.cancel("run-other");
    expect(batcher.hasPending()).toBe(false);
    expect(rafQueue.size).toBe(0);

    // Global cancel (unmount / scope switch) drops all buffered deltas & cancels rAF
    batcher.push("run-unmount", "should be discarded");
    expect(rafQueue.size).toBe(1);
    batcher.cancel();
    expect(rafQueue.size).toBe(0);
    flushRaf();
    expect(commits).toHaveLength(1);
  });

  it("falls back to microtask batching in non-browser environments without requestAnimationFrame", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("cancelAnimationFrame", undefined);

    const commits: Array<Record<string, string>> = [];
    const batcher = createKeyedDeltaBatcher((deltas) => commits.push(deltas));

    batcher.push("run-node", "tok1");
    batcher.push("run-node", "tok2");
    batcher.push("run-node", "tok3");
    expect(commits).toHaveLength(0);

    await Promise.resolve();
    expect(commits).toEqual([{ "run-node": "tok1tok2tok3" }]);
  });

  it("wires createKeyedDeltaBatcher into GlobalAgentProvider onDelta, onDone, error, cancel, and cleanup paths", () => {
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain("createKeyedDeltaBatcher");
    expect(providerSrc).toContain("deltaBatcherRef.current?.push(runId, ev.delta)");
    expect(providerSrc).toContain("deltaBatcherRef.current?.flush(runId)");
    expect(providerSrc).toContain("deltaBatcherRef.current?.cancel(runId)");
    expect(providerSrc).toContain("deltaBatcherRef.current?.cancel()");
    // onDelta no longer calls setStreamingDraftByRunId synchronously per token
    const onDeltaStart = providerSrc.indexOf("onDelta: (ev) => {");
    const onStepStart = providerSrc.indexOf("onStep: (step) => {", onDeltaStart);
    expect(onDeltaStart).toBeGreaterThan(-1);
    expect(onStepStart).toBeGreaterThan(onDeltaStart);
    const onDeltaBody = providerSrc.slice(onDeltaStart, onStepStart);
    expect(onDeltaBody).not.toContain("setStreamingDraftByRunId");
  });
});

describe("GlobalAgentDrawer closed-state mount isolation & external runtime caching", () => {
  it("renders nothing when drawer is closed and isolates heavy stream/runtime hooks inside GlobalAgentDrawerContent", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GlobalAgentProvider, {
          authUser: sampleAuthUser,
          role: "student",
          activeTab: "overview",
          aiSettings: sampleAiSettings,
          onChangeTab: () => {},
          children: createElement(GlobalAgentDrawer),
        }),
      ),
    );
    expect(html).toBe("");

    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    const outerStart = drawerSrc.indexOf("export function GlobalAgentDrawer(");
    const innerStart = drawerSrc.indexOf("function GlobalAgentDrawerContent(");
    expect(outerStart).toBeGreaterThan(-1);
    expect(innerStart).toBeGreaterThan(outerStart);

    const outerBody = drawerSrc.slice(outerStart, innerStart);
    expect(outerBody).toContain("useGlobalAgentShell()");
    expect(outerBody).toContain("if (!drawerOpen) return null;");
    expect(outerBody).not.toContain("useGlobalAgentStream()");
    expect(outerBody).not.toContain("useGlobalAgentDraft()");
    expect(outerBody).not.toContain("useAgentExternalStoreRuntime(");

    const innerBody = drawerSrc.slice(innerStart);
    expect(innerBody).toContain("useGlobalAgentStream()");
    expect(innerBody).not.toContain("useAgentExternalStoreRuntime(");
    expect(innerBody).not.toContain("AssistantRuntimeProvider");
  });

  it("reuses unchanged historical run messages and memoizes tool args JSON.stringify across streaming frames", () => {
    const context: AgentContextPayload = {
      role: "teacher",
      activeTab: "classes",
      tabLabel: "班级管理",
      classId: "cls-1",
      className: "初二(1)班",
    };

    const historicalRuns = Array.from({ length: 8 }, (_, idx) =>
      makeRun({
        id: `hist-${idx}`,
        status: "completed",
        finalOutput: `历史回复 ${idx}`,
      }),
    );
    const activeRun = makeRun({
      id: "run-active",
      status: "running",
    });
    const allRuns = [...historicalRuns, activeRun];

    const stepsByRunId: Record<string, AgentRunStepItem[]> = {};
    for (let i = 0; i < historicalRuns.length; i++) {
      stepsByRunId[historicalRuns[i].id] = [
        makeToolStep(historicalRuns[i].id, 1, { classId: `cls-${i}`, days: 14 }),
      ];
    }
    const activeArgs = { classId: "cls-active", metric: "accuracy" };
    stepsByRunId["run-active"] = [makeToolStep("run-active", 1, activeArgs)];

    const cache = new Map<string, CachedRunExternalMessages>();
    const stringifySpy = vi.spyOn(JSON, "stringify");

    // Frame 1: initial build + convert
    const frame1Messages = buildAgentExternalMessages(
      allRuns,
      stepsByRunId,
      { "run-active": "正在生成" },
      context,
      cache,
    );
    const frame1Converted = frame1Messages.map(convertAgentExternalMessage);
    const stringifyCountAfterFrame1 = stringifySpy.mock.calls.length;
    expect(stringifyCountAfterFrame1).toBe(historicalRuns.length + 1);

    // Frames 2..20: only activeRun's streamingDraft changes
    let prevMessages = frame1Messages;
    for (let frame = 2; frame <= 20; frame++) {
      const nextMessages = buildAgentExternalMessages(
        allRuns,
        stepsByRunId,
        { "run-active": `正在生成第 ${frame} 帧` },
        context,
        cache,
      );
      const nextConverted = nextMessages.map(convertAgentExternalMessage);

      // All historical runs keep exact object identity for both external & converted messages
      for (let i = 0; i < historicalRuns.length * 2; i++) {
        expect(nextMessages[i]).toBe(prevMessages[i]);
        expect(nextConverted[i]).toBe(frame1Converted[i]);
      }

      // Active run assistant message updates its text
      const activeAssistant = nextMessages[nextMessages.length - 1];
      expect(activeAssistant.text).toBe(`正在生成第 ${frame} 帧`);
      prevMessages = nextMessages;
    }

    // Zero additional JSON.stringify calls across frames 2..20 because tool args are WeakMap-cached
    expect(stringifySpy.mock.calls.length).toBe(stringifyCountAfterFrame1);

    // serializeToolArgs returns identical string without re-stringifying
    expect(serializeToolArgs(activeArgs)).toBe(JSON.stringify(activeArgs));
    expect(serializeToolArgs(undefined)).toBe("{}");

    // Switching sessions prunes stale cache entries
    buildAgentExternalMessages([activeRun], stepsByRunId, {}, context, cache);
    expect(cache.size).toBe(1);
    expect(cache.has("run-active")).toBe(true);
    expect(cache.has("hist-0")).toBe(false);
  });
});

describe("SocraticTutorPanel fine-grained GlobalAgentBridgeContext isolation", () => {
  it("subscribes SocraticTutorPanel only to GlobalAgentBridgeContext and GlobalAgentActionsContext", () => {
    const tutorSrc = readSource("src/client/components/student/SocraticTutorPanel.tsx");
    expect(tutorSrc).toContain("useOptionalGlobalAgentBridge()");
    expect(tutorSrc).toContain("useOptionalGlobalAgentActions()");
    expect(tutorSrc).not.toMatch(/\buseOptionalGlobalAgent\(\)/);
    expect(tutorSrc).not.toMatch(/\buseGlobalAgent\(\)/);
    expect(tutorSrc).not.toContain("useOptionalGlobalAgentStream");
    expect(tutorSrc).not.toContain("useOptionalGlobalAgentDraft");
  });

  it("memoizes GlobalAgentBridgeContext independently of draftInput and streamingDraftByRunId", () => {
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain("GlobalAgentBridgeContext");
    expect(providerSrc).toContain("export function useOptionalGlobalAgentBridge()");

    const bridgeMemoMatch = providerSrc.match(
      /const bridgeValue = useMemo<GlobalAgentBridgeContextValue>\([\s\S]*?\[([^\]]+)\],\s*\);/,
    );
    expect(bridgeMemoMatch).not.toBeNull();
    const deps = bridgeMemoMatch![1];
    expect(deps).toContain("agentContext");
    expect(deps).toContain("focusedEntityKey");
    expect(deps).toContain("detachedContextKeys");
    expect(deps).toContain("tutorSyncVersion");
    expect(deps).not.toContain("draftInput");
    expect(deps).not.toContain("streamingDraftByRunId");
    expect(deps).not.toContain("runs");
    expect(deps).not.toContain("stepsByRunId");
    expect(deps).not.toContain("drawerOpen");
  });

  it("provides page context and stable tutor sync callback via useOptionalGlobalAgentBridge + useOptionalGlobalAgentActions", () => {
    function BridgeProbe() {
      const bridge = useOptionalGlobalAgentBridge();
      const actions = useOptionalGlobalAgentActions();
      return createElement(
        "div",
        {
          "data-tab": bridge?.agentContext.activeTab ?? "",
          "data-sync": String(bridge?.tutorSyncVersion ?? -1),
          "data-has-notify": String(typeof actions?.notifyTutorSessionsUpdated === "function"),
        },
        bridge?.agentContext.role ?? "none",
      );
    }

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GlobalAgentProvider, {
          authUser: sampleAuthUser,
          role: "student",
          activeTab: "ai-tutor",
          aiSettings: sampleAiSettings,
          onChangeTab: () => {},
          children: createElement(BridgeProbe),
        }),
      ),
    );

    expect(html).toContain('data-tab="ai-tutor"');
    expect(html).toContain('data-sync="0"');
    expect(html).toContain('data-has-notify="true"');
    expect(html).toContain(">student<");
  });
});

describe("Agent streaming draft reconstruction, reconciliation, and hydration", () => {
  function makeDeltaStep(runId: string, seq: number, delta: string): AgentRunStepItem {
    return {
      id: `${runId}-delta-${seq}`,
      runId,
      seq,
      stepType: "assistant_delta",
      title: "流式回复片段",
      payload: { delta, provider: "mock" },
      createdAt: "2026-12-25T10:00:00.500Z",
    };
  }

  it("rebuilds streaming draft from assistant_delta steps sorted by seq and ignores non-delta steps", () => {
    const steps: AgentRunStepItem[] = [
      makeDeltaStep("run-1", 5, "性质与应用。"),
      makeToolStep("run-1", 2, { classId: "cls-1" }),
      makeDeltaStep("run-1", 3, "教学目标："),
      makeDeltaStep("run-1", 4, "掌握二次函数"),
      makeDeltaStep("run-1", 4, "掌握二次函数"), // duplicate seq deduplicated
      {
        id: "run-1-status-6",
        runId: "run-1",
        seq: 6,
        stepType: "status_change",
        title: "状态更新",
        payload: { status: "running" },
        createdAt: "2026-12-25T10:00:01.000Z",
      },
      {
        id: "run-1-empty-7",
        runId: "run-1",
        seq: 7,
        stepType: "assistant_delta",
        title: "空片段",
        payload: { delta: "" },
        createdAt: "2026-12-25T10:00:01.100Z",
      },
    ];

    expect(rebuildStreamingDraftFromSteps(steps)).toBe("教学目标：掌握二次函数性质与应用。");
    expect(rebuildStreamingDraftFromSteps([])).toBe("");
  });

  it("reconciles persisted and live drafts across empty backfill, live-ahead, backpressure, and partial overlap", () => {
    // 1. Empty live draft -> adopt persisted draft (reload / session switch)
    expect(reconcileStreamingDraft("已持久化的前半段", "")).toBe("已持久化的前半段");
    // 2. Empty persisted draft -> keep live draft
    expect(reconcileStreamingDraft("", "尚未落库的实时片段")).toBe("尚未落库的实时片段");
    // 3. Live ahead of persisted -> keep longer live version
    expect(reconcileStreamingDraft("教学目标：掌握", "教学目标：掌握二次函数性质")).toBe(
      "教学目标：掌握二次函数性质",
    );
    // 4. Persisted ahead of live (backpressure sync catch-up) -> keep longer persisted version
    expect(reconcileStreamingDraft("教学目标：掌握二次函数性质", "教学目标：掌握")).toBe(
      "教学目标：掌握二次函数性质",
    );
    // 5. Partial suffix-prefix overlap -> merge unpersisted tail without duplication
    expect(
      reconcileStreamingDraft("教学目标：掌握二次函数", "二次函数的图像与性质"),
    ).toBe("教学目标：掌握二次函数的图像与性质");
    // 6. Live substring already contained in persisted -> avoid duplication
    expect(reconcileStreamingDraft("第一段，第二段，第三段", "第二段")).toBe(
      "第一段，第二段，第三段",
    );
    // 7. Diverged live draft sharing same prefix (dropped middle chunk) -> trust persisted
    expect(reconcileStreamingDraft("第一段第二段", "第一段第三段")).toBe("第一段第二段");
  });

  it("hydrates streaming drafts only for active runs without finalOutput", () => {
    const activeRun = makeRun({ id: "run-active", status: "running", finalOutput: "" });
    const queuedRun = makeRun({ id: "run-queued", status: "queued", finalOutput: "" });
    const completedRun = makeRun({
      id: "run-done",
      status: "completed",
      finalOutput: "最终完整回复",
    });
    const activeWithFinal = makeRun({
      id: "run-final",
      status: "running",
      finalOutput: "已有最终输出",
    });

    const drafts = buildHydratedStreamingDrafts(
      [activeRun, queuedRun, completedRun, activeWithFinal],
      {
        "run-active": [makeDeltaStep("run-active", 1, "已持久化内容")],
        "run-queued": [makeDeltaStep("run-queued", 1, "排队回放内容")],
        "run-done": [makeDeltaStep("run-done", 1, "旧草稿")],
        "run-final": [makeDeltaStep("run-final", 1, "不应回填")],
      },
      {
        "run-active": "内容与实时增量",
      },
    );

    expect(drafts).toEqual({
      "run-active": "已持久化内容与实时增量",
      "run-queued": "排队回放内容",
    });
    expect(drafts["run-done"]).toBeUndefined();
    expect(drafts["run-final"]).toBeUndefined();
  });

  it("wires draft hydration and reconciliation into GlobalAgentProvider paths", () => {
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain("rebuildStreamingDraftFromSteps");
    expect(providerSrc).toContain("reconcileStreamingDraft");
    expect(providerSrc).toContain("buildHydratedStreamingDrafts");
    expect(providerSrc).toContain('step.stepType === "assistant_delta"');
    // ScopeSnapshot preserves streamingDraftByRunId
    expect(providerSrc).toMatch(/interface ScopeSnapshot\s*\{[\s\S]*streamingDraftByRunId:/);
  });
});

describe("streamAgentRunEventsApi SSE CRLF framing and UTF-8 tail decoding", () => {
  it("parses CRLF-delimited frames incrementally and decodes split/trailing multi-byte UTF-8 Chinese characters", async () => {
    const encoder = new TextEncoder();
    const runObj = makeRun({ id: "run-sse-1", status: "running", finalOutput: "" });
    const stepObj: AgentRunStepItem = {
      id: "step-1",
      runId: "run-sse-1",
      seq: 2,
      stepType: "assistant_delta",
      title: "流式回复片段",
      payload: { delta: "中文边界测试" },
      createdAt: "2026-12-25T10:00:01.000Z",
    };

    const frame1 = `event: snapshot\r\ndata: ${JSON.stringify({ run: runObj, lastSeq: 1 })}\r\n\r\n`;
    const frame2 = `event: delta\r\ndata: ${JSON.stringify({ runId: "run-sse-1", delta: "你好，世界！" })}\r\n\r\n`;
    const frame3 = `event: step\r\ndata: ${JSON.stringify(stepObj)}\r\n\r\n`;
    // Trailing frame without trailing \r\n\r\n and ending with multi-byte Chinese characters
    const frame4 = `event: delta\r\ndata: ${JSON.stringify({ runId: "run-sse-1", delta: "末尾汉字完整解码" })}`;

    const fullBytes = encoder.encode(frame1 + frame2 + frame3 + frame4);
    // Split right in the middle of a 3-byte UTF-8 Chinese character in frame2 and across CRLF boundary
    const frame1Len = encoder.encode(frame1).length;
    const chineseIdx = fullBytes.indexOf(encoder.encode("世")[0], frame1Len);
    expect(chineseIdx).toBeGreaterThan(frame1Len);

    const chunks = [
      fullBytes.slice(0, frame1Len - 1), // splits \r\n\r | \n
      fullBytes.slice(frame1Len - 1, chineseIdx + 1), // splits 3-byte UTF-8 '世' after 1st byte
      fullBytes.slice(chineseIdx + 1, fullBytes.length - 2), // splits last 2 bytes of final frame
      fullBytes.slice(fullBytes.length - 2),
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      }),
    );

    const events: string[] = [];
    const deltas: string[] = [];
    const steps: AgentRunStepItem[] = [];

    const result = await streamAgentRunEventsApi("run-sse-1", 0, {
      onSnapshot: () => events.push("snapshot"),
      onDelta: (ev) => {
        events.push(`delta:${ev.delta}`);
        deltas.push(ev.delta);
      },
      onStep: (st) => {
        events.push(`step:${st.seq}`);
        steps.push(st);
      },
    });

    expect(events).toEqual([
      "snapshot",
      "delta:你好，世界！",
      "step:2",
      "delta:末尾汉字完整解码",
    ]);
    expect(deltas).toEqual(["你好，世界！", "末尾汉字完整解码"]);
    expect(steps).toHaveLength(1);
    expect(steps[0].payload?.delta).toBe("中文边界测试");
    expect(result.lastSeq).toBe(2);
  });
});

describe("streamSSEPost (streamAIChat) CRLF framing, UTF-8 tail decoding, and error pipeline", () => {
  afterEach(() => {
    setUnauthorizedHandler(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("parses CRLF frames and flushes trailing multi-byte UTF-8 Chinese characters cleanly", async () => {
    const encoder = new TextEncoder();
    const frame1 = `event: delta\r\ndata: ${JSON.stringify({ delta: "你好，世界！" })}\r\n\r\n`;
    const frame2 = `event: delta\r\ndata: ${JSON.stringify({ delta: "分段流式输出" })}\r\n\r\n`;
    // Trailing done frame without trailing \r\n\r\n ending with multi-byte Chinese characters
    const frame3 = `event: done\r\ndata: ${JSON.stringify({
      reply: "你好，世界！分段流式输出末尾汉字完整解码",
      provider: "openai",
      model: "gpt-4o-mini",
    })}`;

    const fullBytes = encoder.encode(frame1 + frame2 + frame3);
    const frame1Len = encoder.encode(frame1).length;
    const chineseIdx = fullBytes.indexOf(encoder.encode("世")[0]);
    expect(chineseIdx).toBeGreaterThan(0);

    const chunks = [
      fullBytes.slice(0, chineseIdx + 1), // splits 3-byte UTF-8 '世' after 1st byte
      fullBytes.slice(chineseIdx + 1, frame1Len - 1), // splits \r\n\r | \n
      fullBytes.slice(frame1Len - 1, fullBytes.length - 2), // splits last 2 bytes of trailing frame
      fullBytes.slice(fullBytes.length - 2),
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      }),
    );

    const deltas: string[] = [];
    const res = await streamAIChat(
      {
        messages: [{ role: "user", content: "测试流式输出" }],
      },
      {
        onDelta: (delta) => deltas.push(delta),
      },
    );

    expect(deltas).toEqual(["你好，世界！", "分段流式输出"]);
    expect(res.reply).toBe("你好，世界！分段流式输出末尾汉字完整解码");
  });

  it("throws ApiError with requestId and invokes unauthorizedHandler on 401 in streamSSEPost", async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({ error: { code: "UNAUTHORIZED", message: "请重新登录" } }),
          {
            status: 401,
            headers: {
              "Content-Type": "application/json",
              "X-Request-ID": "req-sse-401",
            },
          },
        );
      }),
    );

    await expect(
      streamAIChat({
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 401 &&
        err.code === "UNAUTHORIZED" &&
        err.message === "请重新登录" &&
        err.requestId === "req-sse-401"
      );
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
