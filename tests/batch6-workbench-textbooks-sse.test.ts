import { afterEach, describe, expect, it } from "vitest";
import type {
  AIChatResponse,
  AssignmentItem,
  CurriculumRegionItem,
  GradebookResponse,
  ImportMistakeResponse,
  ParentChildHubResponse,
  ParentUnreadSummaryResponse,
  SendTutorMessageResponse,
  StudentProgressResponse,
  SubmissionItem,
  TextbookCatalogFacets,
  TextbookSummary,
  TutorSessionDetail,
} from "../src/shared/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import { createTestD1Database } from "./helpers/d1-sqlite";

interface AuthResponse {
  user: {
    id: string;
    role: "teacher" | "student" | "parent";
    email: string;
    displayName: string;
  };
  token: string;
}

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    const payloadStr = dataLines.join("\n");
    let data: unknown = payloadStr;
    try {
      data = JSON.parse(payloadStr);
    } catch {
      // keep raw string
    }
    events.push({ event: eventName, data });
  }
  return events;
}

describe("Loop Batch 6: Workbench Safety, Textbooks Contract, Parent Context & End-to-End SSE (D1-backed)", () => {
  const closers: Array<() => void> = [];

  function makeTestEnv(): Env {
    const { db, close } = createTestD1Database();
    closers.push(close);
    return {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
    };
  }

  afterEach(() => {
    while (closers.length > 0) {
      closers.pop()?.();
    }
  });

  async function loginDemo(
    app: ReturnType<typeof createApp>,
    env: Env,
    role: "teacher" | "student" | "parent",
  ): Promise<AuthResponse> {
    const res = await app.request(
      "/api/auth/demo",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      },
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as AuthResponse;
  }

  function authHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(extra ?? {}),
    };
  }

  it("Track 1: preserves feedback on score-only gradebook edits, exposes hasRubricScores, and supports bilingual assignments", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // 1. Create an English-only assignment (no titleZh) -> should succeed without 400
    const enCreateRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleEn: "English-Only Linear Equations Drill",
          descriptionEn: "Solve all 5 equations carefully.",
          assignmentType: "homework",
          status: "published",
          maxScore: 100,
          dueAt: "2027-02-01T12:00:00Z",
          rubric: [
            { criterion: "Method", maxPoints: 50 },
            { criterion: "Accuracy", maxPoints: 50 },
          ],
        }),
      },
      env,
    );
    expect(enCreateRes.status).toBe(201);
    const { assignment: created } = (await enCreateRes.json()) as { assignment: AssignmentItem };
    expect(created.titleEn).toBe("English-Only Linear Equations Drill");
    expect(created.titleZh).toBe("English-Only Linear Equations Drill");

    // 2. Update titleZh only -> should preserve titleEn
    const updateZhRes = await app.request(
      `/api/assignments/${created.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ titleZh: "一元一次方程专项练习" }),
      },
      env,
    );
    expect(updateZhRes.status).toBe(200);
    const { assignment: updated } = (await updateZhRes.json()) as { assignment: AssignmentItem };
    expect(updated.titleZh).toBe("一元一次方程专项练习");
    expect(updated.titleEn).toBe("English-Only Linear Equations Drill");

    // 3. Student submits the assignment
    const submitRes = await app.request(
      `/api/assignments/${created.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "x = 5, steps shown." }),
      },
      env,
    );
    expect(submitRes.status).toBe(201);
    const { submission } = (await submitRes.json()) as { submission: SubmissionItem };

    // 4. Teacher grades with feedback + rubricScores
    const firstGradeRes = await app.request(
      `/api/submissions/${submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          score: 88,
          feedback: "Detailed steps, minor arithmetic slip in step 3.",
          rubricScores: [
            { criterion: "Method", score: 48, maxPoints: 50 },
            { criterion: "Accuracy", score: 40, maxPoints: 50 },
          ],
        }),
      },
      env,
    );
    expect(firstGradeRes.status).toBe(200);

    // 5. Teacher quick-edits score in gradebook WITHOUT sending feedback -> feedback must be preserved
    const scoreOnlyRes = await app.request(
      `/api/submissions/${submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ score: 92 }),
      },
      env,
    );
    expect(scoreOnlyRes.status).toBe(200);
    const { submission: afterScoreOnly } = (await scoreOnlyRes.json()) as {
      submission: SubmissionItem;
    };
    expect(afterScoreOnly.score).toBe(92);
    expect(afterScoreOnly.feedback).toBe("Detailed steps, minor arithmetic slip in step 3.");

    // 6. Gradebook returns feedback and hasRubricScores = true for this cell
    const gbRes = await app.request(
      "/api/classes/cls_mid_8a/gradebook",
      { method: "GET", headers: authHeaders(teacher.token) },
      env,
    );
    expect(gbRes.status).toBe(200);
    const gb = (await gbRes.json()) as GradebookResponse;
    const stuRow = gb.students.find((s) => s.studentId === student.user.id);
    expect(stuRow).toBeDefined();
    const cell = stuRow?.scores[created.id];
    expect(cell?.score).toBe(92);
    expect(cell?.feedback).toBe("Detailed steps, minor arithmetic slip in step 3.");
    expect(cell?.hasRubricScores).toBe(true);
  });

  it("Track 2 & 3: returns textbook catalog facets, supports morality_politics + morality_law alias and unified filter, cleans Shandong note, and inherits textbook context", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // 1. Facets + morality_politics & morality_law alias equivalence
    const [allRes, mpRes, mlRes, unifiedRes, regionsRes] = await Promise.all([
      app.request("/api/textbooks", { method: "GET", headers: authHeaders(teacher.token) }, env),
      app.request(
        "/api/textbooks?subject=morality_politics",
        { method: "GET", headers: authHeaders(teacher.token) },
        env,
      ),
      app.request(
        "/api/textbooks?subject=morality_law",
        { method: "GET", headers: authHeaders(teacher.token) },
        env,
      ),
      app.request(
        "/api/textbooks?schoolSystem=unified",
        { method: "GET", headers: authHeaders(teacher.token) },
        env,
      ),
      app.request(
        "/api/textbooks/regions",
        { method: "GET", headers: authHeaders(teacher.token) },
        env,
      ),
    ]);

    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as {
      textbooks: TextbookSummary[];
      facets: TextbookCatalogFacets;
    };
    expect(allData.textbooks.length).toBeGreaterThan(0);
    expect(allData.facets).toBeDefined();
    expect(Object.keys(allData.facets.bySubject).length).toBeGreaterThan(0);
    expect(Object.keys(allData.facets.bySchoolSystem).length).toBeGreaterThan(0);

    const mpData = (await mpRes.json()) as { textbooks: TextbookSummary[] };
    const mlData = (await mlRes.json()) as { textbooks: TextbookSummary[] };
    expect(mpData.textbooks.map((t) => t.id)).toEqual(mlData.textbooks.map((t) => t.id));

    const unifiedData = (await unifiedRes.json()) as { textbooks: TextbookSummary[] };
    expect(unifiedData.textbooks.length).toBeGreaterThan(0);
    expect(unifiedData.textbooks.every((t) => t.schoolSystem === "unified")).toBe(true);

    const regionsData = (await regionsRes.json()) as { regions: CurriculumRegionItem[] };
    const shandong = regionsData.regions.find((r) => r.code === "shandong");
    expect(shandong).toBeDefined();
    expect(shandong?.stageNoteZh).toBe("五四学制与六三学制并存（按地市自动区分学制）");
    expect(shandong?.stageNoteZh ?? "").not.toContain("mixed");

    // 2. Textbook context inheritance from assignment -> mistake import -> tutor session
    const tb = allData.textbooks[0];
    const tbDetailRes = await app.request(
      `/api/textbooks/${tb.id}`,
      { method: "GET", headers: authHeaders(teacher.token) },
      env,
    );
    const tbDetail = (await tbDetailRes.json()) as {
      chapters: Array<{ id: string; children?: Array<{ id: string }> }>;
    };
    const chapterId = tbDetail.chapters[0]?.children?.[0]?.id ?? tbDetail.chapters[0]?.id;
    expect(chapterId).toBeTruthy();

    const asgRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "教材章节关联作业",
          assignmentType: "homework",
          status: "published",
          maxScore: 100,
          dueAt: "2027-02-10T12:00:00Z",
          textbookId: tb.id,
          chapterId,
          knowledgePoints: ["核心概念一"],
        }),
      },
      env,
    );
    expect(asgRes.status).toBe(201);
    const { assignment: tbAsg } = (await asgRes.json()) as { assignment: AssignmentItem };

    const subRes = await app.request(
      `/api/assignments/${tbAsg.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "My attempt" }),
      },
      env,
    );
    const { submission: tbSub } = (await subRes.json()) as { submission: SubmissionItem };

    await app.request(
      `/api/submissions/${tbSub.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ score: 70, feedback: "Review chapter key points." }),
      },
      env,
    );

    // Import mistake without specifying textbookId/chapterId -> must inherit from assignment
    const importRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ submissionId: tbSub.id }),
      },
      env,
    );
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as ImportMistakeResponse;
    expect(imported.mistake.textbookId).toBe(tb.id);
    expect(imported.mistake.chapterId).toBe(chapterId);

    // Create tutor session referencing mistakeId only -> must inherit textbookId/chapterId
    const tutorRes = await app.request(
      "/api/student/tutor/sessions",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ mistakeId: imported.mistake.id, locale: "zh-CN" }),
      },
      env,
    );
    expect(tutorRes.status).toBe(201);
    const tutorDetail = (await tutorRes.json()) as TutorSessionDetail;
    expect(tutorDetail.session.textbookId).toBe(tb.id);
    expect(tutorDetail.session.chapterId).toBe(chapterId);
  });

  it("Track 4: aggregates parent unread summary across children, enforces child authorization on AI chat, and exposes timeline announcement receipts", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const parent = await loginDemo(app, env, "parent");
    const student = await loginDemo(app, env, "student");

    // 1. Multi-child unread summary
    const unreadRes = await app.request(
      "/api/parent/unread-summary",
      { method: "GET", headers: authHeaders(parent.token) },
      env,
    );
    expect(unreadRes.status).toBe(200);
    const unreadSummary = (await unreadRes.json()) as ParentUnreadSummaryResponse;
    expect(typeof unreadSummary.totalUnread).toBe("number");
    expect(unreadSummary.unreadByChild).toBeDefined();
    expect(student.user.id in unreadSummary.unreadByChild).toBe(true);

    // 2. Parent AI chat authorization: 403 for unlinked student, 200 for linked child
    const forbiddenRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          role: "parent",
          locale: "zh-CN",
          studentId: "stu_nonexistent_unlinked",
          messages: [{ role: "user", content: "孩子的学习情况如何？" }],
        }),
      },
      env,
    );
    expect(forbiddenRes.status).toBe(403);

    const allowedRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          role: "parent",
          locale: "zh-CN",
          studentId: student.user.id,
          parentContext: {
            childName: "林星辰",
            weakKnowledgePoints: ["二次函数配方法"],
          },
          messages: [{ role: "user", content: "这周该怎么辅导二次函数？" }],
        }),
      },
      env,
    );
    expect(allowedRes.status).toBe(200);
    const allowedChat = (await allowedRes.json()) as AIChatResponse;
    expect(allowedChat.reply.length).toBeGreaterThan(0);

    // 3. Timeline announcement event includes announcementId & acknowledgedByMe, updates after ack
    const hubRes1 = await app.request(
      `/api/parent/children/${student.user.id}/hub`,
      { method: "GET", headers: authHeaders(parent.token) },
      env,
    );
    expect(hubRes1.status).toBe(200);
    const hub1 = (await hubRes1.json()) as ParentChildHubResponse;
    const annEvent = hub1.timeline.find((e) => e.type === "announcement");
    expect(annEvent).toBeDefined();
    expect(annEvent?.announcementId).toBeTruthy();

    if (annEvent?.announcementId) {
      const ackRes = await app.request(
        `/api/announcements/${annEvent.announcementId}/acknowledge`,
        { method: "POST", headers: authHeaders(parent.token) },
        env,
      );
      expect(ackRes.status).toBe(200);

      const hubRes2 = await app.request(
        `/api/parent/children/${student.user.id}/hub`,
        { method: "GET", headers: authHeaders(parent.token) },
        env,
      );
      const hub2 = (await hubRes2.json()) as ParentChildHubResponse;
      const updatedEvent = hub2.timeline.find(
        (e) => e.announcementId === annEvent.announcementId,
      );
      expect(updatedEvent?.acknowledgedByMe).toBe(true);
      expect(updatedEvent?.acknowledgedAt).toBeTruthy();
    }
  });

  it("Track 5: streams SSE delta/done on /api/ai/chat and tutor messages, preserves JSON compatibility, and unifies attendance rate", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");
    const parent = await loginDemo(app, env, "parent");

    // 1. SSE streaming on /api/ai/chat
    const sseChatRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: authHeaders(teacher.token, { Accept: "text/event-stream" }),
        body: JSON.stringify({
          provider: "mock",
          role: "teacher",
          locale: "zh-CN",
          stream: true,
          messages: [{ role: "user", content: "请给我一个八年级数学导入活动建议" }],
        }),
      },
      env,
    );
    expect(sseChatRes.status).toBe(200);
    expect(sseChatRes.headers.get("content-type")).toContain("text/event-stream");
    const chatEvents = parseSseEvents(await sseChatRes.text());
    const deltaEvents = chatEvents.filter((e) => e.event === "delta");
    const doneEvent = chatEvents.find((e) => e.event === "done");
    expect(deltaEvents.length).toBeGreaterThan(0);
    expect(doneEvent).toBeDefined();
    const donePayload = doneEvent?.data as AIChatResponse;
    expect(donePayload.reply.length).toBeGreaterThan(0);
    const joinedDeltas = deltaEvents
      .map((e) => (e.data as { delta?: string }).delta ?? "")
      .join("");
    expect(joinedDeltas).toBe(donePayload.reply);

    // 2. Non-streaming JSON backwards compatibility on /api/ai/chat
    const jsonChatRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          provider: "mock",
          role: "teacher",
          locale: "zh-CN",
          messages: [{ role: "user", content: "简短回复即可" }],
        }),
      },
      env,
    );
    expect(jsonChatRes.status).toBe(200);
    expect(jsonChatRes.headers.get("content-type")).toContain("application/json");

    // 3. SSE streaming on /api/student/tutor/sessions/:id/messages + D1 persistence
    const createSessRes = await app.request(
      "/api/student/tutor/sessions",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ subject: "数学", locale: "zh-CN" }),
      },
      env,
    );
    expect(createSessRes.status).toBe(201);
    const createdSess = (await createSessRes.json()) as TutorSessionDetail;

    const sseTutorRes = await app.request(
      `/api/student/tutor/sessions/${createdSess.session.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(student.token, { Accept: "text/event-stream" }),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          content: "这道一次函数题怎么找斜率？",
          stream: true,
        }),
      },
      env,
    );
    expect(sseTutorRes.status).toBe(200);
    expect(sseTutorRes.headers.get("content-type")).toContain("text/event-stream");
    const tutorEvents = parseSseEvents(await sseTutorRes.text());
    const tutorDeltas = tutorEvents.filter((e) => e.event === "delta");
    const tutorDone = tutorEvents.find((e) => e.event === "done");
    expect(tutorDeltas.length).toBeGreaterThan(0);
    expect(tutorDone).toBeDefined();
    const tutorDonePayload = tutorDone?.data as SendTutorMessageResponse;
    expect(tutorDonePayload.userMessage.content).toBe("这道一次函数题怎么找斜率？");
    expect(tutorDonePayload.assistantMessage.content.length).toBeGreaterThan(0);

    // Verify messages were persisted to D1
    const fetchedSessRes = await app.request(
      `/api/student/tutor/sessions/${createdSess.session.id}`,
      { method: "GET", headers: authHeaders(student.token) },
      env,
    );
    const fetchedSess = (await fetchedSessRes.json()) as TutorSessionDetail;
    expect(fetchedSess.messages.length).toBeGreaterThanOrEqual(2);

    // 4. Unified attendance rate across student progress and parent hub (present / total)
    await app.request(
      "/api/classes/cls_mid_8a/attendance",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-09-01",
          entries: [{ studentId: student.user.id, status: "present" }],
        }),
      },
      env,
    );
    await app.request(
      "/api/classes/cls_mid_8a/attendance",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-09-02",
          entries: [{ studentId: student.user.id, status: "late" }],
        }),
      },
      env,
    );

    const [progressRes, parentHubRes] = await Promise.all([
      app.request("/api/student/progress", { method: "GET", headers: authHeaders(student.token) }, env),
      app.request(
        `/api/parent/children/${student.user.id}/hub`,
        { method: "GET", headers: authHeaders(parent.token) },
        env,
      ),
    ]);
    const progress = (await progressRes.json()) as StudentProgressResponse;
    const parentHub = (await parentHubRes.json()) as ParentChildHubResponse;
    expect(progress.attendance.attendanceRate).toBe(parentHub.attendanceSummary.rate);
  });
});
