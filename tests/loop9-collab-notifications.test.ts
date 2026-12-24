import { afterEach, describe, expect, it } from "vitest";
import type {
  ActiveSessionsResponse,
  HomeSchoolThreadMessage,
  LeaveRequest,
  LinkedChildSummary,
  NotificationListResponse,
  NotificationPreferences,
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
    displayNameEn?: string | null;
    phone?: string | null;
    avatarKey?: string | null;
  };
  token: string;
}

describe("Loop 9: Home-School Collaboration, Messaging, Account & Notifications (All 4 Rank-1 Features)", () => {
  const closers: Array<() => void> = [];

  function makeTestEnv(overrides: Partial<Env> = {}): Env {
    const { db, close } = createTestD1Database();
    closers.push(close);
    return {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
      ...overrides,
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

  // -------------------- 1. Student Leave Requests & Attendance Auto-Sync --------------------
  it("1. supports leave request workflow, attachment isolation, attendance excused auto-sync, cancellation, and anomaly alerts", async () => {
    const env = makeTestEnv();
    const app = createApp();

    const teacher = await loginDemo(app, env, "teacher");
    const parent = await loginDemo(app, env, "parent");
    const otherParent = await registerUser(
      app,
      env,
      "other-parent@loop9.test",
      "parent",
      "无关家长",
    );

    // Get parent's linked child & teacher's class
    const childrenRes = await app.request(
      "/api/parent/children",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(childrenRes.status).toBe(200);
    const { children } = (await childrenRes.json()) as { children: LinkedChildSummary[] };
    expect(children.length).toBeGreaterThan(0);
    const child = children[0];
    const studentId = child.studentId;
    const classesRes = await app.request(
      "/api/classes",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(classesRes.status).toBe(200);
    const { classes } = (await classesRes.json()) as { classes: Array<{ id: string }> };
    const classId = classes[0].id;
    expect(classId).toBeTruthy();

    // Upload a medical note attachment via /api/storage/upload (category: leave-attachments)
    const formData = new FormData();
    formData.append("category", "leave-attachments");
    formData.append("scopeId", studentId);
    formData.append(
      "file",
      new File(["%PDF-1.4 fake medical certificate"], "medical-note.pdf", {
        type: "application/pdf",
      }),
    );
    const uploadRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(parent.token, false),
        body: formData,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const { object: uploaded } = (await uploadRes.json()) as { object: { key: string } };
    expect(uploaded.key).toContain("/leave-attachments/");

    // Parent creates leave request for 2 consecutive days
    const createRes = await app.request(
      `/api/parent/children/${studentId}/leave-requests`,
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          classId,
          leaveType: "sick",
          startDate: "2026-07-10",
          endDate: "2026-07-11",
          reason: "高烧需居家休息两天",
          attachmentKey: uploaded.key,
          attachmentName: "medical-note.pdf",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { leaveRequest } = (await createRes.json()) as { leaveRequest: LeaveRequest };
    expect(leaveRequest.status).toBe("pending");
    expect(leaveRequest.attachmentKey).toBe(uploaded.key);

    // Unlinked parent cannot list or download this leave attachment
    const forbiddenList = await app.request(
      `/api/parent/children/${studentId}/leave-requests`,
      { headers: authHeaders(otherParent.token, false) },
      env,
    );
    expect(forbiddenList.status).toBe(403);

    const forbiddenDownload = await app.request(
      `/api/storage/download?key=${encodeURIComponent(uploaded.key)}`,
      { headers: authHeaders(otherParent.token, false) },
      env,
    );
    expect(forbiddenDownload.status).toBe(403);

    // Teacher can download the attachment & sees request in class queue
    const teacherDownload = await app.request(
      `/api/storage/download?key=${encodeURIComponent(uploaded.key)}`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(teacherDownload.status).toBe(200);

    const queueRes = await app.request(
      `/api/classes/${classId}/leave-requests?status=pending`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(queueRes.status).toBe(200);
    const { leaveRequests: queue } = (await queueRes.json()) as {
      leaveRequests: LeaveRequest[];
    };
    expect(queue.some((item) => item.id === leaveRequest.id)).toBe(true);

    // Teacher received a notification for the new leave request
    const teacherNotifRes = await app.request(
      "/api/notifications",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(teacherNotifRes.status).toBe(200);
    const teacherNotifs = (await teacherNotifRes.json()) as NotificationListResponse;
    expect(teacherNotifs.notifications.some((n) => n.category === "attendance")).toBe(true);

    // Teacher approves leave request -> auto-writes excused attendance for both dates
    const approveRes = await app.request(
      `/api/classes/${classId}/leave-requests/${leaveRequest.id}/review`,
      {
        method: "PATCH",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          decision: "approved",
          reviewNote: "早日康复，作业返校后补交",
        }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);
    const approvedPayload = (await approveRes.json()) as {
      leaveRequest: LeaveRequest;
      syncedAttendanceDays: number;
    };
    expect(approvedPayload.leaveRequest.status).toBe("approved");
    expect(approvedPayload.syncedAttendanceDays).toBe(2);

    // Verify attendance_records in D1 has 'excused' for both days
    const attDay1 = await app.request(
      `/api/classes/${classId}/attendance?date=2026-07-10`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(attDay1.status).toBe(200);
    const attDay1Data = (await attDay1.json()) as {
      records: Array<{ studentId: string; status: string }>;
    };
    expect(attDay1Data.records.find((r) => r.studentId === studentId)?.status).toBe("excused");

    const attDay2 = await app.request(
      `/api/classes/${classId}/attendance?date=2026-07-11`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(attDay2.status).toBe(200);
    const attDay2Data = (await attDay2.json()) as {
      records: Array<{ studentId: string; status: string }>;
    };
    expect(attDay2Data.records.find((r) => r.studentId === studentId)?.status).toBe("excused");

    // Re-reviewing returns 409 LEAVE_ALREADY_REVIEWED
    const reReviewRes = await app.request(
      `/api/classes/${classId}/leave-requests/${leaveRequest.id}/review`,
      {
        method: "PATCH",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ decision: "rejected" }),
      },
      env,
    );
    expect(reReviewRes.status).toBe(409);
    const reReviewErr = (await reReviewRes.json()) as { error: { code: string } };
    expect(reReviewErr.error.code).toBe("LEAVE_ALREADY_REVIEWED");

    // Cancelling an already-approved leave request returns 409 LEAVE_CANNOT_CANCEL
    const cancelApprovedRes = await app.request(
      `/api/parent/children/${studentId}/leave-requests/${leaveRequest.id}/cancel`,
      { method: "PATCH", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(cancelApprovedRes.status).toBe(409);
    const cancelApprovedErr = (await cancelApprovedRes.json()) as { error: { code: string } };
    expect(cancelApprovedErr.error.code).toBe("LEAVE_CANNOT_CANCEL");

    // Parent creates a second leave request and cancels it while pending
    const create2Res = await app.request(
      `/api/parent/children/${studentId}/leave-requests`,
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          classId,
          leaveType: "personal",
          startDate: "2026-07-15",
          endDate: "2026-07-15",
          reason: "家中有事需请假一天",
        }),
      },
      env,
    );
    expect(create2Res.status).toBe(201);
    const { leaveRequest: secondLeave } = (await create2Res.json()) as {
      leaveRequest: LeaveRequest;
    };

    const cancelPendingRes = await app.request(
      `/api/parent/children/${studentId}/leave-requests/${secondLeave.id}/cancel`,
      { method: "PATCH", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(cancelPendingRes.status).toBe(200);
    const { leaveRequest: cancelled } = (await cancelPendingRes.json()) as {
      leaveRequest: LeaveRequest;
    };
    expect(cancelled.status).toBe("cancelled");

    // Teacher bulk attendance with notifyGuardiansOnAnomaly: true triggers parent notification
    const bulkAttRes = await app.request(
      `/api/classes/${classId}/attendance/bulk`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          recordDate: "2026-07-16",
          notifyGuardiansOnAnomaly: true,
          records: [{ studentUserId: studentId, status: "absent", note: "上午未到校" }],
        }),
      },
      env,
    );
    expect(bulkAttRes.status).toBe(200);

    const parentNotifRes = await app.request(
      "/api/notifications?category=attendance",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(parentNotifRes.status).toBe(200);
    const parentNotifs = (await parentNotifRes.json()) as NotificationListResponse;
    expect(parentNotifs.notifications.some((n) => n.body.includes("2026-07-16"))).toBe(true);
  });

  // -------------------- 2. Rich Home-School Messaging (Attachments, Recall, Translation) --------------------
  it("2. supports message attachments with isolation, 2-minute soft recall (409/410), and cached AI bilingual translation (with 503 fallback)", async () => {
    const env = makeTestEnv();
    const app = createApp();

    const teacher = await loginDemo(app, env, "teacher");
    const parent = await loginDemo(app, env, "parent");
    const outsider = await registerUser(
      app,
      env,
      "outsider-teacher@loop9.test",
      "teacher",
      "外部教师",
    );

    const childrenRes = await app.request(
      "/api/parent/children",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    const { children } = (await childrenRes.json()) as { children: LinkedChildSummary[] };
    const studentId = children[0].studentId;

    // Upload a message attachment
    const formData = new FormData();
    formData.append("category", "messages");
    formData.append("scopeId", studentId);
    formData.append(
      "file",
      new File(["PNG-DATA-MOCK"], "homework-photo.png", { type: "image/png" }),
    );
    const uploadRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders(parent.token, false),
        body: formData,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const { object: uploaded } = (await uploadRes.json()) as { object: { key: string } };
    expect(uploaded.key).toContain("/messages/");

    // Parent sends message with text + attachment
    const sendRes = await app.request(
      `/api/parent/children/${studentId}/threads/${teacher.user.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({
          body: "老师您好，这是孩子今晚完成的数学作业照片。",
          attachmentKey: uploaded.key,
          attachmentName: "homework-photo.png",
          attachmentMime: "image/png",
        }),
      },
      env,
    );
    expect(sendRes.status).toBe(201);
    const { message } = (await sendRes.json()) as { message: HomeSchoolThreadMessage };
    expect(message.attachmentKey).toBe(uploaded.key);
    expect(message.attachmentMime).toBe("image/png");

    // Both parent and teacher can download the attachment; outsider gets 403
    const teacherDl = await app.request(
      `/api/storage/download?key=${encodeURIComponent(uploaded.key)}`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(teacherDl.status).toBe(200);

    const outsiderDl = await app.request(
      `/api/storage/download?key=${encodeURIComponent(uploaded.key)}`,
      { headers: authHeaders(outsider.token, false) },
      env,
    );
    expect(outsiderDl.status).toBe(403);

    // On-demand AI translation (first call uncached, second call cached)
    const tr1Res = await app.request(
      `/api/messages/${message.id}/translate`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetLocale: "en" }),
      },
      env,
    );
    expect(tr1Res.status).toBe(200);
    const tr1 = (await tr1Res.json()) as {
      translatedText: string;
      cached: boolean;
      targetLocale: string;
    };
    expect(tr1.translatedText.length).toBeGreaterThan(0);
    expect(tr1.cached).toBe(false);
    expect(tr1.targetLocale).toBe("en");

    const tr2Res = await app.request(
      `/api/messages/${message.id}/translate`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetLocale: "en" }),
      },
      env,
    );
    expect(tr2Res.status).toBe(200);
    const tr2 = (await tr2Res.json()) as { translatedText: string; cached: boolean };
    expect(tr2.cached).toBe(true);
    expect(tr2.translatedText).toBe(tr1.translatedText);

    // Graceful 503 AI_NOT_CONFIGURED when no AI provider/key is configured
    const noAiEnv: Env = {
      APP_ENV: "production",
      APP_DOMAIN: "297782.xyz",
      DB: env.DB,
    };
    const trNoAiRes = await app.request(
      `/api/messages/${message.id}/translate`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetLocale: "zh-CN" }),
      },
      noAiEnv,
    );
    expect(trNoAiRes.status).toBe(503);
    const trNoAiErr = (await trNoAiRes.json()) as { error: { code: string } };
    expect(trNoAiErr.error.code).toBe("AI_NOT_CONFIGURED");

    // Non-sender (teacher) cannot recall parent's message -> 403
    const nonSenderRecall = await app.request(
      `/api/messages/${message.id}/recall`,
      { method: "DELETE", headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(nonSenderRecall.status).toBe(403);

    // Sender recalls within 2-minute window -> 200
    const recallRes = await app.request(
      `/api/messages/${message.id}/recall`,
      { method: "DELETE", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(recallRes.status).toBe(200);
    const recalledMsg = (await recallRes.json()) as {
      id: string;
      recalledAt: string;
      recalledBy: string;
    };
    expect(recalledMsg.id).toBe(message.id);
    expect(recalledMsg.recalledAt).toBeTruthy();
    expect(recalledMsg.recalledBy).toBe(parent.user.id);

    // Downloading recalled message's attachment is now blocked with 410 MESSAGE_RECALLED
    const recalledDl = await app.request(
      `/api/storage/download?key=${encodeURIComponent(uploaded.key)}`,
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    expect(recalledDl.status).toBe(410);
    const recalledDlErr = (await recalledDl.json()) as { error: { code: string } };
    expect(recalledDlErr.error.code).toBe("MESSAGE_RECALLED");

    // Translating a recalled message returns 410 MESSAGE_RECALLED
    const recalledTr = await app.request(
      `/api/messages/${message.id}/translate`,
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({ targetLocale: "en" }),
      },
      env,
    );
    expect(recalledTr.status).toBe(410);
    const recalledTrErr = (await recalledTr.json()) as { error: { code: string } };
    expect(recalledTrErr.error.code).toBe("MESSAGE_RECALLED");

    // Recall after 2-minute window returns 409 RECALL_WINDOW_EXPIRED
    const oldSendRes = await app.request(
      `/api/parent/children/${studentId}/threads/${teacher.user.id}/messages`,
      {
        method: "POST",
        headers: authHeaders(parent.token),
        body: JSON.stringify({ body: "一条超过两分钟的消息" }),
      },
      env,
    );
    expect(oldSendRes.status).toBe(201);
    const { message: oldMsg } = (await oldSendRes.json()) as { message: HomeSchoolThreadMessage };

    const expiredIso = new Date(Date.now() - 180_000).toISOString();
    await env.DB!.prepare("UPDATE home_school_messages SET created_at = ? WHERE id = ?")
      .bind(expiredIso, oldMsg.id)
      .run();

    const expiredRecallRes = await app.request(
      `/api/messages/${oldMsg.id}/recall`,
      { method: "DELETE", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(expiredRecallRes.status).toBe(409);
    const expiredErr = (await expiredRecallRes.json()) as { error: { code: string } };
    expect(expiredErr.error.code).toBe("RECALL_WINDOW_EXPIRED");
  });

  // -------------------- 3. Multi-Child Relationship/Unlink & All-Role Profile/Sessions --------------------
  it("3. supports parent-child relationship update & unlinking, profile update, active session revocation (no token_hash leak), and demo read-only guard", async () => {
    const env = makeTestEnv();
    const app = createApp();

    // Demo account cannot mutate profile or revoke sessions -> 403 DEMO_ACCOUNT_READONLY
    const demoTeacher = await loginDemo(app, env, "teacher");
    const demoProfileRes = await app.request(
      "/api/auth/profile",
      {
        method: "PATCH",
        headers: authHeaders(demoTeacher.token),
        body: JSON.stringify({ displayName: "试图修改演示账号" }),
      },
      env,
    );
    expect(demoProfileRes.status).toBe(403);
    expect(((await demoProfileRes.json()) as { error: { code: string } }).error.code).toBe(
      "DEMO_ACCOUNT_READONLY",
    );

    const demoRevokeRes = await app.request(
      "/api/auth/sessions/revoke-all",
      {
        method: "POST",
        headers: authHeaders(demoTeacher.token),
        body: JSON.stringify({ keepCurrent: true }),
      },
      env,
    );
    expect(demoRevokeRes.status).toBe(403);
    expect(((await demoRevokeRes.json()) as { error: { code: string } }).error.code).toBe(
      "DEMO_ACCOUNT_READONLY",
    );

    // Register a real parent and a real student, link them, update relationship, then unlink
    const realParent = await registerUser(
      app,
      env,
      "real-parent@loop9.test",
      "parent",
      "张家长",
    );
    const realStudent = await registerUser(
      app,
      env,
      "real-student@loop9.test",
      "student",
      "张同学",
    );

    // Student generates a parent invite code
    const codeRes = await app.request(
      "/api/parent-links/codes",
      { method: "POST", headers: authHeaders(realStudent.token, false) },
      env,
    );
    expect(codeRes.status).toBe(201);
    const { linkCode } = (await codeRes.json()) as { linkCode: { code: string } };

    // Parent links student
    const linkRes = await app.request(
      "/api/parent-links/redeem",
      {
        method: "POST",
        headers: authHeaders(realParent.token),
        body: JSON.stringify({ code: linkCode.code, relationship: "guardian" }),
      },
      env,
    );
    expect(linkRes.status).toBe(200);

    // Update relationship to "mother"
    const patchRelRes = await app.request(
      `/api/parent/children/${realStudent.user.id}`,
      {
        method: "PATCH",
        headers: authHeaders(realParent.token),
        body: JSON.stringify({ relationship: "mother" }),
      },
      env,
    );
    expect(patchRelRes.status).toBe(200);

    const listAfterPatch = await app.request(
      "/api/parent/children",
      { headers: authHeaders(realParent.token, false) },
      env,
    );
    const { children: afterPatchChildren } = (await listAfterPatch.json()) as {
      children: LinkedChildSummary[];
    };
    expect(afterPatchChildren.find((c) => c.studentId === realStudent.user.id)?.relationship).toBe(
      "mother",
    );

    // Unlink student
    const unlinkRes = await app.request(
      `/api/parent/children/${realStudent.user.id}`,
      { method: "DELETE", headers: authHeaders(realParent.token, false) },
      env,
    );
    expect(unlinkRes.status).toBe(200);

    // Accessing unlinked child's hub returns 403
    const hubAfterUnlink = await app.request(
      `/api/parent/children/${realStudent.user.id}/hub`,
      { headers: authHeaders(realParent.token, false) },
      env,
    );
    expect(hubAfterUnlink.status).toBe(403);

    // Registered user updates profile
    const updateProfileRes = await app.request(
      "/api/auth/profile",
      {
        method: "PATCH",
        headers: authHeaders(realParent.token),
        body: JSON.stringify({
          displayName: "张女士",
          displayNameEn: "Ms. Zhang",
          phone: "13800138000",
        }),
      },
      env,
    );
    expect(updateProfileRes.status).toBe(200);
    const { user: updatedUser } = (await updateProfileRes.json()) as {
      user: AuthResponse["user"];
    };
    expect(updatedUser.displayName).toBe("张女士");
    expect(updatedUser.displayNameEn).toBe("Ms. Zhang");
    expect(updatedUser.phone).toBe("13800138000");

    // Log in a second time to create a second active session
    const secondLoginRes = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "real-parent@loop9.test",
          password: "Password123!",
        }),
      },
      env,
    );
    expect(secondLoginRes.status).toBe(200);
    const secondSession = (await secondLoginRes.json()) as AuthResponse;

    // List active sessions -> 2 sessions, 1 current, zero token_hash leakage
    const sessionsRes = await app.request(
      "/api/auth/sessions",
      { headers: authHeaders(secondSession.token, false) },
      env,
    );
    expect(sessionsRes.status).toBe(200);
    const rawSessionsText = await sessionsRes.text();
    expect(rawSessionsText).not.toContain("token_hash");
    expect(rawSessionsText).not.toContain("tokenHash");
    const sessionsPayload = JSON.parse(rawSessionsText) as ActiveSessionsResponse;
    expect(sessionsPayload.sessions.length).toBe(2);
    expect(sessionsPayload.sessions.filter((s) => s.isCurrent).length).toBe(1);

    // Revoke other sessions (keepCurrent: true)
    const revokeOthersRes = await app.request(
      "/api/auth/sessions/revoke-all",
      {
        method: "POST",
        headers: authHeaders(secondSession.token),
        body: JSON.stringify({ keepCurrent: true }),
      },
      env,
    );
    expect(revokeOthersRes.status).toBe(200);

    // First token is now invalidated (401); second token still works (200)
    const oldTokenMe = await app.request(
      "/api/auth/me",
      { headers: authHeaders(realParent.token, false) },
      env,
    );
    expect(oldTokenMe.status).toBe(401);

    const currentTokenMe = await app.request(
      "/api/auth/me",
      { headers: authHeaders(secondSession.token, false) },
      env,
    );
    expect(currentTokenMe.status).toBe(200);
  });

  // -------------------- 4. Persistent Notification Center & Event Threshold Preferences --------------------
  it("4. persists notifications across events, enforces ownership on read, supports read-all, and honors preference toggles", async () => {
    const env = makeTestEnv();
    const app = createApp();

    const teacher = await loginDemo(app, env, "teacher");
    const student = await loginDemo(app, env, "student");
    const parent = await loginDemo(app, env, "parent");

    // Get default notification preferences for student
    const prefRes = await app.request(
      "/api/notification-preferences",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(prefRes.status).toBe(200);
    const { preferences: defaultPrefs } = (await prefRes.json()) as {
      preferences: NotificationPreferences;
    };
    expect(defaultPrefs.gradeThreshold).toBe(75);
    expect(defaultPrefs.enableAnnouncementAlerts).toBe(true);

    // Update student preferences: disable announcement alerts, raise gradeThreshold to 85
    const updatePrefRes = await app.request(
      "/api/notification-preferences",
      {
        method: "PUT",
        headers: authHeaders(student.token),
        body: JSON.stringify({
          enableAnnouncementAlerts: false,
          gradeThreshold: 85,
          quietHoursStart: "22:00",
          quietHoursEnd: "07:00",
        }),
      },
      env,
    );
    expect(updatePrefRes.status).toBe(200);
    const { preferences: updatedPrefs } = (await updatePrefRes.json()) as {
      preferences: NotificationPreferences;
    };
    expect(updatedPrefs.enableAnnouncementAlerts).toBe(false);
    expect(updatedPrefs.gradeThreshold).toBe(85);
    expect(updatedPrefs.quietHoursStart).toBe("22:00");

    // Teacher publishes a class announcement -> parent gets notification, student has announcement alerts disabled
    const classesRes = await app.request(
      "/api/classes",
      { headers: authHeaders(teacher.token, false) },
      env,
    );
    const { classes } = (await classesRes.json()) as { classes: Array<{ id: string }> };
    const classId = classes[0].id;

    const annRes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders(teacher.token),
        body: JSON.stringify({
          classId,
          titleZh: "期中家长会通知",
          bodyZh: "本周五下午三点召开期中家长会，请准时参加。",
          audience: "all",
          priority: "important",
        }),
      },
      env,
    );
    expect(annRes.status).toBe(201);

    // Parent sees the announcement notification
    const parentNotifsRes = await app.request(
      "/api/notifications?unreadOnly=true&category=announcement",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(parentNotifsRes.status).toBe(200);
    const parentNotifs = (await parentNotifsRes.json()) as NotificationListResponse;
    const annNotif = parentNotifs.notifications.find((n) => n.title.includes("期中家长会通知"));
    expect(annNotif).toBeTruthy();
    expect(parentNotifs.unreadCount).toBeGreaterThanOrEqual(1);

    // Student did NOT receive the announcement notification because enableAnnouncementAlerts=false
    const studentNotifsRes = await app.request(
      "/api/notifications?category=announcement",
      { headers: authHeaders(student.token, false) },
      env,
    );
    expect(studentNotifsRes.status).toBe(200);
    const studentNotifs = (await studentNotifsRes.json()) as NotificationListResponse;
    expect(studentNotifs.notifications.some((n) => n.title.includes("期中家长会通知"))).toBe(
      false,
    );

    // Student cannot mark parent's notification as read -> 403/404
    const crossReadRes = await app.request(
      `/api/notifications/${annNotif!.id}/read`,
      { method: "POST", headers: authHeaders(student.token, false) },
      env,
    );
    expect([403, 404]).toContain(crossReadRes.status);

    // Parent marks single notification as read
    const readOneRes = await app.request(
      `/api/notifications/${annNotif!.id}/read`,
      { method: "POST", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(readOneRes.status).toBe(200);
    const { notification: readNotif } = (await readOneRes.json()) as {
      notification: { id: string; isRead: boolean };
    };
    expect(readNotif.isRead).toBe(true);

    // Parent marks all notifications as read -> unreadCount becomes 0
    const readAllRes = await app.request(
      "/api/notifications/read-all",
      { method: "POST", headers: authHeaders(parent.token, false) },
      env,
    );
    expect(readAllRes.status).toBe(200);

    const afterReadAllRes = await app.request(
      "/api/notifications?unreadOnly=true",
      { headers: authHeaders(parent.token, false) },
      env,
    );
    expect(afterReadAllRes.status).toBe(200);
    const afterReadAll = (await afterReadAllRes.json()) as NotificationListResponse;
    expect(afterReadAll.unreadCount).toBe(0);
    expect(afterReadAll.notifications.length).toBe(0);
  });
});
