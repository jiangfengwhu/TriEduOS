import { describe, expect, it } from "vitest";
import {
  buildAgentContextPayload,
  buildAgentScopeKey,
  buildInitialHitlDraftValues,
  computeAgentBadges,
  mergePendingActions,
  mergeRunStepsBySeq,
  parseHitlEditedParams,
  resolveAgentNotificationTarget,
  resolveWorkspaceActionTargetScope,
  validateParentEntityAttachmentScope,
} from "../src/client/lib/agent-store";
import type {
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
} from "../src/shared/types";

describe("Wave 3: Global Agent Store, Context Bridge & Isolation Logic", () => {
  it("isolates scope keys strictly by userId + role + scopeId (including parent multi-child switching)", () => {
    const teacherKey = buildAgentScopeKey("usr_t1", "teacher");
    const studentKey = buildAgentScopeKey("usr_s1", "student");
    const parentChildA = buildAgentScopeKey("usr_p1", "parent", "stu_01");
    const parentChildB = buildAgentScopeKey("usr_p1", "parent", "stu_02");
    const parentNoChild = buildAgentScopeKey("usr_p1", "parent", undefined);

    expect(teacherKey).toBe("usr_t1::teacher::default");
    expect(studentKey).toBe("usr_s1::student::default");
    expect(parentChildA).toBe("usr_p1::parent::stu_01");
    expect(parentChildB).toBe("usr_p1::parent::stu_02");
    expect(parentNoChild).toBe("usr_p1::parent::no-child");
    expect(new Set([teacherKey, studentKey, parentChildA, parentChildB, parentNoChild]).size).toBe(
      5,
    );
  });

  it("merges declarative AgentContextBridge layers, supports detaching entities, and prioritizes focused entity", () => {
    const { payload, allEntities, attachedEntities } = buildAgentContextPayload({
      role: "teacher",
      activeTab: "grading",
      tabLabel: "作业与批改",
      layers: {
        "teacher-workspace": {
          classId: "cls_mid_8a",
          className: "初二（1）班",
          entities: [
            { type: "assignment", id: "asg_1", label: "一次函数周测" },
            { type: "lesson_plan", id: "lp_1", label: "一次函数图像与性质" },
          ],
        },
        "sub-panel": {
          summary: "当前子页：assignments",
        },
      },
      detachedKeys: new Set(["assignment:asg_1"]),
      focusedEntityKey: "lesson_plan:lp_1",
    });

    expect(allEntities).toHaveLength(2);
    expect(attachedEntities).toHaveLength(1);
    expect(attachedEntities[0]?.id).toBe("lp_1");
    expect(payload.classId).toBe("cls_mid_8a");
    expect(payload.className).toBe("初二（1）班");
    expect(payload.tabLabel).toBe("作业与批改");
    expect(payload.entities).toHaveLength(1);
    expect(payload.summary).toBe("当前子页：assignments");

    // Detaching class removes classId/className from outgoing payload
    const detachedClass = buildAgentContextPayload({
      role: "teacher",
      activeTab: "grading",
      layers: {
        "teacher-workspace": { classId: "cls_mid_8a", className: "初二（1）班" },
      },
      detachedKeys: new Set(["class:cls_mid_8a"]),
    });
    expect(detachedClass.payload.classId).toBeUndefined();
    expect(detachedClass.payload.className).toBeUndefined();
  });

  it("deduplicates and orders incremental afterSeq run steps without duplicates", () => {
    const existing: AgentRunStepItem[] = [
      {
        id: "st1",
        runId: "agrun_1",
        seq: 1,
        stepType: "status_change",
        title: "任务已入队",
        payload: {},
        createdAt: "2026-12-24T01:00:00Z",
      },
      {
        id: "st2",
        runId: "agrun_1",
        seq: 2,
        stepType: "plan",
        title: "正在规划",
        payload: {},
        createdAt: "2026-12-24T01:00:01Z",
      },
    ];
    const incoming: AgentRunStepItem[] = [
      // Duplicate seq 2 + new seq 4 and 3 out of order
      existing[1],
      {
        id: "st4",
        runId: "agrun_1",
        seq: 4,
        stepType: "assistant_message",
        title: "回复完成",
        payload: {},
        createdAt: "2026-12-24T01:00:03Z",
      },
      {
        id: "st3",
        runId: "agrun_1",
        seq: 3,
        stepType: "tool_call",
        title: "调用工具",
        payload: { toolName: "get_class_gradebook_analytics" },
        createdAt: "2026-12-24T01:00:02Z",
      },
    ];

    const merged = mergeRunStepsBySeq(existing, incoming);
    expect(merged.steps.map((s) => s.seq)).toEqual([1, 2, 3, 4]);
    expect(merged.lastSeq).toBe(4);
  });

  it("computes live running and pending HITL confirmation badges accurately", () => {
    const runs = [
      { id: "r1", status: "running" },
      { id: "r2", status: "queued" },
      { id: "r3", status: "completed" },
      { id: "r4", status: "awaiting_confirmation" },
    ] as unknown as AgentRunItem[];
    const actions = [
      { id: "a1", status: "pending", createdAt: "2026-12-24T01:00:00Z" },
      { id: "a2", status: "executed", createdAt: "2026-12-24T01:01:00Z" },
      { id: "a3", status: "pending", createdAt: "2026-12-24T01:02:00Z" },
    ] as unknown as AgentPendingActionItem[];

    const mergedActions = mergePendingActions([actions[0]], actions);
    expect(mergedActions.map((a) => a.id)).toEqual(["a3", "a2", "a1"]);

    const badges = computeAgentBadges(runs, mergedActions);
    expect(badges.runningCount).toBe(2);
    expect(badges.pendingActionCount).toBe(2);
  });

  it("resolves Agent notification deep-link targets for run, pending action, session, and non-agent items", () => {
    expect(
      resolveAgentNotificationTarget({
        category: "agent",
        targetView: "ai_assistant",
        targetEntityId: "agact_abc123",
        childStudentId: "stu_01",
      }),
    ).toEqual({
      isAgentNotification: true,
      actionId: "agact_abc123",
      childStudentId: "stu_01",
    });

    expect(
      resolveAgentNotificationTarget({
        category: "agent",
        targetView: "ai_assistant",
        targetEntityId: "agrun_xyz789",
        childStudentId: null,
      }),
    ).toEqual({
      isAgentNotification: true,
      runId: "agrun_xyz789",
      childStudentId: null,
    });

    expect(
      resolveAgentNotificationTarget({
        category: "grade",
        targetView: "grading",
        targetEntityId: "asg_1",
        childStudentId: null,
      }),
    ).toEqual({
      isAgentNotification: false,
    });
  });

  it("initializes and validates editable HITL form parameters cleanly", () => {
    const action: Pick<
      AgentPendingActionItem,
      "paramsSnapshot" | "editedParams" | "editableFields"
    > = {
      paramsSnapshot: {
        classId: "cls_mid_8a",
        titleZh: "期中测验通知",
        maxScore: 100,
        notifyGuardiansOnAnomaly: true,
        targetClassIds: ["cls_mid_8a"],
      },
      editedParams: null,
      editableFields: [
        { name: "titleZh", label: "中文标题", type: "string", required: true },
        { name: "maxScore", label: "满分分值", type: "integer", required: true },
        { name: "notifyGuardiansOnAnomaly", label: "异常时通知家长", type: "boolean" },
        { name: "targetClassIds", label: "多班级目标列表", type: "array" },
      ],
    };

    const initial = buildInitialHitlDraftValues(action);
    expect(initial.titleZh).toBe("期中测验通知");
    expect(initial.maxScore).toBe("100");
    expect(initial.notifyGuardiansOnAnomaly).toBe(true);

    const valid = parseHitlEditedParams(action.editableFields, {
      ...initial,
      titleZh: "期中测验补充通知（已修订）",
      maxScore: "120",
      notifyGuardiansOnAnomaly: false,
      targetClassIds: '["cls_mid_8a", "cls_mid_8b"]',
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.editedParams).toEqual({
        titleZh: "期中测验补充通知（已修订）",
        maxScore: 120,
        notifyGuardiansOnAnomaly: false,
        targetClassIds: ["cls_mid_8a", "cls_mid_8b"],
      });
    }

    const invalidJson = parseHitlEditedParams(action.editableFields, {
      ...initial,
      targetClassIds: "not-json",
    });
    expect(invalidJson.ok).toBe(false);

    const missingRequired = parseHitlEditedParams(action.editableFields, {
      ...initial,
      titleZh: "   ",
    });
    expect(missingRequired.ok).toBe(false);
  });

  it("bridges student textbook, PDF document, knowledge_node, and mistake layers for Socratic Tutor", () => {
    const { payload, allEntities, attachedEntities } = buildAgentContextPayload({
      role: "student",
      activeTab: "textbooks",
      tabLabel: "电子教材",
      layers: {
        "textbook-library": {
          entities: [
            { type: "textbook", id: "tb_math_8", label: "八年级数学上册" },
            { type: "chapter", id: "ch_quad", label: "第3章 二次函数" },
          ],
          summary: "电子教材：八年级数学上册｜当前章节：第3章 二次函数",
        },
        "pdf-annotator": {
          entities: [{ type: "document", id: "doc_1", label: "二次函数讲义.pdf", sublabel: "第 4/12 页" }],
          summary: "PDF 课件阅读：《二次函数讲义.pdf》第 4/12 页",
        },
        "knowledge-graph": {
          entities: [{ type: "knowledge_node", id: "kn_vertex", label: "二次函数顶点式", sublabel: "35%" }],
        },
        "mistake-notebook": {
          entities: [{ type: "mistake", id: "mst_1", label: "配方法求最值", sublabel: "数学" }],
        },
      },
      detachedKeys: new Set(["textbook:tb_math_8"]),
      focusedEntityKey: "knowledge_node:kn_vertex",
    });

    expect(allEntities).toHaveLength(5);
    expect(attachedEntities).toHaveLength(4);
    // Focused entity should be prioritized first in outgoing payload
    expect(payload.entities?.[0]?.type).toBe("knowledge_node");
    expect(payload.entities?.[0]?.id).toBe("kn_vertex");
    expect(payload.entities?.some((e) => e.type === "document" && e.id === "doc_1")).toBe(true);
    expect(payload.entities?.some((e) => e.id === "tb_math_8")).toBe(false);
    expect(payload.summary).toContain("二次函数讲义.pdf");
  });

  it("merges layers in deterministic 3-stage order (__transient__ < live bridge layers < __manual__)", () => {
    // pdf-annotator is inserted BEFORE __transient__ in JS object key order,
    // simulating a PDF reader mounted before a stale transient snapshot is written.
    const { payload } = buildAgentContextPayload({
      role: "teacher",
      activeTab: "textbooks",
      tabLabel: "电子教材",
      layers: {
        "pdf-annotator": {
          entities: [
            {
              type: "document",
              id: "doc_1",
              label: "二次函数讲义.pdf",
              sublabel: "第 8/12 页",
              metadata: { pageNumber: 8, selectedText: "第 8 页最新划词" },
            },
          ],
          summary: "PDF 课件阅读：《二次函数讲义.pdf》第 8/12 页",
        },
        __transient__: {
          entities: [
            {
              type: "document",
              id: "doc_1",
              label: "二次函数讲义.pdf",
              sublabel: "第 3/12 页",
              metadata: { pageNumber: 3, selectedText: "第 3 页过期快照" },
            },
          ],
          summary: "过期瞬态摘要",
        },
      },
    });

    expect(payload.entities).toHaveLength(1);
    expect(payload.entities?.[0]?.sublabel).toBe("第 8/12 页");
    expect(payload.entities?.[0]?.metadata?.pageNumber).toBe(8);
    expect(payload.entities?.[0]?.metadata?.selectedText).toBe("第 8 页最新划词");
    expect(payload.summary).toBe("PDF 课件阅读：《二次函数讲义.pdf》第 8/12 页");

    // When only __transient__ exists (no live bridge layer), it acts as fallback
    const transientOnly = buildAgentContextPayload({
      role: "parent",
      activeTab: "overview",
      layers: {
        __transient__: {
          entities: [
            {
              type: "document",
              id: "doc_2",
              label: "期中复习提纲.pdf",
              sublabel: "第 2 页",
            },
          ],
        },
      },
    });
    expect(transientOnly.payload.entities).toHaveLength(1);
    expect(transientOnly.payload.entities?.[0]?.id).toBe("doc_2");

    // When __manual__ is also present (even if inserted first in JS key order), it takes highest precedence
    const withManual = buildAgentContextPayload({
      role: "teacher",
      activeTab: "textbooks",
      layers: {
        __manual__: {
          entities: [
            {
              type: "document",
              id: "doc_1",
              label: "二次函数讲义.pdf（手动引用）",
              metadata: { manualAttached: true, pageNumber: 8 },
            },
          ],
        },
        "pdf-annotator": {
          entities: [
            {
              type: "document",
              id: "doc_1",
              label: "二次函数讲义.pdf",
              metadata: { pageNumber: 8 },
            },
          ],
        },
        __transient__: {
          entities: [
            {
              type: "document",
              id: "doc_1",
              label: "二次函数讲义.pdf",
              metadata: { pageNumber: 3 },
            },
          ],
        },
      },
    });
    expect(withManual.payload.entities).toHaveLength(1);
    expect(withManual.payload.entities?.[0]?.label).toBe("二次函数讲义.pdf（手动引用）");
    expect(withManual.payload.entities?.[0]?.metadata?.manualAttached).toBe(true);
  });

  it("computes target child scopeKey for cross-child parent actions and blocks cross-child manual entity attachment", () => {
    const childAScope = buildAgentScopeKey("usr_p1", "parent", "stu_a");
    const childBScope = buildAgentScopeKey("usr_p1", "parent", "stu_b");

    // Cross-child parent action resolves to child B's scopeKey
    expect(
      resolveWorkspaceActionTargetScope({
        userId: "usr_p1",
        role: "parent",
        activeScopeKey: childAScope,
        selectedChildId: "stu_a",
        actionChildStudentId: "stu_b",
      }),
    ).toBe(childBScope);

    // Same-child or non-parent action stays on activeScopeKey
    expect(
      resolveWorkspaceActionTargetScope({
        userId: "usr_p1",
        role: "parent",
        activeScopeKey: childAScope,
        selectedChildId: "stu_a",
        actionChildStudentId: "stu_a",
      }),
    ).toBe(childAScope);
    expect(
      resolveWorkspaceActionTargetScope({
        userId: "usr_t1",
        role: "teacher",
        activeScopeKey: "usr_t1::teacher::default",
        actionChildStudentId: "stu_b",
      }),
    ).toBe("usr_t1::teacher::default");

    // Parent manual attachment blocks mismatched childStudentId and mismatched student entity id
    const blockedAssignment = validateParentEntityAttachmentScope({
      role: "parent",
      selectedChildId: "stu_a",
      locale: "zh-CN",
      entity: {
        type: "assignment",
        id: "asg_b",
        label: "乙同学数学作业",
        metadata: { childStudentId: "stu_b" },
      },
    });
    expect(blockedAssignment.ok).toBe(false);
    expect(blockedAssignment.reason).toContain("其他子女");

    const blockedStudent = validateParentEntityAttachmentScope({
      role: "parent",
      selectedChildId: "stu_a",
      locale: "en",
      entity: {
        type: "student",
        id: "stu_b",
        label: "Child B",
      },
    });
    expect(blockedStudent.ok).toBe(false);
    expect(blockedStudent.reason).toContain("another child");

    // Same-child entity and school-wide public announcement (no childStudentId) are allowed
    expect(
      validateParentEntityAttachmentScope({
        role: "parent",
        selectedChildId: "stu_a",
        entity: {
          type: "assignment",
          id: "asg_a",
          label: "甲同学数学作业",
          metadata: { childStudentId: "stu_a" },
        },
      }).ok,
    ).toBe(true);
    expect(
      validateParentEntityAttachmentScope({
        role: "parent",
        selectedChildId: "stu_a",
        entity: {
          type: "announcement",
          id: "ann_public",
          label: "全校放假通知",
        },
      }).ok,
    ).toBe(true);
  });
});
