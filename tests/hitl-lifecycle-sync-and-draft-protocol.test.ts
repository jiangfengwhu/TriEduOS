import fs from "node:fs";
import path from "node:path";
import React, { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  PARENT_GLOBAL_SCOPE_TOOLS,
  filterParentPendingActions,
  resolveWorkspaceRefreshDomains,
  type AgentActionTerminalEvent,
  type PendingWorkspaceDraft,
} from "../src/client/lib/agent-store";
import {
  AgentCardActionBar,
  resolveChipKey,
} from "../src/client/components/agent/AgentCardActionBar";
import ApprovalAndReminderCard, {
  deriveApprovalCardOverlay,
} from "../src/client/components/agent/cards/ApprovalAndReminderCard";
import AssignmentGradingCard, {
  deriveGradingCardOverlay,
} from "../src/client/components/agent/cards/AssignmentGradingCard";
import PracticeAndMistakeCard from "../src/client/components/agent/cards/PracticeAndMistakeCard";
import { useWorkspaceDraftConsumer } from "../src/client/agent/useWorkspaceDraftConsumer";
import type { AgentPendingActionItem, AgentResultCard } from "../src/shared/types";

const mockAgentHooks = vi.hoisted(() => ({
  peekWorkspaceDraft: vi.fn(),
  consumeWorkspaceDraft: vi.fn(),
  registerContextLayer: vi.fn(),
  unregisterContextLayer: vi.fn(),
  registerWorkspaceActionHandler: vi.fn(),
  unregisterWorkspaceActionHandler: vi.fn(),
  subscribeActionTerminal: vi.fn(),
  terminalActionsById: {} as Record<string, AgentActionTerminalEvent>,
}));

vi.mock("../src/client/agent/GlobalAgentProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/agent/GlobalAgentProvider")>();
  return {
    ...actual,
    useOptionalGlobalAgentActions: () => ({
      peekWorkspaceDraft: mockAgentHooks.peekWorkspaceDraft,
      consumeWorkspaceDraft: mockAgentHooks.consumeWorkspaceDraft,
      registerContextLayer: mockAgentHooks.registerContextLayer,
      unregisterContextLayer: mockAgentHooks.unregisterContextLayer,
      registerWorkspaceActionHandler: mockAgentHooks.registerWorkspaceActionHandler,
      unregisterWorkspaceActionHandler: mockAgentHooks.unregisterWorkspaceActionHandler,
      subscribeActionTerminal: mockAgentHooks.subscribeActionTerminal,
    }),
    useOptionalGlobalAgentStream: () => ({
      terminalActionsById: mockAgentHooks.terminalActionsById,
    }),
  };
});

type ReactInternals = { H: unknown };

function getReactInternals(): ReactInternals {
  return (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: ReactInternals;
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
}

function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function createHarness<Props>(
  Component: (props: Props) => ReactElement | null,
  initialProps: Props,
) {
  const slots: unknown[] = [];
  const cleanups = new Map<number, (() => void) | void>();
  let pendingEffects: Array<{ index: number; effect: () => void | (() => void) }> = [];
  let cursor = 0;
  let currentProps = initialProps;
  let lastElement: ReactElement | null = null;
  let dirty = false;
  let rendering = false;
  let unmounted = false;

  const scheduleRender = () => {
    if (unmounted) return;
    if (rendering) {
      dirty = true;
      return;
    }
    renderCycle();
  };

  const dispatcher = {
    useState<T>(initialState: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const idx = cursor++;
      if (slots.length <= idx) {
        const value =
          typeof initialState === "function" ? (initialState as () => T)() : initialState;
        const setter = (next: T | ((prev: T) => T)) => {
          const prev = slots[idx] as { value: T; setter: typeof setter };
          const resolved =
            typeof next === "function" ? (next as (p: T) => T)(prev.value) : next;
          if (!Object.is(prev.value, resolved)) {
            prev.value = resolved;
            scheduleRender();
          }
        };
        slots.push({ value, setter });
      }
      const slot = slots[idx] as { value: T; setter: (next: T | ((prev: T) => T)) => void };
      return [slot.value, slot.setter];
    },
    useRef<T>(initialValue: T): { current: T } {
      const idx = cursor++;
      if (slots.length <= idx) {
        slots.push({ current: initialValue });
      }
      return slots[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      const idx = cursor++;
      const prev = slots[idx] as { value: T; deps?: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory();
        slots[idx] = { value, deps };
        return value;
      }
      return prev.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]): T {
      const idx = cursor++;
      const prev = slots[idx] as { fn: T; deps: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { fn, deps };
        return fn;
      }
      return prev.fn;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      const prev = slots[idx] as { deps?: readonly unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { deps };
        pendingEffects.push({ index: idx, effect });
      }
    },
    useContext<T>(ctx: React.Context<T>): T {
      return (ctx as unknown as { _currentValue: T })._currentValue;
    },
  };

  function renderCycle() {
    if (unmounted) return;
    let guard = 0;
    do {
      dirty = false;
      rendering = true;
      cursor = 0;
      const internals = getReactInternals();
      const prevH = internals.H;
      internals.H = dispatcher;
      try {
        lastElement = Component(currentProps);
      } finally {
        internals.H = prevH;
        rendering = false;
      }
      const effects = pendingEffects;
      pendingEffects = [];
      for (const item of effects) {
        const prevCleanup = cleanups.get(item.index);
        if (typeof prevCleanup === "function") prevCleanup();
        cleanups.set(item.index, item.effect());
      }
      guard += 1;
      if (guard > 30) throw new Error("Infinite render loop in test harness");
    } while (dirty);
  }

  renderCycle();

  return {
    get element() {
      return lastElement;
    },
    rerender(nextProps: Props) {
      currentProps = nextProps;
      renderCycle();
    },
    unmount() {
      unmounted = true;
      for (const cleanup of cleanups.values()) {
        if (typeof cleanup === "function") cleanup();
      }
      cleanups.clear();
    },
  };
}

function findElements(
  node: unknown,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, acc);
    return acc;
  }
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props && predicate(el)) {
    acc.push(el);
  }
  if (el.props && "children" in el.props) {
    findElements(el.props.children, predicate, acc);
  }
  return acc;
}

function makeAction(
  id: string,
  toolName: string,
  paramsSnapshot: Record<string, unknown>,
  sessionId = "agses_parent_1",
): AgentPendingActionItem {
  return {
    id,
    runId: "agrun_1",
    sessionId,
    stepSeq: 1,
    schoolId: "sch_01",
    actorUserId: "usr_parent_1",
    actorRole: "parent",
    toolName,
    toolCallId: `tc_${id}`,
    riskLevel: "write",
    title: "测试动作",
    summary: "测试摘要",
    impactSummary: "测试影响",
    paramsSnapshot,
    editableFields: [],
    editedParams: null,
    idempotencyKey: `idem_${id}`,
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    expiresAt: "2026-12-26T12:00:00Z",
    result: null,
    errorMessage: null,
    createdAt: "2026-12-26T10:00:00Z",
    updatedAt: "2026-12-26T10:00:00Z",
  };
}

afterEach(() => {
  vi.clearAllMocks();
  mockAgentHooks.terminalActionsById = {};
});

describe("统一事件驱动 HITL 生命周期同步与就绪门控草稿协议", () => {
  describe("1. 家长 HITL 上下文过滤与安全隔离", () => {
    it("严格拦截其他子女动作，同时放行归属当前家长会话的全局公告回执", () => {
      expect(PARENT_GLOBAL_SCOPE_TOOLS.has("acknowledge_parent_announcement")).toBe(true);

      const actions: AgentPendingActionItem[] = [
        makeAction("act-child-a", "submit_leave_request", { studentId: "child-a" }, "agses_1"),
        makeAction("act-child-b", "submit_leave_request", { studentId: "child-b" }, "agses_1"),
        makeAction("act-ann-global-in-scope", "acknowledge_parent_announcement", { announcementId: "ann_1" }, "agses_1"),
        makeAction("act-ann-global-other-session", "acknowledge_parent_announcement", { announcementId: "ann_2" }, "agses_other"),
        makeAction("act-ann-child-b", "acknowledge_parent_announcement", { announcementId: "ann_3", studentId: "child-b" }, "agses_1"),
        makeAction("act-leave-missing-id", "submit_leave_request", { reason: "sick" }, "agses_1"),
      ];

      const allowedSessions = new Set(["agses_1"]);
      const visibleForA = filterParentPendingActions(actions, "child-a", allowedSessions);
      expect(visibleForA.map((a) => a.id)).toEqual([
        "act-child-a",
        "act-ann-global-in-scope",
      ]);

      const visibleForB = filterParentPendingActions(actions, "child-b", allowedSessions);
      expect(visibleForB.map((a) => a.id)).toEqual([
        "act-child-b",
        "act-ann-global-in-scope",
        "act-ann-child-b",
      ]);
    });

    it("resolveWorkspaceRefreshDomains 正确映射工具到对应业务刷新域", () => {
      expect(AGENT_WORKSPACE_REFRESH_EVENT).toBe("trieduos:agent-workspace-refresh");
      expect(resolveWorkspaceRefreshDomains("review_leave_request")).toEqual([
        "attendance",
        "leaves",
      ]);
      expect(resolveWorkspaceRefreshDomains("acknowledge_parent_announcement")).toEqual([
        "announcements",
      ]);
      expect(resolveWorkspaceRefreshDomains("grade_assignment_submission")).toEqual([
        "assignments",
      ]);
      expect(resolveWorkspaceRefreshDomains("unknown_tool")).toEqual([]);
    });
  });

  describe("2. 卡片执行契约与 HITL 终态事件回流", () => {
    it("PracticeAndMistakeCard 区分 awaiting_confirmation、rejected/error 解锁重试与 executed 终态", async () => {
      const listeners = new Set<(ev: AgentActionTerminalEvent) => void>();
      mockAgentHooks.subscribeActionTerminal.mockImplementation(
        (fn: (ev: AgentActionTerminalEvent) => void) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      );

      const card: AgentResultCard = {
        cardType: "practice_and_mistake",
        title: "一次函数专项练习",
        uiPayload: {
          mode: "practice",
          questions: [
            {
              id: "q1",
              prompt: "已知 y = 2x + 1，求 x=2 时的 y 值",
              addMistakeAction: {
                id: "add-mistake-q1",
                label: "加入错题本",
                kind: "invoke_tool",
                payload: { toolName: "add_student_mistake", args: {} },
              },
            },
          ],
        },
      };

      const onAction = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: "awaiting_confirmation" as const,
          pendingActionId: "agact_practice_1",
        })
        .mockRejectedValueOnce(new Error("网络连接超时"))
        .mockResolvedValueOnce({
          ok: true,
          status: "awaiting_confirmation" as const,
          pendingActionId: "agact_practice_2",
        });

      const harness = createHarness(PracticeAndMistakeCard, { card, onAction });

      const getAddBtn = () =>
        findElements(
          harness.element,
          (el) => el.props["data-testid"] === "practice-add-mistake-q1",
        )[0];

      // 1) 点击后返回 awaiting_confirmation -> 进入待确认态而非已完成
      await (getAddBtn().props.onClick as () => Promise<void>)();
      expect(getAddBtn().props.disabled).toBe(true);
      expect(renderToStaticMarkup(harness.element!)).toContain("待确认加入错题本");
      expect(renderToStaticMarkup(harness.element!)).not.toContain("已提交加入错题本");

      // 2) 收到 rejected 终态 -> 解锁按钮并显示可见错误提示
      for (const fn of listeners) {
        fn({
          actionId: "agact_practice_1",
          toolName: "add_student_mistake",
          status: "rejected",
        });
      }
      expect(getAddBtn().props.disabled).toBe(false);
      expect(renderToStaticMarkup(harness.element!)).toContain("已取消确认");

      // 3) 重试抛出异常 -> 捕获并显示内联错误，不锁死按钮
      await (getAddBtn().props.onClick as () => Promise<void>)();
      expect(getAddBtn().props.disabled).toBe(false);
      expect(renderToStaticMarkup(harness.element!)).toContain("网络连接超时");

      // 4) 再次提交待确认并收到 executed 终态 -> 切换为已提交并锁定
      await (getAddBtn().props.onClick as () => Promise<void>)();
      for (const fn of listeners) {
        fn({
          actionId: "agact_practice_2",
          toolName: "add_student_mistake",
          status: "executed",
        });
      }
      expect(getAddBtn().props.disabled).toBe(true);
      expect(renderToStaticMarkup(harness.element!)).toContain("已提交加入错题本");

      harness.unmount();
    });

    it("ApprovalAndReminderCard 与 AssignmentGradingCard 在终态确认后原地更新徽章与计数", () => {
      const approvalOverlay = deriveApprovalCardOverlay(
        [
          {
            requestId: "lv_1",
            studentName: "张小明",
            status: "pending",
            actions: [{ id: "approve-lv_1", label: "批准请假", kind: "invoke_tool" }],
          },
        ],
        [
          {
            announcementId: "ann_1",
            titleZh: "秋游安全须知",
            acknowledgedCount: 2,
            totalParents: 5,
            unreadParents: 3,
          },
        ],
        {
          agact_1: {
            actionId: "agact_1",
            toolName: "review_leave_request",
            status: "executed",
            paramsSnapshot: { requestId: "lv_1", decision: "approved" },
          },
          agact_2: {
            actionId: "agact_2",
            toolName: "remind_unread_parents",
            status: "executed",
            paramsSnapshot: { announcementId: "ann_1" },
          },
          agact_3: {
            actionId: "agact_3",
            toolName: "acknowledge_parent_announcement",
            status: "executed",
            paramsSnapshot: { announcementId: "ann_1" },
          },
        },
      );

      expect(approvalOverlay.leaves[0].status).toBe("approved");
      expect(approvalOverlay.leaves[0].actions).toEqual([]);
      expect(approvalOverlay.announcements[0].reminded).toBe(true);
      expect(approvalOverlay.announcements[0].acknowledgedCount).toBe(3);
      expect(approvalOverlay.announcements[0].unreadParents).toBe(2);

      // SSR 渲染验证 ApprovalAndReminderCard 接入全局终态
      mockAgentHooks.terminalActionsById = {
        agact_1: {
          actionId: "agact_1",
          toolName: "review_leave_request",
          status: "executed",
          paramsSnapshot: { requestId: "lv_1", decision: "approved" },
        },
      };
      const approvalHtml = renderToStaticMarkup(
        React.createElement(ApprovalAndReminderCard, {
          card: {
            cardType: "approval_and_reminder",
            title: "请假与公告",
            uiPayload: {
              leaves: [{ requestId: "lv_1", studentName: "张小明", status: "pending" }],
              announcements: [],
            },
          },
        }),
      );
      expect(approvalHtml).toContain("已批准");

      // AssignmentGradingCard 派生更新状态、分数与筛选计数
      const gradingOverlay = deriveGradingCardOverlay(
        [
          {
            submissionId: "sub_1",
            studentName: "李华",
            status: "submitted",
            actions: [{ id: "grade-sub_1", label: "快捷评分", kind: "invoke_tool" }],
          },
          {
            submissionId: "sub_2",
            studentName: "王芳",
            status: "submitted",
          },
        ],
        { submitted: 2, returned: 0, graded: 0, pending: 1 },
        {
          agact_g1: {
            actionId: "agact_g1",
            toolName: "grade_assignment_submission",
            status: "executed",
            paramsSnapshot: { submissionId: "sub_1", action: "grade", score: 95 },
          },
          agact_g2: {
            actionId: "agact_g2",
            toolName: "grade_assignment_submission",
            status: "executed",
            paramsSnapshot: { submissionId: "sub_2", action: "return", reason: "请补充步骤" },
          },
        },
      );

      expect(gradingOverlay.submissions[0].status).toBe("graded");
      expect(gradingOverlay.submissions[0].score).toBe(95);
      expect(gradingOverlay.submissions[0].actions).toEqual([]);
      expect(gradingOverlay.submissions[1].status).toBe("returned");
      expect(gradingOverlay.submissions[1].returnReason).toBe("请补充步骤");
      expect(gradingOverlay.counts).toEqual({
        submitted: 0,
        returned: 1,
        graded: 1,
        pending: 1,
      });

      mockAgentHooks.terminalActionsById = {
        agact_g1: {
          actionId: "agact_g1",
          toolName: "grade_assignment_submission",
          status: "executed",
          paramsSnapshot: { submissionId: "sub_1", action: "grade", score: 95 },
        },
      };
      const gradingHtml = renderToStaticMarkup(
        React.createElement(AssignmentGradingCard, {
          card: {
            cardType: "assignment_grading",
            title: "作业批改",
            uiPayload: {
              submissions: [{ submissionId: "sub_1", studentName: "李华", status: "submitted" }],
              counts: { submitted: 1, returned: 0, graded: 0, pending: 0 },
            },
          },
        }),
      );
      expect(gradingHtml).toContain("已批改");
      expect(gradingHtml).toContain("95/100");
    });
  });

  describe("3. AgentCardActionBar 键名统一与可见状态提示", () => {
    it("resolveChipKey 统一有/无 ID 追问标签键名，点击后展示可见状态提示条", async () => {
      expect(resolveChipKey({ id: "my-chip", label: "A", prompt: "P" }, 0)).toBe("my-chip");
      expect(resolveChipKey({ label: "无ID标签", prompt: "P" }, 2)).toBe("chip-2");
      expect(resolveChipKey({ id: "   ", label: "空白ID", prompt: "P" }, 1)).toBe("chip-1");

      let resolveFollowUp!: () => void;
      const onFollowUp = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveFollowUp = resolve;
          }),
      );
      const card: AgentResultCard = {
        cardType: "generic",
        title: "测试卡片",
        actions: [{ id: "act-1", label: "确认回执", kind: "invoke_tool" }],
        followUpChips: [{ label: "查看详情", prompt: "请帮我查看详情" }],
      };

      const onAction = vi.fn().mockResolvedValue({
        ok: false,
        status: "failed" as const,
        message: "权限校验未通过",
      });

      const harness = createHarness(AgentCardActionBar, {
        card,
        onAction,
        onFollowUp,
      });

      // 点击无 ID 追问标签 -> 进入加载态，chipKey 为 chip-0 且渲染加载旋转图标
      const chipBtn = findElements(
        harness.element,
        (el) => el.props["data-testid"] === "agent-card-chip-chip-0",
      )[0];
      expect(chipBtn).toBeDefined();
      const clickPromise = (chipBtn.props.onClick as () => Promise<void>)();

      const busyHtml = renderToStaticMarkup(harness.element!);
      expect(busyHtml).toContain("animate-spin");
      expect(busyHtml).toContain("正在追问：查看详情");
      expect(busyHtml).toContain('data-status-tone="pending"');
      expect(busyHtml).not.toContain('class="sr-only" role="status"');

      resolveFollowUp();
      await clickPromise;

      const doneHtml = renderToStaticMarkup(harness.element!);
      expect(doneHtml).toContain("已发送追问：查看详情");
      expect(doneHtml).toContain('data-status-tone="success"');

      // 点击动作失败 -> 渲染可见错误状态提示条
      const actBtn = findElements(
        harness.element,
        (el) => el.props["data-testid"] === "agent-card-action-act-1",
      )[0];
      await (actBtn.props.onClick as () => Promise<void>)();
      const errHtml = renderToStaticMarkup(harness.element!);
      expect(errHtml).toContain("执行失败：权限校验未通过");
      expect(errHtml).toContain('data-status-tone="error"');

      harness.unmount();
    });
  });

  describe("4. 就绪门控草稿消费协议与请假班级保留", () => {
    it("useWorkspaceDraftConsumer 在 isReady=false 时不消费草稿，就绪后先应用成功再销毁", () => {
      const pendingDraft: PendingWorkspaceDraft = {
        id: "draft_cold_1",
        scopeKey: "usr_t1::teacher",
        tab: "messages",
        formKey: "home_school_message",
        label: "家校沟通",
        values: { studentId: "stu_1", parentId: "par_1", body: "请查收作业反馈" },
        createdAt: Date.now(),
      };

      let storedDraft: PendingWorkspaceDraft | null = pendingDraft;
      mockAgentHooks.peekWorkspaceDraft.mockImplementation((formKey?: string) => {
        if (!storedDraft || (formKey && storedDraft.formKey !== formKey)) return null;
        return storedDraft;
      });
      mockAgentHooks.consumeWorkspaceDraft.mockImplementation((formKey?: string) => {
        if (!storedDraft || (formKey && storedDraft.formKey !== formKey)) return null;
        const out = storedDraft;
        storedDraft = null;
        return out;
      });

      const onApplyDraft = vi.fn().mockReturnValue(true);

      function TestPanel({ isReady }: { isReady: boolean }) {
        const consumer = useWorkspaceDraftConsumer({
          sourceId: "test-msg-panel",
          contextLayer: null,
          targetTab: "messages",
          formKeys: ["home_school_message"],
          isReady,
          onApplyDraft,
        });
        return React.createElement("div", {
          "data-applied": consumer.appliedDraft?.draftId ?? "",
        });
      }

      // 1) 冷加载 isReady=false：既不 peek 也不 consume，草稿完好保留
      const harness = createHarness(TestPanel, { isReady: false });
      expect(onApplyDraft).not.toHaveBeenCalled();
      expect(mockAgentHooks.consumeWorkspaceDraft).not.toHaveBeenCalled();
      expect(storedDraft).not.toBeNull();

      // 2) 联系人加载完成 isReady=true：先 peek -> 应用 -> 成功后再 consume
      harness.rerender({ isReady: true });
      expect(onApplyDraft).toHaveBeenCalledTimes(1);
      expect(onApplyDraft).toHaveBeenCalledWith(
        pendingDraft.values,
        expect.objectContaining({ draftId: "draft_cold_1", formKey: "home_school_message" }),
      );
      expect(mockAgentHooks.consumeWorkspaceDraft).toHaveBeenCalledTimes(1);
      expect(storedDraft).toBeNull();

      // 3) 若 onApplyDraft 返回 false，不销毁草稿
      const rejectedDraft: PendingWorkspaceDraft = {
        ...pendingDraft,
        id: "draft_rejected_2",
      };
      storedDraft = rejectedDraft;
      const rejectApply = vi.fn().mockReturnValue(false);
      function RejectPanel() {
        useWorkspaceDraftConsumer({
          sourceId: "reject-panel",
          contextLayer: null,
          targetTab: "messages",
          formKeys: ["home_school_message"],
          isReady: true,
          onApplyDraft: rejectApply,
        });
        return null;
      }
      const rejectHarness = createHarness(RejectPanel, {});
      expect(rejectApply).toHaveBeenCalledTimes(1);
      expect(storedDraft).not.toBeNull();

      harness.unmount();
      rejectHarness.unmount();
    });

    it("ParentTimetableNoticesPanel 在 enrolledClasses 更新时保留已预填的有效请假班级", () => {
      const source = fs.readFileSync(
        path.resolve(
          process.cwd(),
          "src/client/components/parent/ParentTimetableNoticesPanel.tsx",
        ),
        "utf8",
      );
      expect(source).toContain("enrolledClasses.some((cls) => cls.id === prev)");
      expect(source).not.toMatch(/setSelectedLeaveClassId\(enrolledClasses\[0\]\?\.id \?\? ""\);/);
    });
  });
});
