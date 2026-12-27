import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentHitlActionCard } from "../src/client/components/agent/AgentHitlActionCard";
import {
  buildInitialHitlDraftValues,
  computeGradebookWeightsSum,
  parseHitlEditedParams,
  resolveHitlFieldWidget,
  resolveWorkspacePrefillTarget,
  type HitlEditableFieldMeta,
  type HitlPendingActionWithMeta,
} from "../src/client/lib/agent-store";

describe("HITL WorkspaceTarget SSOT & Gradebook Weights Contract", () => {
  it("prioritizes backend-delivered explicitTarget over frontend fallback map", () => {
    const backendTarget = {
      tab: "gradebook",
      formKey: "gradebook_weights",
      labelZh: "成绩册权重设置",
      labelEn: "Gradebook Weights",
      supportsDraft: true,
    };

    const resolved = resolveWorkspacePrefillTarget(
      "update_class_gradebook_weights",
      "teacher",
      backendTarget,
    );
    expect(resolved).toEqual(backendTarget);

    // Explicit supportsDraft: false suppresses prefill even if a fallback exists
    expect(
      resolveWorkspacePrefillTarget("publish_announcement", "teacher", {
        tab: "admin",
        formKey: "announcement",
        labelZh: "公告",
        labelEn: "Announcement",
        supportsDraft: false,
      }),
    ).toBeNull();

    // Parent role remaps send_home_school_message tab to communication
    const parentMsgTarget = resolveWorkspacePrefillTarget("send_home_school_message", "parent", {
      tab: "messages",
      formKey: "home_school_message",
      labelZh: "家校消息草稿",
      labelEn: "Home-School Message",
      supportsDraft: true,
    });
    expect(parentMsgTarget?.tab).toBe("communication");
  });

  it("resolves weights field to gradebook_weights widget (both explicit and fallback)", () => {
    expect(
      resolveHitlFieldWidget({
        name: "weights",
        label: "成绩权重配置",
        type: "object",
        widget: "gradebook_weights",
      }),
    ).toBe("gradebook_weights");

    expect(
      resolveHitlFieldWidget({
        name: "weights",
        label: "成绩权重配置",
        type: "object",
      }),
    ).toBe("gradebook_weights");
  });

  it("converts weights object into structured draft rows and enforces 100% sum validation", () => {
    const editableFields: HitlEditableFieldMeta[] = [
      {
        name: "weights",
        label: "成绩权重配置",
        type: "object",
        required: true,
        widget: "gradebook_weights",
      },
      {
        name: "missingCategoryPolicy",
        label: "缺类处理策略",
        type: "string",
        enum: ["normalize", "zero"],
        widget: "segmented",
      },
    ];

    const draft = buildInitialHitlDraftValues({
      paramsSnapshot: {
        classId: "cls_1",
        weights: { homework: 40, quiz: 20, exam: 40 },
        missingCategoryPolicy: "normalize",
      },
      editedParams: null,
      editableFields,
    });

    expect(Array.isArray(draft.weights)).toBe(true);
    const rows = draft.weights as Array<{ category: string; weight: string }>;
    expect(rows).toHaveLength(3);
    expect(computeGradebookWeightsSum(rows)).toBe(100);

    // Valid 100% sum parses back to clean Record<string, number>
    const valid = parseHitlEditedParams(editableFields, draft);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.editedParams.weights).toEqual({ homework: 40, quiz: 20, exam: 40 });
      expect(valid.editedParams.missingCategoryPolicy).toBe("normalize");
    }

    // Unbalanced sum (90%) is rejected with a clear message
    const unbalanced = parseHitlEditedParams(editableFields, {
      ...draft,
      weights: [
        { category: "homework", weight: "50" },
        { category: "exam", weight: "40" },
      ],
    });
    expect(unbalanced.ok).toBe(false);
    if (!unbalanced.ok) {
      expect(unbalanced.fieldName).toBe("weights");
      expect(unbalanced.message).toContain("100%");
    }

    // Duplicate category is rejected
    const duplicate = parseHitlEditedParams(editableFields, {
      ...draft,
      weights: [
        { category: "homework", weight: "50" },
        { category: "homework", weight: "50" },
      ],
    });
    expect(duplicate.ok).toBe(false);
  });

  it("renders AgentHitlActionCard with gradebook_weights structured editor and live total badge", () => {
    const action: HitlPendingActionWithMeta = {
      id: "agact_weights_1",
      runId: "agrun_1",
      sessionId: "agses_1",
      stepSeq: 2,
      schoolId: "sch_1",
      actorUserId: "u_teacher",
      actorRole: "teacher",
      toolName: "update_class_gradebook_weights",
      toolCallId: "tc_1",
      riskLevel: "write",
      title: "确认更新班级成绩册权重",
      summary: "调整各考核类别的成绩权重",
      impactSummary: "将重新计算班级成绩册加权总评",
      paramsSnapshot: {
        classId: "cls_1",
        weights: { homework: 30, quiz: 20, exam: 50 },
        missingCategoryPolicy: "normalize",
      },
      editableFields: [
        {
          name: "weights",
          label: "成绩权重配置",
          labelEn: "Gradebook Weights",
          type: "object",
          required: true,
          widget: "gradebook_weights",
        },
      ],
      editedParams: null,
      workspaceTarget: {
        tab: "gradebook",
        formKey: "gradebook_weights",
        labelZh: "成绩册权重设置",
        labelEn: "Gradebook Weights",
        supportsDraft: true,
      },
      idempotencyKey: "idem_1",
      status: "pending",
      expiresAt: "2099-01-01T00:00:00Z",
      decidedBy: null,
      decidedAt: null,
      confirmedAt: null,
      executedAt: null,
      result: null,
      errorMessage: null,
      createdAt: "2026-12-26T10:00:00Z",
      updatedAt: "2026-12-26T10:00:00Z",
    };

    const html = renderToStaticMarkup(
      React.createElement(AgentHitlActionCard, {
        action,
        role: "teacher",
        onConfirm: async () => true,
        onCancel: async () => true,
        onOpenInWorkspace: async () => true,
      }),
    );

    expect(html).toContain("hitl-field-weights");
    expect(html).toContain("hitl-weights-total-weights");
    expect(html).toContain('data-weights-balanced="true"');
    expect(html).toContain("总计 100%（已配平）");
    expect(html).toContain("hitl-prefill-btn-agact_weights_1");
  });
});
