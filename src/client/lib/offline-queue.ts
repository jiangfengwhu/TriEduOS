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

export type OfflineQueueStorageMode = "indexeddb" | "memory_fallback";

export interface OfflineQueueStorageStatus {
  mode: OfflineQueueStorageMode;
  warning: string | null;
}

export const OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING =
  "本地持久化存储暂不可用，当前仅暂存于内存，请勿刷新页面，联网后将自动同步";

export interface OfflineReplayResult {
  dispatched: boolean;
  joinedInFlight: boolean;
  syncedCount: number;
  failedCount: number;
  pausedAuthCount: number;
  pausedConflictCount: number;
  remainingQueuedCount: number;
  skippedReason?: "no_scope" | "offline" | "empty";
}

export type OfflineRetryItemOutcome =
  | "synced"
  | "queued_offline"
  | "queued_retry_scheduled"
  | "paused_auth"
  | "paused_conflict"
  | "failed"
  | "not_found"
  | "no_scope";

export interface OfflineRetryItemResult {
  itemId: string;
  dispatched: boolean;
  outcome: OfflineRetryItemOutcome;
  lastError?: string;
  lastStatus?: number;
  replay: OfflineReplayResult | null;
}

export interface FormattedOfflinePayload {
  copyText: string;
  fields: Array<{ label: string; value: string }>;
  rawFormatted: string;
  parsedStructured: boolean;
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
  storageMode: OfflineQueueStorageMode;
  storageWarning: string | null;
}

export interface OfflineQueueStorageAdapter {
  getAll(): Promise<OfflineQueueItem[]>;
  put(item: OfflineQueueItem): Promise<void>;
  delete(id: string): Promise<void>;
  clearAll(): Promise<void>;
  getStorageStatus?(): OfflineQueueStorageStatus;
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

export const OFFLINE_IDB_RECOVERY_PROBE_COOLDOWN_MS = 5_000;

export class IndexedDBOfflineQueueStorage implements OfflineQueueStorageAdapter {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private fallback = new MemoryOfflineQueueStorage();
  private useFallback = false;
  private lastProbeAt = 0;
  private probeCooldownMs: number;
  private nowFn: () => number;
  private onStatusChange?: (status: OfflineQueueStorageStatus) => void;

  constructor(opts?: {
    probeCooldownMs?: number;
    nowFn?: () => number;
    onStatusChange?: (status: OfflineQueueStorageStatus) => void;
  }) {
    this.probeCooldownMs = opts?.probeCooldownMs ?? OFFLINE_IDB_RECOVERY_PROBE_COOLDOWN_MS;
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.onStatusChange = opts?.onStatusChange;
  }

  getStorageStatus(): OfflineQueueStorageStatus {
    return this.useFallback
      ? {
          mode: "memory_fallback",
          warning: OFFLINE_STORAGE_MEMORY_FALLBACK_WARNING,
        }
      : {
          mode: "indexeddb",
          warning: null,
        };
  }

  private setFallbackMode(next: boolean): void {
    const changed = this.useFallback !== next;
    this.useFallback = next;
    if (next) {
      this.lastProbeAt = this.nowFn();
    }
    if (changed) {
      try {
        this.onStatusChange?.(this.getStorageStatus());
      } catch {
        // isolate listener errors
      }
    }
  }

  private resetConnection(): void {
    const prev = this.dbPromise;
    this.dbPromise = null;
    if (prev) {
      void prev
        .then((db) => {
          try {
            db.close();
          } catch {
            // ignore close errors
          }
        })
        .catch(() => {
          // ignore previously rejected open promises
        });
    }
  }

  private openDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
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
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            this.resetConnection();
          };
          db.onclose = () => {
            if (this.dbPromise === pending) {
              this.dbPromise = null;
            }
          };
          resolve(db);
        };
        req.onerror = () => {
          if (this.dbPromise === pending) {
            this.dbPromise = null;
          }
          reject(req.error ?? new Error("Failed to open IndexedDB"));
        };
        req.onblocked = () => {
          if (this.dbPromise === pending) {
            this.dbPromise = null;
          }
          reject(new Error("IndexedDB open request was blocked"));
        };
      } catch (err) {
        if (this.dbPromise === pending) {
          this.dbPromise = null;
        }
        reject(err);
      }
    });
    this.dbPromise = pending;
    return pending;
  }

  private async runTx<T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.openDB();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finishResolve = (value: T) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      try {
        const tx = db.transaction(OFFLINE_QUEUE_STORE_NAME, mode);
        const store = tx.objectStore(OFFLINE_QUEUE_STORE_NAME);
        const req = fn(store);
        req.onsuccess = () => finishResolve(req.result);
        req.onerror = () => finishReject(req.error ?? new Error("IndexedDB transaction failed"));
        tx.onabort = () => finishReject(tx.error ?? new Error("IndexedDB transaction aborted"));
        tx.onerror = () => finishReject(tx.error ?? new Error("IndexedDB transaction error"));
      } catch (err) {
        finishReject(err);
      }
    });
  }

  private async runTxWithRetry<T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    try {
      return await this.runTx(mode, fn);
    } catch {
      this.resetConnection();
      return await this.runTx(mode, fn);
    }
  }

  private shouldProbeRecovery(forceProbe: boolean): boolean {
    if (!this.useFallback) return false;
    if (forceProbe) return true;
    return this.nowFn() - this.lastProbeAt >= this.probeCooldownMs;
  }

  private async tryRecover(options?: { migrateFallback?: boolean }): Promise<boolean> {
    this.lastProbeAt = this.nowFn();
    this.resetConnection();
    try {
      // Probe read transaction to verify IndexedDB is healthy again
      await this.runTx<OfflineQueueItem[]>("readonly", (s) => s.getAll());
      if (options?.migrateFallback !== false) {
        const buffered = await this.fallback.getAll();
        for (const item of buffered) {
          await this.runTx<IDBValidKey>("readwrite", (s) => s.put(item));
        }
        await this.fallback.clearAll();
      } else {
        await this.fallback.clearAll();
      }
      this.setFallbackMode(false);
      return true;
    } catch {
      this.resetConnection();
      return false;
    }
  }

  async getAll(): Promise<OfflineQueueItem[]> {
    if (this.useFallback) {
      if (this.shouldProbeRecovery(false)) {
        const recovered = await this.tryRecover();
        if (!recovered) {
          return this.fallback.getAll();
        }
      } else {
        return this.fallback.getAll();
      }
    }
    try {
      const rows = await this.runTxWithRetry<OfflineQueueItem[]>("readonly", (s) => s.getAll());
      return Array.isArray(rows) ? rows : [];
    } catch {
      this.resetConnection();
      this.setFallbackMode(true);
      return this.fallback.getAll();
    }
  }

  async put(item: OfflineQueueItem): Promise<void> {
    if (this.useFallback) {
      if (this.shouldProbeRecovery(false)) {
        const recovered = await this.tryRecover();
        if (!recovered) {
          await this.fallback.put(item);
          return;
        }
      } else {
        await this.fallback.put(item);
        return;
      }
    }
    try {
      await this.runTxWithRetry<IDBValidKey>("readwrite", (s) => s.put(item));
    } catch {
      this.resetConnection();
      this.setFallbackMode(true);
      await this.fallback.put(item);
    }
  }

  async delete(id: string): Promise<void> {
    if (this.useFallback) {
      if (this.shouldProbeRecovery(false)) {
        const recovered = await this.tryRecover();
        if (!recovered) {
          await this.fallback.delete(id);
          return;
        }
      } else {
        await this.fallback.delete(id);
        return;
      }
    }
    try {
      await this.runTxWithRetry<undefined>("readwrite", (s) => s.delete(id));
      await this.fallback.delete(id);
    } catch {
      this.resetConnection();
      this.setFallbackMode(true);
      await this.fallback.delete(id);
    }
  }

  async clearAll(): Promise<void> {
    if (this.useFallback) {
      if (this.shouldProbeRecovery(false)) {
        const recovered = await this.tryRecover({ migrateFallback: false });
        if (!recovered) {
          await this.fallback.clearAll();
          return;
        }
      } else {
        await this.fallback.clearAll();
        return;
      }
    }
    try {
      await this.runTxWithRetry<undefined>("readwrite", (s) => s.clear());
      await this.fallback.clearAll();
    } catch {
      this.resetConnection();
      this.setFallbackMode(true);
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
  private replayPromise: Promise<OfflineReplayResult> | null = null;
  private replayRequested = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private initializedListeners = false;
  private clearRevision = 0;

  constructor(opts?: {
    storage?: OfflineQueueStorageAdapter;
    fetcher?: OfflineReplayFetcher;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.storage =
      opts?.storage ??
      new IndexedDBOfflineQueueStorage({
        nowFn: this.nowFn,
        onStatusChange: () => {
          this.emit();
        },
      });
    this.fetcher =
      opts?.fetcher ?? ((input, init) => fetch(input, init));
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
    const storageStatus = this.storage.getStorageStatus?.() ?? {
      mode: "indexeddb" as const,
      warning: null,
    };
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
      storageMode: storageStatus.mode,
      storageWarning: storageStatus.warning,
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
    if (this.replayPromise) {
      this.replayRequested = true;
    }
    return entry;
  }

  async cancelItem(id: string): Promise<void> {
    await this.storage.delete(id);
    await this.reloadScopedItems();
  }

  async retryItem(id: string): Promise<OfflineRetryItemResult> {
    if (!this.scope) {
      return {
        itemId: id,
        dispatched: false,
        outcome: "no_scope",
        replay: null,
      };
    }
    const target = this.items.find((item) => item.id === id);
    if (!target) {
      return {
        itemId: id,
        dispatched: false,
        outcome: "not_found",
        replay: null,
      };
    }

    if (target.status !== "syncing") {
      target.status = "queued";
      target.retryCount = 0;
      target.lastError = undefined;
      target.lastStatus = undefined;
      target.updatedAt = new Date(this.nowFn()).toISOString();
      await this.storage.put(target);
      await this.reloadScopedItems();
    }

    if (!this.isBrowserOnline()) {
      return {
        itemId: id,
        dispatched: false,
        outcome: "queued_offline",
        replay: null,
      };
    }

    const replay = await this.replayQueue();
    const after = this.items.find((item) => item.id === id);
    if (!after) {
      return {
        itemId: id,
        dispatched: true,
        outcome: "synced",
        replay,
      };
    }
    if (after.status === "paused_auth") {
      return {
        itemId: id,
        dispatched: true,
        outcome: "paused_auth",
        lastError: after.lastError,
        lastStatus: after.lastStatus,
        replay,
      };
    }
    if (after.status === "paused_conflict") {
      return {
        itemId: id,
        dispatched: true,
        outcome: "paused_conflict",
        lastError: after.lastError,
        lastStatus: after.lastStatus,
        replay,
      };
    }
    if (after.status === "failed") {
      return {
        itemId: id,
        dispatched: true,
        outcome: "failed",
        lastError: after.lastError,
        lastStatus: after.lastStatus,
        replay,
      };
    }
    return {
      itemId: id,
      dispatched: replay.dispatched,
      outcome: "queued_retry_scheduled",
      lastError: after.lastError,
      lastStatus: after.lastStatus,
      replay,
    };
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

  async getItemsForUser(userId: string): Promise<OfflineQueueItem[]> {
    const normalizedUserId = userId.trim();
    if (!normalizedUserId) return [];
    try {
      const all = await this.storage.getAll();
      const nowMs = this.nowFn();
      const matched: OfflineQueueItem[] = [];
      for (const item of all) {
        const expMs = Date.parse(item.expiresAt);
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          await this.storage.delete(item.id);
          continue;
        }
        if (item.userId.trim() === normalizedUserId) {
          matched.push({ ...item });
        }
      }
      matched.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return matched;
    } catch {
      return [];
    }
  }

  async clearQueueForUser(userId: string): Promise<number> {
    const normalizedUserId = userId.trim();
    if (!normalizedUserId) return 0;

    const matchesCurrentScope = this.scope?.userId.trim() === normalizedUserId;
    if (matchesCurrentScope) {
      this.clearRevision += 1;
      this.clearRetryTimer();
      this.replayRequested = false;
      this.items = [];
      this.isSyncing = false;
      this.lastSyncedCount = 0;
      this.lastSyncedAt = null;
    }

    let removedCount = 0;
    try {
      const all = await this.storage.getAll();
      for (const item of all) {
        if (item.userId.trim() === normalizedUserId) {
          await this.storage.delete(item.id);
          removedCount += 1;
        }
      }
    } catch {
      // Ignore storage errors (e.g. restricted browsing mode) while preserving memory cleanup
    }

    if (matchesCurrentScope || this.scope?.userId.trim() === normalizedUserId) {
      this.clearRetryTimer();
      this.replayRequested = false;
      this.items = [];
      this.isSyncing = false;
      this.lastSyncedCount = 0;
      this.lastSyncedAt = null;
      this.emit();
    }

    return removedCount;
  }

  async clearAllQueues(): Promise<void> {
    this.clearRevision += 1;
    this.clearRetryTimer();
    this.replayRequested = false;
    try {
      await this.storage.clearAll();
    } catch {
      // Ignore storage errors while preserving memory cleanup
    }
    this.items = [];
    this.isSyncing = false;
    this.lastSyncedCount = 0;
    this.lastSyncedAt = null;
    this.emit();
  }

  async replayQueue(): Promise<OfflineReplayResult> {
    if (!this.scope) {
      return {
        dispatched: false,
        joinedInFlight: false,
        syncedCount: 0,
        failedCount: 0,
        pausedAuthCount: 0,
        pausedConflictCount: 0,
        remainingQueuedCount: 0,
        skippedReason: "no_scope",
      };
    }
    if (!this.isBrowserOnline()) {
      return {
        dispatched: false,
        joinedInFlight: false,
        syncedCount: 0,
        failedCount: 0,
        pausedAuthCount: 0,
        pausedConflictCount: 0,
        remainingQueuedCount: this.items.filter((i) => i.status === "queued").length,
        skippedReason: "offline",
      };
    }
    if (this.replayPromise) {
      this.replayRequested = true;
      const joinedResult = await this.replayPromise;
      if (
        this.replayRequested &&
        this.scope &&
        this.isBrowserOnline() &&
        this.items.some((entry) => entry.status === "queued")
      ) {
        const followUp = await this.replayQueue();
        return {
          dispatched: joinedResult.dispatched || followUp.dispatched,
          joinedInFlight: true,
          syncedCount: joinedResult.syncedCount + followUp.syncedCount,
          failedCount: joinedResult.failedCount + followUp.failedCount,
          pausedAuthCount: joinedResult.pausedAuthCount + followUp.pausedAuthCount,
          pausedConflictCount: joinedResult.pausedConflictCount + followUp.pausedConflictCount,
          remainingQueuedCount: followUp.remainingQueuedCount,
        };
      }
      return {
        ...joinedResult,
        joinedInFlight: true,
      };
    }

    this.replayPromise = this.runReplayLoop().finally(() => {
      this.replayPromise = null;
    });
    return this.replayPromise;
  }

  private async runReplayLoop(): Promise<OfflineReplayResult> {
    if (!this.scope) {
      return {
        dispatched: false,
        joinedInFlight: false,
        syncedCount: 0,
        failedCount: 0,
        pausedAuthCount: 0,
        pausedConflictCount: 0,
        remainingQueuedCount: 0,
        skippedReason: "no_scope",
      };
    }
    if (!this.isBrowserOnline()) {
      return {
        dispatched: false,
        joinedInFlight: false,
        syncedCount: 0,
        failedCount: 0,
        pausedAuthCount: 0,
        pausedConflictCount: 0,
        remainingQueuedCount: this.items.filter((i) => i.status === "queued").length,
        skippedReason: "offline",
      };
    }

    const scopeKeyAtStart = buildOfflineQueueScopeKey(this.scope);
    const revisionAtStart = this.clearRevision;
    this.replayRequested = false;

    await this.reloadScopedItems();
    if (!this.items.some((item) => item.status === "queued")) {
      return {
        dispatched: false,
        joinedInFlight: false,
        syncedCount: 0,
        failedCount: 0,
        pausedAuthCount: 0,
        pausedConflictCount: 0,
        remainingQueuedCount: 0,
        skippedReason: "empty",
      };
    }

    this.clearRetryTimer();
    this.isSyncing = true;
    this.emit();

    let attemptedCount = 0;
    let syncedThisRun = 0;
    let failedThisRun = 0;
    let pausedAuthThisRun = 0;
    let pausedConflictThisRun = 0;
    let shouldScheduleRetry = false;
    let nextDelayMs = OFFLINE_RETRY_BASE_DELAY_MS;
    let aborted = false;

    try {
      while (!aborted) {
        // Abort immediately if user switched accounts, cleared queue, or logged out mid-replay
        if (
          !this.scope ||
          buildOfflineQueueScopeKey(this.scope) !== scopeKeyAtStart ||
          this.clearRevision !== revisionAtStart
        ) {
          aborted = true;
          break;
        }
        if (!this.isBrowserOnline()) {
          aborted = true;
          break;
        }

        // Dynamically read the next earliest queued item instead of using a stale snapshot
        await this.reloadScopedItems();
        const item = this.items.find((entry) => entry.status === "queued");
        if (!item) {
          if (this.replayRequested) {
            this.replayRequested = false;
            continue;
          }
          break;
        }
        this.replayRequested = false;

        attemptedCount += 1;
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
          if (this.clearRevision !== revisionAtStart) {
            aborted = true;
            break;
          }
          const message = err instanceof Error ? err.message : "网络连接中断，等待恢复后重试";
          item.retryCount += 1;
          item.lastError = `网络暂不可用：${message}`;
          item.updatedAt = new Date(this.nowFn()).toISOString();
          if (item.retryCount >= MAX_OFFLINE_AUTO_RETRIES) {
            item.status = "failed";
            failedThisRun += 1;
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
          aborted = true;
          break;
        }

        if (this.clearRevision !== revisionAtStart) {
          aborted = true;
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
          // Pause item without dropping user input and short-circuit remaining queued items
          item.status = "paused_auth";
          item.lastError = "登录态已失效（401），请原位重新登录后自动续传，已为您保留本地内容";
          pausedAuthThisRun += 1;
          await this.storage.put(item);
          await this.reloadScopedItems();
          aborted = true;
          break;
        }

        if (response.status === 409) {
          // Pause item on server conflict without silently discarding
          item.status = "paused_conflict";
          item.lastError = errorText || "服务端数据已变更产生冲突（409），请核对后重试或取消";
          pausedConflictThisRun += 1;
          await this.storage.put(item);
          await this.reloadScopedItems();
          continue;
        }

        if (response.status >= 500 || response.status === 408 || response.status === 429) {
          item.retryCount += 1;
          item.lastError = errorText || `服务端暂时繁忙（HTTP ${response.status}）`;
          if (item.retryCount >= MAX_OFFLINE_AUTO_RETRIES) {
            item.status = "failed";
            failedThisRun += 1;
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
          aborted = true;
          break;
        }

        // Other 4xx client errors: preserve item as failed for user inspection
        item.status = "failed";
        item.lastError = errorText || `同步失败（HTTP ${response.status}）`;
        failedThisRun += 1;
        await this.storage.put(item);
        await this.reloadScopedItems();
      }
    } finally {
      this.isSyncing = false;
      if (aborted) {
        this.replayRequested = false;
      }
      if (syncedThisRun > 0) {
        this.lastSyncedCount = syncedThisRun;
        this.lastSyncedAt = new Date(this.nowFn()).toISOString();
      }
      this.emit();

      if (
        shouldScheduleRetry &&
        this.clearRevision === revisionAtStart &&
        this.scope &&
        buildOfflineQueueScopeKey(this.scope) === scopeKeyAtStart &&
        this.isBrowserOnline() &&
        typeof setTimeout !== "undefined"
      ) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.replayQueue();
        }, nextDelayMs);
      }
    }

    return {
      dispatched: attemptedCount > 0,
      joinedInFlight: false,
      syncedCount: syncedThisRun,
      failedCount: failedThisRun,
      pausedAuthCount: pausedAuthThisRun,
      pausedConflictCount: pausedConflictThisRun,
      remainingQueuedCount: this.items.filter((entry) => entry.status === "queued").length,
    };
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

export function formatOfflineQueuePayload(
  item: Pick<OfflineQueueItem, "category" | "body" | "label">,
): FormattedOfflinePayload {
  const rawBody = (item.body ?? "").trim();
  if (!rawBody) {
    return {
      copyText: "",
      fields: [],
      rawFormatted: "（无暂存正文）",
      parsedStructured: false,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return {
      copyText: rawBody,
      fields: [{ label: "原始内容", value: rawBody }],
      rawFormatted: rawBody,
      parsedStructured: false,
    };
  }

  const rawFormatted = JSON.stringify(parsed, null, 2);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      copyText: rawFormatted,
      fields: [{ label: "原始内容", value: rawFormatted }],
      rawFormatted,
      parsedStructured: false,
    };
  }

  const data = parsed as Record<string, unknown>;
  const fields: Array<{ label: string; value: string }> = [];

  if (item.category === "grading") {
    if (typeof data.score === "number" && Number.isFinite(data.score)) {
      fields.push({ label: "分数", value: String(data.score) });
    }
    if (typeof data.status === "string" && data.status.trim()) {
      const statusMap: Record<string, string> = {
        graded: "已批改",
        excused: "免考/请假",
        pending: "待批改",
      };
      fields.push({
        label: "状态",
        value: statusMap[data.status] ?? data.status.trim(),
      });
    } else if (data.excused === true) {
      fields.push({ label: "状态", value: "免考/请假" });
    }
    if (typeof data.feedback === "string" && data.feedback.trim()) {
      fields.push({ label: "批改评语", value: data.feedback.trim() });
    }
    if (typeof data.gradeNote === "string" && data.gradeNote.trim()) {
      fields.push({ label: "成绩备注", value: data.gradeNote.trim() });
    }
    if (Array.isArray(data.rubricScores) && data.rubricScores.length > 0) {
      const lines = data.rubricScores
        .map((entry, idx) => {
          if (!entry || typeof entry !== "object") return null;
          const r = entry as Record<string, unknown>;
          const name =
            (typeof r.criterion === "string" && r.criterion.trim()) ||
            (typeof r.criterionId === "string" && r.criterionId.trim()) ||
            `评分项 ${idx + 1}`;
          const score = typeof r.score === "number" ? `${r.score} 分` : "";
          const note = typeof r.comment === "string" && r.comment.trim() ? `（${r.comment.trim()}）` : "";
          return `${name}${score ? `：${score}` : ""}${note}`;
        })
        .filter((line): line is string => Boolean(line));
      if (lines.length > 0) {
        fields.push({ label: "评分细则", value: lines.join("\n") });
      }
    }
    if (Array.isArray(data.questionScores) && data.questionScores.length > 0) {
      const lines = data.questionScores
        .map((entry, idx) => {
          if (!entry || typeof entry !== "object") return null;
          const q = entry as Record<string, unknown>;
          const qid =
            (typeof q.questionId === "string" && q.questionId.trim()) || `第 ${idx + 1} 题`;
          const score = typeof q.score === "number" ? `${q.score} 分` : "";
          const comment =
            typeof q.comment === "string" && q.comment.trim() ? `（${q.comment.trim()}）` : "";
          return `${qid}${score ? `：${score}` : ""}${comment}`;
        })
        .filter((line): line is string => Boolean(line));
      if (lines.length > 0) {
        fields.push({ label: "分题得分", value: lines.join("\n") });
      }
    }
  } else if (item.category === "submission") {
    if (typeof data.content === "string" && data.content.trim()) {
      fields.push({ label: "作业正文", value: data.content.trim() });
    }
    if (Array.isArray(data.quizAnswers) && data.quizAnswers.length > 0) {
      const lines = data.quizAnswers
        .map((entry, idx) => {
          if (!entry || typeof entry !== "object") return null;
          const a = entry as Record<string, unknown>;
          const qid =
            (typeof a.questionId === "string" && a.questionId.trim()) || `第 ${idx + 1} 题`;
          const ans = typeof a.answer === "string" ? a.answer.trim() : String(a.answer ?? "");
          return ans ? `${qid}：${ans}` : null;
        })
        .filter((line): line is string => Boolean(line));
      if (lines.length > 0) {
        fields.push({ label: "分题作答", value: lines.join("\n") });
      }
    }
    const attachmentCount = Array.isArray(data.attachmentKeys)
      ? data.attachmentKeys.length
      : typeof data.attachmentKey === "string" && data.attachmentKey.trim()
        ? 1
        : 0;
    if (attachmentCount > 0) {
      fields.push({ label: "附件", value: `已附带 ${attachmentCount} 个附件` });
    }
  } else if (item.category === "message") {
    if (typeof data.subject === "string" && data.subject.trim()) {
      fields.push({ label: "消息主题", value: data.subject.trim() });
    }
    const bodyText =
      (typeof data.body === "string" && data.body.trim()) ||
      (typeof data.content === "string" && data.content.trim()) ||
      "";
    if (bodyText) {
      fields.push({ label: "消息正文", value: bodyText });
    }
    if (typeof data.scheduledAt === "string" && data.scheduledAt.trim()) {
      fields.push({ label: "定时发送", value: data.scheduledAt.trim() });
    }
    if (typeof data.attachmentName === "string" && data.attachmentName.trim()) {
      fields.push({ label: "附件名称", value: data.attachmentName.trim() });
    }
  }

  if (fields.length === 0) {
    return {
      copyText: rawFormatted,
      fields: [{ label: "暂存内容", value: rawFormatted }],
      rawFormatted,
      parsedStructured: false,
    };
  }

  const copyText =
    fields.length === 1 &&
    (fields[0].label === "作业正文" ||
      fields[0].label === "消息正文" ||
      fields[0].label === "批改评语")
      ? fields[0].value
      : fields.map((f) => `${f.label}：${f.value}`).join("\n");

  return {
    copyText,
    fields,
    rawFormatted,
    parsedStructured: true,
  };
}

export const offlineWriteQueue = new OfflineWriteQueueManager();

export function setOfflineQueueScope(scope: OfflineQueueScope | null): Promise<void> {
  return offlineWriteQueue.setScope(scope);
}

export function getOfflineQueueItemsForUser(userId: string): Promise<OfflineQueueItem[]> {
  return offlineWriteQueue.getItemsForUser(userId);
}

export function clearOfflineQueueForUser(userId: string): Promise<number> {
  return offlineWriteQueue.clearQueueForUser(userId);
}

export function clearAllOfflineQueues(): Promise<void> {
  return offlineWriteQueue.clearAllQueues();
}
