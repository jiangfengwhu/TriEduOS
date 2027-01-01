import { isAbortLikeError } from "./abort";
import { API_BASE } from "./api-config";
import { reportApiError } from "./errorReporter";

export const OFFLINE_QUEUE_DB_NAME = "trieduos-offline-queue-v1";
export const OFFLINE_QUEUE_STORE_NAME = "mutations";
export const OFFLINE_QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_OFFLINE_ITEM_BYTES = 64 * 1024; // 64 KiB text/JSON limit
export const MAX_OFFLINE_AUTO_RETRIES = 5;
export const OFFLINE_RETRY_BASE_DELAY_MS = 1000;
export const OFFLINE_RETRY_MAX_DELAY_MS = 30_000;
export const OFFLINE_QUEUE_SYNCED_EVENT = "trieduos:offline-queue-synced";

export type OfflineQueueCategory = "grading" | "submission" | "message";

export type OfflineQueueItemStatus =
  | "queued"
  | "syncing"
  | "failed"
  | "paused_auth"
  | "paused_conflict";

export interface OfflineQueueScope {
  userId: string;
  schoolId: string;
}

export interface OfflineQueueRequestOptions {
  enabled: boolean;
  label: string;
  category: OfflineQueueCategory;
  idempotencyKey?: string;
}

export interface OfflineQueueItem {
  id: string;
  scopeKey: string;
  userId: string;
  schoolId: string;
  path: string;
  method: string;
  body: string;
  label: string;
  category: OfflineQueueCategory;
  idempotencyKey: string;
  status: OfflineQueueItemStatus;
  retryCount: number;
  lastError?: string;
  lastStatus?: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface OfflineQueueSyncedDetail {
  id: string;
  label: string;
  category: OfflineQueueCategory;
  path: string;
}

export interface OfflineQueueSnapshot {
  scope: OfflineQueueScope | null;
  items: OfflineQueueItem[];
  pendingCount: number;
  failedCount: number;
  pausedCount: number;
  pausedAuthCount: number;
  isSyncing: boolean;
  lastSyncedCount: number;
  lastSyncedAt: string | null;
}

export interface OfflineQueueStorageAdapter {
  getAll(): Promise<OfflineQueueItem[]>;
  put(item: OfflineQueueItem): Promise<void>;
  delete(id: string): Promise<void>;
  clearAll(): Promise<void>;
}

export class OfflineQueuedError extends Error {
  readonly entry: OfflineQueueItem;
  readonly isOfflineQueued = true;

  constructor(entry: OfflineQueueItem) {
    super(`当前网络离线，已将「${entry.label}」暂存至本地同步队列，恢复联网后将自动同步`);
    this.name = "OfflineQueuedError";
    this.entry = entry;
  }
}

export function isOfflineQueuedError(err: unknown): err is OfflineQueuedError {
  return (
    err instanceof OfflineQueuedError ||
    (typeof err === "object" &&
      err !== null &&
      "isOfflineQueued" in err &&
      (err as { isOfflineQueued?: unknown }).isOfflineQueued === true)
  );
}

export function buildOfflineQueueScopeKey(scope: OfflineQueueScope): string {
  const userSeg = scope.userId.trim().replaceAll(":", "_") || "anon";
  const schoolSeg = scope.schoolId.trim().replaceAll(":", "_") || "default";
  return `${userSeg}:${schoolSeg}`;
}

export function generateIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `idem_${crypto.randomUUID().replace(/-/g, "")}`;
    }
  } catch {
    // fallback below
  }
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 12);
  return `idem_${ts}_${rand}`;
}

function generateQueueItemId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `oq_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    }
  } catch {
    // fallback below
  }
  return `oq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function byteLengthOfString(str: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

export class MemoryOfflineQueueStorage implements OfflineQueueStorageAdapter {
  private map = new Map<string, OfflineQueueItem>();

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

class IndexedDBOfflineQueueStorage implements OfflineQueueStorageAdapter {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private fallback = new MemoryOfflineQueueStorage();
  private useFallback = false;

  private openDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      try {
        const req = indexedDB.open(OFFLINE_QUEUE_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(OFFLINE_QUEUE_STORE_NAME)) {
            const store = db.createObjectStore(OFFLINE_QUEUE_STORE_NAME, { keyPath: "id" });
            store.createIndex("scopeKey", "scopeKey", { unique: false });
            store.createIndex("createdAt", "createdAt", { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
      } catch (err) {
        reject(err);
      }
    });
    return this.dbPromise;
  }

  private async runTx<T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.openDB();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_QUEUE_STORE_NAME, mode);
      const store = tx.objectStore(OFFLINE_QUEUE_STORE_NAME);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB transaction failed"));
    });
  }

  async getAll(): Promise<OfflineQueueItem[]> {
    if (this.useFallback) return this.fallback.getAll();
    try {
      const rows = await this.runTx<OfflineQueueItem[]>("readonly", (s) => s.getAll());
      return Array.isArray(rows) ? rows : [];
    } catch {
      this.useFallback = true;
      return this.fallback.getAll();
    }
  }

  async put(item: OfflineQueueItem): Promise<void> {
    if (this.useFallback) return this.fallback.put(item);
    try {
      await this.runTx<IDBValidKey>("readwrite", (s) => s.put(item));
    } catch {
      this.useFallback = true;
      await this.fallback.put(item);
    }
  }

  async delete(id: string): Promise<void> {
    if (this.useFallback) return this.fallback.delete(id);
    try {
      await this.runTx<undefined>("readwrite", (s) => s.delete(id));
    } catch {
      this.useFallback = true;
      await this.fallback.delete(id);
    }
  }

  async clearAll(): Promise<void> {
    if (this.useFallback) return this.fallback.clearAll();
    try {
      await this.runTx<undefined>("readwrite", (s) => s.clear());
    } catch {
      this.useFallback = true;
      await this.fallback.clearAll();
    }
  }
}

export type OfflineReplayFetcher = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

type QueueListener = (snapshot: OfflineQueueSnapshot) => void;

export class OfflineWriteQueueManager {
  private storage: OfflineQueueStorageAdapter;
  private fetcher: OfflineReplayFetcher;
  private nowFn: () => number;
  private sleepFn: (ms: number) => Promise<void>;
  private scope: OfflineQueueScope | null = null;
  private items: OfflineQueueItem[] = [];
  private isSyncing = false;
  private lastSyncedCount = 0;
  private lastSyncedAt: string | null = null;
  private listeners = new Set<QueueListener>();
  private replayPromise: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private initializedListeners = false;

  constructor(opts?: {
    storage?: OfflineQueueStorageAdapter;
    fetcher?: OfflineReplayFetcher;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.storage = opts?.storage ?? new IndexedDBOfflineQueueStorage();
    this.fetcher =
      opts?.fetcher ?? ((input, init) => fetch(input, init));
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.sleepFn =
      opts?.sleepFn ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  ensureBrowserListeners(): void {
    if (this.initializedListeners || typeof window === "undefined") return;
    this.initializedListeners = true;

    window.addEventListener("online", () => {
      void this.replayQueue();
    });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && this.isBrowserOnline()) {
          void this.replayQueue();
        }
      });
    }
  }

  private isBrowserOnline(): boolean {
    if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") {
      return true;
    }
    return navigator.onLine;
  }

  getSnapshot(): OfflineQueueSnapshot {
    let pendingCount = 0;
    let failedCount = 0;
    let pausedCount = 0;
    let pausedAuthCount = 0;
    for (const item of this.items) {
      if (item.status === "queued" || item.status === "syncing") pendingCount++;
      else if (item.status === "failed") failedCount++;
      else if (item.status === "paused_auth") {
        pausedCount++;
        pausedAuthCount++;
      } else if (item.status === "paused_conflict") pausedCount++;
    }
    return {
      scope: this.scope ? { ...this.scope } : null,
      items: this.items.map((item) => ({ ...item })),
      pendingCount,
      failedCount,
      pausedCount,
      pausedAuthCount,
      isSyncing: this.isSyncing,
      lastSyncedCount: this.lastSyncedCount,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  subscribe(listener: QueueListener): () => void {
    this.ensureBrowserListeners();
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async setScope(scope: OfflineQueueScope | null): Promise<void> {
    this.ensureBrowserListeners();
    const nextKey = scope && scope.userId.trim() ? buildOfflineQueueScopeKey(scope) : null;
    const prevKey = this.scope ? buildOfflineQueueScopeKey(this.scope) : null;

    if (nextKey !== prevKey) {
      this.clearRetryTimer();
      this.lastSyncedCount = 0;
      this.lastSyncedAt = null;
    }

    this.scope =
      scope && scope.userId.trim()
        ? { userId: scope.userId.trim(), schoolId: scope.schoolId.trim() }
        : null;

    await this.reloadScopedItems();
    if (this.scope && this.isBrowserOnline() && this.items.some((i) => i.status === "queued")) {
      void this.replayQueue();
    }
  }

  getScope(): OfflineQueueScope | null {
    return this.scope ? { ...this.scope } : null;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  async reloadScopedItems(): Promise<OfflineQueueItem[]> {
    const all = await this.storage.getAll();
    const nowMs = this.nowFn();
    const activeScopeKey = this.scope ? buildOfflineQueueScopeKey(this.scope) : null;
    const scoped: OfflineQueueItem[] = [];

    for (const item of all) {
      const expMs = Date.parse(item.expiresAt);
      if (Number.isFinite(expMs) && expMs <= nowMs) {
        await this.storage.delete(item.id);
        continue;
      }
      if (activeScopeKey && item.scopeKey === activeScopeKey) {
        // Recover stale "syncing" items left over from a page reload
        if (item.status === "syncing" && !this.isSyncing) {
          item.status = "queued";
          await this.storage.put(item);
        }
        scoped.push(item);
      }
    }

    scoped.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.items = scoped;
    this.emit();
    return scoped;
  }

  async enqueue(input: {
    path: string;
    method: string;
    body: string;
    label: string;
    category: OfflineQueueCategory;
    idempotencyKey?: string;
  }): Promise<OfflineQueueItem> {
    if (!this.scope || !this.scope.userId) {
      throw new Error("未绑定当前登录账号作用域，无法写入离线队列");
    }
    const bytes = byteLengthOfString(input.body ?? "");
    if (bytes > MAX_OFFLINE_ITEM_BYTES) {
      throw new Error("离线暂存仅支持轻量文本与 JSON 内容（单条上限 64 KiB），请在联网后提交大体积内容");
    }

    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + OFFLINE_QUEUE_TTL_MS).toISOString();
    const scopeKey = buildOfflineQueueScopeKey(this.scope);

    const entry: OfflineQueueItem = {
      id: generateQueueItemId(),
      scopeKey,
      userId: this.scope.userId,
      schoolId: this.scope.schoolId,
      path: input.path,
      method: input.method.toUpperCase(),
      body: input.body ?? "",
      label: input.label.trim() || "离线写操作",
      category: input.category,
      idempotencyKey: input.idempotencyKey?.trim() || generateIdempotencyKey(),
      status: "queued",
      retryCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: expiresIso,
    };

    await this.storage.put(entry);
    await this.reloadScopedItems();
    return entry;
  }

  async cancelItem(id: string): Promise<void> {
    await this.storage.delete(id);
    await this.reloadScopedItems();
  }

  async retryItem(id: string): Promise<void> {
    const target = this.items.find((item) => item.id === id);
    if (!target) return;
    target.status = "queued";
    target.retryCount = 0;
    target.lastError = undefined;
    target.lastStatus = undefined;
    target.updatedAt = new Date(this.nowFn()).toISOString();
    await this.storage.put(target);
    await this.reloadScopedItems();
    await this.replayQueue();
  }

  /**
   * Resets all `paused_auth` items in the current user scope back to `queued`
   * (preserving their original Idempotency-Key) and triggers replayQueue() if online.
   */
  async resumePausedAuthAndReplay(): Promise<number> {
    if (!this.scope) return 0;
    await this.reloadScopedItems();
    const pausedAuthItems = this.items.filter((item) => item.status === "paused_auth");
    if (pausedAuthItems.length === 0) return 0;

    const nowIso = new Date(this.nowFn()).toISOString();
    for (const item of pausedAuthItems) {
      item.status = "queued";
      item.retryCount = 0;
      item.lastError = undefined;
      item.lastStatus = undefined;
      item.updatedAt = nowIso;
      await this.storage.put(item);
    }
    await this.reloadScopedItems();
    if (this.isBrowserOnline()) {
      await this.replayQueue();
    }
    return pausedAuthItems.length;
  }

  async clearAllQueues(): Promise<void> {
    this.clearRetryTimer();
    await this.storage.clearAll();
    this.items = [];
    this.isSyncing = false;
    this.lastSyncedCount = 0;
    this.lastSyncedAt = null;
    this.emit();
  }

  async replayQueue(): Promise<void> {
    if (!this.scope) return;
    if (this.replayPromise) return this.replayPromise;

    this.replayPromise = this.runReplayLoop().finally(() => {
      this.replayPromise = null;
    });
    return this.replayPromise;
  }

  private async runReplayLoop(): Promise<void> {
    if (!this.scope) return;
    const scopeKeyAtStart = buildOfflineQueueScopeKey(this.scope);

    await this.reloadScopedItems();
    const queued = this.items.filter((item) => item.status === "queued");
    if (queued.length === 0) return;

    this.clearRetryTimer();
    this.isSyncing = true;
    this.emit();

    let syncedThisRun = 0;
    let shouldScheduleRetry = false;
    let nextDelayMs = OFFLINE_RETRY_BASE_DELAY_MS;

    try {
      for (const item of queued) {
        // Abort immediately if user switched accounts or logged out mid-replay
        if (!this.scope || buildOfflineQueueScopeKey(this.scope) !== scopeKeyAtStart) {
          break;
        }
        if (!this.isBrowserOnline()) {
          break;
        }

        item.status = "syncing";
        item.updatedAt = new Date(this.nowFn()).toISOString();
        await this.storage.put(item);
        this.emit();

        let response: Response;
        try {
          response = await this.fetcher(`${API_BASE}${item.path}`, {
            method: item.method,
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": item.idempotencyKey,
            },
            body: item.body || undefined,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "网络连接中断，等待恢复后重试";
          item.retryCount += 1;
          item.lastError = `网络暂不可用：${message}`;
          item.updatedAt = new Date(this.nowFn()).toISOString();
          if (item.retryCount >= MAX_OFFLINE_AUTO_RETRIES) {
            item.status = "failed";
            if (!isAbortLikeError(err)) {
              reportApiError({
                path: `${API_BASE}${item.path}`,
                method: item.method,
                code: "OFFLINE_REPLAY_EXHAUSTED",
                message: `离线队列重放失败（已耗尽重试）：${message}`,
                error: err,
              });
            }
          } else {
            item.status = "queued";
            shouldScheduleRetry = true;
            nextDelayMs = Math.min(
              OFFLINE_RETRY_MAX_DELAY_MS,
              OFFLINE_RETRY_BASE_DELAY_MS * 2 ** (item.retryCount - 1),
            );
          }
          await this.storage.put(item);
          await this.reloadScopedItems();
          // Preserve strict FIFO ordering on transient network outage
          break;
        }

        if (response.ok) {
          await this.storage.delete(item.id);
          syncedThisRun += 1;
          this.dispatchSyncedEvent(item);
          await this.reloadScopedItems();
          continue;
        }

        const errorText = await extractResponseErrorMessage(response);
        item.lastStatus = response.status;
        item.updatedAt = new Date(this.nowFn()).toISOString();

        if (response.status === 401) {
          // Pause item without dropping user input; user must re-authenticate and retry
          item.status = "paused_auth";
          item.lastError = "登录态已失效（401），请原位重新登录后自动续传，已为您保留本地内容";
          await this.storage.put(item);
          await this.reloadScopedItems();
          continue;
        }

        if (response.status === 409) {
          // Pause item on server conflict without silently discarding
          item.status = "paused_conflict";
          item.lastError = errorText || "服务端数据已变更产生冲突（409），请核对后重试或取消";
          await this.storage.put(item);
          await this.reloadScopedItems();
          continue;
        }

        if (response.status >= 500 || response.status === 408 || response.status === 429) {
          item.retryCount += 1;
          item.lastError = errorText || `服务端暂时繁忙（HTTP ${response.status}）`;
          if (item.retryCount >= MAX_OFFLINE_AUTO_RETRIES) {
            item.status = "failed";
          } else {
            item.status = "queued";
            shouldScheduleRetry = true;
            nextDelayMs = Math.min(
              OFFLINE_RETRY_MAX_DELAY_MS,
              OFFLINE_RETRY_BASE_DELAY_MS * 2 ** (item.retryCount - 1),
            );
          }
          if (response.status >= 500 || item.status === "failed") {
            reportApiError({
              path: `${API_BASE}${item.path}`,
              method: item.method,
              status: response.status,
              code:
                item.status === "failed"
                  ? "OFFLINE_REPLAY_EXHAUSTED"
                  : "OFFLINE_REPLAY_SERVER_ERROR",
              message: item.lastError,
              requestId: response.headers.get("x-request-id") ?? undefined,
            });
          }
          await this.storage.put(item);
          await this.reloadScopedItems();
          if (item.status === "queued") {
            await this.sleepFn(Math.min(nextDelayMs, 50));
          }
          break;
        }

        // Other 4xx client errors: preserve item as failed for user inspection
        item.status = "failed";
        item.lastError = errorText || `同步失败（HTTP ${response.status}）`;
        await this.storage.put(item);
        await this.reloadScopedItems();
      }
    } finally {
      this.isSyncing = false;
      if (syncedThisRun > 0) {
        this.lastSyncedCount = syncedThisRun;
        this.lastSyncedAt = new Date(this.nowFn()).toISOString();
      }
      this.emit();

      if (shouldScheduleRetry && this.isBrowserOnline() && typeof setTimeout !== "undefined") {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.replayQueue();
        }, nextDelayMs);
      }
    }
  }

  private dispatchSyncedEvent(item: OfflineQueueItem): void {
    if (typeof window === "undefined") return;
    try {
      window.dispatchEvent(
        new CustomEvent<OfflineQueueSyncedDetail>(OFFLINE_QUEUE_SYNCED_EVENT, {
          detail: {
            id: item.id,
            label: item.label,
            category: item.category,
            path: item.path,
          },
        }),
      );
    } catch {
      // ignore non-browser env
    }
  }
}

async function extractResponseErrorMessage(response: Response): Promise<string> {
  try {
    const raw = await response.text();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw) as {
        error?: string | { message?: string };
        message?: string;
      };
      if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
      if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string") {
        return parsed.error.message.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    } catch {
      return raw.slice(0, 200);
    }
    return "";
  } catch {
    return "";
  }
}

export const offlineWriteQueue = new OfflineWriteQueueManager();

export function setOfflineQueueScope(scope: OfflineQueueScope | null): Promise<void> {
  return offlineWriteQueue.setScope(scope);
}

export function clearAllOfflineQueues(): Promise<void> {
  return offlineWriteQueue.clearAllQueues();
}
