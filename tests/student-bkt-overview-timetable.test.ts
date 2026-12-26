import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  resolveHeroSubjectTheme,
  StudentHeroMathVisual,
} from "../src/client/components/common/EduIllustrations";
import { StudentOverviewPanel } from "../src/client/components/student/StudentOverviewPanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider, pickLocalizedText } from "../src/client/i18n/context";
import {
  analyzeTodaySchedule,
  deriveMasteryPathNodes,
  deriveStudentMotivationalStats,
  JS_DAY_TO_DOW,
  sortStudentOverviewTasks,
  STUDENT_XP_REWARDS,
} from "../src/client/lib/student-daily-flow";
import type {
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

function makeDashboard(): WorkspaceDashboardResponse {
  return {
    role: "student",
    dataSource: "postgres",
    currentUser: {
      id: "stu_1",
      role: "student",
      displayName: "林晓雨",
      displayNameEn: "Xiaoyu Lin",
      className: "八年级2班",
      classNameEn: "Grade 8 Class 2",
    },
    school: { id: "sch_1", code: "DEMO", name: "示范中学", nameEn: "Demo High School" },
    classes: [
      {
        id: "cls_1",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
        academicYear: "2026-2027",
        inviteCode: "DEMO02",
        studentCount: 38,
      },
    ],
    courses: [],
    assignments: [],
    attendance: [],
    messages: [],
    materials: [],
    announcements: [],
    stats: {
      primaryCount: 3,
      secondaryCount: 1,
      tertiaryValue: "88%",
      quaternaryCount: 0,
    },
    parentLinkCodes: [],
  };
}

function makeAssignment(overrides: Partial<StudentAssignmentDetail>): StudentAssignmentDetail {
  return {
    id: overrides.id ?? "asg_1",
    courseId: overrides.courseId ?? "crs_1",
    courseNameZh: overrides.courseNameZh ?? "物理",
    courseNameEn: overrides.courseNameEn ?? "Physics",
    titleZh: overrides.titleZh ?? "浮力专题练习",
    titleEn: overrides.titleEn ?? "Buoyancy Practice",
    descriptionZh: "",
    descriptionEn: "",
    dueAt: overrides.dueAt ?? "2026-12-28T23:00:00Z",
    maxScore: overrides.maxScore ?? 100,
    status: "published",
    submittedCount: 0,
    totalStudents: 1,
    classId: "cls_1",
    className: "八年级2班",
    classNameEn: "Grade 8 Class 2",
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
    className: "八年级2班",
    classNameEn: "Grade 8 Class 2",
    teacherUserId: "tch_1",
    teacherName: "王老师",
    teacherNameEn: "Teacher Wang",
    dayOfWeek: overrides.dayOfWeek ?? "Mon",
    periodLabel: overrides.periodLabel ?? "第1节",
    startTime: overrides.startTime ?? "08:00",
    endTime: overrides.endTime ?? "08:45",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "B-101",
    note: "",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeHub(overrides?: Partial<StudentHubResponse>): StudentHubResponse {
  return {
    enrolledClasses: makeDashboard().classes,
    assignments: [],
    timetable: [],
    materials: [],
    r2Materials: [],
    announcements: [],
    mistakesSummary: {
      total: 4,
      totalCount: 4,
      unmastered: 1,
      reviewing: 1,
      mastered: 2,
      dueCount: 0,
    },
    ...overrides,
  };
}

function renderOverview(hub: StudentHubResponse): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ConfirmProvider,
        null,
        React.createElement(StudentOverviewPanel, {
          dashboard: makeDashboard(),
          hub,
          loadingHub: false,
          onRefresh: vi.fn(async () => {}),
          onOpenTab: vi.fn(),
          onOpenAssignment: vi.fn(),
          onStartTutor: vi.fn(),
        }),
      ),
    ),
  );
}

describe("Wave 27-3: Student Overview BKT Mastery, XP Visuals, Due Sorting & Timetable Overrides", () => {
  it("sortStudentOverviewTasks sorts by dueAt ascending within the same status bucket", () => {
    const list = [
      makeAssignment({ id: "p_late", submissionStatus: "pending", dueAt: "2026-12-30T12:00:00Z" }),
      makeAssignment({ id: "p_soon", submissionStatus: "pending", dueAt: "2026-12-26T09:00:00Z" }),
      makeAssignment({ id: "p_mid", submissionStatus: "pending", dueAt: "2026-12-27T18:00:00Z" }),
      makeAssignment({ id: "r_later", submissionStatus: "returned", dueAt: "2026-12-29T10:00:00Z" }),
      makeAssignment({ id: "r_earlier", submissionStatus: "returned", dueAt: "2026-12-26T08:00:00Z" }),
    ];

    const sorted = sortStudentOverviewTasks(list, 5);
    expect(sorted.map((a) => a.id)).toEqual([
      "r_earlier",
      "r_later",
      "p_soon",
      "p_mid",
      "p_late",
    ]);
  });

  it("unifies Hero XP rewards (+60 assignment / +25 mistake review) with deriveStudentMotivationalStats and adapts Hero visual by subject", () => {
    expect(STUDENT_XP_REWARDS.assignment).toBe(60);
    expect(STUDENT_XP_REWARDS.mistakeReview).toBe(25);

    const assignments = [
      makeAssignment({ id: "a1", submissionStatus: "graded", score: 90 }),
      makeAssignment({ id: "a2", submissionStatus: "submitted" }),
      makeAssignment({ id: "a3", submissionStatus: "pending", courseNameZh: "物理", courseNameEn: "Physics" }),
    ];
    const stats = deriveStudentMotivationalStats(
      makeHub({ assignments }),
      assignments,
      (zh, en) => pickLocalizedText("zh-CN", zh, en),
      { badgeTopSubject: "{subject}之星", badgeConsistent: "坚持之星" },
    );
    // 2 completed assignments * 60 + 2 mastered mistakes * 25 = 170
    expect(stats.totalXp).toBe(2 * 60 + 2 * 25);

    // Non-math subject must NOT render math theme
    expect(resolveHeroSubjectTheme("物理")).toBe("physics");
    expect(resolveHeroSubjectTheme("English Reading")).toBe("language");
    expect(resolveHeroSubjectTheme("化学")).toBe("chemistry");
    expect(resolveHeroSubjectTheme("数学")).toBe("math");

    const physicsVisualHtml = renderToStaticMarkup(
      React.createElement(StudentHeroMathVisual, { subject: "物理" }),
    );
    expect(physicsVisualHtml).toContain('data-subject-theme="physics"');
    expect(physicsVisualHtml).not.toContain("f(x)");

    const overviewHtml = renderOverview(makeHub({ assignments }));
    expect(overviewHtml).toContain("+60 XP");
    expect(overviewHtml).not.toContain("+120 XP");
    expect(overviewHtml).toContain('data-subject-theme="physics"');
  });

  it("uses real BKT knowledgeMastery for mastery path and never marks ungraded/low-score courses as mastered", () => {
    // Cold-start student with submitted (ungraded) and low-score graded assignments, but no BKT rows
    const coldHub = makeHub({
      assignments: [
        makeAssignment({ id: "a_sub", submissionStatus: "submitted" }),
        makeAssignment({ id: "a_low", submissionStatus: "graded", score: 20 }),
      ],
      knowledgeMastery: {
        totalNodes: 0,
        masteredCount: 0,
        developingCount: 0,
        weakCount: 0,
        averagePKnow: 0,
        nodes: [],
        subjects: [],
      },
    });
    expect(deriveMasteryPathNodes(coldHub, (zh) => zh ?? "")).toEqual([]);
    const coldHtml = renderOverview(coldHub);
    expect(coldHtml).toContain('data-testid="bkt-mastery-empty"');
    expect(coldHtml).not.toContain('data-testid="mastery-node-mastered"');

    // Real BKT observations distinguish mastered, in_progress, and upcoming
    const realHub = makeHub({
      knowledgeMastery: {
        totalNodes: 2,
        masteredCount: 1,
        developingCount: 1,
        weakCount: 0,
        averagePKnow: 0.75,
        nodes: [
          {
            nodeId: "kn_1",
            subjectCode: "math",
            subjectZh: "数学",
            subjectEn: "Math",
            nameZh: "一元一次方程",
            nameEn: "Linear Equations",
            pKnow: 0.88,
            masteryBand: "mastered",
            status: "mastered",
            attempts: 5,
            correctCount: 5,
          },
          {
            nodeId: "kn_2",
            subjectCode: "physics",
            subjectZh: "物理",
            subjectEn: "Physics",
            nameZh: "阿基米德原理",
            nameEn: "Archimedes Principle",
            pKnow: 0.62,
            masteryBand: "developing",
            status: "in_progress",
            attempts: 3,
            correctCount: 2,
          },
          {
            nodeId: "kn_3",
            subjectCode: "chemistry",
            subjectZh: "化学",
            subjectEn: "Chemistry",
            nameZh: "化合价",
            nameEn: "Valence",
            pKnow: 0.25,
            masteryBand: "weak",
            status: "upcoming",
            attempts: 0,
            correctCount: 0,
          },
        ],
        subjects: [],
      },
    });
    const realHtml = renderOverview(realHub);
    expect(realHtml).toContain('data-testid="mastery-node-mastered"');
    expect(realHtml).toContain('data-testid="mastery-node-in_progress"');
    expect(realHtml).toContain('data-testid="mastery-node-upcoming"');
    expect(realHtml).toContain("掌握度 88%");
    expect(realHtml).toContain("观测 5 次");
  });

  it("renders today's timetable overrides (cancelled/substitute/reschedule) and accurate task count badge", () => {
    const todayDow = JS_DAY_TO_DOW[new Date().getDay()] ?? "Mon";
    const slots: StudentTimetableSlot[] = [
      makeSlot({
        id: "s_cancel",
        dayOfWeek: todayDow,
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        overrideType: "cancelled",
        overrideReason: "校运动会停课",
        isCancelled: true,
      }),
      makeSlot({
        id: "s_sub",
        dayOfWeek: todayDow,
        startTime: "09:00",
        endTime: "09:45",
        subject: "物理",
        overrideType: "substitute",
        overrideTeacherName: "陈老师",
        overrideReason: "原任教师教研",
      }),
      makeSlot({
        id: "s_resched",
        dayOfWeek: todayDow,
        startTime: "10:00",
        endTime: "10:45",
        subject: "英语",
        room: "实验楼 302",
        originalRoom: "B-103",
        overrideType: "reschedule",
        overrideReason: "听力教室维护",
      }),
    ];

    // Cancelled slot must be classified as cancelled (never in_progress)
    const testMonday = new Date(2026, 5, 8, 8, 15, 0);
    const analysis = analyzeTodaySchedule(
      [makeSlot({ id: "s_c", dayOfWeek: "Mon", startTime: "08:00", endTime: "08:45", isCancelled: true, overrideType: "cancelled" })],
      testMonday,
    );
    expect(analysis.todaySlots[0].status).toBe("cancelled");

    // 7 assignments (6 pending, 1 graded) -> badge shows pending 6 / total 7, footer notes top 5 of 7
    const sevenAssignments = Array.from({ length: 7 }, (_, idx) =>
      makeAssignment({
        id: `asg_${idx + 1}`,
        titleZh: `作业 ${idx + 1}`,
        submissionStatus: idx < 6 ? "pending" : "graded",
        dueAt: `2026-12-${String(20 + idx).padStart(2, "0")}T10:00:00Z`,
      }),
    );

    const html = renderOverview(makeHub({ timetable: slots, assignments: sevenAssignments }));
    expect(html).toContain('data-testid="timetable-override-cancelled"');
    expect(html).toContain('data-testid="timetable-override-substitute"');
    expect(html).toContain('data-testid="timetable-override-reschedule"');
    expect(html).toContain("代课：陈老师");
    expect(html).toContain("实验楼 302");
    expect(html).toContain("校运动会停课");
    expect(html).toContain("待办 6 项 · 共 7 项");
    expect(html).toContain("已展示前 5 / 共 7 项作业");
  });
});
