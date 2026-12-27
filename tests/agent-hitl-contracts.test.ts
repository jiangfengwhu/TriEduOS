import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentHitlActionCard } from "../src/client/components/agent/AgentHitlActionCard";
import {
  buildInitialHitlDraftValues,
  computeGradebookWeightsSum,
  FALLBACK_WORKSPACE_TARGETS,
  normalizeWorkspaceRefreshDomains,
  parseHitlEditedParams,
  resolveHitlFieldWidget,
  resolveWorkspacePrefillTarget,
  resolveWorkspaceRefreshDomains,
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

  it("aligns resolveWorkspaceRefreshDomains with all 20 backend HITL write tools and eliminates legacy name drift", () => {
    const allBackendHitlWriteTools = [
      "publish_announcement",
      "remind_unread_parents",
      "create_class_assignment",
      "grade_assignment_submission",
      "remind_missing_submissions",
      "record_class_attendance",
      "review_leave_request",
      "create_parent_leave_request",
      "send_home_school_message",
      "list_and_ack_notifications",
      "acknowledge_parent_announcement",
      "schedule_mistake_review",
      "add_student_mistake",
      "create_and_save_lesson_plan",
      "collect_questions_to_bank",
      "create_teacher_comment_template",
      "update_class_gradebook_weights",
      "create_timetable_date_override",
      "award_class_behavior",
      "send_batch_parent_messages",
    ] as const;

    expect(allBackendHitlWriteTools).toHaveLength(20);
    for (const toolName of allBackendHitlWriteTools) {
      const domains = resolveWorkspaceRefreshDomains(toolName);
      expect(domains.length, `expected non-empty refresh domains for ${toolName}`).toBeGreaterThan(0);
    }

    // Drifted legacy names must no longer be relied upon
    expect(resolveWorkspaceRefreshDomains("create_and_publish_assignment")).toEqual([]);
    expect(resolveWorkspaceRefreshDomains("submit_leave_request")).toEqual([]);
    expect(resolveWorkspaceRefreshDomains("submit_mistake_review")).toEqual([]);
    expect(resolveWorkspaceRefreshDomains("record_timetable_override")).toEqual([]);

    // normalizeWorkspaceRefreshDomains prioritizes backend refreshDomains and falls back for legacy records
    expect(
      normalizeWorkspaceRefreshDomains(["gradebook", "unknown_domain", "gradebook"], "publish_announcement"),
    ).toEqual(["gradebook"]);
    expect(normalizeWorkspaceRefreshDomains(null, "create_class_assignment")).toEqual(["assignments"]);
    expect(normalizeWorkspaceRefreshDomains([], "award_class_behavior")).toEqual(["behavior"]);
  });

  it("keeps FALLBACK_WORKSPACE_TARGETS, useWorkspaceDraftConsumer formKeys, and useAgentWorkspaceRefresh domains in sync", () => {
    expect(Object.keys(FALLBACK_WORKSPACE_TARGETS)).toHaveLength(12);
    expect(FALLBACK_WORKSPACE_TARGETS.acknowledge_parent_announcement?.tab).toBe("attendance");
    expect(FALLBACK_WORKSPACE_TARGETS.acknowledge_parent_announcement?.formKey).toBe("announcement_ack");
    expect(FALLBACK_WORKSPACE_TARGETS.collect_questions_to_bank?.formKey).toBe("question_bank_collect");
    expect(FALLBACK_WORKSPACE_TARGETS.create_teacher_comment_template?.formKey).toBe("comment_template");
    expect(FALLBACK_WORKSPACE_TARGETS.update_class_gradebook_weights?.formKey).toBe("gradebook_weights");

    const componentsRoot = path.resolve(process.cwd(), "src/client/components");
    const collectTsxFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectTsxFiles(full));
        } else if (entry.name.endsWith(".tsx")) {
          out.push(full);
        }
      }
      return out;
    };

    const registeredFormKeys = new Set<string>();
    const subscribedRefreshDomains = new Set<string>();

    for (const file of collectTsxFiles(componentsRoot)) {
      const content = fs.readFileSync(file, "utf8");
      if (content.includes("useWorkspaceDraftConsumer")) {
        for (const match of content.matchAll(/formKeys:\s*\[([^\]]+)\]/g)) {
          for (const keyMatch of match[1].matchAll(/["']([^"']+)["']/g)) {
            registeredFormKeys.add(keyMatch[1]);
          }
        }
      }
      if (content.includes("useAgentWorkspaceRefresh")) {
        for (const match of content.matchAll(/useAgentWorkspaceRefresh\(\s*\[([^\]]+)\]/g)) {
          for (const domainMatch of match[1].matchAll(/["']([^"']+)["']/g)) {
            subscribedRefreshDomains.add(domainMatch[1]);
          }
        }
      }
    }

    for (const [toolName, target] of Object.entries(FALLBACK_WORKSPACE_TARGETS)) {
      expect(
        registeredFormKeys.has(target.formKey),
        `tool ${toolName} declares formKey="${target.formKey}" without a matching useWorkspaceDraftConsumer`,
      ).toBe(true);
    }

    const allTools = [
      "publish_announcement",
      "remind_unread_parents",
      "create_class_assignment",
      "grade_assignment_submission",
      "remind_missing_submissions",
      "record_class_attendance",
      "review_leave_request",
      "create_parent_leave_request",
      "send_home_school_message",
      "list_and_ack_notifications",
      "acknowledge_parent_announcement",
      "schedule_mistake_review",
      "add_student_mistake",
      "create_and_save_lesson_plan",
      "collect_questions_to_bank",
      "create_teacher_comment_template",
      "update_class_gradebook_weights",
      "create_timetable_date_override",
      "award_class_behavior",
      "send_batch_parent_messages",
    ];
    for (const toolName of allTools) {
      const domains = resolveWorkspaceRefreshDomains(toolName);
      for (const d of domains) {
        expect(
          subscribedRefreshDomains.has(d),
          `refresh domain "${d}" (from ${toolName}) has no useAgentWorkspaceRefresh subscriber`,
        ).toBe(true);
      }
    }
  });
});
