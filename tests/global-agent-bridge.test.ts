import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAgentContextPayload,
  buildAgentScopeKey,
  buildInitialHitlDraftValues,
  computeAgentBadges,
  mergePendingActions,
  mergeRunStepsBySeq,
  parseHitlEditedParams,
  resolveAgentNotificationTarget,
} from "../src/client/lib/agent-store";
import type {
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  CreateAgentRunResponse,
} from "../src/shared/types";
import { hashSessionToken } from "../src/worker/auth/crypto";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import { createTestD1Database } from "./helpers/d1-sqlite";

async function seedSessionToken(db: D1Database, userId: string, token: string): Promise<string> {
  const tokenHash = await hashSessionToken(token);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(`ses_${token}`, userId, tokenHash, expiresAt)
    .run();
  return token;
}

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
});

describe("Wave 3: Backend agentContext Passthrough Integration", () => {
  let db: D1Database;
  let close: () => void;
  let env: Env;
  let teacherToken: string;

  beforeEach(async () => {
    const setup = createTestD1Database();
    db = setup.db;
    close = setup.close;
    env = {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
    };
    teacherToken = await seedSessionToken(db, "usr_teacher_01", "wave3_teacher_token");
  });

  afterEach(() => {
    close();
  });

  it("injects agentContext into /api/agent/runs and supports /api/ai/chat with agentContext", async () => {
    const app = createApp();

    // 1. POST /api/agent/runs with agentContext
    const runRes = await app.request(
      "/api/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `trieduos_session=${teacherToken}`,
        },
        body: JSON.stringify({
          message: "分析本班一次函数薄弱点并生成补救建议",
          locale: "zh-CN",
          agentContext: {
            role: "teacher",
            activeTab: "grading",
            tabLabel: "作业与批改",
            classId: "cls_mid_8a",
            className: "初二（1）班",
            entities: [{ type: "assignment", id: "asg_mid_math_01", label: "一次函数单元测验" }],
          },
        }),
      },
      env,
    );

    expect(runRes.status).toBe(202);
    const created = (await runRes.json()) as CreateAgentRunResponse;
    expect(created.run.id).toMatch(/^agrun_/);

    // Verify system context message was persisted into agent_runs.messages_json
    const row = await db
      .prepare("SELECT messages_json FROM agent_runs WHERE id = ? LIMIT 1")
      .bind(created.run.id)
      .first<{ messages_json: string }>();
    expect(row?.messages_json).toContain("初二（1）班");
    expect(row?.messages_json).toContain("一次函数单元测验");

    // 2. POST /api/ai/chat with agentContext remains backwards-compatible
    const chatRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `trieduos_session=${teacherToken}`,
        },
        body: JSON.stringify({
          role: "teacher",
          locale: "zh-CN",
          agentContext: {
            role: "teacher",
            activeTab: "classes",
            tabLabel: "班级与考勤",
            classId: "cls_mid_8a",
            className: "初二（1）班",
          },
          messages: [{ role: "user", content: "汇总本周出勤异常情况" }],
        }),
      },
      env,
    );
    expect(chatRes.status).toBe(200);
  });
});
