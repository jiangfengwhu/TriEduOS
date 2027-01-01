import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  HomeSchoolContactTeacher,
  LinkedChildSummary,
  ParentChildHubResponse,
  StudentTimetableSlot,
  TimetableDateOverride,
} from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { I18nProvider } from "../src/client/i18n/context";
import {
  formatTimetablePeriod,
  formatTimetableSubject,
  normalizeTimetablePeriod,
} from "../src/client/lib/timetable-format";
import {
  ParentTimetableNoticesView,
  resolveDefaultTimetableWeekday,
} from "../src/client/features/parent/ParentTimetableNoticesView";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentMessagesView } from "../src/client/features/parent/ParentMessagesView";
import {
  PARENT_UNLINKED_LINK_CODE_INPUT_ID,
  PARENT_UNLINKED_LINK_INPUT_ID_PREFIX,
  ParentUnlinkedGuide,
} from "../src/client/features/parent/shared";

const CLIENT_ROOT = path.resolve(process.cwd(), "src/client");
const readClient = (relPath: string) => readFileSync(path.join(CLIENT_ROOT, relPath), "utf8");

function makeChild(): LinkedChildSummary {
  return {
    studentId: "stu-1",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    relationship: "mother",
    attendanceRate: 98,
    averageScore: 91,
    completedAssignments: 19,
    totalAssignments: 20,
  };
}

function makeTimetableSlots(): StudentTimetableSlot[] {
  return [
    {
      id: "slot-mon-1",
      classId: "cls-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
      teacherUserId: "t-1",
      teacherName: "林梅老师",
      teacherNameEn: "Ms. Lin",
      dayOfWeek: "Mon",
      periodLabel: "第1节 / P1",
      startTime: "08:30",
      endTime: "09:15",
      subject: "数学 / Mathematics",
      room: "B-204",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "slot-fri-1",
      classId: "cls-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
      teacherUserId: "t-1",
      teacherName: "林梅老师",
      teacherNameEn: "Ms. Lin",
      dayOfWeek: "Fri",
      periodLabel: "第1节 / P1",
      startTime: "08:30",
      endTime: "09:15",
      subject: "数学 / Mathematics",
      room: "B-204",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "slot-fri-2",
      classId: "cls-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
      teacherUserId: "t-1",
      teacherName: "林梅老师",
      teacherNameEn: "Ms. Lin",
      dayOfWeek: "Fri",
      periodLabel: "第2节 / P2",
      startTime: "09:25",
      endTime: "10:10",
      subject: "数学测验",
      room: "B-204",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "slot-fri-3",
      classId: "cls-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
      teacherUserId: "t-1",
      teacherName: "林梅老师",
      teacherNameEn: "Ms. Lin",
      dayOfWeek: "Fri",
      periodLabel: "第3节 / P3",
      startTime: "10:15",
      endTime: "11:00",
      subject: "物理 / Physics",
      room: "Lab-302",
      note: "",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
  ];
}

function makeHub(todayDateKey = "2027-01-01"): ParentChildHubResponse {
  const overrides: TimetableDateOverride[] = [
    {
      id: "ovr-fri-3",
      schoolId: "sch-1",
      classId: "cls-1",
      className: "初中八年级（2）班",
      classNameEn: "Grade 8 Class 2",
      baseSlotId: "slot-fri-3",
      overrideDate: "2027-01-01",
      overrideType: "substitute",
      teacherUserId: "t-2",
      teacherName: "王老师",
      teacherNameEn: "Mr. Wang",
      periodLabel: "第3节 / P3",
      startTime: "10:15",
      endTime: "11:00",
      subject: "物理 / Physics",
      room: "Lab-302",
      reason: "王老师代课",
      createdBy: "t-1",
      createdAt: "2026-12-31T08:00:00Z",
      updatedAt: "2026-12-31T08:00:00Z",
    },
  ];

  return {
    child: makeChild(),
    todayDateKey,
    enrolledClasses: [
      {
        id: "cls-1",
        className: "初中八年级（2）班",
        classNameEn: "Grade 8 Class 2",
        subject: "数学",
        stage: "middle",
        gradeLevel: 8,
        academicYear: "2026-2027",
        studentCount: 36,
      },
    ],
    attendanceSummary: { total: 10, present: 9, late: 1, absent: 0, excused: 0, rate: 90 },
    attendanceRecords: [
      {
        id: "att-1",
        classId: "cls-1",
        studentId: "stu-1",
        studentName: "张宇涵",
        studentNameEn: "Yuhan Zhang",
        recordDate: todayDateKey,
        status: "late",
        noteZh: "迟到 5 分钟",
        noteEn: "Late by 5 minutes",
      },
    ],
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
        authorId: "t-1",
        authorName: "林梅老师",
        authorNameEn: "Ms. Lin",
        titleZh: "周五实验课安全提醒",
        titleEn: "Friday Lab Safety Reminder",
        bodyZh: "请带好实验记录本",
        bodyEn: "Please bring your lab notebook.",
        isPinned: false,
        publishedAt: `${todayDateKey}T07:00:00Z`,
      },
    ],
    timetable: makeTimetableSlots(),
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

function makeTeacher(): HomeSchoolContactTeacher {
  return {
    teacherId: "t-1",
    displayName: "林梅老师",
    displayNameEn: "Ms. Lin",
    email: "lin@test.edu",
    classId: "cls-1",
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    subjects: ["数学"],
    unreadCount: 1,
    lastMessagePreview: "本周表现很棒",
    lastMessageAt: "2027-01-01T08:00:00Z",
  };
}

describe("移动端今日日视图课表、双语归一化与全链路触控打磨", () => {
  it("1. 共享双语课表格式化工具正确按语言归一化节次与学科，并保留自定义文本", () => {
    expect(normalizeTimetablePeriod("第1节 / P1", "zh-CN")).toEqual({
      key: "period:1",
      label: "第1节",
      periodNumber: 1,
    });
    expect(normalizeTimetablePeriod("第1节 / P1", "en")).toEqual({
      key: "period:1",
      label: "P1",
      periodNumber: 1,
    });
    expect(formatTimetablePeriod("Period 3", "zh-CN")).toBe("第3节");
    expect(formatTimetablePeriod("第 3 节", "en")).toBe("P3");
    expect(formatTimetablePeriod("早读", "zh-CN")).toBe("早读");

    expect(formatTimetableSubject("数学 / Mathematics", "zh-CN")).toBe("数学");
    expect(formatTimetableSubject("数学 / Mathematics", "en")).toBe("Mathematics");
    expect(formatTimetableSubject("Physics / 物理", "zh-CN")).toBe("物理");
    expect(formatTimetableSubject("Physics / 物理", "en")).toBe("Physics");
    expect(formatTimetableSubject("数学测验", "zh-CN")).toBe("数学测验");
    expect(formatTimetableSubject("历史/道法", "zh-CN")).toBe("历史/道法");
  });

  it("2. 家长端周课表与移动端日视图归一化纯中文显示，支持默认定位今日与周末回退周一", () => {
    expect(resolveDefaultTimetableWeekday("Fri")).toBe("Fri");
    expect(resolveDefaultTimetableWeekday("Wed")).toBe("Wed");
    expect(resolveDefaultTimetableWeekday("Sat")).toBe("Mon");
    expect(resolveDefaultTimetableWeekday("Sun")).toBe("Mon");

    // 2027-01-01 为周五
    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: makeChild(),
            hub: makeHub("2027-01-01"),
            leaveRequests: [],
          }),
        }),
      }),
    );

    // 中文模式下无双语斜杠混排
    expect(zhHtml).not.toContain("第1节 / P1");
    expect(zhHtml).not.toContain("数学 / Mathematics");
    expect(zhHtml).not.toContain("物理 / Physics");
    expect(zhHtml).toContain("第1节");
    expect(zhHtml).toContain("数学");
    expect(zhHtml).toContain("物理");
    expect(zhHtml).toContain("数学测验");

    // 移动端日视图与日/周切换控件存在且默认聚焦周五（今日）
    expect(zhHtml).toContain('data-testid="parent-timetable-view-toggle"');
    expect(zhHtml).toContain('data-testid="parent-timetable-mode-day"');
    expect(zhHtml).toContain('data-testid="parent-timetable-mode-week"');
    expect(zhHtml).toContain('data-testid="parent-timetable-day-view"');
    expect(zhHtml).toContain('data-selected-day="Fri"');
    expect(zhHtml).toContain('data-testid="parent-timetable-day-tab-Fri"');
    expect(zhHtml).toContain('data-testid="timetable-day-slot-Fri-slot-fri-1"');
    expect(zhHtml).toContain('data-testid="parent-timetable-day-override-badge-slot-fri-3"');
    expect(zhHtml).toContain("教室 Lab-302");

    // 周末日期（2027-01-02 为周六）日视图自动回退定位周一
    const weekendHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: makeChild(),
            hub: makeHub("2027-01-02"),
            leaveRequests: [],
          }),
        }),
      }),
    );
    expect(weekendHtml).toContain('data-selected-day="Mon"');

    // 英文模式下归一化为 P1 / Mathematics / Physics
    const enHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "en",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: makeChild(),
            hub: makeHub("2027-01-01"),
            leaveRequests: [],
          }),
        }),
      }),
    );
    expect(enHtml).not.toContain("第1节 / P1");
    expect(enHtml).not.toContain("数学 / Mathematics");
    expect(enHtml).toContain("P1");
    expect(enHtml).toContain("Mathematics");
    expect(enHtml).toContain("Physics");
  });

  it("3. 伴学总览归一化今日课表双语文本，收紧移动端纸眉并将高频操作按钮提升至 40px 触控热区", () => {
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentOverviewView, {
            workspace: null,
            activeChild: makeChild(),
            hub: makeHub("2027-01-01"),
            onNavigateTab: () => {},
          }),
        }),
      }),
    );

    expect(html).not.toContain("第1节 / P1");
    expect(html).not.toContain("数学 / Mathematics");
    expect(html).not.toContain("物理 / Physics");
    expect(html).toContain("第1节 · B-204");
    expect(html).toContain("第3节 · Lab-302");

    // 4 个高频操作按钮在移动端具备 min-h-10 (40px)
    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    expect(overviewSrc).toContain('className="p-3.5 sm:p-6"');
    expect(overviewSrc).toContain('className="hidden items-center gap-2.5 sm:flex"');
    expect(overviewSrc).toMatch(/min-h-10[\s\S]*?data-testid="parent-today-full-timetable-btn"/);
    expect(overviewSrc).toMatch(/min-h-10[\s\S]*?data-testid="parent-today-attendance-leave-btn"/);
    expect(overviewSrc).toMatch(/min-h-10[\s\S]*?data-testid="parent-print-mistakes-worksheet-btn"/);
    expect(overviewSrc).toMatch(/min-h-10[\s\S]*?data-testid="parent-backfill-worksheet-btn"/);
  });

  it("4. 家校信箱 3 个子页签移除横向 ScrollCueContainer 与 w-max，移动端采用三列等宽网格", () => {
    const msgSrc = readClient("features/parent/ParentMessagesView.tsx");
    expect(msgSrc).not.toContain("ScrollCueContainer");
    expect(msgSrc).not.toContain("w-max");
    expect(msgSrc).toContain("grid w-full grid-cols-3");

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentMessagesView, {
            activeChild: makeChild(),
            currentUserId: "u-parent",
            teachers: [makeTeacher()],
            hub: makeHub("2027-01-01"),
          }),
        }),
      }),
    );

    expect(html).toContain("grid-cols-3");
    expect(html).toContain("家校书信");
    expect(html).toContain("通知回执");
    expect(html).toContain("家长会");
  });

  it("5. AI 助手上下文徽章在胶囊内层 span 执行截断，未绑定家长 Cmd+K 聚焦 ID 与输入框完全一致", () => {
    const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
    expect(assistantSrc).toContain('<span className="min-w-0 truncate">{ent.label}</span>');
    expect(assistantSrc).not.toContain('className="max-w-[180px] truncate text-xs font-normal"');

    expect(PARENT_UNLINKED_LINK_INPUT_ID_PREFIX).toBe("parent-unlinked-link");
    expect(PARENT_UNLINKED_LINK_CODE_INPUT_ID).toBe("parent-unlinked-link-code-input");

    const workbenchSrc = readClient("features/workspaces/ParentWorkbench.tsx");
    expect(workbenchSrc).toContain("document.getElementById(PARENT_UNLINKED_LINK_CODE_INPUT_ID)");
    expect(workbenchSrc).not.toContain("parent-unlinked-inline-link-form-invite-code");

    const unlinkedHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentUnlinkedGuide, {
            parentName: "张女士",
            schoolName: "三元示范学校",
          }),
        }),
      }),
    );
    expect(unlinkedHtml).toContain(`id="${PARENT_UNLINKED_LINK_CODE_INPUT_ID}"`);
  });
});
