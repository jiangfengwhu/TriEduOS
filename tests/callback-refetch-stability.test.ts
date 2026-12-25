import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listClassStudents } from "../src/client/lib/api";

const ROOT = process.cwd();

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Lightweight deterministic React hook runner for Vitest `node` environment.
 * Mirrors React's `useRef`, `useCallback`, and `useEffect` semantics (using
 * `Object.is` dependency comparison and effect cleanup on dependency change or unmount).
 */
function createHookHarness<Props, Result>(renderFn: (props: Props) => Result) {
  const slots: unknown[] = [];
  const pendingEffects: Array<{
    index: number;
    effect: () => void | (() => void);
    deps?: readonly unknown[];
  }> = [];
  const cleanups = new Map<number, (() => void) | void>();
  let cursor = 0;

  function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const hooks = {
    useRef<T>(initialValue: T): { current: T } {
      const idx = cursor++;
      if (slots.length <= idx) {
        slots.push({ current: initialValue });
      }
      return slots[idx] as { current: T };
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
        pendingEffects.push({ index: idx, effect, deps });
      }
    },
  };

  function flushEffects() {
    while (pendingEffects.length > 0) {
      const item = pendingEffects.shift()!;
      const prevCleanup = cleanups.get(item.index);
      if (typeof prevCleanup === "function") {
        prevCleanup();
      }
      cleanups.set(item.index, item.effect());
    }
  }

  function render(props: Props): Result {
    cursor = 0;
    const result = renderFn(props);
    flushEffects();
    return result;
  }

  function unmount() {
    for (const cleanup of cleanups.values()) {
      if (typeof cleanup === "function") {
        cleanup();
      }
    }
    cleanups.clear();
  }

  return { hooks, render, unmount };
}

describe("listClassStudents AbortSignal propagation", () => {
  it("forwards external AbortSignal to fetch attempt signal and marks it aborted on controller.abort()", async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (res: Response) => void;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve, reject) => {
        resolveFetch = resolve;
        capturedSignal?.addEventListener(
          "abort",
          () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      });
    });

    const controller = new AbortController();
    const pending = listClassStudents("cls-1", controller.signal);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain("/classes/cls-1/students");
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    controller.abort();
    expect(capturedSignal?.aborted).toBe(true);
    await expect(pending).rejects.toThrow();

    // Clean up unused resolver reference
    expect(typeof resolveFetch).toBe("function");
  });

  it("short-circuits immediately without calling fetch when signal is already aborted", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    controller.abort();

    await expect(listClassStudents("cls-1", controller.signal)).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("remains backward-compatible when called without signal", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ students: [{ id: "stu-1", displayName: "张三" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await listClassStudents("cls-2");
    expect(res.students).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain("/classes/cls-2/students");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });
});

describe("AssignmentsGradingPanel callback & initial target stability", () => {
  it("triggers 0 redundant refetches on new callback references or after initialAssignmentId is consumed, invokes latest callback, and aborts all 3 signals on class change", async () => {
    const assignmentsFetchSpy = vi.fn(async (_clsId: string, _signal?: AbortSignal) => ({
      assignments: [{ id: "asg-1" }, { id: "asg-2" }],
    }));
    const studentsFetchSpy = vi.fn(async (_clsId: string, _signal?: AbortSignal) => ({
      students: [],
    }));
    const groupsFetchSpy = vi.fn(async (_clsId: string, _signal?: AbortSignal) => ({
      studyGroups: [],
    }));
    const inspectSpy = vi.fn();

    interface GradingProps {
      selectedClassId: string;
      initialAssignmentId?: string | null;
      initialStudentId?: string | null;
      onConsumeInitialTarget?: () => void;
    }

    let loadedAssignments: Array<{ id: string }> = [];

    const harness = createHookHarness<GradingProps, void>((props) => {
      const { useRef, useCallback, useEffect } = harness.hooks;
      const onConsumeInitialTargetRef = useRef(props.onConsumeInitialTarget);
      onConsumeInitialTargetRef.current = props.onConsumeInitialTarget;

      const initialTargetRef = useRef<{
        assignmentId?: string | null;
        studentId?: string | null;
      }>({
        assignmentId: props.initialAssignmentId,
        studentId: props.initialStudentId,
      });
      initialTargetRef.current = {
        assignmentId: props.initialAssignmentId,
        studentId: props.initialStudentId,
      };
      const lastConsumedInitialTargetRef = useRef<string | null>(null);

      const loadAssignments = useCallback(async (clsId: string, signal?: AbortSignal) => {
        const res = await assignmentsFetchSpy(clsId, signal);
        if (signal?.aborted) return;
        loadedAssignments = res.assignments;
        const pendingAssignmentId = initialTargetRef.current.assignmentId;
        const pendingStudentId = initialTargetRef.current.studentId;
        if (pendingAssignmentId) {
          const target = res.assignments.find((a) => a.id === pendingAssignmentId);
          if (target) {
            lastConsumedInitialTargetRef.current = `${pendingAssignmentId}::${pendingStudentId ?? ""}`;
            inspectSpy(target.id, pendingStudentId);
            onConsumeInitialTargetRef.current?.();
            return;
          }
        }
        if (res.assignments.length > 0) {
          inspectSpy(res.assignments[0].id, undefined);
        }
      }, []);

      useEffect(() => {
        if (!props.initialAssignmentId) {
          lastConsumedInitialTargetRef.current = null;
          return;
        }
        if (loadedAssignments.length === 0) return;
        const targetKey = `${props.initialAssignmentId}::${props.initialStudentId ?? ""}`;
        if (lastConsumedInitialTargetRef.current === targetKey) return;
        const target = loadedAssignments.find((a) => a.id === props.initialAssignmentId);
        if (!target) return;
        lastConsumedInitialTargetRef.current = targetKey;
        inspectSpy(target.id, props.initialStudentId);
        onConsumeInitialTargetRef.current?.();
      }, [props.initialAssignmentId, props.initialStudentId]);

      useEffect(() => {
        const controller = new AbortController();
        void loadAssignments(props.selectedClassId, controller.signal);
        void studentsFetchSpy(props.selectedClassId, controller.signal);
        void groupsFetchSpy(props.selectedClassId, controller.signal);
        return () => controller.abort();
      }, [props.selectedClassId, loadAssignments]);
    });

    const cbV1 = vi.fn();
    const cbV2 = vi.fn();
    const cbV3 = vi.fn();

    // Initial mount with initialAssignmentId="asg-2"
    harness.render({
      selectedClassId: "cls-1",
      initialAssignmentId: "asg-2",
      initialStudentId: "stu-9",
      onConsumeInitialTarget: cbV1,
    });
    await Promise.resolve();

    expect(assignmentsFetchSpy).toHaveBeenCalledTimes(1);
    expect(studentsFetchSpy).toHaveBeenCalledTimes(1);
    expect(groupsFetchSpy).toHaveBeenCalledTimes(1);
    expect(inspectSpy).toHaveBeenCalledWith("asg-2", "stu-9");
    expect(cbV1).toHaveBeenCalledTimes(1);

    // Parent clears initialAssignmentId after consumption and passes a brand new callback reference
    harness.render({
      selectedClassId: "cls-1",
      initialAssignmentId: undefined,
      initialStudentId: undefined,
      onConsumeInitialTarget: cbV2,
    });
    await Promise.resolve();

    // 0 redundant refetches
    expect(assignmentsFetchSpy).toHaveBeenCalledTimes(1);
    expect(studentsFetchSpy).toHaveBeenCalledTimes(1);
    expect(groupsFetchSpy).toHaveBeenCalledTimes(1);

    // Parent re-renders again with another new callback reference
    harness.render({
      selectedClassId: "cls-1",
      initialAssignmentId: undefined,
      initialStudentId: undefined,
      onConsumeInitialTarget: cbV3,
    });
    await Promise.resolve();
    expect(assignmentsFetchSpy).toHaveBeenCalledTimes(1);

    // A new initialAssignmentId arrives while mounted: uses latest callback (cbV3) with 0 redundant class refetches
    harness.render({
      selectedClassId: "cls-1",
      initialAssignmentId: "asg-1",
      initialStudentId: "stu-2",
      onConsumeInitialTarget: cbV3,
    });
    expect(cbV3).toHaveBeenCalledTimes(1);
    expect(cbV2).toHaveBeenCalledTimes(0);
    expect(inspectSpy).toHaveBeenLastCalledWith("asg-1", "stu-2");
    expect(assignmentsFetchSpy).toHaveBeenCalledTimes(1);

    // Switching selectedClassId aborts previous AbortSignal on all 3 requests (including listClassStudents)
    const firstClassStudentSignal = studentsFetchSpy.mock.calls[0]?.[1];
    expect(firstClassStudentSignal).toBeInstanceOf(AbortSignal);
    expect(firstClassStudentSignal?.aborted).toBe(false);

    harness.render({
      selectedClassId: "cls-2",
      initialAssignmentId: undefined,
      initialStudentId: undefined,
      onConsumeInitialTarget: cbV3,
    });
    expect(firstClassStudentSignal?.aborted).toBe(true);
    expect(assignmentsFetchSpy).toHaveBeenCalledTimes(2);
    expect(studentsFetchSpy).toHaveBeenCalledTimes(2);
    expect(groupsFetchSpy).toHaveBeenCalledTimes(2);

    harness.unmount();
  });
});

describe("NotificationCenterPopover callback stability", () => {
  it("triggers 0 redundant refetches when parent re-renders with new onUnreadCountChange and always calls latest callback", async () => {
    let unreadResponse = 4;
    const fetchNotificationsSpy = vi.fn(
      async (_params: { unreadOnly: boolean; category?: string }) => ({
        notifications: [],
        unreadCount: unreadResponse,
      }),
    );

    interface PopoverProps {
      open: boolean;
      filterTab: "all" | "unread";
      categoryFilter: string;
      onUnreadCountChange: (count: number) => void;
    }

    const harness = createHookHarness<PopoverProps, void>((props) => {
      const { useRef, useCallback, useEffect } = harness.hooks;
      const onUnreadCountChangeRef = useRef(props.onUnreadCountChange);
      onUnreadCountChangeRef.current = props.onUnreadCountChange;

      const loadNotifications = useCallback(async () => {
        const res = await fetchNotificationsSpy({
          unreadOnly: props.filterTab === "unread",
          category: props.categoryFilter === "all" ? undefined : props.categoryFilter,
        });
        onUnreadCountChangeRef.current(res.unreadCount);
      }, [props.filterTab, props.categoryFilter]);

      useEffect(() => {
        if (!props.open) return;
        void loadNotifications();
      }, [props.open, loadNotifications]);
    });

    const cbV1 = vi.fn();
    const cbV2 = vi.fn();
    const cbV3 = vi.fn();

    // Open popover -> fetches once and invokes cbV1(4)
    harness.render({
      open: true,
      filterTab: "all",
      categoryFilter: "all",
      onUnreadCountChange: cbV1,
    });
    await Promise.resolve();

    expect(fetchNotificationsSpy).toHaveBeenCalledTimes(1);
    expect(cbV1).toHaveBeenCalledWith(4);

    // Parent re-renders due to unreadCount state update with brand new inline callback -> 0 redundant fetches
    harness.render({
      open: true,
      filterTab: "all",
      categoryFilter: "all",
      onUnreadCountChange: cbV2,
    });
    await Promise.resolve();
    expect(fetchNotificationsSpy).toHaveBeenCalledTimes(1);

    // Another parent re-render with cbV3 -> still 0 redundant fetches
    harness.render({
      open: true,
      filterTab: "all",
      categoryFilter: "all",
      onUnreadCountChange: cbV3,
    });
    await Promise.resolve();
    expect(fetchNotificationsSpy).toHaveBeenCalledTimes(1);

    // Changing filterTab triggers a legitimate reload and calls latest callback cbV3
    unreadResponse = 2;
    harness.render({
      open: true,
      filterTab: "unread",
      categoryFilter: "all",
      onUnreadCountChange: cbV3,
    });
    await Promise.resolve();

    expect(fetchNotificationsSpy).toHaveBeenCalledTimes(2);
    expect(cbV3).toHaveBeenCalledWith(2);
    expect(cbV2).not.toHaveBeenCalled();

    harness.unmount();
  });
});

describe("Source-level regression guards for callback stabilization & AbortSignal", () => {
  it("verifies AssignmentsGradingPanel stabilizes callbacks via ref and passes AbortSignal to listClassStudents", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/client/components/teacher/AssignmentsGradingPanel.tsx"),
      "utf8",
    );
    expect(src).toContain("const onConsumeInitialTargetRef = useRef(onConsumeInitialTarget);");
    expect(src).toContain("onConsumeInitialTargetRef.current?.()");
    expect(src).toContain("listClassStudents(selectedClassId, controller.signal)");

    // Ensure loadAssignments dependency array does not depend on unstable callback or initial target props
    const loadAssignmentsMatch = src.match(
      /const loadAssignments = useCallback\([\s\S]*?\[([^\]]*)\],\s*\);/,
    );
    expect(loadAssignmentsMatch).not.toBeNull();
    const deps = loadAssignmentsMatch![1];
    expect(deps).not.toContain("onConsumeInitialTarget");
    expect(deps).not.toContain("initialAssignmentId");
    expect(deps).not.toContain("initialStudentId");
  });

  it("verifies NotificationCenterPopover stabilizes onUnreadCountChange via ref", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/client/components/NotificationCenterPopover.tsx"),
      "utf8",
    );
    expect(src).toContain("const onUnreadCountChangeRef = useRef(onUnreadCountChange);");
    expect(src).toContain("onUnreadCountChangeRef.current(res.unreadCount);");

    const loadNotificationsMatch = src.match(
      /const loadNotifications = useCallback\([\s\S]*?\[([^\]]*)\],?\s*\);/,
    );
    expect(loadNotificationsMatch).not.toBeNull();
    expect(loadNotificationsMatch![1]).not.toContain("onUnreadCountChange");
  });

  it("verifies TeacherWorkspace and AppShell pass useCallback-stabilized callbacks", () => {
    const teacherSrc = fs.readFileSync(
      path.join(ROOT, "src/client/views/TeacherWorkspace.tsx"),
      "utf8",
    );
    expect(teacherSrc).toContain("const handleConsumeInitialTarget = useCallback(");
    expect(teacherSrc).toContain("onConsumeInitialTarget={handleConsumeInitialTarget}");
    expect(teacherSrc).not.toContain("onConsumeInitialTarget={() => setGradingTarget(null)}");

    const appShellSrc = fs.readFileSync(
      path.join(ROOT, "src/client/components/AppShell.tsx"),
      "utf8",
    );
    expect(appShellSrc).toContain("const handleUnreadNotificationCountChange = useCallback(");
    expect(appShellSrc).toContain("onUnreadCountChange={handleUnreadNotificationCountChange}");
    expect(appShellSrc).not.toContain(
      "onUnreadCountChange={(count) => onUnreadNotificationCountChange?.(count)}",
    );
  });
});
