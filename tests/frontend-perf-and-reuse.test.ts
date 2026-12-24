import { afterEach, describe, expect, it, vi } from "vitest";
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
