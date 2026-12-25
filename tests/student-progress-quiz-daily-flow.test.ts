import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary, haveResetKeysChanged } from "../src/client/components/ui/ErrorBoundary";
import { pickLocalizedText } from "../src/client/i18n/context";
import {
  analyzeTodaySchedule,
  computeStudentTaskCounts,
  deriveStudentMotivationalStats,
  sortStudentOverviewTasks,
} from "../src/client/lib/student-daily-flow";
import type {
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentTimetableSlot,
} from "../src/shared/types";

function makeAssignment(
  overrides: Partial<StudentAssignmentDetail>,
): StudentAssignmentDetail {
  return {
    id: overrides.id ?? "asg_1",
    courseId: overrides.courseId ?? "crs_1",
    courseNameZh: overrides.courseNameZh ?? "初中数学",
    courseNameEn: overrides.courseNameEn ?? "Middle School Math",
    titleZh: overrides.titleZh ?? "测试作业",
    titleEn: overrides.titleEn ?? "Test Homework",
    descriptionZh: "",
    descriptionEn: "",
    dueAt: overrides.dueAt ?? "2026-06-10T23:00:00Z",
    maxScore: overrides.maxScore ?? 100,
    status: "published",
    submittedCount: 0,
    totalStudents: 1,
    classId: "cls_1",
    className: "八年级1班",
    classNameEn: "Grade 8 Class 1",
    assignmentType: "homework",
    questions: [],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: overrides.submissionStatus ?? "pending",
    score: overrides.score ?? null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: overrides.submittedAt ?? null,
    gradedAt: overrides.gradedAt ?? null,
    isOverdue: overrides.isOverdue ?? false,
    ...overrides,
  };
}

function makeSlot(overrides: Partial<StudentTimetableSlot>): StudentTimetableSlot {
  return {
    id: overrides.id ?? "tt_1",
    classId: "cls_1",
    className: "八年级1班",
    classNameEn: "Grade 8 Class 1",
    teacherUserId: "tch_1",
    dayOfWeek: overrides.dayOfWeek ?? "Mon",
    periodLabel: overrides.periodLabel ?? "P1",
    startTime: overrides.startTime ?? "08:30",
    endTime: overrides.endTime ?? "09:15",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "B-204",
    note: "",
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    ...overrides,
  };
}

describe("P0: i18n pickLocalizedText fallback & ErrorBoundary resetKeys", () => {
  it("always returns empty string when both zh and en inputs are undefined or null", () => {
    expect(pickLocalizedText("zh-CN", undefined, undefined)).toBe("");
    expect(pickLocalizedText("en", undefined, undefined)).toBe("");
    expect(pickLocalizedText("en", null, null)).toBe("");
    expect(pickLocalizedText("en", "数学", null)).toBe("数学");
    expect(pickLocalizedText("en", "数学", "Math")).toBe("Math");
    expect(pickLocalizedText("zh-CN", "", "Math")).toBe("Math");
  });

  it("detects resetKeys changes and automatically resets ErrorBoundary state", () => {
    expect(haveResetKeysChanged(["zh-CN", "overview"], ["zh-CN", "overview"])).toBe(false);
    expect(haveResetKeysChanged(["en", "overview"], ["zh-CN", "overview"])).toBe(true);
    expect(haveResetKeysChanged(["zh-CN", "progress"], ["zh-CN", "overview"])).toBe(true);
    expect(haveResetKeysChanged(undefined, ["zh-CN"])).toBe(true);

    const instance = new ErrorBoundary({
      children: null,
      resetKeys: ["en", "progress"],
    });
    instance.state = ErrorBoundary.getDerivedStateFromError();
    expect(instance.state.hasError).toBe(true);

    const setStateSpy = vi.spyOn(instance, "setState").mockImplementation((updater) => {
      if (typeof updater === "object" && updater) {
        instance.state = { ...instance.state, ...updater };
      }
    });

    // Updating props with new locale must clear hasError
    (instance as unknown as { props: { resetKeys?: ReadonlyArray<unknown> } }).props = {
      resetKeys: ["zh-CN", "progress"],
    };
    instance.componentDidUpdate({ children: null, resetKeys: ["en", "progress"] });
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false });
    expect(instance.state.hasError).toBe(false);
  });
});

describe("P1: Real daily streak/goal & returned assignment priority", () => {
  it("counts returned assignments as pending (never completed) and pins them at index 0", () => {
    const list = [
      makeAssignment({ id: "a_graded", submissionStatus: "graded", score: 92 }),
      makeAssignment({ id: "a_submitted", submissionStatus: "submitted" }),
      makeAssignment({ id: "a_pending", submissionStatus: "pending" }),
      makeAssignment({
        id: "a_returned",
        submissionStatus: "returned",
        returnReason: "第 3 题解题步骤不完整，请补充推导过程",
      }),
      makeAssignment({ id: "a_late", submissionStatus: "late" }),
    ];

    const counts = computeStudentTaskCounts(list);
    expect(counts.returnedCount).toBe(1);
    expect(counts.pendingCount).toBe(2); // pending + returned
    expect(counts.completedCount).toBe(3); // graded + submitted + late

    const sorted = sortStudentOverviewTasks(list, 5);
    expect(sorted.map((a) => a.id)).toEqual([
      "a_returned",
      "a_pending",
      "a_late",
      "a_submitted",
      "a_graded",
    ]);
  });

  it("uses real hub.dailyActivity instead of fake streak/historical goal and guards missing course names", () => {
    const emptyStats = deriveStudentMotivationalStats(
      null,
      [
        makeAssignment({
          id: "a_missing_course",
          submissionStatus: "graded",
          score: 95,
          courseNameZh: undefined as unknown as string,
          courseNameEn: undefined as unknown as string,
        }),
      ],
      (zh, en) => pickLocalizedText("en", zh, en),
      { badgeTopSubject: "Top in {subject}", badgeConsistent: "Consistent" },
    );
    expect(emptyStats.streakDays).toBe(0);
    expect(emptyStats.doneGoal).toBe(0);
    expect(emptyStats.totalGoal).toBe(0);
    expect(emptyStats.ratio).toBe(0);
    expect(emptyStats.badges).toEqual([]);

    const hubWithActivity = {
      enrolledClasses: [],
      assignments: [],
      materials: [],
      r2Materials: [],
      timetable: [],
      announcements: [],
      mistakesSummary: { total: 3, unmastered: 1, reviewing: 1, mastered: 1, dueCount: 2 },
      dailyActivity: {
        streakDays: 4,
        checkedInToday: true,
        activeDates: ["2026-06-10", "2026-06-09", "2026-06-08", "2026-06-07"],
        dailyGoal: {
          completed: 2,
          total: 5,
          completedAssignmentsToday: 1,
          reviewedMistakesToday: 1,
          dueAssignmentsToday: 1,
          returnedAssignments: 0,
          dueMistakesToday: 2,
        },
      },
    } satisfies StudentHubResponse;

    const realStats = deriveStudentMotivationalStats(
      hubWithActivity,
      [makeAssignment({ id: "a_math", submissionStatus: "graded", score: 98, courseNameZh: "数学（八年级）", courseNameEn: "Math (G8)" })],
      (zh, en) => pickLocalizedText("en", zh, en),
      { badgeTopSubject: "Top in {subject}", badgeConsistent: "Consistent" },
    );
    expect(realStats.streakDays).toBe(4);
    expect(realStats.checkedInToday).toBe(true);
    expect(realStats.doneGoal).toBe(2);
    expect(realStats.totalGoal).toBe(5);
    expect(realStats.ratio).toBeCloseTo(0.4);
    expect(realStats.badges).toEqual(["Top in Math", "Consistent"]);
  });
});

describe("P1: Today schedule empty state, live status & FSRS due-queue routing", () => {
  it("does not silently fall back to Monday when today has no classes and provides next class preview", () => {
    const timetable = [
      makeSlot({ id: "mon_1", dayOfWeek: "Mon", startTime: "08:30", endTime: "09:15", subject: "数学" }),
      makeSlot({ id: "wed_1", dayOfWeek: "Wed", startTime: "10:00", endTime: "10:45", subject: "物理" }),
    ];

    // 2026-06-07 is Sunday
    const sunday = new Date(2026, 5, 7, 10, 0, 0);
    const analysis = analyzeTodaySchedule(timetable, sunday);
    expect(analysis.todayDow).toBe("Sun");
    expect(analysis.todaySlots).toHaveLength(0);
    expect(analysis.nextUpcomingSlot?.dayOfWeek).toBe("Mon");
    expect(analysis.nextUpcomingSlot?.slot.id).toBe("mon_1");
    expect(analysis.nextUpcomingSlot?.daysAhead).toBe(1);
  });

  it("classifies today's classes into ended, in_progress, and upcoming with next-class countdown", () => {
    const timetable = [
      makeSlot({ id: "s1", dayOfWeek: "Mon", startTime: "08:00", endTime: "08:45", subject: "语文" }),
      makeSlot({ id: "s2", dayOfWeek: "Mon", startTime: "09:00", endTime: "09:45", subject: "数学" }),
      makeSlot({ id: "s3", dayOfWeek: "Mon", startTime: "10:15", endTime: "11:00", subject: "物理" }),
      makeSlot({ id: "s4", dayOfWeek: "Mon", startTime: "14:00", endTime: "14:45", subject: "英语" }),
    ];

    // 2026-06-08 is Monday, 09:20 local time
    const mondayMorning = new Date(2026, 5, 8, 9, 20, 0);
    const analysis = analyzeTodaySchedule(timetable, mondayMorning);
    expect(analysis.todayDow).toBe("Mon");
    expect(analysis.todaySlots).toHaveLength(4);
    expect(analysis.todaySlots[0].status).toBe("ended");
    expect(analysis.todaySlots[1].status).toBe("in_progress");
    expect(analysis.todaySlots[2].status).toBe("upcoming");
    expect(analysis.todaySlots[2].startsInMinutes).toBe(55);
    expect(analysis.todaySlots[3].status).toBe("upcoming");
    expect(analysis.todaySlots[3].startsInMinutes).toBeNull();
  });

  it("removes redundant listDueStudentMistakes fetch from StudentOverviewPanel and wires initialViewMode='due'", () => {
    const overviewSrc = fs.readFileSync(
      path.resolve("src/client/components/student/StudentOverviewPanel.tsx"),
      "utf8",
    );
    expect(overviewSrc).not.toContain("listDueStudentMistakes");
    expect(overviewSrc).toContain("hub?.mistakesSummary?.dueCount");
    expect(overviewSrc).toContain("onOpenDueMistakes");

    const mistakeSrc = fs.readFileSync(
      path.resolve("src/client/components/student/MistakeNotebookPanel.tsx"),
      "utf8",
    );
    expect(mistakeSrc).toContain('initialViewMode?: "all" | "due"');
    expect(mistakeSrc).toContain('useState<"all" | "due">(initialViewMode ?? "all")');
  });
});
