import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentContextPayload, AgentResultCard } from "../src/shared/types";
import { buildContextActionChips } from "../src/client/lib/agent-prompts";
import {
  AgentWorkspaceActionBus,
  DEFAULT_WORKSPACE_ACTION_TTL_MS,
  resolveWorkspacePrefillTarget,
} from "../src/client/lib/agent-store";

describe("AgentWorkspaceActionBus delivery receipt, expiry & scope isolation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-01T08:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers immediately when a mounted handler returns true and invokes onDelivered", () => {
    const bus = new AgentWorkspaceActionBus();
    const deliveredTypes: string[] = [];

    bus.registerHandler({
      sourceId: "gradebook-panel",
      scopeKey: "t1::teacher::default",
      targetTab: "classes",
      formKeys: ["gradebook_weights"],
      handler: (action) =>
        action.type === "prefillForm" && action.targetFormKey === "gradebook_weights",
    });

    const result = bus.dispatch(
      "t1::teacher::default",
      {
        type: "prefillForm",
        targetTab: "classes",
        targetFormKey: "gradebook_weights",
        draftValues: { classId: "c1" },
      },
      {
        onDelivered: (action) => deliveredTypes.push(action.type),
      },
    );

    expect(result.delivered).toBe(true);
    expect(deliveredTypes).toEqual(["prefillForm"]);
    expect(bus.getQueuedActions("t1::teacher::default")).toHaveLength(0);
  });

  it("queues draft when coordinator returns false and delivers via markDelivered", () => {
    const bus = new AgentWorkspaceActionBus();
    const deliveredIds: string[] = [];

    // Top-level workspace coordinator returns false on prefillForm so target form confirms delivery
    bus.registerHandler({
      sourceId: "teacher-workspace",
      scopeKey: "t1::teacher::default",
      handler: () => false,
    });

    const result = bus.dispatch(
      "t1::teacher::default",
      {
        type: "prefillForm",
        targetTab: "admin",
        targetFormKey: "announcement",
        draftValues: { title: "期中家长会通知" },
      },
      {
        onDelivered: (action) => {
          if (action.id) deliveredIds.push(action.id);
        },
      },
    );

    expect(result.delivered).toBe(false);
    expect(result.queuedId).toBeTruthy();
    expect(deliveredIds).toEqual([]);

    const queued = bus.getQueuedActions("t1::teacher::default");
    expect(queued).toHaveLength(1);
    expect(queued[0]?.action.draftValues).toEqual({ title: "期中家长会通知" });

    // Strict scope isolation: another user/role cannot see teacher's queued draft
    expect(bus.getQueuedActions("p1::parent::child-1")).toHaveLength(0);

    // Target panel mounts and marks draft delivered
    const ok = bus.markDelivered("t1::teacher::default", result.queuedId!);
    expect(ok).toBe(true);
    expect(deliveredIds).toEqual([result.queuedId!]);
    expect(bus.getQueuedActions("t1::teacher::default")).toHaveLength(0);
  });

  it("prunes expired pending drafts and notifies onExpired callbacks", () => {
    const bus = new AgentWorkspaceActionBus();
    const expiredIds: string[] = [];

    const result = bus.dispatch(
      "t1::teacher::default",
      {
        type: "prefillForm",
        targetTab: "classes",
        targetFormKey: "attendance",
        draftValues: { classId: "c1" },
      },
      {
        onExpired: (action) => {
          if (action.id) expiredIds.push(action.id);
        },
      },
    );

    expect(bus.getQueuedActions("t1::teacher::default")).toHaveLength(1);

    vi.advanceTimersByTime(DEFAULT_WORKSPACE_ACTION_TTL_MS + 1000);
    const prunedCount = bus.pruneExpiredNow();
    expect(prunedCount).toBe(1);
    expect(expiredIds).toEqual([result.queuedId!]);
    expect(bus.getQueuedActions("t1::teacher::default")).toHaveLength(0);
  });

  it("calibrates attendance and leave-review prefill targets to the classes tab", () => {
    expect(resolveWorkspacePrefillTarget("record_class_attendance")?.tab).toBe("classes");
    expect(resolveWorkspacePrefillTarget("review_leave_request")?.tab).toBe("classes");
    expect(resolveWorkspacePrefillTarget("create_class_assignment")?.tab).toBe("grading");
    expect(resolveWorkspacePrefillTarget("publish_announcement")?.tab).toBe("admin");
    expect(resolveWorkspacePrefillTarget("send_home_school_message", "teacher")?.tab).toBe(
      "messages",
    );
    expect(resolveWorkspacePrefillTarget("send_home_school_message", "parent")?.tab).toBe(
      "communication",
    );
  });

  it("queues cross-child prefillForm on target child scopeKey, preserves it across clearScope(prevScopeKey), and delivers on rebindScope", () => {
    const bus = new AgentWorkspaceActionBus();
    const childAScope = "p1::parent::child-a";
    const childBScope = "p1::parent::child-b";
    const deliveredPayloads: Array<Record<string, unknown>> = [];
    const onDeliveredSpy = vi.fn();

    // Parent is currently viewing child A with leave-form handler registered under child A's scope
    bus.registerHandler({
      sourceId: "parent-leave-form",
      scopeKey: childAScope,
      targetTab: "attendance",
      formKeys: ["leave_request"],
      handler: (action) => {
        if (action.type === "prefillForm" && action.targetFormKey === "leave_request") {
          deliveredPayloads.push(action.draftValues ?? {});
          return true;
        }
        return false;
      },
    });

    // Parent triggers a cross-child prefillForm targeting child B
    const dispatchRes = bus.dispatch(
      childBScope,
      {
        id: "draft_child_b_leave",
        type: "prefillForm",
        targetTab: "attendance",
        targetFormKey: "leave_request",
        childStudentId: "child-b",
        draftValues: { studentId: "child-b", reason: "发烧请假一天" },
      },
      {
        onDelivered: onDeliveredSpy,
      },
    );

    // Must queue under child B's scope without delivering to child A's active handler
    expect(dispatchRes.delivered).toBe(false);
    expect(deliveredPayloads).toEqual([]);
    expect(bus.getQueuedActions(childBScope)).toHaveLength(1);

    // Scope switch useEffect clears ONLY prevScopeKey (child A), preserving child B's queued draft
    bus.clearScope(childAScope);
    expect(bus.getQueuedActions(childBScope)).toHaveLength(1);

    // rebindScope(childBScope) rebinds mounted handler and flushes child B's queued draft immediately
    const deliveredCount = bus.rebindScope(childBScope);
    expect(deliveredCount).toBe(1);
    expect(deliveredPayloads).toEqual([{ studentId: "child-b", reason: "发烧请假一天" }]);
    expect(onDeliveredSpy).toHaveBeenCalledTimes(1);
    expect(bus.getQueuedActions(childBScope)).toHaveLength(0);
  });
});

describe("buildContextActionChips empty-state deduplication & uiPayload extraction", () => {
  const baseContext: AgentContextPayload = {
    role: "teacher",
    activeTab: "overview",
    tabLabel: "工作台",
    classId: "class-1",
    className: "高一(1)班",
  };

  it("returns empty chips on clean empty state to avoid duplicating empty-state prompts", () => {
    const chips = buildContextActionChips({
      role: "teacher",
      context: baseContext,
      locale: "zh-CN",
      latestCards: [],
      hasRuns: false,
    });
    expect(chips).toEqual([]);
  });

  it("extracts action chips from card.uiPayload instead of card.data", () => {
    const cards: AgentResultCard[] = [
      {
        cardType: "lesson_plan_draft",
        title: "二次函数教案草稿",
        uiPayload: {
          topic: "二次函数与一元二次方程",
          subject: "数学",
          grade: "高一",
          objectives: ["理解二次函数零点与方程根的关系"],
        },
      },
      {
        cardType: "home_school_message",
        title: "期中沟通草稿",
        uiPayload: {
          subject: "期中数学学情反馈",
          body: "张三近期二次函数单元进步明显。",
        },
      },
    ];

    const chips = buildContextActionChips({
      role: "teacher",
      context: baseContext,
      locale: "zh-CN",
      latestCards: cards,
      hasRuns: true,
    });

    const lessonChip = chips.find((c) => c.id.startsWith("card-prefill-lesson"));
    expect(lessonChip).toBeDefined();
    expect(lessonChip?.kind).toBe("prefill_form");
    expect(lessonChip?.action.targetTab).toBe("lesson-prep");
    expect(lessonChip?.action.draftValues?.topic).toBe("二次函数与一元二次方程");

    const msgChip = chips.find((c) => c.id.startsWith("card-prefill-msg"));
    expect(msgChip).toBeDefined();
    expect(msgChip?.kind).toBe("prefill_form");
    expect(msgChip?.action.targetTab).toBe("messages");
    expect(msgChip?.action.draftValues?.body).toBe("张三近期二次函数单元进步明显。");
  });
});
