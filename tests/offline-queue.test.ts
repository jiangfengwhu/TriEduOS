import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_OFFLINE_ITEM_BYTES,
  OFFLINE_QUEUE_TTL_MS,
  MemoryOfflineQueueStorage,
  OfflineWriteQueueManager,
} from "../src/client/lib/offline-queue";

function stubNavigatorOnline(getter: () => boolean): void {
  vi.stubGlobal("navigator", {
    get onLine() {
      return getter();
    },
  });
}

describe("OfflineWriteQueueManager", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("isolates queued mutations strictly by userId + schoolId and clears all on logout-all", async () => {
    stubNavigatorOnline(() => false);
    const storage = new MemoryOfflineQueueStorage();
    const manager = new OfflineWriteQueueManager({ storage });

    await manager.setScope({ userId: "teacher-a", schoolId: "school-1" });
    await manager.enqueue({
      path: "/teacher/submissions/s1/grade",
      method: "POST",
      body: JSON.stringify({ score: 95 }),
      label: "批改张三作业",
      category: "grading",
    });
    expect(manager.getSnapshot().items).toHaveLength(1);

    // Switching to another account hides teacher-a's queued items
    await manager.setScope({ userId: "teacher-b", schoolId: "school-1" });
    expect(manager.getSnapshot().items).toHaveLength(0);

    // Same user in a different school is also isolated
    await manager.setScope({ userId: "teacher-a", schoolId: "school-2" });
    expect(manager.getSnapshot().items).toHaveLength(0);

    // Switching back restores teacher-a's queued item
    await manager.setScope({ userId: "teacher-a", schoolId: "school-1" });
    expect(manager.getSnapshot().items).toHaveLength(1);

    // Logout-all clears all accounts' queues from local storage
    await manager.clearAllQueues();
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(await storage.getAll()).toHaveLength(0);
  });

  it("enforces 64 KiB payload cap and prunes expired items after 7 days", async () => {
    stubNavigatorOnline(() => false);
    let nowMs = Date.parse("2026-04-01T08:00:00Z");
    const storage = new MemoryOfflineQueueStorage();
    const manager = new OfflineWriteQueueManager({
      storage,
      nowFn: () => nowMs,
    });

    await manager.setScope({ userId: "student-1", schoolId: "school-1" });

    const oversizedBody = "a".repeat(MAX_OFFLINE_ITEM_BYTES + 1);
    await expect(
      manager.enqueue({
        path: "/student/assignments/a1/submit",
        method: "POST",
        body: oversizedBody,
        label: "超大作业提交",
        category: "submission",
      }),
    ).rejects.toThrow("64 KiB");

    await manager.enqueue({
      path: "/student/assignments/a1/submit",
      method: "POST",
      body: JSON.stringify({ content: "作业答案" }),
      label: "提交数学作业",
      category: "submission",
    });
    expect(manager.getSnapshot().items).toHaveLength(1);

    // Advance beyond 7-day TTL and reload
    nowMs += OFFLINE_QUEUE_TTL_MS + 1000;
    await manager.reloadScopedItems();
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(await storage.getAll()).toHaveLength(0);
  });

  it("replays items in strict FIFO order with Idempotency-Key header", async () => {
    let online = false;
    stubNavigatorOnline(() => online);
    let nowMs = Date.parse("2026-04-01T08:00:00Z");
    const calls: Array<{ url: string; idempotencyKey: string | null; body: string }> = [];

    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: input,
        idempotencyKey: headers.get("Idempotency-Key"),
        body: String(init?.body ?? ""),
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const storage = new MemoryOfflineQueueStorage();
    const manager = new OfflineWriteQueueManager({
      storage,
      fetcher,
      nowFn: () => nowMs,
    });

    await manager.setScope({ userId: "teacher-1", schoolId: "school-1" });
    await manager.enqueue({
      path: "/teacher/submissions/s1/grade",
      method: "POST",
      body: JSON.stringify({ score: 88 }),
      label: "批改第一份",
      category: "grading",
      idempotencyKey: "idem_first_001",
    });
    nowMs += 1000;
    await manager.enqueue({
      path: "/teacher/submissions/s2/grade",
      method: "POST",
      body: JSON.stringify({ score: 92 }),
      label: "批改第二份",
      category: "grading",
      idempotencyKey: "idem_second_002",
    });

    online = true;
    await manager.replayQueue();

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain("/teacher/submissions/s1/grade");
    expect(calls[0].idempotencyKey).toBe("idem_first_001");
    expect(calls[1].url).toContain("/teacher/submissions/s2/grade");
    expect(calls[1].idempotencyKey).toBe("idem_second_002");
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(manager.getSnapshot().lastSyncedCount).toBe(2);
  });

  it("pauses without discarding on 401 (paused_auth) and 409 (paused_conflict), and supports manual retry/cancel", async () => {
    stubNavigatorOnline(() => true);
    let statusToReturn = 401;
    const fetcher = vi.fn(async () => {
      return new Response(JSON.stringify({ error: { message: "需要重新登录或数据冲突" } }), {
        status: statusToReturn,
        headers: { "Content-Type": "application/json" },
      });
    });

    const storage = new MemoryOfflineQueueStorage();
    const manager = new OfflineWriteQueueManager({
      storage,
      fetcher,
    });

    await manager.setScope({ userId: "parent-1", schoolId: "school-1" });
    const entry = await manager.enqueue({
      path: "/parent/children/c1/threads/t1/messages",
      method: "POST",
      body: JSON.stringify({ content: "老师您好" }),
      label: "发送家校留言",
      category: "message",
    });

    // 401 -> paused_auth (not dropped)
    await manager.replayQueue();
    expect(manager.getSnapshot().items).toHaveLength(1);
    expect(manager.getSnapshot().items[0].status).toBe("paused_auth");
    expect(manager.getSnapshot().pausedCount).toBe(1);

    // 409 -> paused_conflict on manual retry (not dropped)
    statusToReturn = 409;
    await manager.retryItem(entry.id);
    expect(manager.getSnapshot().items).toHaveLength(1);
    expect(manager.getSnapshot().items[0].status).toBe("paused_conflict");

    // 200 -> succeeds on manual retry
    statusToReturn = 200;
    await manager.retryItem(entry.id);
    expect(manager.getSnapshot().items).toHaveLength(0);

    // Enqueue another item and verify cancelItem removes it
    const toCancel = await manager.enqueue({
      path: "/parent/children/c1/threads/t1/messages",
      method: "POST",
      body: JSON.stringify({ content: "取消测试" }),
      label: "待取消留言",
      category: "message",
    });
    expect(manager.getSnapshot().items).toHaveLength(1);
    await manager.cancelItem(toCancel.id);
    expect(manager.getSnapshot().items).toHaveLength(0);
  });
});
