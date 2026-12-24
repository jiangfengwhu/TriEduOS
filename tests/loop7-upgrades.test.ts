import { readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { generateQrSvgData } from "../src/client/lib/qrcode";
import {
  DEFAULT_PERIOD_TEMPLATES,
  detectBatchTimetableConflicts,
  detectTimetableSlotConflicts,
  recommendAvailableSlots,
  solveTimetableHeuristic,
  type AutoScheduleLessonDemand,
  type BlockedTimeWindow,
  type TimetableSlotLike,
} from "../src/shared/timetable-engine";
import type {
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  BatchImportClassStudentsResponse,
  ClassInviteCodeInfo,
  RemindMissingSubmissionsResponse,
  SubmissionItem,
  TeacherQuotaAllocationResult,
  TimetableBulkSaveResponse,
  TimetableConflict,
  TimetableSlot,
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

describe("Loop 7 Combined Upgrade (5 Rank-1 Features, D1-backed)", () => {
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

  // ==================== Feature 1: Class Roster & Invite Code ====================
  it("1. supports invite code controls, student removal preserving history, CSV batch import, and pure-SVG QR", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Verify pure-TS QR SVG generation
    const qrData = generateQrSvgData("https://297782.xyz/?joinCode=DEMO8A");
    expect(qrData.size).toBeGreaterThan(21);
    expect(qrData.pathD.length).toBeGreaterThan(50);

    // Pause invite code on cls_mid_8a
    const pauseRes = await app.request(
      "/api/classes/cls_mid_8a/invite-code",
      {
        method: "PATCH",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ isActive: false, maxUses: 5 }),
      },
      env,
    );
    expect(pauseRes.status).toBe(200);
    const pauseBody = (await pauseRes.json()) as { inviteCode: ClassInviteCodeInfo };
    expect(pauseBody.inviteCode.isActive).toBe(false);
    expect(pauseBody.inviteCode.maxUses).toBe(5);

    // Register a brand-new student in the same school to test joining paused vs active code
    const regRes = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "loop7.newstudent@triedu.local",
          password: "Password123!",
          displayName: "Loop7 New Student",
          role: "student",
        }),
      },
      env,
    );
    expect(regRes.status).toBe(201);
    const newStudent = (await regRes.json()) as AuthResponse;

    // Joining a paused invite code should fail
    const joinPausedRes = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: authHeaders(newStudent.token),
        body: JSON.stringify({ code: pauseBody.inviteCode.code }),
      },
      env,
    );
    expect(joinPausedRes.status).toBe(404);

    // Re-activate invite code
    const reactivateRes = await app.request(
      "/api/classes/cls_mid_8a/invite-code",
      {
        method: "PATCH",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ isActive: true, maxUses: 50 }),
      },
      env,
    );
    expect(reactivateRes.status).toBe(200);

    // CSV Batch Import: 1 new same-school student, 1 already enrolled, 1 not found
    const importRes = await app.request(
      "/api/classes/cls_mid_8a/students/import",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          emails: [
            "loop7.newstudent@triedu.local",
            student.user.email,
            "nonexistent.ghost@triedu.local",
          ],
        }),
      },
      env,
    );
    expect(importRes.status).toBe(200);
    const importBody = (await importRes.json()) as BatchImportClassStudentsResponse;
    expect(importBody.added.length).toBe(1);
    expect(importBody.alreadyEnrolled).toContain(student.user.email);
    expect(importBody.notFound).toContain("nonexistent.ghost@triedu.local");

    // Remove the newly imported student from the class
    const removeRes = await app.request(
      `/api/classes/cls_mid_8a/students/${encodeURIComponent(newStudent.user.id)}`,
      {
        method: "DELETE",
        headers: authHeaders(teacher.token, false),
      },
      env,
    );
    expect(removeRes.status).toBe(200);

    // Non-teacher (student) cannot remove students -> 403
    const forbiddenRemove = await app.request(
      `/api/classes/cls_mid_8a/students/${encodeURIComponent(student.user.id)}`,
      {
        method: "DELETE",
        headers: authHeaders(student.token, false),
      },
      env,
    );
    expect(forbiddenRemove.status).toBe(403);
  });

  // ==================== Feature 2: Submission Revision State Machine ====================
  it("2. enforces submit -> unsubmit -> return for revision -> resubmit (revisionCount++) -> graded unsubmit block", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // Create an assignment
    const asgRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "订正流测试作业",
          titleEn: "Revision Flow Homework",
          subject: "Math",
          dueAt: "2099-12-31T23:59:59.000Z",
          status: "published",
        }),
      },
      env,
    );
    expect(asgRes.status).toBe(201);
    const { assignment } = (await asgRes.json()) as { assignment: { id: string } };

    // Student submits
    const submit1 = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "First draft answer" }),
      },
      env,
    );
    expect([200, 201]).toContain(submit1.status);
    const { submission: sub1 } = (await submit1.json()) as { submission: SubmissionItem };
    expect(sub1.status).toBe("submitted");

    // Student unsubmits before grading
    const unsubmitRes = await app.request(
      `/api/student/assignments/${assignment.id}/unsubmit`,
      {
        method: "POST",
        headers: authHeaders(student.token, false),
      },
      env,
    );
    expect(unsubmitRes.status).toBe(200);
    const { submission: unsub } = (await unsubmitRes.json()) as { submission: SubmissionItem };
    expect(unsub.status).toBe("pending");

    // Student submits again
    const submit2 = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "Second draft answer" }),
      },
      env,
    );
    expect([200, 201]).toContain(submit2.status);

    // Teacher returns for revision
    const returnRes = await app.request(
      `/api/submissions/${sub1.id}/return`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ reason: "Please show intermediate algebra steps." }),
      },
      env,
    );
    expect(returnRes.status).toBe(200);
    const { submission: returnedSub } = (await returnRes.json()) as { submission: SubmissionItem };
    expect(returnedSub.status).toBe("returned");
    expect(returnedSub.returnReason).toContain("intermediate algebra steps");
    expect(returnedSub.returnedAt).toBeTruthy();

    // Student resubmits on returned -> revisionCount increments
    const submit3 = await app.request(
      `/api/assignments/${assignment.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "Revised answer with full steps." }),
      },
      env,
    );
    expect([200, 201]).toContain(submit3.status);
    const { submission: revisedSub } = (await submit3.json()) as { submission: SubmissionItem };
    expect(revisedSub.status).toBe("submitted");
    expect(revisedSub.revisionCount).toBe(1);

    // Teacher grades submission
    const gradeRes = await app.request(
      `/api/submissions/${sub1.id}/grade`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ score: 95, feedback: "订正得很棒！" }),
      },
      env,
    );
    expect(gradeRes.status).toBe(200);

    // Student attempting to unsubmit a graded submission -> 400 CANNOT_UNSUBMIT
    const blockedUnsubmit = await app.request(
      `/api/student/assignments/${assignment.id}/unsubmit`,
      {
        method: "POST",
        headers: authHeaders(student.token, false),
      },
      env,
    );
    expect(blockedUnsubmit.status).toBe(409);
    const errBody = (await blockedUnsubmit.json()) as { error?: { code?: string } };
    expect(["ALREADY_GRADED", "CANNOT_UNSUBMIT"]).toContain(errBody.error?.code);
  });

  // ==================== Feature 3: Assignment Workflow Efficiency ====================
  it("3. supports scheduled publishAt gating, multi-class creation, cross-class clone, and remind-missing dedup", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");

    // 1. Scheduled publish in the future
    const futureIso = "2099-06-01T08:00:00.000Z";
    const schedRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "定时发布测试作业",
          titleEn: "Scheduled Homework",
          subject: "Math",
          dueAt: "2099-12-31T23:59:59.000Z",
          status: "published",
          publishAt: futureIso,
        }),
      },
      env,
    );
    expect(schedRes.status).toBe(201);
    const { assignment: schedAsg } = (await schedRes.json()) as {
      assignment: { id: string; publishAt: string | null };
    };
    expect(schedAsg.publishAt).toBe(futureIso);

    // Student cannot see scheduled assignment in hub or submit to it
    const hubBefore = await app.request("/api/student/hub", {
      headers: authHeaders(student.token, false),
    }, env);
    expect(hubBefore.status).toBe(200);
    const hubBeforeData = (await hubBefore.json()) as { assignments: Array<{ id: string }> };
    expect(hubBeforeData.assignments.some((a) => a.id === schedAsg.id)).toBe(false);

    const earlySubmit = await app.request(
      `/api/assignments/${schedAsg.id}/submit`,
      {
        method: "POST",
        headers: authHeaders(student.token),
        body: JSON.stringify({ content: "Too early!" }),
      },
      env,
    );
    expect(earlySubmit.status).toBe(400);

    // Publish Now (clear publishAt)
    const publishNowRes = await app.request(
      `/api/assignments/${schedAsg.id}`,
      {
        method: "PUT",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ status: "published", publishAt: null }),
      },
      env,
    );
    expect(publishNowRes.status).toBe(200);

    // Now visible to student
    const hubAfter = await app.request("/api/student/hub", {
      headers: authHeaders(student.token, false),
    }, env);
    const hubAfterData = (await hubAfter.json()) as { assignments: Array<{ id: string }> };
    expect(hubAfterData.assignments.some((a) => a.id === schedAsg.id)).toBe(true);

    // 2. Multi-class creation + cross-class clone
    const cls2Res = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          stage: "middle",
          gradeLevel: 8,
          className: "八年级2班",
          classNameEn: "Grade 8 Class 2",
          subject: "Math",
        }),
      },
      env,
    );
    expect(cls2Res.status).toBe(201);
    const { class: cls2 } = (await cls2Res.json()) as { class: { id: string } };

    const multiRes = await app.request(
      "/api/classes/cls_mid_8a/assignments",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "多班联动测试",
          titleEn: "Multi-class Homework",
          subject: "Math",
          dueAt: "2099-12-31T23:59:59.000Z",
          status: "published",
          targetClassIds: ["cls_mid_8a", cls2.id],
        }),
      },
      env,
    );
    expect(multiRes.status).toBe(201);
    const multiBody = (await multiRes.json()) as { createdAssignments?: Array<{ id: string }> };
    expect(multiBody.createdAssignments?.length).toBe(2);

    const cloneRes = await app.request(
      `/api/assignments/${schedAsg.id}/clone`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetClassIds: [cls2.id] }),
      },
      env,
    );
    expect(cloneRes.status).toBe(201);
    const cloneBody = (await cloneRes.json()) as { assignments: Array<{ classId: string }> };
    expect(cloneBody.assignments.length).toBe(1);
    expect(cloneBody.assignments[0].classId).toBe(cls2.id);

    // 3. One-click remind missing students (with 12h dedup)
    const remind1 = await app.request(
      `/api/assignments/${schedAsg.id}/remind-missing`,
      {
        method: "POST",
        headers: authHeaders(teacher.token, false),
      },
      env,
    );
    expect(remind1.status).toBe(200);
    const remind1Body = (await remind1.json()) as RemindMissingSubmissionsResponse;
    expect(remind1Body.remindedStudents).toBeGreaterThanOrEqual(1);

    const remind2 = await app.request(
      `/api/assignments/${schedAsg.id}/remind-missing`,
      {
        method: "POST",
        headers: authHeaders(teacher.token, false),
      },
      env,
    );
    expect(remind2.status).toBe(200);
    const remind2Body = (await remind2.json()) as RemindMissingSubmissionsResponse;
    expect(remind2Body.remindedStudents).toBe(0);
    expect(remind2Body.alreadyRemindedCount).toBeGreaterThanOrEqual(1);
  });

  // ==================== Feature 4: Announcements Attachments, Non-Destructive Edit & Remind ====================
  it("4. supports announcement attachment metadata, non-destructive PATCH preserving receipts, and 5-min remind cooldown", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");
    const parent = await loginDemo(app, env, "parent");

    // Create announcement with attachment
    const createRes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId: "cls_mid_8a",
          titleZh: "期中家长会通知",
          titleEn: "Midterm Parent Meeting",
          bodyZh: "请查看附件中的议程安排。",
          bodyEn: "Please review the attached agenda.",
          attachmentKey: "announcements/2026/agenda.pdf",
          attachmentName: "agenda.pdf",
          attachmentMime: "application/pdf",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { announcement } = (await createRes.json()) as { announcement: AnnouncementItem };
    expect(announcement.attachmentName).toBe("agenda.pdf");

    // Remind unread parents BEFORE parent acknowledges -> succeeds
    const remindRes1 = await app.request(
      `/api/announcements/${announcement.id}/remind`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(remindRes1.status).toBe(200);

    // Immediate second remind -> 429 REMIND_COOLDOWN
    const remindRes2 = await app.request(
      `/api/announcements/${announcement.id}/remind`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(remindRes2.status).toBe(429);
    const cooldownErr = (await remindRes2.json()) as { error?: { code?: string } };
    expect(cooldownErr.error?.code).toBe("REMIND_COOLDOWN");

    // Parent acknowledges announcement
    const ackRes = await app.request(
      `/api/announcements/${announcement.id}/acknowledge`,
      {
        method: "POST",
        headers: authHeaders(parent.token, false),
      },
      env,
    );
    expect(ackRes.status).toBe(200);

    // Non-destructive edit (PATCH) sets updatedAt and preserves receipts
    const patchRes = await app.request(
      `/api/announcements/${announcement.id}`,
      {
        method: "PATCH",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          titleZh: "期中家长会通知（时间更新）",
          bodyZh: "时间调整至周五下午3点，附件不变。",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const { announcement: edited } = (await patchRes.json()) as { announcement: AnnouncementItem };
    expect(edited.titleZh).toContain("时间更新");
    expect(edited.updatedAt).toBeTruthy();
    expect(edited.attachmentName).toBe("agenda.pdf");

    // Verify receipt was preserved after PATCH
    const receiptsRes = await app.request(
      `/api/announcements/${announcement.id}/receipts`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(receiptsRes.status).toBe(200);
    const receipts = (await receiptsRes.json()) as AnnouncementReceiptsResponse;
    expect(receipts.acknowledgedCount).toBe(1);
  });

  // ==================== Feature 5: Smart Timetable, 3D Conflict Engine, Heuristic Solver & YALPS ====================
  it("5. detects 3D conflicts (409), supports school views & atomic bulk save, solves 30-class schedule < 3s with 0 hard conflicts, and runs YALPS MIT solver", async () => {
    const app = createApp();
    const env = makeTestEnv();
    const teacher = await loginDemo(app, env, "teacher");

    // 1. Create a slot on Mon 16:00-16:45 Room-305
    const slot1Res = await app.request(
      "/api/classes/cls_mid_8a/timetable",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          dayOfWeek: "Mon",
          periodLabel: "P7",
          startTime: "16:00",
          endTime: "16:45",
          subject: "Physics",
          room: "Room-305",
        }),
      },
      env,
    );
    expect(slot1Res.status).toBe(201);

    // 2. Overlapping slot on the same class/teacher/room -> 409 TIMETABLE_CONFLICT
    const conflictRes = await app.request(
      "/api/classes/cls_mid_8a/timetable",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          dayOfWeek: "Mon",
          periodLabel: "P7-dup",
          startTime: "16:15",
          endTime: "17:00",
          subject: "Chemistry",
          room: "Room-305",
        }),
      },
      env,
    );
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as {
      error?: {
        code?: string;
        conflicts?: Array<{ type: string }>;
      };
    };
    expect(conflictBody.error?.code).toBe("TIMETABLE_CONFLICT");
    expect(conflictBody.error?.conflicts?.length).toBeGreaterThanOrEqual(1);

    // Pure-TS client detector & slot recommender match backend
    const schoolRes = await app.request(
      "/api/school/timetable",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(schoolRes.status).toBe(200);
    const schoolBody = (await schoolRes.json()) as {
      slots: TimetableSlot[];
      teachers: string[];
      rooms: string[];
    };
    expect(schoolBody.slots.length).toBeGreaterThanOrEqual(1);

    const localConflicts = detectTimetableSlotConflicts(
      {
        classId: "cls_mid_8a",
        teacherUserId: teacher.user.id,
        dayOfWeek: "Mon",
        startTime: "16:15",
        endTime: "17:00",
        subject: "Chemistry",
        room: "Room-305",
      },
      schoolBody.slots,
    );
    expect(localConflicts.length).toBeGreaterThanOrEqual(1);

    const suggestions = recommendAvailableSlots(
      {
        classId: "cls_mid_8a",
        teacherUserId: teacher.user.id,
        room: "Room-305",
      },
      schoolBody.slots,
    );
    expect(suggestions.length).toBeGreaterThan(0);

    // 3. Atomic bulk save
    const bulkRes = await app.request(
      "/api/school/timetable/bulk",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          replaceClassIds: ["cls_mid_8a"],
          slots: [
            {
              classId: "cls_mid_8a",
              dayOfWeek: "Mon",
              periodLabel: "P1",
              startTime: "08:00",
              endTime: "08:45",
              subject: "Math",
              room: "Room-101",
            },
            {
              classId: "cls_mid_8a",
              dayOfWeek: "Tue",
              periodLabel: "P1",
              startTime: "08:00",
              endTime: "08:45",
              subject: "English",
              room: "Room-101",
            },
          ],
        }),
      },
      env,
    );
    expect([200, 201]).toContain(bulkRes.status);
    const bulkBody = (await bulkRes.json()) as TimetableBulkSaveResponse;
    expect(bulkBody.savedCount).toBe(2);

    // 4. YALPS MIT LP teacher quota allocation endpoint
    const quotaRes = await app.request(
      "/api/school/timetable/allocate-quotas",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          teachers: [
            { teacherId: "t1", teacherName: "Ms. Lin", maxWeeklyPeriods: 10, preferredSubjects: ["Math"] },
            { teacherId: "t2", teacherName: "Mr. Chen", maxWeeklyPeriods: 10, preferredSubjects: ["English"] },
          ],
          requirements: [
            { classId: "c1", subject: "Math", weeklyPeriods: 5, eligibleTeacherIds: ["t1", "t2"] },
            { classId: "c1", subject: "English", weeklyPeriods: 4, eligibleTeacherIds: ["t1", "t2"] },
          ],
        }),
      },
      env,
    );
    expect(quotaRes.status).toBe(200);
    const quotaBody = (await quotaRes.json()) as TeacherQuotaAllocationResult;
    expect(quotaBody.feasible).toBe(true);
    expect(quotaBody.assignments.length).toBe(2);

    // 5. 30-class × 30-period heuristic solver benchmark (< 3000ms, 0 hard conflicts, soft score improves or holds)
    const demands: AutoScheduleLessonDemand[] = [];
    const subjects = ["Math", "Chinese", "English", "Physics", "History", "Art"];
    for (let c = 0; c < 30; c++) {
      for (let s = 0; s < 6; s++) {
        demands.push({
          classId: `bench_class_${c + 1}`,
          className: `Class ${c + 1}`,
          subject: subjects[s],
          teacherUserId: `bench_teacher_${s}_${Math.floor(c / 3)}`,
          room: `Room-${c + 1}`,
          weeklyPeriods: 5,
        });
      }
    }
    const solveResult = solveTimetableHeuristic({
      demands,
      days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      periods: [...DEFAULT_PERIOD_TEMPLATES],
      maxLocalSearchIterations: 600,
      seed: 12345,
    });
    expect(solveResult.slots.length).toBe(900);
    expect(solveResult.finalScore.hardScore).toBe(0);
    // Lexicographic HardSoftScore strictly improves or maintains score
    const improvedOrEqual =
      solveResult.finalScore.hardScore > solveResult.initialScore.hardScore ||
      (solveResult.finalScore.hardScore === solveResult.initialScore.hardScore &&
        solveResult.finalScore.softScore >= solveResult.initialScore.softScore);
    expect(improvedOrEqual).toBe(true);
    expect(solveResult.durationMs).toBeLessThan(3000);

    // 6. License compliance verification: yalps is MIT and no GPL/AGPL dependency added
    const rootPkg = JSON.parse(
      readFileSync(path.resolve(process.cwd(), "package.json"), "utf-8"),
    ) as { dependencies?: Record<string, string> };
    expect(rootPkg.dependencies?.yalps).toBeTruthy();
    const yalpsPkg = JSON.parse(
      readFileSync(path.resolve(process.cwd(), "node_modules/yalps/package.json"), "utf-8"),
    ) as { license?: string };
    expect(yalpsPkg.license).toBe("MIT");
  });

  it("6. detectBatchTimetableConflicts matches legacy pairwise scan across class/teacher/room/blocked/id/invalid-time cases", () => {
    const legacyDetectBatch = (
      incomingSlots: readonly TimetableSlotLike[],
      untouchedExistingSlots: readonly TimetableSlotLike[] = [],
      blockedWindows?: readonly BlockedTimeWindow[],
    ): TimetableConflict[] => {
      const all: TimetableConflict[] = [];
      const accumulated: TimetableSlotLike[] = [...untouchedExistingSlots];
      for (let i = 0; i < incomingSlots.length; i++) {
        const slot = incomingSlots[i];
        const slotWithKey: TimetableSlotLike = {
          ...slot,
          id: slot.id || `__incoming_${i}`,
        };
        const found = detectTimetableSlotConflicts(slotWithKey, accumulated, { blockedWindows });
        if (found.length > 0) all.push(...found);
        accumulated.push(slotWithKey);
      }
      return all;
    };

    const sortConflicts = (items: readonly TimetableConflict[]): TimetableConflict[] =>
      [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

    const untouchedExistingSlots: TimetableSlotLike[] = [
      {
        id: "existing_1",
        classId: "cls_1",
        className: "Grade 8 Class 1",
        teacherUserId: "tch_1",
        teacherName: "Ms. Lin",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        subject: "Math",
        room: "  Room-A1  ",
      },
      {
        id: "existing_2",
        classId: "cls_2",
        className: "Grade 8 Class 2",
        teacherUserId: "tch_2",
        teacherName: "Mr. Chen",
        dayOfWeek: "Mon",
        startTime: "08:30",
        endTime: "09:15",
        subject: "Physics",
        room: "Lab-101",
      },
      {
        id: "existing_empty_meta",
        classId: "cls_empty_1",
        teacherUserId: "",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        subject: "Self Study",
        room: "   ",
      },
      {
        // No id on existing slot
        classId: "cls_noid",
        teacherUserId: "tch_noid",
        dayOfWeek: "Tue",
        startTime: "10:00",
        endTime: "10:45",
        subject: "History",
        room: "Room-302",
      },
      {
        id: "existing_invalid_time",
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "25:00",
        endTime: "26:00",
        subject: "Corrupted",
        room: "Room-A1",
      },
      {
        id: "existing_reversed_time",
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "10:00",
        endTime: "09:00",
        subject: "Reversed",
        room: "Room-A1",
      },
    ];

    const blockedWindows: BlockedTimeWindow[] = [
      {
        teacherUserId: "tch_2",
        dayOfWeek: "Mon",
        startTime: "09:00",
        endTime: "09:45",
        reason: "Department Meeting",
      },
      {
        classId: "cls_3",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        reason: "Morning Assembly",
      },
      {
        room: "  lab-101 ",
        dayOfWeek: "Mon",
        startTime: "08:15",
        endTime: "09:00",
        reason: "Lab Maintenance",
      },
      {
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "25:00",
        endTime: "26:00",
        reason: "Invalid Blocked Window",
      },
      {
        classId: "cls_1",
        dayOfWeek: "Mon",
        startTime: "11:00",
        endTime: "11:00",
        reason: "Zero-Length Blocked Window",
      },
    ];

    const incomingSlots: TimetableSlotLike[] = [
      // 1) Multi-dimensional conflict: class + teacher + normalized room simultaneously
      {
        classId: "cls_1",
        className: "Grade 8 Class 1",
        teacherUserId: "tch_1",
        teacherName: "Ms. Lin",
        dayOfWeek: "Mon",
        startTime: "08:15",
        endTime: "09:00",
        subject: "English",
        room: "room-a1",
      },
      // 2) Custom id matching existing_1 -> ignores existing_1 itself, still conflicts with incoming #0
      {
        id: "existing_1",
        classId: "cls_1",
        className: "Grade 8 Class 1",
        teacherUserId: "tch_1",
        teacherName: "Ms. Lin",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        subject: "Math Updated",
        room: "Room-A1",
      },
      // 3) Room normalization conflict with existing_2 + room blocked window
      {
        classId: "cls_4",
        teacherUserId: "tch_4",
        dayOfWeek: "Mon",
        startTime: "08:40",
        endTime: "09:20",
        subject: "Chemistry",
        room: "  LAB-101  ",
      },
      // 4) Empty teacherUserId & blank room -> must NOT falsely conflict with existing_empty_meta
      {
        classId: "cls_empty_2",
        teacherUserId: "",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        subject: "Reading",
        room: "  ",
      },
      // 5) Teacher blocked window + class blocked window
      {
        classId: "cls_5",
        teacherUserId: "tch_2",
        dayOfWeek: "Mon",
        startTime: "09:20",
        endTime: "10:00",
        subject: "Physics Lab",
        room: "Room-404",
      },
      {
        classId: "cls_3",
        teacherUserId: "tch_3",
        dayOfWeek: "Mon",
        startTime: "08:10",
        endTime: "08:40",
        subject: "Art",
      },
      // 6) Incoming-vs-incoming conflict without custom ids
      {
        classId: "cls_6",
        teacherUserId: "tch_6",
        dayOfWeek: "Wed",
        startTime: "10:00",
        endTime: "10:45",
        subject: "Biology",
        room: "Room-202",
      },
      {
        classId: "cls_6",
        teacherUserId: "tch_6",
        dayOfWeek: "Wed",
        startTime: "10:30",
        endTime: "11:15",
        subject: "Geography",
        room: "room-202 ",
      },
      // 7) Conflict with existing slot that has undefined id
      {
        classId: "cls_noid",
        teacherUserId: "tch_noid",
        dayOfWeek: "Tue",
        startTime: "10:15",
        endTime: "11:00",
        subject: "Music",
        room: "room-302",
      },
      // 8) Invalid / non-positive time ranges -> must be safely skipped
      {
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "25:00",
        endTime: "26:00",
        subject: "InvalidHour",
        room: "Room-A1",
      },
      {
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "08:30",
        endTime: "08:30",
        subject: "ZeroDuration",
        room: "Room-A1",
      },
      {
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "09:00",
        endTime: "08:00",
        subject: "NegativeDuration",
        room: "Room-A1",
      },
      {
        classId: "cls_1",
        teacherUserId: "tch_1",
        dayOfWeek: "Mon",
        startTime: "not-a-time",
        endTime: "08:45",
        subject: "Malformed",
        room: "Room-A1",
      },
    ];

    const actual = detectBatchTimetableConflicts(
      incomingSlots,
      untouchedExistingSlots,
      blockedWindows,
    );
    const expected = legacyDetectBatch(incomingSlots, untouchedExistingSlots, blockedWindows);

    expect(actual.length).toBe(expected.length);
    expect(actual.length).toBeGreaterThan(0);
    expect(sortConflicts(actual)).toEqual(sortConflicts(expected));

    const conflictTypes = new Set(actual.map((c) => c.type));
    expect(conflictTypes).toEqual(new Set(["class", "teacher", "room", "blocked"]));
  });

  it("7. achieves fast batch conflict detection (< 15ms median) on 30-class 900-slot schedules without solver regression", () => {
    const demands: AutoScheduleLessonDemand[] = [];
    const subjects = ["Math", "Chinese", "English", "Physics", "History", "Art"];
    for (let c = 0; c < 30; c++) {
      for (let s = 0; s < 6; s++) {
        demands.push({
          classId: `perf_class_${c + 1}`,
          className: `Class ${c + 1}`,
          subject: subjects[s],
          teacherUserId: `perf_teacher_${s}_${Math.floor(c / 3)}`,
          room: `Room-${c + 1}`,
          weeklyPeriods: 5,
        });
      }
    }

    const solveResult = solveTimetableHeuristic({
      demands,
      days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      periods: [...DEFAULT_PERIOD_TEMPLATES],
      maxLocalSearchIterations: 600,
      seed: 12345,
    });
    expect(solveResult.slots.length).toBe(900);
    expect(solveResult.finalScore.hardScore).toBe(0);
    expect(solveResult.conflicts.length).toBe(0);

    // Warm up JIT once, then measure median across 9 runs
    detectBatchTimetableConflicts(solveResult.slots, []);
    const samples: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now();
      const found = detectBatchTimetableConflicts(solveResult.slots, []);
      samples.push(performance.now() - t0);
      expect(found.length).toBe(0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)];
    expect(medianMs).toBeLessThan(15);
  });
});
