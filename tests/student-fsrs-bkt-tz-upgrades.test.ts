import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/client/i18n/context";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import { getBrowserTimezone } from "../src/client/lib/api";
import {
  buildLast7DaysCheckin,
  deriveStudentMotivationalStats,
  JS_DAY_TO_DOW,
} from "../src/client/lib/student-daily-flow";
import { StudentOverviewPanel } from "../src/client/components/student/StudentOverviewPanel";
import { StudentWorkspace } from "../src/client/views/StudentWorkspace";
import { previewMistakeSchedule } from "../src/shared/fsrs-engine";
import type {
  StudentHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

function makeBaseDashboard(): WorkspaceDashboardResponse {
  return {
    role: "student",
    dataSource: "postgres",
    currentUser: {
      id: "stu_1",
      role: "student",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      className: "九年级一班",
      classNameEn: "Grade 9 Class 1",
    },
    school: { id: "sch_1", code: "DEMO", name: "示范中学", nameEn: "Demo High School" },
    classes: [
      {
        id: "cls_1",
        stage: "middle",
        gradeLevel: 9,
        className: "九年级一班",
        classNameEn: "Grade 9 Class 1",
        academicYear: "2026-2027",
        inviteCode: "DEMO01",
        studentCount: 36,
      },
    ],
    courses: [],
    assignments: [],
    attendance: [],
    messages: [],
    materials: [],
    announcements: [],
    stats: {
      primaryCount: 6,
      secondaryCount: 0,
      tertiaryValue: "92%",
      quaternaryCount: 0,
    },
    parentLinkCodes: [],
  };
}

function makeHub(overrides?: Partial<StudentHubResponse>): StudentHubResponse {
  return {
    enrolledClasses: makeBaseDashboard().classes,
    assignments: [],
    timetable: [],
    materials: [],
    r2Materials: [],
    announcements: [],
    mistakesSummary: {
      total: 3,
      totalCount: 3,
      unmastered: 1,
      reviewing: 1,
      mastered: 1,
      dueCount: 0,
    },
    dailyActivity: {
      streakDays: 4,
      checkedInToday: true,
      activeDates: ["2026-12-25", "2026-12-24", "2026-12-23", "2026-12-22"],
      dailyGoal: {
        completed: 2,
        total: 2,
        completedAssignmentsToday: 1,
        reviewedMistakesToday: 1,
        dueAssignmentsToday: 0,
        returnedAssignments: 0,
        dueMistakesToday: 0,
      },
    },
    ...overrides,
  };
}

describe("Student FSRS, BKT, Timezone & Motivational Upgrades", () => {
  it("previewMistakeSchedule is deterministic with enableFuzz disabled", () => {
    const now = new Date("2026-12-25T08:00:00.000Z");
    const input = {
      fsrsState: 2,
      fsrsStability: 12.5,
      fsrsDifficulty: 5.2,
      fsrsReps: 4,
      fsrsLapses: 0,
      fsrsScheduledDays: 10,
      fsrsLearningSteps: 0,
      fsrsLastReviewAt: "2026-12-15T08:00:00.000Z",
    };
    const first = previewMistakeSchedule(input, now);
    for (let i = 0; i < 10; i++) {
      const next = previewMistakeSchedule(input, now);
      expect(next).toEqual(first);
    }
  });

  it("getBrowserTimezone returns a non-empty IANA timezone", () => {
    const tz = getBrowserTimezone();
    expect(typeof tz).toBe("string");
    expect(tz.length).toBeGreaterThan(0);
  });

  it("deriveStudentMotivationalStats handles 7-day strip, streak protection, completed goal, and 0/0 empty goal", () => {
    const now = new Date(2026, 11, 25, 10, 0, 0); // 2026-12-25 local
    const labels = { badgeTopSubject: "{subject}之星", badgeConsistent: "坚持之星" };
    const pick = (zh?: string | null) => zh ?? "";

    // 1. Streak protected: yesterday checked in, today not yet
    const protectedHub = makeHub({
      dailyActivity: {
        streakDays: 3,
        checkedInToday: false,
        activeDates: ["2026-12-24", "2026-12-23", "2026-12-22"],
        dailyGoal: {
          completed: 0,
          total: 2,
          completedAssignmentsToday: 0,
          reviewedMistakesToday: 0,
          dueAssignmentsToday: 2,
          returnedAssignments: 0,
          dueMistakesToday: 0,
        },
      },
    });
    const mProtected = deriveStudentMotivationalStats(protectedHub, [], pick, labels, now);
    expect(mProtected.checkedInToday).toBe(false);
    expect(mProtected.streakProtected).toBe(true);
    expect(mProtected.isGoalCompleted).toBe(false);
    expect(mProtected.isEmptyGoal).toBe(false);
    expect(mProtected.last7DaysCheckin).toHaveLength(7);
    expect(mProtected.last7DaysCheckin[6].isToday).toBe(true);
    expect(mProtected.last7DaysCheckin[6].checkedIn).toBe(false);
    expect(mProtected.last7DaysCheckin[5].checkedIn).toBe(true);

    // 2. Empty 0/0 goal switches to positive full ring
    const emptyHub = makeHub({
      dailyActivity: {
        streakDays: 2,
        checkedInToday: true,
        activeDates: ["2026-12-25", "2026-12-24"],
        dailyGoal: {
          completed: 0,
          total: 0,
          completedAssignmentsToday: 0,
          reviewedMistakesToday: 0,
          dueAssignmentsToday: 0,
          returnedAssignments: 0,
          dueMistakesToday: 0,
        },
      },
    });
    const mEmpty = deriveStudentMotivationalStats(emptyHub, [], pick, labels, now);
    expect(mEmpty.isEmptyGoal).toBe(true);
    expect(mEmpty.ratio).toBe(0);

    // 3. Goal completed
    const doneHub = makeHub();
    const mDone = deriveStudentMotivationalStats(doneHub, [], pick, labels, now);
    expect(mDone.isGoalCompleted).toBe(true);
    expect(mDone.ratio).toBe(1);
    expect(mDone.streakProtected).toBe(false);

    // 4. buildLast7DaysCheckin exact dates
    const strip = buildLast7DaysCheckin(["2026-12-25"], now);
    expect(strip[0].dateKey).toBe("2026-12-19");
    expect(strip[6].dateKey).toBe("2026-12-25");
    expect(strip[6].checkedIn).toBe(true);
  });

  it("StudentOverviewPanel renders expand-all button when today has more than 4 classes", () => {
    const todayDow = JS_DAY_TO_DOW[new Date().getDay()] ?? "Mon";
    const sixSlots: StudentTimetableSlot[] = Array.from({ length: 6 }, (_, i) => ({
      id: `slot_${i + 1}`,
      classId: "cls_1",
      className: "九年级一班",
      classNameEn: "Grade 9 Class 1",
      teacherUserId: "tch_1",
      teacherName: "王老师",
      teacherNameEn: "Teacher Wang",
      dayOfWeek: todayDow,
      periodLabel: `第${i + 1}节`,
      startTime: `${String(8 + i).padStart(2, "0")}:00`,
      endTime: `${String(8 + i).padStart(2, "0")}:45`,
      subject: `第${i + 1}节课程`,
      room: `A10${i + 1}`,
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    }));

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(StudentOverviewPanel, {
            dashboard: makeBaseDashboard(),
            hub: makeHub({ timetable: sixSlots }),
            loadingHub: false,
            onRefresh: vi.fn(async () => {}),
            onOpenTab: vi.fn(),
            onOpenAssignment: vi.fn(),
            onStartTutor: vi.fn(),
          }),
        ),
      ),
    );

    expect(html).toContain("展开全部 6 节课");
    expect(html).toContain("第4节课程");
    // Today schedule card before weekly timetable only renders the first 4 slots initially
    const weeklyIdx = html.indexOf("每周课程表");
    const todaySectionHtml = weeklyIdx > 0 ? html.slice(0, weeklyIdx) : html;
    expect(todaySectionHtml).toContain("第4节课程");
    expect(todaySectionHtml).not.toContain("第5节课程");
  });

  it("StudentWorkspace overview header renders 7-day check-in strip and empty-goal encouragement", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(StudentWorkspace, {
            activeTab: "overview",
            dashboard: makeBaseDashboard(),
            aiSettings: createDefaultAISettings(),
            onRefresh: vi.fn(async () => {}),
            onChangeTab: vi.fn(),
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="student-checkin-strip"');
    expect(html).toContain("今日必做已清空");
  });
});
