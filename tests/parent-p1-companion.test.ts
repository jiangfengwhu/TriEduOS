import { describe, expect, it } from "vitest";
import { filterParentPendingActions } from "../src/client/lib/agent-store";
import {
  buildHomeworkTutoringContext,
  buildTodayCompanionSummary,
  groupAndFilterAssignments,
  isAssignmentOverdue,
  resolveParentNotificationTab,
} from "../src/client/lib/parent-hub";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type {
  AgentPendingActionItem,
  ParentChildAssignmentItem,
} from "../src/shared/types";

function makePendingAction(
  id: string,
  paramsSnapshot: Record<string, unknown>,
): AgentPendingActionItem {
  return {
    id,
    runId: "run-1",
    sessionId: "sess-1",
    stepSeq: 1,
    schoolId: "school-1",
    actorUserId: "parent-1",
    actorRole: "parent",
    toolName: "create_parent_leave_request",
    toolCallId: `tc-${id}`,
    riskLevel: "write",
    title: "提交请假申请",
    summary: "Leave request",
    impactSummary: "Will submit a leave request for the student",
    paramsSnapshot,
    editableFields: [],
    editedParams: null,
    idempotencyKey: `idem-${id}`,
    status: "pending",
    expiresAt: "2026-06-02T08:00:00Z",
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: "2026-06-01T08:00:00Z",
    updatedAt: "2026-06-01T08:00:00Z",
  };
}

function makeAssignment(
  overrides: Partial<ParentChildAssignmentItem> & { id: string },
): ParentChildAssignmentItem {
  return {
    id: overrides.id,
    classId: overrides.classId ?? "class-1",
    className: overrides.className ?? "五年级一班",
    classNameEn: overrides.classNameEn ?? "Grade 5 Class 1",
    courseId: overrides.courseId ?? "course-1",
    courseNameZh: overrides.courseNameZh ?? "数学",
    courseNameEn: overrides.courseNameEn ?? "Math",
    titleZh: overrides.titleZh ?? "分数加减法练习",
    titleEn: overrides.titleEn ?? "Fraction Addition Practice",
    assignmentType: overrides.assignmentType ?? "homework",
    dueAt: overrides.dueAt ?? "2026-06-10T18:00:00Z",
    maxScore: overrides.maxScore ?? 100,
    status: overrides.status ?? "published",
    submissionStatus: overrides.submissionStatus ?? "pending",
    score: overrides.score ?? null,
    feedback: overrides.feedback ?? null,
    aiSuggestedScore: overrides.aiSuggestedScore ?? null,
    aiFeedback: overrides.aiFeedback ?? null,
    submittedAt: overrides.submittedAt ?? null,
    gradedAt: overrides.gradedAt ?? null,
  };
}

describe("Parent P1 Insight 1 — Notification routing & multi-child isolation", () => {
  it("resolves valid parent tabs, maps legacy 'reports', and falls back to 'overview'", () => {
    expect(resolveParentNotificationTab("overview")).toBe("overview");
    expect(resolveParentNotificationTab("weekly-reports")).toBe("weekly-reports");
    expect(resolveParentNotificationTab("attendance")).toBe("attendance");
    expect(resolveParentNotificationTab("communication")).toBe("communication");
    expect(resolveParentNotificationTab("textbooks")).toBe("overview");
    expect(
      resolveParentNotificationTab("textbooks", {
        featureFlags: { enableParentTextbooksNav: false },
      }),
    ).toBe("overview");
    expect(
      resolveParentNotificationTab("textbooks", {
        featureFlags: { enableParentTextbooksNav: true },
      }),
    ).toBe("textbooks");
    expect(resolveParentNotificationTab("reports")).toBe("weekly-reports");
    expect(resolveParentNotificationTab("announcements")).toBe("overview");
    expect(resolveParentNotificationTab("unknown-tab")).toBe("overview");
    expect(resolveParentNotificationTab("")).toBe("overview");
    expect(resolveParentNotificationTab(null)).toBe("overview");
    expect(resolveParentNotificationTab(undefined)).toBe("overview");
  });

  it("strictly filters parent pending actions to the selected child only", () => {
    const actions: AgentPendingActionItem[] = [
      makePendingAction("act-child-a", { studentId: "child-a" }),
      makePendingAction("act-child-b", { studentId: "child-b" }),
      makePendingAction("act-missing-id", { reason: "sick" }),
      makePendingAction("act-empty-id", { studentId: "   " }),
    ];

    expect(filterParentPendingActions(actions, "child-a").map((a) => a.id)).toEqual(["act-child-a"]);
    expect(filterParentPendingActions(actions, "child-b").map((a) => a.id)).toEqual(["act-child-b"]);
    expect(filterParentPendingActions(actions, "")).toEqual([]);
    expect(filterParentPendingActions(actions, null)).toEqual([]);
  });

  it("provides three distinct non-empty i18n keys for cancel leave confirmation in zh-CN and en", () => {
    for (const dict of [zhCN, en]) {
      const title = dict.loop9.leaveCancelConfirmTitle.trim();
      const desc = dict.loop9.leaveCancelConfirmDesc.trim();
      const btn = dict.loop9.leaveCancelConfirmBtn.trim();
      expect(title.length).toBeGreaterThan(0);
      expect(desc.length).toBeGreaterThan(0);
      expect(btn.length).toBeGreaterThan(0);
      expect(new Set([title, desc, btn]).size).toBe(3);
    }
  });
});

describe("Parent P1 Insight 3 — Today Companion Snapshot, homework grouping & AI tutoring context", () => {
  it("builds today's companion summary with sorted slots, dismissal time, attendance, and urgent counts", () => {
    // Wednesday 2026-06-10 12:00 local time
    const now = new Date(2026, 5, 10, 12, 0, 0);
    const summary = buildTodayCompanionSummary(
      {
        timetable: [
          {
            id: "s-2",
            classId: "c-1",
            className: "五年级一班",
            classNameEn: "Grade 5 Class 1",
            teacherUserId: "t-2",
            teacherName: "王老师",
            dayOfWeek: "Wed",
            periodLabel: "第5节",
            startTime: "14:00",
            endTime: "15:40",
            subject: "语文",
            room: "301",
            note: "",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
          {
            id: "s-1",
            classId: "c-1",
            className: "五年级一班",
            classNameEn: "Grade 5 Class 1",
            teacherUserId: "t-1",
            teacherName: "李老师",
            dayOfWeek: "Wed",
            periodLabel: "第1节",
            startTime: "08:30",
            endTime: "09:15",
            subject: "数学",
            room: "301",
            note: "",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
          {
            id: "s-thu",
            classId: "c-1",
            className: "五年级一班",
            classNameEn: "Grade 5 Class 1",
            teacherUserId: "t-3",
            teacherName: "张老师",
            dayOfWeek: "Thu",
            periodLabel: "第2节",
            startTime: "10:00",
            endTime: "10:45",
            subject: "英语",
            room: "302",
            note: "",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
        attendanceRecords: [
          {
            id: "att-1",
            classId: "c-1",
            studentId: "child-a",
            studentName: "小明",
            studentNameEn: "Xiao Ming",
            recordDate: "2026-06-10",
            status: "present",
            noteZh: "",
            noteEn: "",
          },
        ],
        assignments: [
          makeAssignment({
            id: "a-due-today",
            dueAt: new Date(2026, 5, 10, 20, 0, 0).toISOString(),
            submissionStatus: "pending",
          }),
          makeAssignment({
            id: "a-overdue",
            dueAt: new Date(2026, 5, 9, 18, 0, 0).toISOString(),
            submissionStatus: "pending",
          }),
          makeAssignment({
            id: "a-returned",
            dueAt: new Date(2026, 5, 8, 18, 0, 0).toISOString(),
            submissionStatus: "returned",
          }),
          makeAssignment({
            id: "a-graded",
            dueAt: new Date(2026, 5, 7, 18, 0, 0).toISOString(),
            submissionStatus: "graded",
            score: 95,
          }),
        ],
      },
      now,
    );

    expect(summary.todayDay).toBe("Wed");
    expect(summary.todayDateKey).toBe("2026-06-10");
    expect(summary.todaySlots.map((s) => s.id)).toEqual(["s-1", "s-2"]);
    expect(summary.schoolEndTime).toBe("15:40");
    expect(summary.todayAttendance?.status).toBe("present");
    expect(summary.dueTodayCount).toBe(1);
    expect(summary.overdueCount).toBe(1);
    expect(summary.returnedCount).toBe(1);
    expect(summary.pendingCount).toBe(2);
  });

  it("groups and filters assignments into overdue-first pending, returned, and completed tiers", () => {
    const nowMs = Date.parse("2026-06-10T12:00:00Z");
    const items: ParentChildAssignmentItem[] = [
      makeAssignment({
        id: "pending-future",
        courseNameZh: "数学",
        courseNameEn: "Math",
        dueAt: "2026-06-12T18:00:00Z",
        submissionStatus: "pending",
      }),
      makeAssignment({
        id: "pending-overdue",
        courseNameZh: "数学",
        courseNameEn: "Math",
        dueAt: "2026-06-09T18:00:00Z",
        submissionStatus: "pending",
      }),
      makeAssignment({
        id: "returned-eng",
        courseNameZh: "英语",
        courseNameEn: "English",
        dueAt: "2026-06-08T18:00:00Z",
        submissionStatus: "returned",
      }),
      makeAssignment({
        id: "graded-math",
        courseNameZh: "数学",
        courseNameEn: "Math",
        dueAt: "2026-06-07T18:00:00Z",
        submissionStatus: "graded",
        score: 18,
        maxScore: 20,
      }),
    ];

    expect(isAssignmentOverdue(items[1], nowMs)).toBe(true);
    expect(isAssignmentOverdue(items[0], nowMs)).toBe(false);
    expect(isAssignmentOverdue(items[3], nowMs)).toBe(false);

    const allGrouped = groupAndFilterAssignments(items, "all", nowMs);
    expect(allGrouped.subjects.map((s) => ({ key: s.key, count: s.count }))).toEqual([
      { key: "数学", count: 3 },
      { key: "英语", count: 1 },
    ]);
    expect(allGrouped.pendingAndOverdue.map((a) => a.id)).toEqual([
      "pending-overdue",
      "pending-future",
    ]);
    expect(allGrouped.returned.map((a) => a.id)).toEqual(["returned-eng"]);
    expect(allGrouped.completed.map((a) => a.id)).toEqual(["graded-math"]);

    const mathOnly = groupAndFilterAssignments(items, "数学", nowMs);
    expect(mathOnly.pendingAndOverdue.map((a) => a.id)).toEqual([
      "pending-overdue",
      "pending-future",
    ]);
    expect(mathOnly.returned).toEqual([]);
    expect(mathOnly.completed.map((a) => a.id)).toEqual(["graded-math"]);
  });

  it("builds bilingual AI home-tutoring context with assignment entity and teacher feedback", () => {
    const asg = makeAssignment({
      id: "asg-42",
      titleZh: "通分专项训练",
      titleEn: "Common Denominator Drill",
      courseNameZh: "数学",
      courseNameEn: "Math",
      submissionStatus: "returned",
      feedback: "第3题通分步骤需要再检查",
    });

    const zhCtx = buildHomeworkTutoringContext(asg, "小明", "zh-CN");
    expect(zhCtx.entity).toEqual({
      type: "assignment",
      id: "asg-42",
      label: "通分专项训练",
      sublabel: "数学",
    });
    expect(zhCtx.prompt).toContain("小明");
    expect(zhCtx.prompt).toContain("通分专项训练");
    expect(zhCtx.prompt).toContain("待订正");
    expect(zhCtx.prompt).toContain("第3题通分步骤需要再检查");

    const enCtx = buildHomeworkTutoringContext(asg, "Alex", "en");
    expect(enCtx.entity).toEqual({
      type: "assignment",
      id: "asg-42",
      label: "Common Denominator Drill",
      sublabel: "Math",
    });
    expect(enCtx.prompt).toContain("Alex");
    expect(enCtx.prompt).toContain("Common Denominator Drill");
    expect(enCtx.prompt).toContain("第3题通分步骤需要再检查");
  });

  it("classifies same-day past-due pending assignments as overdue rather than dueToday", () => {
    // Today 2026-06-10 10:00 local time
    const now = new Date(2026, 5, 10, 10, 0, 0);
    const summary = buildTodayCompanionSummary(
      {
        timetable: [],
        attendanceRecords: [],
        assignments: [
          makeAssignment({
            id: "same-day-past-due",
            dueAt: new Date(2026, 5, 10, 9, 0, 0).toISOString(),
            submissionStatus: "pending",
          }),
          makeAssignment({
            id: "same-day-upcoming",
            dueAt: new Date(2026, 5, 10, 20, 0, 0).toISOString(),
            submissionStatus: "pending",
          }),
        ],
      },
      now,
    );

    expect(summary.overdueCount).toBe(1);
    expect(summary.dueTodayCount).toBe(1);
    expect(summary.pendingCount).toBe(2);
  });

  it("formats tutoring prompt deadline in exact local YYYY-MM-DD HH:mm without UTC day-shift", () => {
    // 2026-06-10T16:30:00Z is 2026-06-11 00:30 in Asia/Shanghai (UTC+8)
    const lateNightAsg = makeAssignment({
      id: "asg-utc8-boundary",
      titleZh: "二次函数巩固",
      dueAt: "2026-06-10T16:30:00Z",
      submissionStatus: "pending",
    });
    const zhCtx = buildHomeworkTutoringContext(lateNightAsg, "小明", "zh-CN", "Asia/Shanghai");
    expect(zhCtx.prompt).toContain("2026-06-11 00:30");
    expect(zhCtx.prompt).not.toContain("2026-06-10");
  });
});
