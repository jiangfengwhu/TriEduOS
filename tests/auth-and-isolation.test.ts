import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { createTestD1Database } from "./helpers/d1-sqlite";

interface AuthResponse {
  user: {
    id: string;
    role: "teacher" | "student" | "parent";
    email: string;
    displayName: string;
    isDemo: boolean;
  };
  token: string;
}

describe("Phase 1: Core Auth, Invite Codes & Role Isolation (D1-backed)", () => {
  const closers: Array<() => void> = [];

  function makeTestEnv(): Env {
    const { db, close } = createTestD1Database();
    closers.push(close);
    return {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "workers-ai",
      DB: db,
    };
  }

  afterEach(() => {
    while (closers.length > 0) {
      closers.pop()?.();
    }
  });

  async function registerUser(
    app: ReturnType<typeof createApp>,
    env: Env,
    payload: { email: string; password: string; displayName: string; role: "teacher" | "student" | "parent" },
  ): Promise<{ res: Response; body: AuthResponse }> {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      env,
    );
    const body = (await res.json()) as AuthResponse;
    return { res, body };
  }

  it("enforces 401 on protected endpoints when unauthenticated", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const protectedRequests: Array<[string, RequestInit | undefined]> = [
      ["/api/auth/me", undefined],
      ["/api/workspace/teacher", undefined],
      ["/api/workspace/student", undefined],
      ["/api/workspace/parent", undefined],
      ["/api/classes", undefined],
      ["/api/classes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nameZh: "高一1班", gradeLevel: "high", gradeNumber: 10 }) }],
      ["/api/classes/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "MATH-8A-2026" }) }],
      ["/api/parent-links/codes", undefined],
      ["/api/parent-links/redeem", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "LINK-1234" }) }],
      ["/api/parent/children", undefined],
      ["/api/announcements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ titleZh: "Test", bodyZh: "Body" }) }],
      ["/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject: "Sub", body: "Body" }) }],
    ];

    for (const [url, init] of protectedRequests) {
      const res = await app.request(url, init, env);
      expect(res.status, `Expected 401 for ${init?.method ?? "GET"} ${url}`).toBe(401);
    }
  });

  it("supports register, duplicate email 409, login, wrong password 401, /me, and logout revocation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const { res: regRes, body: regBody } = await registerUser(app, env, {
      email: "teacher.alice@school.edu",
      password: "Password123!",
      displayName: "Alice Wang",
      role: "teacher",
    });
    expect(regRes.status).toBe(201);
    expect(regBody.user.role).toBe("teacher");
    expect(regBody.user.email).toBe("teacher.alice@school.edu");
    expect(regBody.token).toBeTruthy();
    expect(regRes.headers.get("set-cookie")).toContain("trieduos_session=");

    // Duplicate email -> 409
    const dupRes = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "TEACHER.ALICE@school.edu",
          password: "Password123!",
          displayName: "Alice Duplicate",
          role: "teacher",
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // Wrong password -> 401
    const badLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "teacher.alice@school.edu",
          password: "WrongPassword!",
        }),
      },
      env,
    );
    expect(badLogin.status).toBe(401);

    // Valid login -> 200
    const okLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "teacher.alice@school.edu",
          password: "Password123!",
        }),
      },
      env,
    );
    expect(okLogin.status).toBe(200);
    const loginBody = (await okLogin.json()) as AuthResponse;
    expect(loginBody.user.id).toBe(regBody.user.id);

    // /api/auth/me succeeds with Bearer token
    const meRes = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${loginBody.token}` } },
      env,
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { user: { id: string; role: string } };
    expect(meJson.user.id).toBe(regBody.user.id);

    // Logout revokes session
    const logoutRes = await app.request(
      "/api/auth/logout",
      { method: "POST", headers: { Authorization: `Bearer ${loginBody.token}` } },
      env,
    );
    expect(logoutRes.status).toBe(200);

    // Subsequent /api/auth/me with revoked token fails with 401
    const afterLogout = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${loginBody.token}` } },
      env,
    );
    expect(afterLogout.status).toBe(401);
  });

  it("enforces teacher class ownership, invite code rotation, student join, and cross-role 403 isolation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const teacherA = (await registerUser(app, env, {
      email: "teacher.a@school.edu",
      password: "Password123!",
      displayName: "Teacher A",
      role: "teacher",
    })).body;

    const teacherB = (await registerUser(app, env, {
      email: "teacher.b@school.edu",
      password: "Password123!",
      displayName: "Teacher B",
      role: "teacher",
    })).body;

    const studentA = (await registerUser(app, env, {
      email: "student.a@school.edu",
      password: "Password123!",
      displayName: "Student A",
      role: "student",
    })).body;

    const parentA = (await registerUser(app, env, {
      email: "parent.a@school.edu",
      password: "Password123!",
      displayName: "Parent A",
      role: "parent",
    })).body;

    // Cross-role workspace isolation -> 403
    expect(
      (await app.request("/api/workspace/teacher", { headers: { Authorization: `Bearer ${studentA.token}` } }, env)).status,
    ).toBe(403);
    expect(
      (await app.request("/api/workspace/student", { headers: { Authorization: `Bearer ${parentA.token}` } }, env)).status,
    ).toBe(403);
    expect(
      (await app.request("/api/workspace/parent", { headers: { Authorization: `Bearer ${teacherA.token}` } }, env)).status,
    ).toBe(403);

    // Student & parent cannot create classes -> 403
    for (const token of [studentA.token, parentA.token]) {
      const forbiddenCreate = await app.request(
        "/api/classes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ nameZh: "非法班级", gradeLevel: "middle", gradeNumber: 8 }),
        },
        env,
      );
      expect(forbiddenCreate.status).toBe(403);
    }

    // Teacher A creates a class
    const createRes = await app.request(
      "/api/classes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${teacherA.token}` },
        body: JSON.stringify({
          className: "八年级 3 班",
          classNameEn: "Grade 8 Class 3",
          subject: "Mathematics",
          stage: "middle",
          gradeLevel: 8,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      class: { id: string; inviteCode: string };
      inviteCode: { code: string };
    };
    const classId = created.class.id;
    const originalCode = created.inviteCode.code;
    expect(originalCode).toBeTruthy();

    // Teacher B cannot view or rotate Teacher A's class invite code -> 403
    expect(
      (await app.request(`/api/classes/${classId}/invite-code`, { headers: { Authorization: `Bearer ${teacherB.token}` } }, env)).status,
    ).toBe(403);
    expect(
      (await app.request(`/api/classes/${classId}/invite-code/rotate`, { method: "POST", headers: { Authorization: `Bearer ${teacherB.token}` } }, env)).status,
    ).toBe(403);

    // Teacher A rotates the invite code
    const rotateRes = await app.request(
      `/api/classes/${classId}/invite-code/rotate`,
      { method: "POST", headers: { Authorization: `Bearer ${teacherA.token}` } },
      env,
    );
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as { inviteCode: { code: string } };
    expect(rotated.inviteCode.code).not.toBe(originalCode);

    // Old invite code is rejected when student tries to join
    const oldJoin = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${studentA.token}` },
        body: JSON.stringify({ code: originalCode }),
      },
      env,
    );
    expect(oldJoin.status).toBe(404);

    // New invite code succeeds for Student A
    const newJoin = await app.request(
      "/api/classes/join",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${studentA.token}` },
        body: JSON.stringify({ code: rotated.inviteCode.code }),
      },
      env,
    );
    expect(newJoin.status).toBe(200);
    const joinBody = (await newJoin.json()) as { class: { id: string; studentCount: number } };
    expect(joinBody.class.id).toBe(classId);
    expect(joinBody.class.studentCount).toBe(1);

    // Teacher A sees only their own class; Teacher B does not see Teacher A's class
    const listA = (await (
      await app.request("/api/classes", { headers: { Authorization: `Bearer ${teacherA.token}` } }, env)
    ).json()) as { classes: Array<{ id: string }> };
    const listB = (await (
      await app.request("/api/classes", { headers: { Authorization: `Bearer ${teacherB.token}` } }, env)
    ).json()) as { classes: Array<{ id: string }> };
    expect(listA.classes.map((c) => c.id)).toContain(classId);
    expect(listB.classes.map((c) => c.id)).not.toContain(classId);
  });

  it("enforces parent-student link codes and strict unbound child 403 isolation", async () => {
    const app = createApp();
    const env = makeTestEnv();

    const student1 = (await registerUser(app, env, {
      email: "student1@school.edu",
      password: "Password123!",
      displayName: "Student One",
      role: "student",
    })).body;

    const student2 = (await registerUser(app, env, {
      email: "student2@school.edu",
      password: "Password123!",
      displayName: "Student Two",
      role: "student",
    })).body;

    const parent1 = (await registerUser(app, env, {
      email: "parent1@school.edu",
      password: "Password123!",
      displayName: "Parent One",
      role: "parent",
    })).body;

    // Parent cannot access unbound student1 or student2 -> 403
    expect(
      (
        await app.request(`/api/parent/children/${student1.user.id}/overview`, {
          headers: { Authorization: `Bearer ${parent1.token}` },
        }, env)
      ).status,
    ).toBe(403);

    // Student1 generates a parent link code
    const genRes = await app.request(
      "/api/parent-links/codes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${student1.token}` },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(genRes.status).toBe(201);
    const { linkCode } = (await genRes.json()) as { linkCode: { code: string } };
    expect(linkCode.code).toBeTruthy();

    // Parent1 redeems Student1's link code
    const redeemRes = await app.request(
      "/api/parent-links/redeem",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${parent1.token}` },
        body: JSON.stringify({ code: linkCode.code, relationship: "mother" }),
      },
      env,
    );
    expect(redeemRes.status).toBe(200);
    const redeemBody = (await redeemRes.json()) as { child: { studentId: string } };
    expect(redeemBody.child.studentId).toBe(student1.user.id);

    // Reusing the same single-use code fails
    const reuseRes = await app.request(
      "/api/parent-links/redeem",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${parent1.token}` },
        body: JSON.stringify({ code: linkCode.code }),
      },
      env,
    );
    expect(reuseRes.status).toBe(404);

    // Parent1 can now view Student1's overview -> 200
    const boundOverview = await app.request(
      `/api/parent/children/${student1.user.id}/overview`,
      { headers: { Authorization: `Bearer ${parent1.token}` } },
      env,
    );
    expect(boundOverview.status).toBe(200);
    const overviewBody = (await boundOverview.json()) as {
      childSummary?: { studentId: string };
    };
    expect(overviewBody.childSummary?.studentId).toBe(student1.user.id);

    // Parent1 STILL cannot view unbound Student2 -> 403
    const unboundOverview = await app.request(
      `/api/parent/children/${student2.user.id}/overview`,
      { headers: { Authorization: `Bearer ${parent1.token}` } },
      env,
    );
    expect(unboundOverview.status).toBe(403);
  });
});
