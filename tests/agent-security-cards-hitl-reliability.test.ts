import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  hydrateRunCards,
  mergeUpsertedRun,
} from "../src/client/agent/GlobalAgentProvider";
import {
  listRegisteredAgentUIComponentKeys,
  resolveAgentUIComponent,
} from "../src/client/components/agent/AgentUIComponentRegistry";
import ApprovalAndReminderCard from "../src/client/components/agent/cards/ApprovalAndReminderCard";
import AssignmentGradingCard from "../src/client/components/agent/cards/AssignmentGradingCard";
import KnowledgeGraphMiniCard from "../src/client/components/agent/cards/KnowledgeGraphMiniCard";
import PracticeAndMistakeCard from "../src/client/components/agent/cards/PracticeAndMistakeCard";
import type {
  AgentResultCard,
  AgentRunItem,
  AgentRunStepItem,
} from "../src/shared/types";

function makeRun(overrides?: Partial<AgentRunItem>): AgentRunItem {
  return {
    id: "run_rel_1",
    sessionId: "sess_rel_1",
    schoolId: "sch_1",
    userId: "u_1",
    role: "teacher",
    studentId: null,
    status: "running",
    provider: "openai",
    model: "gpt-4o",
    locale: "zh-CN",
    inputMessage: "测试任务",
    finalOutput: "",
    resultCards: [],
    errorCode: null,
    errorMessage: null,
    lastSeq: 1,
    heartbeatAt: "2026-12-25T10:00:00Z",
    timeoutAt: "2026-12-25T10:03:00Z",
    startedAt: "2026-12-25T10:00:00Z",
    completedAt: null,
    createdAt: "2026-12-25T10:00:00Z",
    updatedAt: "2026-12-25T10:00:00Z",
    ...overrides,
  };
}

describe("Agent State Reliability: Card Hydration & Terminal Preservation", () => {
  it("hydrates result_card steps into run.resultCards on REST reload for failed/cancelled/running runs", () => {
    const card: AgentResultCard = {
      cardId: "card_hydrated_1",
      cardType: "gradebook_analytics",
      uiComponent: "gradebook_distribution_chart",
      title: "成绩分布",
      summary: "均分 80%",
    };
    const steps: AgentRunStepItem[] = [
      {
        id: "st_1",
        runId: "run_rel_1",
        seq: 1,
        stepType: "tool_call",
        title: "调用工具",
        payload: { toolName: "get_class_gradebook_analytics" },
        createdAt: "2026-12-25T10:00:01Z",
      },
      {
        id: "st_2",
        runId: "run_rel_1",
        seq: 2,
        stepType: "result_card",
        title: "成绩分布",
        payload: { card },
        createdAt: "2026-12-25T10:00:02Z",
      },
    ];

    const failedRun = makeRun({ status: "failed", resultCards: [] });
    const hydrated = hydrateRunCards(failedRun, steps);
    expect(hydrated.resultCards).toHaveLength(1);
    expect(hydrated.resultCards[0].cardId).toBe("card_hydrated_1");

    // Re-hydrating is idempotent
    const hydratedAgain = hydrateRunCards(hydrated, steps);
    expect(hydratedAgain.resultCards).toHaveLength(1);
  });

  it("preserves locally streamed cards in mergeUpsertedRun even on terminal status transitions", () => {
    const streamedCard: AgentResultCard = {
      cardId: "card_stream_1",
      cardType: "timetable",
      title: "课表冲突预览",
      summary: "发现 1 处冲突",
    };
    const existing = makeRun({ status: "running", resultCards: [streamedCard] });

    for (const terminalStatus of ["failed", "cancelled", "timed_out"] as const) {
      const incoming = makeRun({ status: terminalStatus, resultCards: [] });
      const merged = mergeUpsertedRun(existing, incoming);
      expect(merged.status).toBe(terminalStatus);
      expect(merged.resultCards).toHaveLength(1);
      expect(merged.resultCards[0].cardId).toBe("card_stream_1");
    }
  });
});

describe("Generative UI Registry & Specialized Cards", () => {
  it("registers practice_and_mistake_interactive, assignment_grading_list, and submission_list", () => {
    const keys = listRegisteredAgentUIComponentKeys();
    expect(keys).toContain("practice_and_mistake_interactive");
    expect(keys).toContain("assignment_grading_list");
    expect(keys).toContain("submission_list");

    const pracCard: AgentResultCard = {
      cardId: "c_prac",
      cardType: "weak_point_practice",
      uiComponent: "practice_and_mistake_interactive",
      title: "二次函数变式练题",
      uiPayload: {
        mode: "practice",
        questions: [{ id: "q1", prompt: "求顶点", options: ["A. (1,0)", "B. (0,1)"], referenceAnswer: "A" }],
      },
    };
    expect(resolveAgentUIComponent(pracCard)?.key).toBe("practice_and_mistake_interactive");

    const gradeCard: AgentResultCard = {
      cardId: "c_grade",
      cardType: "submission_list",
      uiComponent: "assignment_grading_list",
      title: "二次函数作业批改",
      uiPayload: {
        assignmentId: "asg_1",
        maxScore: 100,
        submissions: [{ submissionId: "s1", studentName: "林小星", status: "submitted" }],
      },
    };
    expect(resolveAgentUIComponent(gradeCard)?.key).toBe("assignment_grading_list");
  });

  it("renders PracticeAndMistakeCard in interactive practice and spaced-review modes without internal jargon", () => {
    const practiceHtml = renderToStaticMarkup(
      React.createElement(PracticeAndMistakeCard, {
        card: {
          cardId: "c_p1",
          cardType: "weak_point_practice",
          uiComponent: "practice_and_mistake_interactive",
          title: "一次函数专项练习",
          summary: "共 1 题",
          uiPayload: {
            mode: "practice",
            questions: [
              {
                id: "q1",
                index: 1,
                prompt: "已知 y = 2x + 1，x = 3 时 y 等于？",
                options: ["A. 5", "B. 7"],
                hint: "代入 x=3 计算",
                referenceAnswer: "B",
                explanation: "2*3+1=7",
                addMistakeAction: {
                  id: "add-q1",
                  label: "加入错题本",
                  kind: "invoke_tool",
                  payload: { toolName: "add_student_mistake", args: {} },
                },
              },
            ],
            truncated: true,
          },
        },
        onAction: () => ({ ok: true }),
      }),
    );
    expect(practiceHtml).toContain("agent-card-practice-mistake");
    expect(practiceHtml).toContain("查看提示");
    expect(practiceHtml).toContain("参考答案与解析");
    expect(practiceHtml).toContain("加入错题本");
    expect(practiceHtml).not.toContain("FSRS");
    expect(practiceHtml).not.toContain("BKT");

    const mistakeHtml = renderToStaticMarkup(
      React.createElement(PracticeAndMistakeCard, {
        card: {
          cardId: "c_m1",
          cardType: "mistake_review",
          uiComponent: "practice_and_mistake_interactive",
          title: "待复习错题清单",
          uiPayload: {
            mode: "mistake_review",
            mistakes: [
              {
                id: "mk_1",
                subject: "数学",
                knowledgePoint: "二次函数",
                questionText: "求抛物线顶点坐标",
                errorReason: "配方符号错误",
                ratingActions: [
                  { id: "r1", label: "重来", kind: "invoke_tool", variant: "danger", payload: { toolName: "schedule_mistake_review", args: { mistakeId: "mk_1", rating: 1 } } },
                  { id: "r2", label: "困难", kind: "invoke_tool", payload: { toolName: "schedule_mistake_review", args: { mistakeId: "mk_1", rating: 2 } } },
                  { id: "r3", label: "良好", kind: "invoke_tool", variant: "primary", payload: { toolName: "schedule_mistake_review", args: { mistakeId: "mk_1", rating: 3 } } },
                  { id: "r4", label: "简单", kind: "invoke_tool", payload: { toolName: "schedule_mistake_review", args: { mistakeId: "mk_1", rating: 4 } } },
                ],
              },
            ],
          },
        },
        onAction: () => ({ ok: true }),
      }),
    );
    expect(mistakeHtml).toContain("间隔复习");
    expect(mistakeHtml).toContain("重来");
    expect(mistakeHtml).toContain("困难");
    expect(mistakeHtml).toContain("良好");
    expect(mistakeHtml).toContain("简单");
    expect(mistakeHtml).not.toContain("FSRS");
  });

  it("renders AssignmentGradingCard with status tabs, AI suggestion, and localized statuses", () => {
    const html = renderToStaticMarkup(
      React.createElement(AssignmentGradingCard, {
        card: {
          cardId: "c_ag1",
          cardType: "submission_list",
          uiComponent: "assignment_grading_list",
          title: "二次函数专题作业",
          uiPayload: {
            maxScore: 100,
            counts: { submitted: 1, returned: 1, graded: 1, pending: 1 },
            truncated: true,
            submissions: [
              {
                submissionId: "sub_1",
                studentName: "林小星",
                status: "submitted",
                aiSuggestedScore: 88,
                aiFeedback: "推导规范，建议补充检验步骤。",
                actions: [
                  {
                    id: "adopt-1",
                    label: "采纳 AI 评分 (88分)",
                    kind: "invoke_tool",
                    variant: "primary",
                    payload: { toolName: "grade_assignment_submission", args: { submissionId: "sub_1", action: "grade", score: 88 } },
                  },
                ],
              },
              {
                submissionId: "sub_2",
                studentName: "周小安",
                status: "returned",
                returnReason: "缺少验算步骤",
              },
            ],
          },
        },
        onAction: () => ({ ok: true }),
      }),
    );
    expect(html).toContain("agent-card-assignment-grading");
    expect(html).toContain("待批改 (1)");
    expect(html).toContain("待订正 (1)");
    expect(html).toContain("已批改 (1)");
    expect(html).toContain("未提交 (1)");
    expect(html).toContain("AI 建议 88 分");
    expect(html).toContain("采纳 AI 评分 (88分)");
    expect(html).toContain("缺少验算步骤");
    expect(html).toContain("截断");
  });

  it("localizes leaveType and status in ApprovalAndReminderCard and renders clickable nodes in KnowledgeGraphMiniCard", () => {
    const approvalHtml = renderToStaticMarkup(
      React.createElement(ApprovalAndReminderCard, {
        card: {
          cardId: "c_ap1",
          cardType: "leaves_and_announcements",
          uiComponent: "approval_and_reminder_list",
          title: "请假与公告",
          uiPayload: {
            leaves: [
              { requestId: "lv_1", studentName: "李华", leaveType: "sick", status: "pending", startDate: "2026-05-01", endDate: "2026-05-02" },
              { requestId: "lv_2", studentName: "王芳", leaveType: "personal", status: "approved", startDate: "2026-05-01", endDate: "2026-05-01" },
            ],
            announcements: [],
          },
        },
      }),
    );
    expect(approvalHtml).toContain("病假");
    expect(approvalHtml).toContain("待审批");
    expect(approvalHtml).toContain("事假");
    expect(approvalHtml).toContain("已批准");

    const kgHtml = renderToStaticMarkup(
      React.createElement(KnowledgeGraphMiniCard, {
        card: {
          cardId: "c_kg1",
          cardType: "knowledge_graph",
          uiComponent: "knowledge_graph_mini",
          title: "知识图谱微视图",
          uiPayload: {
            nodes: [
              { id: "n1", nameZh: "一次函数", pKnow: 0.35, masteryBand: "weak" },
              { id: "n2", nameZh: "二次函数", pKnow: 0.45, masteryBand: "developing" },
            ],
            edges: [],
            summary: { totalNodes: 2, masteredCount: 0, weakCount: 1 },
          },
        },
      }),
    );
    expect(kgHtml).toContain('aria-pressed="true"');
    expect(kgHtml).toContain("已聚焦「一次函数」");
  });
});

describe("Security & Reliability Wiring Contracts", () => {
  it("verifies deterministic card tool invocation, trace dedup, confirmation card dedup, and PDF Socratic launch", () => {
    const root = path.resolve(__dirname, "..");
    const providerSrc = fs.readFileSync(
      path.join(root, "src/client/agent/GlobalAgentProvider.tsx"),
      "utf8",
    );
    const drawerSrc = fs.readFileSync(
      path.join(root, "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf8",
    );
    const traceSrc = fs.readFileSync(
      path.join(root, "src/client/components/agent/AgentExecutionTrace.tsx"),
      "utf8",
    );
    const pdfSrc = fs.readFileSync(
      path.join(root, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );

    // Deterministic card tool endpoint & student-only socratic mode guard
    expect(providerSrc).toContain("invokeAgentCardToolApi(");
    expect(providerSrc).toContain('options.mode !== "socratic" || roleRef.current === "student"');

    // Trace filters out result_card steps
    expect(traceSrc).toContain('s.stepType !== "result_card"');

    // Drawer filters legacy confirmation cards & tracks full scroll dependencies
    expect(drawerSrc).toContain('c.cardType !== "confirmation"');
    expect(drawerSrc).toContain("totalStepsCount");
    expect(drawerSrc).toContain("totalCardsCount");
    expect(drawerSrc).toContain("totalStreamingDraftLength");

    // PDF annotator launches Socratic Tutor mode with socraticContext
    expect(pdfSrc).toContain('mode: "socratic"');
    expect(pdfSrc).toContain("socraticContext:");
  });
});
