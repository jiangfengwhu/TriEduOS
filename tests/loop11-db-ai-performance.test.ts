import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuthUser, PracticeQuestionItem } from "../src/shared/types";
import type { AIProviderRegistry } from "../src/worker/ai/registry";
import type { Env } from "../src/worker/env";
import { buildParentAdvisorSystemPrompt, createApp } from "../src/worker/index";
import { ParentCompanionHubService } from "../src/worker/services/parent-companion-hub";
import {
  aggregateSubjectMistakes,
  PRACTICE_AI_GRADING_CONCURRENCY,
  StudentLearningHubService,
  type SubjectMasteryBucket,
} from "../src/worker/services/student-learning-hub";
import { createTestD1Database } from "./helpers/d1-sqlite";

interface D1ProbeStats {
  standaloneQueries: number;
  batchCalls: number;
  batchedStatements: number;
  sqls: string[];
  reset: () => void;
}

function instrumentD1(rawDb: D1Database): { db: D1Database; stats: D1ProbeStats } {
  const stats: D1ProbeStats = {
    standaloneQueries: 0,
    batchCalls: 0,
    batchedStatements: 0,
    sqls: [],
    reset() {
      this.standaloneQueries = 0;
      this.batchCalls = 0;
      this.batchedStatements = 0;
      this.sqls = [];
    },
  };

  const stmtSqlMap = new WeakMap<object, string>();

  const wrapStatement = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = {
      bind(...values: unknown[]) {
        const bound = stmt.bind(...values);
        return wrapStatement(bound, sql);
      },
      async first<T = unknown>(colName?: string) {
        stats.standaloneQueries += 1;
        stats.sqls.push(sql);
        return colName ? stmt.first<T>(colName) : stmt.first<T>();
      },
      async all<T = Record<string, unknown>>() {
        stats.standaloneQueries += 1;
        stats.sqls.push(sql);
        return stmt.all<T>();
      },
      async run() {
        stats.standaloneQueries += 1;
        stats.sqls.push(sql);
        return stmt.run();
      },
      async raw<T = unknown[]>() {
        stats.standaloneQueries += 1;
        stats.sqls.push(sql);
        return stmt.raw<T>();
      },
      __unwrap: stmt,
    };
    stmtSqlMap.set(proxy, sql);
    return proxy as unknown as D1PreparedStatement;
  };

  const db = {
    prepare(sql: string) {
      return wrapStatement(rawDb.prepare(sql), sql);
    },
    exec(sql: string) {
      return rawDb.exec(sql);
    },
    dump() {
      return rawDb.dump();
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      stats.batchCalls += 1;
      stats.batchedStatements += statements.length;
      const unwrapped = statements.map((s) => {
        const recorded = stmtSqlMap.get(s as unknown as object);
        if (recorded) stats.sqls.push(recorded);
        const maybeWrapped = s as unknown as { __unwrap?: D1PreparedStatement };
        return maybeWrapped.__unwrap ?? s;
      });
      return rawDb.batch<T>(unwrapped);
    },
  } as unknown as D1Database;

  return { db, stats };
}

function createCountingR2Bucket(): { bucket: R2Bucket; getListCalls: () => number; reset: () => void } {
  let listCalls = 0;
  const bucket = {
    async list() {
      listCalls += 1;
      return { objects: [], truncated: false, delimitedPrefixes: [] };
    },
    async get() {
      return null;
    },
    async put() {
      return null;
    },
    async delete() {
      return undefined;
    },
    async head() {
      return null;
    },
  } as unknown as R2Bucket;

  return {
    bucket,
    getListCalls: () => listCalls,
    reset: () => {
      listCalls = 0;
    },
  };
}

describe("Loop 11: Core Database & AI Concurrency Performance Optimizations", () => {
  let rawDb: D1Database;
  let close: () => void;
  let db: D1Database;
  let probe: D1ProbeStats;
  let r2: ReturnType<typeof createCountingR2Bucket>;
  let app: ReturnType<typeof createApp>;
  let env: Env;

  async function loginDemo(role: "teacher" | "student" | "parent"): Promise<{ token: string; user: AuthUser }> {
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
    const data = (await res.json()) as { token: string; user: AuthUser };
    return data;
  }

  beforeEach(() => {
    const created = createTestD1Database();
    rawDb = created.db;
    close = created.close;
    const instrumented = instrumentD1(rawDb);
    db = instrumented.db;
    probe = instrumented.stats;
    r2 = createCountingR2Bucket();
    app = createApp();
    env = {
      DB: db,
      STORAGE: r2.bucket,
      AI_DEFAULT_PROVIDER: "mock",
    };
  });

  afterEach(() => {
    close();
  });

  it("1. Workspace dashboard pushes down SQL filters, uses db.batch, skips R2 in parent overview, and fixes multi-class attendance truncation", async () => {
    const teacher = await loginDemo("teacher");
    const student = await loginDemo("student");
    const parent = await loginDemo("parent");

    // Seed 40 newer attendance records in another class + 5 older records for usr_student_01
    for (let i = 1; i <= 40; i++) {
      const month = i <= 20 ? "12" : "11";
      const day = String(((i - 1) % 20) + 1).padStart(2, "0");
      await rawDb
        .prepare(
          `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
           VALUES (?, 'cls_elem_5a', 'usr_student_02', 'usr_teacher_02', ?, 'present', '其他班打卡', 'Other class')`,
        )
        .bind(`att_other_${i}`, `2026-${month}-${day}`)
        .run();
    }
    for (let i = 1; i <= 5; i++) {
      const day = String(i).padStart(2, "0");
      await rawDb
        .prepare(
          `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
           VALUES (?, 'cls_mid_8a', 'usr_student_01', 'usr_teacher_01', ?, 'present', '本人历史考勤', 'Own attendance')`,
        )
        .bind(`att_own_${i}`, `2026-01-${day}`)
        .run();
    }

    // Also add a draft and future-scheduled assignment in student's class to verify SQL filter pushdown
    await rawDb
      .prepare(
        `INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, due_at, max_score, status, publish_at)
         VALUES
           ('asg_draft_l11', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '草稿作业', 'Draft', '', '', '2026-12-30T00:00:00Z', 100, 'draft', NULL),
           ('asg_future_l11', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '定时作业', 'Scheduled', '', '', '2026-12-30T00:00:00Z', 100, 'published', '2099-01-01T00:00:00Z')`,
      )
      .run();

    // Teacher workspace: db.batch enabled, no unconditional assignments scan
    probe.reset();
    r2.reset();
    const teacherRes = await app.request(
      "/api/workspace/teacher",
      { headers: { Authorization: `Bearer ${teacher.token}` } },
      env,
    );
    expect(teacherRes.status).toBe(200);
    expect(probe.batchCalls).toBeGreaterThanOrEqual(2);
    const asgSqls = probe.sqls.filter((s) => s.includes("FROM assignments"));
    expect(asgSqls.length).toBeGreaterThanOrEqual(1);
    for (const sql of asgSqls) {
      expect(sql).toContain("WHERE");
      expect(sql).toContain("LIMIT");
      expect(sql).not.toContain("(SELECT COUNT(*) FROM submissions sub WHERE sub.assignment_id = a.id");
    }

    // Student workspace: receives all 5 older personal attendance records despite 40 newer other-class records,
    // and does not see draft or future-scheduled assignments
    probe.reset();
    const studentRes = await app.request(
      "/api/workspace/student",
      { headers: { Authorization: `Bearer ${student.token}` } },
      env,
    );
    expect(studentRes.status).toBe(200);
    const studentBody = (await studentRes.json()) as {
      attendance: Array<{ id: string; studentId: string }>;
      assignments: Array<{ id: string }>;
    };
    const ownIds = studentBody.attendance.map((a) => a.id);
    for (let i = 1; i <= 5; i++) {
      expect(ownIds).toContain(`att_own_${i}`);
    }
    expect(studentBody.attendance.every((a) => a.studentId === "usr_student_01")).toBe(true);
    expect(studentBody.assignments.map((a) => a.id)).not.toContain("asg_draft_l11");
    expect(studentBody.assignments.map((a) => a.id)).not.toContain("asg_future_l11");

    // Parent overview: skips R2 storage.list() completely and still gets non-truncated child attendance
    probe.reset();
    r2.reset();
    const overviewRes = await app.request(
      "/api/parent/children/usr_student_01/overview",
      { headers: { Authorization: `Bearer ${parent.token}` } },
      env,
    );
    expect(overviewRes.status).toBe(200);
    expect(r2.getListCalls()).toBe(0);
    expect(probe.batchCalls).toBeGreaterThanOrEqual(2);
    const overviewBody = (await overviewRes.json()) as {
      attendance: Array<{ id: string }>;
    };
    for (let i = 1; i <= 5; i++) {
      expect(overviewBody.attendance.map((a) => a.id)).toContain(`att_own_${i}`);
    }
  });

  it("2. Student hub eliminates duplicate class_enrollments query & batches queries; Parent hub accurately aggregates masteryRate with bounded weakItems", async () => {
    const student = await loginDemo("student");
    const parent = await loginDemo("parent");

    // Test GET /api/student/hub
    probe.reset();
    const stuHubRes = await app.request(
      "/api/student/hub",
      { headers: { Authorization: `Bearer ${student.token}` } },
      env,
    );
    expect(stuHubRes.status).toBe(200);
    expect(probe.batchCalls).toBeGreaterThanOrEqual(1);
    const enrollmentQueries = probe.sqls.filter((s) => s.includes("FROM class_enrollments"));
    // Only 1 query from listClassesForUser (zero redundant getEnrolledClassIds call)
    expect(enrollmentQueries.length).toBeLessThanOrEqual(1);

    // Direct listStudentAssignments with preloadedClassIds performs zero class_enrollments queries
    probe.reset();
    const studentSvc = new StudentLearningHubService(db);
    const assignments = await studentSvc.listStudentAssignments(student.user, ["cls_mid_8a"]);
    expect(Array.isArray(assignments)).toBe(true);
    expect(probe.sqls.filter((s) => s.includes("class_enrollments")).length).toBe(0);
    expect(probe.batchCalls).toBe(1);

    // Seed 65 mastered mistakes + 3 unmastered mistakes for usr_student_01
    await rawDb.prepare("DELETE FROM student_mistakes WHERE student_user_id = 'usr_student_01'").run();
    for (let i = 1; i <= 65; i++) {
      await rawDb
        .prepare(
          `INSERT INTO student_mistakes (id, student_user_id, school_id, subject, knowledge_point, question_text, student_answer, correct_answer, error_reason, mastery_status, updated_at)
           VALUES (?, 'usr_student_01', 'sch_triedu_01', '数学', ?, 'Q', 'A', 'B', 'E', 'mastered', '2026-10-01T00:00:00Z')`,
        )
        .bind(`mst_m_${i}`, `已掌握知识点_${i}`)
        .run();
    }
    for (let i = 1; i <= 3; i++) {
      await rawDb
        .prepare(
          `INSERT INTO student_mistakes (id, student_user_id, school_id, subject, knowledge_point, question_text, student_answer, correct_answer, error_reason, mastery_status, updated_at)
           VALUES (?, 'usr_student_01', 'sch_triedu_01', '数学', ?, 'Q', 'A', 'B', '粗心', 'unmastered', '2026-12-01T00:00:00Z')`,
        )
        .bind(`mst_u_${i}`, `薄弱知识点_${i}`)
        .run();
    }

    probe.reset();
    const childHubRes = await app.request(
      "/api/parent/children/usr_student_01/hub",
      { headers: { Authorization: `Bearer ${parent.token}` } },
      env,
    );
    expect(childHubRes.status).toBe(200);
    expect(probe.batchCalls).toBeGreaterThanOrEqual(2);
    const childHub = (await childHubRes.json()) as {
      mistakesSummary: {
        total: number;
        mastered: number;
        unmastered: number;
        masteryRate: number;
        bySubject: Array<{ subject: string; total: number; mastered: number; weakItems?: Array<{ id: string }> }>;
      };
    };
    expect(childHub.mistakesSummary.total).toBe(68);
    expect(childHub.mistakesSummary.mastered).toBe(65);
    expect(childHub.mistakesSummary.unmastered).toBe(3);
    expect(childHub.mistakesSummary.masteryRate).toBe(Math.round((65 / 68) * 100));
    const mathSubj = childHub.mistakesSummary.bySubject.find((s) => s.subject === "数学");
    expect(mathSubj?.weakItems?.length).toBe(3);

    // Ensure SQL uses GROUP BY and bounded weakItems LIMIT 50
    expect(probe.sqls.some((s) => s.includes("GROUP BY subject, mastery_status"))).toBe(true);
    expect(
      probe.sqls.some((s) => s.includes("mastery_status != 'mastered'") && s.includes("LIMIT 50")),
    ).toBe(true);
  });

  it("3. Home-school thread lists eliminate N+1 queries (constant D1 round-trips for 28 parent-student pairs)", async () => {
    const teacher = await loginDemo("teacher");
    const parent = await loginDemo("parent");

    // Seed 28 additional parent-student pairs in cls_mid_8a with unread, recalled, and attachment messages
    for (let i = 1; i <= 28; i++) {
      const sid = `usr_stu_bulk_${i}`;
      const pid = `usr_par_bulk_${i}`;
      await rawDb
        .prepare(
          `INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, 'student')`,
        )
        .bind(sid, `stu_bulk_${i}@trieduos.edu`, `学生${i}`, `Student ${i}`)
        .run();
      await rawDb
        .prepare(
          `INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, 'parent')`,
        )
        .bind(pid, `par_bulk_${i}@trieduos.edu`, `家长${i}`, `Parent ${i}`)
        .run();
      await rawDb
        .prepare(
          `INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES (?, 'cls_mid_8a', ?)`,
        )
        .bind(`ce_bulk_${i}`, sid)
        .run();
      await rawDb
        .prepare(
          `INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
           VALUES (?, ?, ?, 'mother')`,
        )
        .bind(`psl_bulk_${i}`, pid, sid)
        .run();

      if (i <= 5) {
        const longBody = `这是一条来自家长${i}的测试消息，${"内容很长".repeat(30)}`;
        await rawDb
          .prepare(
            `INSERT INTO home_school_messages (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
             VALUES (?, 'sch_triedu_01', 'cls_mid_8a', ?, 'usr_teacher_01', ?, '沟通', ?, ?)`,
          )
          .bind(`msg_bulk_${i}_1`, pid, sid, longBody, `2026-12-20T08:0${i}:00Z`)
          .run();
      }
      if (i === 6) {
        await rawDb
          .prepare(
            `INSERT INTO home_school_messages (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, recalled_at, created_at)
             VALUES ('msg_bulk_recalled', 'sch_triedu_01', 'cls_mid_8a', ?, 'usr_teacher_01', ?, '撤回测试', '原消息', '2026-12-20T09:00:00Z', '2026-12-20T08:59:00Z')`,
          )
          .bind(pid, sid)
          .run();
      }
    }

    // Teacher threads: 29+ pairs should take constant D1 queries (NOT 2*29 + 1 = 59!)
    probe.reset();
    const teacherThreadsRes = await app.request(
      "/api/teacher/messages/threads",
      { headers: { Authorization: `Bearer ${teacher.token}` } },
      env,
    );
    expect(teacherThreadsRes.status).toBe(200);
    const teacherThreads = (await teacherThreadsRes.json()) as {
      contacts: Array<{
        parentId: string;
        studentId: string;
        unreadCount: number;
        lastMessagePreview: string | null;
      }>;
      totalUnread: number;
    };
    expect(teacherThreads.contacts.length).toBeGreaterThanOrEqual(29);
    expect(probe.batchCalls).toBe(1);
    expect(probe.batchedStatements).toBe(2);
    // Auth session + managed class ids + contacts list = small constant standalone queries
    expect(probe.standaloneQueries).toBeLessThanOrEqual(6);

    const bulk1 = teacherThreads.contacts.find((c) => c.parentId === "usr_par_bulk_1");
    expect(bulk1?.unreadCount).toBe(1);
    expect(bulk1?.lastMessagePreview?.length).toBe(80);
    const bulk6 = teacherThreads.contacts.find((c) => c.parentId === "usr_par_bulk_6");
    expect(bulk6?.lastMessagePreview).toBe("[已撤回 / Recalled]");

    // Parent threads: also uses single db.batch
    probe.reset();
    const parentThreadsRes = await app.request(
      "/api/parent/children/usr_student_01/threads",
      { headers: { Authorization: `Bearer ${parent.token}` } },
      env,
    );
    expect(parentThreadsRes.status).toBe(200);
    expect(probe.batchCalls).toBe(1);
    expect(probe.batchedStatements).toBe(2);
  });

  it("4. Parent AI chat uses lightweight getChildAiContextSummary with verbatim prompt equivalence; Student progress avoids large JSON columns & uses O(M+S) aggregation", async () => {
    const parent = await loginDemo("parent");
    const student = await loginDemo("student");

    // 4a. Parent AI context summary equivalence vs getChildHub
    const parentSvc = new ParentCompanionHubService(db);
    const fullHub = await parentSvc.getChildHub(parent.user, "usr_student_01");
    const fullWeakTopics: string[] = [];
    for (const subj of fullHub.mistakesSummary.bySubject) {
      for (const item of subj.weakItems ?? []) {
        fullWeakTopics.push(`${subj.subject}: ${item.knowledgePoint}`);
      }
    }
    const promptFromHub = buildParentAdvisorSystemPrompt("zh-CN", {
      displayName: fullHub.child.displayName,
      displayNameEn: fullHub.child.displayNameEn,
      className: fullHub.child.className,
      classNameEn: fullHub.child.classNameEn,
      attendanceRate: fullHub.attendanceSummary.rate,
      averageScore: fullHub.assignmentSummary.averageScore,
      completedAssignments: fullHub.assignmentSummary.completed,
      totalAssignments: fullHub.assignmentSummary.total,
      weakPoints: fullWeakTopics,
    });

    probe.reset();
    const lightweightSummary = await parentSvc.getChildAiContextSummary(
      parent.user,
      "usr_student_01",
    );
    const promptFromSummary = buildParentAdvisorSystemPrompt("zh-CN", lightweightSummary);

    expect(promptFromSummary).toBe(promptFromHub);
    expect(probe.batchCalls).toBe(1);
    for (const sql of probe.sqls) {
      expect(sql).not.toContain("class_timetable_slots");
      expect(sql).not.toContain("announcements");
      expect(sql).not.toContain("parent_weekly_reports");
      expect(sql).not.toContain("ai_feedback_json");
    }

    // 4b. Student progress avoids large JSON columns and batches queries
    probe.reset();
    const progressRes = await app.request(
      "/api/student/progress",
      { headers: { Authorization: `Bearer ${student.token}` } },
      env,
    );
    expect(progressRes.status).toBe(200);
    expect(probe.batchCalls).toBe(1);
    for (const sql of probe.sqls) {
      expect(sql).not.toContain("questions_json");
      expect(sql).not.toContain("rubric_json");
      expect(sql).not.toContain("answers_json");
      expect(sql).not.toContain("rubric_scores_json");
      expect(sql).not.toContain("ai_feedback_json");
    }

    // 4c. 500 mistakes x 12 subjects O(M+S) equivalence & speed verification
    const subjects = [
      { id: "c1", zh: "七年级语文", en: "Grade 7 Chinese" },
      { id: "c2", zh: "七年级数学", en: "Grade 7 Mathematics" },
      { id: "c3", zh: "七年级英语", en: "Grade 7 English" },
      { id: "c4", zh: "七年级物理", en: "Grade 7 Physics" },
      { id: "c5", zh: "七年级化学", en: "Grade 7 Chemistry" },
      { id: "c6", zh: "七年级生物", en: "Grade 7 Biology" },
      { id: "c7", zh: "七年级历史", en: "Grade 7 History" },
      { id: "c8", zh: "七年级地理", en: "Grade 7 Geography" },
      { id: "c9", zh: "七年级道法", en: "Grade 7 Ethics" },
      { id: "c10", zh: "七年级信息", en: "Grade 7 Computer Science" },
      { id: "c11", zh: "七年级音乐", en: "Grade 7 Music" },
      { id: "c12", zh: "七年级美术", en: "Grade 7 Art" },
    ];
    const mistakeTags = ["语文", "数学", "English", "物理", "化学", "生物", "历史", "地理", "拓展阅读"];
    const syntheticMistakes = Array.from({ length: 500 }, (_, i) => ({
      courseId: i % 5 === 0 ? subjects[i % subjects.length].id : null,
      subject: mistakeTags[i % mistakeTags.length],
      masteryStatus: (i % 3 === 0 ? "mastered" : "unmastered") as "mastered" | "unmastered",
    }));

    const buildInitialMap = () => {
      const m = new Map<string, SubjectMasteryBucket>();
      for (const s of subjects) {
        m.set(s.id, {
          subject: s.zh,
          subjectEn: s.en,
          courseId: s.id,
          scorePercents: [85],
          mistakesTotal: 0,
          mistakesMastered: 0,
        });
      }
      return m;
    };

    // Baseline O(M*S) reference
    const legacyMap = buildInitialMap();
    for (const m of syntheticMistakes) {
      const matchedKey =
        m.courseId && legacyMap.has(m.courseId)
          ? m.courseId
          : [...legacyMap.entries()].find(
              ([, entry]) =>
                entry.subject.includes(m.subject) ||
                m.subject.includes(entry.subject) ||
                entry.subjectEn.toLowerCase().includes(m.subject.toLowerCase()),
            )?.[0] ?? `subj_${m.subject}`;
      if (!legacyMap.has(matchedKey)) {
        legacyMap.set(matchedKey, {
          subject: m.subject,
          subjectEn: m.subject,
          mistakesTotal: 0,
          mistakesMastered: 0,
          scorePercents: [],
        });
      }
      const entry = legacyMap.get(matchedKey)!;
      entry.mistakesTotal += 1;
      if (m.masteryStatus === "mastered") entry.mistakesMastered += 1;
    }

    // Optimized O(M+S) implementation
    const fastMap = buildInitialMap();
    const startMs = performance.now();
    aggregateSubjectMistakes(
      fastMap,
      syntheticMistakes.map((m) => ({ ...m, count: 1 })),
    );
    const elapsedMs = performance.now() - startMs;

    expect(elapsedMs).toBeLessThan(50);
    expect([...fastMap.entries()]).toEqual([...legacyMap.entries()]);
  });

  it("5. Practice subjective AI grading runs with bounded concurrency (<= 4), preserves order, accelerates latency, and falls back per-question on error/null", async () => {
    const student = await loginDemo("student");
    const studentSvc = new StudentLearningHubService(db);

    const questions: PracticeQuestionItem[] = [
      {
        id: "q_mc_1",
        type: "multiple-choice",
        prompt: "1 + 1 = ?",
        options: ["A. 1", "B. 2", "C. 3", "D. 4"],
        referenceAnswer: "B",
        hint: "基础加法",
        explanation: "1+1=2",
        points: 10,
      },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `q_sub_${i + 1}`,
        type: "short-answer" as const,
        prompt: `主观题 ${i + 1}：请解释概念 ${i + 1}`,
        referenceAnswer: `关键步骤A；关键步骤B；结论${i + 1}`,
        hint: "写出关键推导步骤",
        explanation: `解析 ${i + 1}`,
        points: 10,
      })),
      {
        id: "q_mc_2",
        type: "multiple-choice",
        prompt: "2 + 2 = ?",
        options: ["A. 2", "B. 3", "C. 4", "D. 5"],
        referenceAnswer: "C",
        hint: "基础加法",
        explanation: "2+2=4",
        points: 10,
      },
    ];

    const sessionId = "prac_conc_test_01";
    await rawDb
      .prepare(
        `INSERT INTO student_practice_sessions (id, school_id, student_user_id, subject, knowledge_point, title, questions_json, answers_json, max_score, status)
         VALUES (?, 'sch_triedu_01', 'usr_student_01', '数学', '并发判分测试', '并发判分专项练习', ?, '[]', 80, 'in_progress')`,
      )
      .bind(sessionId, JSON.stringify(questions))
      .run();

    let inFlight = 0;
    let maxInFlight = 0;
    let callCount = 0;

    const mockRegistry = {
      async chat(req: { messages: Array<{ role: string; content: string }> }) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const currentCall = ++callCount;
        const userMsg = req.messages.find((m) => m.role === "user")?.content ?? "";
        try {
          await new Promise((resolve) => setTimeout(resolve, 80));
          // Simulate 1 exception and 1 invalid/null JSON response; others succeed with 9 points
          if (userMsg.includes("主观题 2")) {
            throw new Error("Simulated upstream LLM timeout");
          }
          if (userMsg.includes("主观题 4")) {
            return {
              reply: "not-valid-json",
              provider: "openai",
              model: "gpt-test",
              sessionId: `s_${currentCall}`,
              usedFallback: false,
              usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, latencyMs: 80 },
            };
          }
          return {
            reply: JSON.stringify({
              isCorrect: true,
              scoreRatio: 0.9,
              feedback: "AI 语义判分：思路完整",
            }),
            provider: "openai",
            model: "gpt-test",
            sessionId: `s_${currentCall}`,
            usedFallback: false,
            usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, latencyMs: 80 },
          };
        } finally {
          inFlight -= 1;
        }
      },
    } as unknown as AIProviderRegistry;

    const answers = [
      { questionId: "q_mc_1", answer: "B" },
      { questionId: "q_sub_1", answer: "我认为思路是先分析条件再推导" },
      { questionId: "q_sub_2", answer: "关键步骤A和关键步骤B以及结论2" },
      { questionId: "q_sub_3", answer: "通过等价变换可得最终结论" },
      { questionId: "q_sub_4", answer: "关键步骤A和关键步骤B以及结论4" },
      { questionId: "q_sub_5", answer: "先化简再代入求解" },
      { questionId: "q_sub_6", answer: "利用定理证明即可" },
      { questionId: "q_mc_2", answer: "C" },
    ];

    const t0 = performance.now();
    const { session } = await studentSvc.submitPracticeSession(student.user, sessionId, answers, {
      registry: mockRegistry,
      provider: "openai",
      model: "gpt-test",
      locale: "zh-CN",
    });
    const elapsedMs = performance.now() - t0;

    // 6 subjective questions x 80ms = 480ms serial; with concurrency 4 => ceil(6/4)=2 waves => ~160ms
    expect(callCount).toBe(6);
    expect(maxInFlight).toBeLessThanOrEqual(PRACTICE_AI_GRADING_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(elapsedMs).toBeLessThan(350);

    // Order must match original questions strictly
    expect(session.answers.map((a) => a.questionId)).toEqual(questions.map((q) => q.id));

    // MC questions graded synchronously
    expect(session.answers[0].earnedPoints).toBe(10);
    expect(session.answers[7].earnedPoints).toBe(10);

    // AI-graded questions (q_sub_1, 3, 5, 6) get full 10 points (isCorrect: true) from mock AI
    for (const idx of [1, 3, 5, 6]) {
      expect(session.answers[idx].earnedPoints).toBe(10);
      expect(session.answers[idx].feedback).toContain("AI 语义判分");
    }

    // Failed/null questions (q_sub_2 at index 2, q_sub_4 at index 4) fell back to key-point grading without aborting batch
    expect(session.answers[2].earnedPoints).toBeGreaterThan(0);
    expect(session.answers[4].earnedPoints).toBeGreaterThan(0);

    // Total score equals sum of all answers
    const expectedTotal = session.answers.reduce((acc, a) => acc + a.earnedPoints, 0);
    expect(session.score).toBe(expectedTotal);
  });
});
