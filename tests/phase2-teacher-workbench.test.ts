import { afterEach, describe, expect, it } from "vitest";
import type {
  AIGradeSuggestion,
  AssignmentItem,
  ClassAttendanceResponse,
  GenerateAssignmentAIResponse,
  GenerateLessonPlanResponse,
  GradebookResponse,
  LessonPlanItem,
  SubmissionItem,
  TimetableSlot,
} from "../src/shared/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import { createTestD1Database, instrumentD1Database } from "./helpers/d1-sqlite";

interface AuthResponse {
  user: {
    id: string;
    role: "teacher" | "student" | "parent";
    email: string;
    displayName: string;
  };
  token: string;
}

describe("Phase 2: Teacher Super Workbench & School Operations (D1-backed)", () => {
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

  async function registerAndLogin(
    app: ReturnType<typeof createApp>,
    env: Env,
    payload: { email: string; password: string; displayName: string; role: "teacher" | "student" | "parent" },
  ): Promise<AuthResponse> {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as AuthResponse;
  }

  function authHeaders(token: string) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }

  it("enforces 401 when unauthenticated on all Phase 2 endpoints", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const requests: Array<[string, RequestInit | undefined]> = [
      ["/api/teacher/lesson-plans", undefined],
      ["/api/teacher/lesson-plans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/teacher/lesson-plans/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/teacher/lesson-plans/lp_demo_01", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/teacher/lesson-plans/lp_demo_01", { method: "DELETE" }],
      ["/api/teacher/assignments/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/classes/cls_mid_8a/assignments", undefined],
      ["/api/classes/cls_mid_8a/assignments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/assignments/asg_01", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/assignments/asg_01", { method: "DELETE" }],
      ["/api/assignments/asg_01/submissions", undefined],
      ["/api/assignments/asg_01/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/submissions/sub_01/ai-grade", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/submissions/sub_01/grade", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/classes/cls_mid_8a/gradebook", undefined],
      ["/api/classes/cls_mid_8a/students", undefined],
      ["/api/classes/cls_mid_8a/attendance", undefined],
      ["/api/classes/cls_mid_8a/attendance/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/classes/cls_mid_8a/timetable", undefined],
      ["/api/classes/cls_mid_8a/timetable", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/timetable/tt_demo_01", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/timetable/tt_demo_01", { method: "DELETE" }],
      ["/api/announcements", undefined],
      ["/api/announcements/ann_01/pin", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/announcements/ann_01", { method: "DELETE" }],
    ];

    for (const [url, init] of requests) {
      const res = await app.request(url, init, env);
      expect(res.status, `Expected 401 for ${init?.method ?? "GET"} ${url}`).toBe(401);
    }
  });

  it("supports AI Lesson Prep Studio generation, D1 CRUD, R2 attachment, and teacher ownership isolation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacherA = await registerAndLogin(app, env, {
      email: "teacher.a@school.edu",
      password: "Password123!",
      displayName: "Teacher A",
      role: "teacher",
    });
    const teacherB = await registerAndLogin(app, env, {
      email: "teacher.b@school.edu",
      password: "Password123!",
      displayName: "Teacher B",
      role: "teacher",
    });
    const student = await registerAndLogin(app, env, {
      email: "student.a@school.edu",
      password: "Password123!",
      displayName: "Student A",
      role: "student",
    });

    // Teacher A creates a class
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ className: "初二（1）班", gradeLevel: 8, subject: "数学" }),
      },
      env,
    );
    expect(clsRes.status).toBe(201);
    const { class: classA } = (await clsRes.json()) as { class: { id: string } };

    // Student blocked from lesson prep -> 403
    const studentGen = await app.request(
      "/api/teacher/lesson-plans/generate",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ stage: "middle", gradeLevel: 8, subject: "数学", topic: "勾股定理" }),
      },
      env,
    );
    expect(studentGen.status).toBe(403);

    // Teacher B blocked from generating for Teacher A's class -> 403
    const crossGen = await app.request(
      "/api/teacher/lesson-plans/generate",
      {
        method: "POST",
        headers: authHeaders(teacherB.token),
        body: JSON.stringify({
          classId: classA.id,
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: "勾股定理",
        }),
      },
      env,
    );
    expect(crossGen.status).toBe(403);

    // Teacher A generates structured lesson plan
    const genRes = await app.request(
      "/api/teacher/lesson-plans/generate",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          classId: classA.id,
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: "勾股定理",
          durationMinutes: 45,
          locale: "zh-CN",
          provider: "mock",
        }),
      },
      env,
    );
    expect(genRes.status).toBe(200);
    const genData = (await genRes.json()) as GenerateLessonPlanResponse;
    expect(genData.draft.objectives.length).toBeGreaterThanOrEqual(2);
    expect(genData.draft.teachingFlow.length).toBeGreaterThanOrEqual(3);
    expect(genData.draft.differentiatedExercises.length).toBeGreaterThanOrEqual(3);

    // Teacher A uploads R2 material and attaches to saved lesson plan
    const upRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          category: "lesson-materials",
          scopeId: classA.id,
          filename: "pythagorean-notes.md",
          contentType: "text/markdown",
          content: "# Pythagorean Theorem Notes",
        }),
      },
      env,
    );
    expect(upRes.status).toBe(201);
    const { object: uploaded } = (await upRes.json()) as { object: { key: string } };

    // Save lesson plan
    const saveRes = await app.request(
      "/api/teacher/lesson-plans",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          ...genData.draft,
          attachmentKeys: [uploaded.key],
          notes: "Bring right-triangle cutouts",
        }),
      },
      env,
    );
    expect(saveRes.status).toBe(201);
    const { lessonPlan } = (await saveRes.json()) as { lessonPlan: LessonPlanItem };
    expect(lessonPlan.attachmentKeys).toEqual([uploaded.key]);

    // List lesson plans for Teacher A
    const listRes = await app.request(
      `/api/teacher/lesson-plans?classId=${classA.id}`,
      { headers: authHeaders(teacherA.token) },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { lessonPlans: LessonPlanItem[] };
    expect(listData.lessonPlans.some((lp) => lp.id === lessonPlan.id)).toBe(true);

    // Teacher B cannot update or delete Teacher A's lesson plan -> 403
    const crossUpdate = await app.request(
      `/api/teacher/lesson-plans/${lessonPlan.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacherB.token),
        body: JSON.stringify({ topic: "Hijacked" }),
      },
      env,
    );
    expect(crossUpdate.status).toBe(403);

    const crossDelete = await app.request(
      `/api/teacher/lesson-plans/${lessonPlan.id}`,
      { method: "DELETE", headers: authHeaders(teacherB.token) },
      env,
    );
    expect(crossDelete.status).toBe(403);

    // Teacher A updates & deletes lesson plan
    const updRes = await app.request(
      `/api/teacher/lesson-plans/${lessonPlan.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ topic: "勾股定理与逆定理", durationMinutes: 50 }),
      },
      env,
    );
    expect(updRes.status).toBe(200);
    const updated = (await updRes.json()) as { lessonPlan: LessonPlanItem };
    expect(updated.lessonPlan.topic).toBe("勾股定理与逆定理");
    expect(updated.lessonPlan.durationMinutes).toBe(50);

    const delRes = await app.request(
      `/api/teacher/lesson-plans/${lessonPlan.id}`,
      { method: "DELETE", headers: authHeaders(teacherA.token) },
      env,
    );
    expect(delRes.status).toBe(200);
  });

  it("supports Assignments/Quizzes workflow, AI generation, student submission, one-click AI grading, and Gradebook aggregation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacherA = await registerAndLogin(app, env, {
      email: "math.teacher@school.edu",
      password: "Password123!",
      displayName: "Math Teacher",
      role: "teacher",
    });
    const teacherB = await registerAndLogin(app, env, {
      email: "other.teacher@school.edu",
      password: "Password123!",
      displayName: "Other Teacher",
      role: "teacher",
    });
    const student1 = await registerAndLogin(app, env, {
      email: "s1@school.edu",
      password: "Password123!",
      displayName: "Student One",
      role: "student",
    });
    const student2 = await registerAndLogin(app, env, {
      email: "s2@school.edu",
      password: "Password123!",
      displayName: "Student Two",
      role: "student",
    });
    const outsiderStudent = await registerAndLogin(app, env, {
      email: "outsider@school.edu",
      password: "Password123!",
      displayName: "Outsider",
      role: "student",
    });

    // Create class & enroll student1 and student2
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ className: "高一（2）班", gradeLevel: 10, subject: "物理" }),
      },
      env,
    );
    const { class: classA, inviteCode } = (await clsRes.json()) as {
      class: { id: string };
      inviteCode: { code: string };
    };

    for (const st of [student1, student2]) {
      const joinRes = await app.request(
        "/api/classes/join",
        {
          method: "POST",
          headers: authHeaders(st.token),
          body: JSON.stringify({ code: inviteCode.code }),
        },
        env,
      );
      expect(joinRes.status).toBe(200);
    }

    // AI generate quiz questions & rubric
    const aiAsgRes = await app.request(
      "/api/teacher/assignments/generate",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          subject: "物理",
          topic: "牛顿第二定律",
          gradeLevel: 10,
          assignmentType: "quiz",
          questionCount: 3,
          maxScore: 100,
          provider: "mock",
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(aiAsgRes.status).toBe(200);
    const aiAsg = (await aiAsgRes.json()) as GenerateAssignmentAIResponse;
    expect(aiAsg.questions.length).toBe(3);
    expect(aiAsg.rubric.length).toBeGreaterThanOrEqual(2);

    // Create draft assignment
    const createRes = await app.request(
      `/api/classes/${classA.id}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          titleZh: aiAsg.titleZh,
          titleEn: aiAsg.titleEn,
          descriptionZh: aiAsg.descriptionZh,
          descriptionEn: aiAsg.descriptionEn,
          assignmentType: "quiz",
          dueAt: "2027-01-15T12:00:00Z",
          maxScore: 100,
          status: "draft",
          questions: aiAsg.questions,
          rubric: aiAsg.rubric,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { assignment } = (await createRes.json()) as { assignment: AssignmentItem };
    expect(assignment.status).toBe("draft");

    // Draft assignment is hidden from enrolled student
    const studentDraftList = await app.request(
      `/api/classes/${classA.id}/assignments`,
      { headers: authHeaders(student1.token) },
      env,
    );
    expect(studentDraftList.status).toBe(200);
    const studentDraftData = (await studentDraftList.json()) as { assignments: AssignmentItem[] };
    expect(studentDraftData.assignments.length).toBe(0);

    // Student cannot submit to draft assignment -> 400
    const draftSubmit = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student1.token),
        body: JSON.stringify({ content: "F = ma" }),
      },
      env,
    );
    expect(draftSubmit.status).toBe(400);

    // Teacher B cannot publish Teacher A's assignment -> 403
    const crossPub = await app.request(
      `/api/assignments/${assignment.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacherB.token),
        body: JSON.stringify({ status: "published" }),
      },
      env,
    );
    expect(crossPub.status).toBe(403);

    // Teacher A publishes assignment
    const pubRes = await app.request(
      `/api/assignments/${assignment.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ status: "published" }),
      },
      env,
    );
    expect(pubRes.status).toBe(200);

    // Outsider student cannot view or submit -> 403
    const outsiderRead = await app.request(
      `/api/classes/${classA.id}/assignments`,
      { headers: authHeaders(outsiderStudent.token) },
      env,
    );
    expect(outsiderRead.status).toBe(403);

    const outsiderSub = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(outsiderStudent.token),
        body: JSON.stringify({ content: "Unauthorized" }),
      },
      env,
    );
    expect(outsiderSub.status).toBe(403);

    // Enrolled students submit
    const sub1Res = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student1.token),
        body: JSON.stringify({
          content: "根据牛顿第二定律 F = ma，当质量不变时，加速度与合外力成正比。已完整验算全部三道题。",
        }),
      },
      env,
    );
    expect(sub1Res.status).toBe(201);
    const { submission: sub1 } = (await sub1Res.json()) as { submission: SubmissionItem };

    const sub2Res = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student2.token),
        body: JSON.stringify({ content: "F=ma" }),
      },
      env,
    );
    expect(sub2Res.status).toBe(201);
    const { submission: sub2 } = (await sub2Res.json()) as { submission: SubmissionItem };

    // Teacher A inspects submissions
    const subsRes = await app.request(
      `/api/assignments/${assignment.id}/submissions`,
      { headers: authHeaders(teacherA.token) },
      env,
    );
    expect(subsRes.status).toBe(200);
    const subsData = (await subsRes.json()) as { submissions: SubmissionItem[] };
    expect(subsData.submissions.length).toBe(2);

    // One-click AI grading suggestion for sub1
    const aiGradeRes = await app.request(
      `/api/submissions/${sub1.id}/ai-grade`,
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ provider: "mock", locale: "zh-CN" }),
      },
      env,
    );
    expect(aiGradeRes.status).toBe(200);
    const { suggestion } = (await aiGradeRes.json()) as { suggestion: AIGradeSuggestion };
    expect(suggestion.suggestedScore).toBeGreaterThanOrEqual(0);
    expect(suggestion.suggestedScore).toBeLessThanOrEqual(100);
    expect(suggestion.strengths.length).toBeGreaterThan(0);
    expect(suggestion.feedback.length).toBeGreaterThan(0);

    // Teacher B blocked from grading -> 403
    const crossGrade = await app.request(
      `/api/submissions/${sub1.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacherB.token),
        body: JSON.stringify({ score: 95, feedback: "No" }),
      },
      env,
    );
    expect(crossGrade.status).toBe(403);

    // Teacher A confirms edited grades for sub1 (92) and sub2 (64 -> triggers weak point)
    const grade1 = await app.request(
      `/api/submissions/${sub1.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ score: 92, feedback: "推导规范，继续保持！" }),
      },
      env,
    );
    expect(grade1.status).toBe(200);

    const grade2 = await app.request(
      `/api/submissions/${sub2.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ score: 64, feedback: "需要补充受力分析与单位换算步骤。" }),
      },
      env,
    );
    expect(grade2.status).toBe(200);

    // Gradebook aggregation check
    const gbRes = await app.request(
      `/api/classes/${classA.id}/gradebook`,
      { headers: authHeaders(teacherA.token) },
      env,
    );
    expect(gbRes.status).toBe(200);
    const gb = (await gbRes.json()) as GradebookResponse;
    expect(gb.totalStudents).toBe(2);
    expect(gb.totalAssignments).toBe(1);
    expect(gb.classAveragePercent).toBe(78); // (92 + 64) / 2
    expect(gb.overallCompletionRate).toBe(100);
    expect(gb.weakPoints.length).toBe(1);
    expect(gb.weakPoints[0].belowThresholdCount).toBe(1);

    // Teacher B blocked from Gradebook -> 403
    const crossGb = await app.request(
      `/api/classes/${classA.id}/gradebook`,
      { headers: authHeaders(teacherB.token) },
      env,
    );
    expect(crossGb.status).toBe(403);
  });

  it("supports bulk attendance marking, weekly timetable CRUD with role isolation, and class announcement pin/delete", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacherA = await registerAndLogin(app, env, {
      email: "ops.teacher@school.edu",
      password: "Password123!",
      displayName: "Ops Teacher",
      role: "teacher",
    });
    const teacherB = await registerAndLogin(app, env, {
      email: "ops.teacher2@school.edu",
      password: "Password123!",
      displayName: "Ops Teacher 2",
      role: "teacher",
    });
    const student = await registerAndLogin(app, env, {
      email: "ops.student@school.edu",
      password: "Password123!",
      displayName: "Ops Student",
      role: "student",
    });
    const parent = await registerAndLogin(app, env, {
      email: "ops.parent@school.edu",
      password: "Password123!",
      displayName: "Ops Parent",
      role: "parent",
    });

    // Create class and enroll student
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ className: "小学六年级（1）班", gradeLevel: 6, subject: "语文" }),
      },
      env,
    );
    const { class: classA, inviteCode } = (await clsRes.json()) as {
      class: { id: string };
      inviteCode: { code: string };
    };

    await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ code: inviteCode.code }),
      },
      env,
    );

    // Unlinked parent cannot view timetable -> 403
    const unlinkedTt = await app.request(
      `/api/classes/${classA.id}/timetable`,
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(unlinkedTt.status).toBe(403);

    // Link parent to student
    const codeRes = await app.request(
      "/api/parent-links/codes",
      { method: "POST", headers: authHeaders(student.token), body: JSON.stringify({}) },
      env,
    );
    const { linkCode } = (await codeRes.json()) as { linkCode: { code: string } };
    await app.request(
      "/api/parent-links/redeem",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({ code: linkCode.code, relationship: "mother" }),
      },
      env,
    );

    // Bulk attendance upsert & re-upsert (idempotent on same date)
    const attRes = await app.request(
      `/api/classes/${classA.id}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          recordDate: "2026-12-23",
          records: [
            { studentUserId: student.user.id, status: "late", noteZh: "迟到 3 分钟" },
          ],
        }),
      },
      env,
    );
    expect(attRes.status).toBe(200);
    const attData = (await attRes.json()) as ClassAttendanceResponse;
    expect(attData.records.length).toBe(1);
    expect(attData.records[0].status).toBe("late");

    // Update same date to present
    const attRes2 = await app.request(
      `/api/classes/${classA.id}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          recordDate: "2026-12-23",
          records: [{ studentUserId: student.user.id, status: "present", noteZh: "已更正" }],
        }),
      },
      env,
    );
    expect(attRes2.status).toBe(200);
    const attData2 = (await attRes2.json()) as ClassAttendanceResponse;
    expect(attData2.records[0].status).toBe("present");

    // Teacher B blocked from attendance -> 403
    const crossAtt = await app.request(
      `/api/classes/${classA.id}/attendance`,
      { headers: authHeaders(teacherB.token) },
      env,
    );
    expect(crossAtt.status).toBe(403);

    // Timetable CRUD
    const ttCreate = await app.request(
      `/api/classes/${classA.id}/timetable`,
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          dayOfWeek: "Mon",
          periodLabel: "第1节",
          startTime: "08:00",
          endTime: "08:45",
          subject: "语文",
          room: "A-101",
          note: "古诗词背诵",
        }),
      },
      env,
    );
    expect(ttCreate.status).toBe(201);
    const { slot } = (await ttCreate.json()) as { slot: TimetableSlot };

    // Linked parent and enrolled student can now read timetable -> 200
    const parentTt = await app.request(
      `/api/classes/${classA.id}/timetable`,
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(parentTt.status).toBe(200);
    const parentTtData = (await parentTt.json()) as { slots: TimetableSlot[] };
    expect(parentTtData.slots.length).toBe(1);

    // Update & delete timetable slot
    const ttUpd = await app.request(
      `/api/timetable/${slot.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ room: "A-202" }),
      },
      env,
    );
    expect(ttUpd.status).toBe(200);
    expect(((await ttUpd.json()) as { slot: TimetableSlot }).slot.room).toBe("A-202");

    // Teacher B blocked from deleting slot -> 403
    const crossTtDel = await app.request(
      `/api/timetable/${slot.id}`,
      { method: "DELETE", headers: authHeaders(teacherB.token) },
      env,
    );
    expect(crossTtDel.status).toBe(403);

    const ttDel = await app.request(
      `/api/timetable/${slot.id}`,
      { method: "DELETE", headers: authHeaders(teacherA.token) },
      env,
    );
    expect(ttDel.status).toBe(200);

    // Class announcement create -> pin -> teacherB blocked -> delete
    const annRes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({
          classId: classA.id,
          titleZh: "期中家长会通知",
          bodyZh: "本周五下午 15:00 举行家长会。",
          audience: "parents",
          priority: "important",
        }),
      },
      env,
    );
    expect(annRes.status).toBe(201);
    const { announcement } = (await annRes.json()) as { announcement: { id: string } };

    const pinRes = await app.request(
      `/api/announcements/${announcement.id}/pin`,
      {
        method: "PATCH",
        headers: authHeaders(teacherA.token),
        body: JSON.stringify({ isPinned: true }),
      },
      env,
    );
    expect(pinRes.status).toBe(200);
    expect(((await pinRes.json()) as { isPinned: boolean }).isPinned).toBe(true);

    const crossDelAnn = await app.request(
      `/api/announcements/${announcement.id}`,
      { method: "DELETE", headers: authHeaders(teacherB.token) },
      env,
    );
    expect(crossDelAnn.status).toBe(403);

    const delAnn = await app.request(
      `/api/announcements/${announcement.id}`,
      { method: "DELETE", headers: authHeaders(teacherA.token) },
      env,
    );
    expect(delAnn.status).toBe(200);
  });

  it("handles gradebook SQLite JSON projection edge cases (null, [], valid, non-array, malformed) without fetching full blobs", async () => {
    const app = createApp();
    const { db: rawDb, close } = createTestD1Database();
    closers.push(close);
    const { db, metrics } = instrumentD1Database(rawDb);
    const env: Env = {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
    };

    const teacher = await registerAndLogin(app, env, {
      email: "gb.edge.teacher@school.edu",
      password: "Password123!",
      displayName: "GB Teacher",
      role: "teacher",
    });

    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          className: "初三（5）班",
          classNameEn: "Grade 9 Class 5",
          gradeLevel: 9,
          subject: "数学",
        }),
      },
      env,
    );
    const { class: cls } = (await clsRes.json()) as {
      class: { id: string; inviteCode: string };
    };

    const students: AuthResponse[] = [];
    for (let i = 1; i <= 4; i++) {
      const stu = await registerAndLogin(app, env, {
        email: `gb.edge.s${i}@school.edu`,
        password: "Password123!",
        displayName: `学生${i}`,
        role: "student",
      });
      await rawDb
        .prepare("INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES (?, ?, ?)")
        .bind(`enr_gb_edge_${i}`, cls.id, stu.user.id)
        .run();
      students.push(stu);
    }

    const asgRes = await app.request(
      `/api/classes/${cls.id}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "二次函数测验",
          titleEn: "Quadratic Quiz",
          assignmentType: "quiz",
          status: "published",
          dueAt: "2026-06-01T12:00:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    expect(asgRes.status).toBe(201);
    const { assignment } = (await asgRes.json()) as { assignment: AssignmentItem };

    const cases = [
      { score: 95, rubric: null, ai: null },
      { score: 65, rubric: "[]", ai: JSON.stringify({ knowledgeGaps: ["二次函数顶点"] }) },
      {
        score: 88,
        rubric: JSON.stringify([{ criterionId: "c1", score: 10 }]),
        ai: JSON.stringify({ knowledgeGaps: "not-an-array" }),
      },
      { score: 50, rubric: "{malformed", ai: "{malformed" },
    ];
    for (let i = 0; i < cases.length; i++) {
      await rawDb
        .prepare(
          `INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, rubric_scores_json, ai_feedback_json)
           VALUES (?, ?, ?, 'ans', 'graded', ?, ?, ?)`,
        )
        .bind(
          `sub_gb_edge_${i}`,
          assignment.id,
          students[i].user.id,
          cases[i].score,
          cases[i].rubric,
          cases[i].ai,
        )
        .run();
    }

    metrics.reset();
    const gbRes = await app.request(
      `/api/classes/${cls.id}/gradebook`,
      { headers: authHeaders(teacher.token) },
      env,
    );
    expect(gbRes.status).toBe(200);
    const gb = (await gbRes.json()) as GradebookResponse;

    const byStudent = new Map(gb.students.map((s) => [s.studentId, s.scores[assignment.id]]));
    expect(byStudent.get(students[0].user.id)?.hasRubricScores).toBe(false);
    expect(byStudent.get(students[1].user.id)?.hasRubricScores).toBe(false);
    expect(byStudent.get(students[2].user.id)?.hasRubricScores).toBe(true);
    expect(byStudent.get(students[3].user.id)?.hasRubricScores).toBe(false);
    expect(gb.weakPoints.some((w) => w.knowledgeGaps.includes("二次函数顶点"))).toBe(true);

    const subSql = metrics.executedSqls.find((s) => s.includes("FROM submissions"));
    expect(subSql).toBeTruthy();
    expect(subSql).toContain("json_valid");
    expect(subSql).toContain("has_rubric_scores");
    expect(subSql).toContain("ai_knowledge_gaps_json");
    // Ensure ensureTeacherOwnsClass was not executed redundantly inside listClassStudents
    const ownerChecks = metrics.executedSqls.filter((s) => s.includes("homeroom_teacher_id"));
    expect(ownerChecks.length).toBe(1);
  });

  it("uses chunked db.batch() for bulk attendance, batch student import, multi-class assignment creation, and clone", async () => {
    const app = createApp();
    const { db: rawDb, close } = createTestD1Database();
    closers.push(close);
    const { db, metrics } = instrumentD1Database(rawDb);
    const env: Env = {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
    };

    const teacher = await registerAndLogin(app, env, {
      email: "batch.teacher@school.edu",
      password: "Password123!",
      displayName: "Batch Teacher",
      role: "teacher",
    });

    const classIds: string[] = [];
    for (let c = 1; c <= 3; c++) {
      const clsRes = await app.request(
        "/api/classes",
        {
          method: "POST",
          headers: authHeaders(teacher.token),
          body: JSON.stringify({
            className: `批量测试${c}班`,
            classNameEn: `Batch Class ${c}`,
            gradeLevel: 8,
            subject: "数学",
          }),
        },
        env,
      );
      const { class: cls } = (await clsRes.json()) as { class: { id: string } };
      classIds.push(cls.id);
    }

    // Seed 55 student users directly in D1 for fast batch import & bulk attendance
    const emails: string[] = [];
    const studentIds: string[] = [];
    for (let i = 1; i <= 55; i++) {
      const uid = `usr_batch_s_${i}`;
      const email = `batch.stu.${i}@school.edu`;
      emails.push(email);
      studentIds.push(uid);
      await rawDb
        .prepare(
          `INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, 'student')`,
        )
        .bind(uid, email, `批量学生${i}`, `Batch Student ${i}`)
        .run();
      await rawDb
        .prepare("INSERT INTO role_profiles (id, user_id, role, class_id) VALUES (?, ?, 'student', NULL)")
        .bind(`prf_batch_s_${i}`, uid)
        .run();
    }

    // 1. batchImportClassStudents with 55 students + 1 unknown -> chunked db.batch()
    metrics.reset();
    const importRes = await app.request(
      `/api/classes/${classIds[0]}/students/import`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ emails: [...emails, "missing.stu@school.edu"] }),
      },
      env,
    );
    expect(importRes.status).toBe(200);
    const importData = (await importRes.json()) as {
      added: Array<{ studentId: string }>;
      notFound: string[];
    };
    expect(importData.added).toHaveLength(55);
    expect(importData.notFound).toEqual(["missing.stu@school.edu"]);
    // 55 students * 2 statements = 110 statements -> 3 chunks of <= 50
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(3);

    // Re-importing already enrolled students should skip db.batch()
    metrics.reset();
    const reImportRes = await app.request(
      `/api/classes/${classIds[0]}/students/import`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ emails: emails.slice(0, 5) }),
      },
      env,
    );
    expect(reImportRes.status).toBe(200);
    const reImportData = (await reImportRes.json()) as {
      added: Array<{ studentId: string }>;
      alreadyEnrolled: string[];
    };
    expect(reImportData.added).toHaveLength(0);
    expect(reImportData.alreadyEnrolled).toHaveLength(5);
    expect(metrics.batchCalls).toBe(0);

    // 2. bulkUpsertAttendance invalid entry pre-validation -> 400 with ZERO partial writes
    const badAttRes = await app.request(
      `/api/classes/${classIds[0]}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-04-20",
          records: [
            ...studentIds.slice(0, 10).map((id) => ({ studentUserId: id, status: "present" })),
            { studentUserId: studentIds[10], status: "invalid_status" },
          ],
        }),
      },
      env,
    );
    expect(badAttRes.status).toBe(400);
    const partialRows = await rawDb
      .prepare("SELECT COUNT(*) AS cnt FROM attendance_records WHERE class_id = ? AND record_date = '2026-04-20'")
      .bind(classIds[0])
      .first<{ cnt: number }>();
    expect(partialRows?.cnt).toBe(0);

    // Valid bulkUpsertAttendance for 40 students -> uses db.batch()
    metrics.reset();
    const okAttRes = await app.request(
      `/api/classes/${classIds[0]}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-04-21",
          records: studentIds.slice(0, 40).map((id) => ({ studentUserId: id, status: "present" })),
        }),
      },
      env,
    );
    expect(okAttRes.status).toBe(200);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);

    // 3. createAssignmentForClasses & cloneAssignment across 3 classes -> uses db.batch() + targeted lookup
    metrics.reset();
    const multiAsgRes = await app.request(
      `/api/classes/${classIds[0]}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "多班同步作业",
          titleEn: "Multi-class HW",
          assignmentType: "homework",
          status: "published",
          dueAt: "2026-06-15T12:00:00Z",
          maxScore: 100,
          targetClassIds: classIds,
        }),
      },
      env,
    );
    expect(multiAsgRes.status).toBe(201);
    const multiAsg = (await multiAsgRes.json()) as {
      assignment: AssignmentItem;
      createdAssignments: AssignmentItem[];
    };
    expect(multiAsg.createdAssignments).toHaveLength(3);
    expect(multiAsg.createdAssignments.map((a) => a.classId)).toEqual(classIds);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    expect(metrics.executedSqls.some((s) => s.includes("WHERE a.id IN"))).toBe(true);

    metrics.reset();
    const cloneRes = await app.request(
      `/api/assignments/${multiAsg.assignment.id}/clone`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetClassIds: [classIds[1], classIds[2]] }),
      },
      env,
    );
    expect(cloneRes.status).toBe(201);
    const cloned = (await cloneRes.json()) as { assignments: AssignmentItem[] };
    expect(cloned.assignments).toHaveLength(2);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    // Should fetch created assignments by exact IDs (`a.id IN (...)`), not full class scans
    expect(metrics.executedSqls.some((s) => s.includes("WHERE a.id IN"))).toBe(true);
  });
});
