import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { adaptCardNavigateAction } from "../src/client/agent/card-navigation-adapter";
import AssignmentGradingCard from "../src/client/components/agent/cards/AssignmentGradingCard";
import { buildContextActionChips } from "../src/client/lib/agent-prompts";
import { VALID_TABS_BY_ROLE } from "../src/client/lib/notification-router";
import type { AgentResultCard } from "../src/shared/types";

describe("卡片导航纯函数适配层 (adaptCardNavigateAction)", () => {
  it("将显式 focus-student-360 动作归一化为 focusEntity 并完整保留 classId 与 openProfile360", () => {
    const res = adaptCardNavigateAction({
      role: "teacher",
      card: {
        cardType: "student_profile_360",
        title: "张小明 · 学生 360° 学情画像",
      },
      action: {
        id: "focus-student-360",
        label: "在成绩册打开 360° 画像",
        kind: "navigate",
        payload: {
          tab: "gradebook",
          actionType: "focusEntity",
          entityType: "student",
          entityId: "stu_01",
          entityLabel: "张小明",
          classId: "cls_8a",
          openProfile360: true,
        },
      },
    });

    expect(res.kind).toBe("workspace_action");
    if (res.kind !== "workspace_action") return;
    expect(res.workspaceAction).toEqual({
      type: "focusEntity",
      targetTab: "gradebook",
      targetSubtab: undefined,
      targetFormKey: undefined,
      childStudentId: undefined,
      entity: {
        type: "student",
        id: "stu_01",
        label: "张小明",
        metadata: { openProfile360: true },
      },
      draftValues: {
        classId: "cls_8a",
        openProfile360: true,
      },
      label: "在成绩册打开 360° 画像",
    });
  });

  it("将隐式 assignmentId、practiceId、mistakeId、lessonId 参数归一化为 focusEntity", () => {
    const gradingRes = adaptCardNavigateAction({
      role: "teacher",
      card: { title: "二次函数专题作业" },
      action: {
        id: "open-grading-workspace",
        label: "前往作业批改台",
        kind: "navigate",
        payload: { tab: "grading", assignmentId: "asg_42" },
      },
    });
    expect(gradingRes.kind).toBe("workspace_action");
    if (gradingRes.kind === "workspace_action") {
      expect(gradingRes.workspaceAction.type).toBe("focusEntity");
      expect(gradingRes.workspaceAction.targetTab).toBe("grading");
      expect(gradingRes.workspaceAction.entity).toEqual({
        type: "assignment",
        id: "asg_42",
        label: "二次函数专题作业",
      });
      expect(gradingRes.workspaceAction.draftValues?.assignmentId).toBe("asg_42");
    }

    const practiceRes = adaptCardNavigateAction({
      role: "student",
      card: { title: "一次函数专项练习" },
      action: {
        id: "open-mistakes-practice",
        label: "前往错题与专项练习",
        kind: "navigate",
        payload: { tab: "mistakes", practiceId: "prac_77" },
      },
    });
    expect(practiceRes.kind).toBe("workspace_action");
    if (practiceRes.kind === "workspace_action") {
      expect(practiceRes.workspaceAction.type).toBe("focusEntity");
      expect(practiceRes.workspaceAction.targetTab).toBe("mistakes");
      expect(practiceRes.workspaceAction.entity).toEqual({
        type: "practice",
        id: "prac_77",
        label: "一次函数专项练习",
      });
      expect(practiceRes.workspaceAction.draftValues?.practiceId).toBe("prac_77");
    }

    const mistakeRes = adaptCardNavigateAction({
      role: "student",
      action: {
        id: "open-mistakes",
        label: "查看错题本",
        kind: "navigate",
        payload: { tab: "mistakes", mistakeId: "mk_88" },
      },
    });
    expect(mistakeRes.kind).toBe("workspace_action");
    if (mistakeRes.kind === "workspace_action") {
      expect(mistakeRes.workspaceAction.type).toBe("focusEntity");
      expect(mistakeRes.workspaceAction.entity).toEqual({
        type: "mistake",
        id: "mk_88",
        label: "查看错题本",
      });
      expect(mistakeRes.workspaceAction.draftValues?.mistakeId).toBe("mk_88");
    }

    const lessonRes = adaptCardNavigateAction({
      role: "teacher",
      action: {
        id: "open-lesson",
        label: "打开教案",
        kind: "navigate",
        payload: { tab: "lesson-prep", lessonId: "les_12" },
      },
    });
    expect(lessonRes.kind).toBe("workspace_action");
    if (lessonRes.kind === "workspace_action") {
      expect(lessonRes.workspaceAction.type).toBe("focusEntity");
      expect(lessonRes.workspaceAction.entity).toEqual({
        type: "lesson_plan",
        id: "les_12",
        label: "打开教案",
      });
      expect(lessonRes.workspaceAction.draftValues?.lessonId).toBe("les_12");
    }
  });

  it("透传 targetSubtab、classId 与 childStudentId，并向下兼容不含 subtab 的历史卡片", () => {
    const timetableRes = adaptCardNavigateAction({
      role: "teacher",
      action: {
        id: "open-timetable-admin",
        label: "打开课表管理",
        kind: "navigate",
        payload: { tab: "classes", subtab: "timetable" },
      },
    });
    expect(timetableRes).toEqual({
      kind: "workspace_action",
      sharedTutorSessionId: undefined,
      workspaceAction: {
        type: "navigate",
        targetTab: "classes",
        targetSubtab: "timetable",
        targetFormKey: undefined,
        childStudentId: undefined,
        draftValues: undefined,
        label: "打开课表管理",
      },
    });

    const classAdminRes = adaptCardNavigateAction({
      role: "teacher",
      action: {
        id: "open-class-admin",
        label: "前往班级事务",
        kind: "navigate",
        payload: { tab: "classes", subtab: "attendance", classId: "cls_8a" },
      },
    });
    expect(classAdminRes).toEqual({
      kind: "workspace_action",
      sharedTutorSessionId: undefined,
      workspaceAction: {
        type: "navigate",
        targetTab: "classes",
        targetSubtab: "attendance",
        targetFormKey: undefined,
        childStudentId: undefined,
        draftValues: { classId: "cls_8a" },
        label: "前往班级事务",
      },
    });

    const legacyParentRes = adaptCardNavigateAction({
      role: "parent",
      action: {
        id: "legacy-parent-nav",
        label: "查看总览",
        kind: "navigate",
        payload: { tab: "overview", studentId: "stu_child_1" },
      },
    });
    expect(legacyParentRes).toEqual({
      kind: "workspace_action",
      sharedTutorSessionId: undefined,
      workspaceAction: {
        type: "navigate",
        targetTab: "overview",
        targetSubtab: undefined,
        targetFormKey: undefined,
        childStudentId: "stu_child_1",
        draftValues: undefined,
        label: "查看总览",
      },
    });
  });

  it("严格保留学生端 ai-tutor 苏格拉底辅导抽屉模式的既有拦截逻辑", () => {
    const studentTutorRes = adaptCardNavigateAction({
      role: "student",
      card: { cardType: "socratic_tutor", title: "一次函数苏格拉底辅导" },
      action: {
        id: "open-socratic-session",
        label: "打开苏格拉底辅导",
        kind: "navigate",
        payload: { tab: "ai-tutor", sessionId: "tut_sess_01" },
      },
    });
    expect(studentTutorRes).toEqual({
      kind: "socratic_drawer",
      sessionId: "tut_sess_01",
      message: "打开苏格拉底辅导",
    });

    const invalidRes = adaptCardNavigateAction({
      role: "teacher",
      action: {
        id: "empty-nav",
        label: "空导航",
        kind: "navigate",
        payload: {},
      },
    });
    expect(invalidRes).toEqual({ kind: "invalid" });
  });
});

describe("家长端快捷芯片 targetTab 合法性校验", () => {
  it("card-nav-parent-hw 芯片使用合法的 overview 页签，且全部家长导航芯片均属于 VALID_TABS_BY_ROLE.parent", () => {
    const cards: AgentResultCard[] = [
      {
        cardId: "card_hw_1",
        cardType: "homework_summary",
        title: "本周作业进度",
      },
      {
        cardId: "card_weekly_1",
        cardType: "weekly_report",
        title: "成长周报",
      },
    ];

    const chips = buildContextActionChips({
      role: "parent",
      context: {
        role: "parent",
        activeTab: "communication",
        studentId: "stu_1",
        studentName: "张宇涵",
      },
      locale: "zh-CN",
      latestCards: cards,
      hasRuns: true,
    });

    const hwChip = chips.find((c) => c.id.startsWith("card-nav-parent-hw-"));
    expect(hwChip).toBeDefined();
    expect(hwChip?.action.targetTab).toBe("overview");

    const navChips = chips.filter((c) => c.action.type === "navigate" && c.action.targetTab);
    expect(navChips.length).toBeGreaterThan(0);
    for (const chip of navChips) {
      expect(VALID_TABS_BY_ROLE.parent.has(chip.action.targetTab!)).toBe(true);
    }
  });
});

describe("AssignmentGradingCard 非百分制满分渲染与向下兼容", () => {
  it("优先展示 payload.assignment.maxScore（120 分制 / 150 分制）", () => {
    const html120 = renderToStaticMarkup(
      React.createElement(AssignmentGradingCard, {
        card: {
          title: "期中数学测试",
          uiPayload: {
            assignment: { assignmentId: "asg_120", titleZh: "期中数学测试", maxScore: 120 },
            submissions: [
              { submissionId: "sub_1", studentName: "林小星", status: "graded", score: 108 },
            ],
          },
        },
      }),
    );
    expect(html120).toContain("满分 120");
    expect(html120).toContain("108/120");

    const html150 = renderToStaticMarkup(
      React.createElement(AssignmentGradingCard, {
        card: {
          title: "高考模拟卷",
          uiPayload: {
            assignment: { assignmentId: "asg_150", titleZh: "高考模拟卷", maxScore: 150 },
            maxScore: 100,
            submissions: [
              { submissionId: "sub_2", studentName: "陈小宇", status: "graded", score: 135 },
            ],
          },
        },
      }),
    );
    expect(html150).toContain("满分 150");
    expect(html150).toContain("135/150");
  });

  it("向下兼容仅含顶层 payload.maxScore 的历史卡片并在均缺失时回退至 100", () => {
    const legacyHtml = renderToStaticMarkup(
      React.createElement(AssignmentGradingCard, {
        card: {
          title: "随堂小测（历史卡片）",
          uiPayload: {
            maxScore: 80,
            submissions: [
              { submissionId: "sub_3", studentName: "周小安", status: "graded", score: 72 },
            ],
          },
        },
      }),
    );
    expect(legacyHtml).toContain("满分 80");
    expect(legacyHtml).toContain("72/80");

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(AssignmentGradingCard, {
        card: {
          title: "缺省满分作业",
          uiPayload: {
            submissions: [
              { submissionId: "sub_4", studentName: "沈小禾", status: "graded", score: 90 },
            ],
          },
        },
      }),
    );
    expect(fallbackHtml).toContain("满分 100");
    expect(fallbackHtml).toContain("90/100");
  });
});
