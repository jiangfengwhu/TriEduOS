import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBadgeSummaryDedupKey,
  runBadgeSummarySync,
  startBadgeSummaryPolling,
} from "../src/client/App";
import { fetchBadgeSummary } from "../src/client/lib/api";
import {
  getSyncedClassId,
  resolveSelectedClassId,
} from "../src/client/components/teacher/useSelectedClassId";
import {
  clearInFlightRequests,
  getInFlightRequestCount,
  isMessagingTabActiveForRole,
  mergeChildUnreadCounts,
  runInFlightDedup,
  shouldSkipDuplicateChildWorkspaceFetch,
  subscribeWindowResume,
} from "../src/client/lib/polling";
import { createDeltaBatcher } from "../src/client/lib/rafBatcher";
import {
  preprocessMathMarkdown,
  RichContentRenderer,
} from "../src/client/components/ui/RichContentRenderer";

afterEach(() => {
  clearInFlightRequests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useSelectedClassId pure helpers", () => {
  const classes = [{ id: "cls-1" }, { id: "cls-2" }];

  it("prefers controlledClassId when present in classes", () => {
    expect(
      resolveSelectedClassId({
        classes,
        controlledClassId: "cls-2",
        localClassId: "cls-1",
      }),
    ).toBe("cls-2");
  });

  it("falls back to localClassId when controlledClassId is absent from classes", () => {
    expect(
      resolveSelectedClassId({
        classes,
        controlledClassId: "cls-999",
        localClassId: "cls-1",
      }),
    ).toBe("cls-1");
  });

  it("preserves empty string selection when allowEmpty is true", () => {
    expect(
      resolveSelectedClassId({
        classes,
        controlledClassId: "",
        localClassId: "cls-1",
        allowEmpty: true,
      }),
    ).toBe("");
    expect(
      getSyncedClassId({
        classes,
        selectedClassId: "",
        allowEmpty: true,
      }),
    ).toBeNull();
  });

  it("backfills first class when selectedClassId is empty and allowEmpty is false", () => {
    expect(
      getSyncedClassId({
        classes,
        selectedClassId: "",
      }),
    ).toBe("cls-1");
  });

  it("resets to first class or empty string when resetOnMissing is true", () => {
    expect(
      getSyncedClassId({
        classes,
        selectedClassId: "cls-removed",
        resetOnMissing: true,
      }),
    ).toBe("cls-1");

    expect(
      getSyncedClassId({
        classes: [],
        selectedClassId: "cls-removed",
        resetOnMissing: true,
      }),
    ).toBe("");

    expect(
      getSyncedClassId({
        classes,
        selectedClassId: "cls-removed",
        resetOnMissing: false,
      }),
    ).toBeNull();
  });
});

describe("polling utilities", () => {
  it("coalesces visibilitychange and focus bursts within cooldown window", () => {
    vi.useFakeTimers();

    const windowListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();

    const mockWindow = {
      addEventListener: (type: string, fn: () => void) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    };

    const mockDocument = {
      visibilityState: "visible",
      hidden: false,
      addEventListener: (type: string, fn: () => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        docListeners.get(type)?.delete(fn);
      },
    };

    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", mockDocument);

    const cb = vi.fn();
    const unsubscribe = subscribeWindowResume(cb, 1500);

    // Fire visibilitychange followed 50ms later by focus -> should invoke once
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
    vi.advanceTimersByTime(50);
    windowListeners.get("focus")?.forEach((fn) => fn());
    expect(cb).toHaveBeenCalledTimes(1);

    // After cooldown expires, next focus triggers again
    vi.advanceTimersByTime(1500);
    windowListeners.get("focus")?.forEach((fn) => fn());
    expect(cb).toHaveBeenCalledTimes(2);

    // Hidden document should not trigger callback
    mockDocument.visibilityState = "hidden";
    mockDocument.hidden = true;
    vi.advanceTimersByTime(2000);
    windowListeners.get("focus")?.forEach((fn) => fn());
    expect(cb).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(windowListeners.get("focus")?.size ?? 0).toBe(0);
    expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);

    vi.unstubAllGlobals();
  });

  it("deduplicates concurrent in-flight requests and supports clearing", async () => {
    let resolveTask!: (value: string) => void;
    const task = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTask = resolve;
        }),
    );

    const p1 = runInFlightDedup("messages:unread", task);
    const p2 = runInFlightDedup("messages:unread", task);

    expect(p1).toBe(p2);
    expect(task).toHaveBeenCalledTimes(1);
    expect(getInFlightRequestCount()).toBe(1);

    resolveTask("ok");
    expect(await p1).toBe("ok");
    expect(getInFlightRequestCount()).toBe(0);

    // Clear by prefix
    void runInFlightDedup("parent:child-1", () => new Promise(() => {}));
    void runInFlightDedup("teacher:cls-1", () => new Promise(() => {}));
    expect(getInFlightRequestCount()).toBe(2);

    clearInFlightRequests("parent:");
    expect(getInFlightRequestCount()).toBe(1);

    clearInFlightRequests();
    expect(getInFlightRequestCount()).toBe(0);
  });

  it("detects messaging tabs and merges per-child unread counts accurately", () => {
    expect(isMessagingTabActiveForRole("teacher", "messages")).toBe(true);
    expect(isMessagingTabActiveForRole("teacher", "overview")).toBe(false);
    expect(isMessagingTabActiveForRole("parent", "communication")).toBe(true);
    expect(isMessagingTabActiveForRole("parent", "overview")).toBe(false);
    expect(isMessagingTabActiveForRole("student", "messages")).toBe(false);

    const merged = mergeChildUnreadCounts({ "stu-1": 3, "stu-2": 2 }, "stu-1", 0);
    expect(merged.unreadByChild).toEqual({ "stu-1": 0, "stu-2": 2 });
    expect(merged.totalUnread).toBe(2);
  });

  it("skips duplicate initial parent workspace fetch when default child is already synced", () => {
    expect(shouldSkipDuplicateChildWorkspaceFetch("parent", "stu-1", "stu-1")).toBe(true);
    expect(shouldSkipDuplicateChildWorkspaceFetch("parent", "stu-2", "stu-1")).toBe(false);
    expect(shouldSkipDuplicateChildWorkspaceFetch("parent", undefined, "stu-1")).toBe(false);
    expect(shouldSkipDuplicateChildWorkspaceFetch("teacher", "stu-1", "stu-1")).toBe(false);
  });
});

describe("createDeltaBatcher", () => {
  it("batches multiple deltas within the same animation frame into one flush", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      callbacks.delete(id);
    });

    const flushed: string[] = [];
    const batcher = createDeltaBatcher((chunk) => flushed.push(chunk));

    batcher.push("Hello ");
    batcher.push("world");
    batcher.push("!");

    expect(flushed).toEqual([]);
    expect(callbacks.size).toBe(1);

    // Trigger animation frame
    for (const cb of callbacks.values()) cb(16);
    expect(flushed).toEqual(["Hello world!"]);

    // Trailing chunk flushed explicitly on stream completion
    batcher.push(" Done");
    batcher.flush();
    expect(flushed).toEqual(["Hello world!", " Done"]);

    // Cancel discards pending unsent deltas
    batcher.push("ignored");
    batcher.cancel();
    for (const cb of callbacks.values()) cb(32);
    expect(flushed).toEqual(["Hello world!", " Done"]);

    vi.unstubAllGlobals();
  });

  it("falls back to microtask batching when requestAnimationFrame is unavailable", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("cancelAnimationFrame", undefined);

    const flushed: string[] = [];
    const batcher = createDeltaBatcher((chunk) => flushed.push(chunk));

    batcher.push("A");
    batcher.push("B");
    batcher.push("C");

    expect(flushed).toEqual([]);
    await Promise.resolve();
    expect(flushed).toEqual(["ABC"]);

    vi.unstubAllGlobals();
  });
});

describe("RichContentRenderer optimization invariants", () => {
  it("wraps RichContentRenderer in React.memo", () => {
    const memoSymbol = Symbol.for("react.memo");
    expect((RichContentRenderer as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoSymbol);
  });

  it("protects currency amounts while preserving inline LaTeX math via preprocessMathMarkdown", () => {
    const input = "原价 $50，现价 $35，满足 $a^2 + b^2 = c^2$";
    const output = preprocessMathMarkdown(input);
    expect(output).toContain("\\$50");
    expect(output).toContain("\\$35");
    expect(output).toContain("$a^2 + b^2 = c^2$");
  });
});

describe("badge summary single-request polling", () => {
  it("builds role and skipMessages scoped dedup keys", () => {
    expect(buildBadgeSummaryDedupKey("parent", false)).toBe("badge-summary:parent:all");
    expect(buildBadgeSummaryDedupKey("parent", true)).toBe("badge-summary:parent:no-msg");
    expect(buildBadgeSummaryDedupKey("teacher", false)).toBe("badge-summary:teacher:all");
    expect(buildBadgeSummaryDedupKey("student", true)).toBe("badge-summary:student:no-msg");
  });

  it("fetchBadgeSummary sends optional skipMessages query and forwards AbortSignal", async () => {
    const mockFetch = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
          resolve({
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              unreadNotifications: 3,
              unreadMessages: 2,
              unreadAnnouncements: 1,
              unreadByChild: { "stu-1": 2 },
            }),
          });
        }),
    );
    vi.stubGlobal("fetch", mockFetch);

    const controller1 = new AbortController();
    const res1 = await fetchBadgeSummary(undefined, controller1.signal);
    expect(res1).toEqual({
      unreadNotifications: 3,
      unreadMessages: 2,
      unreadAnnouncements: 1,
      unreadByChild: { "stu-1": 2 },
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url1, init1] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url1).toBe("/api/badges/summary");
    expect(init1.signal).toBeDefined();

    // Verify in-flight abort propagates through requestJson to fetch's AbortSignal
    let capturedInFlightSignal: AbortSignal | undefined;
    const pendingFetch = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          capturedInFlightSignal = init?.signal ?? undefined;
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    vi.stubGlobal("fetch", pendingFetch);

    const controller2 = new AbortController();
    const pendingPromise = fetchBadgeSummary({ skipMessages: true }, controller2.signal);
    const [url2] = pendingFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url2).toBe("/api/badges/summary?skipMessages=1");
    expect(capturedInFlightSignal).toBeDefined();
    expect(capturedInFlightSignal?.aborted).toBe(false);
    controller2.abort();
    expect(capturedInFlightSignal?.aborted).toBe(true);
    await expect(pendingPromise).rejects.toThrow();

    vi.unstubAllGlobals();
  });

  it("polls only fetchBadgeSummary with AbortSignal on mount, 30s interval, and window resume, and aborts on cleanup", async () => {
    vi.useFakeTimers();

    const windowListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();

    const mockWindow = {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: (type: string, fn: () => void) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    };
    const mockDocument = {
      visibilityState: "visible",
      hidden: false,
      addEventListener: (type: string, fn: () => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        docListeners.get(type)?.delete(fn);
      },
    };
    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", mockDocument);

    const signals: AbortSignal[] = [];
    const activeController: { current: AbortController | null } = { current: null };
    let seq = 0;

    const fetcher = vi.fn(async (_opts?: { skipMessages?: boolean }, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return {
        unreadNotifications: 4,
        unreadMessages: 2,
        unreadAnnouncements: 5,
        unreadByChild: { "stu-1": 2 },
      };
    });

    const state = {
      unreadNotifications: 0,
      unreadAttendance: 0,
      unreadMessages: 0,
      unreadByChild: {} as Record<string, number>,
    };

    const refresh = async (
      targetRole: "teacher" | "student" | "parent",
      options?: { skipMessages?: boolean },
    ) => {
      if (activeController.current && !activeController.current.signal.aborted) {
        activeController.current.abort();
        clearInFlightRequests("badge-summary:");
      }
      const controller = new AbortController();
      activeController.current = controller;
      const mySeq = ++seq;
      await runBadgeSummarySync({
        targetRole,
        skipMessages: options?.skipMessages ?? false,
        signal: controller.signal,
        isCurrent: () => mySeq === seq,
        fetcher,
        callbacks: {
          setUnreadNotificationCount: (n) => {
            state.unreadNotifications = n;
          },
          setUnreadAttendanceCount: (n) => {
            state.unreadAttendance = n;
          },
          setUnreadMessageCount: (n) => {
            state.unreadMessages = n;
          },
          setUnreadByChild: (next) => {
            state.unreadByChild = next;
          },
        },
      });
    };

    const stopPolling = startBadgeSummaryPolling({
      role: "parent",
      skipMessages: false,
      refresh,
      abortCurrent: () => {
        activeController.current?.abort();
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    expect(state).toEqual({
      unreadNotifications: 4,
      unreadAttendance: 5,
      unreadMessages: 2,
      unreadByChild: { "stu-1": 2 },
    });

    // 30s interval tick triggers a second single fetchBadgeSummary call
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(signals).toHaveLength(2);

    // Window resume triggers a third single fetchBadgeSummary call
    await vi.advanceTimersByTimeAsync(2000);
    windowListeners.get("focus")?.forEach((fn) => fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(signals).toHaveLength(3);

    // Cleanup (unmount / logout / role switch) aborts the active controller and stops polling
    stopPolling();
    expect(activeController.current?.signal.aborted).toBe(true);
    expect(getInFlightRequestCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(60000);
    windowListeners.get("focus")?.forEach((fn) => fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3);

    vi.unstubAllGlobals();
  });

  it("preserves live unreadMessageCount and unreadByChild when skipMessages is true and ignores aborted responses", async () => {
    const state = {
      unreadNotifications: 0,
      unreadAttendance: 0,
      unreadMessages: 7,
      unreadByChild: { "stu-1": 4, "stu-2": 3 } as Record<string, number>,
    };

    const controller = new AbortController();
    await runBadgeSummarySync({
      targetRole: "parent",
      skipMessages: true,
      signal: controller.signal,
      isCurrent: () => true,
      fetcher: async (opts) => {
        expect(opts?.skipMessages).toBe(true);
        return {
          unreadNotifications: 9,
          unreadMessages: 0,
          unreadAnnouncements: 3,
          unreadByChild: {},
        };
      },
      callbacks: {
        setUnreadNotificationCount: (n) => {
          state.unreadNotifications = n;
        },
        setUnreadAttendanceCount: (n) => {
          state.unreadAttendance = n;
        },
        setUnreadMessageCount: (n) => {
          state.unreadMessages = n;
        },
        setUnreadByChild: (next) => {
          state.unreadByChild = next;
        },
      },
    });

    // Notifications and announcements update, while live message counters remain untouched.
    expect(state.unreadNotifications).toBe(9);
    expect(state.unreadAttendance).toBe(3);
    expect(state.unreadMessages).toBe(7);
    expect(state.unreadByChild).toEqual({ "stu-1": 4, "stu-2": 3 });

    // Aborted in-flight request must not overwrite state even if the underlying promise resolves late.
    let resolveLate!: (value: {
      unreadNotifications: number;
      unreadMessages: number;
      unreadAnnouncements: number;
      unreadByChild: Record<string, number>;
    }) => void;
    const lateController = new AbortController();
    const pending = runBadgeSummarySync({
      targetRole: "teacher",
      skipMessages: false,
      signal: lateController.signal,
      isCurrent: () => true,
      fetcher: () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
      callbacks: {
        setUnreadNotificationCount: (n) => {
          state.unreadNotifications = n;
        },
        setUnreadAttendanceCount: (n) => {
          state.unreadAttendance = n;
        },
        setUnreadMessageCount: (n) => {
          state.unreadMessages = n;
        },
        setUnreadByChild: (next) => {
          state.unreadByChild = next;
        },
      },
    });

    lateController.abort();
    clearInFlightRequests("badge-summary:");
    resolveLate({
      unreadNotifications: 99,
      unreadMessages: 88,
      unreadAnnouncements: 77,
      unreadByChild: { "stu-x": 5 },
    });
    await pending;

    expect(state.unreadNotifications).toBe(9);
    expect(state.unreadAttendance).toBe(3);
    expect(state.unreadMessages).toBe(7);
    expect(state.unreadByChild).toEqual({ "stu-1": 4, "stu-2": 3 });
  });

  it("ensures App.tsx global polling uses fetchBadgeSummary instead of heavy list endpoints", () => {
    const appSource = readFileSync(resolve(process.cwd(), "src/client/App.tsx"), "utf-8");
    expect(appSource).toContain("fetchBadgeSummary");
    expect(appSource).not.toContain("listAnnouncements");
    expect(appSource).not.toContain("fetchTeacherMessageThreads");
    expect(appSource).not.toContain("fetchParentUnreadSummary");
    expect(appSource).not.toContain("fetchNotificationsApi");
  });
});
