export interface WindowResumeSubscriptionOptions {
  debounceMs?: number;
}

const inFlightRequests = new Map<string, Promise<unknown>>();

/**
 * Subscribes to window resume events (`focus` and `visibilitychange` when visible),
 * coalescing rapid bursts (e.g. visibilitychange followed milliseconds later by focus)
 * so the callback fires at most once per `debounceMs` cooldown window.
 */
export function subscribeWindowResume(
  callback: () => void,
  debounceMs = 1500,
): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  let cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  let lastInvokedAt = -Infinity;
  let disposed = false;

  const trigger = () => {
    if (disposed) return;
    if (document.visibilityState !== "visible" && document.hidden) return;

    const now = Date.now();
    if (now - lastInvokedAt < debounceMs) {
      return;
    }

    lastInvokedAt = now;
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer);
    }
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null;
    }, debounceMs);

    callback();
  };

  const handleVisibility = () => {
    if (document.visibilityState === "visible" && !document.hidden) {
      trigger();
    }
  };

  const handleFocus = () => {
    trigger();
  };

  window.addEventListener("focus", handleFocus);
  document.addEventListener("visibilitychange", handleVisibility);

  return () => {
    disposed = true;
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer);
      cooldownTimer = null;
    }
    window.removeEventListener("focus", handleFocus);
    document.removeEventListener("visibilitychange", handleVisibility);
  };
}

/**
 * Deduplicates concurrent in-flight async requests sharing the same key.
 * If a request with `key` is already in flight, returns the existing Promise.
 */
export function runInFlightDedup<T>(key: string, task: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  let taskPromise: Promise<T>;
  try {
    taskPromise = Promise.resolve(task());
  } catch (err) {
    taskPromise = Promise.reject(err);
  }

  const promise = taskPromise.finally(() => {
    if (inFlightRequests.get(key) === promise) {
      inFlightRequests.delete(key);
    }
  });

  inFlightRequests.set(key, promise);
  return promise;
}

/**
 * Clears tracked in-flight request keys (all keys if `prefix` is omitted,
 * or keys starting with `prefix`). Call on logout, role switch, or re-auth.
 */
export function clearInFlightRequests(prefix?: string): void {
  if (!prefix) {
    inFlightRequests.clear();
    return;
  }
  for (const key of Array.from(inFlightRequests.keys())) {
    if (key.startsWith(prefix)) {
      inFlightRequests.delete(key);
    }
  }
}

export function getInFlightRequestCount(): number {
  return inFlightRequests.size;
}

export function isMessagingTabActiveForRole(role: string, activeTab: string): boolean {
  return (
    (role === "teacher" && activeTab === "messages") ||
    (role === "parent" && activeTab === "communication")
  );
}

export function mergeChildUnreadCounts(
  prev: Record<string, number>,
  studentId: string,
  childUnread: number,
): { unreadByChild: Record<string, number>; totalUnread: number } {
  const safeCount = Math.max(0, childUnread);
  const unreadByChild = { ...prev, [studentId]: safeCount };
  const totalUnread = Object.values(unreadByChild).reduce((sum, n) => sum + (n || 0), 0);
  return { unreadByChild, totalUnread };
}

export function shouldSkipDuplicateChildWorkspaceFetch(
  role: string,
  selectedChildId: string | undefined,
  syncedChildId: string | null,
): boolean {
  return role === "parent" && Boolean(selectedChildId) && syncedChildId === selectedChildId;
}
