import { describe, expect, it } from "vitest";
import {
  buildWeeklyTrendSeries,
  computeMistakeMasteryDelta,
  getChecklistStorageKey,
  loadChecklistState,
  normalizeChecklistActionIds,
  normalizeParentActionItems,
  resolveInitialChecklistState,
  saveChecklistState,
  upsertWeeklyReportInList,
} from "../src/client/components/parent/ParentWeeklyReportPanel";
import type { ParentWeeklyReportItem } from "../src/shared/types";

function makeReport(
  overrides: Partial<ParentWeeklyReportItem> & { id: string; weekStart: string; weekEnd: string },
): ParentWeeklyReportItem {
  return {
    id: overrides.id,
    studentUserId: overrides.studentUserId ?? "stu-1",
    parentUserId: overrides.parentUserId ?? "par-1",
    locale: overrides.locale ?? "zh-CN",
    weekStart: overrides.weekStart,
    weekEnd: overrides.weekEnd,
    title: overrides.title ?? `周报 ${overrides.weekStart}`,
    summary: overrides.summary ?? "本周整体学习节奏平稳。",
    highlights: overrides.highlights ?? ["按时完成作业"],
    weakPoints: overrides.weakPoints ?? ["二次函数顶点式"],
    studyHabits: overrides.studyHabits ?? ["坚持错题复盘"],
    parentTips: overrides.parentTips ?? [
      "晚间安排 15 分钟陪孩子复盘 1 道错题",
      "睡前 5 分钟具体表扬孩子的坚持",
    ],
    metricsSnapshot: overrides.metricsSnapshot ?? {
      attendanceRate: 100,
      attendanceRecordsCount: 5,
      presentCount: 5,
      lateCount: 0,
      absentCount: 0,
      excusedCount: 0,
      averageScore: 88.5,
      completedAssignments: 4,
      totalAssignments: 5,
      gradedAssignments: 3,
      totalMistakes: 4,
      masteredMistakes: 3,
      reviewingMistakes: 1,
      unmasteredMistakes: 0,
    },
    aiProvider: overrides.aiProvider ?? "mock",
    aiModel: overrides.aiModel ?? "mock-local",
    usedFallback: overrides.usedFallback ?? true,
    createdAt: overrides.createdAt ?? `${overrides.weekEnd}T08:00:00.000Z`,
  };
}

describe("ParentWeeklyReportPanel — Multi-week trends, mistake delta, dedup & checklist", () => {
  it("builds chronological, deduplicated multi-week trend series and preserves null for missing period records", () => {
    const reports: ParentWeeklyReportItem[] = [
      // Newer report for week 3
      makeReport({
        id: "r3-new",
        weekStart: "2026-04-15",
        weekEnd: "2026-04-21",
        createdAt: "2026-04-21T12:00:00.000Z",
        metricsSnapshot: {
          attendanceRate: 100,
          attendanceRecordsCount: 5,
          presentCount: 5,
          lateCount: 0,
          absentCount: 0,
          excusedCount: 0,
          averageScore: 93.2,
          completedAssignments: 5,
          totalAssignments: 5,
          gradedAssignments: 4,
          totalMistakes: 4,
          masteredMistakes: 3,
          reviewingMistakes: 1,
          unmasteredMistakes: 0,
        },
      }),
      // Older duplicate for week 3 (should be ignored in favor of r3-new)
      makeReport({
        id: "r3-old",
        weekStart: "2026-04-15",
        weekEnd: "2026-04-21",
        createdAt: "2026-04-21T08:00:00.000Z",
        metricsSnapshot: {
          attendanceRate: 60,
          attendanceRecordsCount: 5,
          presentCount: 3,
          lateCount: 2,
          absentCount: 0,
          excusedCount: 0,
          averageScore: 70,
          completedAssignments: 1,
          totalAssignments: 5,
          gradedAssignments: 1,
          totalMistakes: 4,
          masteredMistakes: 0,
          reviewingMistakes: 2,
          unmasteredMistakes: 2,
        },
      }),
      // Week 1 with missing attendance & mistakes
      makeReport({
        id: "r1",
        weekStart: "2026-04-01",
        weekEnd: "2026-04-07",
        metricsSnapshot: {
          attendanceRate: 0,
          attendanceRecordsCount: 0,
          presentCount: 0,
          lateCount: 0,
          absentCount: 0,
          excusedCount: 0,
          averageScore: null,
          completedAssignments: 0,
          totalAssignments: 0,
          gradedAssignments: 0,
          totalMistakes: 0,
          masteredMistakes: 0,
          reviewingMistakes: 0,
          unmasteredMistakes: 0,
        },
      }),
      // Week 2
      makeReport({
        id: "r2",
        weekStart: "2026-04-08",
        weekEnd: "2026-04-14",
        metricsSnapshot: {
          attendanceRate: 80,
          attendanceRecordsCount: 5,
          presentCount: 4,
          lateCount: 1,
          absentCount: 0,
          excusedCount: 0,
          averageScore: 86.4,
          completedAssignments: 3,
          totalAssignments: 4,
          gradedAssignments: 2,
          totalMistakes: 5,
          masteredMistakes: 2,
          reviewingMistakes: 2,
          unmasteredMistakes: 1,
        },
      }),
    ];

    const series = buildWeeklyTrendSeries(reports, 8);
    expect(series).toHaveLength(3);
    expect(series.map((p) => p.reportId)).toEqual(["r1", "r2", "r3-new"]);
    expect(series[0]).toMatchObject({
      label: "04-01~04-07",
      attendanceRate: null,
      averageScore: null,
      completionRate: null,
      mistakeMasteryRate: null,
    });
    expect(series[1]).toMatchObject({
      label: "04-08~04-14",
      attendanceRate: 80,
      averageScore: 86.4,
      completionRate: 75,
      mistakeMasteryRate: 40,
    });
    expect(series[2]).toMatchObject({
      label: "04-15~04-21",
      attendanceRate: 100,
      averageScore: 93.2,
      completionRate: 100,
      mistakeMasteryRate: 75,
    });
  });

  it("handles empty and single-week report lists gracefully", () => {
    expect(buildWeeklyTrendSeries([])).toEqual([]);
    const single = buildWeeklyTrendSeries([
      makeReport({ id: "only-1", weekStart: "2026-04-01", weekEnd: "2026-04-07" }),
    ]);
    expect(single).toHaveLength(1);
    expect(single[0].reportId).toBe("only-1");
  });

  it("computes mistake mastery rate week-over-week delta accurately", () => {
    // 3/4 (75%) vs 2/5 (40%) -> +35%
    expect(
      computeMistakeMasteryDelta(
        { masteredMistakes: 3, totalMistakes: 4 },
        { masteredMistakes: 2, totalMistakes: 5 },
      ),
    ).toBe(35);

    // 1/4 (25%) vs 3/4 (75%) -> -50%
    expect(
      computeMistakeMasteryDelta(
        { masteredMistakes: 1, totalMistakes: 4 },
        { masteredMistakes: 3, totalMistakes: 4 },
      ),
    ).toBe(-50);

    // Flat 2/4 (50%) vs 1/2 (50%) -> 0
    expect(
      computeMistakeMasteryDelta(
        { masteredMistakes: 2, totalMistakes: 4 },
        { masteredMistakes: 1, totalMistakes: 2 },
      ),
    ).toBe(0);

    // Missing or zero totals -> null
    expect(
      computeMistakeMasteryDelta({ masteredMistakes: 2, totalMistakes: 4 }, null),
    ).toBeNull();
    expect(
      computeMistakeMasteryDelta(
        { masteredMistakes: 0, totalMistakes: 0 },
        { masteredMistakes: 1, totalMistakes: 2 },
      ),
    ).toBeNull();
    expect(
      computeMistakeMasteryDelta(
        { masteredMistakes: 1, totalMistakes: 2 },
        { masteredMistakes: 0, totalMistakes: 0 },
      ),
    ).toBeNull();
  });

  it("deduplicates same-period weekly reports in-place on regeneration", () => {
    const w1 = makeReport({ id: "r-w1", weekStart: "2026-04-01", weekEnd: "2026-04-07" });
    const w2 = makeReport({ id: "r-w2", weekStart: "2026-04-08", weekEnd: "2026-04-14" });

    // Adding a brand new period
    const w3 = makeReport({ id: "r-w3", weekStart: "2026-04-15", weekEnd: "2026-04-21" });
    const inserted = upsertWeeklyReportInList([w2, w1], w3);
    expect(inserted.replaced).toBe(false);
    expect(inserted.reports.map((r) => r.id)).toEqual(["r-w3", "r-w2", "r-w1"]);

    // Regenerating same period (even if id changed) replaces existing period without duplicates
    const w2Updated = makeReport({
      id: "r-w2-v2",
      weekStart: "2026-04-08",
      weekEnd: "2026-04-14",
      title: "更新后的第 2 周周报",
    });
    const replaced = upsertWeeklyReportInList(inserted.reports, w2Updated);
    expect(replaced.replaced).toBe(true);
    expect(replaced.reports.map((r) => r.id)).toEqual(["r-w2-v2", "r-w3", "r-w1"]);
    expect(replaced.reports[0].title).toBe("更新后的第 2 周周报");
  });

  it("normalizes both legacy string[] parentTips and structured parentActionItems", () => {
    // Legacy report with only parentTips: string[]
    const legacy = makeReport({
      id: "legacy-1",
      weekStart: "2026-04-01",
      weekEnd: "2026-04-07",
      parentTips: [
        "周末安排 15 分钟请孩子当小老师讲一道题",
        "每天睡前表扬一个具体进步",
      ],
    });
    const legacyActions = normalizeParentActionItems(legacy, "zh-CN");
    expect(legacyActions).toHaveLength(2);
    expect(legacyActions[0]).toMatchObject({
      id: "tip-1",
      title: "周末安排 15 分钟请孩子当小老师讲一道题",
      durationMinutes: 15,
    });
    expect(legacyActions[0].openingScript.length).toBeGreaterThan(5);
    expect(legacyActions[1].durationMinutes).toBe(10);

    // Structured report with metricsSnapshot.parentActionItems
    const structured = makeReport({
      id: "struct-1",
      weekStart: "2026-04-08",
      weekEnd: "2026-04-14",
      metricsSnapshot: {
        ...legacy.metricsSnapshot,
        parentActionItems: [
          {
            id: "act-math",
            title: "Review one linear function sketch together",
            durationMinutes: 12,
            openingScript: "\"Can you show me how slope changes the line?\"",
            subject: "Math",
          },
        ],
      },
    });
    const structuredActions = normalizeParentActionItems(structured, "en");
    expect(structuredActions).toEqual([
      {
        id: "act-math",
        title: "Review one linear function sketch together",
        durationMinutes: 12,
        openingScript: "\"Can you show me how slope changes the line?\"",
        subject: "Math",
      },
    ]);
  });

  it("persists and reloads checklist completion state per student and report with corrupt-data safety", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => {
        store.set(key, val);
      },
    };

    expect(getChecklistStorageKey("stu-1", "rep-1")).toBe(
      "trieduos:parent-weekly-checklist:v1:stu-1:rep-1",
    );
    expect(loadChecklistState(mockStorage, "stu-1", "rep-1")).toEqual([]);

    saveChecklistState(mockStorage, "stu-1", "rep-1", ["act-1", "act-3"]);
    expect(loadChecklistState(mockStorage, "stu-1", "rep-1")).toEqual(["act-1", "act-3"]);
    // Isolated across different report or student
    expect(loadChecklistState(mockStorage, "stu-1", "rep-2")).toEqual([]);
    expect(loadChecklistState(mockStorage, "stu-2", "rep-1")).toEqual([]);

    // Corrupt JSON does not throw
    store.set(getChecklistStorageKey("stu-1", "rep-corrupt"), "{not-valid-json");
    expect(loadChecklistState(mockStorage, "stu-1", "rep-corrupt")).toEqual([]);

    // Null storage is safe
    expect(loadChecklistState(null, "stu-1", "rep-1")).toEqual([]);
    expect(() => saveChecklistState(null, "stu-1", "rep-1", ["act-1"])).not.toThrow();
  });

  it("prefers cloud checklistState and flags one-time migration only when cloud is empty and local has items", () => {
    expect(resolveInitialChecklistState(["tip-1", "tip-2"], ["tip-0"])).toEqual({
      initialChecked: ["tip-1", "tip-2"],
      shouldMigrateToCloud: false,
    });

    expect(resolveInitialChecklistState([], ["tip-0", "tip-0", " tip-2 "])).toEqual({
      initialChecked: ["tip-0", "tip-2"],
      shouldMigrateToCloud: true,
    });

    expect(resolveInitialChecklistState(undefined, [])).toEqual({
      initialChecked: [],
      shouldMigrateToCloud: false,
    });

    const tooLong = "x".repeat(65);
    const many = Array.from({ length: 60 }, (_, idx) => `action-${idx}`);
    expect(normalizeChecklistActionIds([tooLong, "", "  ", ...many])).toHaveLength(50);
  });
});
