import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  VALID_WORKSPACE_REFRESH_DOMAINS,
  hasRefreshDomainIntersection,
  hasWorkspaceActionContextPayload,
  normalizeWorkspaceRefreshDomains,
  resolveWorkspaceRefreshDomains,
  type AgentWorkspaceRefreshDomain,
} from "../src/client/lib/agent-store";
import { handleParentAgentCardAction } from "../src/client/features/parent/shared";
import { handleStudentAgentCardAction } from "../src/client/features/student/shared";
import { handleTeacherAgentCardAction } from "../src/client/features/teacher/shared";
import {
  buildAssignmentPrefillDraftFromAgent,
  resolveAssignmentPrefillFormValues,
} from "../src/client/features/teacher/TeacherAssignmentsView";
import {
  normalizeTeacherEntityFocus,
  resolveTeacherPrefillRoute,
} from "../src/client/features/workspaces/TeacherWorkbench";
import type {
  AgentResultCard,
  AgentResultCardAction,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeDummyCard(): AgentResultCard {
  return {
    cardId: "card-bridge-test",
    title: "测试卡片",
  };
}

describe("Agent 预填聚焦与域级刷新桥接契约", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hasWorkspaceActionContextPayload 准确区分纯页签跳转与携带上下文的细粒度深链", () => {
    expect(hasWorkspaceActionContextPayload(undefined)).toBe(false);
    expect(hasWorkspaceActionContextPayload({ tab: "timetable" })).toBe(false);
    expect(hasWorkspaceActionContextPayload({ tab: "assignments", assignmentId: "asg-1" })).toBe(true);
    expect(
      hasWorkspaceActionContextPayload({ tab: "assignments", assignmentId: "asg-1" }, [
        "assignmentId",
      ]),
    ).toBe(false);
    expect(
      hasWorkspaceActionContextPayload({
        tab: "textbooks",
        textbookId: "tb-1",
        chapterId: "ch-2",
        pageNumber: 15,
      }),
    ).toBe(true);
    expect(hasWorkspaceActionContextPayload({ tab: "timetable", childStudentId: "stu-2" })).toBe(
      true,
    );
    expect(hasWorkspaceActionContextPayload({ tab: "messages", formKey: "home_school_message" })).toBe(
      true,
    );
    expect(
      hasWorkspaceActionContextPayload({ tab: "attendance", subtab: "leaves", entityId: "lv-1" }),
    ).toBe(true);
  });

  it("hasRefreshDomainIntersection 仅在订阅域与事件域存在交集时返回 true", () => {
    expect(hasRefreshDomainIntersection(["attendance", "leaves"], ["leaves"])).toBe(true);
    expect(hasRefreshDomainIntersection(["attendance"], ["gradebook", "assignments"])).toBe(false);
    expect(hasRefreshDomainIntersection([], ["attendance"])).toBe(false);
    expect(hasRefreshDomainIntersection(["attendance"], [])).toBe(false);
  });

  it("handleParentAgentCardAction 仅拦截纯页签跳转，携带子女/实体/表单上下文时必须放行回退 App.tsx", () => {
    const onNavigateTab = vi.fn();

    // 纯页签跳转：保持拦截
    const pureAction: AgentResultCardAction = {
      id: "act-pure",
      label: "去课表",
      kind: "navigate",
      payload: { tab: "timetable" },
    };
    expect(handleParentAgentCardAction(makeDummyCard(), pureAction, onNavigateTab)).toBe(true);
    expect(onNavigateTab).toHaveBeenCalledWith("timetable");
    onNavigateTab.mockClear();

    // 携带 childStudentId：放行给 App.tsx
    const childFocusAction: AgentResultCardAction = {
      id: "act-child",
      label: "查看二宝请假",
      kind: "navigate",
      payload: { tab: "timetable", childStudentId: "stu-child-2", entityId: "leave-9" },
    };
    expect(handleParentAgentCardAction(makeDummyCard(), childFocusAction, onNavigateTab)).toBe(false);
    expect(onNavigateTab).not.toHaveBeenCalled();

    // prefill_form：放行给 App.tsx
    const prefillAction: AgentResultCardAction = {
      id: "act-prefill",
      label: "带草稿去请假",
      kind: "prefill_form",
      payload: { tab: "timetable", formKey: "leave_request", draftParams: { reason: "发烧就医" } },
    };
    expect(handleParentAgentCardAction(makeDummyCard(), prefillAction, onNavigateTab)).toBe(false);
    expect(onNavigateTab).not.toHaveBeenCalled();
  });

  it("handleTeacherAgentCardAction 与 handleStudentAgentCardAction 对教材/章节/页码/子页签/预填负载放行", () => {
    const onTeacherTab = vi.fn();
    const teacherTextbookCitation: AgentResultCardAction = {
      id: "act-t-tb",
      label: "查看教材第 28 页",
      kind: "navigate",
      payload: { tab: "textbooks", textbookId: "tb-math-9", chapterId: "ch-3", pageNumber: 28 },
    };
    expect(handleTeacherAgentCardAction(makeDummyCard(), teacherTextbookCitation, onTeacherTab)).toBe(
      false,
    );
    expect(onTeacherTab).not.toHaveBeenCalled();

    const onStudentTab = vi.fn();
    const onOpenAssignment = vi.fn();
    const studentTextbookCitation: AgentResultCardAction = {
      id: "act-s-tb",
      label: "跳转到教材对应页",
      kind: "navigate",
      payload: { tab: "textbooks", textbookId: "tb-math-9", pageNumber: 12 },
    };
    expect(
      handleStudentAgentCardAction(
        makeDummyCard(),
        studentTextbookCitation,
        onStudentTab,
        onOpenAssignment,
      ),
    ).toBe(false);
    expect(onStudentTab).not.toHaveBeenCalled();
    expect(onOpenAssignment).not.toHaveBeenCalled();

    // 学生端纯 assignmentId 快捷跳转仍保持兼容
    const studentAsgAction: AgentResultCardAction = {
      id: "act-s-asg",
      label: "打开作业",
      kind: "navigate",
      payload: { tab: "assignments", assignmentId: "asg-42" },
    };
    expect(
      handleStudentAgentCardAction(
        makeDummyCard(),
        studentAsgAction,
        onStudentTab,
        onOpenAssignment,
      ),
    ).toBe(true);
    expect(onOpenAssignment).toHaveBeenCalledWith("asg-42");
  });

  it("resolveTeacherPrefillRoute 支持全部教师表单路由与细粒度聚焦字段且向后兼容", () => {
    expect(resolveTeacherPrefillRoute({ tab: "textbooks", classId: "cls-1" })).toEqual({
      tab: "lesson-prep",
      classId: "cls-1",
      lessonPrepAction: "open-textbooks",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "textbooks",
        classId: "cls-1",
        textbookId: "tb-1",
        chapterId: "ch-2",
        pageNumber: 18,
      }),
    ).toEqual({
      tab: "lesson-prep",
      classId: "cls-1",
      lessonPrepAction: "open-textbooks",
      textbookId: "tb-1",
      chapterId: "ch-2",
      pageNumber: 18,
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "assignments",
        formKey: "question_bank_collect",
        classId: "cls-2",
      })?.tab,
    ).toBe("assignments");

    expect(
      resolveTeacherPrefillRoute({
        tab: "messages",
        formKey: "home_school_message",
        studentId: "stu-8",
      }),
    ).toEqual({
      tab: "messages",
      studentId: "stu-8",
      formKey: "home_school_message",
    });

    // 分离形式的 classes + subtab 归一化为 timetable，同时保留 classId 与 subtab
    expect(
      resolveTeacherPrefillRoute({
        tab: "classes",
        subtab: "timetable",
      }),
    ).toEqual({
      tab: "timetable",
      subtab: "timetable",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "classes",
        subtab: "attendance",
        classId: "cls-9",
      }),
    ).toEqual({
      tab: "timetable",
      classId: "cls-9",
      subtab: "attendance",
    });

    // 向后兼容旧版冒号拼接形式
    expect(
      resolveTeacherPrefillRoute({
        tab: "classes:timetable",
        classId: "cls-1",
      }),
    ).toEqual({
      tab: "timetable",
      classId: "cls-1",
      subtab: "timetable",
    });

    expect(
      resolveTeacherPrefillRoute({
        tab: "classes:attendance",
        classId: "cls-2",
      }),
    ).toEqual({
      tab: "timetable",
      classId: "cls-2",
      subtab: "attendance",
    });
  });

  it("normalizeTeacherEntityFocus 统一归一化分离形式与冒号形式的课表/考勤聚焦载荷", () => {
    expect(
      normalizeTeacherEntityFocus({
        nonce: 101,
        role: "teacher",
        tab: "classes",
        subtab: "timetable",
        classId: "cls-7",
      }),
    ).toEqual({
      nonce: 101,
      role: "teacher",
      tab: "timetable",
      subtab: "timetable",
      classId: "cls-7",
    });

    expect(
      normalizeTeacherEntityFocus({
        nonce: 102,
        role: "teacher",
        tab: "classes",
        subtab: "attendance",
        classId: "cls-8",
      }),
    ).toEqual({
      nonce: 102,
      role: "teacher",
      tab: "timetable",
      subtab: "attendance",
      classId: "cls-8",
    });

    expect(
      normalizeTeacherEntityFocus({
        nonce: 103,
        role: "teacher",
        tab: "gradebook",
        classId: "cls-9",
        entityType: "student",
        entityId: "stu-42",
        entityLabel: "林小满",
      }),
    ).toEqual({
      nonce: 103,
      role: "teacher",
      tab: "gradebook",
      classId: "cls-9",
      entityType: "student",
      entityId: "stu-42",
      entityLabel: "林小满",
    });
  });

  it("作业审批转表单完整映射与应用全部 11 个 HITL 可编辑字段", () => {
    const prefillDraft = buildAssignmentPrefillDraftFromAgent(
      {
        classId: "cls-main",
        targetClassIds: ["cls-main", "cls-parallel-1", "cls-parallel-2"],
        titleZh: "二次函数顶点式随堂测验",
        titleEn: "Quadratic Vertex Form Quiz",
        descriptionZh: "请完成全部 3 道大题并写出完整配方过程。",
        descriptionEn: "Complete all 3 problems with full steps.",
        dueAt: "2026-12-31T20:30",
        publishAt: "2026-12-30T08:00",
        assignmentType: "quiz",
        status: "draft",
        maxScore: 120,
      },
      { fallbackClassId: "cls-fallback", entityLabel: "兜底标题" },
    );

    expect(prefillDraft.targetClassId).toBe("cls-main");
    expect(prefillDraft.targetClassIds).toEqual(["cls-main", "cls-parallel-1", "cls-parallel-2"]);
    expect(prefillDraft.titleZh).toBe("二次函数顶点式随堂测验");
    expect(prefillDraft.titleEn).toBe("Quadratic Vertex Form Quiz");
    expect(prefillDraft.descriptionZh).toBe("请完成全部 3 道大题并写出完整配方过程。");
    expect(prefillDraft.descriptionEn).toBe("Complete all 3 problems with full steps.");
    expect(prefillDraft.dueAt).toBe("2026-12-31T20:30");
    expect(prefillDraft.publishAt).toBe("2026-12-30T08:00");
    expect(prefillDraft.assignmentType).toBe("quiz");
    expect(prefillDraft.status).toBe("draft");
    expect(prefillDraft.maxScore).toBe(120);

    const applied = resolveAssignmentPrefillFormValues(prefillDraft, {
      activeClassId: "cls-fallback",
      fallbackDueAt: "2026-12-29T21:00",
    });
    expect(applied.selectedTargetClassIds).toEqual([
      "cls-main",
      "cls-parallel-1",
      "cls-parallel-2",
    ]);
    expect(applied.snapshot.titleZh).toBe("二次函数顶点式随堂测验");
    expect(applied.snapshot.titleEn).toBe("Quadratic Vertex Form Quiz");
    expect(applied.snapshot.descriptionZh).toBe("请完成全部 3 道大题并写出完整配方过程。");
    expect(applied.snapshot.descriptionEn).toBe("Complete all 3 problems with full steps.");
    expect(applied.snapshot.dueAt).toBe("2026-12-31T20:30");
    expect(applied.snapshot.publishAt).toBe("2026-12-30T08:00");
    expect(applied.snapshot.assignmentType).toBe("quiz");
    expect(applied.snapshot.status).toBe("draft");
    expect(applied.snapshot.maxScore).toBe("120");
  });

  it("resolveWorkspaceRefreshDomains 与白名单准确覆盖 recycle_bin 与全部 16 类 HITL 工具", () => {
    expect(VALID_WORKSPACE_REFRESH_DOMAINS.has("recycle_bin")).toBe(true);
    expect(
      normalizeWorkspaceRefreshDomains(["assignments", "recycle_bin", "unknown_domain"]),
    ).toEqual(["assignments", "recycle_bin"]);
    expect(resolveWorkspaceRefreshDomains("record_class_attendance")).toEqual([
      "attendance",
      "leaves",
    ]);
    expect(resolveWorkspaceRefreshDomains("review_leave_request")).toEqual([
      "attendance",
      "leaves",
    ]);
    expect(resolveWorkspaceRefreshDomains("publish_announcement")).toEqual(["announcements"]);
    expect(resolveWorkspaceRefreshDomains("create_class_assignment")).toEqual(["assignments"]);
    expect(resolveWorkspaceRefreshDomains("add_student_mistake")).toEqual(["mistakes"]);
    expect(resolveWorkspaceRefreshDomains("send_home_school_message")).toEqual(["messages"]);
    expect(resolveWorkspaceRefreshDomains("create_and_save_lesson_plan")).toEqual(["lesson_plans"]);
    expect(resolveWorkspaceRefreshDomains("update_class_gradebook_weights")).toEqual(["gradebook"]);
    expect(resolveWorkspaceRefreshDomains("award_class_behavior")).toEqual(["behavior"]);
    expect(resolveWorkspaceRefreshDomains("list_and_ack_notifications")).toEqual(["notifications"]);
    expect(resolveWorkspaceRefreshDomains("collect_questions_to_bank")).toEqual(["question_bank"]);
    expect(resolveWorkspaceRefreshDomains("create_teacher_comment_template")).toEqual([
      "comment_templates",
    ]);
    expect(resolveWorkspaceRefreshDomains("release_assignment_grades")).toEqual([
      "assignments",
      "gradebook",
    ]);
    expect(resolveWorkspaceRefreshDomains("set_submission_grade_release")).toEqual([
      "assignments",
      "gradebook",
    ]);
    expect(resolveWorkspaceRefreshDomains("upsert_gradebook_cell_exempt")).toEqual([
      "gradebook",
      "assignments",
    ]);
    expect(resolveWorkspaceRefreshDomains("restore_recycle_bin_item")).toEqual([
      "assignments",
      "lesson_plans",
      "announcements",
      "recycle_bin",
    ]);
    expect(AGENT_WORKSPACE_REFRESH_EVENT).toBe("trieduos:agent-workspace-refresh");
  });

  it("Toast 单源去重：AgentHitlActionCard 不再重复 toast.info，统一由 App.tsx 触发单条提示", () => {
    const cardSrc = readClient("features/agent/AgentHitlActionCard.tsx");
    const appSrc = readClient("App.tsx");

    // handleTransferDraft 中不再直接调用 toast.info
    const transferMatch = cardSrc.match(
      /const handleTransferDraft\s*=\s*\(\)\s*=>\s*\{[\s\S]*?\n\s*\};/,
    );
    expect(transferMatch).not.toBeNull();
    expect(transferMatch?.[0] ?? "").not.toContain("toast.info");

    // App.tsx 承接 prefill_form 的单源 Toast 与 pendingAgentPrefill / pendingEntityFocus 状态
    expect(appSrc).toContain("pendingAgentPrefill");
    expect(appSrc).toContain("pendingEntityFocus");
    expect(appSrc).toContain("onClearPendingPrefill");
    expect(appSrc).toContain("onClearEntityFocus");
  });

  it("12 类 FALLBACK_WORKSPACE_TARGETS 表单预填与 12 个域级刷新在三端子视图中全部贯通", () => {
    const allViewSources = [
      readClient("App.tsx"),
      readClient("features/workspaces/TeacherWorkbench.tsx"),
      readClient("features/workspaces/StudentWorkbench.tsx"),
      readClient("features/workspaces/ParentWorkbench.tsx"),
      readClient("features/teacher/TeacherAssignmentsView.tsx"),
      readClient("features/teacher/TeacherLessonPrepView.tsx"),
      readClient("features/teacher/TeacherGradebookView.tsx"),
      readClient("features/teacher/TeacherAttendanceTimetableView.tsx"),
      readClient("features/teacher/TeacherMessagesView.tsx"),
      readClient("features/teacher/TeacherClassesView.tsx"),
      readClient("features/teacher/TeacherClassroomToolkit.tsx"),
      readClient("features/teacher/TeacherRecycleBinSheet.tsx"),
      readClient("features/teacher/TeacherSystemSettingsView.tsx"),
      readClient("features/student/StudentAssignmentsView.tsx"),
      readClient("features/student/StudentMistakesView.tsx"),
      readClient("features/student/StudentTextbooksView.tsx"),
      readClient("features/student/StudentScheduleNoticesView.tsx"),
      readClient("features/parent/ParentTimetableNoticesView.tsx"),
      readClient("features/parent/ParentMessagesView.tsx"),
      readClient("features/parent/ParentTextbooksView.tsx"),
    ].join("\n");

    const requiredFormKeys = [
      "assignment",
      "announcement",
      "attendance",
      "leave_review",
      "lesson_plan",
      "gradebook_weights",
      "question_bank_collect",
      "comment_template",
      "home_school_message",
      "student_mistake",
      "leave_request",
      "announcement_ack",
    ] as const;

    for (const formKey of requiredFormKeys) {
      expect(allViewSources, `缺少 formKey=${formKey} 的消费逻辑`).toContain(`"${formKey}"`);
    }

    const requiredDomains: AgentWorkspaceRefreshDomain[] = [
      "attendance",
      "leaves",
      "announcements",
      "assignments",
      "mistakes",
      "messages",
      "lesson_plans",
      "gradebook",
      "behavior",
      "notifications",
      "question_bank",
      "comment_templates",
      "recycle_bin",
    ];

    for (const domain of requiredDomains) {
      expect(allViewSources, `缺少 domain=${domain} 的刷新订阅`).toContain(`"${domain}"`);
    }

    // 校验教师端实体聚焦透传、成绩册学生定位与回收站刷新订阅接入
    const teacherWorkbenchSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
    expect(teacherWorkbenchSrc).toContain("normalizeTeacherEntityFocus");
    expect(teacherWorkbenchSrc).toContain('normalizedEntityFocus?.tab === "gradebook"');
    expect(teacherWorkbenchSrc).toContain('normalizedEntityFocus?.tab === "classes"');
    expect(teacherWorkbenchSrc).toContain('normalizedEntityFocus?.tab === "timetable"');

    const gradebookSrc = readClient("features/teacher/TeacherGradebookView.tsx");
    expect(gradebookSrc).toContain("pendingEntityFocus");
    expect(gradebookSrc).toContain("onClearEntityFocus");
    expect(gradebookSrc).toContain('pendingEntityFocus.entityType === "student"');
    expect(gradebookSrc).toContain("data-focused-student");

    const recycleSheetSrc = readClient("features/teacher/TeacherRecycleBinSheet.tsx");
    expect(recycleSheetSrc).toContain('useAgentWorkspaceRefresh');
    expect(recycleSheetSrc).toContain('"recycle_bin"');
    expect(recycleSheetSrc).toContain("enabled: open");

    const systemSettingsSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");
    expect(systemSettingsSrc).toContain('useAgentWorkspaceRefresh');
    expect(systemSettingsSrc).toContain('"recycle_bin"');

    // 校验家长端跨子女隔离守卫
    expect(readClient("features/parent/ParentTimetableNoticesView.tsx")).toContain(
      "targetStudentId !== activeChild.studentId",
    );
    expect(readClient("features/parent/ParentMessagesView.tsx")).toContain(
      "targetStudentId !== activeChild.studentId",
    );
    expect(readClient("features/parent/ParentTextbooksView.tsx")).toContain(
      "targetStudentId !== activeChild.studentId",
    );
  });
});
