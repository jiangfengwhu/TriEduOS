import { createElement, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentResultCard } from "../src/shared/types";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";

async function renderToHtmlAsync(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return (await new Response(stream).text()).replace(/<!-- -->/g, "");
}

describe("作业延期与双师调课交接 GenUI 卡片渲染验证", () => {
  it("ClassAssignmentListCard 优先展示 effectiveDueAt 并渲染已延期、原截止时间、免逾期扣分与延期原因", async () => {
    const card: AgentResultCard = {
      cardId: "card-class-asg-ext",
      uiComponent: "class_assignment_list",
      title: "我的作业列表",
      summary: "共找到 1 项作业。",
      uiPayload: {
        userRole: "student",
        assignments: [
          {
            id: "asg_ext_1",
            classId: "cls_1",
            titleZh: "一次函数综合练习",
            assignmentType: "homework",
            status: "published",
            submissionStatus: "pending",
            dueAt: "2026-05-10T23:59:00Z",
            effectiveDueAt: "2026-05-13T23:59:00Z",
            originalDueAt: "2026-05-10T23:59:00Z",
            isExtended: true,
            waiveLatePenalty: true,
            extensionReason: "病假请假两天",
            maxScore: 100,
          },
        ],
      },
    };

    const html = await renderToHtmlAsync(createElement(AgentGenUICards, { cards: [card], role: "student" }));
    expect(html).toContain('data-genui-component="class_assignment_list"');
    expect(html).toContain("一次函数综合练习");
    expect(html).toContain("已延期");
    expect(html).toContain("免逾期扣分");
    expect(html).toContain("已延期至 2026-05-13T23:59:00Z");
    expect(html).toContain("原截止 2026-05-10T23:59:00Z");
    expect(html).toContain("延期说明：病假请假两天");
  });

  it("AssignmentGradingListCard 渲染学生延期标签、生效截止时间与延期原因", async () => {
    const card: AgentResultCard = {
      cardId: "card-grading-ext",
      uiComponent: "assignment_grading_list",
      title: "作业批改与提交：一次函数综合练习",
      uiPayload: {
        assignment: { id: "asg_ext_1", titleZh: "一次函数综合练习", maxScore: 100 },
        counts: { graded: 0, submitted: 1, returned: 0, pending: 1 },
        submissions: [
          {
            submissionId: "sub_ext_1",
            studentId: "stu_1",
            studentName: "张小明",
            status: "pending",
            effectiveDueAt: "2026-05-13T23:59:00Z",
            originalDueAt: "2026-05-10T23:59:00Z",
            isExtended: true,
            waiveLatePenalty: true,
            extensionReason: "参加市级数学竞赛",
          },
        ],
      },
    };

    const html = await renderToHtmlAsync(createElement(AgentGenUICards, { cards: [card], role: "teacher" }));
    expect(html).toContain('data-genui-component="assignment_grading_list"');
    expect(html).toContain("张小明");
    expect(html).toContain("已延期");
    expect(html).toContain("免逾期扣分");
    expect(html).toContain("生效截止 2026-05-13T23:59:00Z");
    expect(html).toContain("原截止 2026-05-10T23:59:00Z");
    expect(html).toContain("参加市级数学竞赛");
  });

  it("StudentLearningHubCard 优先展示 effectiveDueAt 与已延期标签", async () => {
    const card: AgentResultCard = {
      cardId: "card-hub-ext",
      uiComponent: "student_learning_hub",
      title: "张小明 的今日学习概览",
      uiPayload: {
        studentName: "张小明",
        pendingAssignments: [
          {
            id: "asg_hub_1",
            classId: "cls_1",
            titleZh: "勾股定理应用题",
            dueAt: "2026-05-10T20:00:00Z",
            effectiveDueAt: "2026-05-12T20:00:00Z",
            originalDueAt: "2026-05-10T20:00:00Z",
            isExtended: true,
            extensionReason: "生病休假",
            submissionStatus: "pending",
          },
        ],
        todayTimetable: [],
        mistakesTotal: 2,
        dueMistakesCount: 1,
      },
    };

    const html = await renderToHtmlAsync(createElement(AgentGenUICards, { cards: [card], role: "student" }));
    expect(html).toContain('data-genui-component="student_learning_hub"');
    expect(html).toContain("勾股定理应用题");
    expect(html).toContain("已延期");
    expect(html).toContain("已延期至 2026-05-12T20:00:00Z");
    expect(html).toContain("原截止 2026-05-10T20:00:00Z");
    expect(html).toContain("说明：生病休假");
  });

  it("CompanionOverviewCard 面向家长优先展示 effectiveDueAt 并以温和方式提示已延期", async () => {
    const card: AgentResultCard = {
      cardId: "card-comp-ext",
      uiComponent: "companion_overview",
      title: "张小明 的实时伴学概览",
      uiPayload: {
        childName: "张小明",
        enrolledCount: 2,
        attendanceRate: 98,
        reportCount: 1,
        todayTimetable: [],
        actionableAssignments: [
          {
            id: "asg_p_1",
            titleZh: "英语阅读理解",
            dueAt: "2026-05-10T20:00:00Z",
            effectiveDueAt: "2026-05-14T20:00:00Z",
            originalDueAt: "2026-05-10T20:00:00Z",
            isExtended: true,
            extensionReason: "请假补交",
            submissionStatus: "pending",
          },
        ],
        weakKnowledgePoints: [],
      },
    };

    const html = await renderToHtmlAsync(createElement(AgentGenUICards, { cards: [card], role: "parent" }));
    expect(html).toContain('data-genui-component="companion_overview"');
    expect(html).toContain("英语阅读理解");
    expect(html).toContain("已延期");
    expect(html).toContain("已延期至 2026-05-14T20:00:00Z");
    expect(html).toContain("原截止 2026-05-10T20:00:00Z");
    expect(html).toContain("老师已放宽时间：请假补交");
  });

  it("TimetableOverridesCard 渲染交接状态标签、交接备注、课后进度、关联教案与教师查看交接包按钮", async () => {
    const teacherCard: AgentResultCard = {
      cardId: "card-tov-teacher",
      uiComponent: "timetable_overrides",
      title: "单日临时调代课记录",
      uiPayload: {
        fromDate: "2026-05-11",
        toDate: "2026-05-17",
        totalCount: 2,
        adjustCount: 2,
        cancelCount: 0,
        overrides: [
          {
            id: "tov_sub_1",
            overrideDate: "2026-05-12",
            overrideType: "substitute",
            typeLabel: "临时代课",
            subject: "数学",
            startTime: "08:00",
            endTime: "08:45",
            teacherName: "李老师",
            room: "302",
            reason: "外出教研",
            handoverStatus: "accepted",
            handoverNote: "重点讲解例题 3 并布置练习册第 12 页",
            postClassProgress: "已完成例题 3 讲解",
            lessonPlanId: "lp_math_01",
            actions: [
              {
                id: "view-handover-pack-tov_sub_1",
                label: "查看交接包",
                kind: "invoke_tool",
                variant: "secondary",
                payload: {
                  toolName: "get_timetable_override_handover_pack",
                  args: { overrideId: "tov_sub_1" },
                },
              },
            ],
          },
          {
            id: "tov_sub_2",
            overrideDate: "2026-05-13",
            overrideType: "substitute",
            typeLabel: "临时代课",
            subject: "英语",
            startTime: "09:00",
            endTime: "09:45",
            handoverStatus: "pending",
          },
        ],
      },
    };

    const teacherHtml = await renderToHtmlAsync(
      createElement(AgentGenUICards, { cards: [teacherCard], role: "teacher" }),
    );
    expect(teacherHtml).toContain('data-genui-component="timetable_overrides"');
    expect(teacherHtml).toContain("已接单");
    expect(teacherHtml).toContain("待接单");
    expect(teacherHtml).toContain("已关联教案");
    expect(teacherHtml).toContain("交接备注：重点讲解例题 3 并布置练习册第 12 页");
    expect(teacherHtml).toContain("课后进度：已完成例题 3 讲解");
    expect(teacherHtml).toContain("查看交接包");

    // 家长视图不含行内交接包操作按钮
    const parentCard: AgentResultCard = {
      ...teacherCard,
      cardId: "card-tov-parent",
      uiPayload: {
        ...teacherCard.uiPayload,
        overrides: [
          {
            id: "tov_sub_1",
            overrideDate: "2026-05-12",
            overrideType: "substitute",
            typeLabel: "临时代课",
            subject: "数学",
            startTime: "08:00",
            endTime: "08:45",
            handoverStatus: "accepted",
            handoverNote: "重点讲解例题 3",
          },
        ],
      },
    };
    const parentHtml = await renderToHtmlAsync(
      createElement(AgentGenUICards, { cards: [parentCard], role: "parent" }),
    );
    expect(parentHtml).toContain("已接单");
    expect(parentHtml).not.toContain("查看交接包");
  });
});
