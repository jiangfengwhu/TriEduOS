import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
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
    expect(innerBody).toContain("useAgentExternalStoreRuntime(");
    expect(innerBody).toContain("AssistantRuntimeProvider");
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
    expect(providerSrc).toContain("export function useGlobalAgentBridge()");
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
