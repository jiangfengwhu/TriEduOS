import { afterEach, describe, expect, it } from "vitest";
import { preprocessMathMarkdown } from "../src/client/components/ui/RichContentRenderer";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type {
  ImportMistakeResponse,
  MistakeNotebookItem,
  StudentAssignmentDetail,
  StudentPracticeSession,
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

describe("Loop Batch 3: Student Workspace Upgrade, Safe Math/Markdown, Mistake Deduplication & Practice Grading", () => {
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

  function authHeaders(token: string) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }

  it("preprocessMathMarkdown preserves inline/block LaTeX while protecting currency amounts and code blocks", () => {
    const mathInput = "解方程 $x^2 + 2x - 3 = 0$，求根公式为 $$x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$$";
    const mathOut = preprocessMathMarkdown(mathInput);
    expect(mathOut).toContain("$x^2 + 2x - 3 = 0$");
    expect(mathOut).toContain("$$x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$$");

    const currencyInput = "原价 $50，打折后现价 $35，节省了 $15.50。";
    const currencyOut = preprocessMathMarkdown(currencyInput);
    expect(currencyOut).toContain("\\$50");
    expect(currencyOut).toContain("\\$35");
    expect(currencyOut).toContain("\\$15.50");

    const codeInput = "价格 `$50` 在代码里不该被转义：\n```\nconst price = '$50';\n```\n外部 $80 应转义。";
    const codeOut = preprocessMathMarkdown(codeInput);
    expect(codeOut).toContain("`$50`");
    expect(codeOut).toContain("const price = '$50';");
    expect(codeOut).toContain("\\$80");
  });

  it("keeps student-facing i18n copy free of internal infrastructure jargon (R2, D1, Workers)", () => {
    const forbidden = /\b(R2|D1|Workers)\b/;
    for (const [key, value] of Object.entries(zhCN.student)) {
      expect(value, `zhCN.student.${key} leaked infra jargon`).not.toMatch(forbidden);
    }
    for (const [key, value] of Object.entries(en.student)) {
      expect(value, `en.student.${key} leaked infra jargon`).not.toMatch(forbidden);
    }
  });

  it("deduplicates mistake imports and splits structured multi-question submissions cleanly", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "b3_teacher@test.edu",
      password: "Password123!",
      displayName: "张老师",
      role: "teacher",
    });
    const student = await registerAndLogin(app, env, {
      email: "b3_student@test.edu",
      password: "Password123!",
      displayName: "李同学",
      role: "student",
    });

    // Create class & enroll student
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ className: "初二(3)班", gradeLevel: 8, subject: "数学" }),
      },
      env,
    );
    expect(clsRes.status).toBe(201);
    const { class: createdClass } = (await clsRes.json()) as {
      class: { id: string; inviteCode: string };
    };

    const joinRes = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ code: createdClass.inviteCode }),
      },
      env,
    );
    expect(joinRes.status).toBe(200);

    // Teacher creates a structured 2-question assignment
    const asgRes = await app.request(
      `/api/classes/${createdClass.id}/assignments`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "一元二次方程小测",
          descriptionZh: "完成下列两道题",
          assignmentType: "quiz",
          maxScore: 100,
          dueAt: "2026-12-31T23:59:59Z",
          status: "published",
          questions: [
            { id: "q1", prompt: "解方程 $x^2 - 4 = 0$", type: "short_answer", points: 50, answerKey: "x = 2 或 x = -2" },
            { id: "q2", prompt: "求判别式 $\\Delta = b^2 - 4ac$ 当 $a=1,b=2,c=1$", type: "short_answer", points: 50, answerKey: "0" },
          ],
        }),
      },
      env,
    );
    expect(asgRes.status).toBe(201);
    const { assignment } = (await asgRes.json()) as { assignment: { id: string } };

    // Student submits answers
    const subRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "已完成两题",
          quizAnswers: [
            { questionId: "q1", answer: "x = 2" },
            { questionId: "q2", answer: "4" },
          ],
        }),
      },
      env,
    );
    expect(subRes.status).toBe(201);
    const { submission } = (await subRes.json()) as { submission: { id: string } };

    // Teacher grades submission
    const gradeRes = await app.request(
      `/api/submissions/${submission.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ score: 50, feedback: "第一题漏掉负根，第二题计算有误" }),
      },
      env,
    );
    expect(gradeRes.status).toBe(200);

    // 1. Import single question q1 first
    const singleRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ submissionId: submission.id, questionId: "q1" }),
      },
      env,
    );
    expect(singleRes.status).toBe(201);
    const singleData = (await singleRes.json()) as ImportMistakeResponse;
    expect(singleData.alreadyImported).toBe(false);
    expect(singleData.createdCount).toBe(1);
    expect(singleData.mistake.questionText).toContain("x^2 - 4 = 0");

    // 2. Re-importing q1 returns 200 with alreadyImported: true (no duplicate created)
    const dupSingleRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ submissionId: submission.id, questionId: "q1" }),
      },
      env,
    );
    expect(dupSingleRes.status).toBe(200);
    const dupSingleData = (await dupSingleRes.json()) as ImportMistakeResponse;
    expect(dupSingleData.alreadyImported).toBe(true);
    expect(dupSingleData.createdCount).toBe(0);

    // 3. Import remaining questions from the whole submission (only q2 should be added)
    const fullRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ submissionId: submission.id }),
      },
      env,
    );
    expect(fullRes.status).toBe(201);
    const fullData = (await fullRes.json()) as ImportMistakeResponse;
    expect(fullData.alreadyImported).toBe(false);
    expect(fullData.createdCount).toBe(1);
    expect(fullData.mistake.questionText).toContain("\\Delta");

    // 4. Re-importing the whole submission again returns 200 alreadyImported: true
    const dupFullRes = await app.request(
      "/api/student/mistakes/import-from-submission",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ submissionId: submission.id }),
      },
      env,
    );
    expect(dupFullRes.status).toBe(200);
    const dupFullData = (await dupFullRes.json()) as ImportMistakeResponse;
    expect(dupFullData.alreadyImported).toBe(true);
    expect(dupFullData.createdCount).toBe(0);

    // Verify student assignment list reflects importedMistakeCount = 2
    const listAsgRes = await app.request(
      "/api/student/assignments",
      { headers: authHeaders(student.token) },
      env,
    );
    expect(listAsgRes.status).toBe(200);
    const { assignments } = (await listAsgRes.json()) as {
      assignments: StudentAssignmentDetail[];
    };
    const found = assignments.find((a) => a.id === assignment.id);
    expect(found?.importedMistakeCount).toBe(2);
  });

  it("fixes practice grading: rejects long gibberish answers (>=8 chars), matches multiple-choice accurately, and does not falsely auto-master", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const student = await registerAndLogin(app, env, {
      email: "b3_practice@test.edu",
      password: "Password123!",
      displayName: "王同学",
      role: "student",
    });

    // Create a mistake
    const createRes = await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          subject: "数学",
          knowledgePoint: "二次函数顶点公式",
          questionText: "求 $y = x^2 - 4x + 5$ 的顶点坐标",
          studentAnswer: "(4, 5)",
          correctAnswer: "(2, 1)",
          errorReason: "对称轴公式符号看错",
          difficulty: "medium",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { mistake } = (await createRes.json()) as { mistake: MistakeNotebookItem };

    // Insert a deterministic practice session directly into D1 with both multiple-choice and subjective questions
    const sessionId = "prac_b3_grading_test";
    const questions = [
      {
        id: "pq1",
        prompt: "选择题：以下哪项是正确选项？",
        type: "multiple_choice",
        options: ["10 米", "100 米", "20 米", "30 米"],
        referenceAnswer: "100 米",
        explanation: "100 米为正确答案",
        hint: "注意单位换算",
        points: 50,
      },
      {
        id: "pq2",
        prompt: "简答题：请写出二次函数配方法的核心步骤",
        type: "short_answer",
        referenceAnswer: "提取二次项系数，加上并减去一次项系数一半的平方，化为顶点式 y = a(x-h)^2 + k",
        explanation: "通过配方可以直接读出顶点坐标 (h, k)",
        hint: "回忆完全平方公式",
        points: 50,
      },
    ];
    await env.DB!.prepare(
      `INSERT INTO student_practice_sessions (
        id, school_id, student_user_id, mistake_id, subject, knowledge_point,
        title, questions_json, answers_json, max_score, status, ai_provider, ai_model, created_at
      ) VALUES (?, (SELECT school_id FROM users WHERE id = ?), ?, ?, ?, ?, ?, ?, '[]', 100, 'in_progress', 'mock', 'mock', datetime('now'))`,
    )
      .bind(
        sessionId,
        student.user.id,
        student.user.id,
        mistake.id,
        "数学",
        "二次函数顶点公式",
        "配方法专项巩固",
        JSON.stringify(questions),
      )
      .run();

    // Submit wrong option ("10 米" shares first char "1" with "100 米"!) and long irrelevant gibberish (>= 8 chars!)
    const submitRes = await app.request(
      `/api/student/practice/${sessionId}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          answers: [
            { questionId: "pq1", answer: "10 米" },
            { questionId: "pq2", answer: "这是一段完全无关但是超过八个字符的胡言乱语答案" },
          ],
        }),
      },
      env,
    );
    expect(submitRes.status).toBe(200);
    const { session } = (await submitRes.json()) as { session: StudentPracticeSession };

    // Both answers must score 0 (neither old 1-char prefix bug nor old >=8 chars -> 50% bug)
    expect(session.score).toBe(0);
    expect(session.answers[0]?.isCorrect).toBe(false);
    expect(session.answers[0]?.earnedPoints).toBe(0);
    expect(session.answers[1]?.isCorrect).toBe(false);
    expect(session.answers[1]?.earnedPoints).toBe(0);

    // Mistake moves to reviewing (NOT falsely upgraded to mastered)
    const listMistakesRes = await app.request(
      "/api/student/mistakes",
      { headers: authHeaders(student.token) },
      env,
    );
    const { mistakes } = (await listMistakesRes.json()) as { mistakes: MistakeNotebookItem[] };
    const updatedMistake = mistakes.find((m) => m.id === mistake.id);
    expect(updatedMistake?.masteryStatus).toBe("reviewing");
    expect(updatedMistake?.masteryStatus).not.toBe("mastered");
  });

  it("supports both multipart binary image uploads and legacy JSON uploads on /api/storage/upload", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const student = await registerAndLogin(app, env, {
      email: "b3_upload@test.edu",
      password: "Password123!",
      displayName: "赵同学",
      role: "student",
    });

    // 1. Multipart binary PNG upload
    const form = new FormData();
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    form.append("file", new File([pngBytes], "homework-photo.png", { type: "image/png" }));
    form.append("category", "homework");
    form.append("scopeId", "asg_photo_1");

    const mpRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${student.token}` },
        body: form,
      },
      env,
    );
    expect(mpRes.status).toBe(201);
    const mpData = (await mpRes.json()) as { object: { key: string; contentType: string; size: number } };
    expect(mpData.object.key).toContain("homework-photo.png");
    expect(mpData.object.contentType).toBe("image/png");
    expect(mpData.object.size).toBe(pngBytes.byteLength);

    // 2. Legacy JSON upload still works
    const jsonRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          filename: "notes.txt",
          content: "legacy text upload",
          category: "homework",
          scopeId: "asg_photo_1",
        }),
      },
      env,
    );
    expect(jsonRes.status).toBe(201);
    const jsonData = (await jsonRes.json()) as { object: { key: string } };
    expect(jsonData.object.key).toContain("notes.txt");
  });
});
