import { afterEach, describe, expect, it } from "vitest";
import type {
  AssignmentItem,
  ClassTextbookBindingItem,
  CurriculumRegionItem,
  GenerateLessonPlanResponse,
  LessonPlanItem,
  MistakeNotebookItem,
  StudentPracticeSession,
  TextbookDetailResponse,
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

describe("Phase 5: Built-in K12 Textbook Catalog & Regional Curriculum Adaptation", () => {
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

  async function registerAndLogin(
    app: ReturnType<typeof createApp>,
    env: Env,
    payload: {
      email: string;
      password: string;
      displayName: string;
      role: "teacher" | "student" | "parent";
    },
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

  function authHeader(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
  }

  it("requires authentication (401) for textbook catalog and binding endpoints", async () => {
    const env = makeTestEnv();
    const app = createApp();

    const r1 = await app.request("/api/textbooks/regions", {}, env);
    expect(r1.status).toBe(401);

    const r2 = await app.request("/api/textbooks", {}, env);
    expect(r2.status).toBe(401);

    const r3 = await app.request("/api/textbooks/tb_bj_mid_8_math_1", {}, env);
    expect(r3.status).toBe(401);

    const r4 = await app.request("/api/textbooks/bindings", {}, env);
    expect(r4.status).toBe(401);
  });

  it("lists all 4 priority regions (Beijing 6-3, Shanghai 5-4, Jiangsu 6-3, Shandong 5-4 & 6-3) and supports multi-dimensional filtering", async () => {
    const env = makeTestEnv();
    const app = createApp();
    const teacher = await loginDemo(app, env, "teacher");

    const regionsRes = await app.request(
      "/api/textbooks/regions",
      { headers: authHeader(teacher.token) },
      env,
    );
    expect(regionsRes.status).toBe(200);
    const regionsData = (await regionsRes.json()) as { regions: CurriculumRegionItem[] };
    expect(regionsData.regions.length).toBe(4);
    const regionCodes = regionsData.regions.map((r) => r.code);
    expect(regionCodes).toEqual(expect.arrayContaining(["beijing", "shanghai", "jiangsu", "shandong"]));
    for (const region of regionsData.regions) {
      expect(region.textbookCount).toBeGreaterThanOrEqual(8);
    }

    // Shanghai 5-4 filter
    const shanghaiRes = await app.request(
      "/api/textbooks?region=shanghai&school_system=5-4&stage=middle",
      { headers: authHeader(teacher.token) },
      env,
    );
    expect(shanghaiRes.status).toBe(200);
    const shanghaiData = (await shanghaiRes.json()) as { textbooks: TextbookSummary[] };
    expect(shanghaiData.textbooks.length).toBeGreaterThan(0);
    expect(shanghaiData.textbooks.every((tb) => tb.regionCode === "shanghai")).toBe(true);
    expect(shanghaiData.textbooks.every((tb) => tb.schoolSystem === "5-4")).toBe(true);

    // Shandong coexisting 5-4 and 6-3
    const sd54Res = await app.request(
      "/api/textbooks?region=shandong&school_system=5-4",
      { headers: authHeader(teacher.token) },
      env,
    );
    const sd63Res = await app.request(
      "/api/textbooks?region=shandong&school_system=6-3",
      { headers: authHeader(teacher.token) },
      env,
    );
    const sd54 = (await sd54Res.json()) as { textbooks: TextbookSummary[] };
    const sd63 = (await sd63Res.json()) as { textbooks: TextbookSummary[] };
    expect(sd54.textbooks.length).toBeGreaterThan(0);
    expect(sd63.textbooks.length).toBeGreaterThan(0);

    // Keyword search for Jiangsu SuKe edition
    const jsSearchRes = await app.request(
      "/api/textbooks?region=jiangsu&q=%E8%8B%8F%E7%A7%91",
      { headers: authHeader(teacher.token) },
      env,
    );
    const jsSearchData = (await jsSearchRes.json()) as { textbooks: TextbookSummary[] };
    expect(jsSearchData.textbooks.length).toBeGreaterThan(0);
    expect(jsSearchData.textbooks.every((tb) => tb.regionCode === "jiangsu")).toBe(true);
  });

  it("returns nested unit -> section chapter tree with learning objectives & key points, and 404 for unknown textbook", async () => {
    const env = makeTestEnv();
    const app = createApp();
    const student = await loginDemo(app, env, "student");

    const detailRes = await app.request(
      "/api/textbooks/tb_bj_mid_8_math_1",
      { headers: authHeader(student.token) },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as TextbookDetailResponse;
    expect(detail.textbook.id).toBe("tb_bj_mid_8_math_1");
    expect(detail.textbook.regionCode).toBe("beijing");
    expect(detail.chapters.length).toBeGreaterThan(0);
    const firstUnit = detail.chapters[0];
    expect(firstUnit.nodeType).toBe("unit");
    expect(firstUnit.children.length).toBeGreaterThan(0);
    expect(firstUnit.children[0].keyPoints.length).toBeGreaterThan(0);

    const notFoundRes = await app.request(
      "/api/textbooks/tb_non_existent_999",
      { headers: authHeader(student.token) },
      env,
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("enforces strict role & ownership isolation on class textbook bindings (GET/POST/DELETE)", async () => {
    const env = makeTestEnv();
    const app = createApp();

    const demoTeacher = await loginDemo(app, env, "teacher");
    const demoStudent = await loginDemo(app, env, "student");
    const demoParent = await loginDemo(app, env, "parent");

    // Seeded demo bindings are visible to demo teacher, demo student, and demo parent
    const teacherBindingsRes = await app.request(
      "/api/textbooks/bindings?classId=cls_mid_8a",
      { headers: authHeader(demoTeacher.token) },
      env,
    );
    expect(teacherBindingsRes.status).toBe(200);
    const teacherBindings = (await teacherBindingsRes.json()) as {
      bindings: ClassTextbookBindingItem[];
    };
    expect(teacherBindings.bindings.length).toBeGreaterThanOrEqual(2);

    const studentBindingsRes = await app.request(
      "/api/textbooks/bindings",
      { headers: authHeader(demoStudent.token) },
      env,
    );
    expect(studentBindingsRes.status).toBe(200);
    const studentBindings = (await studentBindingsRes.json()) as {
      bindings: ClassTextbookBindingItem[];
    };
    expect(studentBindings.bindings.some((b) => b.textbookId === "tb_bj_mid_8_math_1")).toBe(true);

    const parentBindingsRes = await app.request(
      `/api/textbooks/bindings?studentId=${encodeURIComponent(demoStudent.user.id)}`,
      { headers: authHeader(demoParent.token) },
      env,
    );
    expect(parentBindingsRes.status).toBe(200);
    const parentBindings = (await parentBindingsRes.json()) as {
      bindings: ClassTextbookBindingItem[];
    };
    expect(parentBindings.bindings.some((b) => b.textbookId === "tb_bj_mid_8_math_1")).toBe(true);

    // Student & Parent CANNOT POST or DELETE bindings (403)
    const studentPostRes = await app.request(
      "/api/textbooks/bindings",
      {
        method: "POST",
        headers: { ...authHeader(demoStudent.token), "Content-Type": "application/json" },
        body: JSON.stringify({ classId: "cls_mid_8a", textbookId: "tb_sh_mid_8_math_1" }),
      },
      env,
    );
    expect(studentPostRes.status).toBe(403);

    const parentDeleteRes = await app.request(
      `/api/textbooks/bindings/${teacherBindings.bindings[0].id}`,
      { method: "DELETE", headers: authHeader(demoParent.token) },
      env,
    );
    expect(parentDeleteRes.status).toBe(403);

    // Another teacher CANNOT bind to demoTeacher's class (403)
    const otherTeacher = await registerAndLogin(app, env, {
      email: "other-teacher-p5@example.com",
      password: "Password123!",
      displayName: "Other Teacher",
      role: "teacher",
    });
    const crossTeacherBindRes = await app.request(
      "/api/textbooks/bindings",
      {
        method: "POST",
        headers: { ...authHeader(otherTeacher.token), "Content-Type": "application/json" },
        body: JSON.stringify({ classId: "cls_mid_8a", textbookId: "tb_js_mid_8_math_1" }),
      },
      env,
    );
    expect(crossTeacherBindRes.status).toBe(403);

    // Unlinked parent CANNOT query demoStudent's bindings (403)
    const otherParent = await registerAndLogin(app, env, {
      email: "other-parent-p5@example.com",
      password: "Password123!",
      displayName: "Other Parent",
      role: "parent",
    });
    const crossParentRes = await app.request(
      `/api/textbooks/bindings?studentId=${encodeURIComponent(demoStudent.user.id)}`,
      { headers: authHeader(otherParent.token) },
      env,
    );
    expect(crossParentRes.status).toBe(403);

    // Unenrolled student CANNOT query cls_mid_8a bindings (403)
    const otherStudent = await registerAndLogin(app, env, {
      email: "other-student-p5@example.com",
      password: "Password123!",
      displayName: "Other Student",
      role: "student",
    });
    const crossStudentRes = await app.request(
      "/api/textbooks/bindings?classId=cls_mid_8a",
      { headers: authHeader(otherStudent.token) },
      env,
    );
    expect(crossStudentRes.status).toBe(403);

    // Demo teacher CAN bind a new textbook to their own class and then delete it
    const bindRes = await app.request(
      "/api/textbooks/bindings",
      {
        method: "POST",
        headers: { ...authHeader(demoTeacher.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          classId: "cls_mid_8a",
          textbookId: "tb_bj_mid_8_en_1",
          subjectCode: "english",
          note: "2025 秋季同步教材",
        }),
      },
      env,
    );
    expect(bindRes.status).toBe(201);
    const bound = (await bindRes.json()) as { binding: ClassTextbookBindingItem };
    expect(bound.binding.textbookId).toBe("tb_bj_mid_8_en_1");

    const delRes = await app.request(
      `/api/textbooks/bindings/${bound.binding.id}`,
      { method: "DELETE", headers: authHeader(demoTeacher.token) },
      env,
    );
    expect(delRes.status).toBe(200);
  });

  it("passes textbook & chapter context end-to-end across Lesson Prep, Assignments, Socratic AI Tutor, and Mistake Notebook", async () => {
    const env = makeTestEnv();
    const app = createApp();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Fetch a real chapter ID from tb_bj_mid_8_math_1
    const detailRes = await app.request(
      "/api/textbooks/tb_bj_mid_8_math_1",
      { headers: authHeader(teacher.token) },
      env,
    );
    const detail = (await detailRes.json()) as TextbookDetailResponse;
    const targetChapter = detail.chapters[0].children[0];
    expect(targetChapter).toBeDefined();

    // 1. Lesson Plan AI Generate + Create with textbookId & chapterId
    const lpAiRes = await app.request(
      "/api/teacher/lesson-plans/generate",
      {
        method: "POST",
        headers: { ...authHeader(teacher.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          classId: "cls_mid_8a",
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: targetChapter.titleZh,
          textbookId: detail.textbook.id,
          chapterId: targetChapter.id,
        }),
      },
      env,
    );
    expect(lpAiRes.status).toBe(200);
    const lpAi = (await lpAiRes.json()) as GenerateLessonPlanResponse;
    expect(lpAi.draft.objectives.length).toBeGreaterThan(0);

    const lpCreateRes = await app.request(
      "/api/teacher/lesson-plans",
      {
        method: "POST",
        headers: { ...authHeader(teacher.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          classId: "cls_mid_8a",
          stage: "middle",
          gradeLevel: 8,
          subject: "数学",
          topic: targetChapter.titleZh,
          textbookId: detail.textbook.id,
          chapterId: targetChapter.id,
          objectives: lpAi.draft.objectives,
          keyPoints: lpAi.draft.keyPoints,
          difficultPoints: lpAi.draft.difficultPoints,
          teachingFlow: lpAi.draft.teachingFlow,
          differentiatedExercises: lpAi.draft.differentiatedExercises,
        }),
      },
      env,
    );
    expect(lpCreateRes.status).toBe(201);
    const lpCreated = (await lpCreateRes.json()) as { lessonPlan: LessonPlanItem };
    expect(lpCreated.lessonPlan.textbookId).toBe(detail.textbook.id);
    expect(lpCreated.lessonPlan.chapterId).toBe(targetChapter.id);
    expect(lpCreated.lessonPlan.textbookTitle).toContain("数学");

    // 2. Assignment Create with textbookId, chapterId, knowledgePoints
    const asgCreateRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: { ...authHeader(teacher.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          titleZh: "章节同步练习",
          titleEn: "Chapter Sync Practice",
          descriptionZh: "对齐人教版教材章节知识点",
          assignmentType: "homework",
          dueAt: "2026-12-30T12:00:00Z",
          maxScore: 100,
          status: "published",
          textbookId: detail.textbook.id,
          chapterId: targetChapter.id,
          knowledgePoints: targetChapter.keyPoints,
        }),
      },
      env,
    );
    expect(asgCreateRes.status).toBe(201);
    const asgCreated = (await asgCreateRes.json()) as { assignment: AssignmentItem };
    expect(asgCreated.assignment.textbookId).toBe(detail.textbook.id);
    expect(asgCreated.assignment.chapterId).toBe(targetChapter.id);
    expect(asgCreated.assignment.knowledgePoints).toEqual(targetChapter.keyPoints);

    // 3. Student Socratic AI Tutor Session with textbookId & chapterId
    const tutorCreateRes = await app.request(
      "/api/student/tutor/sessions",
      {
        method: "POST",
        headers: { ...authHeader(student.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: "数学",
          textbookId: detail.textbook.id,
          chapterId: targetChapter.id,
          knowledgePoint: targetChapter.keyPoints[0],
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(tutorCreateRes.status).toBe(201);
    const tutorSession = (await tutorCreateRes.json()) as TutorSessionDetail;
    expect(tutorSession.session.textbookId).toBe(detail.textbook.id);
    expect(tutorSession.session.chapterId).toBe(targetChapter.id);
    expect(tutorSession.session.textbookTitle).toContain("数学");

    const tutorMsgRes = await app.request(
      `/api/student/tutor/sessions/${tutorSession.session.id}/messages`,
      {
        method: "POST",
        headers: { ...authHeader(student.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          content: "这道题我不太明白怎么开始",
        }),
      },
      env,
    );
    expect(tutorMsgRes.status).toBe(201);

    // 4. Student Mistake Notebook + Targeted Practice with textbookId & chapterId
    const mistakeRes = await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: { ...authHeader(student.token), "Content-Type": "application/json" },
        body: JSON.stringify({
          textbookId: detail.textbook.id,
          chapterId: targetChapter.id,
          subject: "数学",
          knowledgePoint: targetChapter.keyPoints[0],
          questionText: "判断两个三角形是否全等",
          studentAnswer: "SSA",
          correctAnswer: "SAS / ASA / AAS / SSS / HL",
          errorReason: "混淆了边边角不能直接判定全等",
        }),
      },
      env,
    );
    expect(mistakeRes.status).toBe(201);
    const mistakeCreated = (await mistakeRes.json()) as { mistake: MistakeNotebookItem };
    expect(mistakeCreated.mistake.textbookId).toBe(detail.textbook.id);
    expect(mistakeCreated.mistake.chapterId).toBe(targetChapter.id);
    expect(mistakeCreated.mistake.textbookTitle).toContain("数学");

    const practiceRes = await app.request(
      `/api/student/mistakes/${mistakeCreated.mistake.id}/practice`,
      {
        method: "POST",
        headers: { ...authHeader(student.token), "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "mock", locale: "zh-CN", questionCount: 2 }),
      },
      env,
    );
    expect(practiceRes.status).toBe(201);
    const practiceData = (await practiceRes.json()) as { session: StudentPracticeSession };
    expect(practiceData.session.questions.length).toBe(2);
  });
});
