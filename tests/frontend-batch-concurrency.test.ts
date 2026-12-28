import { describe, expect, it, vi } from "vitest";
import {
  isAbortError,
  runWithConcurrency,
  type ConcurrencyItemResult,
} from "../src/client/lib/concurrency";
import {
  refreshAfterLeaveBatchCommit,
  shouldRefreshAttendanceAfterLeaveBatch,
} from "../src/client/features/teacher/TeacherAttendanceTimetableView";
import type {
  ClassAttendanceResponse,
  LeaveRequest,
} from "../src/shared/types";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("runWithConcurrency", () => {
  it("caps in-flight workers at default concurrency 4 and preserves input order", async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    let inFlight = 0;
    let peakInFlight = 0;

    const results = await runWithConcurrency(items, async (item) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      // Earlier items take slightly longer so completion order differs from input order
      await delay((10 - item) * 3);
      inFlight -= 1;
      return `item-${item}`;
    });

    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
    expect(results).toEqual(
      items.map((item) => ({ status: "fulfilled", value: `item-${item}` })),
    );
  });

  it("respects custom concurrency cap and clamps invalid values", async () => {
    let inFlight = 0;
    let peakInFlight = 0;

    const customResults = await runWithConcurrency(
      [1, 2, 3, 4, 5, 6],
      async (n) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await delay(8);
        inFlight -= 1;
        return n * 2;
      },
      { concurrency: 2 },
    );

    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(customResults.map((r) => (r.status === "fulfilled" ? r.value : null))).toEqual([
      2, 4, 6, 8, 10, 12,
    ]);

    // Zero or NaN concurrency should clamp cleanly without hanging
    const zeroConcurrency = await runWithConcurrency(
      ["a", "b"],
      async (v) => v.toUpperCase(),
      { concurrency: 0 },
    );
    expect(zeroConcurrency).toEqual([
      { status: "fulfilled", value: "A" },
      { status: "fulfilled", value: "B" },
    ]);

    const emptyResults = await runWithConcurrency([], async (x: number) => x);
    expect(emptyResults).toEqual([]);
  });

  it("isolates single-item rejections and reports monotonic progress", async () => {
    const progressEvents: Array<{
      completed: number;
      total: number;
      status: ConcurrencyItemResult<number>["status"];
    }> = [];

    const results = await runWithConcurrency(
      [1, 2, 3, 4, 5],
      async (n) => {
        await delay(5);
        if (n === 3) {
          throw new Error("boom-3");
        }
        return n * 10;
      },
      {
        concurrency: 3,
        onProgress: (completed, total, result) => {
          progressEvents.push({ completed, total, status: result.status });
        },
      },
    );

    expect(results[0]).toEqual({ status: "fulfilled", value: 10 });
    expect(results[1]).toEqual({ status: "fulfilled", value: 20 });
    expect(results[2].status).toBe("rejected");
    expect((results[2] as { status: "rejected"; reason: Error }).reason.message).toBe("boom-3");
    expect(results[3]).toEqual({ status: "fulfilled", value: 40 });
    expect(results[4]).toEqual({ status: "fulfilled", value: 50 });

    expect(progressEvents).toHaveLength(5);
    expect(progressEvents.map((e) => e.completed)).toEqual([1, 2, 3, 4, 5]);
    expect(progressEvents.every((e) => e.total === 5)).toBe(true);
    expect(progressEvents.filter((e) => e.status === "rejected")).toHaveLength(1);
  });

  it("handles pre-aborted AbortSignal without invoking worker", async () => {
    const controller = new AbortController();
    controller.abort();
    const worker = vi.fn(async (n: number) => n);

    const results = await runWithConcurrency([1, 2, 3], worker, {
      concurrency: 4,
      signal: controller.signal,
    });

    expect(worker).not.toHaveBeenCalled();
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.status).toBe("rejected");
      if (r.status === "rejected") {
        expect(isAbortError(r.reason)).toBe(true);
      }
    }
  });

  it("stops scheduling remaining items when AbortController aborts mid-flight", async () => {
    const controller = new AbortController();
    const startedIndices: number[] = [];

    const results = await runWithConcurrency(
      [0, 1, 2, 3, 4, 5, 6, 7],
      async (item, index, signal) => {
        startedIndices.push(index);
        if (index === 0) {
          controller.abort();
        }
        await delay(10);
        if (signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        return item;
      },
      { concurrency: 2, signal: controller.signal },
    );

    // Only the initial worker wave (at most 2 items) should have started before abort took effect
    expect(startedIndices.length).toBeLessThanOrEqual(2);
    expect(results).toHaveLength(8);
    // Unstarted tail items must be rejected with AbortError
    for (let i = 2; i < results.length; i += 1) {
      const entry = results[i];
      expect(entry.status).toBe("rejected");
      if (entry.status === "rejected") {
        expect(isAbortError(entry.reason)).toBe(true);
      }
    }
  });
});

describe("Leave batch targeted refresh policy", () => {
  it("shouldRefreshAttendanceAfterLeaveBatch returns false for rejected decisions", () => {
    expect(
      shouldRefreshAttendanceAfterLeaveBatch(
        "rejected",
        [{ startDate: "2026-04-08", endDate: "2026-04-10" }],
        "2026-04-09",
      ),
    ).toBe(false);
  });

  it("shouldRefreshAttendanceAfterLeaveBatch checks inclusive date range for approved decisions", () => {
    // Outside range
    expect(
      shouldRefreshAttendanceAfterLeaveBatch(
        "approved",
        [{ startDate: "2026-04-01", endDate: "2026-04-05" }],
        "2026-04-09",
      ),
    ).toBe(false);

    // Exact startDate boundary
    expect(
      shouldRefreshAttendanceAfterLeaveBatch(
        "approved",
        [{ startDate: "2026-04-09", endDate: "2026-04-12" }],
        "2026-04-09",
      ),
    ).toBe(true);

    // Exact endDate boundary
    expect(
      shouldRefreshAttendanceAfterLeaveBatch(
        "approved",
        [{ startDate: "2026-04-07", endDate: "2026-04-09" }],
        "2026-04-09",
      ),
    ).toBe(true);

    // Middle of range (with ISO timestamps)
    expect(
      shouldRefreshAttendanceAfterLeaveBatch(
        "approved",
        [{ startDate: "2026-04-08T00:00:00Z", endDate: "2026-04-10T23:59:59Z" }],
        "2026-04-09",
      ),
    ).toBe(true);
  });

  it("refreshAfterLeaveBatchCommit skips fetchAttendance on rejection or non-overlapping dates", async () => {
    const leaveMock = vi.fn(async () => ({
      leaveRequests: [{ id: "lr-1" } as LeaveRequest],
    }));
    const attendanceMock = vi.fn(async () => ({
      date: "2026-04-09",
      records: [],
      students: [],
    }) as unknown as ClassAttendanceResponse);

    const rejectedRes = await refreshAfterLeaveBatchCommit({
      classId: "cls-1",
      decision: "rejected",
      approvedItems: [{ startDate: "2026-04-09", endDate: "2026-04-09" }],
      attendanceDate: "2026-04-09",
      fetchLeaves: leaveMock,
      fetchAttendance: attendanceMock,
    });

    expect(leaveMock).toHaveBeenCalledTimes(1);
    expect(leaveMock).toHaveBeenCalledWith("cls-1");
    expect(attendanceMock).not.toHaveBeenCalled();
    expect(rejectedRes.leaveRequests).toHaveLength(1);
    expect(rejectedRes.attendance).toBeUndefined();

    leaveMock.mockClear();
    const outOfRangeRes = await refreshAfterLeaveBatchCommit({
      classId: "cls-1",
      decision: "approved",
      approvedItems: [{ startDate: "2026-04-11", endDate: "2026-04-12" }],
      attendanceDate: "2026-04-09",
      fetchLeaves: leaveMock,
      fetchAttendance: attendanceMock,
    });

    expect(leaveMock).toHaveBeenCalledTimes(1);
    expect(attendanceMock).not.toHaveBeenCalled();
    expect(outOfRangeRes.attendance).toBeUndefined();
  });

  it("refreshAfterLeaveBatchCommit fetches leaves and attendance in parallel when approved leave covers attendanceDate", async () => {
    const leaveMock = vi.fn(async () => ({
      leaveRequests: [{ id: "lr-2" } as LeaveRequest],
    }));
    const attendancePayload = {
      date: "2026-04-09",
      records: [{ studentId: "stu-1", status: "leave" }],
    } as unknown as ClassAttendanceResponse;
    const attendanceMock = vi.fn(async () => attendancePayload);

    const res = await refreshAfterLeaveBatchCommit({
      classId: "cls-1",
      decision: "approved",
      approvedItems: [{ startDate: "2026-04-08", endDate: "2026-04-10" }],
      attendanceDate: "2026-04-09",
      fetchLeaves: leaveMock,
      fetchAttendance: attendanceMock,
    });

    expect(leaveMock).toHaveBeenCalledTimes(1);
    expect(attendanceMock).toHaveBeenCalledTimes(1);
    expect(attendanceMock).toHaveBeenCalledWith("cls-1", "2026-04-09");
    expect(res.leaveRequests).toHaveLength(1);
    expect(res.attendance).toBe(attendancePayload);
  });
});
