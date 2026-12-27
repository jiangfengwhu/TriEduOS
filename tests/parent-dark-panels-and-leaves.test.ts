import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createParentLeavesLoader } from "../src/client/components/parent/ParentTimetableNoticesPanel";
import type { LeaveRequest } from "../src/shared/types";

const PARENT_COMPONENTS_DIR = path.resolve(process.cwd(), "src/client/components/parent");

const EXPECTED_PARENT_COMPONENTS = [
  "ClassroomHighlightsCard.tsx",
  "ParentLinkChildCard.tsx",
  "ParentMessagingPanel.tsx",
  "ParentOverviewTimelinePanel.tsx",
  "ParentTimetableNoticesPanel.tsx",
  "ParentUnlinkedGuard.tsx",
  "ParentWeeklyReportPanel.tsx",
  "ParentWorkbenchShell.tsx",
];

function createLeaveRequest(overrides: Partial<LeaveRequest> & { id: string }): LeaveRequest {
  return {
    id: overrides.id,
    schoolId: overrides.schoolId ?? "school-1",
    classId: overrides.classId ?? "class-1",
    studentId: overrides.studentId ?? "student-a",
    parentId: overrides.parentId ?? "parent-1",
    leaveType: overrides.leaveType ?? "sick",
    durationSlot: overrides.durationSlot ?? "full_day",
    startDate: overrides.startDate ?? "2026-12-26",
    endDate: overrides.endDate ?? "2026-12-26",
    reason: overrides.reason ?? "发烧在家休息一天",
    attachmentKey: overrides.attachmentKey ?? null,
    attachmentName: overrides.attachmentName ?? null,
    status: overrides.status ?? "pending",
    reviewerId: overrides.reviewerId ?? null,
    reviewedAt: overrides.reviewedAt ?? null,
    reviewNote: overrides.reviewNote ?? "",
    createdAt: overrides.createdAt ?? "2026-12-25T10:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-25T10:00:00Z",
  };
}

function createAbortError(): Error {
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

describe("家长端 6 个核心面板暗黑模式语义样式守卫", () => {
  it("扫描 src/client/components/parent/*.tsx 全部 6 个面板，确保零残留硬编码浅色 Tailwind 工具类", () => {
    const actualFiles = fs
      .readdirSync(PARENT_COMPONENTS_DIR)
      .filter((name) => name.endsWith(".tsx"))
      .sort();
    expect(actualFiles).toEqual(EXPECTED_PARENT_COMPONENTS);

    const hardcodedPaletteRegex =
      /\b(?:(?:hover|focus|focus-visible|active|before|after|sm|md|lg|xl|disabled):)*(?:bg|text|border|ring|decoration|from|to|via)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d+)?\b/g;

    const violations: Array<{ file: string; matches: string[] }> = [];
    for (const fileName of actualFiles) {
      const source = fs.readFileSync(path.join(PARENT_COMPONENTS_DIR, fileName), "utf8");
      const matches = source.match(hardcodedPaletteRegex);
      if (matches && matches.length > 0) {
        violations.push({ file: fileName, matches });
      }
    }

    expect(violations).toEqual([]);
  });

  it("ParentTimetableNoticesPanel 不再出现 useEffect 先写入 leavesAbortRef 再传入同一 signal 的自中止模式", () => {
    const source = fs.readFileSync(
      path.join(PARENT_COMPONENTS_DIR, "ParentTimetableNoticesPanel.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/leavesAbortRef\.current\s*=\s*controller;\s*void\s+loadLeaves\([^)]*controller\.signal\)/);
    expect(source).toContain("createParentLeavesLoader");
  });
});

describe("ParentTimetableNoticesPanel 请假列表请求控制器功能与竞态测试", () => {
  it("正常加载请假列表时不会触发自中止，且请求完成后可靠复位加载态", async () => {
    const loadingHistory: boolean[] = [];
    let loadedItems: LeaveRequest[] = [];
    const errors: unknown[] = [];
    const observedSignals: Array<AbortSignal | undefined> = [];

    const mockLeaves = [
      createLeaveRequest({ id: "leave-1", studentId: "student-a", reason: "感冒请假" }),
    ];

    const loader = createParentLeavesLoader({
      fetcher: async (studentId, signal) => {
        observedSignals.push(signal);
        expect(studentId).toBe("student-a");
        // 核心断言：请求发出时绝不能已被自身中止
        expect(signal?.aborted).toBe(false);
        return { leaveRequests: mockLeaves };
      },
      getActiveStudentId: () => "student-a",
      onLoadingChange: (isLoading) => loadingHistory.push(isLoading),
      onSuccess: (items) => {
        loadedItems = items;
      },
      onError: (err) => errors.push(err),
    });

    await loader.load("student-a");

    expect(observedSignals).toHaveLength(1);
    expect(observedSignals[0]?.aborted).toBe(false);
    expect(loadedItems).toEqual(mockLeaves);
    expect(errors).toEqual([]);
    expect(loadingHistory).toEqual([true, false]);
  });

  it("快速切换学生时，旧请求被取消且不会覆盖新学生数据，最新请求完成后正确复位加载态", async () => {
    let activeStudentId: string | undefined = "student-a";
    let loading = false;
    const loadingHistory: boolean[] = [];
    let currentItems: LeaveRequest[] = [];
    const errors: unknown[] = [];

    interface DeferredFetch {
      studentId: string;
      signal?: AbortSignal;
      resolve: (value: { leaveRequests: LeaveRequest[] }) => void;
      reject: (err: unknown) => void;
    }

    const pendingFetches: DeferredFetch[] = [];

    const loader = createParentLeavesLoader({
      fetcher: (studentId, signal) =>
        new Promise((resolve, reject) => {
          pendingFetches.push({ studentId, signal, resolve, reject });
        }),
      getActiveStudentId: () => activeStudentId,
      onLoadingChange: (isLoading) => {
        loading = isLoading;
        loadingHistory.push(isLoading);
      },
      onSuccess: (items) => {
        currentItems = items;
      },
      onError: (err) => errors.push(err),
    });

    // 第 1 个学生发起请假列表加载
    const reqA = loader.load("student-a");
    expect(pendingFetches).toHaveLength(1);
    expect(pendingFetches[0].signal?.aborted).toBe(false);
    expect(loading).toBe(true);

    // 用户快速切换到第 2 个学生
    activeStudentId = "student-b";
    const reqB = loader.load("student-b");
    expect(pendingFetches).toHaveLength(2);

    // 旧请求 A 必须被取消，新请求 B 不能被取消
    expect(pendingFetches[0].signal?.aborted).toBe(true);
    expect(pendingFetches[1].signal?.aborted).toBe(false);

    // 旧请求 A 抛出 AbortError（或晚到返回）均不得干扰加载态与数据
    pendingFetches[0].reject(createAbortError());
    await reqA;
    expect(loading).toBe(true);
    expect(currentItems).toEqual([]);
    expect(errors).toEqual([]);

    // 最新请求 B 完成，数据更新且加载态可靠复位为 false
    const leavesB = [
      createLeaveRequest({ id: "leave-b1", studentId: "student-b", reason: "复诊事假" }),
    ];
    pendingFetches[1].resolve({ leaveRequests: leavesB });
    await reqB;

    expect(loading).toBe(false);
    expect(currentItems).toEqual(leavesB);
    expect(errors).toEqual([]);
    expect(loadingHistory[loadingHistory.length - 1]).toBe(false);
  });

  it("请求发生网络异常时记录错误并可靠复位加载态，避免永久卡死在加载中", async () => {
    let loading = false;
    const errors: unknown[] = [];

    const loader = createParentLeavesLoader({
      fetcher: async () => {
        throw new Error("network timeout");
      },
      getActiveStudentId: () => "student-a",
      onLoadingChange: (isLoading) => {
        loading = isLoading;
      },
      onSuccess: () => {},
      onError: (err) => errors.push(err),
    });

    await loader.load("student-a");

    expect(loading).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it("组件卸载或主动 abort 时取消在途请求且最新请求被外部中止后仍可靠复位加载态", async () => {
    let loading = false;
    let capturedSignal: AbortSignal | undefined;
    const rejectHolder: { reject: ((err: unknown) => void) | null } = { reject: null };

    const loader = createParentLeavesLoader({
      fetcher: (_studentId, signal) =>
        new Promise((_resolve, reject) => {
          capturedSignal = signal;
          rejectHolder.reject = reject;
        }),
      getActiveStudentId: () => "student-a",
      onLoadingChange: (isLoading) => {
        loading = isLoading;
      },
      onSuccess: () => {},
      onError: () => {},
    });

    const pending = loader.load("student-a");
    expect(loading).toBe(true);
    expect(capturedSignal?.aborted).toBe(false);

    loader.abort();
    expect(capturedSignal?.aborted).toBe(true);

    rejectHolder.reject?.(createAbortError());
    await pending;

    // 即使 signal 已被中止，只要它仍是最新请求且学生未变，finally 也会复位 loading=false
    expect(loading).toBe(false);
  });
});
