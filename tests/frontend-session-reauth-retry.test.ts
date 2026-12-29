import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  fetchBadgeSummary,
  isBackgroundPollingPaused,
  refreshAuthSession,
  requestJson,
  resetSessionRecoveryState,
  resolveSessionReauth,
  setSessionRecoveryCoordinator,
  setUnauthorizedHandler,
} from "../src/client/lib/api";
import {
  OfflineWriteQueueManager,
  type OfflineQueueItem,
  type OfflineQueueStorageAdapter,
} from "../src/client/lib/offline-queue";

class MemoryQueueStorage implements OfflineQueueStorageAdapter {
  private readonly map = new Map<string, OfflineQueueItem>();
  async getAll(): Promise<OfflineQueueItem[]> {
    return Array.from(this.map.values()).map((item) => ({ ...item }));
  }
  async put(item: OfflineQueueItem): Promise<void> {
    this.map.set(item.id, { ...item });
  }
  async delete(id: string): Promise<void> {
    this.map.delete(id);
  }
  async clearAll(): Promise<void> {
    this.map.clear();
  }
}

const ROOT = resolve(__dirname, "..");

afterEach(() => {
  resetSessionRecoveryState();
  setSessionRecoveryCoordinator(null);
  setUnauthorizedHandler(null);
  vi.restoreAllMocks();
});

describe("无感滑动续期、单飞 401 协调器与原位重认证重试", () => {
  it("并发 401 仅触发一次静默 POST /api/auth/refresh，成功后自动重放所有挂起请求并保留 Idempotency-Key", async () => {
    let refreshCalls = 0;
    let refreshed = false;
    const seenWriteIdempotencyKeys: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

        if (url.endsWith("/api/auth/refresh")) {
          refreshCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          refreshed = true;
          return new Response(
            JSON.stringify({
              user: {
                id: "usr_t1",
                schoolId: "sch_1",
                email: "t1@trieduos.edu",
                displayName: "林老师",
                displayNameEn: "Ms. Lin",
                role: "teacher",
                preferredLocale: "zh-CN",
              },
              expiresAt: "2026-04-01T00:00:00Z",
              extended: true,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        if (url.endsWith("/api/teacher/grades")) {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          seenWriteIdempotencyKeys.push(headers["Idempotency-Key"] ?? "");
        }

        if (!refreshed) {
          return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "expired" } }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        return new Response(JSON.stringify({ ok: true, url }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const onSilentRefreshSuccess = vi.fn();
    const onReauthRequired = vi.fn();
    setSessionRecoveryCoordinator({ onSilentRefreshSuccess, onReauthRequired });

    const [r1, r2, r3] = await Promise.all([
      requestJson<{ ok: boolean }>("/teacher/lesson-plans"),
      requestJson<{ ok: boolean }>("/teacher/classes"),
      requestJson<{ ok: boolean }>("/teacher/grades", {
        method: "POST",
        headers: { "Idempotency-Key": "idem-grade-save-001" },
        body: JSON.stringify({ score: 95 }),
      }),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(onReauthRequired).not.toHaveBeenCalled();
    expect(onSilentRefreshSuccess).toHaveBeenCalled();
    expect(seenWriteIdempotencyKeys).toEqual(["idem-grade-save-001", "idem-grade-save-001"]);
  });

  it("静默续期失败时仅唤起一次原位重认证弹窗，挂起并发写请求，同号重认证成功后自动重放", async () => {
    let reauthenticated = false;
    let refreshCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/api/auth/refresh")) {
          refreshCalls += 1;
          return new Response(JSON.stringify({ error: { code: "SESSION_REVOKED", message: "revoked" } }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (!reauthenticated) {
          return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "revoked" } }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ saved: true, url }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const onReauthRequired = vi.fn();
    setSessionRecoveryCoordinator({ onReauthRequired });

    const reqA = requestJson<{ saved: boolean }>("/teacher/lesson-plans/lp_1", {
      method: "PATCH",
      body: JSON.stringify({ title: "二次函数复习" }),
    });
    const reqB = requestJson<{ saved: boolean }>("/teacher/comments", {
      method: "POST",
      body: JSON.stringify({ content: "作业完成认真" }),
    });

    // 等待两个请求都进入原位重认证挂起状态
    await new Promise((r) => setTimeout(r, 30));
    expect(refreshCalls).toBe(1);
    expect(onReauthRequired).toHaveBeenCalledTimes(1);
    expect(isBackgroundPollingPaused()).toBe(true);

    // 模拟用户在原位弹窗完成同账号验证
    reauthenticated = true;
    resolveSessionReauth("recovered");

    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect(resA.saved).toBe(true);
    expect(resB.saved).toBe(true);
    expect(isBackgroundPollingPaused()).toBe(false);
  });

  it("异号切换或主动退出时调用 resolveSessionReauth('aborted')，丢弃旧挂起请求绝不重放", async () => {
    let targetCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/api/auth/refresh")) {
          return new Response(JSON.stringify({ error: { code: "SESSION_REVOKED", message: "revoked" } }), {
            status: 401,
          });
        }
        targetCalls += 1;
        return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "expired" } }), {
          status: 401,
        });
      }),
    );

    const onReauthRequired = vi.fn();
    setSessionRecoveryCoordinator({ onReauthRequired });

    const pendingWrite = requestJson("/teacher/grades/submit", {
      method: "POST",
      body: JSON.stringify({ score: 88 }),
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(onReauthRequired).toHaveBeenCalledTimes(1);
    resolveSessionReauth("aborted");

    await expect(pendingWrite).rejects.toBeInstanceOf(ApiError);
    // 仅发起过初始 1 次请求，未重放
    expect(targetCalls).toBe(1);
  });

  it("后台角标轮询 fetchBadgeSummary 遇 401 时暂停轮询并提示原位重认证，不挂入重试队列", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 })),
    );

    const onReauthRequired = vi.fn();
    setSessionRecoveryCoordinator({ onReauthRequired });

    // 后台轮询请求应立即结束（不挂起），同时暂停后续轮询并仅触发一次弹窗回调
    await expect(fetchBadgeSummary({ skipMessages: false })).rejects.toBeInstanceOf(ApiError);
    expect(onReauthRequired).toHaveBeenCalledTimes(1);
    expect(isBackgroundPollingPaused()).toBe(true);
  });

  it("POST /api/auth/refresh 位于 UNAUTHORIZED_EXCLUDED_PATHS，自身 401 不递归触发重认证回调", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "SESSION_REVOKED" } }), { status: 401 })),
    );

    const onReauthRequired = vi.fn();
    setSessionRecoveryCoordinator({ onReauthRequired });

    await expect(refreshAuthSession()).rejects.toBeInstanceOf(ApiError);
    expect(onReauthRequired).not.toHaveBeenCalled();
  });

  it("离线队列 paused_auth 项在原位重认证成功后自动重置为 queued 并附带原 Idempotency-Key 续传", async () => {
    const storage = new MemoryQueueStorage();
    let authed = false;
    const seenKeys: string[] = [];

    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenKeys.push(headers["Idempotency-Key"] ?? "");
      if (!authed) {
        return new Response(JSON.stringify({ error: { message: "Unauthorized" } }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const manager = new OfflineWriteQueueManager({ storage, fetcher });
    await manager.setScope({ userId: "usr_teacher_1", schoolId: "sch_1" });
    await manager.enqueue({
      path: "/teacher/submissions/sub_1/grade",
      method: "POST",
      body: JSON.stringify({ score: 92 }),
      label: "批改张宇涵作业",
      category: "grading",
      idempotencyKey: "idem-offline-reauth-01",
    });

    // 首次同步遇 401 -> paused_auth，不丢弃
    await manager.replayQueue();
    expect(manager.getSnapshot().pausedAuthCount).toBe(1);
    expect(manager.getSnapshot().items[0]?.status).toBe("paused_auth");

    // 原位重认证成功后自动恢复续传
    authed = true;
    const resumed = await manager.resumePausedAuthAndReplay();
    expect(resumed).toBe(1);
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(manager.getSnapshot().pausedAuthCount).toBe(0);
    expect(seenKeys).toEqual(["idem-offline-reauth-01", "idem-offline-reauth-01"]);
  });

  it("OfflineStatusBar 与 ReauthModal 静态契约：存在原位重新登录入口且禁止误触关闭", () => {
    const statusBarSrc = readFileSync(
      resolve(ROOT, "src/client/features/shell/OfflineStatusBar.tsx"),
      "utf8",
    );
    const modalSrc = readFileSync(
      resolve(ROOT, "src/client/features/auth/ReauthModal.tsx"),
      "utf8",
    );

    expect(statusBarSrc).toContain("offline-status-reauth-btn");
    expect(statusBarSrc).toContain("原位重新登录并续传");
    expect(statusBarSrc).toContain("重新认证并续传");
    expect(statusBarSrc).toContain("requestInPlaceReauth");

    expect(modalSrc).toContain("showCloseButton={false}");
    expect(modalSrc).toContain("onInteractOutside={(e) => e.preventDefault()}");
    expect(modalSrc).toContain("onEscapeKeyDown={(e) => e.preventDefault()}");
    expect(modalSrc).toContain("loginAccount");
    expect(modalSrc).toContain("切换账号 / 退出登录");
  });
});
