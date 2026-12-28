import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTeacherViewAssistantContextPatch,
  sanitizeTeacherContextText,
  TEACHER_VIEW_CONTEXT_MAX_ENTITIES,
  TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
} from "../src/client/features/teacher/useTeacherViewAssistantContext";
import { mergeSlashCommands } from "../src/client/lib/composer-commands";
import type { AIPromptTemplateItem } from "../src/client/lib/ai-custom-instructions-api";

function readClientFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

const SAMPLE_CLASS = {
  id: "cls-8-2",
  className: "初中八年级 (2) 班",
  subject: "数学",
  studentCount: 42,
};

describe("Teacher view assistant context builder & sanitization", () => {
  it("builds assignments grading context with assignment & student entities and NO top-level studentId", () => {
    const patch = buildTeacherViewAssistantContextPatch({
      view: "assignments",
      activeClass: SAMPLE_CLASS,
      statusFilter: "published",
      assignmentCount: 6,
      gradingAssignment: { id: "asg-1", title: "一次函数图像与斜率练习", maxScore: 100 },
      activeSubmission: {
        id: "sub-1",
        studentId: "stu-1",
        studentName: "张宇涵",
        status: "submitted",
      },
      submissionFilter: "pending",
      submissionCount: 38,
      pendingSubmissionCount: 12,
    });

    expect(patch.studentId).toBeUndefined();
    expect("studentId" in patch).toBe(false);
    expect(patch.sectionLabel).toBe("作业与红笔批改");
    expect(patch.entities?.map((e) => `${e.type}:${e.id}`)).toEqual([
      "class:cls-8-2",
      "assignment:asg-1",
      "student:stu-1",
    ]);
    expect(patch.quickPrompts?.length).toBeGreaterThanOrEqual(2);
    expect(patch.quickPrompts?.length).toBeLessThanOrEqual(3);
    expect(patch.prioritySlashIntents?.[0]).toBe("grade_assignment_submission");
    expect((patch.contextSummary ?? "").length).toBeLessThanOrEqual(
      TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    );
  });

  it("builds gradebook context with focused cell student and assignment entities and no top-level studentId", () => {
    const patch = buildTeacherViewAssistantContextPatch({
      view: "gradebook",
      activeClass: SAMPLE_CLASS,
      studentCount: 42,
      assignmentCount: 8,
      draftAssignmentCount: 2,
      classAveragePercent: 88.4,
      isWeightedConfigured: true,
      focusedStudent: { id: "stu-2", name: "李欣怡", studentNo: "2026002" },
      focusedAssignment: { id: "asg-2", title: "期中综合测验", maxScore: 100 },
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.entities?.some((e) => e.type === "student" && e.id === "stu-2")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "assignment" && e.id === "asg-2")).toBe(true);
    expect(patch.prioritySlashIntents).toContain("set_gradebook_weights");
  });

  it("builds timetable context across timetable / attendance / leaves subtabs", () => {
    const patch = buildTeacherViewAssistantContextPatch({
      view: "timetable",
      activeClass: SAMPLE_CLASS,
      activeSubTab: "leaves",
      attendanceDate: "2026-12-28",
      slotCount: 18,
      overrideCount: 1,
      absentCount: 2,
      pendingLeaveCount: 3,
      selectedLeaveCount: 2,
      handoverOverrideId: "ov-1",
      handoverSubject: "数学",
    });

    expect("studentId" in patch).toBe(false);
    expect(patch.entities?.some((e) => e.type === "attendance")).toBe(true);
    expect(patch.contextSummary).toContain("家长请假审批");
    expect(patch.contextSummary).toContain("已勾选 2 条");
    expect(patch.prioritySlashIntents?.[0]).toBe("list_leave_requests");
  });

  it("builds messages context with thread/announcement entities and never leaks phone numbers or raw secrets", () => {
    const patch = buildTeacherViewAssistantContextPatch({
      view: "messages",
      activeClass: SAMPLE_CLASS,
      contactCount: 15,
      unreadContactCount: 3,
      announcementCount: 4,
      activeContact: {
        studentId: "stu-3",
        studentName: "王明 13812345678",
        parentId: "par-3",
        parentName: "王家长",
        unreadCount: 2,
      },
      activeReceipt: {
        announcementId: "ann-1",
        title: "期末家长会通知 认领码:ABCD9999",
        readCount: 30,
        unreadCount: 12,
      },
    });

    expect("studentId" in patch).toBe(false);
    const serialized = JSON.stringify(patch);
    expect(serialized).not.toContain("13812345678");
    expect(serialized).not.toContain("ABCD9999");
    expect(patch.entities?.some((e) => e.type === "message_thread")).toBe(true);
    expect(patch.entities?.some((e) => e.type === "announcement")).toBe(true);
    expect(patch.prioritySlashIntents?.[0]).toBe("remind_unread_parents");
  });

  it("enforces max 8 entities, caps selected students to 5, and truncates long summaries to <= 160 chars", () => {
    const manyStudents = Array.from({ length: 12 }, (_, i) => ({
      id: `stu-${i + 1}`,
      name: `学生${i + 1}`,
      studentNo: `20260${i + 1}`,
    }));
    const patch = buildTeacherViewAssistantContextPatch({
      view: "classes",
      activeClass: {
        id: "cls-long",
        className: "星辰实验学校初中八年级二班超长名称测试班级超长名称测试班级",
        subject: "数学",
      },
      statusFilter: "active",
      studentCount: 48,
      studyGroupCount: 6,
      searchQuery: "临时密码:XyZ12345 13900001111 超长搜索词超长搜索词超长搜索词",
      selectedStudents: manyStudents,
      profileStudent: { id: "stu-99", name: "重点画像同学", studentNo: "2026099" },
    });

    expect("studentId" in patch).toBe(false);
    expect((patch.entities ?? []).length).toBeLessThanOrEqual(TEACHER_VIEW_CONTEXT_MAX_ENTITIES);
    // 1 class + 1 profile student + max 5 selected students = 7 <= 8
    expect((patch.entities ?? []).length).toBe(7);
    expect((patch.contextSummary ?? "").length).toBeLessThanOrEqual(
      TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    );
    const serialized = JSON.stringify(patch);
    expect(serialized).not.toContain("XyZ12345");
    expect(serialized).not.toContain("13900001111");
  });

  it("redacts passwords, claim codes, reset tokens, and mobile numbers in sanitizeTeacherContextText", () => {
    const cleaned = sanitizeTeacherContextText(
      "  密码:Pass1234   claim_code=CLM9988  reset_token:tok_abcdef  13987654321  ",
      120,
    );
    expect(cleaned).not.toContain("Pass1234");
    expect(cleaned).not.toContain("CLM9988");
    expect(cleaned).not.toContain("tok_abcdef");
    expect(cleaned).not.toContain("13987654321");
  });

  it("prioritizes active-view teacher slash commands in mergeSlashCommands while preserving pinned custom templates", () => {
    const customPinned: AIPromptTemplateItem[] = [
      {
        id: "tpl-1",
        schoolId: "sch-1",
        userId: "usr-1",
        command: "my-pinned",
        title: "我的置顶指令",
        description: "自定义置顶",
        content: "置顶内容",
        keywords: ["置顶"],
        isPinned: true,
        useCount: 5,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    const merged = mergeSlashCommands("teacher", "zh-CN", "", customPinned, [
      "grade_assignment_submission",
      "get_assignment_question_analytics",
    ]);

    expect(merged[0]?.id).toBe("custom-tpl-1");
    expect(merged[1]?.toolIntent).toBe("grade_assignment_submission");
    expect(merged[2]?.toolIntent).toBe("get_assignment_question_analytics");
  });
});

describe("Teacher core views static coverage, security & responsive shell contract guards", () => {
  const TEACHER_SUB_VIEWS = [
    "src/client/features/teacher/TeacherAssignmentsView.tsx",
    "src/client/features/teacher/TeacherGradebookView.tsx",
    "src/client/features/teacher/TeacherAttendanceTimetableView.tsx",
    "src/client/features/teacher/TeacherMessagesView.tsx",
    "src/client/features/teacher/TeacherClassesView.tsx",
    "src/client/features/teacher/TeacherLessonPrepView.tsx",
  ] as const;

  it("all 6 mounted teacher business views call useTeacherViewAssistantContext (100% coverage with TeacherWorkbench)", () => {
    const workbenchSrc = readClientFile("src/client/features/workspaces/TeacherWorkbench.tsx");
    expect(workbenchSrc).toContain('useRegisterAssistantContext(teacherAssistantContext, "workbench")');

    for (const file of TEACHER_SUB_VIEWS) {
      const src = readClientFile(file);
      expect(src, `${file} must call useTeacherViewAssistantContext`).toContain(
        "useTeacherViewAssistantContext(",
      );
      // Ensure no view registers raw top-level studentId into assistant context
      expect(src, `${file} must not call raw useRegisterAssistantContext`).not.toContain(
        "useRegisterAssistantContext(",
      );
    }
  });

  it("teacher views never pass sensitive credentials or raw message bodies into useTeacherViewAssistantContext", () => {
    const classesSrc = readClientFile("src/client/features/teacher/TeacherClassesView.tsx");
    const classesCtxStart = classesSrc.indexOf("const classesAssistantInput =");
    const classesCtxEnd = classesSrc.indexOf("useTeacherViewAssistantContext(classesAssistantInput)");
    expect(classesCtxStart).toBeGreaterThan(-1);
    expect(classesCtxEnd).toBeGreaterThan(classesCtxStart);
    const classesCtxBlock = classesSrc.slice(classesCtxStart, classesCtxEnd);
    expect(classesCtxBlock).not.toContain("directResetResult");
    expect(classesCtxBlock).not.toContain("claimCodeMap");
    expect(classesCtxBlock).not.toContain("resetTokenInfo");
    expect(classesCtxBlock).not.toContain("parentLinkMap");

    const messagesSrc = readClientFile("src/client/features/teacher/TeacherMessagesView.tsx");
    const msgCtxStart = messagesSrc.indexOf("const messagesAssistantInput =");
    const msgCtxEnd = messagesSrc.indexOf("useTeacherViewAssistantContext(messagesAssistantInput)");
    expect(msgCtxStart).toBeGreaterThan(-1);
    expect(msgCtxEnd).toBeGreaterThan(msgCtxStart);
    const msgCtxBlock = messagesSrc.slice(msgCtxStart, msgCtxEnd);
    expect(msgCtxBlock).not.toContain("threadMessages");
    expect(msgCtxBlock).not.toContain("messageDraft");
    expect(msgCtxBlock).not.toContain("lastMessagePreview");
  });

  it("enforces responsive shell and safe-area invariants across shared primitives and teacher views", () => {
    const scrollCueSrc = readClientFile("src/client/components/ui/scroll-cue-container.tsx");
    expect(scrollCueSrc).toContain('data-slot="scroll-cue-controls"');
    expect(scrollCueSrc).not.toContain("absolute right-10 bottom-2");

    const sheetSrc = readClientFile("src/client/components/ui/sheet.tsx");
    expect(sheetSrc).toContain("max-w-full");
    expect(sheetSrc).toContain("overflow-x-hidden");

    const tabsSrc = readClientFile("src/client/components/ui/tabs.tsx");
    expect(tabsSrc).not.toContain("aria-[orientation=horizontal]:h-10");
    expect(tabsSrc).toContain("aria-[orientation=horizontal]:min-h-10");
    expect(tabsSrc).toContain("aria-[orientation=horizontal]:flex-wrap");

    const overviewSrc = readClientFile("src/client/features/teacher/TeacherOverviewView.tsx");
    expect(overviewSrc).toContain("@container");
    expect(overviewSrc).toContain("@md:grid-cols-2");
    expect(overviewSrc).toContain("@4xl:grid-cols-4");

    const gradebookSrc = readClientFile("src/client/features/teacher/TeacherGradebookView.tsx");
    expect(gradebookSrc).toContain('controlsPlacement="top"');
    expect(gradebookSrc).toContain("font-mono font-bold tabular-nums text-ink");

    const classesSrc = readClientFile("src/client/features/teacher/TeacherClassesView.tsx");
    expect(classesSrc).toContain('controlsPlacement="top"');

    const assignmentsSrc = readClientFile("src/client/features/teacher/TeacherAssignmentsView.tsx");
    expect(assignmentsSrc).toContain("pr-12 sm:pr-14");

    const lessonPrepSrc = readClientFile("src/client/features/teacher/TeacherLessonPrepView.tsx");
    expect(lessonPrepSrc).toContain("flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between");
  });
});
