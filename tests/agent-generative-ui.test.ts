import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  getResultCardStableKey,
  mergeResultCardIntoList,
  projectResultCardStepIntoRun,
} from "../src/client/agent/GlobalAgentProvider";
import { AgentCardActionBar } from "../src/client/components/agent/AgentCardActionBar";
import {
  getCardRegistryKey,
  listRegisteredAgentUIComponentKeys,
  resolveAgentUIComponent,
} from "../src/client/components/agent/AgentUIComponentRegistry";
import ApprovalAndReminderCard from "../src/client/components/agent/cards/ApprovalAndReminderCard";
import GradebookDistributionCard from "../src/client/components/agent/cards/GradebookDistributionCard";
import KnowledgeGraphMiniCard from "../src/client/components/agent/cards/KnowledgeGraphMiniCard";
import PracticeAndMistakeCard from "../src/client/components/agent/cards/PracticeAndMistakeCard";
import SocraticTutorEntryCard from "../src/client/components/agent/cards/SocraticTutorEntryCard";
import TimetableConflictPreviewCard from "../src/client/components/agent/cards/TimetableConflictPreviewCard";
import type {
  AgentResultCard,
  AgentRunItem,
  AgentRunStepItem,
} from "../src/shared/types";

function makeBaseRun(overrides?: Partial<AgentRunItem>): AgentRunItem {
  return {
    id: "run_1",
    sessionId: "sess_1",
    schoolId: "sch_1",
    userId: "u_1",
    role: "teacher",
    studentId: null,
    status: "running",
    provider: "openai",
    model: "gpt-4o",
    locale: "zh-CN",
    inputMessage: "查询班级成绩",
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

describe("Generative UI Streaming Projection & Deduplication", () => {
  it("projects result_card SSE steps into run.resultCards immediately and deduplicates by cardId", () => {
    const run = makeBaseRun();
    const card: AgentResultCard = {
      cardId: "card_abc123",
      schemaVersion: "1.0",
      cardType: "gradebook_analytics",
      uiComponent: "gradebook_distribution_chart",
      title: "初二1班成绩分析",
      summary: "平均分 82.5%",
      uiPayload: {
        bands: [{ key: "90+", label: "优秀 (90+)", count: 8, percent: 25, tone: "success" }],
      },
    };
    const step: AgentRunStepItem = {
      id: "step_1",
      runId: "run_1",
      seq: 2,
      stepType: "result_card",
      title: "初二1班成绩分析",
      payload: { card },
      createdAt: "2026-12-25T10:00:01Z",
    };

    const afterFirst = projectResultCardStepIntoRun(run, step);
    expect(afterFirst.resultCards).toHaveLength(1);
    expect(afterFirst.resultCards[0].cardId).toBe("card_abc123");

    // Replaying the same step (e.g. afterSeq SSE reconnect) updates idempotently without duplication
    const updatedStep: AgentRunStepItem = {
      ...step,
      payload: { card: { ...card, summary: "平均分 83.0%" } },
    };
    const afterReplay = projectResultCardStepIntoRun(afterFirst, updatedStep);
    expect(afterReplay.resultCards).toHaveLength(1);
    expect(afterReplay.resultCards[0].summary).toBe("平均分 83.0%");

    // Non-result_card steps do not mutate resultCards
    const toolStep: AgentRunStepItem = {
      id: "step_2",
      runId: "run_1",
      seq: 3,
      stepType: "tool_result",
      title: "tool done",
      payload: { ok: true },
      createdAt: "2026-12-25T10:00:02Z",
    };
    const afterToolStep = projectResultCardStepIntoRun(afterReplay, toolStep);
    expect(afterToolStep).toBe(afterReplay);
  });

  it("falls back to auditId or structural signature when cardId is absent", () => {
    const legacyCard: AgentResultCard = {
      auditId: "audit_999",
      cardType: "timetable",
      title: "周一课表",
      summary: "共 4 节课",
    };
    expect(getResultCardStableKey(legacyCard)).toBe("audit:audit_999");

    const list1 = mergeResultCardIntoList([], legacyCard);
    const list2 = mergeResultCardIntoList(list1, { ...legacyCard, summary: "共 4 节课（更新）" });
    expect(list2).toHaveLength(1);
    expect(list2[0].summary).toBe("共 4 节课（更新）");
  });
});

describe("AgentUIComponentRegistry Resolution & Fallback Validation", () => {
  it("registers all core generative UI component keys and resolves valid payloads", () => {
    const keys = listRegisteredAgentUIComponentKeys();
    expect(keys).toEqual(
      expect.arrayContaining([
        "timetable_conflict_preview",
        "knowledge_graph_mini",
        "approval_and_reminder_list",
        "gradebook_distribution_chart",
        "weak_point_practice",
        "mistake_review",
        "mistake_created",
        "socratic_tutor",
      ]),
    );

    const gbCard: AgentResultCard = {
      cardType: "gradebook_analytics",
      uiComponent: "gradebook_distribution_chart",
      uiPayload: { bands: [{ key: "90+", label: "优秀", count: 5, percent: 25 }] },
    };
    expect(getCardRegistryKey(gbCard)).toBe("gradebook_distribution_chart");
    expect(resolveAgentUIComponent(gbCard)?.key).toBe("gradebook_distribution_chart");
  });

  it("returns null (graceful fallback) for unknown components or malformed payloads", () => {
    expect(
      resolveAgentUIComponent({ uiComponent: "future_unknown_v2", title: "未来卡片" }),
    ).toBeNull();

    // Missing bands array -> validator rejects -> safe fallback to generic card
    expect(
      resolveAgentUIComponent({
        uiComponent: "gradebook_distribution_chart",
        uiPayload: { bands: [] },
      }),
    ).toBeNull();

    // Missing nodes array -> validator rejects
    expect(
      resolveAgentUIComponent({
        uiComponent: "knowledge_graph_mini",
        uiPayload: { nodes: "invalid" },
      }),
    ).toBeNull();
  });
});

describe("Specialized Generative UI Cards & Semantic Theme Tokens", () => {
  it("renders all 6 specialized cards and action bar cleanly via SSR with aria-live status", () => {
    const ttHtml = renderToStaticMarkup(
      React.createElement(TimetableConflictPreviewCard, {
        card: {
          title: "高一1班课表",
          summary: "检测到 1 处冲突",
          uiPayload: {
            conflictCount: 1,
            conflictsByType: {
              teacher: [{ dayOfWeek: "Mon", startTime: "08:00", endTime: "08:45", entityLabel: "王老师" }],
            },
            days: [
              {
                dayOfWeek: "Mon",
                slots: [{ id: "s1", startTime: "08:00", endTime: "08:45", subject: "数学", hasConflict: true }],
              },
            ],
          },
          followUpChips: [{ id: "c1", label: "推荐调课", prompt: "请推荐调课方案" }],
        },
      }),
    );
    expect(ttHtml).toContain("agent-card-timetable-conflict");
    expect(ttHtml).toContain("1 处冲突");
    expect(ttHtml).toContain("aria-live=\"polite\"");

    const kgHtml = renderToStaticMarkup(
      React.createElement(KnowledgeGraphMiniCard, {
        card: {
          title: "张小明知识图谱",
          uiPayload: {
            summary: { totalNodes: 2, masteredCount: 1, weakCount: 1 },
            nodes: [
              { id: "n1", nameZh: "一次函数", pKnow: 0.35, masteryBand: "weak" },
              { id: "n2", nameZh: "一元一次方程", pKnow: 0.85, masteryBand: "mastered" },
            ],
            edges: [{ sourceNodeId: "n2", targetNodeId: "n1", relationType: "prerequisite" }],
          },
        },
      }),
    );
    expect(kgHtml).toContain("agent-card-kg-edges");
    expect(kgHtml).toContain("一元一次方程");
    expect(kgHtml).toContain("一次函数");

    const appHtml = renderToStaticMarkup(
      React.createElement(ApprovalAndReminderCard, {
        card: {
          title: "请假与公告",
          uiPayload: {
            leaves: [
              {
                requestId: "lv_1",
                studentName: "李华",
                leaveType: "sick",
                status: "pending",
                actions: [{ id: "approve-lv_1", label: "批准请假", kind: "invoke_tool" }],
              },
            ],
            announcements: [
              {
                announcementId: "ann_1",
                titleZh: "家长会通知",
                acknowledgedCount: 3,
                totalParents: 5,
                unreadParents: 2,
                actions: [{ id: "remind-ann_1", label: "一键催读 (2人)", kind: "invoke_tool" }],
              },
            ],
          },
        },
      }),
    );
    expect(appHtml).toContain("批准请假");
    expect(appHtml).toContain("一键催读 (2人)");

    const gbHtml = renderToStaticMarkup(
      React.createElement(GradebookDistributionCard, {
        card: {
          title: "初二1班成绩分析",
          uiPayload: {
            averagePercent: 81.5,
            passRatePercent: 90,
            bands: [
              { key: "90+", label: "优秀 (90+)", count: 10, percent: 25, tone: "success" },
              { key: "<60", label: "待提升 (<60)", count: 4, percent: 10, tone: "danger" },
            ],
            atRiskStudents: [{ studentId: "stu_1", displayName: "赵雷", average: 55 }],
          },
        },
      }),
    );
    expect(gbHtml).toContain("agent-card-score-bands");
    expect(gbHtml).toContain("赵雷");

    const practiceHtml = renderToStaticMarkup(
      React.createElement(PracticeAndMistakeCard, {
        card: {
          cardType: "weak_point_practice",
          title: "薄弱点专项练习",
          items: [{ id: "q1", title: "第 1 题 · 解方程", badge: "10 分" }],
        },
      }),
    );
    expect(practiceHtml).toContain("agent-card-practice-mistake");

    const tutorHtml = renderToStaticMarkup(
      React.createElement(SocraticTutorEntryCard, {
        card: {
          cardType: "socratic_tutor",
          title: "苏格拉底辅导",
          actions: [{ id: "open-socratic", label: "打开苏格拉底辅导", kind: "navigate" }],
        },
      }),
    );
    expect(tutorHtml).toContain("agent-card-socratic-tutor");
    expect(tutorHtml).toContain("打开苏格拉底辅导");

    const barHtml = renderToStaticMarkup(
      React.createElement(AgentCardActionBar, {
        card: {
          actions: [{ id: "a1", label: "确认执行", kind: "confirm" }],
          followUpChips: [{ id: "f1", label: "继续追问", prompt: "下一步做什么？" }],
        },
      }),
    );
    expect(barHtml).toContain("agent-card-action-a1");
    expect(barHtml).toContain("agent-card-chip-f1");
  });

  it("eliminates all hardcoded light Tailwind classes in AgentResultCardView.tsx in favor of --tone-* tokens", () => {
    const viewPath = path.resolve(
      process.cwd(),
      "src/client/components/agent/AgentResultCardView.tsx",
    );
    const source = fs.readFileSync(viewPath, "utf8");
    const forbiddenClasses = [
      "bg-white",
      "bg-slate-50",
      "bg-emerald-50",
      "bg-amber-50",
      "bg-rose-50",
      "text-slate-900",
      "border-slate-200",
      "text-emerald-700",
      "text-amber-700",
      "text-rose-700",
    ];
    for (const cls of forbiddenClasses) {
      expect(source).not.toContain(cls);
    }
    expect(source).toContain("--tone-success-bg");
    expect(source).toContain("--tone-warning-bg");
    expect(source).toContain("--tone-danger-bg");
    expect(source).toContain("--tone-neutral-bg");
  });
});
