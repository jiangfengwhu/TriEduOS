import { afterEach, describe, expect, it } from "vitest";
import type {
  HomeSchoolThreadMessage,
  ParentChildHubResponse,
  ParentThreadsResponse,
  ParentWeeklyReportItem,
  TeacherThreadsResponse,
  ThreadMessagesResponse,
} from "../src/shared/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import { ParentCompanionHubService } from "../src/worker/services/parent-companion-hub";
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

describe("Phase 4: Parent Companion & Home-School Communication Hub (D1-backed)", () => {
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

  function authHeaders(token: string) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }

  async function bindParentToStudent(
    app: ReturnType<typeof createApp>,
    env: Env,
    studentToken: string,
    parentToken: string,
    relationship: "mother" | "father" | "guardian" = "mother",
  ): Promise<void> {
    const codeRes = await app.request(
      "/api/parent-links/codes",
      {
        method: "POST",
        headers: authHeaders(studentToken),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(codeRes.status).toBe(201);
    const { linkCode } = (await codeRes.json()) as { linkCode: { code: string } };

    const redeemRes = await app.request(
      "/api/parent-links/redeem",
      {
        method: "POST",
        headers: authHeaders(parentToken),
        body: JSON.stringify({ code: linkCode.code, relationship }),
      },
      env,
    );
    expect(redeemRes.status).toBe(200);
  }

  it("returns real D1-backed child performance overview, mistake mastery, timetable, notices, and unified timeline", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const parent = await loginDemo(app, env, "parent");

    const hubRes = await app.request(
      "/api/parent/children/usr_student_01/hub",
      {
        headers: authHeaders(parent.token),
      },
      env,
    );
    expect(hubRes.status).toBe(200);
    const hub = (await hubRes.json()) as ParentChildHubResponse;

    expect(hub.child.studentId).toBe("usr_student_01");
    expect(hub.enrolledClasses.length).toBeGreaterThanOrEqual(1);

    // Attendance summary matches seeded data (2 present, 1 late)
    expect(hub.attendanceSummary.total).toBe(3);
    expect(hub.attendanceSummary.present).toBe(2);
    expect(hub.attendanceSummary.late).toBe(1);
    expect(hub.attendanceRecords.length).toBe(3);

    // Assignments & graded feedback
    expect(hub.assignments.length).toBeGreaterThanOrEqual(3);
    expect(hub.assignmentSummary.graded).toBe(1);
    expect(hub.assignmentSummary.averageScore).toBe(94);
    const gradedAsg = hub.assignments.find((a) => a.id === "asg_01");
    expect(gradedAsg?.score).toBe(94);
    expect(gradedAsg?.feedback).toContain("思路清晰");

    // Mistake mastery summary (seeded 2 mistakes: 1 reviewing, 1 unmastered)
    expect(hub.mistakesSummary.total).toBe(2);
    expect(hub.mistakesSummary.reviewing).toBe(1);
    expect(hub.mistakesSummary.unmastered).toBe(1);
    expect(hub.mistakesSummary.bySubject.length).toBe(2);

    // Timetable & announcements
    expect(hub.timetable.length).toBeGreaterThanOrEqual(5);
    expect(hub.announcements.length).toBeGreaterThanOrEqual(2);

    // Unified chronological timeline combines attendance, grades, and announcements
    const eventTypes = new Set(hub.timeline.map((e) => e.type));
    expect(eventTypes.has("attendance")).toBe(true);
    expect(eventTypes.has("grade")).toBe(true);
    expect(eventTypes.has("announcement")).toBe(true);
    for (let i = 1; i < hub.timeline.length; i += 1) {
      expect(hub.timeline[i - 1].timestamp >= hub.timeline[i].timestamp).toBe(true);
    }
  });

  it("supports multi-child switching with isolated per-child data", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacher = await registerAndLogin(app, env, {
      email: "t.multi@test.edu",
      password: "Password123!",
      displayName: "张老师",
      role: "teacher",
    });
    const childA = await registerAndLogin(app, env, {
      email: "child.a@test.edu",
      password: "Password123!",
      displayName: "小明",
      role: "student",
    });
    const childB = await registerAndLogin(app, env, {
      email: "child.b@test.edu",
      password: "Password123!",
      displayName: "小红",
      role: "student",
    });
    const parent = await registerAndLogin(app, env, {
      email: "parent.multi@test.edu",
      password: "Password123!",
      displayName: "多孩家长",
      role: "parent",
    });

    // Teacher creates a class and enrolls childA only
    const clsRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ className: "七年级（1）班", gradeLevel: 7, subject: "数学" }),
      },
      env,
    );
    expect(clsRes.status).toBe(201);
    const { class: createdClass, inviteCode } = (await clsRes.json()) as {
      class: { id: string };
      inviteCode: { code: string };
    };

    const joinRes = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: authHeaders(childA.token),
        body: JSON.stringify({ code: inviteCode.code }),
      },
      env,
    );
    expect(joinRes.status).toBe(200);

    // Record attendance for childA
    const attRes = await app.request(
      `/api/classes/${createdClass.id}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-12-23",
          records: [{ studentUserId: childA.user.id, status: "present", noteZh: "表现优秀" }],
        }),
      },
      env,
    );
    expect(attRes.status).toBe(200);

    // Bind parent to both childA and childB
    await bindParentToStudent(app, env, childA.token, parent.token, "mother");
    await bindParentToStudent(app, env, childB.token, parent.token, "mother");

    const childrenRes = await app.request(
      "/api/parent/children",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(childrenRes.status).toBe(200);
    const { children } = (await childrenRes.json()) as { children: Array<{ studentId: string }> };
    expect(children.length).toBe(2);

    const hubA = (await (
      await app.request(`/api/parent/children/${childA.user.id}/hub`, {
        headers: authHeaders(parent.token),
      }, env)
    ).json()) as ParentChildHubResponse;
    const hubB = (await (
      await app.request(`/api/parent/children/${childB.user.id}/hub`, {
        headers: authHeaders(parent.token),
      }, env)
    ).json()) as ParentChildHubResponse;

    expect(hubA.attendanceSummary.total).toBe(1);
    expect(hubA.enrolledClasses.length).toBe(1);
    expect(hubB.attendanceSummary.total).toBe(0);
    expect(hubB.enrolledClasses.length).toBe(0);
  });

  it("generates, persists, lists, and retrieves AI weekly learning reports in zh-CN and en", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const parent = await loginDemo(app, env, "parent");

    // 1. Seeded report exists
    const initialListRes = await app.request(
      "/api/parent/children/usr_student_01/reports",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(initialListRes.status).toBe(200);
    const initialList = (await initialListRes.json()) as { reports: ParentWeeklyReportItem[] };
    expect(initialList.reports.length).toBe(1);
    expect(initialList.reports[0].id).toBe("pwr_demo_01");

    // 2. Generate a new English weekly report via mock AI provider
    const genEnRes = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "en",
          weekStart: "2026-12-17",
          weekEnd: "2026-12-23",
        }),
      },
      env,
    );
    expect(genEnRes.status).toBe(201);
    const { report: enReport } = (await genEnRes.json()) as { report: ParentWeeklyReportItem };
    expect(enReport.locale).toBe("en");
    expect(enReport.studentUserId).toBe("usr_student_01");
    expect(enReport.title).toContain("Weekly Learning Report");
    expect(enReport.highlights.length).toBeGreaterThan(0);
    expect(enReport.weakPoints.length).toBeGreaterThan(0);
    expect(enReport.studyHabits.length).toBeGreaterThan(0);
    expect(enReport.parentTips.length).toBeGreaterThan(0);
    expect(enReport.metricsSnapshot.averageScore).toBe(94);
    expect(enReport.metricsSnapshot.cumulativeTotalMistakes).toBe(2);

    // 3. Generate a zh-CN report
    const genZhRes = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
        }),
      },
      env,
    );
    expect(genZhRes.status).toBe(201);
    const { report: zhReport } = (await genZhRes.json()) as { report: ParentWeeklyReportItem };
    expect(zhReport.locale).toBe("zh-CN");
    expect(zhReport.title).toContain("学情周报");

    // 4. List returns all 3 reports & GET /:reportId retrieves individual report
    const listAfterRes = await app.request(
      "/api/parent/children/usr_student_01/reports",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(listAfterRes.status).toBe(200);
    const { reports } = (await listAfterRes.json()) as { reports: ParentWeeklyReportItem[] };
    expect(reports.length).toBe(3);

    const getSingleRes = await app.request(
      `/api/parent/children/usr_student_01/reports/${enReport.id}`,
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(getSingleRes.status).toBe(200);
    const { report: fetched } = (await getSingleRes.json()) as { report: ParentWeeklyReportItem };
    expect(fetched.id).toBe(enReport.id);
    expect(fetched.summary).toBe(enReport.summary);
  });

  it("supports two-way Home-School Messaging with unread counts and read receipts", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const parent = await loginDemo(app, env, "parent");
    const teacher = await loginDemo(app, env, "teacher");

    // 1. Parent lists eligible teachers for usr_student_01 (usr_teacher_01 + usr_teacher_02)
    const parentThreadsRes = await app.request(
      "/api/parent/children/usr_student_01/threads",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(parentThreadsRes.status).toBe(200);
    const parentThreads = (await parentThreadsRes.json()) as ParentThreadsResponse;
    expect(parentThreads.teachers.length).toBeGreaterThanOrEqual(2);
    const msLin = parentThreads.teachers.find((t) => t.teacherId === "usr_teacher_01");
    expect(msLin).toBeDefined();
    expect(msLin!.unreadCount).toBe(1); // seeded msg_01 from usr_teacher_01

    // 2. Parent opens thread -> marks incoming message as read
    const openParentRes = await app.request(
      "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(openParentRes.status).toBe(200);
    const openParent = (await openParentRes.json()) as ThreadMessagesResponse;
    expect(openParent.markedReadCount).toBe(1);
    expect(openParent.messages.length).toBeGreaterThanOrEqual(2);

    // 3. Parent sends a new message to usr_teacher_01
    const parentSendRes = await app.request(
      "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          subject: "周末物理实验咨询",
          body: "林老师您好，宇涵浮力实验报告需要补充哪些误差分析？",
        }),
      },
      env,
    );
    expect(parentSendRes.status).toBe(201);
    const { message: sentByParent } = (await parentSendRes.json()) as {
      message: HomeSchoolThreadMessage;
    };
    expect(sentByParent.senderId).toBe("usr_parent_01");
    expect(sentByParent.recipientId).toBe("usr_teacher_01");

    // 4. Teacher sees bound parent in /api/teacher/messages/threads with unread count
    const teacherThreadsRes = await app.request(
      "/api/teacher/messages/threads",
      { headers: authHeaders(teacher.token) },
      env,
    );
    expect(teacherThreadsRes.status).toBe(200);
    const teacherThreads = (await teacherThreadsRes.json()) as TeacherThreadsResponse;
    const parentContact = teacherThreads.contacts.find(
      (c) => c.parentId === "usr_parent_01" && c.studentId === "usr_student_01",
    );
    expect(parentContact).toBeDefined();
    expect(parentContact!.unreadCount).toBeGreaterThanOrEqual(1);

    // 5. Teacher reads thread -> marks parent's messages as read, then replies
    const openTeacherRes = await app.request(
      "/api/teacher/messages/threads/usr_student_01/usr_parent_01",
      { headers: authHeaders(teacher.token) },
      env,
    );
    expect(openTeacherRes.status).toBe(200);
    const openTeacher = (await openTeacherRes.json()) as ThreadMessagesResponse;
    expect(openTeacher.markedReadCount).toBeGreaterThanOrEqual(1);

    const teacherReplyRes = await app.request(
      "/api/teacher/messages/threads/usr_student_01/usr_parent_01",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          subject: "Re: 周末物理实验咨询",
          body: "家长您好，重点补充弹簧测力计读数误差与排开液体体积估算即可！",
        }),
      },
      env,
    );
    expect(teacherReplyRes.status).toBe(201);

    // 6. Parent now sees 1 unread message from teacher
    const parentThreadsAfter = (await (
      await app.request(
        "/api/parent/children/usr_student_01/threads",
        { headers: authHeaders(parent.token) },
        env,
      )
    ).json()) as ParentThreadsResponse;
    const msLinAfter = parentThreadsAfter.teachers.find((t) => t.teacherId === "usr_teacher_01");
    expect(msLinAfter?.unreadCount).toBe(1);
  });

  it("enforces strict 401 Unauthorized and 403 Forbidden ownership isolation boundaries", async () => {
    const app = createApp();
    const env = makeTestEnv();

    // 1. Unauthenticated requests -> 401
    for (const [method, url] of [
      ["GET", "/api/parent/children/usr_student_01/hub"],
      ["GET", "/api/parent/children/usr_student_01/reports"],
      ["POST", "/api/parent/children/usr_student_01/reports/generate"],
      ["GET", "/api/parent/children/usr_student_01/threads"],
      ["GET", "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages"],
      ["POST", "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages"],
      ["GET", "/api/teacher/messages/threads"],
      ["GET", "/api/teacher/messages/threads/usr_student_01/usr_parent_01"],
      ["POST", "/api/teacher/messages/threads/usr_student_01/usr_parent_01"],
    ] as const) {
      const res = await app.request(url, { method }, env);
      expect(res.status, `${method} ${url} should return 401`).toBe(401);
    }

    const demoParent = await loginDemo(app, env, "parent");
    const demoStudent = await loginDemo(app, env, "student");
    const demoTeacher = await loginDemo(app, env, "teacher");

    const unrelatedTeacher = await registerAndLogin(app, env, {
      email: "unrelated.teacher@test.edu",
      password: "Password123!",
      displayName: "外班老师",
      role: "teacher",
    });
    const unrelatedParent = await registerAndLogin(app, env, {
      email: "unrelated.parent@test.edu",
      password: "Password123!",
      displayName: "外班家长",
      role: "parent",
    });

    // 2. Wrong role -> 403
    expect(
      (
        await app.request(
          "/api/parent/children/usr_student_01/hub",
          { headers: authHeaders(demoStudent.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/parent/children/usr_student_01/reports",
          { headers: authHeaders(demoTeacher.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/teacher/messages/threads",
          { headers: authHeaders(demoParent.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/teacher/messages/threads",
          { headers: authHeaders(demoStudent.token) },
          env,
        )
      ).status,
    ).toBe(403);

    // 3. Parent cannot access unbound child (usr_student_02 is NOT linked to usr_parent_01) -> 403
    expect(
      (
        await app.request(
          "/api/parent/children/usr_student_02/hub",
          { headers: authHeaders(demoParent.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/parent/children/usr_student_02/reports/generate",
          {
            method: "POST",
            headers: authHeaders(demoParent.token),
            body: JSON.stringify({ provider: "mock" }),
          },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/parent/children/usr_student_02/threads",
          { headers: authHeaders(demoParent.token) },
          env,
        )
      ).status,
    ).toBe(403);

    // 4. Parent cannot view/message a teacher who does NOT teach their bound child's classes -> 403
    expect(
      (
        await app.request(
          `/api/parent/children/usr_student_01/threads/${unrelatedTeacher.user.id}/messages`,
          { headers: authHeaders(demoParent.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/parent/children/usr_student_01/threads/${unrelatedTeacher.user.id}/messages`,
          {
            method: "POST",
            headers: authHeaders(demoParent.token),
            body: JSON.stringify({ body: "Should be blocked" }),
          },
          env,
        )
      ).status,
    ).toBe(403);

    // 5. Unrelated teacher cannot view/message usr_parent_01 (doesn't teach usr_student_01) -> 403
    expect(
      (
        await app.request(
          "/api/teacher/messages/threads/usr_student_01/usr_parent_01",
          { headers: authHeaders(unrelatedTeacher.token) },
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          "/api/teacher/messages/threads/usr_student_01/usr_parent_01",
          {
            method: "POST",
            headers: authHeaders(unrelatedTeacher.token),
            body: JSON.stringify({ body: "Should be blocked" }),
          },
          env,
        )
      ).status,
    ).toBe(403);

    // 6. Teacher cannot message an UNBOUND parent for a student in their class -> 403
    expect(
      (
        await app.request(
          `/api/teacher/messages/threads/usr_student_01/${unrelatedParent.user.id}`,
          {
            method: "POST",
            headers: authHeaders(demoTeacher.token),
            body: JSON.stringify({ body: "Parent not linked to student" }),
          },
          env,
        )
      ).status,
    ).toBe(403);

    // 7. Teacher cannot filter /api/teacher/messages/threads by a class they do not own -> 403
    expect(
      (
        await app.request(
          "/api/teacher/messages/threads?classId=cls_mid_8a",
          { headers: authHeaders(unrelatedTeacher.token) },
          env,
        )
      ).status,
    ).toBe(403);
  });

  it("enforces INVALID_DATE_RANGE (400) and strictly filters weekly report metrics by selected period", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const parent = await loginDemo(app, env, "parent");

    // 1. Invalid date range (weekStart > weekEnd) -> 400 INVALID_DATE_RANGE
    const invalidRes = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          weekStart: "2026-12-25",
          weekEnd: "2026-12-10",
        }),
      },
      env,
    );
    expect(invalidRes.status).toBe(400);
    const invalidPayload = (await invalidRes.json()) as { error?: { code?: string } };
    expect(invalidPayload.error?.code).toBe("INVALID_DATE_RANGE");

    // 2. Empty period with zero records -> averageScore null, attendanceRecordsCount 0
    const emptyRes = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          weekStart: "2025-01-01",
          weekEnd: "2025-01-07",
        }),
      },
      env,
    );
    expect(emptyRes.status).toBe(201);
    const { report: emptyReport } = (await emptyRes.json()) as { report: ParentWeeklyReportItem };
    expect(emptyReport.metricsSnapshot.averageScore).toBeNull();
    expect(emptyReport.metricsSnapshot.attendanceRecordsCount).toBe(0);
    expect(emptyReport.metricsSnapshot.totalAssignments).toBe(0);
    expect(emptyReport.metricsSnapshot.completedAssignments).toBe(0);
    expect(emptyReport.metricsSnapshot.totalMistakes).toBe(0);

    // 3. Seed two distinct weeks with different scores & attendance to verify no cross-week bleed
    await env.DB!.prepare(
      `INSERT INTO attendance_records (id, class_id, student_user_id, record_date, status, note_zh, note_en, recorded_by)
       VALUES
         ('att_w1_01', 'cls_mid_8a', 'usr_student_01', '2026-11-03', 'present', '准时到校', 'On time', 'usr_teacher_01'),
         ('att_w1_02', 'cls_mid_8a', 'usr_student_01', '2026-11-04', 'absent', '病假缺勤', 'Sick absent', 'usr_teacher_01'),
         ('att_w2_01', 'cls_mid_8a', 'usr_student_01', '2026-11-10', 'present', '准时到校', 'On time', 'usr_teacher_01'),
         ('att_w2_02', 'cls_mid_8a', 'usr_student_01', '2026-11-11', 'present', '准时到校', 'On time', 'usr_teacher_01')`,
    ).run();

    await env.DB!.prepare(
      `INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status)
       VALUES
         ('asg_w1_01', 'crs_phys_8a', 'cls_mid_8a', 'usr_teacher_01', '第一周力学测验', 'Week 1 Mechanics Quiz', 'quiz', '2026-11-05T12:00:00Z', 100, 'published'),
         ('asg_w2_01', 'crs_phys_8a', 'cls_mid_8a', 'usr_teacher_01', '第二周电学测验', 'Week 2 Electricity Quiz', 'quiz', '2026-11-12T12:00:00Z', 100, 'published')`,
    ).run();

    await env.DB!.prepare(
      `INSERT INTO submissions (id, assignment_id, student_user_id, status, score, submitted_at, graded_at)
       VALUES
         ('sub_w1_01', 'asg_w1_01', 'usr_student_01', 'graded', 70, '2026-11-05T10:00:00Z', '2026-11-05T15:00:00Z'),
         ('sub_w2_01', 'asg_w2_01', 'usr_student_01', 'graded', 96, '2026-11-12T10:00:00Z', '2026-11-12T15:00:00Z')`,
    ).run();

    const w1Res = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          weekStart: "2026-11-02",
          weekEnd: "2026-11-08",
        }),
      },
      env,
    );
    expect(w1Res.status).toBe(201);
    const { report: w1Report } = (await w1Res.json()) as { report: ParentWeeklyReportItem };
    expect(w1Report.metricsSnapshot.attendanceRecordsCount).toBe(2);
    expect(w1Report.metricsSnapshot.attendanceRate).toBe(50);
    expect(w1Report.metricsSnapshot.averageScore).toBe(70);
    expect(w1Report.metricsSnapshot.completedAssignments).toBe(1);

    const w2Res = await app.request(
      "/api/parent/children/usr_student_01/reports/generate",
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          provider: "mock",
          locale: "zh-CN",
          weekStart: "2026-11-09",
          weekEnd: "2026-11-15",
        }),
      },
      env,
    );
    expect(w2Res.status).toBe(201);
    const { report: w2Report } = (await w2Res.json()) as { report: ParentWeeklyReportItem };
    expect(w2Report.metricsSnapshot.attendanceRecordsCount).toBe(2);
    expect(w2Report.metricsSnapshot.attendanceRate).toBe(100);
    expect(w2Report.metricsSnapshot.averageScore).toBe(96);
    expect(w2Report.metricsSnapshot.previousPeriod).toBeDefined();
    expect(w2Report.metricsSnapshot.previousPeriod?.attendanceRate).toBe(50);
    expect(w2Report.metricsSnapshot.previousPeriod?.averageScore).toBe(70);
  });

  it("exposes overdue assignment alerts with actionHint in timeline and weakItems in mistake drill-down", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const parent = await loginDemo(app, env, "parent");

    // Seed an overdue unsubmitted assignment
    await env.DB!.prepare(
      `INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status)
       VALUES ('asg_overdue_test', 'crs_phys_8a', 'cls_mid_8a', 'usr_teacher_01', '已逾期压强练习', 'Overdue Pressure Drill', 'homework', '2026-01-10T12:00:00Z', 100, 'published')`,
    ).run();

    const hubRes = await app.request(
      "/api/parent/children/usr_student_01/hub",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(hubRes.status).toBe(200);
    const hub = (await hubRes.json()) as ParentChildHubResponse;

    const overdueEvent = hub.timeline.find((ev) => ev.actionHint === "overdue");
    expect(overdueEvent).toBeDefined();
    expect(overdueEvent?.tone).toBe("rose");
    expect(overdueEvent?.classId).toBe("cls_mid_8a");

    // Verify mistake subject drill-down includes weakItems for unmastered/reviewing mistakes
    const subjectWithWeak = hub.mistakesSummary.bySubject.find(
      (s) => (s.weakItems?.length ?? 0) > 0,
    );
    expect(subjectWithWeak).toBeDefined();
    expect(subjectWithWeak!.weakItems![0].knowledgePoint.length).toBeGreaterThan(0);
  });

  it("tracks multi-message unread counts and deducts markedReadCount accurately", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const parent = await loginDemo(app, env, "parent");
    const teacher = await loginDemo(app, env, "teacher");

    // Clear initial unread by opening thread once
    await app.request(
      "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages",
      { headers: authHeaders(parent.token) },
      env,
    );

    // Teacher sends 2 new messages
    for (let i = 1; i <= 2; i++) {
      const sendRes = await app.request(
        "/api/teacher/messages/threads/usr_student_01/usr_parent_01",
        {
          method: "POST",
          headers: authHeaders(teacher.token),
          body: JSON.stringify({
            subject: `跟进通知 ${i}`,
            body: `第 ${i} 条家校跟进消息`,
          }),
        },
        env,
      );
      expect(sendRes.status).toBe(201);
    }

    const beforeRead = (await (
      await app.request(
        "/api/parent/children/usr_student_01/threads",
        { headers: authHeaders(parent.token) },
        env,
      )
    ).json()) as ParentThreadsResponse;
    expect(beforeRead.totalUnread).toBe(2);

    const openRes = await app.request(
      "/api/parent/children/usr_student_01/threads/usr_teacher_01/messages",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as ThreadMessagesResponse;
    expect(opened.markedReadCount).toBe(2);

    const afterRead = (await (
      await app.request(
        "/api/parent/children/usr_student_01/threads",
        { headers: authHeaders(parent.token) },
        env,
      )
    ).json()) as ParentThreadsResponse;
    expect(afterRead.totalUnread).toBe(0);
  });

  it("eliminates N+1 queries in listTeacherThreads and listParentThreads with 26+ pairs and preserves unread, recalled, and tie-breaking semantics", async () => {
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

    const teacher = await loginDemo(app, env, "teacher");
    const parent = await loginDemo(app, env, "parent");

    // Seed 26 student-parent pairs in cls_mid_8a with unread, recalled, and same-timestamp messages
    for (let i = 1; i <= 26; i++) {
      const sid = `usr_n1_stu_${i}`;
      const pid = `usr_n1_par_${i}`;
      await rawDb
        .prepare(
          `INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, 'student')`,
        )
        .bind(sid, `n1.stu.${i}@school.edu`, `N1学生${i}`, `N1 Student ${i}`)
        .run();
      await rawDb
        .prepare(
          `INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
           VALUES (?, 'sch_triedu_01', ?, ?, ?, 'parent')`,
        )
        .bind(pid, `n1.par.${i}@school.edu`, `N1家长${i}`, `N1 Parent ${i}`)
        .run();
      await rawDb
        .prepare("INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES (?, 'cls_mid_8a', ?)")
        .bind(`enr_n1_${i}`, sid)
        .run();
      await rawDb
        .prepare(
          "INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES (?, ?, ?, 'guardian')",
        )
        .bind(`lnk_n1_${i}`, pid, sid)
        .run();

      const body = i === 1 ? "A".repeat(120) : `来自家长 ${i} 的消息`;
      const recalledAt = i === 2 ? "2026-04-10T10:00:00Z" : null;
      await rawDb
        .prepare(
          `INSERT INTO home_school_messages
             (id, school_id, sender_user_id, recipient_user_id, student_user_id, subject, body, read_at, recalled_at, created_at)
           VALUES (?, 'sch_triedu_01', ?, 'usr_teacher_01', ?, '咨询', ?, NULL, ?, ?)`,
        )
        .bind(`msg_n1_${i}_a`, pid, sid, body, recalledAt, `2026-04-10T10:${String(i).padStart(2, "0")}:00Z`)
        .run();

      // Pair 3: add a second message with identical created_at to verify id DESC tie-breaking
      if (i === 3) {
        await rawDb
          .prepare(
            `INSERT INTO home_school_messages
               (id, school_id, sender_user_id, recipient_user_id, student_user_id, subject, body, read_at, created_at)
             VALUES ('msg_n1_3_z', 'sch_triedu_01', ?, 'usr_teacher_01', ?, '咨询', '同秒最新消息', NULL, '2026-04-10T10:03:00Z')`,
          )
          .bind(pid, sid)
          .run();
      }
    }

    metrics.reset();
    const tRes = await app.request(
      "/api/teacher/messages/threads",
      { headers: authHeaders(teacher.token) },
      env,
    );
    expect(tRes.status).toBe(200);
    const tData = (await tRes.json()) as TeacherThreadsResponse;
    expect(tData.contacts.length).toBeGreaterThanOrEqual(27);
    // Constant D1 round-trips (auth + classes + pairs + 1 db.batch) — never O(N)
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    expect(metrics.executedSqls.length).toBeLessThanOrEqual(8);

    const thread1 = tData.contacts.find((t) => t.studentId === "usr_n1_stu_1");
    expect(thread1?.unreadCount).toBe(1);
    expect(thread1?.lastMessagePreview?.length).toBe(80);

    const thread2 = tData.contacts.find((t) => t.studentId === "usr_n1_stu_2");
    expect(thread2?.lastMessagePreview).toBe("[已撤回 / Recalled]");

    const thread3 = tData.contacts.find((t) => t.studentId === "usr_n1_stu_3");
    expect(thread3?.unreadCount).toBe(2);
    expect(thread3?.lastMessagePreview).toBe("同秒最新消息");

    // Parent threads also uses db.batch() with constant queries
    metrics.reset();
    const pRes = await app.request(
      "/api/parent/children/usr_student_01/threads",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(pRes.status).toBe(200);
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    expect(metrics.executedSqls.length).toBeLessThanOrEqual(8);
  });

  it("batches getChildHub with exact grouped mistake stats and provides lightweight getChildAiContextSummary matching hub metrics", async () => {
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

    const parent = await loginDemo(app, env, "parent");

    // Seed 65 mastered mistakes and 10 unmastered mistakes for usr_student_01
    for (let i = 0; i < 65; i++) {
      await rawDb
        .prepare(
          `INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status)
           VALUES (?, 'sch_triedu_01', 'usr_student_01', '数学', '已掌握知识点', ?, 'mastered')`,
        )
        .bind(`mst_child_m_${i}`, `Mastered Q ${i}`)
        .run();
    }
    for (let i = 0; i < 10; i++) {
      await rawDb
        .prepare(
          `INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status)
           VALUES (?, 'sch_triedu_01', 'usr_student_01', '物理', '浮力综合', ?, 'unmastered')`,
        )
        .bind(`mst_child_u_${i}`, `Unmastered Q ${i}`)
        .run();
    }

    metrics.reset();
    const hubRes = await app.request(
      "/api/parent/children/usr_student_01/hub",
      { headers: authHeaders(parent.token) },
      env,
    );
    expect(hubRes.status).toBe(200);
    const hub = (await hubRes.json()) as ParentChildHubResponse;
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    expect(hub.mistakesSummary.mastered).toBeGreaterThanOrEqual(65);
    expect(hub.mistakesSummary.unmastered).toBeGreaterThanOrEqual(10);
    expect(hub.mistakesSummary.total).toBe(
      hub.mistakesSummary.mastered + hub.mistakesSummary.reviewing + hub.mistakesSummary.unmastered,
    );
    expect(
      hub.mistakesSummary.bySubject.some(
        (s) => s.subject === "物理" && (s.weakItems ?? []).some((w) => w.knowledgePoint === "浮力综合"),
      ),
    ).toBe(true);
    expect(
      hub.mistakesSummary.bySubject
        .flatMap((s) => s.weakItems ?? [])
        .every((w) => w.masteryStatus === "unmastered" || w.masteryStatus === "reviewing"),
    ).toBe(true);

    // Verify getChildAiContextSummary skips timetable, announcements, weekly reports, and ai_feedback_json
    const svc = new ParentCompanionHubService(db);
    metrics.reset();
    const summary = await svc.getChildAiContextSummary(
      {
        id: parent.user.id,
        schoolId: "sch_triedu_01",
        email: parent.user.email,
        displayName: parent.user.displayName,
        displayNameEn: parent.user.displayName,
        role: "parent",
        preferredLocale: "zh-CN",
      },
      "usr_student_01",
    );
    expect(metrics.batchCalls).toBeGreaterThanOrEqual(1);
    for (const forbidden of [
      "class_timetable_slots",
      "announcements",
      "parent_weekly_reports",
      "ai_feedback_json",
    ]) {
      expect(
        metrics.executedSqls.some((s) => s.includes(forbidden)),
        `getChildAiContextSummary should not query ${forbidden}`,
      ).toBe(false);
    }

    // Exact metric parity with getChildHub
    expect(summary.displayName).toBe(hub.child.displayName);
    expect(summary.className).toBe(hub.child.className);
    expect(summary.attendanceRate).toBe(hub.attendanceSummary.rate);
    expect(summary.averageScore).toBe(hub.assignmentSummary.averageScore);
    expect(summary.completedAssignments).toBe(hub.assignmentSummary.completed);
    expect(summary.totalAssignments).toBe(hub.assignmentSummary.total);
    const hubWeakPoints = hub.mistakesSummary.bySubject
      .flatMap((s) => (s.weakItems ?? []).map((w) => `${s.subject}: ${w.knowledgePoint}`));
    expect(summary.weakPoints.every((kp) => hubWeakPoints.includes(kp))).toBe(true);
    expect(summary.weakPoints).toContain("物理: 浮力综合");
  });
});
