import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AgentExecutionTrace,
  formatStepPayloadPreview,
} from "../src/client/components/agent/AgentExecutionTrace";
import {
  AgentHitlActionCard,
  formatHitlCountdown,
} from "../src/client/components/agent/AgentHitlActionCard";
import { AgentResultCardView } from "../src/client/components/agent/AgentResultCardView";
import { AgentRunRow } from "../src/client/components/agent/GlobalAgentDrawer";
import { I18nProvider } from "../src/client/i18n/context";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentRunItem,
  AgentRunStepItem,
} from "../src/shared/types";

function makeBaseAction(overrides: Partial<AgentPendingActionItem> = {}): AgentPendingActionItem {
  return {
    id: "agact_test_1",
    runId: "agrun_test_1",
    sessionId: "agses_test_1",
    stepSeq: 2,
    schoolId: "sch_1",
    actorUserId: "usr_t1",
    actorRole: "teacher",
    toolName: "create_announcement",
    toolCallId: "tc_1",
    riskLevel: "write",
    title: "发布班级通知",
    summary: "向高一(1)班家长发送周测通知",
    impactSummary: "将推送站内通知给目标班级家长",
    paramsSnapshot: { titleZh: "周测提醒", bodyZh: "周五进行数学周测" },
    editableFields: [
      { name: "titleZh", label: "通知标题", type: "string", required: true },
    ],
    editedParams: null,
    idempotencyKey: "idem_test_1",
    status: "pending",
    expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeBaseRun(overrides: Partial<AgentRunItem> = {}): AgentRunItem {
  return {
    id: "agrun_test_1",
    sessionId: "agses_test_1",
    sessionTitle: "期中教学复盘",
    schoolId: "sch_1",
    userId: "usr_t1",
    role: "teacher",
    studentId: null,
    status: "completed",
    provider: "mock",
    model: "mock-demo",
    locale: "zh-CN",
    inputMessage: "请汇总本周班级考勤情况",
    finalOutput: "本周整体出勤率为 97.5%。",
    resultCards: [],
    errorCode: null,
    errorMessage: null,
    lastSeq: 3,
    heartbeatAt: new Date().toISOString(),
    timeoutAt: new Date(Date.now() + 60_000).toISOString(),
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Agent HITL expiry governance, trace payload, result card metrics, retry & fallback banner", () => {
  it("formats MM:SS countdown accurately", () => {
    expect(formatHitlCountdown(0)).toBe("00:00");
    expect(formatHitlCountdown(-5000)).toBe("00:00");
    expect(formatHitlCountdown(65_000)).toBe("01:05");
    expect(formatHitlCountdown(599_100)).toBe("10:00");
  });

  it("renders live countdown badge with expiring-soon warning when remaining < 2 minutes", () => {
    const soonAction = makeBaseAction({
      id: "agact_soon",
      expiresAt: new Date(Date.now() + 75_000).toISOString(),
    });
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentHitlActionCard, {
          action: soonAction,
          role: "teacher",
          onConfirm: async () => true,
          onCancel: async () => true,
        }),
      ),
    );

    expect(html).toContain('data-testid="hitl-countdown-agact_soon"');
    expect(html).toContain('data-expiring-soon="true"');
    expect(html).toContain("即将过期");
  });

  it("renders expired banner and re-initiate button when action status is expired", () => {
    const expiredAction = makeBaseAction({
      id: "agact_expired",
      status: "expired",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentHitlActionCard, {
          action: expiredAction,
          role: "teacher",
          onConfirm: async () => true,
          onCancel: async () => true,
          onReinitiate: async () => true,
        }),
      ),
    );

    expect(html).toContain('data-hitl-status="expired"');
    expect(html).toContain('data-testid="hitl-expired-panel-agact_expired"');
    expect(html).toContain('data-testid="hitl-reinitiate-btn-agact_expired"');
    expect(html).toContain("基于当前参数重新发起");
    expect(html).not.toContain('data-testid="hitl-confirm-btn-agact_expired"');
  });

  it("renders AgentResultCardView cleanly for both array ResultCardMetric[] and legacy object metrics", () => {
    const cards: AgentResultCard[] = [
      {
        cardId: "card_array_metrics",
        title: "考勤统计",
        metrics: [
          { label: "出勤率", value: "98%", tone: "success" },
          { label: "迟到人数", value: 2, unit: "人", tone: "warning" },
        ],
      },
      {
        cardId: "card_legacy_metrics",
        title: "历史兼容卡片",
        metrics: { 平均分: 89.5, 已批改: "36/38" },
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentResultCardView, { cards }),
      ),
    );

    expect(html).toContain("出勤率");
    expect(html).toContain("98%");
    expect(html).toContain("迟到人数");
    expect(html).toContain("平均分");
    expect(html).toContain("89.5");
  });

  it("renders per-step payload toggle button in AgentExecutionTrace and truncates oversized payloads", () => {
    const steps: AgentRunStepItem[] = [
      {
        id: "st_1",
        runId: "agrun_1",
        seq: 1,
        stepType: "tool_call",
        title: "调用考勤查询",
        payload: { toolName: "get_attendance", classId: "cls_1" },
        createdAt: new Date().toISOString(),
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentExecutionTrace, {
          status: "completed",
          steps,
          defaultExpanded: true,
        }),
      ),
    );

    expect(html).toContain('data-testid="trace-step-payload-toggle-1"');
    expect(html).toContain("查看详情");

    const huge = formatStepPayloadPreview({ blob: "a".repeat(3000) });
    expect(huge).toContain("... (truncated)");
  });

  it("renders explicit fallback transparency banner and terminal retry button in AgentRunRow", () => {
    const failedFallbackRun = makeBaseRun({
      id: "agrun_fail_fb",
      status: "failed",
      finalOutput: "",
      errorMessage: "模型请求超时",
      usedFallback: true,
      fallbackReason: "当前环境未配置真实模型，已使用本地演示降级响应",
    });

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentRunRow, {
          run: failedFallbackRun,
          steps: [],
          actions: [],
          streamingDraft: "",
          connState: "idle",
          role: "teacher",
          accent: "indigo",
          isFocused: false,
          focusedActionId: null,
          onConfirmAction: async () => true,
          onCancelAction: async () => true,
          onOpenInWorkspace: async () => true,
          onExecuteCardAction: async () => ({ ok: true }),
          onFollowUp: () => {},
          onReconnectRun: () => {},
          onCancelRun: () => {},
          onRetryRun: () => {},
        }),
      ),
    );

    expect(html).toContain('data-testid="agent-fallback-banner-agrun_fail_fb"');
    expect(html).toContain("演示降级模式");
    expect(html).toContain("当前环境未配置真实模型，已使用本地演示降级响应");
    expect(html).toContain('data-testid="agent-retry-run-btn-agrun_fail_fb"');
    expect(html).toContain("重试");
  });
});
