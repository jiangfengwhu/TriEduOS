import { describe, expect, it } from "vitest";
import type { WorkspaceDashboardResponse } from "../src/shared/types";
import { createApp } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { createTestD1Database, instrumentD1Database } from "./helpers/d1-sqlite";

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

  it("GET /api/workspace/:role batches D1 queries, bounds assignments, and prevents cross-class attendance truncation", async () => {
    const { db: rawDb, close } = createTestD1Database();
    try {
      const { db, metrics } = instrumentD1Database(rawDb);
      const d1Env: Env = { ...testEnv, DB: db };

      // Seed 40 newer attendance records for another student (usr_student_02)
      for (let i = 0; i < 40; i++) {
        const day = String((i % 28) + 1).padStart(2, "0");
        const month = i < 28 ? "05" : "06";
        await rawDb
          .prepare(
            `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
             VALUES (?, 'cls_elem_5a', 'usr_student_02', 'usr_teacher_02', ?, 'present', '', '')`,
          )
          .bind(`att_other_${i}`, `2026-${month}-${day}`)
          .run();
      }
      // Seed 5 older attendance records for usr_student_01
      for (let i = 1; i <= 5; i++) {
        await rawDb
          .prepare(
            `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
             VALUES (?, 'cls_mid_8a', 'usr_student_01', 'usr_teacher_01', ?, 'present', 'older', 'older')`,
          )
          .bind(`att_target_${i}`, `2025-11-0${i}`)
          .run();
      }

      const studentDemo = (await (
        await app.request(
          "/api/auth/demo",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ role: "student" }),
          },
          d1Env,
        )
      ).json()) as { token: string };

      metrics.reset();
      const studentRes = await app.request(
        "/api/workspace/student",
        { headers: { Authorization: `Bearer ${studentDemo.token}` } },
        d1Env,
      );
      expect(studentRes.status).toBe(200);
      const studentDash = (await studentRes.json()) as WorkspaceDashboardResponse;
      expect(metrics.batchCalls).toBeGreaterThanOrEqual(2);
      const targetDates = studentDash.attendance
        .filter((a) => a.studentId === "usr_student_01" && a.recordDate.startsWith("2025-11-0"))
        .map((a) => a.recordDate);
      expect(targetDates).toHaveLength(5);

      const assignmentSqls = metrics.executedSqls.filter((s) =>
        s.includes("WITH filtered_assignments AS"),
      );
      expect(assignmentSqls.length).toBeGreaterThanOrEqual(1);
      expect(assignmentSqls[0]).toContain("LIMIT 100");

      // Parent overview must NOT call R2 storage.list()
      let r2ListCalls = 0;
      const mockBucket = {
        async list() {
          r2ListCalls += 1;
          return { objects: [], truncated: false };
        },
      } as unknown as R2Bucket;

      const parentDemo = (await (
        await app.request(
          "/api/auth/demo",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ role: "parent" }),
          },
          d1Env,
        )
      ).json()) as { token: string };

      const overviewRes = await app.request(
        "/api/parent/children/usr_student_01/overview",
        { headers: { Authorization: `Bearer ${parentDemo.token}` } },
        { ...d1Env, MATERIALS_BUCKET: mockBucket },
      );
      expect(overviewRes.status).toBe(200);
      expect(r2ListCalls).toBe(0);
    } finally {
      close();
    }
  });
});
