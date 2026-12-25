import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentHitlActionCard } from "../src/client/components/agent/AgentHitlActionCard";
import { AgentResultCardView } from "../src/client/components/agent/AgentResultCardView";
import { getPreferredScrollBehavior } from "../src/client/components/chat/useChatScroll";
import { I18nProvider } from "../src/client/i18n/context";
import { buildContextActionChips } from "../src/client/lib/agent-prompts";
import {
  AgentWorkspaceActionBus,
  buildAgentScopeKey,
  buildInitialHitlDraftValues,
  parseHitlEditedParams,
  resolveHitlEnumLabel,
  resolveHitlFieldWidget,
  resolveWorkspacePrefillTarget,
  type HitlEditableFieldMeta,
  type HitlPendingActionWithMeta,
} from "../src/client/lib/agent-store";
import type { AgentContextPayload, AgentResultCard } from "../src/shared/types";

function mockMatchMedia(reduced: boolean) {
  const matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reduced : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal("window", { matchMedia });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Solution 1: Structured HITL Forms, Localized Enums, Theme Tokens & Workspace Draft Prefill", () => {
  it("initializes and parses structured tag_list arrays without requiring raw JSON editing", () => {
    const lessonAction: Pick<HitlPendingActionWithMeta, "paramsSnapshot" | "editedParams" | "editableFields"> = {
      paramsSnapshot: {
        subject: "数学",
        topic: "一次函数图像与性质",
        durationMinutes: 45,
        stage: "middle",
        objectives: ["理解一次函数概念"],
        keyPoints: ["斜率与截距的几何意义"],
        difficultPoints: ["数形结合求解实际问题"],
      },
      editedParams: null,
      editableFields: [
        { name: "topic", label: "教案课题", labelEn: "Lesson Topic", type: "string", required: true, widget: "text" },
        {
          name: "stage",
          label: "学段",
          labelEn: "Stage",
          type: "string",
          widget: "segmented",
          enum: ["elementary", "middle", "high"],
          enumLabels: {
            elementary: { zh: "小学", en: "Elementary" },
            middle: { zh: "初中", en: "Middle School" },
            high: { zh: "高中", en: "High School" },
          },
        },
        { name: "durationMinutes", label: "课时时长", type: "integer", widget: "number", min: 10, max: 240 },
        { name: "objectives", label: "教学目标", type: "array", widget: "tag_list" },
        { name: "keyPoints", label: "教学重点", type: "array", widget: "tag_list" },
        { name: "difficultPoints", label: "教学难点", type: "array", widget: "tag_list" },
      ],
    };

    const draft = buildInitialHitlDraftValues(lessonAction);
    expect(Array.isArray(draft.objectives)).toBe(true);
    expect(draft.objectives).toEqual(["理解一次函数概念"]);

    const parsed = parseHitlEditedParams(lessonAction.editableFields, {
      ...draft,
      objectives: ["理解一次函数概念", "掌握待定系数法求解析式", "   "],
      durationMinutes: "40",
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.editedParams.objectives).toEqual([
        "理解一次函数概念",
        "掌握待定系数法求解析式",
      ]);
      expect(parsed.editedParams.durationMinutes).toBe(40);
    }

    // Out-of-range numeric validation
    const outOfRange = parseHitlEditedParams(lessonAction.editableFields, {
      ...draft,
      durationMinutes: "5",
    });
    expect(outOfRange.ok).toBe(false);
  });

  it("initializes and validates structured attendance_records rows without JSON syntax", () => {
    const attendanceFields: HitlEditableFieldMeta[] = [
      { name: "recordDate", label: "考勤日期", type: "string", widget: "date", required: true },
      { name: "records", label: "考勤明细", type: "array", widget: "attendance_records", required: true },
      { name: "notifyGuardiansOnAnomaly", label: "异常时通知家长", type: "boolean", widget: "boolean" },
    ];

    const draft = buildInitialHitlDraftValues({
      paramsSnapshot: {
        recordDate: "2026-12-25",
        notifyGuardiansOnAnomaly: true,
        records: [
          { studentUserId: "stu_01", status: "late", noteZh: "迟到 5 分钟" },
          { studentUserId: "stu_02", status: "present" },
        ],
      },
      editedParams: null,
      editableFields: attendanceFields,
    });

    expect(Array.isArray(draft.records)).toBe(true);
    const parsed = parseHitlEditedParams(attendanceFields, draft);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.editedParams.records).toEqual([
        { studentUserId: "stu_01", status: "late", noteZh: "迟到 5 分钟" },
        { studentUserId: "stu_02", status: "present" },
      ]);
    }

    const missingStudent = parseHitlEditedParams(attendanceFields, {
      ...draft,
      records: [{ studentUserId: "   ", status: "absent" }],
    });
    expect(missingStudent.ok).toBe(false);
  });

  it("resolves localized enum labels and graceful widget fallbacks for legacy actions without UI metadata", () => {
    const legacyLeaveField: HitlEditableFieldMeta = {
      name: "leaveType",
      label: "请假类型",
      type: "string",
      enum: ["sick", "personal"],
    };
    expect(resolveHitlFieldWidget(legacyLeaveField)).toBe("segmented");
    expect(resolveHitlEnumLabel(legacyLeaveField, "sick", "zh-CN")).toBe("病假");
    expect(resolveHitlEnumLabel(legacyLeaveField, "sick", "en")).toBe("Sick Leave");

    const legacyDecision: HitlEditableFieldMeta = {
      name: "decision",
      label: "审批结论",
      type: "string",
      enum: ["approved", "rejected"],
    };
    expect(resolveHitlEnumLabel(legacyDecision, "approved", "zh-CN")).toBe("批准");
    expect(resolveHitlEnumLabel(legacyDecision, "rejected", "en")).toBe("Reject");

    // Legacy array fields without explicit widget still degrade cleanly to structured widgets
    expect(
      resolveHitlFieldWidget({ name: "targetClassIds", label: "多班级", type: "array" }),
    ).toBe("tag_list");
    expect(resolveHitlFieldWidget({ name: "records", label: "考勤明细", type: "array" })).toBe(
      "attendance_records",
    );

    // Parent home-school message resolves to parent "communication" tab
    expect(resolveWorkspacePrefillTarget("send_home_school_message", "parent")?.tab).toBe(
      "communication",
    );
    expect(resolveWorkspacePrefillTarget("create_and_save_lesson_plan", "teacher")?.tab).toBe(
      "lesson-prep",
    );
  });

  it("contains zero hardcoded light Tailwind color tokens in AgentHitlActionCard.tsx", () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/AgentHitlActionCard.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/\bbg-white(?:\/\d+)?\b/);
    expect(source).not.toMatch(/\b(?:bg|text|border)-(?:slate|amber|rose|emerald)-\d{2,3}(?:\/\d+)?\b/);
    expect(source).not.toMatch(/\btext-white\b/);
  });

  it("renders structured controls, localized enums, and workspace prefill CTA in SSR", () => {
    const action: HitlPendingActionWithMeta = {
      id: "agact_demo_1",
      runId: "agrun_1",
      sessionId: "agses_1",
      stepSeq: 2,
      schoolId: "sch_1",
      actorUserId: "usr_t1",
      actorRole: "teacher",
      toolName: "create_and_save_lesson_plan",
      toolCallId: "tc_1",
      riskLevel: "write",
      title: "保存分层教案《一次函数图像与性质》",
      summary: "确认后将写入教师备课室",
      impactSummary: "【写操作需确认】将保存数学教案到备课室。",
      paramsSnapshot: {
        subject: "数学",
        topic: "一次函数图像与性质",
        stage: "middle",
        objectives: ["掌握斜率与截距意义"],
      },
      editableFields: [
        { name: "topic", label: "教案课题", type: "string", required: true, widget: "text" },
        {
          name: "stage",
          label: "学段",
          type: "string",
          widget: "segmented",
          enum: ["elementary", "middle", "high"],
        },
        { name: "objectives", label: "教学目标", type: "array", widget: "tag_list" },
      ],
      editedParams: null,
      idempotencyKey: "idem_1",
      status: "pending",
      expiresAt: "2026-12-25T12:00:00Z",
      decidedBy: null,
      decidedAt: null,
      confirmedAt: null,
      executedAt: null,
      result: null,
      errorMessage: null,
      createdAt: "2026-12-25T11:00:00Z",
      updatedAt: "2026-12-25T11:00:00Z",
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentHitlActionCard, {
          action,
          role: "teacher",
          onConfirm: async () => true,
          onCancel: async () => true,
          onOpenInWorkspace: async () => true,
        }),
      ),
    );

    expect(html).toContain("在主工作区打开并预填");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("初中");
    expect(html).toContain("小学");
    expect(html).toContain("掌握斜率与截距意义");
    expect(html).toContain("hitl-prefill-btn-agact_demo_1");
  });
});

describe("Solution 2: Scoped Workspace Action Bus, Dynamic Action Chips & Accessible Streaming", () => {
  it("queues cross-Tab actions with TTL, delivers idempotently on mount, and clears on scope switch", () => {
    const bus = new AgentWorkspaceActionBus();
    const scopeChildA = buildAgentScopeKey("usr_p1", "parent", "stu_a");
    const scopeChildB = buildAgentScopeKey("usr_p1", "parent", "stu_b");

    // 1. Dispatch before target panel mounts -> queued with TTL
    const dispatchRes = bus.dispatch(
      scopeChildA,
      {
        id: "prefill_leave_1",
        type: "prefillForm",
        targetTab: "attendance",
        targetFormKey: "leave_request",
        draftValues: { leaveType: "sick", reason: "发烧休息一天" },
      },
      { ttlMs: 10_000, now: 1_000 },
    );
    expect(dispatchRes.delivered).toBe(false);
    expect(bus.getQueuedActions(scopeChildA, 1_500)).toHaveLength(1);

    // 2. Sibling child scope must NOT see Child A's queued action
    const childBReceived: string[] = [];
    const deliveredToB = bus.registerHandler(
      {
        sourceId: "parent-attendance-panel",
        scopeKey: scopeChildB,
        targetTab: "attendance",
        handler: (act) => {
          childBReceived.push(act.id ?? "");
          return true;
        },
      },
      2_000,
    );
    expect(deliveredToB).toBe(0);
    expect(childBReceived).toEqual([]);

    // 3. Mounting panel in matching scopeChildA flushes idempotently once
    const childAReceived: Record<string, unknown>[] = [];
    const deliveredToA = bus.registerHandler(
      {
        sourceId: "parent-attendance-panel",
        scopeKey: scopeChildA,
        targetTab: "attendance",
        handler: (act) => {
          childAReceived.push(act.draftValues ?? {});
          return true;
        },
      },
      2_500,
    );
    expect(deliveredToA).toBe(1);
    expect(childAReceived).toHaveLength(1);
    expect(bus.getQueuedActions(scopeChildA, 2_500)).toHaveLength(0);

    // 4. Clearing scope on child switch purges unconsumed actions immediately
    bus.dispatch(
      scopeChildA,
      { type: "navigate", targetTab: "weekly-reports" },
      { ttlMs: 10_000, now: 3_000 },
    );
    expect(bus.getQueuedActions(scopeChildA, 3_000)).toHaveLength(1);
    bus.clearScope(scopeChildA);
    expect(bus.getQueuedActions(scopeChildA, 3_000)).toHaveLength(0);
  });

  it("generates at most 4 dynamic context action chips for both empty and card-rich sessions across all 3 roles", () => {
    const teacherCtx: AgentContextPayload = {
      role: "teacher",
      activeTab: "grading",
      classId: "cls_8a",
      className: "初二（1）班",
      entities: [{ type: "assignment", id: "asg_1", label: "一次函数周测" }],
    };
    const lessonCard: AgentResultCard = {
      cardId: "card_lp_1",
      cardType: "lesson_plan",
      title: "一次函数图像与性质（分层教案）",
      summary: "含基础/提高分层练习",
      data: { subject: "数学", topic: "一次函数图像与性质" },
    };

    const teacherChips = buildContextActionChips({
      role: "teacher",
      context: teacherCtx,
      locale: "zh-CN",
      focusedEntityKey: "assignment:asg_1",
      latestCards: [lessonCard],
      hasRuns: true,
    });
    expect(teacherChips.length).toBeGreaterThan(0);
    expect(teacherChips.length).toBeLessThanOrEqual(4);
    expect(teacherChips[0]?.kind).toBe("prefill_form");
    expect(teacherChips[0]?.action.targetTab).toBe("lesson-prep");

    const studentCtx: AgentContextPayload = {
      role: "student",
      activeTab: "mistakes",
      entities: [{ type: "mistake", id: "mst_1", label: "配方法求二次函数最值" }],
    };
    const studentChips = buildContextActionChips({
      role: "student",
      context: studentCtx,
      locale: "zh-CN",
      focusedEntityKey: "mistake:mst_1",
      latestCards: [{ cardType: "mistake_diagnosis", title: "配方法求最值" }],
      hasRuns: true,
    });
    expect(studentChips.length).toBeLessThanOrEqual(4);
    expect(studentChips.some((c) => c.label.includes("巩固"))).toBe(true);

    const parentCtx: AgentContextPayload = {
      role: "parent",
      activeTab: "overview",
      studentId: "stu_1",
      studentName: "林晓明",
      entities: [{ type: "knowledge_node", id: "kn_1", label: "一元一次方程应用题" }],
    };
    const parentChips = buildContextActionChips({
      role: "parent",
      context: parentCtx,
      locale: "zh-CN",
      focusedEntityKey: "knowledge_node:kn_1",
      latestCards: [{ cardType: "companion_overview", title: "本周伴学节奏" }],
      hasRuns: true,
    });
    expect(parentChips.length).toBeLessThanOrEqual(4);
    expect(parentChips.some((c) => c.action.targetTab === "weekly-reports")).toBe(true);
  });

  it("enforces prefers-reduced-motion in getPreferredScrollBehavior and eliminates unguarded smooth scrolls", () => {
    mockMatchMedia(false);
    expect(getPreferredScrollBehavior("smooth")).toBe("smooth");

    mockMatchMedia(true);
    expect(getPreferredScrollBehavior("smooth")).toBe("auto");

    for (const relPath of [
      "src/client/components/agent/GlobalAgentDrawer.tsx",
      "src/client/components/chat/useChatScroll.ts",
    ]) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source).not.toMatch(/\.(?:scrollIntoView|scrollTo)\s*\([^)]*behavior\s*:\s*["']smooth["']/);
    }
  });

  it("declares polite aria-live regions and semantic roles in GlobalAgentDrawer and AgentResultCardView", () => {
    const drawerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain('aria-live="polite"');
    expect(drawerSrc).toContain('aria-atomic="false"');
    expect(drawerSrc).toContain('data-testid="agent-context-action-chips"');

    const cardHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AgentResultCardView, {
          cards: [
            {
              cardId: "c1",
              cardType: "generic",
              title: "班级学情概览",
              summary: "整体完成率 94%",
            },
          ],
        }),
      ),
    );
    expect(cardHtml).toContain('role="region"');
    expect(cardHtml).toContain('data-testid="agent-result-cards-live-status"');
    expect(cardHtml).not.toContain('aria-live="polite"');
    expect(cardHtml).toContain("<article");
  });
});
