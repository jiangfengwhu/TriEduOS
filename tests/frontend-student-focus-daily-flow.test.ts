import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  StudentAssignmentDetail,
  StudentEncouragementsResponse,
  StudentHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  evaluateTimetableSchedule,
  parseTimeToMinutes,
  STUDENT_FOCUS_MODE_EVENT,
  STUDENT_FOCUS_MODE_STORAGE_KEY,
} from "../src/client/features/student/shared";
import {
  sortPendingAssignments,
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
    periodLabel: "第 1 节",
    startTime: "08:00",
    endTime: "08:45",
    subject: "语文",
    teacherUserId: "teacher-1",
    teacherName: "王老师",
    room: "202 教室",
    ...overrides,
  } as StudentTimetableSlot;
}

function makeAssignment(
  overrides: Partial<StudentAssignmentDetail> & { id: string; titleZh: string },
): StudentAssignmentDetail {
  return {
    courseId: "course-1",
    courseNameZh: "数学",
    courseNameEn: "Math",
    titleEn: overrides.titleZh,
    descriptionZh: "请认真完成",
    descriptionEn: "Please complete carefully",
    dueAt: "2026-12-30T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    classId: "class-1",
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    assignmentType: "homework",
    questions: [],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
    ...overrides,
  } as StudentAssignmentDetail;
}

function makeWorkspace(): WorkspaceDashboardResponse {
  return {
    school: {
      id: "school-1",
      name: "星辰实验学校",
      nameEn: "Starlight School",
      stage: "middle",
    },
    currentUser: {
      id: "stu-1",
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
      streakDays: 3,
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

describe("学生端日常学习动线精细化升级（专注模式、实时课表高亮、打回置顶与真实零值统计）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("1. 课表时间状态计算与周末诚实空态", () => {
    it("parseTimeToMinutes 正确解析 HH:MM 并拒绝非法时间", () => {
      expect(parseTimeToMinutes("08:30")).toBe(510);
      expect(parseTimeToMinutes("9:05")).toBe(545);
      expect(parseTimeToMinutes("23:59")).toBe(1439);
      expect(parseTimeToMinutes("25:00")).toBeNull();
      expect(parseTimeToMinutes("invalid")).toBeNull();
      expect(parseTimeToMinutes(null)).toBeNull();
    });

    it("工作日精确识别已结束、正在上课（含剩余分钟与进度）及下一节（含倒计时）", () => {
      const slots: StudentTimetableSlot[] = [
        makeSlot({ id: "s1", dayOfWeek: "Mon", periodLabel: "第 1 节", startTime: "08:00", endTime: "08:45", subject: "语文" }),
        makeSlot({ id: "s2", dayOfWeek: "Mon", periodLabel: "第 2 节", startTime: "09:00", endTime: "09:45", subject: "数学" }),
        makeSlot({ id: "s3", dayOfWeek: "Mon", periodLabel: "第 3 节", startTime: "10:00", endTime: "10:45", subject: "英语" }),
        makeSlot({ id: "s4", dayOfWeek: "Tue", periodLabel: "第 1 节", startTime: "08:00", endTime: "08:45", subject: "物理" }),
      ];

      // 2026-12-28 是周一，09:20
      const now = new Date(2026, 11, 28, 9, 20, 0);
      const evaluated = evaluateTimetableSchedule(slots, now);

      expect(evaluated.todayKey).toBe("Mon");
      expect(evaluated.todayLabel).toBe("周一");
      expect(evaluated.isWeekend).toBe(false);
      expect(evaluated.todaySlots.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
      expect(evaluated.ongoingSlot?.id).toBe("s2");
      expect(evaluated.nextSlot?.id).toBe("s3");

      expect(evaluated.slotStatusMap.get("s1")?.phase).toBe("finished");
      expect(evaluated.slotStatusMap.get("s2")).toMatchObject({
        phase: "ongoing",
        label: "正在上课",
        detail: "距下课还有 25 分钟",
        remainingMinutes: 25,
        progressPercent: 44,
      });
      expect(evaluated.slotStatusMap.get("s3")).toMatchObject({
        phase: "next",
        label: "下一节",
        detail: "40 分钟后开始",
        minutesUntilStart: 40,
      });
      expect(evaluated.slotStatusMap.get("s4")?.phase).toBe("other_day");
    });

    it("已取消节次不会误标为正在上课或下一节", () => {
      const slots: StudentTimetableSlot[] = [
        makeSlot({
          id: "s-cancel",
          dayOfWeek: "Mon",
          periodLabel: "第 2 节",
          startTime: "09:00",
          endTime: "09:45",
          subject: "数学",
          overrideType: "cancelled",
        }),
        makeSlot({
          id: "s-next",
          dayOfWeek: "Mon",
          periodLabel: "第 3 节",
          startTime: "10:00",
          endTime: "10:45",
          subject: "英语",
        }),
      ];

      const now = new Date(2026, 11, 28, 9, 15, 0);
      const evaluated = evaluateTimetableSchedule(slots, now);
      expect(evaluated.ongoingSlot).toBeNull();
      expect(evaluated.nextSlot?.id).toBe("s-next");
    });

    it("周末无排课时 todaySlots 为空，不静默回退周一课程，但提供 mondayPreviewSlots", () => {
      const slots: StudentTimetableSlot[] = [
        makeSlot({ id: "mon-1", dayOfWeek: "Mon", periodLabel: "第 1 节", startTime: "08:00", endTime: "08:45", subject: "语文" }),
        makeSlot({ id: "mon-2", dayOfWeek: "Mon", periodLabel: "第 2 节", startTime: "09:00", endTime: "09:45", subject: "数学" }),
      ];

      // 2026-12-27 是周日
      const sunday = new Date(2026, 11, 27, 10, 0, 0);
      const evaluated = evaluateTimetableSchedule(slots, sunday);

      expect(evaluated.todayKey).toBe("Sun");
      expect(evaluated.todayLabel).toBe("周日");
      expect(evaluated.isWeekend).toBe(true);
      expect(evaluated.todaySlots).toEqual([]);
      expect(evaluated.mondayPreviewSlots.map((s) => s.id)).toEqual(["mon-1", "mon-2"]);
    });
  });

  describe("2. 打回重做作业置顶排序与提醒横幅", () => {
    it("sortPendingAssignments 固定将 returned 排在 pending 之前并过滤已提交/已批改作业", () => {
      const list = [
        makeAssignment({ id: "p1", titleZh: "英语短文写作", submissionStatus: "pending" }),
        makeAssignment({ id: "g1", titleZh: "历史随堂测验", submissionStatus: "graded" }),
        makeAssignment({ id: "r1", titleZh: "一元二次方程订正练习", submissionStatus: "returned" }),
        makeAssignment({ id: "s1", titleZh: "物理实验报告", submissionStatus: "submitted" }),
        makeAssignment({ id: "r2", titleZh: "古诗词默写订正", submissionStatus: "returned" }),
        makeAssignment({ id: "p2", titleZh: "化学方程式练习", submissionStatus: "pending" }),
      ];

      const sorted = sortPendingAssignments(list);
      expect(sorted.map((a) => a.id)).toEqual(["r1", "r2", "p1", "p2"]);
    });

    it("StudentOverviewView 存在打回作业与普通待交作业时，仅置顶横幅展示打回作业与立即订正，下方作业便签聚焦普通待交无重复", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 9, 15, 0));

      const hub = makeHub({
        assignments: [
          makeAssignment({ id: "p1", titleZh: "Unit 5 校园科技主题短文写作", submissionStatus: "pending" }),
          makeAssignment({ id: "r1", titleZh: "数学 · 一元二次方程订正练习", submissionStatus: "returned" }),
        ],
        timetable: [
          makeSlot({ id: "mon-2", dayOfWeek: "Mon", periodLabel: "第 2 节", startTime: "09:00", endTime: "09:45", subject: "数学" }),
          makeSlot({ id: "mon-3", dayOfWeek: "Mon", periodLabel: "第 3 节", startTime: "10:00", endTime: "10:45", subject: "英语" }),
        ],
      });

      const html = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub,
          encouragements: null,
          onNavigateTab: () => {},
          onNavigateScheduleSection: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(html).toContain('data-testid="overview-returned-homework-banner"');
      expect(html).toContain("打回待订正");
      expect(html).toContain("数学 · 一元二次方程订正练习");
      expect(html).toContain("立即订正");
      // 同一退回作业标题仅在置顶横幅出现一次，不在下方便签卡重复
      expect(html.split("数学 · 一元二次方程订正练习").length - 1).toBe(1);
      expect(html).not.toContain('data-testid="overview-note-returned-badge"');
      expect(html).not.toContain('data-testid="overview-note-returned-item"');
      expect(html).not.toContain("优先去订正");
      // 下方待交活页作业便签卡聚焦展示普通待交作业
      expect(html).toContain("Unit 5 校园科技主题短文写作");
      expect(html).toContain("去写作业");
      // 实时课表高亮
      expect(html).toContain('data-slot-status="ongoing"');
      expect(html).toContain("正在上课");
      expect(html).toContain('data-slot-status="next"');
      expect(html).toContain("下一节");
    });

    it("StudentOverviewView 仅有打回作业且普通待交清零时，便签卡展示简洁清零提示与查看作业本按钮", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 9, 15, 0));

      const hub = makeHub({
        assignments: [
          makeAssignment({ id: "r1", titleZh: "数学 · 一元二次方程订正练习", submissionStatus: "returned" }),
        ],
      });

      const html = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub,
          encouragements: null,
          onNavigateTab: () => {},
          onNavigateScheduleSection: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(html).toContain('data-testid="overview-returned-homework-banner"');
      expect(html).toContain('data-testid="overview-regular-pending-cleared"');
      expect(html).toContain("普通待交作业已清零，完成上方退回订正即可全部完成");
      expect(html).toContain("查看作业本");
      expect(html).not.toContain("优先去订正");
    });
  });

  describe("3. 真实零值正字打卡与周末空态渲染", () => {
    it("StudentOverviewView 当日完成 0 项与 0 错题/0 作业时真实呈现 0 笔状态，周末显示诚实空态与周一预览入口", () => {
      vi.useFakeTimers();
      // 2026-12-27 周日
      vi.setSystemTime(new Date(2026, 11, 27, 10, 30, 0));

      const hub = makeHub({
        timetable: [
          makeSlot({ id: "mon-1", dayOfWeek: "Mon", periodLabel: "第 1 节", startTime: "08:00", endTime: "08:45", subject: "语文" }),
        ],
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

      expect(html).toContain('data-count="0"');
      expect(html).toContain('data-testid="student-daily-tally-zero"');
      expect(html).toContain("今日 0 笔 · 完成首项点亮");
      expect(html).toContain('data-testid="overview-due-mistakes-zero"');
      expect(html).toContain('data-testid="overview-pending-assignments-zero"');
      expect(html).toContain('data-testid="overview-schedule-empty-state"');
      expect(html).toContain("今日周末无排课（周日）");
      expect(html).toContain('data-testid="overview-preview-monday-btn"');
      expect(html).toContain("预览周一课表");
      expect(html).not.toContain('data-testid="overview-monday-preview-list"');
    });

    it("StudentOverviewView 完成 1 项后点亮 1 笔而非 0 笔空态", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 10, 0, 0));

      const hub = makeHub({
        dailyActivity: {
          streakDays: 4,
          dailyGoal: {
            completed: 1,
            total: 3,
            dueMistakesToday: 0,
          },
        } as StudentHubResponse["dailyActivity"],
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

      expect(html).toContain('data-count="1"');
      expect(html).toContain("今日已点亮 1 笔");
      expect(html).not.toContain('data-testid="student-daily-tally-zero"');
    });

    it("StudentScheduleNoticesView 高亮今天列与正在上课/下一节，且表扬 0 笔真实渲染", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 28, 9, 15, 0));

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
              makeSlot({ id: "mon-2", dayOfWeek: "Mon", periodLabel: "第 2 节", startTime: "09:00", endTime: "09:45", subject: "数学" }),
              makeSlot({ id: "mon-3", dayOfWeek: "Mon", periodLabel: "第 3 节", startTime: "10:00", endTime: "10:45", subject: "英语" }),
            ],
            announcements: [],
            encouragements,
          }),
        }),
      );

      expect(html).toContain('data-testid="timetable-head-Mon"');
      expect(html).toContain('data-today-column="true"');
      expect(html).toContain("今天");
      expect(html).toContain('data-testid="timetable-slot-mon-2"');
      expect(html).toContain('data-slot-status="ongoing"');
      expect(html).toContain('data-testid="timetable-slot-mon-3"');
      expect(html).toContain('data-slot-status="next"');
      expect(html).toContain('data-testid="sched-praise-tally-zero"');
      expect(html).toContain("本周 0 笔");
      expect(html).toContain('data-testid="student-announcements-section"');
      expect(html).toContain('data-testid="student-encouragement-wall"');
    });
  });

  describe("4. 全局专注模式契约、公告/鼓励墙语义化锚点与零值钳制彻底清除回归", () => {
    it("StudentWorkbench、StudentOverviewView 与 StudentScheduleNoticesView 完整接线 announcements 与 encouragements 语义化锚点", () => {
      const sharedSrc = readClient("features/student/shared.tsx");
      const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const overviewSrc = readClient("features/student/StudentOverviewView.tsx");
      const scheduleSrc = readClient("features/student/StudentScheduleNoticesView.tsx");

      expect(sharedSrc).toContain('export type StudentScheduleSection = "timetable" | "announcements" | "encouragements"');
      expect(wbSrc).toContain("handleNavigateScheduleSection");
      expect(wbSrc).toContain("pendingScheduleSection");
      expect(wbSrc).toContain("onNavigateScheduleSection={handleNavigateScheduleSection}");
      expect(wbSrc).toContain("sectionFocus={pendingScheduleSection}");

      expect(overviewSrc).toContain('onNavigateScheduleSection("announcements")');
      expect(overviewSrc).toContain('onNavigateScheduleSection("encouragements")');

      expect(scheduleSrc).toContain("announcementsSectionRef");
      expect(scheduleSrc).toContain('data-testid="student-announcements-section"');
      expect(scheduleSrc).toContain("getScrollBehavior(node)");
    });
    it("AppShell 与 StudentWorkbench 完整接线专注模式开关、持久化、退出按钮与通知条降噪", () => {
      const appShellSrc = readClient("features/shell/AppShell.tsx");
      const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
      const overviewSrc = readClient("features/student/StudentOverviewView.tsx");
      const mistakesSrc = readClient("features/student/StudentMistakesView.tsx");
      const scheduleSrc = readClient("features/student/StudentScheduleNoticesView.tsx");

      expect(appShellSrc).toContain(STUDENT_FOCUS_MODE_STORAGE_KEY);
      expect(appShellSrc).toContain(STUDENT_FOCUS_MODE_EVENT);
      expect(appShellSrc).toContain('data-testid="app-shell-exit-focus-btn"');
      expect(appShellSrc).toContain("setSidebarOpen(false)");
      expect(appShellSrc).toContain("!isFocusModeActive && item.badge");

      expect(wbSrc).not.toContain('data-testid="student-workbench-utility-bar"');
      expect(wbSrc).toContain("topNotification && topNotificationAction && !focusMode");
      expect(wbSrc).toContain("onEnterFocusMode");
      expect(wbSrc).toContain("handleToggleFocusMode");

      // 确保三处 Tally 均已彻底移除 Math.max(1, ...) 钳制
      expect(overviewSrc).not.toContain("Math.max(1, dailyGoal.completed)");
      expect(mistakesSrc).not.toContain("Math.max(1, reviewedToday)");
      expect(scheduleSrc).not.toContain("Math.max(1, encouragements?.weeklyPraiseCount");
    });
  });
});
