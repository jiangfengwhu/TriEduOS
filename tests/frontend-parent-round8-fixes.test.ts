import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  HomeSchoolContactTeacher,
  LeaveRequest,
  LinkedChildSummary,
  ParentChildHubResponse,
  StudentTimetableSlot,
  TimetableDateOverride,
} from "../src/shared/types";
import type { ParentWeeklyReportWithChecklist } from "../src/client/api";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { I18nProvider } from "../src/client/i18n/context";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentWeeklyReportView } from "../src/client/features/parent/ParentWeeklyReportView";
import { ParentTimetableNoticesView } from "../src/client/features/parent/ParentTimetableNoticesView";
import { ParentMessagesView } from "../src/client/features/parent/ParentMessagesView";

const ROOT = resolve(__dirname, "..");

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf-8");
}

function makeChild(): LinkedChildSummary {
  return {
    studentId: "stu_gm",
    displayName: "林小满",
    displayNameEn: "Xiaoman Lin",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    relationship: "mother",
    attendanceRate: 100,
    averageScore: 0,
    completedAssignments: 0,
    totalAssignments: 0,
  };
}

function makeTimetableHub(): ParentChildHubResponse {
  const baseSlots: StudentTimetableSlot[] = [
    {
      id: "slot-mon-1",
      classId: "cls-1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      teacherUserId: "u_gm",
      teacherName: "GM",
      teacherNameEn: "GM",
      dayOfWeek: "Mon",
      periodLabel: "第1节",
      startTime: "08:00",
      endTime: "08:45",
      subject: "数学",
      room: "A-305",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "slot-thu-3",
      classId: "cls-1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      teacherUserId: "u_gm",
      teacherName: "GM",
      teacherNameEn: "GM",
      dayOfWeek: "Thu",
      periodLabel: "第3节",
      startTime: "10:00",
      endTime: "10:45",
      subject: "物理",
      room: "Lab-302",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "slot-fri-2",
      classId: "cls-1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      teacherUserId: "u_gm",
      teacherName: "GM",
      teacherNameEn: "GM",
      dayOfWeek: "Fri",
      periodLabel: "第2节",
      startTime: "09:00",
      endTime: "09:45",
      subject: "体育",
      room: "操场",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
  ];

  const overrides: TimetableDateOverride[] = [
    {
      id: "ov-thu-3",
      schoolId: "sch-1",
      classId: "cls-1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      baseSlotId: "slot-thu-3",
      overrideDate: "2026-12-24",
      overrideType: "reschedule",
      teacherUserId: "u_gm",
      teacherName: "GM",
      teacherNameEn: "GM",
      periodLabel: "第3节",
      startTime: "10:00",
      endTime: "10:45",
      subject: "物理",
      room: "Lab-302",
      reason: "实验课调至周四第 3 节",
      createdBy: "u_gm",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    },
    {
      id: "ov-fri-2",
      schoolId: "sch-1",
      classId: "cls-1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      baseSlotId: "slot-fri-2",
      overrideDate: "2026-12-25",
      overrideType: "cancelled",
      teacherUserId: "u_gm",
      teacherName: "GM",
      teacherNameEn: "GM",
      periodLabel: "第2节",
      startTime: "09:00",
      endTime: "09:45",
      subject: "体育",
      room: "操场",
      reason: "雨天停课",
      createdBy: "u_gm",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    },
  ];

  return {
    child: makeChild(),
    todayDateKey: "2026-12-24",
    enrolledClasses: [
      {
        id: "cls-1",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        subject: "数学",
        stage: "middle",
        gradeLevel: 8,
        academicYear: "2026-2027",
        studentCount: 36,
      },
    ],
    attendanceSummary: { total: 10, present: 10, late: 0, absent: 0, excused: 0, rate: 100 },
    attendanceRecords: [],
    assignmentSummary: {
      total: 0,
      completed: 0,
      graded: 0,
      pending: 0,
      averageScore: null,
    },
    assignments: [],
    mistakesSummary: {
      total: 0,
      mastered: 0,
      reviewing: 0,
      unmastered: 0,
      masteryRate: 0,
      bySubject: [],
    },
    announcements: [
      {
        id: "ann-1",
        classId: "cls-1",
        audience: "all",
        priority: "normal",
        authorId: "u_gm",
        authorName: "GM",
        authorNameEn: "GM",
        titleZh: "家长会通知",
        titleEn: "Parent Conference Notice",
        bodyZh: "请家长本周五下午 15:00 参会。",
        bodyEn: "Please attend at 15:00 this Friday.",
        isPinned: true,
        publishedAt: "2026-12-24T08:00:00Z",
      },
      {
        id: "ann-2",
        classId: "cls-1",
        audience: "all",
        priority: "normal",
        authorId: "u_gm",
        authorName: "GM",
        authorNameEn: "GM",
        titleZh: "冬季校服穿着提示",
        titleEn: "Winter Uniform Reminder",
        bodyZh: "气温下降，请提醒孩子添衣保暖。",
        bodyEn: "Temperature drops, please dress warmly.",
        isPinned: false,
        publishedAt: "2026-12-24T09:00:00Z",
      },
    ],
    timetable: baseSlots,
    timetableOverrides: overrides,
    classroomHighlights: {
      weeklyPraiseCount: 1,
      todayPraiseCount: 1,
      totalFlowerCount: 2,
      items: [],
    },
    timeline: [],
  };
}

function makeLeaveRequests(): LeaveRequest[] {
  return [
    {
      id: "lr-approved",
      schoolId: "sch-1",
      classId: "cls-1",
      studentId: "stu_gm",
      parentId: "u_parent",
      leaveType: "sick",
      startDate: "2026-12-21",
      endDate: "2026-12-21",
      durationSlot: "morning",
      reason: "复诊检查",
      attachmentKey: "",
      attachmentName: "",
      status: "approved",
      reviewerId: "u_gm",
      reviewNote: "祝早日康复",
      reviewedAt: "2026-12-20T09:00:00Z",
      createdAt: "2026-12-20T08:00:00Z",
      updatedAt: "2026-12-20T09:00:00Z",
    },
    {
      id: "lr-pending",
      schoolId: "sch-1",
      classId: "cls-1",
      studentId: "stu_gm",
      parentId: "u_parent",
      leaveType: "personal",
      startDate: "2026-12-26",
      endDate: "2026-12-26",
      durationSlot: "full_day",
      reason: "家中急事",
      attachmentKey: "",
      attachmentName: "",
      status: "pending",
      reviewerId: null,
      reviewNote: "",
      reviewedAt: null,
      createdAt: "2026-12-24T08:00:00Z",
      updatedAt: "2026-12-24T08:00:00Z",
    },
  ];
}

function makeWeeklyReport(): ParentWeeklyReportWithChecklist {
  return {
    id: "rep-r8",
    studentUserId: "stu_gm",
    parentUserId: "u_parent",
    locale: "zh-CN",
    weekStart: "2026-12-21",
    weekEnd: "2026-12-27",
    title: "林小满第 17 周成长周报",
    summary: "本周节奏平稳。",
    highlights: ["数学课表现积极"],
    weakPoints: [],
    studyHabits: ["每日睡前阅读"],
    parentTips: ["多给予肯定"],
    metricsSnapshot: {
      attendanceRate: 1,
      presentCount: 5,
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
    aiProvider: null,
    aiModel: null,
    usedFallback: false,
    createdAt: "2026-12-24",
    checklistState: [],
  };
}

function makeTeacherContact(): HomeSchoolContactTeacher {
  return {
    teacherId: "u_gm",
    displayName: "GM",
    displayNameEn: "GM",
    email: "gm@test.edu",
    classId: "cls-1",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    subjects: ["数学", "物理"],
    unreadCount: 0,
    lastMessagePreview: "家长您好，本周实验课调整至周四第 3 节。",
    lastMessageAt: "2026-12-24T09:00:00Z",
  };
}

describe("第 8 轮家长端实机体验 5 项缺陷回归防护", () => {
  it("1. 家长端周课表展示真实教师姓名且调代课/停课使用 12px 语义中英文徽章（无 SHIFT/CANCEL 微缩印章）", () => {
    const child = makeChild();
    const hub = makeTimetableHub();
    const leaves = makeLeaveRequests();

    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: child,
            hub,
            leaveRequests: leaves,
          }),
        }),
      }),
    );

    // 真实教师姓名 GM 展示且不再回退为「任课老师」
    expect(zhHtml).toContain("GM");
    expect(zhHtml).not.toContain("任课老师");

    // 12px 语义徽章替换微缩 SHIFT/CANCEL 红点印章
    expect(zhHtml).toContain('data-testid="parent-timetable-override-badge-slot-thu-3"');
    expect(zhHtml).toContain("已调代课");
    expect(zhHtml).toContain('data-testid="parent-timetable-override-badge-slot-fri-2"');
    expect(zhHtml).toContain("已停课");
    expect(zhHtml).not.toContain('data-stamp="SHIFT"');
    expect(zhHtml).not.toContain('data-stamp="CANCEL"');
    expect(zhHtml).not.toContain('data-stamp="SUB"');

    // 周课表与请假审批中文印章
    expect(zhHtml).toContain('data-stamp="周课表"');
    expect(zhHtml).toContain('data-stamp="已批准"');
    expect(zhHtml).toContain('data-stamp="待审批"');
    expect(zhHtml).not.toContain('data-stamp="WEEKLY"');
    expect(zhHtml).not.toContain('data-stamp="APPROVED"');
    expect(zhHtml).not.toContain('data-stamp="PENDING"');

    const enHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "en",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: child,
            hub,
            leaveRequests: leaves,
          }),
        }),
      }),
    );

    expect(enHtml).toContain("Shifted");
    expect(enHtml).toContain("Cancelled");
    expect(enHtml).toContain('data-stamp="WEEKLY"');
    expect(enHtml).toContain('data-stamp="APPROVED"');
    expect(enHtml).toContain('data-stamp="PENDING"');
  });

  it("2. 成长周报空态文案不再引导不存在的「生成新一期周报」按钮，且页眉印章双语化、核心纸面为素纸", () => {
    const child = makeChild();
    const report = makeWeeklyReport();

    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: child,
            reports: [report],
          }),
        }),
      }),
    );

    expect(zhHtml).not.toContain("生成新一期周报");
    expect(zhHtml).toContain("孩子完成本周各科作业或测验后，将在此自动汇总各学科真实进度，无需手动操作。");
    expect(zhHtml).toContain(">周报</text>");
    expect(zhHtml).toContain('data-stamp="已归档"');
    expect(zhHtml).not.toContain('data-stamp="PRINTED"');
    expect(zhHtml).not.toContain('data-rules="ruled"');
    expect(zhHtml).not.toContain('data-rules="index"');

    const enHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "en",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: child,
            reports: [report],
          }),
        }),
      }),
    );

    expect(enHtml).toContain('data-stamp="PRINTED"');
  });

  it("3. 伴学手账表扬便签墙印章中英文映射、素纸面切换与「待回执班级通知」全宽自适应网格", () => {
    const child = makeChild();
    const hub = makeTimetableHub();

    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentOverviewView, {
            workspace: null,
            activeChild: child,
            hub,
            onNavigateTab: () => {},
          }),
        }),
      }),
    );

    expect(zhHtml).not.toContain('data-rules="ruled"');
    expect(zhHtml).not.toContain('data-rules="index"');
    expect(zhHtml).toContain('data-testid="parent-overview-notices-card"');
    expect(zhHtml).toContain("max-w-none");
    expect(zhHtml).toContain("md:grid-cols-2");

    // 源码级确认 STAR 印章接入 isEn 双语映射
    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    expect(overviewSrc).toContain('text={isEn ? "STAR" : "表扬"}');
    expect(overviewSrc).not.toContain('text="STAR"');
  });

  it("4. 家校信箱页眉印章中英文映射、素纸面切换与会话自动滚底", () => {
    const child = makeChild();
    const teacher = makeTeacherContact();

    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentMessagesView, {
            activeChild: child,
            currentUserId: "u_parent",
            teachers: [teacher],
          }),
        }),
      }),
    );

    expect(zhHtml).toContain('data-stamp="家校信箱"');
    expect(zhHtml).not.toContain('data-stamp="LETTERBOX"');
    expect(zhHtml).not.toContain('data-rules="ruled"');

    const enHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "en",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentMessagesView, {
            activeChild: child,
            currentUserId: "u_parent",
            teachers: [teacher],
          }),
        }),
      }),
    );

    expect(enHtml).toContain('data-stamp="LETTERBOX"');

    // 验证自动滚底机制与切换教师状态重置
    const scrollerSrc = readClient("features/messaging/MessageTimelineBubbleList.tsx");
    expect(scrollerSrc).toContain("initialScrolledForThreadRef.current = false");
    expect(scrollerSrc).toContain("scrollViewportToBottom(false)");
    const messagesSrc = readClient("features/parent/ParentMessagesView.tsx");
    expect(messagesSrc).toContain("key={`${activeChild.studentId}:${selectedTeacher.teacherId}`}");
  });

  it("5. 课本原文只读参考及家长端全部页面均无 rules=\"ruled\"，且课本卡片消除多余底部高度留白", () => {
    const files = [
      "features/parent/ParentOverviewView.tsx",
      "features/parent/ParentWeeklyReportView.tsx",
      "features/parent/ParentTimetableNoticesView.tsx",
      "features/parent/ParentMessagesView.tsx",
      "features/parent/ParentTextbooksView.tsx",
      "features/parent/shared.tsx",
    ];
    for (const rel of files) {
      const src = readClient(rel);
      expect(src, `${rel} should not use rules="ruled"`).not.toContain('rules="ruled"');
    }

    const textbooksSrc = readClient("features/parent/ParentTextbooksView.tsx");
    expect(textbooksSrc).toContain('rules="none"');
    expect(textbooksSrc).toContain("min-h-0");
    expect(textbooksSrc).toContain('text={isEn ? "READ ONLY" : "只读参考"}');
  });
});
