import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  StudentEncouragementsResponse,
  StudentHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  evaluateTimetableSchedule,
  selectTodayTimetableWindow,
} from "../src/client/features/student/shared";
import {
  claimDailyGoalCelebration,
  formatLocalDateKey,
  getDailyGoalCelebrationStorageKey,
  StudentOverviewView,
} from "../src/client/features/student/StudentOverviewView";
import { StudentScheduleNoticesView } from "../src/client/features/student/StudentScheduleNoticesView";
import { SandboxProvider } from "../src/client/core";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeSlot(overrides: Partial<StudentTimetableSlot> & { id: string }): StudentTimetableSlot {
  return {
    classId: "class-1",
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    dayOfWeek: "Mon",
    periodLabel: "第1节 / P1",
    startTime: "08:00",
    endTime: "08:45",
    subject: "语文",
    teacherUserId: "teacher-1",
    teacherName: "王老师",
    room: "202 教室",
    ...overrides,
  } as StudentTimetableSlot;
}

function makeEightPeriodDay(dayOfWeek: StudentTimetableSlot["dayOfWeek"] = "Mon"): StudentTimetableSlot[] {
  return [
    makeSlot({ id: "p1", dayOfWeek, periodLabel: "第 1 节", startTime: "08:00", endTime: "08:45", subject: "语文" }),
    makeSlot({ id: "p2", dayOfWeek, periodLabel: "第 2 节", startTime: "08:55", endTime: "09:40", subject: "数学" }),
    makeSlot({ id: "p3", dayOfWeek, periodLabel: "第 3 节", startTime: "10:00", endTime: "10:45", subject: "英语" }),
    makeSlot({ id: "p4", dayOfWeek, periodLabel: "第 4 节", startTime: "10:55", endTime: "11:40", subject: "物理" }),
    makeSlot({ id: "p5", dayOfWeek, periodLabel: "第 5 节", startTime: "14:00", endTime: "14:45", subject: "化学" }),
    makeSlot({ id: "p6", dayOfWeek, periodLabel: "第 6 节", startTime: "14:55", endTime: "15:40", subject: "生物" }),
    makeSlot({ id: "p7", dayOfWeek, periodLabel: "第 7 节", startTime: "15:50", endTime: "16:35", subject: "历史" }),
    makeSlot({ id: "p8", dayOfWeek, periodLabel: "第 8 节", startTime: "16:45", endTime: "17:30", subject: "地理" }),
  ];
}

function makeWorkspace(userId = "stu-1"): WorkspaceDashboardResponse {
  return {
    school: {
      id: "school-1",
      name: "星辰实验学校",
      nameEn: "Starlight School",
      stage: "middle",
    },
    currentUser: {
      id: userId,
      email: "zhang@trieduos.edu",
      displayName: "张宇涵",
      role: "student",
      classId: "class-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
    },
    assignments: [],
    announcements: [],
    metrics: [],
  } as unknown as WorkspaceDashboardResponse;
}

function makeHub(overrides: Partial<StudentHubResponse> = {}): StudentHubResponse {
  return {
    enrolledClasses: [
      {
        id: "class-1",
        className: "初中八年级（2）班",
        classNameEn: "Grade 8 Class 2",
      },
    ],
    assignments: [],
    announcements: [],
    timetable: [],
    mistakesSummary: {
      total: 0,
      unmastered: 0,
      dueCount: 0,
      mastered: 0,
    },
    dailyActivity: {
      streakDays: 0,
      dailyGoal: {
        completed: 0,
        total: 3,
        dueMistakesToday: 0,
      },
    },
    knowledgeMastery: {
      nodes: [],
    },
    ...overrides,
  } as unknown as StudentHubResponse;
}

describe("学生端响应式五日周课表、时间感知今日摘要与正向打卡反馈", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("1. 桌面端完整五日周课表响应式布局", () => {
    it("StudentScheduleNoticesView 在 lg+ 启用等宽 table-fixed 且移除课程单元格 min-w-36 限制，同时保留 ScrollCueContainer 窄屏横向滑动", () => {
      vi.useFakeTimers();
      // 2026-12-25 周五 09:30
      vi.setSystemTime(new Date(2026, 11, 25, 9, 30, 0));

      const encouragements = {
        totalPraiseCount: 0,
        weeklyPraiseCount: 0,
        totalFlowerCount: 0,
        totalEncouragementCount: 0,
        highlights: [],
        recentEncouragements: [],
      } as unknown as StudentEncouragementsResponse;

      const html = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(StudentScheduleNoticesView, {
            timetable: [
              makeSlot({ id: "mon-1", dayOfWeek: "Mon", periodLabel: "第1节 / P1", startTime: "08:30", endTime: "09:15", subject: "数学 / Mathematics" }),
              makeSlot({ id: "fri-2", dayOfWeek: "Fri", periodLabel: "第2节 / P2", startTime: "09:25", endTime: "10:10", subject: "数学测验 / Math Quiz" }),
            ],
            announcements: [],
            encouragements,
          }),
        }),
      );

      expect(html).toContain('data-slot="scroll-cue-container"');
      expect(html).toContain("lg:w-full lg:table-fixed");
      expect(html).toContain("min-w-36 align-top lg:min-w-0");
      expect(html).toContain('data-testid="timetable-head-Fri"');
      expect(html).toContain('data-today-column="true"');
      expect(html).toContain('data-testid="timetable-slot-fri-2"');
    });
  });

  describe("2. 时间感知今日课表窗口（selectTodayTimetableWindow）", () => {
    it("当日课程不超过 4 节时完整返回", () => {
      const slots = makeEightPeriodDay("Mon").slice(0, 3);
      const evaluated = evaluateTimetableSchedule(slots, new Date(2026, 11, 28, 9, 0, 0));
      expect(selectTodayTimetableWindow(evaluated, 4).map((s) => s.id)).toEqual(["p1", "p2", "p3"]);
    });

    it("上午第 2 节进行中时，以第 2 节为锚点返回第 2 至第 5 节", () => {
      const slots = makeEightPeriodDay("Mon");
      const evaluated = evaluateTimetableSchedule(slots, new Date(2026, 11, 28, 9, 10, 0));
      expect(evaluated.ongoingSlot?.id).toBe("p2");
      expect(selectTodayTimetableWindow(evaluated, 4).map((s) => s.id)).toEqual(["p2", "p3", "p4", "p5"]);
    });

    it("下午第 6 节课间（下一节为第 6 节）尾部不足 4 节时向前补齐，返回第 5 至第 8 节", () => {
      const slots = makeEightPeriodDay("Mon");
      const evaluated = evaluateTimetableSchedule(slots, new Date(2026, 11, 28, 14, 50, 0));
      expect(evaluated.ongoingSlot).toBeNull();
      expect(evaluated.nextSlot?.id).toBe("p6");
      expect(selectTodayTimetableWindow(evaluated, 4).map((s) => s.id)).toEqual(["p5", "p6", "p7", "p8"]);
    });

    it("全天课程结束后（无 ongoingSlot / nextSlot）返回最后 4 节", () => {
      const slots = makeEightPeriodDay("Mon");
      const evaluated = evaluateTimetableSchedule(slots, new Date(2026, 11, 28, 18, 30, 0));
      expect(evaluated.ongoingSlot).toBeNull();
      expect(evaluated.nextSlot).toBeNull();
      expect(selectTodayTimetableWindow(evaluated, 4).map((s) => s.id)).toEqual(["p5", "p6", "p7", "p8"]);
    });

    it("StudentOverviewView 在下午第 6 节前后渲染下午 4 节窗口并在标题旁提示「显示 4 / 8 节」", () => {
      vi.useFakeTimers();
      // 2026-12-28 周一 15:10（第 6 节生物正在上课）
      vi.setSystemTime(new Date(2026, 11, 28, 15, 10, 0));

      const hub = makeHub({
        timetable: makeEightPeriodDay("Mon"),
      });

      const html = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub,
          encouragements: null,
          onNavigateTab: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(html).toContain('data-testid="overview-today-schedule-window-count"');
      expect(html).toContain("显示 4 / 8 节");
      expect(html).toContain('data-testid="overview-today-slot-p5"');
      expect(html).toContain('data-testid="overview-today-slot-p6"');
      expect(html).toContain('data-testid="overview-today-slot-p7"');
      expect(html).toContain('data-testid="overview-today-slot-p8"');
      expect(html).not.toContain('data-testid="overview-today-slot-p1"');
    });
  });

  describe("3. 零天起跑徽章与 100% 达标单日去重庆祝微反馈", () => {
    it("streakDays === 0 时展示「今日开启连续自习」鼓励徽章；> 0 时继续展示「连续自习 N 天」", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 10, 0, 0));

      const zeroHtml = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub: makeHub({
            dailyActivity: {
              streakDays: 0,
              dailyGoal: { completed: 0, total: 3, dueMistakesToday: 0 },
            } as StudentHubResponse["dailyActivity"],
          }),
          encouragements: null,
          onNavigateTab: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(zeroHtml).toContain('data-testid="student-streak-start-badge"');
      expect(zeroHtml).toContain("今日开启连续自习");
      expect(zeroHtml).not.toContain('data-testid="student-streak-badge"');

      const activeHtml = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub: makeHub({
            dailyActivity: {
              streakDays: 5,
              dailyGoal: { completed: 1, total: 3, dueMistakesToday: 0 },
            } as StudentHubResponse["dailyActivity"],
          }),
          encouragements: null,
          onNavigateTab: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(activeHtml).toContain('data-testid="student-streak-badge"');
      expect(activeHtml).toContain("连续自习 5 天");
      expect(activeHtml).not.toContain('data-testid="student-streak-start-badge"');
    });

    it("dailyGoalPercent === 100 时渲染「今日已达成」徽标与顶部自习印章达标高亮", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 10, 0, 0));

      const achievedHtml = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub: makeHub({
            dailyActivity: {
              streakDays: 0,
              dailyGoal: { completed: 3, total: 3, dueMistakesToday: 0 },
            } as StudentHubResponse["dailyActivity"],
          }),
          encouragements: null,
          onNavigateTab: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(achievedHtml).toContain('data-testid="student-daily-goal-achieved-badge"');
      expect(achievedHtml).toContain("今日已达成");
      expect(achievedHtml).toContain('data-testid="student-study-seal-wrap"');
      expect(achievedHtml).toContain('data-goal-achieved="true"');
      expect(achievedHtml).toContain("已完成 3 / 3 项（100%）");
    });

    it("claimDailyGoalCelebration 按自然日 + 用户维度本地去重，同日刷新不重复触发，跨日/跨用户独立触发", () => {
      const store = new Map<string, string>();
      const fakeStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      };

      const day1 = new Date(2026, 11, 28, 15, 0, 0);
      const day2 = new Date(2026, 11, 29, 9, 0, 0);
      expect(formatLocalDateKey(day1)).toBe("2026-12-28");
      expect(getDailyGoalCelebrationStorageKey(day1, "stu-1")).toBe(
        "trieduos:daily-goal-celebrated:2026-12-28:stu-1",
      );

      expect(claimDailyGoalCelebration(day1, "stu-1", fakeStorage)).toBe(true);
      expect(claimDailyGoalCelebration(day1, "stu-1", fakeStorage)).toBe(false);
      // 不同用户同一天独立触发
      expect(claimDailyGoalCelebration(day1, "stu-2", fakeStorage)).toBe(true);
      expect(claimDailyGoalCelebration(day1, "stu-2", fakeStorage)).toBe(false);
      // 同一用户次日独立触发
      expect(claimDailyGoalCelebration(day2, "stu-1", fakeStorage)).toBe(true);
    });

    it("tri-edu-theme.css 为 .student-goal-celebrate-pulse 提供 prefers-reduced-motion 与 [data-motion='reduced'] 静态降级", () => {
      const css = readClient("styles/tri-edu-theme.css");
      expect(css).toContain(".student-goal-celebrate-pulse");
      expect(css).toMatch(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.student-goal-celebrate-pulse[\s\S]*animation:\s*none;/,
      );
      expect(css).toMatch(
        /\[data-motion="reduced"\]\s*\.student-goal-celebrate-pulse\s*\{[\s\S]*animation:\s*none;/,
      );
    });
  });
});
