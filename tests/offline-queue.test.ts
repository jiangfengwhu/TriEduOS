import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_OFFLINE_ITEM_BYTES,
  OFFLINE_QUEUE_TTL_MS,
  OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING,
  IndexedDBOfflineQueueStorage,
  MemoryOfflineQueueStorage,
  OfflineWriteQueueManager,
  formatOfflineQueuePayload,
  type OfflineQueueItem,
} from "../src/client/lib/offline-queue";

const ROOT = resolve(process.cwd());

function stubNavigatorOnline(getter: () => boolean): void {
  vi.stubGlobal("navigator", {
    get onLine() {
      return getter();
    },
  });
}

function createMockIndexedDB(controller: {
  shouldFailOpen: () => boolean;
  shouldFailTx: () => boolean;
  storeData: Map<string, OfflineQueueItem>;
  openCount: number;
  closeCount: number;
}) {
  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
    };
    queueMicrotask(() => {
      if (controller.shouldFailTx()) {
        req.error = new Error("Simulated IDB transaction error") as unknown as DOMException;
        req.onerror?.(new Event("error"));
        return;
      }
      try {
        req.result = executor();
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.(new Event("error"));
      }
    });
    return req as unknown as IDBRequest<T>;
  }

  return {
    open: () => {
      controller.openCount += 1;
      const openReq = {
        result: null as unknown as IDBDatabase,
        error: null as DOMException | null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
        onsuccess: null as ((ev: Event) => unknown) | null,
        onerror: null as ((ev: Event) => unknown) | null,
        onblocked: null as ((ev: Event) => unknown) | null,
      };
      queueMicrotask(() => {
        if (controller.shouldFailOpen()) {
          openReq.error = new Error("Simulated IDB open error") as unknown as DOMException;
          openReq.onerror?.(new Event("error"));
          return;
        }
        const fakeDb = {
          objectStoreNames: {
            contains: () => true,
          },
          onversionchange: null as ((ev: Event) => unknown) | null,
          onclose: null as ((ev: Event) => unknown) | null,
          close: () => {
            controller.closeCount += 1;
          },
          transaction: () => {
            const tx = {
              error: null as DOMException | null,
              onabort: null as ((ev: Event) => unknown) | null,
              onerror: null as ((ev: Event) => unknown) | null,
              objectStore: () => ({
                getAll: () =>
                  makeRequest(() =>
                    Array.from(controller.storeData.values()).map((row) => ({ ...row })),
                  ),
                put: (item: OfflineQueueItem) =>
                  makeRequest(() => {
                    controller.storeData.set(item.id, { ...item });
                    return item.id as IDBValidKey;
                  }),
                delete: (id: string) =>
                  makeRequest(() => {
                    controller.storeData.delete(id);
                    return undefined;
                  }),
                clear: () =>
                  makeRequest(() => {
                    controller.storeData.clear();
                    return undefined;
                  }),
              }),
            };
            return tx as unknown as IDBTransaction;
          },
        };
        openReq.result = fakeDb as unknown as IDBDatabase;
        openReq.onsuccess?.(new Event("success"));
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  };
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

  it("drains items enqueued and retried concurrently during an in-flight replay and returns structured outcomes", async () => {
    stubNavigatorOnline(() => true);
    let nowMs = Date.parse("2026-04-02T09:00:00Z");
    const sentPaths: string[] = [];

    let releaseFirstRequest: (() => void) | null = null;
    const firstRequestStarted = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    const firstResponseDeferred: { resolve: ((res: Response) => void) | null } = {
      resolve: null,
    };

    let failRetryTargetOnce = true;
    const fetcher = vi.fn(async (input: string) => {
      sentPaths.push(input);
      if (input.includes("/submissions/s1/grade")) {
        releaseFirstRequest?.();
        return new Promise<Response>((resolve) => {
          firstResponseDeferred.resolve = resolve;
        });
      }
      if (input.includes("/submissions/s0/grade") && failRetryTargetOnce) {
        failRetryTargetOnce = false;
        return new Response(JSON.stringify({ error: "校验失败" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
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

    // Seed a failed item s0 first so we can manually retry it while s1 is in flight
    const failedEntry = await manager.enqueue({
      path: "/submissions/s0/grade",
      method: "PUT",
      body: JSON.stringify({ score: 85, feedback: "初稿" }),
      label: "失败项重试",
      category: "grading",
    });
    const firstReplay = await manager.replayQueue();
    expect(firstReplay.dispatched).toBe(true);
    expect(firstReplay.failedCount).toBe(1);
    expect(manager.getSnapshot().items[0].status).toBe("failed");

    // Enqueue s1 and start replayQueue; while s1 is hanging, enqueue s2 and retry s0
    nowMs += 1000;
    await manager.enqueue({
      path: "/submissions/s1/grade",
      method: "PUT",
      body: JSON.stringify({ score: 90 }),
      label: "首条同步项",
      category: "grading",
    });
    const inFlightReplay = manager.replayQueue();
    await firstRequestStarted;

    nowMs += 1000;
    await manager.enqueue({
      path: "/submissions/s2/grade",
      method: "PUT",
      body: JSON.stringify({ score: 96 }),
      label: "并发新增项",
      category: "grading",
    });

    const retryPromise = manager.retryItem(failedEntry.id);

    // Release s1 so the dynamic loop continues and drains both s0 (retried) and s2 (newly enqueued)
    firstResponseDeferred.resolve?.(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const [replayResult, retryResult] = await Promise.all([inFlightReplay, retryPromise]);

    expect(replayResult.dispatched).toBe(true);
    expect(replayResult.syncedCount).toBe(3);
    expect(replayResult.remainingQueuedCount).toBe(0);
    expect(retryResult.dispatched).toBe(true);
    expect(retryResult.outcome).toBe("synced");
    expect(retryResult.replay?.joinedInFlight).toBe(true);
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(sentPaths.filter((p) => p.includes("/submissions/s2/grade"))).toHaveLength(1);
    expect(sentPaths.filter((p) => p.includes("/submissions/s0/grade"))).toHaveLength(2);
  });

  it("short-circuits replay immediately on HTTP 401 and resumes remaining items in FIFO order after re-auth", async () => {
    stubNavigatorOnline(() => true);
    let nowMs = Date.parse("2026-04-02T10:00:00Z");
    let authed = false;
    const requestedPaths: string[] = [];

    const fetcher = vi.fn(async (input: string) => {
      requestedPaths.push(input);
      if (!authed) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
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

    await manager.setScope({ userId: "teacher-401", schoolId: "school-1" });
    await manager.enqueue({
      path: "/submissions/a1/grade",
      method: "PUT",
      body: JSON.stringify({ score: 80 }),
      label: "第1条批改",
      category: "grading",
    });
    nowMs += 1000;
    await manager.enqueue({
      path: "/submissions/a2/grade",
      method: "PUT",
      body: JSON.stringify({ score: 85 }),
      label: "第2条批改",
      category: "grading",
    });
    nowMs += 1000;
    await manager.enqueue({
      path: "/submissions/a3/grade",
      method: "PUT",
      body: JSON.stringify({ score: 90 }),
      label: "第3条批改",
      category: "grading",
    });

    const firstResult = await manager.replayQueue();
    // Strictly 1 network request on 401 short-circuit
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(firstResult.pausedAuthCount).toBe(1);
    expect(firstResult.remainingQueuedCount).toBe(2);

    const snap = manager.getSnapshot();
    expect(snap.items).toHaveLength(3);
    expect(snap.items[0].status).toBe("paused_auth");
    expect(snap.items[1].status).toBe("queued");
    expect(snap.items[2].status).toBe("queued");
    expect(snap.pausedAuthCount).toBe(1);
    expect(snap.pendingCount).toBe(2);

    // After in-place re-authentication, resumePausedAuthAndReplay replays all 3 in strict FIFO order
    authed = true;
    requestedPaths.length = 0;
    const resumed = await manager.resumePausedAuthAndReplay();
    expect(resumed).toBe(1);
    expect(manager.getSnapshot().items).toHaveLength(0);
    expect(requestedPaths).toHaveLength(3);
    expect(requestedPaths[0]).toContain("/submissions/a1/grade");
    expect(requestedPaths[1]).toContain("/submissions/a2/grade");
    expect(requestedPaths[2]).toContain("/submissions/a3/grade");
  });

  it("reconnects on transient IndexedDB transaction error, degrades with warning on persistent outage, and recovers automatically", async () => {
    stubNavigatorOnline(() => false);
    let nowMs = Date.parse("2026-04-02T11:00:00Z");
    let failOpen = false;
    let failAllTx = false;
    let remainingTxFailures = 1;
    const storeData = new Map<string, OfflineQueueItem>();
    const controller = {
      shouldFailOpen: () => failOpen,
      shouldFailTx: () => {
        if (failAllTx) return true;
        if (remainingTxFailures > 0) {
          remainingTxFailures -= 1;
          return true;
        }
        return false;
      },
      storeData,
      openCount: 0,
      closeCount: 0,
    };

    vi.stubGlobal("indexedDB", createMockIndexedDB(controller));

    const storage = new IndexedDBOfflineQueueStorage({
      probeCooldownMs: 5_000,
      nowFn: () => nowMs,
    });
    const manager = new OfflineWriteQueueManager({
      storage,
      nowFn: () => nowMs,
    });

    await manager.setScope({ userId: "student-idb", schoolId: "school-1" });

    // Single transient transaction failure -> resets connection & retries once -> stays in indexeddb mode
    expect(manager.getSnapshot().storageMode).toBe("indexeddb");
    expect(manager.getSnapshot().storageWarning).toBeNull();
    expect(controller.openCount).toBeGreaterThanOrEqual(2);

    await manager.enqueue({
      path: "/assignments/hw1/submit",
      method: "POST",
      body: JSON.stringify({ content: "持久化作业1" }),
      label: "提交作业1",
      category: "submission",
    });
    expect(manager.getSnapshot().storageMode).toBe("indexeddb");
    expect(storeData.size).toBe(1);

    // Persistent IndexedDB failure -> degrades to memory_fallback and exposes warning
    failAllTx = true;
    failOpen = true;
    nowMs += 1000;
    await manager.enqueue({
      path: "/assignments/hw2/submit",
      method: "POST",
      body: JSON.stringify({ content: "降级内存暂存作业2" }),
      label: "提交作业2",
      category: "submission",
    });
    const degradedSnap = manager.getSnapshot();
    expect(degradedSnap.storageMode).toBe("memory_fallback");
    expect(degradedSnap.storageWarning).toBe(OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING);
    expect(degradedSnap.items.some((i) => i.label === "提交作业2")).toBe(true);

    // IndexedDB becomes healthy again; once probe cooldown passes, storage auto-recovers and migrates fallback items
    failAllTx = false;
    failOpen = false;
    nowMs += 6_000;
    await manager.reloadScopedItems();
    const recoveredSnap = manager.getSnapshot();
    expect(recoveredSnap.storageMode).toBe("indexeddb");
    expect(recoveredSnap.storageWarning).toBeNull();
    expect(recoveredSnap.items).toHaveLength(2);
    expect(storeData.size).toBe(2);
  });

  it("formats grading, submission, message, and malformed payloads into readable copy text", () => {
    const grading = formatOfflineQueuePayload({
      category: "grading",
      label: "批改张三作业",
      body: JSON.stringify({ score: 94, feedback: "解题步骤清晰，注意单位换算。" }),
    });
    expect(grading.parsedStructured).toBe(true);
    expect(grading.copyText).toContain("分数：94");
    expect(grading.copyText).toContain("解题步骤清晰，注意单位换算。");

    const submission = formatOfflineQueuePayload({
      category: "submission",
      label: "提交语文作文",
      body: JSON.stringify({ content: "春天的校园格外生机勃勃。" }),
    });
    expect(submission.parsedStructured).toBe(true);
    expect(submission.copyText).toBe("春天的校园格外生机勃勃。");

    const message = formatOfflineQueuePayload({
      category: "message",
      label: "发送家校留言",
      body: JSON.stringify({ subject: "请假说明", body: "孩子今天发烧，请假一天。" }),
    });
    expect(message.parsedStructured).toBe(true);
    expect(message.copyText).toContain("消息主题：请假说明");
    expect(message.copyText).toContain("消息正文：孩子今天发烧，请假一天。");

    const malformed = formatOfflineQueuePayload({
      category: "message",
      label: "非 JSON 原文",
      body: "原始文本内容",
    });
    expect(malformed.parsedStructured).toBe(false);
    expect(malformed.copyText).toBe("原始文本内容");
  });

  it("OfflineStatusBar UI 契约：内存降级告警、真实反馈、复制/详情弹窗与删除二次确认且抽屉内无表单输入", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/shell/OfflineStatusBar.tsx"),
      "utf8",
    );

    // 内存降级警示横幅同时存在于顶部状态栏与队列抽屉
    expect(src).toContain("offline-storage-warning-banner");
    expect(src).toContain("offline-drawer-storage-warning");
    expect(src).toContain("OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING");

    // 真实重放结果反馈，不再无条件提示虚假「已重新发起同步」
    expect(src).not.toContain("已重新发起同步");
    expect(src).toContain("result.outcome");

    // 复制正文与宽幅居中暂存详情弹窗
    expect(src).toContain("formatOfflineQueuePayload");
    expect(src).toContain("offline-queue-copy-");
    expect(src).toContain("offline-queue-detail-");
    expect(src).toContain("offline-queue-detail-dialog");
    expect(src).toContain("sm:max-w-2xl");

    // 冲突项移除盲目重试按钮，删除冲突/失败/鉴权暂停项经过 AlertDialog 二次确认
    expect(src).toContain("!isConflict");
    expect(src).toContain("AlertDialog");
    expect(src).toContain("offline-queue-cancel-confirm-dialog");
    expect(src).toContain("offline-cancel-confirm-abort");
    expect(src).toContain("offline-cancel-confirm-proceed");

    // 护栏：抽屉与详情弹窗内严禁放置输入表单控件
    expect(src).not.toMatch(/<(?:input|textarea|form)\b/i);
  });

  it("clearQueueForUser 仅精准清除目标用户离线条目，保留其他已保存账号队列", async () => {
    stubNavigatorOnline(() => false);
    const storage = new MemoryOfflineQueueStorage();
    const manager = new OfflineWriteQueueManager({ storage });

    // 用户 A 在两个学校作用域下各写入一条离线记录
    await manager.setScope({ userId: "student-a", schoolId: "school-1" });
    await manager.enqueue({
      path: "/student/assignments/hw-1/submit",
      method: "POST",
      body: JSON.stringify({ content: "学生A作业答案" }),
      label: "提交数学作业",
      category: "submission",
    });
    await manager.setScope({ userId: "student-a", schoolId: "school-2" });
    await manager.enqueue({
      path: "/messages/send",
      method: "POST",
      body: JSON.stringify({ body: "学生A私信" }),
      label: "发送家校留言",
      category: "message",
    });

    // 用户 B 写入一条离线记录并保持为当前活跃作用域
    await manager.setScope({ userId: "student-b", schoolId: "school-1" });
    await manager.enqueue({
      path: "/student/assignments/hw-2/submit",
      method: "POST",
      body: JSON.stringify({ content: "学生B作业答案" }),
      label: "提交语文作业",
      category: "submission",
    });

    expect(await manager.getItemsForUser("student-a")).toHaveLength(2);
    expect(await manager.getItemsForUser("student-b")).toHaveLength(1);

    // 移除用户 A 时仅清除用户 A 的所有条目，不影响用户 B 的活跃队列与存储
    const removed = await manager.clearQueueForUser("student-a");
    expect(removed).toBe(2);
    expect(await manager.getItemsForUser("student-a")).toHaveLength(0);
    expect(await manager.getItemsForUser("student-b")).toHaveLength(1);
    expect(manager.getSnapshot().items).toHaveLength(1);
    expect(manager.getSnapshot().items[0].userId).toBe("student-b");

    // 清除当前活跃用户 B 时，同时清空存储与内存快照
    const removedB = await manager.clearQueueForUser("student-b");
    expect(removedB).toBe(1);
    expect(await storage.getAll()).toHaveLength(0);
    expect(manager.getSnapshot().items).toHaveLength(0);
  });

  it("clearQueueForUser 清理当前活跃用户时同步终止重试定时器与内存缓存", async () => {
    vi.useFakeTimers();
    try {
      stubNavigatorOnline(() => true);
      const fetcher = vi.fn(async () => {
        throw new Error("Simulated offline network error");
      });
      const storage = new MemoryOfflineQueueStorage();
      const manager = new OfflineWriteQueueManager({ storage, fetcher });

      await manager.setScope({ userId: "parent-a", schoolId: "school-1" });
      await manager.enqueue({
        path: "/parent/messages/send",
        method: "POST",
        body: JSON.stringify({ body: "家长留言明文" }),
        label: "发送家长留言",
        category: "message",
      });

      // 首次重放失败后应调度指数退避重试定时器
      await manager.replayQueue();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(manager.getSnapshot().items).toHaveLength(1);

      // 退出登录清理当前用户离线队列后，应终止重试定时器并清空内存缓存
      const removed = await manager.clearQueueForUser("parent-a");
      expect(removed).toBe(1);
      expect(manager.getSnapshot().items).toHaveLength(0);
      expect(await storage.getAll()).toHaveLength(0);

      // 推进计时器，确认不会再触发任何残留重试请求
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
