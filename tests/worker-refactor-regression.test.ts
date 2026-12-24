import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import {
  dayOrder,
  mapAnnouncementRow,
  requireD1Database,
  safeParseJson,
  VALID_DAYS,
  WorkbenchError,
} from "../src/worker/services/common";
import { WorkbenchError as ReexportedWorkbenchError } from "../src/worker/services/teacher-workbench";

const testEnv: Env = {
  APP_ENV: "test",
  APP_DOMAIN: "297782.xyz",
  AI_DEFAULT_PROVIDER: "workers-ai",
};

describe("Worker Shared Services Common Module", () => {
  it("re-exports the identical WorkbenchError class from teacher-workbench.ts", () => {
    expect(ReexportedWorkbenchError).toBe(WorkbenchError);
    const err = new WorkbenchError(400, "VALIDATION_ERROR", "bad input", { field: "title" });
    expect(err instanceof ReexportedWorkbenchError).toBe(true);
    expect(err.status).toBe(400);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.details).toEqual({ field: "title" });
  });

  it("orders days consistently and parses JSON safely with fallbacks", () => {
    expect(VALID_DAYS).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(dayOrder("Mon")).toBe(0);
    expect(dayOrder("Sun")).toBe(6);
    expect(safeParseJson<{ a: number }>('{"a":42}', { a: 0 })).toEqual({ a: 42 });
    expect(safeParseJson<string[]>("{bad-json", ["fallback"])).toEqual(["fallback"]);
    expect(safeParseJson<string[]>(null, ["empty"])).toEqual(["empty"]);
  });

  it("enforces DB_UNAVAILABLE via requireD1Database", () => {
    expect(() => requireD1Database(undefined)).toThrowError(WorkbenchError);
    try {
      requireD1Database(undefined);
    } catch (error) {
      expect(error).toBeInstanceOf(WorkbenchError);
      expect((error as WorkbenchError).status).toBe(503);
      expect((error as WorkbenchError).code).toBe("DB_UNAVAILABLE");
    }
    const fakeDb = {} as D1Database;
    expect(requireD1Database(fakeDb)).toBe(fakeDb);
  });

  it("maps AnnouncementRowBase uniformly with Boolean(is_pinned) and optional extras", () => {
    const mapped = mapAnnouncementRow(
      {
        id: "ann_1",
        class_id: "cls_1",
        author_user_id: "usr_t1",
        audience: "parents",
        title_zh: "通知",
        title_en: "Notice",
        body_zh: "内容",
        body_en: "Body",
        priority: "important",
        is_pinned: 1,
        published_at: "2026-01-01T00:00:00.000Z",
        author_name: "张老师",
        author_name_en: "Ms. Zhang",
      },
      {
        acknowledgedByMe: true,
        acknowledgedAt: "2026-01-02T00:00:00.000Z",
      },
    );

    expect(mapped).toEqual({
      id: "ann_1",
      classId: "cls_1",
      audience: "parents",
      titleZh: "通知",
      titleEn: "Notice",
      bodyZh: "内容",
      bodyEn: "Body",
      priority: "important",
      isPinned: true,
      authorId: "usr_t1",
      authorName: "张老师",
      authorNameEn: "Ms. Zhang",
      publishedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: null,
      lastRemindedAt: null,
      attachmentKey: null,
      attachmentName: null,
      attachmentMime: null,
      acknowledgedByMe: true,
      acknowledgedAt: "2026-01-02T00:00:00.000Z",
    });

    const unpinned = mapAnnouncementRow({
      id: "ann_2",
      class_id: null,
      author_user_id: "usr_t1",
      audience: "all",
      title_zh: "全校通知",
      title_en: "School Notice",
      body_zh: "内容",
      body_en: "Body",
      priority: "normal",
      is_pinned: 0,
      published_at: "2026-01-01T00:00:00.000Z",
      author_name: "张老师",
      author_name_en: "Ms. Zhang",
    });
    expect(unpinned.isPinned).toBe(false);
  });
});

describe("Worker Route Deduplication & Error Handling", () => {
  const app = createApp();

  it("preserves exact INVALID_PROVIDER messages for /api/ai/test vs other AI routes", async () => {
    const missingProvider = await app.request(
      "/api/ai/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      testEnv,
    );
    expect(missingProvider.status).toBe(400);
    expect(await missingProvider.json()).toEqual({
      error: { code: "INVALID_PROVIDER", message: "A valid provider ID is required" },
    });

    const invalidChatProvider = await app.request(
      "/api/ai/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "unknown-llm",
          messages: [{ role: "user", content: "Hello" }],
        }),
      },
      testEnv,
    );
    expect(invalidChatProvider.status).toBe(400);
    expect(await invalidChatProvider.json()).toEqual({
      error: { code: "INVALID_PROVIDER", message: "Unsupported provider: unknown-llm" },
    });
  });

  it("returns 400 INVALID_JSON without logging console.error for expected 4xx errors", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await app.request(
        "/api/auth/login",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-valid-json",
        },
        testEnv,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: { code: "INVALID_JSON", message: "Request body must be valid JSON" },
      });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("sanitizes unexpected 500 errors in production via app.onError and logs console.error", async () => {
    const brokenDb = {
      prepare() {
        throw new Error("Sensitive D1 internal stack detail");
      },
    } as unknown as D1Database;

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const prodRes = await app.request(
        "/api/auth/login",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "teacher@trieduos.edu", password: "Password123!" }),
        },
        { ...testEnv, APP_ENV: "production", DB: brokenDb },
      );
      expect(prodRes.status).toBe(500);
      expect(await prodRes.json()).toEqual({
        error: { code: "INTERNAL_ERROR", message: "Internal server error" },
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);

      const devRes = await app.request(
        "/api/auth/login",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "teacher@trieduos.edu", password: "Password123!" }),
        },
        { ...testEnv, APP_ENV: "development", DB: brokenDb },
      );
      expect(devRes.status).toBe(500);
      expect(await devRes.json()).toEqual({
        error: { code: "INTERNAL_ERROR", message: "Sensitive D1 internal stack detail" },
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("removes the unused GET /api/storage/objects endpoint (returns 404)", async () => {
    const res = await app.request("/api/storage/objects", undefined, testEnv);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "NOT_FOUND", message: "Route not found" },
    });
  });
});
