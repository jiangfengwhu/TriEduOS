import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { AuthService, resetPasswordResetRateLimits } from "../src/worker/auth/service";
import { createTestD1Database } from "./helpers/d1-sqlite";

describe("Batch 1 Track 6: Password Recovery & Password Change (D1 & Memory)", () => {
  const closers: Array<() => void> = [];

  function makeD1Env(): Env {
    const { db, close } = createTestD1Database();
    closers.push(close);
    return {
      APP_ENV: "test",
      APP_DOMAIN: "trieduos.edu",
      AI_DEFAULT_PROVIDER: "workers-ai",
      DB: db,
    };
  }

  beforeEach(() => {
    resetPasswordResetRateLimits();
  });

  afterEach(() => {
    while (closers.length > 0) {
      closers.pop()?.();
    }
  });

  it("returns uniform 200 for unknown, registered, and demo emails on /api/auth/forgot-password and enforces rate limiting", async () => {
    const app = createApp();
    const env = makeD1Env();

    // Register a real user
    const regRes = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice.recovery@school.edu",
          password: "InitialPassword123",
          displayName: "Alice Teacher",
          role: "teacher",
        }),
      },
      env,
    );
    expect(regRes.status).toBe(201);

    // 1) Unknown email -> uniform 200 { ok: true }
    const unknownRes = await app.request(
      "/api/auth/forgot-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "10.0.0.1" },
        body: JSON.stringify({ email: "nonexistent@school.edu" }),
      },
      env,
    );
    expect(unknownRes.status).toBe(200);
    expect(await unknownRes.json()).toEqual({ ok: true });

    // 2) Registered email -> uniform 200 { ok: true }
    const knownRes = await app.request(
      "/api/auth/forgot-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "10.0.0.2" },
        body: JSON.stringify({ email: "alice.recovery@school.edu" }),
      },
      env,
    );
    expect(knownRes.status).toBe(200);
    expect(await knownRes.json()).toEqual({ ok: true });

    // 3) Demo email -> uniform 200 { ok: true } (no token issued, no enumeration)
    const demoRes = await app.request(
      "/api/auth/forgot-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "10.0.0.3" },
        body: JSON.stringify({ email: "lin.mei@trieduos.edu" }),
      },
      env,
    );
    expect(demoRes.status).toBe(200);
    expect(await demoRes.json()).toEqual({ ok: true });

    // 4) Rate limiting: after 5 requests for same IP/email, 6th returns 429 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      const r = await app.request(
        "/api/auth/forgot-password",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "192.168.1.99" },
          body: JSON.stringify({ email: `ratelimit-${i}@school.edu` }),
        },
        env,
      );
      expect(r.status).toBe(200);
    }

    const limitedRes = await app.request(
      "/api/auth/forgot-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "192.168.1.99" },
        body: JSON.stringify({ email: "ratelimit-6@school.edu" }),
      },
      env,
    );
    expect(limitedRes.status).toBe(429);
    const limitedBody = (await limitedRes.json()) as { error?: { code?: string } };
    expect(limitedBody.error?.code).toBe("RATE_LIMITED");
  });

  it("resets password with single-use token, revokes all prior sessions, and rejects replay & weak passwords (D1)", async () => {
    const app = createApp();
    const env = makeD1Env();
    const authService = new AuthService(env.DB);

    const regRes = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bob.reset@school.edu",
          password: "OldPassword123",
          displayName: "Bob Student",
          role: "student",
        }),
      },
      env,
    );
    expect(regRes.status).toBe(201);
    const { token: initialSessionToken } = (await regRes.json()) as { token: string };

    // Confirm initial session works
    const meBefore = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${initialSessionToken}` } },
      env,
    );
    expect(meBefore.status).toBe(200);

    // Issue reset token via AuthService so we have the raw token for test verification
    const issued = await authService.requestPasswordReset("bob.reset@school.edu", "10.1.1.1");
    expect(issued.issued).toBe(true);
    expect(issued.token).toBeTruthy();

    // Weak password rejected without consuming token
    const weakRes = await app.request(
      "/api/auth/reset-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: issued.token, newPassword: "short" }),
      },
      env,
    );
    expect(weakRes.status).toBe(400);
    const weakBody = (await weakRes.json()) as { error?: { code?: string } };
    expect(weakBody.error?.code).toBe("WEAK_PASSWORD");

    // Valid reset succeeds
    const resetRes = await app.request(
      "/api/auth/reset-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: issued.token, newPassword: "BrandNewPassword999" }),
      },
      env,
    );
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual({ ok: true });

    // Token cannot be replayed
    const replayRes = await app.request(
      "/api/auth/reset-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: issued.token, newPassword: "AnotherPassword888" }),
      },
      env,
    );
    expect(replayRes.status).toBe(400);
    const replayBody = (await replayRes.json()) as { error?: { code?: string } };
    expect(replayBody.error?.code).toBe("INVALID_RESET_TOKEN");

    // Prior session must be revoked (401)
    const meAfter = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${initialSessionToken}` } },
      env,
    );
    expect(meAfter.status).toBe(401);

    // Old password no longer works
    const oldLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "bob.reset@school.edu", password: "OldPassword123" }),
      },
      env,
    );
    expect(oldLogin.status).toBe(401);

    // New password works
    const newLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "bob.reset@school.edu", password: "BrandNewPassword999" }),
      },
      env,
    );
    expect(newLogin.status).toBe(200);
  });

  it("supports authenticated password change, blocks demo accounts, and revokes other sessions (D1)", async () => {
    const app = createApp();
    const env = makeD1Env();

    // Unauthenticated -> 401
    const unauth = await app.request(
      "/api/auth/change-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: "a", newPassword: "NewPassword123" }),
      },
      env,
    );
    expect(unauth.status).toBe(401);

    // Demo user -> 403 DEMO_ACCOUNT_RESTRICTED
    const demoLogin = await app.request(
      "/api/auth/demo",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "teacher" }),
      },
      env,
    );
    const { token: demoToken } = (await demoLogin.json()) as { token: string };

    const demoChange = await app.request(
      "/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${demoToken}`,
        },
        body: JSON.stringify({ currentPassword: "anything", newPassword: "NewPassword123" }),
      },
      env,
    );
    expect(demoChange.status).toBe(403);
    const demoChangeBody = (await demoChange.json()) as { error?: { code?: string } };
    expect(demoChangeBody.error?.code).toBe("DEMO_ACCOUNT_RESTRICTED");

    // Register a real parent user and create two sessions
    const regRes = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "carol.parent@school.edu",
          password: "StartPassword123",
          displayName: "Carol Parent",
          role: "parent",
        }),
      },
      env,
    );
    const { token: session1 } = (await regRes.json()) as { token: string };

    const login2 = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "carol.parent@school.edu", password: "StartPassword123" }),
      },
      env,
    );
    const { token: session2 } = (await login2.json()) as { token: string };

    // Wrong current password -> 400 INVALID_CURRENT_PASSWORD
    const wrongCurrent = await app.request(
      "/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session2}`,
        },
        body: JSON.stringify({
          currentPassword: "WrongPassword999",
          newPassword: "UpdatedPassword123",
        }),
      },
      env,
    );
    expect(wrongCurrent.status).toBe(400);
    const wrongCurrentBody = (await wrongCurrent.json()) as { error?: { code?: string } };
    expect(wrongCurrentBody.error?.code).toBe("INVALID_CURRENT_PASSWORD");

    // Valid change using session2
    const okChange = await app.request(
      "/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session2}`,
        },
        body: JSON.stringify({
          currentPassword: "StartPassword123",
          newPassword: "UpdatedPassword123",
        }),
      },
      env,
    );
    expect(okChange.status).toBe(200);
    expect(await okChange.json()).toEqual({ ok: true });

    // Other session (session1) is revoked
    const me1 = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${session1}` } },
      env,
    );
    expect(me1.status).toBe(401);

    // Current session (session2) remains active
    const me2 = await app.request(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${session2}` } },
      env,
    );
    expect(me2.status).toBe(200);

    // New password logs in cleanly
    const loginNew = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "carol.parent@school.edu", password: "UpdatedPassword123" }),
      },
      env,
    );
    expect(loginNew.status).toBe(200);
  });

  it("supports password reset in in-memory fallback mode when D1 is absent", async () => {
    const authService = new AuthService(undefined);
    const { user, token: sessionToken } = await authService.register({
      email: "mem.user@school.edu",
      password: "MemPassword123",
      displayName: "Memory User",
      role: "teacher",
    });

    const issued = await authService.requestPasswordReset(user.email, "127.0.0.1");
    expect(issued.issued).toBe(true);
    expect(issued.token).toBeTruthy();

    await authService.resetPassword(issued.token!, "MemNewPassword456");

    // Prior session revoked
    expect(await authService.getUserBySessionToken(sessionToken)).toBeNull();

    // New password works
    const loggedIn = await authService.login({
      email: user.email,
      password: "MemNewPassword456",
    });
    expect(loggedIn.user.id).toBe(user.id);
  });
});
