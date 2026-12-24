import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  AIChatRequest,
  AIProviderCapabilities,
  AIProviderStatus,
  AgentAuditLogItem,
  AgentPendingActionItem,
  AgentRunItem,
  AgentRunStepItem,
  AgentSessionItem,
  NotificationItem,
} from "../src/shared/types";
import { hashSessionToken } from "../src/worker/auth/crypto";
import { AIProviderRegistry } from "../src/worker/ai/registry";
import type { AIProviderAdapter, AIProviderInvocationResult } from "../src/worker/ai/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import { NotificationService } from "../src/worker/services/notification-service";
import { createTestD1Database } from "./helpers/d1-sqlite";

class ScriptedAIProvider implements AIProviderAdapter {
  readonly id = "openai" as const;
  readonly name = "Scripted Test Provider";
  readonly mode = "external-api" as const;
  readonly defaultModel = "test-model";
  readonly capabilities: AIProviderCapabilities = {
    chat: true,
    streaming: false,
    systemPrompt: true,
    maxContextTokens: 128000,
    toolCalling: true,
    structuredOutput: true,
  };

  private readonly queue: Array<
    (request: AIChatRequest) => Promise<AIProviderInvocationResult> | AIProviderInvocationResult
  >;

  constructor(
    handlers: Array<
      (request: AIChatRequest) => Promise<AIProviderInvocationResult> | AIProviderInvocationResult
    >,
  ) {
    this.queue = [...handlers];
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(isDefault: boolean): AIProviderStatus {
    return {
      id: this.id,
      name: this.name,
      mode: this.mode,
      configured: true,
      healthy: true,
      isDefault,
      model: this.defaultModel,
      capabilities: this.capabilities,
    };
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const next = this.queue.shift();
    if (!next) {
      return {
        reply: "任务已顺利完成。",
        model: this.defaultModel,
        promptTokens: 10,
        completionTokens: 10,
        totalTokens: 20,
        finishReason: "stop",
      };
    }
    return next(request);
  }
}

function createScriptedAIRegistry(
  handlers: Array<
    (request: AIChatRequest) => Promise<AIProviderInvocationResult> | AIProviderInvocationResult
  >,
): AIProviderRegistry {
  const provider = new ScriptedAIProvider(handlers);
  return new AIProviderRegistry([provider], "openai");
}

function createMockExecutionContext() {
  const promises: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      promises.push(promise);
    },
    passThroughOnException() {
      // no-op
    },
    props: {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    promises,
    async flush() {
      while (promises.length > 0) {
        const batch = promises.splice(0, promises.length);
        await Promise.all(batch);
      }
    },
  };
}

async function seedSessionToken(
  db: D1Database,
  userId: string,
  token: string,
): Promise<string> {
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

describe("Wave 2: Persistent Agent Runtime (waitUntil + D1) & HITL Confirmation Guardrails", () => {
  let db: D1Database;
  let close: () => void;
  let env: Env;
  let teacher1Token: string;
  let teacher2Token: string;
  let student1Token: string;
  let parent1Token: string;
  let otherSchoolTeacherToken: string;

  beforeEach(async () => {
    const setup = createTestD1Database();
    db = setup.db;
    close = setup.close;
    env = {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "openai",
      DB: db,
    };

    // Seed second school & teacher for cross-school isolation tests
    await db.exec(`
      INSERT OR IGNORE INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
      VALUES ('sch_other_02', '外校实验中学', 'Other School', 'OTHER-02', 'k12', 'Asia/Shanghai', 'zh-CN');

      INSERT OR IGNORE INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale)
      VALUES
        ('usr_other_teacher', 'sch_other_02', 'other.teacher@other.edu', '13900139001', '外校老师', 'Other Teacher', 'teacher', 'zh-CN'),
        ('usr_other_student', 'sch_other_02', 'other.student@other.edu', '13900139002', '外校学生', 'Other Student', 'student', 'zh-CN');

      INSERT OR IGNORE INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
      VALUES ('cls_other_9a', 'sch_other_02', 'middle', 9, '外校九年级一班', 'Other Grade 9 Class 1', '2025-2026', 'usr_other_teacher');

      INSERT OR IGNORE INTO class_enrollments (id, class_id, student_user_id)
      VALUES ('enr_other_01', 'cls_other_9a', 'usr_other_student');
    `);

    teacher1Token = await seedSessionToken(db, "usr_teacher_01", "tok_teacher_01");
    teacher2Token = await seedSessionToken(db, "usr_teacher_02", "tok_teacher_02");
    student1Token = await seedSessionToken(db, "usr_student_01", "tok_student_01");
    parent1Token = await seedSessionToken(db, "usr_parent_01", "tok_parent_01");
    otherSchoolTeacherToken = await seedSessionToken(
      db,
      "usr_other_teacher",
      "tok_other_teacher",
    );
  });

  afterEach(() => {
    close();
  });

  describe("1. Migration 0026 & Notification Category Extension", () => {
    it("preserves existing notifications when upgrading to 0026 and supports category = 'agent' with preference toggle", async () => {
      const sqlite = new DatabaseSync(":memory:");
      const baseMigrations = [
        "migrations/0001_initial_schema.sql",
        "migrations/0002_seed_demo_data.sql",
        "migrations/0003_auth_and_invites.sql",
        "migrations/0004_teacher_workbench.sql",
        "migrations/0005_student_learning_hub.sql",
        "migrations/0006_parent_companion_hub.sql",
        "migrations/0007_textbook_curriculum.sql",
        "migrations/0008_password_reset_tokens.sql",
        "migrations/0009_announcement_receipts.sql",
        "migrations/0010_submission_rubric_scores.sql",
        "migrations/0011_clean_region_stage_notes.sql",
        "migrations/0012_class_roster_audit.sql",
        "migrations/0013_submission_revision_state.sql",
        "migrations/0014_assignment_publish_at.sql",
        "migrations/0015_announcement_attachments_and_edits.sql",
        "migrations/0016_timetable_conflict_indexes.sql",
        "migrations/0017_mistake_srs_and_photo.sql",
        "migrations/0018_quiz_options_and_timer.sql",
        "migrations/0019_textbook_progress_and_oer_kg.sql",
        "migrations/0020_student_leave_requests.sql",
        "migrations/0021_messaging_rich_features.sql",
        "migrations/0022_notifications_and_preferences.sql",
        "migrations/0023_textbook_documents_and_parsing.sql",
        "migrations/0024_performance_composite_indexes.sql",
        "migrations/0025_announcements_composite_indexes.sql",
      ];

      for (const file of baseMigrations) {
        sqlite.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
      }

      // Insert a pre-existing notification before running 0026
      sqlite.exec(`
        INSERT INTO notifications (id, school_id, user_id, role, category, severity, title, body)
        VALUES ('ntf_legacy_01', 'sch_triedu_01', 'usr_teacher_01', 'teacher', 'announcement', 'info', '历史公告', '迁移前数据');
      `);

      // Apply 0026_agent_runtime.sql
      sqlite.exec(
        readFileSync(path.resolve(process.cwd(), "migrations/0026_agent_runtime.sql"), "utf-8"),
      );

      const preserved = sqlite
        .prepare("SELECT id, title, category FROM notifications WHERE id = 'ntf_legacy_01'")
        .get() as { id: string; title: string; category: string } | undefined;
      expect(preserved).toEqual({
        id: "ntf_legacy_01",
        title: "历史公告",
        category: "announcement",
      });

      // Inserting 'agent' category notification must now succeed
      sqlite.exec(`
        INSERT INTO notifications (id, school_id, user_id, role, category, severity, title, body)
        VALUES ('ntf_agent_01', 'sch_triedu_01', 'usr_teacher_01', 'teacher', 'agent', 'info', 'AI 任务完成', '教案已生成');
      `);

      const tables = (
        sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((t) => t.name);
      expect(tables).toContain("agent_sessions");
      expect(tables).toContain("agent_runs");
      expect(tables).toContain("agent_run_steps");
      expect(tables).toContain("agent_pending_actions");
      expect(tables).toContain("agent_audit_logs");

      sqlite.close();

      // Verify NotificationService honors enableAgentAlerts preference
      const notifSvc = new NotificationService(db);
      const defaultPrefs = await notifSvc.getPreferences("usr_teacher_01");
      expect(defaultPrefs.enableAgentAlerts).toBe(true);

      const inserted1 = await notifSvc.createNotificationsForUsers([
        {
          schoolId: "sch_triedu_01",
          userId: "usr_teacher_01",
          role: "teacher",
          category: "agent",
          title: "AI 助手提醒",
          body: "任务完成",
        },
      ]);
      expect(inserted1).toBe(1);

      await notifSvc.updatePreferences(
        {
          id: "usr_teacher_01",
          schoolId: "sch_triedu_01",
          email: "lin.mei@trieduos.edu",
          displayName: "林梅老师",
          displayNameEn: "Ms. Mei Lin",
          role: "teacher",
          preferredLocale: "zh-CN",
        },
        { enableAgentAlerts: false },
      );

      const inserted2 = await notifSvc.createNotificationsForUsers([
        {
          schoolId: "sch_triedu_01",
          userId: "usr_teacher_01",
          role: "teacher",
          category: "agent",
          title: "应被偏好屏蔽的通知",
          body: "不会落库",
        },
      ]);
      expect(inserted2).toBe(0);
    });
  });

  describe("2. Background waitUntil Execution, Disconnect Recovery & afterSeq Replay", () => {
    it("accepts run with 202, continues via waitUntil after client disconnects, persists steps/cards/notification, and replays cleanly via afterSeq & SSE", async () => {
      const aiRegistry = createScriptedAIRegistry([
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 20,
          completionTokens: 15,
          totalTokens: 35,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_read_1",
              name: "list_class_assignments",
              arguments: { classId: "cls_mid_8a" },
            },
          ],
        }),
        () => ({
          reply: "已为您查询八年级一班的作业清单，目前共有若干份已发布作业。",
          model: "test-model",
          promptTokens: 30,
          completionTokens: 25,
          totalTokens: 55,
          finishReason: "stop",
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      // 1. Submit run -> immediate 202 Accepted (client then disconnects)
      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "帮我查看八年级一班最近的作业情况" }),
        }),
        env,
        execCtx.ctx,
      );

      expect(createRes.status).toBe(202);
      const created = (await createRes.json()) as {
        session: AgentSessionItem;
        run: AgentRunItem;
        lastSeq: number;
      };
      expect(created.run.status).toBe("queued");
      expect(created.lastSeq).toBe(1);
      expect(execCtx.promises.length).toBe(1);

      // 2. Client disconnected; waitUntil finishes background execution
      await execCtx.flush();

      // 3. Client reconnects and fetches full steps from afterSeq=0
      const detailRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${created.run.id}?afterSeq=0`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        run: AgentRunItem;
        steps: AgentRunStepItem[];
        pendingActions: AgentPendingActionItem[];
        lastSeq: number;
      };

      expect(detail.run.status).toBe("completed");
      expect(detail.run.finalOutput).toContain("八年级一班");
      expect(detail.run.resultCards.length).toBeGreaterThanOrEqual(1);
      expect(detail.steps.length).toBeGreaterThanOrEqual(5);

      // Verify monotonic seq without gaps or duplicates
      const seqs = detail.steps.map((s) => s.seq);
      for (let i = 1; i < seqs.length; i += 1) {
        expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
      }

      // 4. Incremental cursor fetch: afterSeq=mid returns only newer steps with zero overlap
      const midSeq = seqs[2];
      const deltaRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${created.run.id}?afterSeq=${midSeq}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const delta = (await deltaRes.json()) as { steps: AgentRunStepItem[]; lastSeq: number };
      expect(delta.steps.every((s) => s.seq > midSeq)).toBe(true);
      expect(delta.lastSeq).toBe(detail.lastSeq);

      // Fetching at lastSeq returns empty delta
      const emptyRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${created.run.id}?afterSeq=${detail.lastSeq}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const emptyDelta = (await emptyRes.json()) as { steps: AgentRunStepItem[] };
      expect(emptyDelta.steps).toEqual([]);

      // 5. SSE replay endpoint streams steps + sync + done events
      const sseRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${created.run.id}/events?afterSeq=${midSeq}`, {
          headers: {
            Authorization: `Bearer ${teacher1Token}`,
            Accept: "text/event-stream",
          },
        }),
        env,
      );
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const sseText = await sseRes.text();
      expect(sseText).toContain("event: step");
      expect(sseText).toContain("event: sync");
      expect(sseText).toContain("event: done");

      // 6. Verify 'agent' notification persisted in notifications table
      const notifRes = await app.fetch(
        new Request("http://localhost/api/notifications?category=agent", {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      expect(notifRes.status).toBe(200);
      const notifBody = (await notifRes.json()) as { notifications: NotificationItem[] };
      expect(notifBody.notifications.length).toBeGreaterThanOrEqual(1);
      expect(notifBody.notifications[0].category).toBe("agent");
      expect(notifBody.notifications[0].targetEntityId).toBe(created.run.id);
    });
  });

  describe("3. Cross-User, Cross-Role & Cross-School Authorization Isolation", () => {
    it("blocks unauthorized users from reading sessions/runs/actions or confirming/cancelling other users' actions", async () => {
      const aiRegistry = createScriptedAIRegistry([
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 15,
          completionTokens: 15,
          totalTokens: 30,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_ann_1",
              name: "publish_announcement",
              arguments: {
                classId: "cls_mid_8a",
                titleZh: "期中考试通知",
                bodyZh: "请同学们认真复习数学与物理。",
              },
            },
          ],
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      // Unauthenticated request -> 401
      const unauthRes = await app.fetch(new Request("http://localhost/api/agent/sessions"), env);
      expect(unauthRes.status).toBe(401);

      // Teacher 1 creates a run that pauses for confirmation
      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "给八年级一班发一个期中考试公告" }),
        }),
        env,
        execCtx.ctx,
      );
      const { session, run } = (await createRes.json()) as {
        session: AgentSessionItem;
        run: AgentRunItem;
      };
      await execCtx.flush();

      const detailRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const detail = (await detailRes.json()) as {
        pendingActions: AgentPendingActionItem[];
      };
      const actionId = detail.pendingActions[0].id;

      // Cross-user (teacher2), cross-role (student1), and cross-school (otherSchoolTeacher) must all get 403
      for (const foreignToken of [teacher2Token, student1Token, otherSchoolTeacherToken]) {
        const sRes = await app.fetch(
          new Request(`http://localhost/api/agent/sessions/${session.id}`, {
            headers: { Authorization: `Bearer ${foreignToken}` },
          }),
          env,
        );
        expect(sRes.status).toBe(403);

        const rRes = await app.fetch(
          new Request(`http://localhost/api/agent/runs/${run.id}`, {
            headers: { Authorization: `Bearer ${foreignToken}` },
          }),
          env,
        );
        expect(rRes.status).toBe(403);

        const cRes = await app.fetch(
          new Request(`http://localhost/api/agent/runs/${run.id}/cancel`, {
            method: "POST",
            headers: { Authorization: `Bearer ${foreignToken}` },
          }),
          env,
        );
        expect(cRes.status).toBe(403);

        const confirmRes = await app.fetch(
          new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${foreignToken}`,
            },
            body: JSON.stringify({}),
          }),
          env,
        );
        expect(confirmRes.status).toBe(403);

        const cancelRes = await app.fetch(
          new Request(`http://localhost/api/agent/actions/${actionId}/cancel`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${foreignToken}`,
            },
            body: JSON.stringify({ reason: "越权取消" }),
          }),
          env,
        );
        expect(cancelRes.status).toBe(403);
      }

      // Parent trying to create session for unlinked student -> 403
      const badParentSession = await app.fetch(
        new Request("http://localhost/api/agent/sessions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${parent1Token}`,
          },
          body: JSON.stringify({ studentId: "usr_other_student", title: "越权子女会话" }),
        }),
        env,
      );
      expect(badParentSession.status).toBe(403);
    });
  });

  describe("4. High-Risk Write Interception, Editable Field Validation, Confirm & Resume", () => {
    it("intercepts write tool before DB mutation, validates editable fields & secondary guards, executes with edited params, resumes run, and logs full audit trail", async () => {
      const aiRegistry = createScriptedAIRegistry([
        // Step 1: Agent plans to create a class assignment -> must be intercepted
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 20,
          completionTokens: 20,
          totalTokens: 40,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_asgn_1",
              name: "create_class_assignment",
              arguments: {
                classId: "cls_mid_8a",
                titleZh: "一次函数周末练习",
                descriptionZh: "完成课本第 45 页习题 1-5",
                dueAt: "2026-12-30T18:00:00Z",
                maxScore: 100,
              },
            },
          ],
        }),
        // Step 2: After teacher confirms, Agent resumes and summarizes result
        () => ({
          reply: "作业《一次函数专题巩固（修订版）》已成功发布给八年级一班！",
          model: "test-model",
          promptTokens: 30,
          completionTokens: 20,
          totalTokens: 50,
          finishReason: "stop",
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      const beforeCount = (
        await db.prepare("SELECT COUNT(*) AS cnt FROM assignments").first<{ cnt: number }>()
      )!.cnt;

      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "给八年级一班布置一次函数周末作业" }),
        }),
        env,
        execCtx.ctx,
      );
      const { run } = (await createRes.json()) as { run: AgentRunItem };
      await execCtx.flush();

      // Verify ZERO premature database writes before human confirmation
      const duringCount = (
        await db.prepare("SELECT COUNT(*) AS cnt FROM assignments").first<{ cnt: number }>()
      )!.cnt;
      expect(duringCount).toBe(beforeCount);

      // Verify run is awaiting_confirmation with pending action & notification
      const runDetailRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const runDetail = (await runDetailRes.json()) as {
        run: AgentRunItem;
        pendingActions: AgentPendingActionItem[];
      };
      expect(runDetail.run.status).toBe("awaiting_confirmation");
      expect(runDetail.pendingActions.length).toBe(1);
      const pendingAction = runDetail.pendingActions[0];
      expect(pendingAction.status).toBe("pending");
      expect(pendingAction.toolName).toBe("create_class_assignment");
      expect(pendingAction.editableFields.some((f) => f.name === "titleZh")).toBe(true);

      // Test 4a: Non-whitelisted field must be rejected (400 FIELD_NOT_EDITABLE) & audited
      const badFieldRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${pendingAction.id}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({
            editedParams: { forbiddenField: "hack" },
          }),
        }),
        env,
      );
      expect(badFieldRes.status).toBe(400);
      const badFieldBody = (await badFieldRes.json()) as { error: { code: string } };
      expect(badFieldBody.error.code).toBe("FIELD_NOT_EDITABLE");

      // Test 4b: Tampering classId to another school's class must fail secondary guard (403 FORBIDDEN) & audited
      const crossSchoolClassRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${pendingAction.id}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({
            editedParams: { classId: "cls_other_9a" },
          }),
        }),
        env,
      );
      expect(crossSchoolClassRes.status).toBe(403);

      // Still ZERO writes to assignments
      const afterRejectCount = (
        await db.prepare("SELECT COUNT(*) AS cnt FROM assignments").first<{ cnt: number }>()
      )!.cnt;
      expect(afterRejectCount).toBe(beforeCount);

      // Test 4c: Confirm with valid whitelisted edits -> executes real write & resumes run via waitUntil
      const confirmRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${pendingAction.id}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({
            idempotencyKey: pendingAction.idempotencyKey,
            editedParams: {
              titleZh: "一次函数专题巩固（修订版）",
              maxScore: 120,
            },
          }),
        }),
        env,
        execCtx.ctx,
      );
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as {
        idempotentReplay: boolean;
        action: AgentPendingActionItem;
        result: Record<string, unknown>;
        run: AgentRunItem;
      };
      expect(confirmBody.idempotentReplay).toBe(false);
      expect(confirmBody.action.status).toBe("executed");
      expect(confirmBody.action.editedParams?.titleZh).toBe("一次函数专题巩固（修订版）");
      expect(confirmBody.action.editedParams?.maxScore).toBe(120);

      // Flush resumed background run
      await execCtx.flush();

      // Verify real DB row created with edited values
      const createdAssignment = await db
        .prepare("SELECT title_zh, max_score FROM assignments WHERE title_zh = ? LIMIT 1")
        .bind("一次函数专题巩固（修订版）")
        .first<{ title_zh: string; max_score: number }>();
      expect(createdAssignment).toEqual({
        title_zh: "一次函数专题巩固（修订版）",
        max_score: 120,
      });

      // Verify run resumed to completed
      const completedRes = await app.fetch(
        new Request(`http://localhost/api/agent/runs/${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const completedDetail = (await completedRes.json()) as { run: AgentRunItem };
      expect(completedDetail.run.status).toBe("completed");
      expect(completedDetail.run.finalOutput).toContain("一次函数专题巩固（修订版）");

      // Verify full audit logs persisted (pending_created, validation_failed x2, confirmed)
      const auditRes = await app.fetch(
        new Request(`http://localhost/api/agent/audit-logs?pendingActionId=${pendingAction.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      expect(auditRes.status).toBe(200);
      const auditBody = (await auditRes.json()) as { logs: AgentAuditLogItem[] };
      const decisions = auditBody.logs.map((l) => l.decision);
      expect(decisions).toContain("pending_created");
      expect(decisions).toContain("validation_failed");
      expect(decisions).toContain("confirmed");
      const confirmedLog = auditBody.logs.find((l) => l.decision === "confirmed")!;
      expect(confirmedLog.paramsBefore.titleZh).toBe("一次函数周末练习");
      expect(confirmedLog.paramsAfter?.titleZh).toBe("一次函数专题巩固（修订版）");
    });
  });

  describe("5. Cancel / Reject Action, Concurrent Idempotency, Expiry & Timeout Recovery", () => {
    it("cancels pending action with zero DB writes and blocks subsequent confirmation", async () => {
      const aiRegistry = createScriptedAIRegistry([
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 15,
          completionTokens: 15,
          totalTokens: 30,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_ann_cancel",
              name: "publish_announcement",
              arguments: {
                classId: "cls_mid_8a",
                titleZh: "不应发布的公告",
                bodyZh: "测试取消后不会落库",
              },
            },
          ],
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      const beforeCnt = (
        await db.prepare("SELECT COUNT(*) AS cnt FROM announcements").first<{ cnt: number }>()
      )!.cnt;

      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "发一条测试公告" }),
        }),
        env,
        execCtx.ctx,
      );
      const { run } = (await createRes.json()) as { run: AgentRunItem };
      await execCtx.flush();

      const actionsRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions?runId=${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const { actions } = (await actionsRes.json()) as { actions: AgentPendingActionItem[] };
      const actionId = actions[0].id;

      const cancelRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${actionId}/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ reason: "内容暂缓发布" }),
        }),
        env,
      );
      expect(cancelRes.status).toBe(200);
      const cancelBody = (await cancelRes.json()) as {
        action: AgentPendingActionItem;
        run: AgentRunItem;
      };
      expect(cancelBody.action.status).toBe("rejected");
      expect(cancelBody.run.status).toBe("cancelled");

      // Zero announcements written
      const afterCnt = (
        await db.prepare("SELECT COUNT(*) AS cnt FROM announcements").first<{ cnt: number }>()
      )!.cnt;
      expect(afterCnt).toBe(beforeCnt);

      // Confirming a rejected action must fail with 409
      const retryConfirm = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({}),
        }),
        env,
      );
      expect(retryConfirm.status).toBe(409);

      // Audit log recorded rejection
      const auditRes = await app.fetch(
        new Request(`http://localhost/api/agent/audit-logs?pendingActionId=${actionId}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const { logs } = (await auditRes.json()) as { logs: AgentAuditLogItem[] };
      expect(logs.some((l) => l.decision === "rejected" && l.outcomeStatus === "rejected")).toBe(
        true,
      );
    });

    it("enforces single-consumption idempotency under concurrent and repeated confirm requests", async () => {
      const aiRegistry = createScriptedAIRegistry([
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 15,
          completionTokens: 15,
          totalTokens: 30,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_idem_1",
              name: "create_class_assignment",
              arguments: {
                classId: "cls_mid_8a",
                titleZh: "幂等防重测试作业",
                descriptionZh: "确保并发确认仅创建一条记录",
                dueAt: "2026-12-31T12:00:00Z",
              },
            },
          ],
        }),
        () => ({
          reply: "作业已创建完成。",
          model: "test-model",
          promptTokens: 15,
          completionTokens: 10,
          totalTokens: 25,
          finishReason: "stop",
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "创建幂等测试作业" }),
        }),
        env,
        execCtx.ctx,
      );
      const { run } = (await createRes.json()) as { run: AgentRunItem };
      await execCtx.flush();

      const actionsRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions?runId=${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const { actions } = (await actionsRes.json()) as { actions: AgentPendingActionItem[] };
      const actionId = actions[0].id;

      // Fire 2 concurrent confirm requests simultaneously
      const [resA, resB] = await Promise.all([
        app.fetch(
          new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${teacher1Token}`,
            },
            body: JSON.stringify({}),
          }),
          env,
          execCtx.ctx,
        ),
        app.fetch(
          new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${teacher1Token}`,
            },
            body: JSON.stringify({}),
          }),
          env,
          execCtx.ctx,
        ),
      ]);
      await execCtx.flush();

      // Exactly one executed, the other either got 409 processing or 200 idempotentReplay
      const statuses = [resA.status, resB.status];
      expect(statuses).toContain(200);

      // Third sequential replay returns 200 with idempotentReplay: true
      const replayRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({}),
        }),
        env,
      );
      expect(replayRes.status).toBe(200);
      const replayBody = (await replayRes.json()) as { idempotentReplay: boolean };
      expect(replayBody.idempotentReplay).toBe(true);

      // CRITICAL: Exactly ONE assignment inserted in DB across all 3 confirm requests
      const createdCnt = (
        await db
          .prepare("SELECT COUNT(*) AS cnt FROM assignments WHERE title_zh = ?")
          .bind("幂等防重测试作业")
          .first<{ cnt: number }>()
      )!.cnt;
      expect(createdCnt).toBe(1);
    });

    it("rejects expired pending actions with 410 ACTION_EXPIRED, updates status to expired, and records audit log", async () => {
      const aiRegistry = createScriptedAIRegistry([
        () => ({
          reply: "",
          model: "test-model",
          promptTokens: 15,
          completionTokens: 15,
          totalTokens: 30,
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "tc_exp_1",
              name: "publish_announcement",
              arguments: {
                classId: "cls_mid_8a",
                titleZh: "超期公告",
                bodyZh: "过期后禁止执行",
              },
            },
          ],
        }),
      ]);

      const app = createApp({ agent: { aiRegistryFactory: () => aiRegistry } });
      const execCtx = createMockExecutionContext();

      const createRes = await app.fetch(
        new Request("http://localhost/api/agent/runs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ message: "发布一条公告" }),
        }),
        env,
        execCtx.ctx,
      );
      const { run } = (await createRes.json()) as { run: AgentRunItem };
      await execCtx.flush();

      const actionsRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions?runId=${run.id}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const { actions } = (await actionsRes.json()) as { actions: AgentPendingActionItem[] };
      const actionId = actions[0].id;

      // Force expires_at into the past
      await db
        .prepare("UPDATE agent_pending_actions SET expires_at = ? WHERE id = ?")
        .bind("2020-01-01T00:00:00.000Z", actionId)
        .run();

      const confirmRes = await app.fetch(
        new Request(`http://localhost/api/agent/actions/${actionId}/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({}),
        }),
        env,
      );
      expect(confirmRes.status).toBe(410);
      const errBody = (await confirmRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("ACTION_EXPIRED");

      // Status persisted as expired & audit log created
      const actionRow = await db
        .prepare("SELECT status FROM agent_pending_actions WHERE id = ?")
        .bind(actionId)
        .first<{ status: string }>();
      expect(actionRow?.status).toBe("expired");

      const auditRes = await app.fetch(
        new Request(`http://localhost/api/agent/audit-logs?pendingActionId=${actionId}`, {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      const { logs } = (await auditRes.json()) as { logs: AgentAuditLogItem[] };
      expect(logs.some((l) => l.decision === "expired" && l.outcomeStatus === "expired")).toBe(
        true,
      );
    });

    it("detects stale heartbeat/timeout on zombie runs and transitions them safely to timed_out", async () => {
      const app = createApp({ agent: { aiRegistryFactory: () => createScriptedAIRegistry([]) } });

      // Create session & insert a simulated zombie running job with stale heartbeat
      const sesRes = await app.fetch(
        new Request("http://localhost/api/agent/sessions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${teacher1Token}`,
          },
          body: JSON.stringify({ title: "超时检测测试" }),
        }),
        env,
      );
      const { session } = (await sesRes.json()) as { session: AgentSessionItem };

      const pastIso = new Date(Date.now() - 180_000).toISOString();
      await db
        .prepare(
          `INSERT INTO agent_runs (
             id, session_id, school_id, user_id, role, status, locale, input_message,
             heartbeat_at, timeout_at, started_at, created_at, updated_at
           ) VALUES ('agrun_zombie_01', ?, 'sch_triedu_01', 'usr_teacher_01', 'teacher', 'running', 'zh-CN', '超时任务', ?, ?, ?, ?, ?)`,
        )
        .bind(session.id, pastIso, pastIso, pastIso, pastIso, pastIso)
        .run();

      const res = await app.fetch(
        new Request("http://localhost/api/agent/runs/agrun_zombie_01", {
          headers: { Authorization: `Bearer ${teacher1Token}` },
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { run: AgentRunItem; steps: AgentRunStepItem[] };
      expect(body.run.status).toBe("timed_out");
      expect(body.run.errorCode).toBe("RUN_TIMEOUT");
      expect(body.steps.some((s) => s.stepType === "error")).toBe(true);
    });
  });
});
