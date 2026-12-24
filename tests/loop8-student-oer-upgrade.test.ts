import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialBktState,
  DEFAULT_BKT_PARAMS,
  detectDagCycle,
  findWeakPrerequisites,
  updateBktMastery,
} from "../src/shared/bkt-engine";
import { previewMistakeSchedule, reviewMistakeCard } from "../src/shared/fsrs-engine";
import {
  APPROVED_OER_CONTENT_LICENSES,
  validateOerSourceLicense,
} from "../src/shared/oer-license";
import {
  clusterStudentScores,
  computeScoreDistribution,
  computeScoreTrendRegression,
  computeStudentZScore,
} from "../src/shared/stats-engine";
import type {
  AssignmentItem,
  DueMistakesResponse,
  GradebookResponse,
  KnowledgeGraphResponse,
  MistakeNotebookItem,
  OerQuestionItem,
  OerSourceItem,
  StartAssignmentResponse,
  StudentPracticeSession,
  StudentProgressResponse,
  TextbookProgressResponse,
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

describe("Loop 8: Student Learning & OER Upgrade (All 7 Rank-1 Features)", () => {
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

  async function registerUser(
    app: ReturnType<typeof createApp>,
    env: Env,
    email: string,
    role: "teacher" | "student" | "parent",
    displayName: string,
  ): Promise<AuthResponse> {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password: "Password123!",
          displayName,
          role,
        }),
      },
      env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as AuthResponse;
  }

  function authHeaders(token: string, json = true): Record<string, string> {
    return json
      ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
      : { Authorization: `Bearer ${token}` };
  }

  // -------------------- 1. FSRS Spaced Repetition --------------------
  it("1. schedules mistakes with ts-fsrs (Again/Hard/Good/Easy), orders due queue, and logs reviews", async () => {
    // Pure engine verification
    const now = new Date("2026-06-01T08:00:00.000Z");
    const preview = previewMistakeSchedule({}, now);
    expect(preview[1].intervalMinutes).toBeLessThanOrEqual(preview[2].intervalMinutes);
    expect(preview[2].intervalMinutes).toBeLessThanOrEqual(preview[3].intervalMinutes);
    expect(preview[3].intervalMinutes).toBeLessThanOrEqual(preview[4].intervalMinutes);

    const easyOutcome = reviewMistakeCard({}, 4, now);
    expect(easyOutcome.fsrs.reps).toBe(1);
    expect(easyOutcome.fsrs.stability).toBeGreaterThan(0);

    // API integration
    const app = createApp();
    const env = makeTestEnv();
    const student = await loginDemo(app, env, "student");

    const createRes = await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          subject: "数学",
          knowledgePoint: "一元二次方程求根公式",
          questionText: "解方程 x^2 - 5x + 6 = 0",
          studentAnswer: "x = -2 或 x = -3",
          correctAnswer: "x = 2 或 x = 3",
          errorReason: "符号写反",
          difficulty: "medium",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { mistake } = (await createRes.json()) as { mistake: MistakeNotebookItem };

    // Due queue should include the new mistake
    const dueRes = await app.request(
      "/api/student/mistakes/due",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(dueRes.status).toBe(200);
    const dueData = (await dueRes.json()) as DueMistakesResponse;
    expect(dueData.dueCount).toBeGreaterThanOrEqual(1);
    expect(dueData.items.some((m) => m.id === mistake.id)).toBe(true);

    // Rate "Easy" (4) -> should schedule into the future and write mistake_review_logs
    const reviewRes = await app.request(
      `/api/student/mistakes/${mistake.id}/review`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ rating: 4, elapsedMs: 3200 }),
      },
      env,
    );
    expect(reviewRes.status).toBe(200);
    const { mistake: reviewed } = (await reviewRes.json()) as { mistake: MistakeNotebookItem };
    expect(reviewed.fsrs?.reps).toBe(1);
    expect(reviewed.fsrs?.scheduledDays).toBeGreaterThanOrEqual(1);

    const logCount = await env.DB!.prepare(
      "SELECT COUNT(*) AS cnt FROM mistake_review_logs WHERE mistake_id = ?",
    )
      .bind(mistake.id)
      .first<{ cnt: number }>();
    expect(logCount?.cnt).toBe(1);
  });

  // -------------------- 2. Photo Capture R2 Isolation, Multi-Dim Filter & Edit --------------------
  it("2. enforces per-student R2 isolation on mistake-photos, multi-dim filtering, and edit persistence", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const studentA = await registerUser(app, env, "l8_stu_a@test.edu", "student", "林同学A");
    const studentB = await registerUser(app, env, "l8_stu_b@test.edu", "student", "林同学B");

    // Upload a mistake photo as Student A via multipart/form-data
    const pngBytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      ),
      (ch) => ch.charCodeAt(0),
    );
    const form = new FormData();
    form.append("category", "mistake-photos");
    form.append("scopeId", "self");
    form.append("file", new File([pngBytes], "mistake-1.png", { type: "image/png" }));
    const uploadRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(studentA.token, false),
        body: form,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const { object } = (await uploadRes.json()) as { object: { key: string } };
    expect(object.key).toContain(`mistake-photos/${studentA.user.id}/`);

    // Unauthenticated -> 401
    const downloadUrl = `/api/storage/download?key=${encodeURIComponent(object.key)}`;
    const unauthRes = await app.request(downloadUrl, {}, env);
    expect(unauthRes.status).toBe(401);

    // Student B -> 403 Forbidden
    const otherRes = await app.request(
      downloadUrl,
      { headers: authHeaders(studentB.token, false) },
      env,
    );
    expect(otherRes.status).toBe(403);

    // Student A -> 200 OK
    const ownerRes = await app.request(
      downloadUrl,
      { headers: authHeaders(studentA.token, false) },
      env,
    );
    expect(ownerRes.status).toBe(200);

    // Create mistake with photo + edit + multi-dim filter
    const createRes = await app.request(
      "/api/student/mistakes",
      {
        method: "POST",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          subject: "物理",
          knowledgePoint: "牛顿第二定律",
          questionText: "斜面滑块加速度求解",
          difficulty: "hard",
          imageKey: object.key,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { mistake } = (await createRes.json()) as { mistake: MistakeNotebookItem };
    expect(mistake.imageKey).toBe(object.key);

    // Update mistake via PUT (Edit Modal flow)
    const editRes = await app.request(
      `/api/student/mistakes/${mistake.id}`,
      {
        method: "PUT",
        headers: authHeaders(studentA.token),
        body: JSON.stringify({
          knowledgePoint: "牛顿第二定律与受力分析",
          notes: "注意摩擦力方向",
          difficulty: "hard",
        }),
      },
      env,
    );
    expect(editRes.status).toBe(200);
    const { mistake: edited } = (await editRes.json()) as { mistake: MistakeNotebookItem };
    expect(edited.knowledgePoint).toBe("牛顿第二定律与受力分析");
    expect(edited.notes).toBe("注意摩擦力方向");

    // Multi-dim filtering (subject + difficulty + q)
    const filterRes = await app.request(
      "/api/student/mistakes?subject=%E7%89%A9%E7%90%86&difficulty=hard&q=%E5%8F%97%E5%8A%9B",
      { headers: authHeaders(studentA.token, false) },
      env,
    );
    expect(filterRes.status).toBe(200);
    const { mistakes: filtered } = (await filterRes.json()) as {
      mistakes: MistakeNotebookItem[];
    };
    expect(filtered.length).toBe(1);
    expect(filtered[0]?.id).toBe(mistake.id);
  });

  // -------------------- 3. Timed Quiz Options, Server-Anchored Timer & Flagging --------------------
  it("3. anchors timed quiz start on server, auto-grades single & multi-choice options, and persists flags", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Create a timed quiz with single-choice and multi-choice questions
    const createAsgRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          courseId: "crs_mid_math",
          titleZh: "Loop 8 限时选择测验",
          titleEn: "Loop 8 Timed MC Quiz",
          assignmentType: "quiz",
          dueAt: "2027-01-01T23:59:00.000Z",
          maxScore: 20,
          status: "published",
          timeLimitMinutes: 15,
          questions: [
            {
              id: "q1",
              prompt: "下列哪个数是无理数？",
              type: "multiple-choice",
              points: 10,
              options: ["A. 0.5", "B. √2", "C. 3/4", "D. -2"],
              allowMultiple: false,
              answerKey: "B",
            },
            {
              id: "q2",
              prompt: "以下哪些是一元二次方程 x^2 - 1 = 0 的解？",
              type: "multiple-choice",
              points: 10,
              options: ["A. 1", "B. 0", "C. -1", "D. 2"],
              allowMultiple: true,
              answerKey: "A,C",
            },
          ],
        }),
      },
      env,
    );
    expect(createAsgRes.status).toBe(201);
    const { assignment } = (await createAsgRes.json()) as { assignment: AssignmentItem };
    expect(assignment.timeLimitMinutes).toBe(15);

    // Start timed quiz -> server-anchored startedAt & deadlineAt
    const start1Res = await app.request(
      `/api/assignments/${assignment.id}/start`,
      { method: "POST", headers: authHeaders(student.token, false) },
      env,
    );
    expect(start1Res.status).toBe(200);
    const start1 = (await start1Res.json()) as StartAssignmentResponse;
    expect(start1.startedAt).toBeTruthy();
    expect(start1.deadlineAt).toBeTruthy();
    expect(start1.timeLimitMinutes).toBe(15);

    // Re-calling /start must NOT reset startedAt (idempotent server anchor)
    const start2Res = await app.request(
      `/api/assignments/${assignment.id}/start`,
      { method: "POST", headers: authHeaders(student.token, false) },
      env,
    );
    const start2 = (await start2Res.json()) as StartAssignmentResponse;
    expect(start2.startedAt).toBe(start1.startedAt);

    // Submit answers with reversed multi-choice order ("C,A") + flaggedQuestionIds
    const submitRes = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          content: "已完成限时测验",
          flaggedQuestionIds: ["q2"],
          quizAnswers: [
            { questionId: "q1", answer: "B" },
            { questionId: "q2", answer: "C,A" },
          ],
        }),
      },
      env,
    );
    expect(submitRes.status).toBe(201);
    const { submission } = (await submitRes.json()) as {
      submission: {
        score: number | null;
        status: string;
        flaggedQuestionIds?: string[];
      };
    };
    expect(submission.flaggedQuestionIds).toEqual(["q2"]);
    // Auto-graded full score 20/20 on pure multiple-choice quiz
    expect(submission.score).toBe(20);
    expect(submission.status).toBe("graded");
  });

  // -------------------- 4. Textbook Progress, Bookmarks & Zero-Mistake Direct Practice --------------------
  it("4. tracks chapter progress/bookmarks, aggregates badges, and generates zero-mistake chapter practice", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const student = await registerUser(app, env, "l8_zero_mistake@test.edu", "student", "零错题同学");

    // Pick a seeded textbook & chapter
    const tbListRes = await app.request(
      "/api/textbooks",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(tbListRes.status).toBe(200);
    const { textbooks } = (await tbListRes.json()) as { textbooks: Array<{ id: string }> };
    const tbId = textbooks[0]!.id;

    const tbDetailRes = await app.request(
      `/api/textbooks/${tbId}`,
      { headers: authHeaders(student.token, false) },
      env,
    );
    const tbDetail = (await tbDetailRes.json()) as {
      chapters: Array<{ id: string; keyPoints: string[]; children: Array<{ id: string }> }>;
    };
    const chId = tbDetail.chapters[0]!.id;

    // Update chapter progress + bookmark
    const putProgRes = await app.request(
      `/api/student/textbooks/${tbId}/chapters/${chId}/progress`,
      {
        method: "PUT",
        headers: authHeaders(student.token),
        body: JSON.stringify({ status: "mastered", isBookmarked: true }),
      },
      env,
    );
    expect(putProgRes.status).toBe(200);

    // Fetch textbook progress summary & badges
    const progRes = await app.request(
      `/api/student/textbooks/${tbId}/progress`,
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(progRes.status).toBe(200);
    const progData = (await progRes.json()) as TextbookProgressResponse;
    expect(progData.chapters[chId]?.status).toBe("mastered");
    expect(progData.chapters[chId]?.isBookmarked).toBe(true);
    expect(progData.summary.masteredCount).toBe(1);
    expect(progData.summary.bookmarkedCount).toBe(1);

    // Zero-mistake student directly generates chapter practice
    const practiceRes = await app.request(
      `/api/student/textbooks/${tbId}/chapters/${chId}/practice`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          knowledgePoint: tbDetail.chapters[0]?.keyPoints[0] ?? "核心概念",
          questionCount: 2,
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(practiceRes.status).toBe(201);
    const { session } = (await practiceRes.json()) as { session: StudentPracticeSession };
    expect(session.mistakeId).toBeNull();
    expect(session.questions.length).toBeGreaterThanOrEqual(2);
  });

  // -------------------- 5. Statistical Analytics (simple-statistics) --------------------
  it("5. computes accurate simple-statistics metrics in both pure engine and Gradebook/StudentProgress APIs", async () => {
    const dist = computeScoreDistribution([60, 70, 80, 90, 100]);
    expect(dist).not.toBeNull();
    expect(dist!.mean).toBe(80);
    expect(dist!.median).toBe(80);
    expect(dist!.min).toBe(60);
    expect(dist!.max).toBe(100);
    expect(dist!.stdDev).toBeCloseTo(14.14, 1);

    const sampleDist = computeScoreDistribution([80, 82, 81, 79, 30]);
    const outlierResult = computeStudentZScore(30, sampleDist);
    expect(outlierResult.isOutlier).toBe(true);

    const trend = computeScoreTrendRegression([65, 72, 80, 88]);
    expect(trend?.direction).toBe("improving");
    expect(trend!.slope).toBeGreaterThan(0);

    const clusters = clusterStudentScores([42, 48, 76, 80, 94, 98], 3);
    expect(clusters.length).toBe(3);

    // API integration check
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    const gbRes = await app.request(
      "/api/classes/cls_mid_8a/gradebook",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(gbRes.status).toBe(200);
    const gb = (await gbRes.json()) as GradebookResponse;
    expect(gb.statistics).toBeDefined();

    const spRes = await app.request(
      "/api/student/progress",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(spRes.status).toBe(200);
    const sp = (await spRes.json()) as StudentProgressResponse;
    expect("statistics" in sp).toBe(true);
    expect("classAnonymousDistribution" in sp).toBe(true);
  });

  // -------------------- 6. Knowledge Graph DAG + 4-Param BKT --------------------
  it("6. validates 4-param BKT precision (<0.001), rejects DAG cycles (400), and traces weak prerequisites", async () => {
    // Closed-form pyBKT reference check:
    // Prior = 0.25, T = 0.15, G = 0.20, S = 0.10
    // On correct observation:
    //   posterior = (0.25 * 0.90) / (0.25 * 0.90 + 0.75 * 0.20) = 0.225 / 0.375 = 0.60
    //   next = 0.60 + (1 - 0.60) * 0.15 = 0.66
    const initialState = createInitialBktState({
      ...DEFAULT_BKT_PARAMS,
      pInit: 0.25,
      pTransit: 0.15,
      pGuess: 0.2,
      pSlip: 0.1,
    });
    const afterCorrect = updateBktMastery(initialState, true);
    expect(Math.abs(afterCorrect.pKnow - 0.66)).toBeLessThan(0.001);

    // On incorrect observation from 0.25:
    //   posterior = (0.25 * 0.10) / (0.25 * 0.10 + 0.75 * 0.80) = 0.025 / 0.625 = 0.04
    //   next = 0.04 + (1 - 0.04) * 0.15 = 0.184
    const afterWrong = updateBktMastery(initialState, false);
    expect(Math.abs(afterWrong.pKnow - 0.184)).toBeLessThan(0.001);

    // DAG cycle detection
    expect(
      detectDagCycle(
        [
          { sourceNodeId: "A", targetNodeId: "B" },
          { sourceNodeId: "B", targetNodeId: "C" },
        ],
        "C",
        "A",
      ),
    ).toBe(true);
    expect(
      detectDagCycle(
        [
          { sourceNodeId: "A", targetNodeId: "B" },
          { sourceNodeId: "B", targetNodeId: "C" },
        ],
        "A",
        "C",
      ),
    ).toBe(false);

    // Weak prerequisite trace
    const roots = findWeakPrerequisites(
      "C",
      [
        { sourceNodeId: "A", targetNodeId: "B" },
        { sourceNodeId: "B", targetNodeId: "C" },
      ],
      new Map([
        ["A", 0.35],
        ["B", 0.75],
        ["C", 0.4],
      ]),
    );
    expect(roots).toEqual(["A"]);

    // API integration: student graph & teacher cycle rejection
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    const kgRes = await app.request(
      "/api/student/knowledge-graph",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(kgRes.status).toBe(200);
    const kg = (await kgRes.json()) as KnowledgeGraphResponse;
    expect(kg.nodes.length).toBeGreaterThanOrEqual(5);
    expect(kg.edges.length).toBeGreaterThanOrEqual(4);

    // Attempt to create a cycle against seeded chain (edge source -> target, add reverse)
    const firstEdge = kg.edges[0]!;
    const cycleRes = await app.request(
      "/api/knowledge-graph/edges",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          sourceNodeId: firstEdge.targetNodeId,
          targetNodeId: firstEdge.sourceNodeId,
        }),
      },
      env,
    );
    expect(cycleRes.status).toBe(400);
    const cycleBody = (await cycleRes.json()) as { error?: { code?: string } };
    expect(cycleBody.error?.code).toBe("DAG_CYCLE_DETECTED");
  });

  // -------------------- 7. License-Gated OER Bank --------------------
  it("7. approves MIT TAL-SCQ5K OER bank and rejects CC-BY-NC-SA (ceval/CMMLU) and GPL with 403 audit", async () => {
    expect(APPROVED_OER_CONTENT_LICENSES).toContain("MIT");
    expect(
      validateOerSourceLicense({
        name: "math-eval/TAL-SCQ5K",
        codeLicense: "MIT",
        contentLicense: "MIT",
      }).allowed,
    ).toBe(true);
    expect(
      validateOerSourceLicense({
        name: "ceval-exam/ceval",
        codeLicense: "MIT",
        contentLicense: "CC-BY-NC-SA-4.0",
      }).allowed,
    ).toBe(false);
    expect(
      validateOerSourceLicense({
        name: "haonan-li/CMMLU",
        codeLicense: "Apache-2.0",
        contentLicense: "CC-BY-NC-SA-4.0",
      }).allowed,
    ).toBe(false);

    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Seeded TAL-SCQ5K MIT source & questions are immediately accessible
    const srcRes = await app.request(
      "/api/oer/sources",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(srcRes.status).toBe(200);
    const { sources } = (await srcRes.json()) as { sources: OerSourceItem[] };
    expect(sources.some((s) => s.name.includes("TAL-SCQ5K") && s.status === "approved")).toBe(true);

    const qRes = await app.request(
      "/api/oer/questions",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(qRes.status).toBe(200);
    const { questions } = (await qRes.json()) as { questions: OerQuestionItem[] };
    expect(questions.length).toBeGreaterThanOrEqual(3);

    // Attempt to import blocked CC-BY-NC-SA dataset (ceval) -> 403 LICENSE_COMPLIANCE_REJECTED
    const blockedRes = await app.request(
      "/api/oer/import",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          name: "ceval-exam/ceval",
          repoUrl: "https://github.com/hkust-nlp/ceval",
          codeLicense: "MIT",
          contentLicense: "CC-BY-NC-SA-4.0",
          records: [],
        }),
      },
      env,
    );
    expect(blockedRes.status).toBe(403);
    const blockedBody = (await blockedRes.json()) as { error?: { code?: string } };
    expect(blockedBody.error?.code).toBe("LICENSE_COMPLIANCE_REJECTED");

    // Attempt to import GPL-3.0 dataset -> 403 LICENSE_COMPLIANCE_REJECTED
    const gplRes = await app.request(
      "/api/oer/import",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          name: "some-gpl-bank",
          codeLicense: "GPL-3.0",
          contentLicense: "GPL-3.0",
          records: [],
        }),
      },
      env,
    );
    expect(gplRes.status).toBe(403);

    // Audit table must record rejected sources
    const auditRes = await app.request(
      "/api/oer/sources",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    const { sources: auditedSources } = (await auditRes.json()) as { sources: OerSourceItem[] };
    expect(
      auditedSources.some((s) => s.name === "ceval-exam/ceval" && s.status === "rejected"),
    ).toBe(true);
  });
});
