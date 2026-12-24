import { describe, expect, it } from "vitest";
import { createApp } from "../src/worker/index";
import type { Env } from "../src/worker/env";

const testEnv: Env = {
  APP_ENV: "test",
  APP_DOMAIN: "297782.xyz",
  AI_DEFAULT_PROVIDER: "workers-ai",
};

describe("TriEduOS Worker API", () => {
  const app = createApp();

  it("GET /api/health returns service status and bindings metadata", async () => {
    const res = await app.request("/api/health", undefined, testEnv);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      status: string;
      service: string;
      domain: string;
      ai: { activeProvider: string };
    };
    expect(json.status).toBe("ok");
    expect(json.service).toBe("TriEduOS");
    expect(json.domain).toBe("297782.xyz");
    expect(json.ai.activeProvider).toBe("mock");
  });

  it("GET /api/ai/providers returns all configured and unconfigured providers including custom", async () => {
    const res = await app.request("/api/ai/providers", undefined, testEnv);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { providers: Array<{ id: string }> };
    expect(json.providers.length).toBe(6);
    expect(json.providers.map((p) => p.id)).toContain("custom");
  });

  it("POST /api/ai/test validates connection and returns latency/status", async () => {
    const res = await app.request(
      "/api/ai/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "mock" }),
      },
      testEnv,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; provider: string; latencyMs: number };
    expect(data.ok).toBe(true);
    expect(data.provider).toBe("mock");
    expect(data.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("POST /api/ai/chat validates input and returns a role-aware response", async () => {
    const badRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      },
      testEnv,
    );
    expect(badRes.status).toBe(400);

    const okRes = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "teacher",
          locale: "en",
          messages: [{ role: "user", content: "Linear functions lesson outline" }],
        }),
      },
      testEnv,
    );
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as { reply: string; usedFallback: boolean };
    expect(data.reply).toContain("Teacher Copilot");
    expect(data.usedFallback).toBe(true);
  });

  it("GET /api/workspace/:role serves teacher, student, and parent dashboards when authenticated via demo mode", async () => {
    for (const role of ["teacher", "student", "parent"] as const) {
      const demoRes = await app.request(
        "/api/auth/demo",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role }),
        },
        testEnv,
      );
      expect(demoRes.status).toBe(200);
      const { token } = (await demoRes.json()) as { token: string };

      const res = await app.request(
        `/api/workspace/${role}`,
        { headers: { Authorization: `Bearer ${token}` } },
        testEnv,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { role: string; school: { code: string } };
      expect(body.role).toBe(role);
      expect(body.school.code).toBe("STARLIGHT-K12");
    }

    const demoTeacher = (await (
      await app.request(
        "/api/auth/demo",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "teacher" }) },
        testEnv,
      )
    ).json()) as { token: string };
    const invalid = await app.request(
      "/api/workspace/unknown",
      { headers: { Authorization: `Bearer ${demoTeacher.token}` } },
      testEnv,
    );
    expect(invalid.status).toBe(400);
  });

  it("supports creating announcements, home-school messages, and uploading R2 materials when authenticated", async () => {
    const teacherDemo = (await (
      await app.request(
        "/api/auth/demo",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "teacher" }) },
        testEnv,
      )
    ).json()) as { token: string };

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${teacherDemo.token}`,
    };

    const annRes = await app.request(
      "/api/announcements",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          titleZh: "测试公告",
          bodyZh: "本周五下午召开教研会。",
          audience: "teachers",
          priority: "important",
        }),
      },
      testEnv,
    );
    expect(annRes.status).toBe(201);

    const msgRes = await app.request(
      "/api/messages",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          subject: "作业咨询",
          body: "请问数学练习第 6 题是否需要画图？",
        }),
      },
      testEnv,
    );
    expect(msgRes.status).toBe(201);

    const uploadRes = await app.request(
      "/api/storage/upload",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          category: "lesson-materials",
          scopeId: "crs_math_8a",
          filename: "unit4-notes.md",
          contentType: "text/markdown",
          content: "# Unit 4 Linear Functions",
        }),
      },
      testEnv,
    );
    expect(uploadRes.status).toBe(201);
    const { object } = (await uploadRes.json()) as { object: { key: string } };

    const downloadRes = await app.request(
      `/api/storage/download?key=${encodeURIComponent(object.key)}`,
      { headers: { Authorization: `Bearer ${teacherDemo.token}` } },
      testEnv,
    );
    expect(downloadRes.status).toBe(200);
    expect(await downloadRes.text()).toBe("# Unit 4 Linear Functions");
  });
});
