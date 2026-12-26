import type {
  ParentChildHubResponse,
  ParentUnifiedFeedResponse,
  StudentHubResponse,
} from "../../shared/types";
import { fetchParentChildHub, fetchParentUnifiedFeed, fetchStudentHub } from "./api";
import { clearInFlightRequests, runInFlightDedup } from "./polling";

interface PrefetchEntry<T> {
  data?: T;
  promise?: Promise<T>;
  controller?: AbortController;
  settledAt?: number;
}

const PREFETCH_TTL_MS = 15_000;
const SNAPSHOT_TTL_MS = 5 * 60_000;
const studentHubCache = new Map<string, PrefetchEntry<StudentHubResponse>>();
const parentHubCache = new Map<string, PrefetchEntry<ParentChildHubResponse>>();
// 按 userId::studentId 缓存最近加载的单孩 Hub 快照，支持无闪烁平滑切换子女视图
const parentHubSnapshotCache = new Map<string, { data: ParentChildHubResponse; cachedAt: number }>();
// 按 userId 缓存跨子女聚合动态流快照
const parentUnifiedFeedSnapshotCache = new Map<
  string,
  { data: ParentUnifiedFeedResponse; cachedAt: number }
>();

function createAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function isEntryFresh<T>(
  entry: PrefetchEntry<T> | undefined,
): entry is PrefetchEntry<T> & { data: T; settledAt: number } {
  if (!entry || entry.data === undefined || entry.settledAt === undefined) return false;
  return Date.now() - entry.settledAt <= PREFETCH_TTL_MS;
}

/**
 * Starts an early parallel prefetch for the authenticated student's hub data.
 * Deduplicates concurrent requests via `runInFlightDedup` and isolates by `userId`.
 */
export function prefetchStudentHub(
  userId: string,
  fetcher: (signal?: AbortSignal) => Promise<StudentHubResponse> = fetchStudentHub,
): Promise<StudentHubResponse> {
  const existing = studentHubCache.get(userId);
  if (existing?.promise) return existing.promise;
  if (isEntryFresh(existing)) return Promise.resolve(existing.data!);

  const controller = new AbortController();
  const dedupKey = `prefetch:student-hub:${userId}`;
  const entry: PrefetchEntry<StudentHubResponse> = { controller };

  const promise = runInFlightDedup(dedupKey, () => fetcher(controller.signal))
    .then((data) => {
      if (studentHubCache.get(userId) === entry) {
        entry.data = data;
        entry.settledAt = Date.now();
        entry.promise = undefined;
      }
      return data;
    })
    .catch((err) => {
      if (studentHubCache.get(userId) === entry) {
        studentHubCache.delete(userId);
      }
      throw err;
    });

  entry.promise = promise;
  studentHubCache.set(userId, entry);
  return promise;
}

/**
 * Consumes a prefetched or in-flight student hub request if available for `userId`,
 * otherwise falls back to a fresh deduplicated fetch respecting `signal`.
 */
export function consumeOrFetchStudentHub(
  userId: string,
  signal?: AbortSignal,
  options?: {
    forceRefresh?: boolean;
    fetcher?: (signal?: AbortSignal) => Promise<StudentHubResponse>;
  },
): Promise<StudentHubResponse> {
  const fetcher = options?.fetcher ?? fetchStudentHub;
  if (options?.forceRefresh) {
    invalidateStudentHubPrefetch(userId);
  }

  const existing = studentHubCache.get(userId);
  if (existing) {
    if (isEntryFresh(existing)) {
      studentHubCache.delete(userId);
      if (signal?.aborted) return Promise.reject(createAbortError());
      return Promise.resolve(existing.data!);
    }
    if (existing.promise) {
      const consumed = existing.promise.then((data) => {
        if (studentHubCache.get(userId) === existing) {
          studentHubCache.delete(userId);
        }
        return data;
      });
      return awaitWithSignal(consumed, signal);
    }
    studentHubCache.delete(userId);
  }

  return awaitWithSignal(
    runInFlightDedup(`student-hub:${userId}`, () => fetcher(signal)),
    signal,
  );
}

/**
 * Starts an early parallel prefetch for a parent's selected child hub data.
 * Keyed strictly by `userId::studentId` to prevent cross-child data leakage.
 */
export function prefetchParentChildHub(
  userId: string,
  studentId: string,
  fetcher: (studentId: string, signal?: AbortSignal) => Promise<ParentChildHubResponse> = fetchParentChildHub,
): Promise<ParentChildHubResponse> {
  const cacheKey = `${userId}::${studentId}`;
  const existing = parentHubCache.get(cacheKey);
  if (existing?.promise) return existing.promise;
  if (isEntryFresh(existing)) return Promise.resolve(existing.data!);

  const controller = new AbortController();
  const dedupKey = `prefetch:parent-hub:${cacheKey}`;
  const entry: PrefetchEntry<ParentChildHubResponse> = { controller };

  const promise = runInFlightDedup(dedupKey, () => fetcher(studentId, controller.signal))
    .then((data) => {
      if (parentHubCache.get(cacheKey) === entry) {
        entry.data = data;
        entry.settledAt = Date.now();
        entry.promise = undefined;
      }
      setCachedParentChildHub(userId, studentId, data);
      return data;
    })
    .catch((err) => {
      if (parentHubCache.get(cacheKey) === entry) {
        parentHubCache.delete(cacheKey);
      }
      throw err;
    });

  entry.promise = promise;
  parentHubCache.set(cacheKey, entry);
  return promise;
}

/**
 * Consumes a prefetched or in-flight parent child hub request if available for
 * `userId::studentId`, otherwise performs a fresh fetch respecting `signal`.
 */
export function consumeOrFetchParentChildHub(
  userId: string,
  studentId: string,
  signal?: AbortSignal,
  options?: {
    forceRefresh?: boolean;
    fetcher?: (studentId: string, signal?: AbortSignal) => Promise<ParentChildHubResponse>;
  },
): Promise<ParentChildHubResponse> {
  const fetcher = options?.fetcher ?? fetchParentChildHub;
  const cacheKey = `${userId}::${studentId}`;
  if (options?.forceRefresh) {
    invalidateParentChildHubPrefetch(userId, studentId);
  }

  const existing = parentHubCache.get(cacheKey);
  if (existing) {
    if (isEntryFresh(existing)) {
      parentHubCache.delete(cacheKey);
      if (signal?.aborted) return Promise.reject(createAbortError());
      return Promise.resolve(existing.data!);
    }
    if (existing.promise) {
      const consumed = existing.promise.then((data) => {
        if (parentHubCache.get(cacheKey) === existing) {
          parentHubCache.delete(cacheKey);
        }
        return data;
      });
      return awaitWithSignal(consumed, signal);
    }
    parentHubCache.delete(cacheKey);
  }

  return awaitWithSignal(
    runInFlightDedup(`parent-hub:${cacheKey}`, () => fetcher(studentId, signal)).then((data) => {
      setCachedParentChildHub(userId, studentId, data);
      return data;
    }),
    signal,
  );
}

/** 读取指定家长与子女最近缓存的 Hub 快照（过期自动清理） */
export function getCachedParentChildHub(
  userId: string,
  studentId: string,
): ParentChildHubResponse | null {
  const cacheKey = `${userId}::${studentId}`;
  const entry = parentHubSnapshotCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > SNAPSHOT_TTL_MS) {
    parentHubSnapshotCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

/** 写入指定家长与子女的 Hub 快照缓存 */
export function setCachedParentChildHub(
  userId: string,
  studentId: string,
  data: ParentChildHubResponse,
): void {
  parentHubSnapshotCache.set(`${userId}::${studentId}`, {
    data,
    cachedAt: Date.now(),
  });
}

/** 读取指定家长最近缓存的跨子女聚合动态流快照 */
export function getCachedParentUnifiedFeed(userId: string): ParentUnifiedFeedResponse | null {
  const entry = parentUnifiedFeedSnapshotCache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > SNAPSHOT_TTL_MS) {
    parentUnifiedFeedSnapshotCache.delete(userId);
    return null;
  }
  return entry.data;
}

/** 写入指定家长的跨子女聚合动态流快照缓存 */
export function setCachedParentUnifiedFeed(
  userId: string,
  data: ParentUnifiedFeedResponse,
): void {
  parentUnifiedFeedSnapshotCache.set(userId, {
    data,
    cachedAt: Date.now(),
  });
}

/** 拉取或刷新当前家长的跨子女聚合动态流（带并发去重与快照更新） */
export function fetchOrRefreshParentUnifiedFeed(
  userId: string,
  signal?: AbortSignal,
  options?: {
    forceRefresh?: boolean;
    fetcher?: (signal?: AbortSignal) => Promise<ParentUnifiedFeedResponse>;
  },
): Promise<ParentUnifiedFeedResponse> {
  const fetcher = options?.fetcher ?? fetchParentUnifiedFeed;
  const dedupKey = `parent-unified-feed:${userId}`;
  if (options?.forceRefresh) {
    clearInFlightRequests(dedupKey);
  }
  return awaitWithSignal(
    runInFlightDedup(dedupKey, () => fetcher(signal)).then((data) => {
      setCachedParentUnifiedFeed(userId, data);
      return data;
    }),
    signal,
  );
}

export function invalidateStudentHubPrefetch(userId?: string): void {
  if (!userId) {
    for (const entry of studentHubCache.values()) {
      entry.controller?.abort();
    }
    studentHubCache.clear();
    clearInFlightRequests("prefetch:student-hub:");
    clearInFlightRequests("student-hub:");
    return;
  }
  const entry = studentHubCache.get(userId);
  entry?.controller?.abort();
  studentHubCache.delete(userId);
  clearInFlightRequests(`prefetch:student-hub:${userId}`);
  clearInFlightRequests(`student-hub:${userId}`);
}

export function invalidateParentChildHubPrefetch(userId?: string, studentId?: string): void {
  if (!userId) {
    for (const entry of parentHubCache.values()) {
      entry.controller?.abort();
    }
    parentHubCache.clear();
    parentHubSnapshotCache.clear();
    parentUnifiedFeedSnapshotCache.clear();
    clearInFlightRequests("prefetch:parent-hub:");
    clearInFlightRequests("parent-hub:");
    clearInFlightRequests("parent-unified-feed:");
    return;
  }
  const prefix = studentId ? `${userId}::${studentId}` : `${userId}::`;
  for (const [key, entry] of parentHubCache.entries()) {
    if (studentId ? key === prefix : key.startsWith(prefix)) {
      entry.controller?.abort();
      parentHubCache.delete(key);
    }
  }
  for (const key of parentHubSnapshotCache.keys()) {
    if (studentId ? key === prefix : key.startsWith(prefix)) {
      parentHubSnapshotCache.delete(key);
    }
  }
  parentUnifiedFeedSnapshotCache.delete(userId);
  clearInFlightRequests(`prefetch:parent-hub:${prefix}`);
  clearInFlightRequests(`parent-hub:${prefix}`);
  clearInFlightRequests(`parent-unified-feed:${userId}`);
}

export function clearWorkspacePrefetch(): void {
  invalidateStudentHubPrefetch();
  invalidateParentChildHubPrefetch();
}
