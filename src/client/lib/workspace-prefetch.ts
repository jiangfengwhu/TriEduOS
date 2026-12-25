import type { ParentChildHubResponse, StudentHubResponse } from "../../shared/types";
import { fetchParentChildHub, fetchStudentHub } from "./api";
import { clearInFlightRequests, runInFlightDedup } from "./polling";

interface PrefetchEntry<T> {
  data?: T;
  promise?: Promise<T>;
  controller?: AbortController;
  settledAt?: number;
}

const PREFETCH_TTL_MS = 15_000;
const studentHubCache = new Map<string, PrefetchEntry<StudentHubResponse>>();
const parentHubCache = new Map<string, PrefetchEntry<ParentChildHubResponse>>();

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
    runInFlightDedup(`parent-hub:${cacheKey}`, () => fetcher(studentId, signal)),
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
    clearInFlightRequests("prefetch:parent-hub:");
    clearInFlightRequests("parent-hub:");
    return;
  }
  const prefix = studentId ? `${userId}::${studentId}` : `${userId}::`;
  for (const [key, entry] of parentHubCache.entries()) {
    if (studentId ? key === prefix : key.startsWith(prefix)) {
      entry.controller?.abort();
      parentHubCache.delete(key);
    }
  }
  clearInFlightRequests(`prefetch:parent-hub:${prefix}`);
  clearInFlightRequests(`parent-hub:${prefix}`);
}

export function clearWorkspacePrefetch(): void {
  invalidateStudentHubPrefetch();
  invalidateParentChildHubPrefetch();
}
