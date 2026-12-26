import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParentOverviewTimelinePanel } from "../src/client/components/parent/ParentOverviewTimelinePanel";
import { ParentTimetableNoticesPanel } from "../src/client/components/parent/ParentTimetableNoticesPanel";
import { I18nProvider } from "../src/client/i18n/context";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import {
  buildTodayCompanionSummary,
  getDayOfWeekKey,
  getLocalDateKey,
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
} from "../src/client/lib/parent-hub";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type {
  ParentChildHubResponse,
  StudentTimetableSlot,
  TimetableDateOverride,
} from "../src/shared/types";

function makeSlot(
  overrides: Partial<StudentTimetableSlot> & { id: string },
): StudentTimetableSlot {
  return {
    id: overrides.id,
    classId: overrides.classId ?? "cls_1",
    className: overrides.className ?? "八年级一班",
    classNameEn: overrides.classNameEn ?? "Grade 8 Class 1",
    teacherUserId: overrides.teacherUserId ?? "t_1",
    teacherName: overrides.teacherName ?? "林老师",
    dayOfWeek: overrides.dayOfWeek ?? "Wed",
    periodLabel: overrides.periodLabel ?? "第1节",
    startTime: overrides.startTime ?? "08:00",
    endTime: overrides.endTime ?? "08:45",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "301",
    note: overrides.note ?? "",
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00Z",
  };
}

function makeOverride(
  overrides: Partial<TimetableDateOverride> & { id: string; overrideDate: string },
): TimetableDateOverride {
  return {
    id: overrides.id,
    schoolId: overrides.schoolId ?? "sch_1",
    classId: overrides.classId ?? "cls_1",
    className: overrides.className ?? "八年级一班",
    classNameEn: overrides.classNameEn ?? "Grade 8 Class 1",
    baseSlotId: overrides.baseSlotId ?? null,
    overrideDate: overrides.overrideDate,
    overrideType: overrides.overrideType ?? "substitute",
    teacherUserId: overrides.teacherUserId ?? "t_sub",
    teacherName: overrides.teacherName ?? "王代课",
    teacherNameEn: overrides.teacherNameEn ?? "Ms. Wang",
    periodLabel: overrides.periodLabel ?? "第1节",
    startTime: overrides.startTime ?? "08:00",
    endTime: overrides.endTime ?? "08:45",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "301",
    reason: overrides.reason ?? "原任课老师教研出差",
    createdBy: overrides.createdBy ?? "t_1",
    createdAt: overrides.createdAt ?? "2026-06-10T07:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-06-10T07:00:00Z",
  };
}

function makeHub(now: Date): ParentChildHubResponse {
  const todayDay = getDayOfWeekKey(now);
  const todayKey = getLocalDateKey(now);
  return {
    child: {
      studentId: "stu_1",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      relationship: "mother",
      className: "八年级一班",
      classNameEn: "Grade 8 Class 1",
    },
    enrolledClasses: [
      {
        id: "cls_1",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级一班",
        classNameEn: "Grade 8 Class 1",
        subject: "数学",
        academicYear: "2025-2026",
        studentCount: 35,
      },
    ],
    attendanceSummary: {
      total: 36,
      present: 33,
      late: 1,
      absent: 0,
      excused: 2,
      rate: 97,
      absenceCount: 0,
      excusedDays: 2,
      unexcusedCount: 1,
      effectiveTotal: 34,
    },
    attendanceRecords: [
      {
        id: "att_p2",
        classId: "cls_1",
        studentId: "stu_1",
        studentName: "张宇涵",
        studentNameEn: "Yuhan Zhang",
        recordDate: todayKey,
        timetableSlotId: "slot_2",
        periodLabel: "第2节",
        status: "late",
        noteZh: "课间实验整理迟到 3 分钟",
        noteEn: "3 minutes late after lab cleanup",
      },
      {
        id: "att_full",
        classId: "cls_1",
        studentId: "stu_1",
        studentName: "张宇涵",
        studentNameEn: "Yuhan Zhang",
        recordDate: "2026-06-09",
        timetableSlotId: "",
        periodLabel: "",
        status: "present",
        noteZh: "",
        noteEn: "",
      },
    ],
    assignmentSummary: {
      total: 2,
      completed: 0,
      graded: 0,
      pending: 2,
      returned: 0,
      averageScore: null,
    },
    assignments: [
      {
        id: "asg_window",
        classId: "cls_1",
        className: "八年级一班",
        classNameEn: "Grade 8 Class 1",
        courseId: "crs_math",
        courseNameZh: "数学",
        courseNameEn: "Math",
        titleZh: "二次函数分层巩固",
        titleEn: "Quadratic Tiered Practice",
        assignmentType: "homework",
        dueAt: "2026-06-11T18:00:00Z",
        maxScore: 100,
        status: "published",
        latePolicy: "window",
        lateWindowMinutes: 120,
        lateDeductPercent: 0,
        lateCutoffAt: "2026-06-11T20:00:00Z",
        isTargeted: true,
        submissionStatus: "pending",
        score: null,
        feedback: null,
        aiSuggestedScore: null,
        aiFeedback: null,
        submittedAt: null,
        gradedAt: null,
      },
      {
        id: "asg_block",
        classId: "cls_1",
        className: "八年级一班",
        classNameEn: "Grade 8 Class 1",
        courseId: "crs_eng",
        courseNameZh: "英语",
        courseNameEn: "English",
        titleZh: "单元阅读限时测验",
        titleEn: "Unit Reading Quiz",
        assignmentType: "quiz",
        dueAt: "2026-06-12T18:00:00Z",
        maxScore: 20,
        status: "published",
        latePolicy: "block",
        lateWindowMinutes: 0,
        lateDeductPercent: 0,
        lateCutoffAt: null,
        isTargeted: false,
        submissionStatus: "pending",
        score: null,
        feedback: null,
        aiSuggestedScore: null,
        aiFeedback: null,
        submittedAt: null,
        gradedAt: null,
      },
    ],
    mistakesSummary: {
      total: 0,
      mastered: 0,
      reviewing: 0,
      unmastered: 0,
      masteryRate: 100,
      bySubject: [],
    },
    timetable: [
      makeSlot({
        id: "slot_1",
        dayOfWeek: todayDay,
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
      }),
      makeSlot({
        id: "slot_2",
        dayOfWeek: todayDay,
        periodLabel: "第2节",
        startTime: "09:00",
        endTime: "09:45",
        subject: "物理",
        room: "实验室2",
      }),
      makeSlot({
        id: "slot_3",
        dayOfWeek: todayDay,
        periodLabel: "第6节",
        startTime: "15:00",
        endTime: "16:30",
        subject: "体育",
        room: "操场",
      }),
    ],
    timetableOverrides: [
      makeOverride({
        id: "ov_sub",
        baseSlotId: "slot_1",
        overrideDate: todayKey,
        overrideType: "substitute",
        subject: "数学",
        teacherName: "王代课",
        reason: "林老师参加区教研",
      }),
      makeOverride({
        id: "ov_cancel",
        baseSlotId: "slot_3",
        overrideDate: todayKey,
        overrideType: "cancelled",
        periodLabel: "第6节",
        startTime: "15:00",
        endTime: "16:30",
        subject: "体育",
        room: "操场",
        reason: "暴雨天气取消室外体育课",
      }),
    ],
    announcements: [],
    timeline: [],
  };
}

describe("Parent timetable overrides & dismissal time calculation", () => {
  it("merges substitute, reschedule, cancelled, and extra overrides in sorted order", () => {
    const baseSlots = [
      makeSlot({ id: "slot_1", startTime: "08:00", endTime: "08:45", subject: "数学" }),
      makeSlot({ id: "slot_2", startTime: "10:00", endTime: "10:45", subject: "语文" }),
      makeSlot({ id: "slot_3", startTime: "15:00", endTime: "16:30", subject: "体育" }),
    ];
    const overrides = [
      makeOverride({
        id: "ov_sub",
        baseSlotId: "slot_1",
        overrideDate: "2026-06-10",
        overrideType: "substitute",
        teacherName: "李代课",
        reason: "外出培训",
      }),
      makeOverride({
        id: "ov_resch",
        baseSlotId: "slot_2",
        overrideDate: "2026-06-10",
        overrideType: "reschedule",
        startTime: "10:30",
        endTime: "11:15",
        subject: "英语",
        room: "402",
        reason: "与英语课对调",
      }),
      makeOverride({
        id: "ov_cancel",
        baseSlotId: "slot_3",
        overrideDate: "2026-06-10",
        overrideType: "cancelled",
        startTime: "15:00",
        endTime: "16:30",
        subject: "体育",
        reason: "天气原因停课",
      }),
      makeOverride({
        id: "ov_extra",
        baseSlotId: null,
        overrideDate: "2026-06-10",
        overrideType: "reschedule",
        periodLabel: "第5节",
        startTime: "14:00",
        endTime: "14:45",
        subject: "班会",
        room: "301",
        reason: "临时安全主题班会",
      }),
      // Different date should be ignored
      makeOverride({
        id: "ov_other_day",
        baseSlotId: "slot_1",
        overrideDate: "2026-06-11",
        overrideType: "cancelled",
      }),
    ];

    const merged = mergeTimetableSlotsWithOverrides(baseSlots, overrides, "2026-06-10");
    expect(merged.map((s) => s.subject)).toEqual(["数学", "英语", "班会", "体育"]);
    expect(merged[0].overrideType).toBe("substitute");
    expect(merged[0].overrideTeacherName).toBe("李代课");
    expect(merged[1].overrideType).toBe("reschedule");
    expect(merged[1].room).toBe("402");
    expect(merged[2].id).toBe("override-ov_extra");
    expect(merged[3].isCancelled).toBe(true);
  });

  it("excludes cancelled periods when computing schoolEndTime in buildTodayCompanionSummary", () => {
    const wed = new Date(2026, 5, 10, 9, 0, 0);
    const hub = makeHub(wed);
    const summary = buildTodayCompanionSummary(hub, wed);
    // slot_3 (15:00-16:30) is cancelled, so dismissal becomes slot_2 endTime (09:45)
    expect(summary.schoolEndTime).toBe("09:45");
    expect(summary.todaySlots.find((s) => s.id === "slot_1")?.overrideType).toBe("substitute");
    expect(summary.todaySlots.find((s) => s.id === "slot_3")?.isCancelled).toBe(true);
  });

  it("returns 7 consecutive local date keys for the current Mon..Sun week", () => {
    const keys = getWeekDateKeys(new Date(2026, 5, 10, 12, 0, 0)); // Wed 2026-06-10
    expect(keys.Mon).toBe("2026-06-08");
    expect(keys.Wed).toBe("2026-06-10");
    expect(keys.Sun).toBe("2026-06-14");
  });
});

describe("Parent SSR rendering: timetable overrides, period attendance, targeted & late policy", () => {
  it("renders override badges and period/full-day attendance labels in ParentTimetableNoticesPanel", () => {
    const hub = makeHub(new Date());
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(ParentTimetableNoticesPanel, {
            hub,
            loading: false,
            hasLinkedChild: true,
          }),
        ),
      ),
    );
    expect(html).toContain(zhCN.parent.timetableOverrideSubstitute);
    expect(html).toContain(zhCN.parent.timetableOverrideCancelled);
    expect(html).toContain("暴雨天气取消室外体育课");
    expect(html).toContain("第2节");
    expect(html).toContain(zhCN.parent.attendanceFullDayLabel);
    expect(html).toContain(zhCN.parent.attendanceWindowHint);
  });

  it("renders override badges, targeted badge, and late policy hints in ParentOverviewTimelinePanel", () => {
    const hub = makeHub(new Date());
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(ParentOverviewTimelinePanel, {
          hub,
          loading: false,
          hasLinkedChild: true,
          onChildLinked: async () => {},
        }),
      ),
    );
    expect(html).toContain(zhCN.parent.timetableOverrideSubstitute);
    expect(html).toContain(zhCN.parent.timetableOverrideCancelled);
    expect(html).toContain("09:45");
    expect(html).toContain(zhCN.parent.assignmentTargetedBadge);
    expect(html).toContain(zhCN.parent.assignmentLatePolicyBlock);
    expect(html).toContain('id="parent-assignment-asg_window"');
    expect(html).toContain('id="parent-assignment-asg_block"');
  });

  it("has non-empty bilingual i18n parity for all new parent keys", () => {
    const keys = [
      "timetableOverrideSubstitute",
      "timetableOverrideReschedule",
      "timetableOverrideCancelled",
      "timetableOverrideTeacherPrefix",
      "attendanceFullDayLabel",
      "attendanceWindowHint",
      "assignmentTargetedBadge",
      "assignmentLatePolicyBlock",
      "assignmentLatePolicyWindow",
      "assignmentLatePolicyDeduct",
    ] as const;
    for (const key of keys) {
      expect(zhCN.parent[key].trim().length).toBeGreaterThan(0);
      expect(en.parent[key].trim().length).toBeGreaterThan(0);
    }
  });
});
