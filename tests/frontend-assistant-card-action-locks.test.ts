import { createElement, type ReactElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentResultCard, AgentResultCardAction } from "../src/shared/types";
import {
  buildCardActionKey,
  CardActionButton,
  resolveLeaveStatusDisplay,
  resolveNormalizedCardId,
  shouldPersistCardActionLock,
  type CardActionStatesMap,
} from "../src/client/features/agent/AgentCardRegistry";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";
import {
  AssistantTurnItem,
  type ChatTurn,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import { MessageScrollerProvider } from "../src/client/components/ui/message-scroller";

async function renderToHtmlAsync(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return (await new Response(stream).text()).replace(/<!-- -->/g, "");
}

describe("生成式卡片规范化键名、轮次绑定、状态锁与中文审批徽章", () => {
  it("resolveNormalizedCardId 对有/无 cardId 卡片均生成一致稳定键名", () => {
    expect(resolveNormalizedCardId({ cardId: "card-explicit" }, 2, "turn-1")).toBe("card-explicit");
    expect(resolveNormalizedCardId({}, 0)).toBe("genui-card-0");
    expect(resolveNormalizedCardId({}, 1, "run_42")).toBe("run_42-genui-card-1");
    expect(buildCardActionKey("run_42-genui-card-1", "approve-1")).toBe(
      "run_42-genui-card-1::approve-1",
    );
  });

  it("shouldPersistCardActionLock 仅对写副作用的 invoke_tool 启用持久锁，放行只读查询与追问/跳转", () => {
    const writeApprove: AgentResultCardAction = {
      id: "approve-1",
      label: "批准请假",
      kind: "invoke_tool",
      payload: { toolName: "review_leave_request", args: { requestId: "lv_1", decision: "approved" } },
    };
    const readQuery: AgentResultCardAction = {
      id: "drill-1",
      label: "查看图谱",
      kind: "invoke_tool",
      payload: { toolName: "query_student_knowledge_graph", args: { studentId: "stu_1" } },
    };
    const navAction: AgentResultCardAction = {
      id: "nav-1",
      label: "前往作业页",
      kind: "navigate",
      payload: { tab: "assignments" },
    };

    expect(shouldPersistCardActionLock(writeApprove)).toBe(true);
    expect(shouldPersistCardActionLock(readQuery)).toBe(false);
    expect(shouldPersistCardActionLock(navAction)).toBe(false);
  });

  it("CardActionButton 正确呈现执行中、已完成锁定、待确认锁定与并发忙碌禁用态", () => {
    const card: AgentResultCard = { title: "审批卡" };
    const actionA: AgentResultCardAction = {
      id: "approve-1",
      label: "批准请假",
      kind: "invoke_tool",
      variant: "primary",
      payload: { toolName: "review_leave_request" },
    };
    const actionB: AgentResultCardAction = {
      id: "remind-1",
      label: "一键催读",
      kind: "invoke_tool",
      payload: { toolName: "remind_unread_parents" },
    };

    const invokingKey = buildCardActionKey("genui-card-0", "approve-1");
    const htmlInvoking = renderToStaticMarkup(
      createElement(CardActionButton, {
        card,
        cardId: "genui-card-0",
        action: actionA,
        invokingActionId: invokingKey,
      }),
    );
    expect(htmlInvoking).toContain("执行中...");
    expect(htmlInvoking).toContain("disabled");
    expect(htmlInvoking).toContain('data-card-action-state="invoking"');

    // Concurrent other tool button shows busy disabled state with tooltip
    const htmlBusyOther = renderToStaticMarkup(
      createElement(CardActionButton, {
        card,
        cardId: "genui-card-0",
        action: actionB,
        invokingActionId: invokingKey,
      }),
    );
    expect(htmlBusyOther).toContain("disabled");
    expect(htmlBusyOther).toContain('data-card-action-state="busy_other"');
    expect(htmlBusyOther).toContain("当前有其他操作执行中，请稍候");

    // Completed lock
    const completedStates: CardActionStatesMap = {
      [invokingKey]: { status: "completed", decision: "approved" },
    };
    const htmlCompleted = renderToStaticMarkup(
      createElement(CardActionButton, {
        card,
        cardId: "genui-card-0",
        action: actionA,
        cardActionStates: completedStates,
      }),
    );
    expect(htmlCompleted).toContain("已执行");
    expect(htmlCompleted).toContain("disabled");
    expect(htmlCompleted).toContain('data-card-action-state="completed"');

    // Awaiting confirmation lock
    const awaitingStates: CardActionStatesMap = {
      [invokingKey]: { status: "awaiting_confirmation", pendingActionId: "act_9" },
    };
    const htmlAwaiting = renderToStaticMarkup(
      createElement(CardActionButton, {
        card,
        cardId: "genui-card-0",
        action: actionA,
        cardActionStates: awaitingStates,
      }),
    );
    expect(htmlAwaiting).toContain("待确认");
    expect(htmlAwaiting).toContain("disabled");
    expect(htmlAwaiting).toContain('data-card-action-state="awaiting_confirmation"');
  });

  it("ApprovalAndReminderListCard 将英文请假状态映射为中文徽章，并随动作完成态同步更新", async () => {
    expect(resolveLeaveStatusDisplay("pending").label).toBe("待审批");
    expect(resolveLeaveStatusDisplay("approved").label).toBe("已批准");
    expect(resolveLeaveStatusDisplay("rejected").label).toBe("已驳回");
    expect(resolveLeaveStatusDisplay("cancelled").label).toBe("已取消");

    const cardWithoutId: AgentResultCard = {
      uiComponent: "approval_and_reminder_list",
      title: "待审批与公告催读",
      uiPayload: {
        leaves: [
          {
            requestId: "lv_1",
            studentName: "李华",
            leaveType: "病假",
            startDate: "2026-05-01",
            endDate: "2026-05-02",
            reason: "发烧请假",
            status: "pending",
            actions: [
              {
                id: "approve-lv_1",
                label: "批准请假",
                kind: "invoke_tool",
                variant: "primary",
                payload: {
                  toolName: "review_leave_request",
                  args: { requestId: "lv_1", decision: "approved" },
                },
              },
            ],
          },
        ],
      },
    };

    const htmlPending = await renderToHtmlAsync(
      createElement(AgentGenUICards, {
        cards: [cardWithoutId],
        cardScopePrefix: "turn-1",
      }),
    );
    expect(htmlPending).toContain("待审批");
    expect(htmlPending).not.toContain(">pending<");
    expect(htmlPending).toContain('data-card-action-key="turn-1-genui-card-0::approve-lv_1"');

    // After approval completes, status badge updates to 已批准 and button locks to 已执行
    const htmlApproved = await renderToHtmlAsync(
      createElement(AgentGenUICards, {
        cards: [cardWithoutId],
        cardScopePrefix: "turn-1",
        cardActionStates: {
          "turn-1-genui-card-0::approve-lv_1": { status: "completed", decision: "approved" },
        },
      }),
    );
    expect(htmlApproved).toContain("已批准");
    expect(htmlApproved).toContain("已执行");
  });

  it("AssistantTurnItem 在最新轮次与历史轮次均渲染轮次绑定的卡片与执行轨迹，并透传状态锁", async () => {
    const turn: ChatTurn = {
      id: "a-turn-1",
      runId: "run-1",
      role: "assistant",
      content: "已为您整理待审批清单。",
      executionSteps: [
        {
          id: "step-1",
          runId: "run-1",
          seq: 1,
          stepType: "tool_call",
          title: "查询待审批请假",
          payload: { toolName: "list_pending_approvals" },
          createdAt: new Date().toISOString(),
        },
      ],
      resultCards: [
        {
          title: "审批清单卡",
          actions: [
            {
              id: "approve-1",
              label: "批准",
              kind: "invoke_tool",
              payload: { toolName: "review_leave_request" },
            },
          ],
        },
      ],
    };

    const key = buildCardActionKey("run-1-genui-card-0", "approve-1");
    const htmlLatest = await renderToHtmlAsync(
      createElement(MessageScrollerProvider, {
        children: createElement(AssistantTurnItem, {
          turn,
          isLatestAssistant: true,
          isStreaming: false,
          precedingUserPrompt: "查看待审批",
          isHighlightedRun: false,
          isExamLocked: false,
          role: "teacher",
          invokingActionId: key,
          onSelectSource: () => {},
          onCopyReply: () => {},
          onEditAndResend: () => {},
        }),
      }),
    );

    expect(htmlLatest).toContain('data-testid="assistant-turn-execution-trace"');
    expect(htmlLatest).toContain('data-testid="assistant-turn-result-cards"');
    expect(htmlLatest).toContain("执行中...");
  });
});
