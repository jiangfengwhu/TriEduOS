import { afterEach, describe, expect, it } from "vitest";
import type {
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  ClassAttendanceResponse,
  GradebookResponse,
  SubmissionItem,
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

describe("Loop Batch 2: Teacher Super Workbench Upgrade (D1-backed)", () => {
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

  function authHeaders(token: string, json = true): Record<string, string> {
    return json
      ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
      : { Authorization: `Bearer ${token}` };
  }

  it("supports quizAnswers inspection, per-criterion rubricScores grading, and student attachment clearing on resubmit", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // 1. Create a quiz assignment with questions and rubric
    const createRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "二次函数随堂测验",
          titleEn: "Quadratic Functions Quiz",
          assignmentType: "quiz",
          status: "published",
          maxScore: 20,
          dueAt: "2027-01-10T12:00:00Z",
          questions: [
            {
              id: "q1",
              type: "short-answer",
              prompt: "求 y = x^2 - 4x + 3 的顶点坐标",
              points: 10,
              answerKey: "(2, -1)",
            },
          ],
          rubric: [
            { criterion: "解题步骤", maxPoints: 10, description: "配方步骤完整" },
            { criterion: "最终答案", maxPoints: 10, description: "顶点坐标准确" },
          ],
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { assignment } = (await createRes.json()) as { assignment: { id: string } };

    // 2. Upload a real binary file via multipart/form-data
    const form = new FormData();
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    form.append("file", new File([fakePng], "solution.png", { type: "image/png" }));
    form.append("category", "homework");
    form.append("scopeId", assignment.id);

    const uploadRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(student.token, false),
        body: form,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const { object } = (await uploadRes.json()) as { object: { key: string; size: number } };
    expect(object.key).toContain("/homework/");
    expect(object.size).toBe(fakePng.byteLength);

    // 3. Inline preview returns Content-Disposition: inline and X-Content-Type-Options: nosniff
    const previewRes = await app.request(
      `/api/storage/download?key=${encodeURIComponent(object.key)}&disposition=inline`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("Content-Disposition")).toContain("inline");
    expect(previewRes.headers.get("X-Content-Type-Options")).toBe("nosniff");

    // 4. Student submits with quizAnswers and attachmentKey
    const submitRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "配方得到 y = (x-2)^2 - 1",
          quizAnswers: [{ questionId: "q1", answer: "(2, -1)" }],
          attachmentKey: object.key,
        }),
      },
      env,
    );
    expect(submitRes.status).toBe(201);
    const { submission } = (await submitRes.json()) as { submission: SubmissionItem };
    expect(submission.attachmentKey).toBe(object.key);

    // 5. Resubmitting with attachmentKey omitted preserves existing attachmentKey
    const preserveRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "配方得到 y = (x-2)^2 - 1（修订）",
          quizAnswers: [{ questionId: "q1", answer: "(2, -1)" }],
        }),
      },
      env,
    );
    expect(preserveRes.status).toBe(201);
    const preserved = (await preserveRes.json()) as { submission: SubmissionItem };
    expect(preserved.submission.attachmentKey).toBe(object.key);

    // 6. Resubmitting with attachmentKey: null explicitly clears attachment_key
    const clearRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "最终纯文本作答",
          quizAnswers: [{ questionId: "q1", answer: "(2, -1)" }],
          attachmentKey: null,
        }),
      },
      env,
    );
    expect(clearRes.status).toBe(201);
    const cleared = (await clearRes.json()) as { submission: SubmissionItem };
    expect(cleared.submission.attachmentKey).toBeNull();

    // 7. Teacher lists submissions and sees quizAnswers
    const listRes = await app.request(
      `/api/assignments/${assignment.id}/submissions`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(listRes.status).toBe(200);
    const { submissions } = (await listRes.json()) as { submissions: SubmissionItem[] };
    const stuSub = submissions.find((s) => s.studentUserId === student.user.id);
    expect(stuSub).toBeDefined();
    expect(stuSub?.quizAnswers).toEqual([{ questionId: "q1", answer: "(2, -1)" }]);

    // 8. Teacher grades with rubricScores and retrieves them
    const gradeRes = await app.request(
      `/api/submissions/${stuSub!.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          score: 18,
          feedback: "步骤清晰",
          rubricScores: [
            { criterion: "解题步骤", score: 8, maxPoints: 10 },
            { criterion: "最终答案", score: 10, maxPoints: 10 },
          ],
        }),
      },
      env,
    );
    expect(gradeRes.status).toBe(200);
    const graded = (await gradeRes.json()) as { submission: SubmissionItem };
    expect(graded.submission.score).toBe(18);
    expect(graded.submission.rubricScores).toEqual([
      { criterion: "解题步骤", score: 8, maxPoints: 10 },
      { criterion: "最终答案", score: 10, maxPoints: 10 },
    ]);
  });

  it("filters draft assignments from gradebook and preserves late submission status", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Create a draft assignment (must be excluded from gradebook)
    const draftRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "草稿作业-不应出现在成绩册",
          assignmentType: "homework",
          status: "draft",
          maxScore: 100,
          dueAt: "2027-02-01T12:00:00Z",
        }),
      },
      env,
    );
    expect(draftRes.status).toBe(201);
    const { assignment: draftAsg } = (await draftRes.json()) as { assignment: { id: string } };

    // Create a published assignment with a past dueAt so submission becomes 'late'
    const pastRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "逾期测试作业",
          assignmentType: "homework",
          status: "published",
          maxScore: 100,
          dueAt: "2020-01-01T00:00:00Z",
        }),
      },
      env,
    );
    expect(pastRes.status).toBe(201);
    const { assignment: pastAsg } = (await pastRes.json()) as { assignment: { id: string } };

    const submitLateRes = await app.request(
      `/api/assignments/${pastAsg.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "补交作业" }),
      },
      env,
    );
    expect(submitLateRes.status).toBe(201);

    const gbRes = await app.request(
      "/api/classes/cls_mid_8a/gradebook",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(gbRes.status).toBe(200);
    const gb = (await gbRes.json()) as GradebookResponse;

    expect(gb.assignments.some((a) => a.id === draftAsg.id)).toBe(false);
    expect(gb.assignments.some((a) => a.id === pastAsg.id)).toBe(true);

    const stuRow = gb.students.find((s) => s.studentId === student.user.id);
    expect(stuRow?.scores[pastAsg.id]?.status).toBe("late");
  });

  it("supports attendance date-range filtering and rejects invalid timetable time ranges", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");

    // Save attendance on two dates
    for (const date of ["2026-05-01", "2026-05-10"]) {
      const saveRes = await app.request(
        "/api/classes/cls_mid_8a/attendance/bulk",
        {
          method: "POST",
          headers: authHeaders(teacher.token),
          body: JSON.stringify({
            recordDate: date,
            records: [{ studentUserId: "usr_student_01", status: "present" }],
          }),
        },
        env,
      );
      expect(saveRes.status).toBe(200);
    }

    const rangeRes = await app.request(
      "/api/classes/cls_mid_8a/attendance?fromDate=2026-05-05&toDate=2026-05-15&limit=50",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(rangeRes.status).toBe(200);
    const att = (await rangeRes.json()) as ClassAttendanceResponse;
    expect(att.records.some((r) => r.recordDate === "2026-05-10")).toBe(true);
    expect(att.records.some((r) => r.recordDate === "2026-05-01")).toBe(false);

    // Timetable rejects startTime >= endTime
    const badSlotRes = await app.request(
      "/api/classes/cls_mid_8a/timetable",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          dayOfWeek: "Mon",
          periodLabel: "第1节",
          startTime: "10:00",
          endTime: "09:30",
          subject: "数学",
        }),
      },
      env,
    );
    expect(badSlotRes.status).toBe(400);
    const errBody = (await badSlotRes.json()) as { error?: { code?: string } };
    expect(errBody.error?.code).toBe("INVALID_TIME_RANGE");
  });

  it("rejects disallowed MIME types on multipart upload", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");

    const form = new FormData();
    form.append(
      "file",
      new File(["<script>alert(1)</script>"], "evil.html", { type: "text/html" }),
    );
    form.append("category", "lesson-materials");
    form.append("scopeId", "cls_mid_8a");

    const res = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(teacher.token, false),
        body: form,
      },
      env,
    );
    expect(res.status).toBe(400);
  });

  it("tracks announcement read receipts end-to-end with idempotent parent acknowledge and teacher receipt detail", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const parent = await loginDemo(app, env, "parent");

    // 1. Teacher creates a class announcement for parents
    const createRes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: "cls_mid_8a",
          titleZh: "期中家长会通知",
          bodyZh: "请各位家长周五下午三点准时参加家长会。",
          audience: "parents",
          priority: "important",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { announcement } = (await createRes.json()) as { announcement: AnnouncementItem };

    // 2. Initially parent is in unacknowledged list
    const beforeReceiptsRes = await app.request(
      `/api/announcements/${announcement.id}/receipts`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(beforeReceiptsRes.status).toBe(200);
    const beforeReceipts = (await beforeReceiptsRes.json()) as AnnouncementReceiptsResponse;
    expect(beforeReceipts.acknowledged.length).toBe(0);
    expect(beforeReceipts.unacknowledged.some((p) => p.parentId === parent.user.id)).toBe(true);

    // 3. Parent cannot call teacher-only receipts endpoint
    const forbiddenRes = await app.request(
      `/api/announcements/${announcement.id}/receipts`,
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(forbiddenRes.status).toBe(403);

    // 4. Parent acknowledges announcement (idempotent on repeat call)
    const ackRes1 = await app.request(
      `/api/announcements/${announcement.id}/acknowledge`,
      { method: "POST", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(ackRes1.status).toBe(200);
    const ackBody1 = (await ackRes1.json()) as { acknowledged: boolean; acknowledgedAt: string };
    expect(ackBody1.acknowledged).toBe(true);
    expect(ackBody1.acknowledgedAt).toBeTruthy();

    const ackRes2 = await app.request(
      `/api/announcements/${announcement.id}/acknowledge`,
      { method: "POST", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(ackRes2.status).toBe(200);

    // 5. Teacher receipt detail now shows parent in acknowledged list
    const afterReceiptsRes = await app.request(
      `/api/announcements/${announcement.id}/receipts`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(afterReceiptsRes.status).toBe(200);
    const afterReceipts = (await afterReceiptsRes.json()) as AnnouncementReceiptsResponse;
    expect(afterReceipts.acknowledged.some((p) => p.parentId === parent.user.id)).toBe(true);
    expect(afterReceipts.unacknowledged.some((p) => p.parentId === parent.user.id)).toBe(false);

    // 6. Teacher listAnnouncements includes acknowledgedCount >= 1
    const annListRes = await app.request(
      "/api/announcements",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(annListRes.status).toBe(200);
    const { announcements } = (await annListRes.json()) as { announcements: AnnouncementItem[] };
    const found = announcements.find((a) => a.id === announcement.id);
    expect(found?.acknowledgedCount).toBe(1);
    expect((found?.targetParentCount ?? 0) >= 1).toBe(true);

    // 7. Parent child hub reflects acknowledgedByMe: true
    const hubRes = await app.request(
      "/api/parent/children/usr_student_01/hub",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(hubRes.status).toBe(200);
    const hub = (await hubRes.json()) as { announcements: AnnouncementItem[] };
    const parentAnn = hub.announcements.find((a) => a.id === announcement.id);
    expect(parentAnn?.acknowledgedByMe).toBe(true);
    expect(parentAnn?.acknowledgedAt).toBeTruthy();
  });
});
