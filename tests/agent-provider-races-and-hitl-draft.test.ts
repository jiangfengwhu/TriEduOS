import React, { type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { mergePendingActions } from "../src/client/lib/agent-store";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import type {
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  AgentSessionItem,
  AuthUser,
  NotificationItem,
} from "../src/shared/types";

vi.mock("../src/client/i18n/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/i18n/context")>();
  return {
    ...actual,
    useI18n: () => ({
      locale: "zh-CN" as const,
      setLocale: () => {},
      toggleLocale: () => {},
      t: zhCN,
    }),
  };
});

const apiMocks = vi.hoisted(() => ({
  listAgentSessionsApi: vi.fn(),
  listAgentPendingActionsApi: vi.fn(),
  listAgentRunsApi: vi.fn(),
  fetchAgentSessionDetailApi: vi.fn(),
  fetchAgentRunDetailApi: vi.fn(),
  fetchAgentPendingActionApi: vi.fn(),
  streamAgentRunEventsApi: vi.fn(),
}));

vi.mock("../src/client/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/lib/api")>();
  return {
    ...actual,
    listAgentSessionsApi: apiMocks.listAgentSessionsApi,
    listAgentPendingActionsApi: apiMocks.listAgentPendingActionsApi,
    listAgentRunsApi: apiMocks.listAgentRunsApi,
    fetchAgentSessionDetailApi: apiMocks.fetchAgentSessionDetailApi,
    fetchAgentRunDetailApi: apiMocks.fetchAgentRunDetailApi,
    fetchAgentPendingActionApi: apiMocks.fetchAgentPendingActionApi,
    streamAgentRunEventsApi: apiMocks.streamAgentRunEventsApi,
  };
});

import {
  GlobalAgentProvider,
  type GlobalAgentActionsContextValue,
  type GlobalAgentShellContextValue,
  type GlobalAgentStreamContextValue,
} from "../src/client/agent/GlobalAgentProvider";
import { AgentHitlActionCard } from "../src/client/components/agent/AgentHitlActionCard";

type ReactInternals = { H: unknown };

function getReactInternals(): ReactInternals {
  return (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: ReactInternals;
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
}

function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

/**
 * Lightweight deterministic React 19 component harness for Vitest `node` environment.
 * Executes real component functions with React's `useState`, `useRef`, `useMemo`,
 * `useCallback`, `useEffect`, and `useContext` semantics, flushing effects and state updates.
 */
function createComponentHarness<Props>(
  Component: (props: Props) => ReactElement | null,
  initialProps: Props,
  contextValues: Map<unknown, unknown> = new Map(),
) {
  const slots: unknown[] = [];
  const cleanups = new Map<number, (() => void) | void>();
  let pendingEffects: Array<{
    index: number;
    effect: () => void | (() => void);
  }> = [];
  let cursor = 0;
  let currentProps = initialProps;
  let lastElement: ReactElement | null = null;
  let dirty = false;
  let rendering = false;
  let unmounted = false;

  const scheduleRender = () => {
    if (unmounted) return;
    if (rendering) {
      dirty = true;
      return;
    }
    renderCycle();
  };

  const dispatcher = {
    useState<T>(initialState: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const idx = cursor++;
      if (slots.length <= idx) {
        const value =
          typeof initialState === "function" ? (initialState as () => T)() : initialState;
        const setter = (next: T | ((prev: T) => T)) => {
          const prev = slots[idx] as { value: T; setter: typeof setter };
          const resolved =
            typeof next === "function" ? (next as (p: T) => T)(prev.value) : next;
          if (!Object.is(prev.value, resolved)) {
            prev.value = resolved;
            scheduleRender();
          }
        };
        slots.push({ value, setter });
      }
      const slot = slots[idx] as { value: T; setter: (next: T | ((prev: T) => T)) => void };
      return [slot.value, slot.setter];
    },
    useRef<T>(initialValue: T): { current: T } {
      const idx = cursor++;
      if (slots.length <= idx) {
        slots.push({ current: initialValue });
      }
      return slots[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      const idx = cursor++;
      const prev = slots[idx] as { value: T; deps?: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory();
        slots[idx] = { value, deps };
        return value;
      }
      return prev.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]): T {
      const idx = cursor++;
      const prev = slots[idx] as { fn: T; deps: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { fn, deps };
        return fn;
      }
      return prev.fn;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      const prev = slots[idx] as { deps?: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { deps };
        pendingEffects.push({ index: idx, effect });
      }
    },
    useContext<T>(ctx: React.Context<T>): T {
      if (contextValues.has(ctx)) {
        return contextValues.get(ctx) as T;
      }
      return (ctx as unknown as { _currentValue: T })._currentValue;
    },
  };

  function renderCycle() {
    if (unmounted) return;
    let guard = 0;
    do {
      dirty = false;
      rendering = true;
      cursor = 0;
      const internals = getReactInternals();
      const prevH = internals.H;
      internals.H = dispatcher;
      try {
        lastElement = Component(currentProps);
      } finally {
        internals.H = prevH;
        rendering = false;
      }
      const effectsToRun = pendingEffects;
      pendingEffects = [];
      for (const item of effectsToRun) {
        const prevCleanup = cleanups.get(item.index);
        if (typeof prevCleanup === "function") {
          prevCleanup();
        }
        cleanups.set(item.index, item.effect());
      }
      guard += 1;
      if (guard > 30) {
        throw new Error("Infinite render loop detected in test harness");
      }
    } while (dirty && !unmounted);
  }

  renderCycle();

  return {
    get element() {
      return lastElement;
    },
    rerender(nextProps: Props) {
      currentProps = nextProps;
      renderCycle();
    },
    unmount() {
      unmounted = true;
      for (const cleanup of cleanups.values()) {
        if (typeof cleanup === "function") {
          cleanup();
        }
      }
      cleanups.clear();
    },
  };
}

function extractProviderContexts(rootEl: ReactElement | null): {
  actions: GlobalAgentActionsContextValue;
  shell: GlobalAgentShellContextValue;
  stream: GlobalAgentStreamContextValue;
} {
  // GlobalAgentProvider nests: Actions -> Shell -> Bridge -> Stream -> Draft
  const actionsProps = rootEl?.props as { value: GlobalAgentActionsContextValue; children: ReactElement };
  const shellProps = actionsProps.children.props as {
    value: GlobalAgentShellContextValue;
    children: ReactElement;
  };
  const bridgeProps = shellProps.children.props as { children: ReactElement };
  const streamProps = bridgeProps.children.props as { value: GlobalAgentStreamContextValue };
  return {
    actions: actionsProps.value,
    shell: shellProps.value,
    stream: streamProps.value,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function makeSession(id: string, title = `Session ${id}`, lastRunId?: string): AgentSessionItem {
  return {
    id,
    schoolId: "sch-1",
    userId: "usr-1",
    role: "parent",
    studentId: null,
    title,
    status: "active",
    lastRunId: lastRunId ?? null,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
  };
}

function makeRun(overrides: Partial<AgentRunItem> & { id: string; sessionId: string }): AgentRunItem {
  return {
    id: overrides.id,
    sessionId: overrides.sessionId,
    schoolId: "sch-1",
    userId: "usr-1",
    role: overrides.role ?? "teacher",
    studentId: overrides.studentId ?? null,
    provider: "mock",
    model: "mock-model",
    locale: "zh-CN",
    inputMessage: overrides.inputMessage ?? `Run ${overrides.id}`,
    status: overrides.status ?? "completed",
    finalOutput: overrides.finalOutput ?? "",
    resultCards: overrides.resultCards ?? [],
    errorCode: null,
    errorMessage: null,
    lastSeq: overrides.lastSeq ?? 1,
    heartbeatAt: "2026-12-26T00:00:01.000Z",
    timeoutAt: "2026-12-26T00:05:00.000Z",
    startedAt: "2026-12-26T00:00:00.100Z",
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:01.000Z",
    completedAt: null,
  };
}

function makeStep(runId: string, seq: number, delta = "chunk"): AgentRunStepItem {
  return {
    id: `${runId}-step-${seq}`,
    runId,
    seq,
    stepType: "assistant_delta",
    title: "delta",
    payload: { delta },
    createdAt: "2026-12-26T00:00:01.000Z",
  };
}

function makeAction(overrides: Partial<AgentPendingActionItem> = {}): AgentPendingActionItem {
  return {
    id: overrides.id ?? "agact_1",
    runId: overrides.runId ?? "agrun_1",
    sessionId: overrides.sessionId ?? "agses_1",
    stepSeq: overrides.stepSeq ?? 1,
    schoolId: "sch-1",
    actorUserId: "usr-parent-1",
    actorRole: "parent",
    toolName: overrides.toolName ?? "submit_leave_request",
    toolCallId: overrides.toolCallId ?? "tc_1",
    riskLevel: overrides.riskLevel ?? "write",
    title: overrides.title ?? "提交请假申请",
    summary: overrides.summary ?? "为子女提交请假申请",
    impactSummary: overrides.impactSummary ?? "将创建一条请假申请记录",
    paramsSnapshot: overrides.paramsSnapshot ?? {
      studentId: "stu_b",
      reason: "身体不适",
      tags: ["病假"],
    },
    editedParams: overrides.editedParams ?? null,
    editableFields:
      overrides.editableFields ??
      ([
        {
          name: "reason",
          label: "请假原因",
          type: "string",
          required: true,
        },
        {
          name: "tags",
          label: "标签",
          type: "array",
          widget: "tag_list",
          required: false,
        },
      ] as unknown as AgentPendingActionItem["editableFields"]),
    idempotencyKey: overrides.idempotencyKey ?? "idem_1",
    status: overrides.status ?? "pending",
    expiresAt: overrides.expiresAt ?? "2099-12-26T00:30:00.000Z",
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: overrides.createdAt ?? "2026-12-26T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-26T00:00:00.000Z",
  };
}

const i18nContextMap = new Map<unknown, unknown>();

const teacherUser: AuthUser = {
  id: "usr-teacher-1",
  schoolId: "sch-1",
  email: "t1@example.com",
  displayName: "李老师",
  displayNameEn: "Teacher Li",
  role: "teacher",
  preferredLocale: "zh-CN",
};

const parentUser: AuthUser = {
  id: "usr-parent-1",
  schoolId: "sch-1",
  email: "p1@example.com",
  displayName: "王家长",
  displayNameEn: "Parent Wang",
  role: "parent",
  preferredLocale: "zh-CN",
};

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.listAgentSessionsApi.mockResolvedValue({ sessions: [] });
  apiMocks.listAgentPendingActionsApi.mockResolvedValue({ actions: [] });
  apiMocks.listAgentRunsApi.mockResolvedValue({ runs: [], runningCount: 0 });
  apiMocks.fetchAgentSessionDetailApi.mockResolvedValue({
    session: makeSession("agses_default"),
    runs: [],
    steps: [],
    pendingActions: [],
  });
  apiMocks.streamAgentRunEventsApi.mockImplementation(
    (_runId: string, _afterSeq: number, opts?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener("abort", () => reject(makeAbortError()), { once: true });
      }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("1. GlobalAgentProvider session-level SSE stream cleanup", () => {
  it("aborts old SSE streams, clears reconnect timers, and blocks stale callbacks on selectSession and startNewSession", async () => {
    vi.useFakeTimers();

    const capturedStreams: Array<{
      runId: string;
      signal?: AbortSignal;
      onDelta?: (ev: { runId: string; delta: string }) => void;
      onStep?: (step: AgentRunStepItem) => void;
      onSync?: (sync: { run?: AgentRunItem; lastSeq: number }) => void;
    }> = [];

    apiMocks.streamAgentRunEventsApi.mockImplementation(
      (
        runId: string,
        _afterSeq: number,
        opts?: {
          signal?: AbortSignal;
          onDelta?: (ev: { runId: string; delta: string }) => void;
          onStep?: (step: AgentRunStepItem) => void;
          onSync?: (sync: { run?: AgentRunItem; lastSeq: number }) => void;
        },
      ) => {
        capturedStreams.push({
          runId,
          signal: opts?.signal,
          onDelta: opts?.onDelta,
          onStep: opts?.onStep,
          onSync: opts?.onSync,
        });
        // Resolve as still running so GlobalAgentProvider schedules a 600ms reconnect timer in pollTimersRef
        return Promise.resolve({ status: "running", lastSeq: 2 });
      },
    );

    const run1 = makeRun({ id: "agrun_1", sessionId: "agses_1", status: "running" });
    const run2 = makeRun({ id: "agrun_2", sessionId: "agses_2", status: "running" });

    apiMocks.fetchAgentSessionDetailApi.mockImplementation(async (sessionId: string) => {
      if (sessionId === "agses_1") {
        return {
          session: makeSession("agses_1"),
          runs: [run1],
          steps: [],
          pendingActions: [],
        };
      }
      return {
        session: makeSession("agses_2"),
        runs: [run2],
        steps: [],
        pendingActions: [],
      };
    });

    const harness = createComponentHarness(
      GlobalAgentProvider,
      {
        authUser: teacherUser,
        role: "teacher",
        activeTab: "overview",
        aiSettings: createDefaultAISettings(),
        onChangeTab: () => {},
        children: null,
      },
      i18nContextMap,
    );

    extractProviderContexts(harness.element).actions.openDrawer();
    await flushMicrotasks();

    await extractProviderContexts(harness.element).actions.selectSession("agses_1");
    await flushMicrotasks();

    expect(capturedStreams).toHaveLength(1);
    expect(capturedStreams[0].runId).toBe("agrun_1");
    expect(capturedStreams[0].signal?.aborted).toBe(false);

    // Switch to agses_2: old stream must be aborted and its reconnect timer cleared
    await extractProviderContexts(harness.element).actions.selectSession("agses_2");
    await flushMicrotasks();

    expect(capturedStreams[0].signal?.aborted).toBe(true);
    expect(capturedStreams).toHaveLength(2);
    expect(capturedStreams[1].runId).toBe("agrun_2");

    // Firing stale callbacks from aborted run1 must NOT mutate state
    capturedStreams[0].onDelta?.({ runId: "agrun_1", delta: "stale-delta" });
    capturedStreams[0].onStep?.(makeStep("agrun_1", 3, "stale-step"));
    capturedStreams[0].onSync?.({ run: { ...run1, finalOutput: "stale-final" }, lastSeq: 4 });
    await flushMicrotasks();

    const afterSelectStream = extractProviderContexts(harness.element).stream;
    expect(afterSelectStream.activeSessionId).toBe("agses_2");
    expect(afterSelectStream.streamingDraftByRunId["agrun_1"]).toBeUndefined();
    expect(afterSelectStream.stepsByRunId["agrun_1"]).toBeUndefined();
    expect(afterSelectStream.runs.map((r) => r.id)).toEqual(["agrun_2"]);

    // Now startNewSession: run2 stream must be aborted and its reconnect timer cleared
    extractProviderContexts(harness.element).actions.startNewSession();
    expect(capturedStreams[1].signal?.aborted).toBe(true);

    // Advance timers past the 600ms reconnect delay: no extra streamAgentRunEventsApi call should fire
    const streamCountBeforeTimer = apiMocks.streamAgentRunEventsApi.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiMocks.streamAgentRunEventsApi.mock.calls.length).toBe(streamCountBeforeTimer);

    const afterNewSession = extractProviderContexts(harness.element).stream;
    expect(afterNewSession.activeSessionId).toBeNull();
    expect(afterNewSession.runs).toEqual([]);
    expect(afterNewSession.streamingDraftByRunId).toEqual({});
    expect(afterNewSession.connectionStateByRunId).toEqual({});

    harness.unmount();
  });
});

describe("2. GlobalAgentProvider selectSession race guard", () => {
  it("aborts superseded session detail fetch, preserves latest session state, and ignores AbortError", async () => {
    const slowDeferred = createDeferred<{
      session: AgentSessionItem;
      runs: AgentRunItem[];
      steps: AgentRunStepItem[];
      pendingActions: AgentPendingActionItem[];
    }>();
    const fastDeferred = createDeferred<{
      session: AgentSessionItem;
      runs: AgentRunItem[];
      steps: AgentRunStepItem[];
      pendingActions: AgentPendingActionItem[];
    }>();

    const signals: Array<AbortSignal | undefined> = [];
    apiMocks.fetchAgentSessionDetailApi.mockImplementation(
      (sessionId: string, signal?: AbortSignal) => {
        signals.push(signal);
        if (sessionId === "agses_slow") {
          return slowDeferred.promise;
        }
        return fastDeferred.promise;
      },
    );

    const harness = createComponentHarness(
      GlobalAgentProvider,
      {
        authUser: teacherUser,
        role: "teacher",
        activeTab: "overview",
        aiSettings: createDefaultAISettings(),
        onChangeTab: () => {},
        children: null,
      },
      i18nContextMap,
    );

    const p1 = extractProviderContexts(harness.element).actions.selectSession("agses_slow");
    expect(extractProviderContexts(harness.element).stream.loadingSession).toBe(true);

    const p2 = extractProviderContexts(harness.element).actions.selectSession("agses_fast");
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Reject first request with AbortError BEFORE second finishes -> loadingSession must remain true, error must remain null
    slowDeferred.reject(makeAbortError());
    await p1;
    await flushMicrotasks();

    let state = extractProviderContexts(harness.element).stream;
    expect(state.loadingSession).toBe(true);
    expect(state.error).toBeNull();

    // Now resolve the second (latest) request
    const fastRun = makeRun({ id: "agrun_fast", sessionId: "agses_fast" });
    const fastStep = makeStep("agrun_fast", 1, "fast-output");
    fastDeferred.resolve({
      session: makeSession("agses_fast"),
      runs: [fastRun],
      steps: [fastStep],
      pendingActions: [],
    });
    await p2;
    await flushMicrotasks();

    state = extractProviderContexts(harness.element).stream;
    expect(state.activeSessionId).toBe("agses_fast");
    expect(state.runs.map((r) => r.id)).toEqual(["agrun_fast"]);
    expect(state.stepsByRunId["agrun_fast"]).toHaveLength(1);
    expect(state.loadingSession).toBe(false);
    expect(state.error).toBeNull();

    harness.unmount();
  });

  it("discards a slow earlier selectSession response that resolves after a newer fast selectSession", async () => {
    const slowDeferred = createDeferred<{
      session: AgentSessionItem;
      runs: AgentRunItem[];
      steps: AgentRunStepItem[];
      pendingActions: AgentPendingActionItem[];
    }>();
    const fastDeferred = createDeferred<{
      session: AgentSessionItem;
      runs: AgentRunItem[];
      steps: AgentRunStepItem[];
      pendingActions: AgentPendingActionItem[];
    }>();

    apiMocks.fetchAgentSessionDetailApi.mockImplementation((sessionId: string) =>
      sessionId === "agses_slow" ? slowDeferred.promise : fastDeferred.promise,
    );

    const harness = createComponentHarness(
      GlobalAgentProvider,
      {
        authUser: teacherUser,
        role: "teacher",
        activeTab: "overview",
        aiSettings: createDefaultAISettings(),
        onChangeTab: () => {},
        children: null,
      },
      i18nContextMap,
    );

    const p1 = extractProviderContexts(harness.element).actions.selectSession("agses_slow");
    const p2 = extractProviderContexts(harness.element).actions.selectSession("agses_fast");

    fastDeferred.resolve({
      session: makeSession("agses_fast"),
      runs: [makeRun({ id: "agrun_fast", sessionId: "agses_fast" })],
      steps: [makeStep("agrun_fast", 1, "fast")],
      pendingActions: [],
    });
    await p2;

    // Even if slow request resolves later with data instead of AbortError, seq guard discards it
    slowDeferred.resolve({
      session: makeSession("agses_slow"),
      runs: [makeRun({ id: "agrun_slow", sessionId: "agses_slow" })],
      steps: [makeStep("agrun_slow", 1, "slow")],
      pendingActions: [],
    });
    await p1;
    await flushMicrotasks();

    const state = extractProviderContexts(harness.element).stream;
    expect(state.activeSessionId).toBe("agses_fast");
    expect(state.runs.map((r) => r.id)).toEqual(["agrun_fast"]);
    expect(state.stepsByRunId["agrun_slow"]).toBeUndefined();
    expect(state.loadingSession).toBe(false);

    harness.unmount();
  });
});

describe("3. GlobalAgentProvider searchSessions race guard", () => {
  it("aborts prior search request and keeps only the latest query results without showing AbortError", async () => {
    const firstDeferred = createDeferred<{ sessions: AgentSessionItem[] }>();
    const secondDeferred = createDeferred<{ sessions: AgentSessionItem[] }>();
    const signals: Array<AbortSignal | undefined> = [];

    apiMocks.listAgentSessionsApi.mockImplementation(
      (params?: { q?: string }, signal?: AbortSignal) => {
        signals.push(signal);
        if (params?.q === "math") return firstDeferred.promise;
        return secondDeferred.promise;
      },
    );

    const harness = createComponentHarness(
      GlobalAgentProvider,
      {
        authUser: teacherUser,
        role: "teacher",
        activeTab: "overview",
        aiSettings: createDefaultAISettings(),
        onChangeTab: () => {},
        children: null,
      },
      i18nContextMap,
    );

    const p1 = extractProviderContexts(harness.element).actions.searchSessions("math");
    const p2 = extractProviderContexts(harness.element).actions.searchSessions("physics");

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // First search aborts before second finishes -> searchingSessions stays true, no error
    firstDeferred.reject(makeAbortError());
    await p1;
    await flushMicrotasks();

    expect(extractProviderContexts(harness.element).stream.searchingSessions).toBe(true);
    expect(extractProviderContexts(harness.element).stream.error).toBeNull();

    // Second search resolves
    const physicsSession = makeSession("agses_physics", "物理复习");
    secondDeferred.resolve({ sessions: [physicsSession] });
    await p2;
    await flushMicrotasks();

    const state = extractProviderContexts(harness.element).stream;
    expect(state.sessions.map((s) => s.id)).toEqual(["agses_physics"]);
    expect(state.searchingSessions).toBe(false);
    expect(state.error).toBeNull();

    harness.unmount();
  });
});

describe("4. Parent cross-child notification intent queue", () => {
  it("replays agact_ notification in Child B scope after child switch without being wiped or clobbered by ensureBootstrapped", async () => {
    const onSelectChild = vi.fn();
    const bootstrapSessionsDeferred = createDeferred<{ sessions: AgentSessionItem[] }>();

    apiMocks.listAgentSessionsApi.mockImplementation(() => bootstrapSessionsDeferred.promise);
    apiMocks.listAgentPendingActionsApi.mockResolvedValue({ actions: [] });
    apiMocks.listAgentRunsApi.mockResolvedValue({ runs: [], runningCount: 0 });

    const targetAction = makeAction({
      id: "agact_child_b",
      runId: "agrun_child_b",
      sessionId: "agses_child_b",
      paramsSnapshot: { studentId: "stu_b", reason: "发烧请假" },
    });
    apiMocks.fetchAgentPendingActionApi.mockResolvedValue({ action: targetAction });
    apiMocks.fetchAgentSessionDetailApi.mockImplementation(async (sessionId: string) => ({
      session: makeSession(sessionId),
      runs: [makeRun({ id: `run_for_${sessionId}`, sessionId, studentId: "stu_b" })],
      steps: [],
      pendingActions: sessionId === "agses_child_b" ? [targetAction] : [],
    }));

    const baseProps = {
      authUser: parentUser,
      role: "parent" as const,
      activeTab: "overview",
      selectedChildId: "stu_a",
      aiSettings: createDefaultAISettings(),
      onChangeTab: () => {},
      onSelectChild,
      children: null,
    };

    const harness = createComponentHarness(GlobalAgentProvider, baseProps, i18nContextMap);

    const notification: NotificationItem = {
      id: "notif_1",
      userId: parentUser.id,
      schoolId: "sch-1",
      role: "parent",
      category: "agent",
      severity: "info",
      title: "子女 B 请假待确认",
      body: "请确认提交请假申请",
      targetView: "ai_assistant",
      targetEntityId: "agact_child_b",
      childStudentId: "stu_b",
      isRead: false,
      readAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    };

    // Trigger cross-child notification while currently on stu_a
    await extractProviderContexts(harness.element).actions.openFromNotification(notification);
    expect(onSelectChild).toHaveBeenCalledWith("stu_b");
    expect(apiMocks.fetchAgentPendingActionApi).not.toHaveBeenCalled();
    expect(extractProviderContexts(harness.element).shell.drawerOpen).toBe(false);

    // Parent workspace commits child switch to stu_b
    harness.rerender({ ...baseProps, selectedChildId: "stu_b" });

    // Resolve ensureBootstrapped with a different default session to ensure no clobbering
    bootstrapSessionsDeferred.resolve({
      sessions: [makeSession("agses_other_default_b", "其他会话", "agrun_other")],
    });
    await flushMicrotasks(12);

    const { shell, stream } = extractProviderContexts(harness.element);
    expect(shell.drawerOpen).toBe(true);
    expect(stream.restoredNotice).toBe("子女 B 请假待确认");
    expect(stream.focusedActionId).toBe("agact_child_b");
    expect(stream.focusedRunId).toBe("agrun_child_b");
    expect(stream.activeSessionId).toBe("agses_child_b");
    expect(stream.pendingActions.some((a) => a.id === "agact_child_b")).toBe(true);

    harness.unmount();
  });

  it("replays agrun_ and agses_ cross-child notifications and clears unconsumed intent on identity change", async () => {
    const onSelectChild = vi.fn();
    apiMocks.fetchAgentRunDetailApi.mockResolvedValue({
      run: makeRun({ id: "agrun_b2", sessionId: "agses_b2", studentId: "stu_b" }),
      steps: [makeStep("agrun_b2", 1, "done")],
      pendingActions: [],
      lastSeq: 1,
    });
    apiMocks.fetchAgentSessionDetailApi.mockImplementation(async (sessionId: string) => ({
      session: makeSession(sessionId),
      runs: [makeRun({ id: `run_${sessionId}`, sessionId, studentId: "stu_b" })],
      steps: [],
      pendingActions: [],
    }));

    const baseProps: Parameters<typeof GlobalAgentProvider>[0] = {
      authUser: parentUser,
      role: "parent",
      activeTab: "overview",
      selectedChildId: "stu_a",
      aiSettings: createDefaultAISettings(),
      onChangeTab: () => {},
      onSelectChild,
      children: null,
    };

    const harness = createComponentHarness(GlobalAgentProvider, baseProps, i18nContextMap);

    // 1) agrun_ cross-child notification
    await extractProviderContexts(harness.element).actions.openFromNotification({
      id: "notif_run",
      userId: parentUser.id,
      schoolId: "sch-1",
      role: "parent",
      category: "agent",
      severity: "info",
      title: "子女 B 学习分析已完成",
      body: "点击查看",
      targetView: "ai_assistant",
      targetEntityId: "agrun_b2",
      childStudentId: "stu_b",
      isRead: false,
      readAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    });
    harness.rerender({ ...baseProps, selectedChildId: "stu_b" });
    await flushMicrotasks(10);

    expect(extractProviderContexts(harness.element).shell.drawerOpen).toBe(true);
    expect(extractProviderContexts(harness.element).stream.focusedRunId).toBe("agrun_b2");
    expect(extractProviderContexts(harness.element).stream.activeSessionId).toBe("agses_b2");
    expect(extractProviderContexts(harness.element).stream.restoredNotice).toBe("子女 B 学习分析已完成");

    // 2) agses_ cross-child notification (switch back from stu_b -> stu_a)
    await extractProviderContexts(harness.element).actions.openFromNotification({
      id: "notif_sess",
      userId: parentUser.id,
      schoolId: "sch-1",
      role: "parent",
      category: "agent",
      severity: "info",
      title: "恢复子女 A 会话",
      body: "点击查看",
      targetView: "ai_assistant",
      targetEntityId: "agses_a3",
      childStudentId: "stu_a",
      isRead: false,
      readAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    });
    harness.rerender({ ...baseProps, selectedChildId: "stu_a" });
    await flushMicrotasks(10);

    expect(extractProviderContexts(harness.element).shell.drawerOpen).toBe(true);
    expect(extractProviderContexts(harness.element).stream.activeSessionId).toBe("agses_a3");
    expect(extractProviderContexts(harness.element).stream.restoredNotice).toBe("恢复子女 A 会话");

    // 3) Identity change clears unconsumed cross-child intent
    apiMocks.fetchAgentSessionDetailApi.mockClear();
    await extractProviderContexts(harness.element).actions.openFromNotification({
      id: "notif_pending",
      userId: parentUser.id,
      schoolId: "sch-1",
      role: "parent",
      category: "agent",
      severity: "info",
      title: "待消费意图",
      body: "",
      targetView: "ai_assistant",
      targetEntityId: "agses_b_never",
      childStudentId: "stu_b",
      isRead: false,
      readAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    });

    // Switch identity to teacher before stu_b ever commits
    harness.rerender({
      ...baseProps,
      authUser: teacherUser,
      role: "teacher",
      selectedChildId: undefined,
    });
    await flushMicrotasks(10);
    expect(extractProviderContexts(harness.element).shell.drawerOpen).toBe(false);
    expect(apiMocks.fetchAgentSessionDetailApi).not.toHaveBeenCalledWith(
      "agses_b_never",
      expect.anything(),
    );

    harness.unmount();
  });
});

describe("5. mergePendingActions reference preservation & AgentHitlActionCard draft stability", () => {
  it("preserves existing object reference in mergePendingActions when id, updatedAt, and status are unchanged", () => {
    const existingAction = makeAction({
      id: "agact_keep",
      updatedAt: "2026-12-26T01:00:00.000Z",
      status: "pending",
    });
    const clonedUnchanged = { ...existingAction, paramsSnapshot: { ...existingAction.paramsSnapshot } };

    const mergedSame = mergePendingActions([existingAction], [clonedUnchanged]);
    expect(mergedSame).toHaveLength(1);
    expect(mergedSame[0]).toBe(existingAction);

    const updatedTimestamp = { ...existingAction, updatedAt: "2026-12-26T01:05:00.000Z" };
    const mergedUpdated = mergePendingActions([existingAction], [updatedTimestamp]);
    expect(mergedUpdated[0]).toBe(updatedTimestamp);

    const updatedStatus = { ...existingAction, status: "executed" as const };
    const mergedStatus = mergePendingActions([existingAction], [updatedStatus]);
    expect(mergedStatus[0]).toBe(updatedStatus);
  });

  it("preserves draftValues, newTagInputs, validationError, and prefillNotice across same-version object re-renders, and resets when id or updatedAt changes", async () => {
    vi.stubGlobal("window", {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    });

    const findElements = (
      node: unknown,
      predicate: (el: ReactElement) => boolean,
      out: ReactElement[] = [],
    ): ReactElement[] => {
      if (!node) return out;
      if (Array.isArray(node)) {
        for (const child of node) findElements(child, predicate, out);
        return out;
      }
      if (typeof node === "object" && "type" in node && "props" in node) {
        const el = node as ReactElement<{ children?: unknown }>;
        if (predicate(el)) out.push(el);
        findElements(el.props?.children, predicate, out);
      }
      return out;
    };

    const extractText = (node: unknown): string => {
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(extractText).join(" ");
      if (node && typeof node === "object" && "props" in node) {
        return extractText((node as ReactElement<{ children?: unknown }>).props?.children);
      }
      return "";
    };

    const actionV1 = makeAction({
      id: "agact_card_1",
      toolName: "send_home_school_message",
      updatedAt: "2026-12-26T01:00:00.000Z",
      paramsSnapshot: { studentId: "stu_b", reason: "原始原因", tags: ["病假"] },
    });

    const onConfirm = vi.fn().mockResolvedValue(true);
    const onCancel = vi.fn().mockResolvedValue(true);
    const onOpenInWorkspace = vi.fn().mockResolvedValue({
      ok: true,
      deliveryStatus: "delivered" as const,
      message: "草稿已预填至请假表单",
    });

    const harness = createComponentHarness(
      AgentHitlActionCard,
      {
        action: actionV1,
        role: "parent",
        onConfirm,
        onCancel,
        onOpenInWorkspace,
      },
      i18nContextMap,
    );

    // 1) Edit reason textarea to empty to trigger validationError, then edit to custom draft, and type into tag input
    const getReasonField = () =>
      findElements(harness.element, (el) => el.type === "textarea")[0];
    const getNewTagInput = () => {
      const inputs = findElements(
        harness.element,
        (el) => el.type === "input" && (el.props as { type?: string }).type === "text",
      );
      return inputs[inputs.length - 1];
    };

    // Trigger prefillNotice via workspace button first, then re-render same version to verify prefillNotice persists
    const workspaceBtn = findElements(
      harness.element,
      (el) =>
        el.type === "button" &&
        (el.props as { "data-testid"?: string })["data-testid"] === `hitl-prefill-btn-${actionV1.id}`,
    )[0];
    expect(workspaceBtn).toBeDefined();
    await (workspaceBtn.props as { onClick: () => Promise<void> }).onClick();
    await flushMicrotasks();
    expect(extractText(harness.element)).toContain("草稿已预填至请假表单");

    // Clear required `reason` field and click confirm to produce validationError
    const reasonField = getReasonField();
    expect((reasonField.props as { value: string }).value).toBe("原始原因");
    (reasonField.props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: "" },
    });

    const confirmBtn = findElements(
      harness.element,
      (el) =>
        el.type === "button" &&
        (el.props as { "data-testid"?: string })["data-testid"] === `hitl-confirm-btn-${actionV1.id}`,
    )[0];
    expect(confirmBtn).toBeDefined();
    await (confirmBtn.props as { onClick: () => Promise<void> }).onClick();
    await flushMicrotasks();

    expect(extractText(harness.element)).toContain("请假原因");
    expect(onConfirm).not.toHaveBeenCalled();
    const hasValidationBanner = (text: string) =>
      text.includes("不能为空") || text.includes("必填") || text.includes("required");
    expect(hasValidationBanner(extractText(harness.element))).toBe(true);

    // Type user draft into reason and tag inputs
    (getReasonField().props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: "用户正在编辑的请假说明" },
    });
    (getNewTagInput().props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: "待添加标签" },
    });

    const textBeforeRerender = extractText(harness.element);
    expect((getReasonField().props as { value: string }).value).toBe("用户正在编辑的请假说明");
    expect((getNewTagInput().props as { value: string }).value).toBe("待添加标签");
    expect(hasValidationBanner(textBeforeRerender)).toBe(true);
    expect(textBeforeRerender).toContain("草稿已预填至请假表单");

    // 2) Re-render with a brand-new action object reference having the SAME id and updatedAt
    const clonedSameVersion = makeAction({
      id: "agact_card_1",
      toolName: "send_home_school_message",
      updatedAt: "2026-12-26T01:00:00.000Z",
      paramsSnapshot: { studentId: "stu_b", reason: "后台刷新覆盖值", tags: ["病假"] },
    });
    harness.rerender({
      action: clonedSameVersion,
      role: "parent",
      onConfirm,
      onCancel,
      onOpenInWorkspace,
    });

    // User's edits, tag input, validationError, and prefillNotice MUST all be preserved
    const textAfterSameVersion = extractText(harness.element);
    expect((getReasonField().props as { value: string }).value).toBe("用户正在编辑的请假说明");
    expect((getNewTagInput().props as { value: string }).value).toBe("待添加标签");
    expect(hasValidationBanner(textAfterSameVersion)).toBe(true);
    expect(textAfterSameVersion).toContain("草稿已预填至请假表单");

    // 3) Re-render with a NEW updatedAt -> draftValues, newTagInputs, validationError, and notices MUST reset
    const actionV2 = makeAction({
      id: "agact_card_1",
      toolName: "send_home_school_message",
      updatedAt: "2026-12-26T01:10:00.000Z",
      paramsSnapshot: { studentId: "stu_b", reason: "服务端新版本原因", tags: ["事假"] },
    });
    harness.rerender({
      action: actionV2,
      role: "parent",
      onConfirm,
      onCancel,
      onOpenInWorkspace,
    });

    const textAfterV2 = extractText(harness.element);
    expect((getReasonField().props as { value: string }).value).toBe("服务端新版本原因");
    expect((getNewTagInput().props as { value: string }).value).toBe("");
    expect(hasValidationBanner(textAfterV2)).toBe(false);
    expect(textAfterV2).not.toContain("草稿已预填至请假表单");

    harness.unmount();
  });
});
