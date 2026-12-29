import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildParentViewAssistantContextPatch,
  PARENT_VIEW_CONTEXT_MAX_ENTITIES,
  PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
  sanitizeParentContextText,
} from "../src/client/features/parent/useParentViewAssistantContext";
import {
  buildStudentMistakesAssistantContextPatch,
  buildStudentScheduleNoticesAssistantContextPatch,
  STUDENT_VIEW_CONTEXT_MAX_ENTITIES,
  STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
} from "../src/client/features/student/studentViewAssistantContext";

function readClientFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

const SAMPLE_CHILD = {
  studentId: "stu-child-1",
  displayName: "林小满",
  className: "初中八年级 (2) 班",
  relationshipLabel: "妈妈",
};

describe("Parent view assistant context builder & sanitization", () => {
  it("builds overview context with pending notices, attendance, assignments, classId, and NO top-level studentId", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "overview",
      child: SAMPLE_CHILD,
      classId: "cls-8-2",
      classNameLabel: "初中八年级 (2) 班",
      unreadAnnouncements: [
        { id: "ann-1", title: "周五家长会通知", isPinned: true },
        { id: "ann-2", title: "春季研学回执确认" },
      ],
      attendanceRate: 96.4,
      attendanceTotal: 28,
      attendancePresent: 27,
      attendanceLate: 1,
      attendanceAbsent: 0,
      assignmentTotal: 10,
      assignmentCompleted: 8,
      assignmentPendingCount: 2,
      pendingAssignments: [
        { id: "asg-1", title: "一次函数综合练习", className: "初中八年级 (2) 班", status: "pending" },
      ],
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.classId).toBe("cls-8-2");
    expect(patch.sectionLabel).toBe("伴学总览");
    expect(patch.entities?.some((e) => e.type === "student" && e.id === "stu-child-1")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "announcement" && e.id === "ann-1")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "assignment" && e.id === "asg-1")).toBe(true);
    expect(patch.contextSummary).toContain("待确认通知 2 条");
    expect(patch.contextSummary).toContain("近期出勤率 96%");
    expect(patch.contextSummary).toContain("作业完成 8/10");
    expect((patch.contextSummary ?? "").length).toBeLessThanOrEqual(
      PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    );
  });

  it("builds weekly-report context with weekly_report entity, period, highlights and weakPoints", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "weekly-report",
      child: SAMPLE_CHILD,
      classId: "cls-8-2",
      reportCount: 3,
      activeReport: {
        id: "wr-2026-w52",
        title: "第 16 周成长周报",
        periodLabel: "12/22 ~ 12/28",
        attendanceRate: 100,
        completionRate: 92,
        highlights: ["数学课堂主动举手讲解思路"],
        weakPoints: ["英语阅读长难句理解速度偏慢"],
      },
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.classId).toBe("cls-8-2");
    expect(patch.sectionLabel).toContain("成长周报");
    expect(patch.entities?.some((e) => e.type === "weekly_report" && e.id === "wr-2026-w52")).toBe(
      true,
    );
    expect(patch.contextSummary).toContain("12/22 ~ 12/28");
    expect(patch.contextSummary).toContain("亮点：");
    expect(patch.contextSummary).toContain("关注项：");
  });

  it("omits classId on view patch when unavailable so workbench classId is not overwritten with null", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "weekly-report",
      child: SAMPLE_CHILD,
      classId: null,
      reportCount: 0,
      activeReport: null,
    });

    expect("classId" in patch).toBe(false);
    expect("studentId" in patch).toBe(false);
  });

  it("builds timetable & notices context with classId, announcement entity and leave request status", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "timetable",
      child: SAMPLE_CHILD,
      activeSection: "notices",
      classId: "cls-8-2",
      classNameLabel: "初中八年级 (2) 班",
      timetableSlotCount: 25,
      unreadNoticeCount: 2,
      totalNoticeCount: 5,
      focusedNotice: {
        id: "ann-9",
        title: "期中考试安排通知",
        isPinned: true,
        acknowledged: false,
      },
      leaveSummary: {
        total: 2,
        pending: 1,
        approved: 1,
        latestStatusLabel: "待班主任审批",
      },
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.classId).toBe("cls-8-2");
    expect(patch.entities?.some((e) => e.type === "class" && e.id === "cls-8-2")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "announcement" && e.id === "ann-9")).toBe(true);
    expect(patch.contextSummary).toContain("期中考试安排通知");
    expect(patch.contextSummary).toContain("请假 2 条");
    expect(patch.contextSummary).toContain("待班主任审批");
  });

  it("builds messages context with message_thread entity, teacher classId, unread status, and redacts secrets/phones", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "messages",
      child: SAMPLE_CHILD,
      teacherCount: 4,
      totalUnreadCount: 3,
      selectedTeacher: {
        teacherId: "tch-lin",
        displayName: "林梅老师 13812345678",
        classId: "cls-8-2",
        className: "初中八年级 (2) 班",
        subjects: ["数学", "班主任"],
        unreadCount: 2,
        inQuietHours: true,
      },
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.classId).toBe("cls-8-2");
    expect(
      patch.entities?.some((e) => e.type === "message_thread" && e.id === "stu-child-1:tch-lin"),
    ).toBe(true);
    expect(patch.contextSummary).toContain("本会话未读 2 条");
    expect(patch.contextSummary).toContain("教师免打扰时段");

    const serialized = JSON.stringify(patch);
    expect(serialized).not.toContain("13812345678");
    expect(sanitizeParentContextText("认领码:ABCD9999 手机 13900001111", 60)).not.toContain(
      "ABCD9999",
    );
    expect(sanitizeParentContextText("认领码:ABCD9999 手机 13900001111", 60)).not.toContain(
      "13900001111",
    );
  });

  it("caps parent view entities to <= 8 and summary length to <= 160", () => {
    const patch = buildParentViewAssistantContextPatch({
      view: "overview",
      child: SAMPLE_CHILD,
      classId: "cls-8-2",
      unreadAnnouncements: Array.from({ length: 10 }, (_, idx) => ({
        id: `ann-${idx}`,
        title: `超长通知标题用于测试截断逻辑与实体上限控制_${idx}`,
      })),
      pendingAssignments: Array.from({ length: 10 }, (_, idx) => ({
        id: `asg-${idx}`,
        title: `超长作业标题_${idx}`,
      })),
      focusedHomework: {
        id: "asg-focus",
        title: "一次函数与几何综合压轴题专项训练超长标题",
      },
      attendanceRate: 98,
      assignmentTotal: 12,
      assignmentCompleted: 10,
      assignmentPendingCount: 2,
    });

    expect((patch.entities ?? []).length).toBeLessThanOrEqual(PARENT_VIEW_CONTEXT_MAX_ENTITIES);
    expect((patch.contextSummary ?? "").length).toBeLessThanOrEqual(
      PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    );
  });
});

describe("Student view assistant context builders (mistakes & schedule/notices)", () => {
  it("builds mistakes catalog context with mistake entity and preserves isExamLocked=true", () => {
    const patch = buildStudentMistakesAssistantContextPatch({
      mode: "catalog",
      isExamLocked: true,
      totalMistakes: 18,
      filteredMistakesCount: 6,
      dueCount: 4,
      reviewedToday: 2,
      subjectFilter: "数学",
      focusedMistake: {
        id: "mk-101",
        subject: "数学",
        knowledgePoint: "二次函数顶点式",
      },
      catalogMistakes: [
        { id: "mk-101", subject: "数学", knowledgePoint: "二次函数顶点式" },
        { id: "mk-102", subject: "数学", knowledgePoint: "全等三角形判定" },
      ],
    });

    expect(patch.isExamLocked).toBe(true);
    expect(patch.sectionLabel).toBe("错题本");
    expect(patch.entities?.some((e) => e.type === "mistake" && e.id === "mk-101")).toBe(true);
    expect((patch.entities ?? []).length).toBeLessThanOrEqual(STUDENT_VIEW_CONTEXT_MAX_ENTITIES);
    expect((patch.contextSummary ?? "").length).toBeLessThanOrEqual(
      STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    );
  });

  it("builds mistakes in-card practice context with practice + mistake entities and preserves isExamLocked", () => {
    const patch = buildStudentMistakesAssistantContextPatch({
      mode: "catalog",
      isExamLocked: true,
      totalMistakes: 10,
      filteredMistakesCount: 10,
      dueCount: 3,
      reviewedToday: 1,
      activePractice: {
        mistakeId: "mk-201",
        sessionId: "prac-sess-9",
        subject: "物理",
        knowledgePoint: "欧姆定律电路分析",
        questionCount: 3,
        completed: false,
      },
    });

    expect(patch.isExamLocked).toBe(true);
    expect(patch.sectionLabel).toBe("错题本 · 巩固练习");
    expect(patch.entities?.some((e) => e.type === "practice" && e.id === "prac-sess-9")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "mistake" && e.id === "mk-201")).toBe(true);
  });

  it("builds mistakes knowledge mode context with knowledge_node entity and preserves isExamLocked", () => {
    const patch = buildStudentMistakesAssistantContextPatch({
      mode: "knowledge",
      isExamLocked: true,
      totalMistakes: 12,
      filteredMistakesCount: 12,
      dueCount: 2,
      reviewedToday: 0,
      knowledgeFocus: {
        selectedNode: {
          id: "kn-quadratic",
          label: "一元二次方程求根公式",
          subject: "数学",
          masteryBandLabel: "薄弱待巩固",
        },
        subject: "数学",
        summary: { totalNodes: 15, mastered: 6, developing: 5, weak: 4 },
      },
    });

    expect(patch.isExamLocked).toBe(true);
    expect(patch.sectionLabel).toContain("知识图谱");
    expect(patch.entities?.some((e) => e.type === "knowledge_node" && e.id === "kn-quadratic")).toBe(
      true,
    );
    expect(patch.contextSummary).toContain("一元二次方程求根公式");
  });

  it("builds mistakes review mode context with practice & mistake entities", () => {
    const patch = buildStudentMistakesAssistantContextPatch({
      mode: "review",
      isExamLocked: false,
      totalMistakes: 8,
      filteredMistakesCount: 8,
      dueCount: 3,
      reviewedToday: 2,
      activeReviewCard: {
        id: "mk-rev-1",
        subject: "英语",
        knowledgePoint: "定语从句关系代词",
      },
    });

    expect(patch.isExamLocked).toBe(false);
    expect(patch.entities?.some((e) => e.type === "practice" && e.id === "review:mk-rev-1")).toBe(
      true,
    );
    expect(patch.entities?.some((e) => e.type === "mistake" && e.id === "mk-rev-1")).toBe(true);
  });

  it("builds student schedule & notices context with classId, announcement entity, schedule/encouragement summary, and isExamLocked", () => {
    const patch = buildStudentScheduleNoticesAssistantContextPatch({
      classId: "cls-8-2",
      classNameLabel: "初中八年级 (2) 班",
      isExamLocked: true,
      timetableSlotCount: 24,
      liveScheduleLabel: "下一节：数学（10:10）",
      totalAnnouncements: 4,
      unreadAnnouncementCount: 1,
      focusedAnnouncement: {
        id: "ann-stu-1",
        title: "本周五下午实验课调整通知",
        acknowledged: false,
      },
      weeklyPraiseCount: 3,
      totalPraiseCount: 18,
      recentEncouragementCount: 2,
    });

    expect(patch.classId).toBe("cls-8-2");
    expect(patch.isExamLocked).toBe(true);
    expect(patch.sectionLabel).toBe("课表与班级通知");
    expect(patch.entities?.some((e) => e.type === "class" && e.id === "cls-8-2")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "announcement" && e.id === "ann-stu-1")).toBe(
      true,
    );
    expect(patch.contextSummary).toContain("下一节：数学（10:10）");
    expect(patch.contextSummary).toContain("本周五下午实验课调整通知");
    expect(patch.contextSummary).toContain("本周表扬 3 次");
  });
});

describe("Parent & Student assistant context wiring contracts", () => {
  it("ParentWorkbench registers classId from scopedHub?.enrolledClasses?.[0]?.id in workbench context", () => {
    const wbSrc = readClientFile("src/client/features/workspaces/ParentWorkbench.tsx");
    expect(wbSrc).toContain("scopedHub?.enrolledClasses?.[0]?.id");
    expect(wbSrc).toContain("classId: activeChildClassId");
    expect(wbSrc).toContain('useRegisterAssistantContext(parentAssistantContext, "workbench")');
  });

  it("all 4 parent subviews register view context via useParentViewAssistantContext", () => {
    const parentViews = [
      "src/client/features/parent/ParentOverviewView.tsx",
      "src/client/features/parent/ParentWeeklyReportView.tsx",
      "src/client/features/parent/ParentTimetableNoticesView.tsx",
      "src/client/features/parent/ParentMessagesView.tsx",
    ];
    for (const file of parentViews) {
      const src = readClientFile(file);
      expect(src, `${file} must call useParentViewAssistantContext`).toContain(
        "useParentViewAssistantContext(",
      );
    }
  });

  it("StudentMistakesView and StudentScheduleNoticesView register view context via useRegisterAssistantContext and preserve isExamLocked", () => {
    const mistakesSrc = readClientFile("src/client/features/student/StudentMistakesView.tsx");
    expect(mistakesSrc).toContain('useRegisterAssistantContext(mistakesAssistantContext, "view")');
    expect(mistakesSrc).toContain("isExamLocked: effectiveExamLocked");

    const scheduleSrc = readClientFile("src/client/features/student/StudentScheduleNoticesView.tsx");
    expect(scheduleSrc).toContain('useRegisterAssistantContext(scheduleAssistantContext, "view")');
    expect(scheduleSrc).toContain("isExamLocked: effectiveExamLocked");

    const studentWbSrc = readClientFile("src/client/features/workspaces/StudentWorkbench.tsx");
    expect(studentWbSrc).toContain("isExamLocked={examLocked}");
  });
});
