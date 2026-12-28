import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  hasRefreshDomainIntersection,
  hasWorkspaceActionContextPayload,
  resolveWorkspaceRefreshDomains,
  type AgentWorkspaceRefreshDomain,
} from "../src/client/lib/agent-store";
import { handleParentAgentCardAction } from "../src/client/features/parent/shared";
import { handleStudentAgentCardAction } from "../src/client/features/student/shared";
import { handleTeacherAgentCardAction } from "../src/client/features/teacher/shared";
import { resolveTeacherPrefillRoute } from "../src/client/features/workspaces/TeacherWorkbench";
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
  });

  it("resolveWorkspaceRefreshDomains 准确映射 12 类工具对应的域级刷新列表", () => {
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
    ];

    for (const domain of requiredDomains) {
      expect(allViewSources, `缺少 domain=${domain} 的刷新订阅`).toContain(`"${domain}"`);
    }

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
