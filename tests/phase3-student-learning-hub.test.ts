import { afterEach, describe, expect, it } from "vitest";
import type {
  MistakeNotebookItem,
  SendTutorMessageResponse,
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentPracticeSession,
  StudentProgressResponse,
  TutorSessionDetail,
  TutorSessionItem,
} from "../src/shared/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import type { AIProviderRegistry } from "../src/worker/ai/registry";
import { StudentLearningHubService } from "../src/worker/services/student-learning-hub";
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

describe("Phase 3: Student Super Learning Hub (D1-backed)", () => {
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

  async function createClassAndJoin(
    app: ReturnType<typeof createApp>,
    env: Env,
    teacherToken: string,
    studentToken: string,
    className: string,
    subject: string,
  ): Promise<{ classId: string; inviteCode: string }> {
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacherToken),
        body: JSON.stringify({ className, gradeLevel: 8, subject }),
      },
      env,
    );
    expect(clsRes.status).toBe(201);
    const { class: created } = (await clsRes.json()) as {
      class: { id: string; inviteCode: string };
    };

    const joinRes = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: authHeaders(studentToken),
        body: JSON.stringify({ code: created.inviteCode }),
      },
      env,
    );
    expect(joinRes.status).toBe(200);
    return { classId: created.id, inviteCode: created.inviteCode };
  }

  it("enforces 401 unauthenticated and 403 non-student role checks across all Phase 3 endpoints", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const endpoints: Array<[string, RequestInit | undefined]> = [
      ["/api/student/hub", undefined],
      ["/api/student/assignments", undefined],
      ["/api/student/mistakes", undefined],
      ["/api/student/mistakes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/mistakes/import-from-submission", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/mistakes/mst_demo_01", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/mistakes/mst_demo_01", { method: "DELETE" }],
      ["/api/student/mistakes/mst_demo_01/practice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/practice", undefined],
      ["/api/student/practice/prac_demo_01/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/tutor/sessions", undefined],
      ["/api/student/tutor/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/tutor/sessions/tut_demo_01", undefined],
      ["/api/student/tutor/sessions/tut_demo_01/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }],
      ["/api/student/progress", undefined],
    ];

    for (const [url, init] of endpoints) {
      const res = await app.request(url, init, env);
      expect(res.status, `Expected 401 for ${init?.method ?? "GET"} ${url}`).toBe(401);
    }

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.auth@school.edu",
      password: "Password123!",
      displayName: "Teacher Auth",
      role: "teacher",
    });
    const parent = await registerAndLogin(app, env, {
      email: "parent.p3.auth@school.edu",
      password: "Password123!",
      displayName: "Parent Auth",
      role: "parent",
    });

    for (const token of [teacher.token, parent.token]) {
      for (const [url, init] of endpoints) {
        const res = await app.request(
          url,
          {
            ...init,
            headers: {
              ...(init?.headers ?? {}),
              Authorization: `Bearer ${token}`,
            },
          },
          env,
        );
        expect(res.status, `Expected 403 for non-student on ${init?.method ?? "GET"} ${url}`).toBe(403);
      }
    }
  });

  it("isolates Student Learning Hub by enrollment, publication status, and announcement audience", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.hub@school.edu",
      password: "Password123!",
      displayName: "Teacher Hub",
      role: "teacher",
    });
    const studentA = await registerAndLogin(app, env, {
      email: "student.a.hub@school.edu",
      password: "Password123!",
      displayName: "Student A",
      role: "student",
    });
    const studentB = await registerAndLogin(app, env, {
      email: "student.b.hub@school.edu",
      password: "Password123!",
      displayName: "Student B",
      role: "student",
    });

    const classA = await createClassAndJoin(app, env, teacher.token, studentA.token, "初二（1）班", "数学");
    const classB = await createClassAndJoin(app, env, teacher.token, studentB.token, "初二（2）班", "物理");

    // Published assignment in classA (overdue) + Draft assignment in classA + Published assignment in classB
    const pubAsgRes = await app.request(
      `/api/classes/${classA.classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "二次根式随堂练习",
          titleEn: "Square Root Practice",
          assignmentType: "homework",
          status: "published",
          dueAt: "2020-01-01T12:00:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    expect(pubAsgRes.status).toBe(201);

    const draftAsgRes = await app.request(
      `/api/classes/${classA.classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "未发布草稿作业",
          titleEn: "Draft Homework",
          assignmentType: "homework",
          status: "draft",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    expect(draftAsgRes.status).toBe(201);

    const classBAsgRes = await app.request(
      `/api/classes/${classB.classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "二班物理测验",
          titleEn: "Class B Physics Quiz",
          assignmentType: "quiz",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    expect(classBAsgRes.status).toBe(201);

    // Published lesson plan in classA + Draft lesson plan in classA + Published lesson plan in classB
    const pubLpRes = await app.request(
      "/api/teacher/lesson-plans",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: classA.classId,
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: "一次函数课堂讲义",
          status: "published",
          attachmentKeys: ["lesson-materials/demo/func.pdf"],
        }),
      },
      env,
    );
    expect(pubLpRes.status).toBe(201);

    // Teacher-private unassigned lesson plan (classId: null) + Published lesson plan in classB
    await app.request(
      "/api/teacher/lesson-plans",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: "教师个人未分配教案",
        }),
      },
      env,
    );
    await app.request(
      "/api/teacher/lesson-plans",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: classB.classId,
          stage: "middle",
          gradeLevel: 8,
          subject: "物理",
          topic: "二班物理教案",
          status: "published",
        }),
      },
      env,
    );

    // Timetable in classA and classB
    const ttARes = await app.request(
      `/api/classes/${classA.classId}/timetable`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          dayOfWeek: "Mon",
          periodLabel: "第1节",
          startTime: "08:00",
          endTime: "08:45",
          subject: "数学",
          room: "301",
        }),
      },
      env,
    );
    expect(ttARes.status).toBe(201);

    await app.request(
      `/api/classes/${classB.classId}/timetable`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          dayOfWeek: "Tue",
          periodLabel: "第2节",
          startTime: "09:00",
          endTime: "09:45",
          subject: "物理",
          room: "302",
        }),
      },
      env,
    );

    // Announcements: students (classA), parents (classA), all (classB)
    const annARes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: classA.classId,
          titleZh: "给学生的通知",
          titleEn: "Notice for Students",
          bodyZh: "明天带几何尺",
          bodyEn: "Bring ruler tomorrow",
          audience: "students",
          pinned: true,
        }),
      },
      env,
    );
    expect(annARes.status).toBe(201);

    await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: classA.classId,
          titleZh: "仅家长的通知",
          titleEn: "Parents Only Notice",
          bodyZh: "周五家长会",
          bodyEn: "Friday parent meeting",
          audience: "parents",
        }),
      },
      env,
    );
    await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: classB.classId,
          titleZh: "二班全体通知",
          titleEn: "Class B Notice",
          bodyZh: "二班实验课",
          bodyEn: "Class B lab",
          audience: "all",
        }),
      },
      env,
    );

    const hubRes = await app.request("/api/student/hub", { headers: authHeaders(studentA.token) }, env);
    expect(hubRes.status).toBe(200);
    const hub = (await hubRes.json()) as StudentHubResponse;

    expect(hub.enrolledClasses.map((c) => c.id)).toEqual([classA.classId]);
    expect(hub.assignments).toHaveLength(1);
    expect(hub.assignments[0]?.titleZh).toBe("二次根式随堂练习");
    expect(hub.assignments[0]?.isOverdue).toBe(true);

    expect(hub.materials).toHaveLength(1);
    expect(hub.materials[0]?.topic).toBe("一次函数课堂讲义");
    expect(hub.materials[0]?.attachmentKeys).toEqual(["lesson-materials/demo/func.pdf"]);

    expect(hub.timetable).toHaveLength(1);
    expect(hub.timetable[0]?.subject).toBe("数学");

    const announcementTitles = hub.announcements.map((a) => a.titleZh);
    expect(announcementTitles).toContain("给学生的通知");
    expect(announcementTitles).not.toContain("仅家长的通知");
    expect(announcementTitles).not.toContain("二班全体通知");
  });

  it("supports homework & structured quiz submission, resubmission before grading, 409 lock after grading, and feedback inspection", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.sub@school.edu",
      password: "Password123!",
      displayName: "Teacher Sub",
      role: "teacher",
    });
    const student = await registerAndLogin(app, env, {
      email: "student.p3.sub@school.edu",
      password: "Password123!",
      displayName: "Student Sub",
      role: "student",
    });
    const outsider = await registerAndLogin(app, env, {
      email: "student.p3.outsider@school.edu",
      password: "Password123!",
      displayName: "Outsider",
      role: "student",
    });

    const { classId } = await createClassAndJoin(app, env, teacher.token, student.token, "初二（3）班", "数学");

    const asgRes = await app.request(
      `/api/classes/${classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "勾股定理小测",
          titleEn: "Pythagorean Quiz",
          assignmentType: "quiz",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
          questions: [
            { id: "q1", prompt: "直角边为3和4，斜边为多少？", type: "short-answer", referenceAnswer: "5", points: 50 },
            { id: "q2", prompt: "勾股定理适用于哪种三角形？", type: "multiple-choice", options: ["直角三角形", "锐角三角形"], referenceAnswer: "直角三角形", points: 50 },
          ],
        }),
      },
      env,
    );
    expect(asgRes.status).toBe(201);
    const { assignment } = (await asgRes.json()) as { assignment: { id: string } };

    // Outsider cannot submit -> 403
    const outsiderSub = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(outsider.token),
        body: JSON.stringify({ content: "试图提交" }),
      },
      env,
    );
    expect(outsiderSub.status).toBe(403);

    // Student submits initial attempt with structured quiz answers and attachment
    const sub1Res = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "第一次提交草稿",
          attachmentKey: "homework/student/draft.png",
          quizAnswers: [
            { questionId: "q1", answer: "6" },
            { questionId: "q2", answer: "直角三角形" },
          ],
        }),
      },
      env,
    );
    expect(sub1Res.status).toBe(201);
    const sub1 = (await sub1Res.json()) as { submission: { id: string } };

    // Student resubmits before grading -> succeeds and updates existing submission
    const sub2Res = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "订正后的最终答案",
          attachmentKey: "homework/student/final.png",
          quizAnswers: [
            { questionId: "q1", answer: "5" },
            { questionId: "q2", answer: "直角三角形" },
          ],
        }),
      },
      env,
    );
    expect(sub2Res.status).toBe(201);
    const sub2 = (await sub2Res.json()) as { submission: { id: string; content: string; attachmentKey: string } };
    expect(sub2.submission.id).toBe(sub1.submission.id);
    expect(sub2.submission.content).toBe("订正后的最终答案");
    expect(sub2.submission.attachmentKey).toBe("homework/student/final.png");

    // Teacher runs AI grading suggestion and confirms final grade
    const aiGradeRes = await app.request(
      `/api/submissions/${sub2.submission.id}/ai-grade`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ locale: "zh-CN" }),
      },
      env,
    );
    expect(aiGradeRes.status).toBe(200);

    const gradeRes = await app.request(
      `/api/submissions/${sub2.submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          score: 94,
          feedback: "计算准确，步骤规范！",
        }),
      },
      env,
    );
    expect(gradeRes.status).toBe(200);

    // Resubmission after grading is blocked with 409 ALREADY_GRADED
    const lockedRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "尝试篡改已批改作业" }),
      },
      env,
    );
    expect(lockedRes.status).toBe(409);
    const lockedErr = (await lockedRes.json()) as { error: { code: string } };
    expect(lockedErr.error.code).toBe("ALREADY_GRADED");

    // Student inspects graded score, teacher feedback, and AI feedback
    const listRes = await app.request("/api/student/assignments", { headers: authHeaders(student.token) }, env);
    expect(listRes.status).toBe(200);
    const { assignments } = (await listRes.json()) as { assignments: StudentAssignmentDetail[] };
    expect(assignments).toHaveLength(1);
    expect(assignments[0]?.submissionStatus).toBe("graded");
    expect(assignments[0]?.score).toBe(94);
    expect(assignments[0]?.feedback).toBe("计算准确，步骤规范！");
    expect(assignments[0]?.aiFeedback).toBeTruthy();
    expect(assignments[0]?.quizAnswers).toEqual([
      { questionId: "q1", answer: "5" },
      { questionId: "q2", answer: "直角三角形" },
    ]);
  });

  it("supports Mistake Notebook CRUD, one-click import from graded submission, AI targeted practice, and cross-student 403 isolation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.mst@school.edu",
      password: "Password123!",
      displayName: "Teacher Mistake",
      role: "teacher",
    });
    const studentA = await registerAndLogin(app, env, {
      email: "student.a.mst@school.edu",
      password: "Password123!",
      displayName: "Student A",
      role: "student",
    });
    const studentB = await registerAndLogin(app, env, {
      email: "student.b.mst@school.edu",
      password: "Password123!",
      displayName: "Student B",
      role: "student",
    });

    const { classId } = await createClassAndJoin(app, env, teacher.token, studentA.token, "初二（4）班", "数学");

    const asgRes = await app.request(
      `/api/classes/${classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "一元二次方程配方法",
          titleEn: "Completing the Square",
          assignmentType: "homework",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    const { assignment } = (await asgRes.json()) as { assignment: { id: string } };

    const subRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({ content: "x^2 + 4x = 5 => (x+2)^2 = 5" }),
      },
      env,
    );
    const { submission } = (await subRes.json()) as { submission: { id: string } };

    await app.request(
      `/api/submissions/${submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          score: 72,
          feedback: "配方时等号右边忘记同时加上 4。",
        }),
      },
      env,
    );

    // Student B cannot import Student A's submission -> 403
    const crossImport = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(studentB.token),
        body: JSON.stringify({ submissionId: submission.id }),
      },
      env,
    );
    expect(crossImport.status).toBe(403);

    // Student A imports graded submission into Mistake Notebook
    const importRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          submissionId: submission.id,
          knowledgePoint: "一元二次方程配方法",
          difficulty: "medium",
          errorReason: "等式两边未同步配平",
        }),
      },
      env,
    );
    expect(importRes.status).toBe(201);
    const { mistake: imported } = (await importRes.json()) as { mistake: MistakeNotebookItem };
    expect(imported.submissionId).toBe(submission.id);
    expect(imported.masteryStatus).toBe("unmastered");

    // Manual mistake creation
    const manualRes = await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          subject: "英语",
          knowledgePoint: "现在完成时",
          difficulty: "easy",
          questionText: "I ____ (live) here since 2020.",
          studentAnswer: "lived",
          correctAnswer: "have lived",
          errorReason: "忽略 since 时间状语",
        }),
      },
      env,
    );
    expect(manualRes.status).toBe(201);
    const { mistake: manual } = (await manualRes.json()) as { mistake: MistakeNotebookItem };

    // Cross-student 403 on update, practice, and delete
    const crossUpdate = await app.request(
      `/api/student/mistakes/${imported.id}`,
      {
        method: "PUT",
        headers: authHeaders(studentB.token),
        body: JSON.stringify({ masteryStatus: "mastered" }),
      },
      env,
    );
    expect(crossUpdate.status).toBe(403);

    const crossPractice = await app.request(
      `/api/student/mistakes/${imported.id}/practice`,
      {
        method: "POST",
        headers: authHeaders(studentB.token),
        body: JSON.stringify({ questionCount: 2 }),
      },
      env,
    );
    expect(crossPractice.status).toBe(403);

    const crossDelete = await app.request(
      `/api/student/mistakes/${imported.id}`,
      {
        method: "DELETE",
        headers: authHeaders(studentB.token),
      },
      env,
    );
    expect(crossDelete.status).toBe(403);

    // Generate AI "举一反三" targeted practice session for imported mistake
    const practiceRes = await app.request(
      `/api/student/mistakes/${imported.id}/practice`,
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({ questionCount: 2, locale: "zh-CN" }),
      },
      env,
    );
    expect(practiceRes.status).toBe(201);
    const { session } = (await practiceRes.json()) as { session: StudentPracticeSession };
    expect(session.questions.length).toBeGreaterThanOrEqual(1);
    expect(session.status).toBe("in_progress");

    // Submit all correct answers -> marks practice completed and upgrades mistake to mastered
    const submitPracticeRes = await app.request(
      `/api/student/practice/${session.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          answers: session.questions.map((q) => ({
            questionId: q.id,
            answer: q.referenceAnswer,
          })),
        }),
      },
      env,
    );
    expect(submitPracticeRes.status).toBe(200);
    const { session: completedPractice, updatedMistake } = (await submitPracticeRes.json()) as {
      session: StudentPracticeSession;
      updatedMistake: MistakeNotebookItem | null;
    };
    expect(completedPractice.status).toBe("completed");
    expect(completedPractice.score).toBe(completedPractice.maxScore);
    expect(updatedMistake?.masteryStatus).toBe("mastered");

    // Delete manual mistake
    const delRes = await app.request(
      `/api/student/mistakes/${manual.id}`,
      {
        method: "DELETE",
        headers: authHeaders(studentA.token),
      },
      env,
    );
    expect(delRes.status).toBe(200);

    // Filter mistakes by masteryStatus=mastered
    const listRes = await app.request(
      "/api/student/mistakes?masteryStatus=mastered",
      { headers: authHeaders(studentA.token) },
      env,
    );
    expect(listRes.status).toBe(200);
    const { mistakes } = (await listRes.json()) as { mistakes: MistakeNotebookItem[] };
    expect(mistakes.map((m) => m.id)).toEqual([imported.id]);
  });

  it("supports Socratic AI Tutor persistence, context linking, and cross-student 403 isolation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.tut@school.edu",
      password: "Password123!",
      displayName: "Teacher Tutor",
      role: "teacher",
    });
    const studentA = await registerAndLogin(app, env, {
      email: "student.a.tut@school.edu",
      password: "Password123!",
      displayName: "Student A",
      role: "student",
    });
    const studentB = await registerAndLogin(app, env, {
      email: "student.b.tut@school.edu",
      password: "Password123!",
      displayName: "Student B",
      role: "student",
    });

    const { classId } = await createClassAndJoin(app, env, teacher.token, studentA.token, "初二（5）班", "数学");

    const asgRes = await app.request(
      `/api/classes/${classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "全等三角形证明",
          titleEn: "Congruent Triangles Proof",
          assignmentType: "homework",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
        }),
      },
      env,
    );
    const { assignment } = (await asgRes.json()) as { assignment: { id: string } };

    // Student B cannot link session to Student A's unenrolled assignment -> 403
    const crossCreate = await app.request(
      "/api/student/tutor/sessions",
      {
        method: "POST",
        headers: authHeaders(studentB.token),
        body: JSON.stringify({
          subject: "数学",
          title: "越权关联作业",
          assignmentId: assignment.id,
        }),
      },
      env,
    );
    expect(crossCreate.status).toBe(403);

    // Student A creates a Socratic session linked to assignment
    const createRes = await app.request(
      "/api/student/tutor/sessions",
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          subject: "数学",
          title: "全等三角形思路辅导",
          assignmentId: assignment.id,
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { session: TutorSessionItem };
    expect(created.session.assignmentId).toBe(assignment.id);

    // Turn 1
    const msg1Res = await app.request(
      `/api/student/tutor/sessions/${created.session.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          content: "这道全等三角形证明题我不知道从哪条边入手",
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(msg1Res.status).toBe(201);
    const msg1 = (await msg1Res.json()) as SendTutorMessageResponse;
    expect(msg1.userMessage.role).toBe("user");
    expect(msg1.assistantMessage.role).toBe("assistant");
    expect(msg1.assistantMessage.content.length).toBeGreaterThan(10);

    // Turn 2 with requestHint
    const msg2Res = await app.request(
      `/api/student/tutor/sessions/${created.session.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          content: "已知 AB = DE 且角 B = 角 E，还需要什么条件？",
          requestHint: true,
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(msg2Res.status).toBe(201);
    const msg2 = (await msg2Res.json()) as SendTutorMessageResponse;
    expect(msg2.assistantMessage.hintLevel).toBeGreaterThanOrEqual(1);

    // Reload session and verify 4 persisted messages
    const detailRes = await app.request(
      `/api/student/tutor/sessions/${created.session.id}`,
      { headers: authHeaders(studentA.token) },
      env,
    );
    expect(detailRes.status).toBe(200);
    const reloaded = (await detailRes.json()) as TutorSessionDetail;
    expect(reloaded.messages).toHaveLength(4);

    // List sessions
    const listRes = await app.request("/api/student/tutor/sessions", { headers: authHeaders(studentA.token) }, env);
    expect(listRes.status).toBe(200);
    const { sessions } = (await listRes.json()) as { sessions: TutorSessionItem[] };
    expect(sessions.map((s) => s.id)).toContain(created.session.id);

    // Student B cannot read or send messages to Student A's tutor session -> 403
    const crossRead = await app.request(
      `/api/student/tutor/sessions/${created.session.id}`,
      { headers: authHeaders(studentB.token) },
      env,
    );
    expect(crossRead.status).toBe(403);

    const crossMsg = await app.request(
      `/api/student/tutor/sessions/${created.session.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(studentB.token),
        body: JSON.stringify({ content: "窃取对话" }),
      },
      env,
    );
    expect(crossMsg.status).toBe(403);
  });

  it("aggregates real D1-backed Learning Progress & Mastery Dashboard (scores, mistakes, and attendance)", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "teacher.p3.prog@school.edu",
      password: "Password123!",
      displayName: "Teacher Progress",
      role: "teacher",
    });
    const student = await registerAndLogin(app, env, {
      email: "student.p3.prog@school.edu",
      password: "Password123!",
      displayName: "Student Progress",
      role: "student",
    });

    const { classId } = await createClassAndJoin(app, env, teacher.token, student.token, "初二（6）班", "数学");

    // 2 published assignments: 1 graded (88/100), 1 pending
    const asg1Res = await app.request(
      `/api/classes/${classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "期中模拟卷一",
          titleEn: "Midterm Mock 1",
          assignmentType: "quiz",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
        }),
      },
      env,
    );
    const { assignment: asg1 } = (await asg1Res.json()) as { assignment: { id: string } };

    await app.request(
      `/api/classes/${classId}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "期中模拟卷二",
          titleEn: "Midterm Mock 2",
          assignmentType: "homework",
          status: "published",
          dueAt: "2026-12-31T23:59:00Z",
          maxScore: 100,
        }),
      },
      env,
    );

    const subRes = await app.request(
      `/api/assignments/${asg1.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "已完成" }),
      },
      env,
    );
    const { submission } = (await subRes.json()) as { submission: { id: string } };

    await app.request(
      `/api/submissions/${submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ score: 88, feedback: "良好" }),
      },
      env,
    );

    // 2 mistakes: 1 unmastered, 1 mastered
    await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          subject: "数学",
          knowledgePoint: "二次根式",
          questionText: "化简 sqrt(12)",
          masteryStatus: "mastered",
        }),
      },
      env,
    );
    await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          subject: "数学",
          knowledgePoint: "一次函数",
          questionText: "求直线与坐标轴交点",
          masteryStatus: "unmastered",
        }),
      },
      env,
    );

    // Attendance records: 2 present, 1 late
    for (const [recordDate, status] of [
      ["2026-04-01", "present"],
      ["2026-04-02", "present"],
      ["2026-04-03", "late"],
    ] as const) {
      const attRes = await app.request(
        `/api/classes/${classId}/attendance/bulk`,
        {
          method: "POST",
          headers: authHeaders(teacher.token),
          body: JSON.stringify({
            recordDate,
            records: [{ studentUserId: student.user.id, status }],
          }),
        },
        env,
      );
      expect(attRes.status).toBe(200);
    }

    const progRes = await app.request("/api/student/progress", { headers: authHeaders(student.token) }, env);
    expect(progRes.status).toBe(200);
    const progress = (await progRes.json()) as StudentProgressResponse;

    expect(progress.overview.totalAssignments).toBe(2);
    expect(progress.overview.completedAssignments).toBe(1);
    expect(progress.overview.gradedAssignments).toBe(1);
    expect(progress.overview.completionRate).toBe(50);
    expect(progress.overview.averageScorePercent).toBe(88);

    expect(progress.mistakesSummary.total).toBe(2);
    expect(progress.mistakesSummary.mastered).toBe(1);
    expect(progress.mistakesSummary.unmastered).toBe(1);

    expect(progress.attendance.total).toBe(3);
    expect(progress.attendance.present).toBe(2);
    expect(progress.attendance.late).toBe(1);
    expect(progress.attendance.attendanceRate).toBe(67);

    expect(progress.scoreTrend).toHaveLength(1);
    expect(progress.scoreTrend[0]?.percent).toBe(88);

    expect(progress.subjectMastery.length).toBeGreaterThanOrEqual(1);
    const mathEntry = progress.subjectMastery.find((item) => item.subject.includes("数学"));
    expect(mathEntry).toBeTruthy();
    expect(mathEntry?.averageScorePercent).toBe(88);
    expect(mathEntry?.masteryPercent).toBeGreaterThan(0);
  });

  it("batches getStudentHub without duplicate class_enrollments query and aggregates getStudentProgress in SQL over 500 mistakes", async () => {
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

    const student = await registerAndLogin(app, env, {
      email: "perf.student@school.edu",
      password: "Password123!",
      displayName: "Perf Student",
      role: "student",
    });

    await rawDb
      .prepare(
        "INSERT OR IGNORE INTO class_enrollments (id, class_id, student_user_id) VALUES ('enr_perf_1', 'cls_mid_8a', ?)",
      )
      .bind(student.user.id)
      .run();

    // 1. GET /api/student/hub batches D1 reads and queries class_enrollments only once
    metrics.reset();
    const hubRes = await app.request(
      "/api/student/hub",
      { headers: authHeaders(student.token) },
      env,
    );
    expect(hubRes.status).toBe(200);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    const enrollQueries = metrics.executedSqls.filter((s) => s.includes("FROM class_enrollments"));
    expect(enrollQueries.length).toBeLessThanOrEqual(1);

    // Direct call to listStudentAssignments with preloadedClassIds skips class_enrollments completely
    const hubSvc = new StudentLearningHubService(db);
    metrics.reset();
    await hubSvc.listStudentAssignments(
      {
        id: student.user.id,
        schoolId: "sch_triedu_01",
        email: student.user.email,
        displayName: student.user.displayName,
        displayNameEn: student.user.displayName,
        role: "student",
        preferredLocale: "zh-CN",
      },
      ["cls_mid_8a"],
    );
    expect(metrics.executedSqls.filter((s) => s.includes("class_enrollments"))).toHaveLength(0);

    // 2. Seed 500 mistakes across 12 subjects and verify getStudentProgress uses SQL aggregation without heavy JSON columns
    const subjects = [
      "数学",
      "物理",
      "化学",
      "英语",
      "语文",
      "生物",
      "历史",
      "地理",
      "政治",
      "信息",
      "音乐",
      "美术",
    ];
    for (let i = 0; i < 500; i++) {
      const subj = subjects[i % subjects.length];
      const status = i % 5 === 0 ? "mastered" : i % 3 === 0 ? "reviewing" : "unmastered";
      await rawDb
        .prepare(
          `INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, ?, ?)`,
        )
        .bind(`mst_perf_${i}`, student.user.id, subj, `KP-${i % 10}`, `Q-${i}`, status)
        .run();
    }

    metrics.reset();
    const progRes = await app.request(
      "/api/student/progress",
      { headers: authHeaders(student.token) },
      env,
    );
    expect(progRes.status).toBe(200);
    const prog = (await progRes.json()) as StudentProgressResponse;
    expect(prog.mistakesSummary.total).toBe(500);
    expect(prog.mistakesSummary.mastered).toBe(100);
    expect(prog.subjectMastery.length).toBe(12);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    expect(metrics.executedSqls.some((s) => s.includes("questions_json"))).toBe(false);
    expect(metrics.executedSqls.some((s) => s.includes("ai_feedback_json"))).toBe(false);
  });

  it("grades practice subjective questions with a bounded concurrency pool (max 4) and per-question fallback", async () => {
    const { db, close } = createTestD1Database();
    closers.push(close);
    const hubSvc = new StudentLearningHubService(db);

    const studentUser = {
      id: "usr_student_01",
      schoolId: "sch_triedu_01",
      email: "zhang.yuhan@trieduos.edu",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      role: "student" as const,
      preferredLocale: "zh-CN" as const,
    };

    const questions = [
      {
        id: "q_mc_1",
        type: "multiple-choice",
        prompt: "2 + 2 = ?",
        options: ["A. 3", "B. 4", "C. 5", "D. 6"],
        referenceAnswer: "B",
        points: 10,
        explanation: "2+2=4",
        knowledgePoint: "算术",
      },
      {
        id: "q_mc_2",
        type: "multiple-choice",
        prompt: "3 * 3 = ?",
        options: ["A. 6", "B. 9", "C. 12", "D. 15"],
        referenceAnswer: "B",
        points: 10,
        explanation: "3*3=9",
        knowledgePoint: "算术",
      },
      ...Array.from({ length: 6 }, (_, idx) => ({
        id: `q_sub_${idx + 1}`,
        type: "short_answer",
        prompt: `简答题 ${idx + 1}`,
        referenceAnswer: `牛顿第二定律 受力分析 加速度 关键点${idx + 1}`,
        points: 10,
        explanation: "解析",
        knowledgePoint: "力学",
      })),
    ];

    const sessionId = "prac_conc_test_01";
    await db
      .prepare(
        `INSERT INTO student_practice_sessions
           (id, school_id, student_user_id, title, subject, knowledge_point, questions_json, answers_json, status)
         VALUES (?, 'sch_triedu_01', ?, '并发批改测试', '物理', '力学', ?, '[]', 'in_progress')`,
      )
      .bind(sessionId, studentUser.id, JSON.stringify(questions))
      .run();

    let inFlight = 0;
    let maxInFlight = 0;
    let callCount = 0;
    const mockRegistry = {
      async chat(req: { messages: Array<{ content: string }> }) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const myCall = ++callCount;
        await new Promise((resolve) => setTimeout(resolve, 60));
        inFlight -= 1;

        // Simulate failure on the 3rd subjective question to verify per-question fallback
        if (req.messages.some((m) => m.content.includes("简答题 3"))) {
          throw new Error("Simulated LLM timeout");
        }
        return {
          reply: JSON.stringify({
            isCorrect: true,
            scorePercent: 90,
            feedback: `AI 批改完成 #${myCall}`,
          }),
        };
      },
    } as unknown as AIProviderRegistry;

    const answers = [
      { questionId: "q_mc_1", answer: "B" },
      { questionId: "q_mc_2", answer: "A" },
      ...Array.from({ length: 6 }, (_, idx) => ({
        questionId: `q_sub_${idx + 1}`,
        answer: `我认为牛顿第二定律和受力分析可以推导加速度以及关键点${idx + 1}`,
      })),
    ];

    const started = Date.now();
    const { session: completed } = await hubSvc.submitPracticeSession(
      studentUser,
      sessionId,
      answers,
      {
        registry: mockRegistry,
        locale: "zh-CN",
      },
    );
    const elapsedMs = Date.now() - started;

    expect(completed.status).toBe("completed");
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    // 6 calls at 60ms each: serial >= 360ms, pool(4) takes ~120ms
    expect(elapsedMs).toBeLessThan(340);
    // Deterministic ordering matches questions array
    expect(completed.answers.map((a) => a.questionId)).toEqual(questions.map((q) => q.id));
    expect(completed.answers[0]?.isCorrect).toBe(true);
    expect(completed.answers[1]?.isCorrect).toBe(false);
    // Question #3 (index 4) fell back to key-point grading and still succeeded
    expect(completed.answers[4]?.questionId).toBe("q_sub_3");
    expect(completed.answers[4]?.isCorrect).toBe(true);
    expect(completed.answers[4]?.feedback).toBeTruthy();
  });
});
