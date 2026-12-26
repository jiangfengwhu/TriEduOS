import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParentOverviewTimelinePanel } from "../src/client/components/parent/ParentOverviewTimelinePanel";
import { StudentProgressPanel } from "../src/client/components/student/StudentProgressPanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import {
  buildTodayCompanionSummary,
  getDayOfWeekKey,
  getLocalDateKey,
} from "../src/client/lib/parent-hub";
import { resolveAttendanceDaySlots } from "../src/client/lib/timetable-utils";
import type {
  ParentChildBehaviorResponse,
  ParentChildHubResponse,
  StudentProgressResponse,
  TimetableDateOverride,
  TimetableSlot,
} from "../src/shared/types";

describe("按节次考勤重置、单日调代课合并与三端行为积分同步", () => {
  it("resolveAttendanceDaySlots 自动过滤停课节次并合并跨科代课信息", () => {
    const baseSlots: TimetableSlot[] = [
      {
        id: "slot_mon_1",
        classId: "cls_1",
        teacherUserId: "t_1",
        teacherName: "林老师",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "slot_mon_2",
        classId: "cls_1",
        teacherUserId: "t_1",
        teacherName: "林老师",
        dayOfWeek: "Mon",
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "slot_tue_1",
        classId: "cls_1",
        teacherUserId: "t_2",
        teacherName: "陈老师",
        dayOfWeek: "Tue",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "英语",
        room: "302",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    const overrides: TimetableDateOverride[] = [
      {
        id: "ov_sub",
        schoolId: "sch_1",
        classId: "cls_1",
        baseSlotId: "slot_mon_1",
        overrideDate: "2026-06-08", // Monday
        overrideType: "substitute",
        teacherUserId: "t_phy",
        teacherName: "王物理",
        periodLabel: "第1节",
        startTime: "08:05",
        endTime: "08:50",
        subject: "物理",
        room: "实验室201",
        reason: "跨科代课",
        createdBy: "t_1",
        createdAt: "2026-06-07T10:00:00Z",
        updatedAt: "2026-06-07T10:00:00Z",
      },
      {
        id: "ov_cancel",
        schoolId: "sch_1",
        classId: "cls_1",
        baseSlotId: "slot_mon_2",
        overrideDate: "2026-06-08", // Monday
        overrideType: "cancelled",
        teacherUserId: "",
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "数学",
        room: "301",
        reason: "全校运动会",
        createdBy: "t_1",
        createdAt: "2026-06-07T10:00:00Z",
        updatedAt: "2026-06-07T10:00:00Z",
      },
    ];

    const resolved = resolveAttendanceDaySlots(baseSlots, overrides, "2026-06-08");
    expect(resolved).toHaveLength(1);
    expect(resolved[0].id).toBe("slot_mon_1");
    expect(resolved[0].subject).toBe("物理");
    expect(resolved[0].teacherName).toBe("王物理");
    expect(resolved[0].startTime).toBe("08:05");
    expect(resolved[0].room).toBe("实验室201");
  });

  it("buildTodayCompanionSummary 按 absent > late > excused > present 严重度聚合当日多节考勤", () => {
    const now = new Date(2026, 5, 10, 14, 0, 0);
    const todayKey = getLocalDateKey(now);
    const summary = buildTodayCompanionSummary(
      {
        timetable: [],
        timetableOverrides: [],
        assignments: [],
        attendanceRecords: [
          {
            id: "att_1",
            classId: "cls_1",
            studentId: "stu_1",
            studentName: "张宇涵",
            studentNameEn: "Yuhan Zhang",
            recordDate: todayKey,
            timetableSlotId: "slot_1",
            periodLabel: "第1节",
            status: "present",
            noteZh: "",
            noteEn: "",
          },
          {
            id: "att_2",
            classId: "cls_1",
            studentId: "stu_1",
            studentName: "张宇涵",
            studentNameEn: "Yuhan Zhang",
            recordDate: todayKey,
            timetableSlotId: "slot_2",
            periodLabel: "第2节",
            status: "late",
            noteZh: "迟到 3 分钟",
            noteEn: "3 min late",
          },
          {
            id: "att_3",
            classId: "cls_1",
            studentId: "stu_1",
            studentName: "张宇涵",
            studentNameEn: "Yuhan Zhang",
            recordDate: todayKey,
            timetableSlotId: "slot_3",
            periodLabel: "第3节",
            status: "absent",
            noteZh: "未到班",
            noteEn: "Absent",
          },
        ],
      },
      now,
    );

    expect(summary.todayAttendance?.status).toBe("absent");
    expect(summary.todayAttendance?.periodLabel).toBe("第3节");
    expect(summary.todayAttendanceRecords).toHaveLength(3);
    expect(summary.todayAttendanceAnomalies.map((r) => r.periodLabel)).toEqual(["第3节", "第2节"]);
  });

  it("ParentOverviewTimelinePanel 展示当日异常节次与孩子个人课堂行为积分流水", () => {
    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const todayDay = getDayOfWeekKey(now);

    const hub: ParentChildHubResponse = {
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
        total: 2,
        present: 1,
        late: 0,
        absent: 1,
        excused: 0,
        rate: 50,
      },
      attendanceRecords: [
        {
          id: "att_1",
          classId: "cls_1",
          studentId: "stu_1",
          studentName: "张宇涵",
          studentNameEn: "Yuhan Zhang",
          recordDate: todayKey,
          timetableSlotId: "slot_1",
          periodLabel: "第1节",
          status: "present",
          noteZh: "",
          noteEn: "",
        },
        {
          id: "att_2",
          classId: "cls_1",
          studentId: "stu_1",
          studentName: "张宇涵",
          studentNameEn: "Yuhan Zhang",
          recordDate: todayKey,
          timetableSlotId: "slot_2",
          periodLabel: "第2节",
          status: "absent",
          noteZh: "下午未到校",
          noteEn: "Absent in afternoon",
        },
      ],
      assignmentSummary: {
        total: 0,
        completed: 0,
        graded: 0,
        pending: 0,
        returned: 0,
        averageScore: null,
      },
      assignments: [],
      mistakesSummary: {
        total: 0,
        mastered: 0,
        reviewing: 0,
        unmastered: 0,
        masteryRate: 100,
        bySubject: [],
      },
      timetable: [
        {
          id: "slot_1",
          classId: "cls_1",
          className: "八年级一班",
          classNameEn: "Grade 8 Class 1",
          teacherUserId: "t_1",
          teacherName: "林老师",
          dayOfWeek: todayDay,
          periodLabel: "第1节",
          startTime: "08:00",
          endTime: "08:45",
          subject: "数学",
          room: "301",
          note: "",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
      timetableOverrides: [],
      announcements: [],
      timeline: [],
    };

    const behavior: ParentChildBehaviorResponse = {
      studentId: "stu_1",
      totalPoints: 8,
      positiveCount: 3,
      needsWorkCount: 1,
      logs: [
        {
          id: "beh_1",
          schoolId: "sch_1",
          classId: "cls_1",
          studentUserId: "stu_1",
          studentName: "张宇涵",
          studentNameEn: "Yuhan Zhang",
          teacherUserId: "t_1",
          teacherName: "林老师",
          teacherNameEn: "Ms. Lin",
          timetableSlotId: "slot_1",
          labelZh: "主动举手解答难题",
          labelEn: "Volunteered to solve a hard problem",
          category: "positive",
          delta: 3,
          comment: "推导思路清晰",
          createdAt: "2026-06-10T09:15:00Z",
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(ParentOverviewTimelinePanel, {
            hub,
            loading: false,
            hasLinkedChild: true,
            onChildLinked: async () => {},
            initialBehaviorData: behavior,
          }),
        ),
      ),
    );

    expect(html).toContain("缺勤");
    expect(html).toContain("异常节次：第2节");
    expect(html).toContain("parent-behavior-section");
    expect(html).toContain("课堂表现与成长激励");
    expect(html).toContain("主动举手解答难题");
    expect(html).toContain("推导思路清晰");
    expect(html).toContain("+8");
  });

  it("StudentProgressPanel 考勤明细展示节次标签与全天兜底标签", () => {
    const progress: StudentProgressResponse = {
      overview: {
        totalAssignments: 1,
        completedAssignments: 1,
        gradedAssignments: 1,
        pendingAssignments: 0,
        returnedAssignments: 0,
        overdueAssignments: 0,
        completionRate: 100,
        averageScorePercent: 92,
        overallMasteryPercent: 100,
      },
      subjectMastery: [],
      scoreTrend: [],
      mistakesSummary: {
        total: 0,
        unmastered: 0,
        reviewing: 0,
        mastered: 0,
        masteryRate: 100,
        practiceSessionsCompleted: 0,
      },
      attendance: {
        total: 2,
        present: 1,
        late: 1,
        absent: 0,
        excused: 0,
        attendanceRate: 50,
        recent: [
          {
            id: "att_s1",
            classId: "cls_1",
            studentId: "stu_1",
            studentName: "张宇涵",
            studentNameEn: "Yuhan Zhang",
            recordDate: "2026-06-10",
            timetableSlotId: "slot_2",
            periodLabel: "第2节",
            status: "late",
            noteZh: "实验课迟到",
            noteEn: "Late for lab",
          },
          {
            id: "att_s2",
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
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(StudentProgressPanel, {
          initialProgress: progress,
        }),
      ),
    );

    expect(html).toContain("第2节");
    expect(html).toContain("全天");
  });

  it("AttendanceTimetablePanel 具备节次重置、调代课拉取、有效节次提交与跨科调课输入框", () => {
    const filePath = path.resolve(
      process.cwd(),
      "src/client/components/teacher/AttendanceTimetablePanel.tsx",
    );
    const source = fs.readFileSync(filePath, "utf-8");

    expect(source).toContain("listClassTimetableOverrides(selectedClassId");
    expect(source).toContain("resolveAttendanceDaySlots(");
    expect(source).toContain("const effectiveSlotId = activeSlotObj ? activeSlotObj.id : \"\";");
    expect(source).toContain("timetableSlotId: effectiveSlotId");
    expect(source).toContain('data-testid="override-subject-input"');
    expect(source).toContain("subject: overrideSubject.trim() || overrideModalSlot.slot.subject");
  });
});
