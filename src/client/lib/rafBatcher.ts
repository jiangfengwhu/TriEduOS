export interface DeltaBatcher {
  push: (delta: string) => void;
  flush: () => void;
  cancel: () => void;
}

export interface DeltaBatcherOptions {
  /**
   * Optional minimum interval in milliseconds between scheduled flushes.
   * Defaults to 0 (flush every animation frame / microtask) for backwards
   * compatibility. Explicit `flush()` always commits immediately.
   */
  minIntervalMs?: number;
}

/**
 * Batches high-frequency SSE text deltas into at most one UI state commit per
 * animation frame (or per `minIntervalMs` window when configured).
 * Falls back to microtask scheduling in non-browser environments.
 */
export function createDeltaBatcher(
  onFlush: (chunk: string) => void,
  options?: DeltaBatcherOptions,
): DeltaBatcher {
  const minIntervalMs = Math.max(0, options?.minIntervalMs ?? 0);
  let pending = "";
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let microtaskScheduled = false;
  let canceled = false;
  let lastFlushAt: number | null = null;

  const hasRaf =
    typeof globalThis.requestAnimationFrame === "function" &&
    typeof globalThis.cancelAnimationFrame === "function";

  const clearScheduled = () => {
    if (rafId !== null && hasRaf) {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    microtaskScheduled = false;
  };

  const scheduleImmediateFrame = () => {
    if (hasRaf) {
      if (rafId === null) {
        rafId = globalThis.requestAnimationFrame(() => {
          rafId = null;
          if (canceled) return;
          flush();
        });
      }
    } else if (!microtaskScheduled) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        if (canceled) return;
        flush();
      });
    }
  };

  const flush = () => {
    clearScheduled();
    if (!pending) return;
    const chunk = pending;
    pending = "";
    lastFlushAt = Date.now();
    onFlush(chunk);
  };

  const push = (delta: string) => {
    if (!delta) return;
    canceled = false;
    pending += delta;

    if (rafId !== null || timerId !== null || microtaskScheduled) {
      return;
    }

    if (minIntervalMs > 0 && lastFlushAt !== null) {
      const elapsed = Date.now() - lastFlushAt;
      if (elapsed < minIntervalMs) {
        const remaining = minIntervalMs - elapsed;
        timerId = setTimeout(() => {
          timerId = null;
          if (canceled || !pending) return;
          if (hasRaf) {
            scheduleImmediateFrame();
          } else {
            flush();
          }
        }, remaining);
        return;
      }
    }

    scheduleImmediateFrame();
  };

  const cancel = () => {
    canceled = true;
    clearScheduled();
    pending = "";
  };

  return { push, flush, cancel };
}

export interface KeyedDeltaBatcher {
  push: (key: string, delta: string) => void;
  flush: (key?: string) => void;
  cancel: (key?: string) => void;
  hasPending: (key?: string) => boolean;
}

/**
 * Batches high-frequency SSE text deltas keyed by entity/run ID into at most
 * one UI state commit per animation frame (or per `minIntervalMs` window).
 * Supports per-key immediate flush/cancel so stream completion, cancellation,
 * or run switching never loses text or leaks stale frames across runs.
 */
export function createKeyedDeltaBatcher(
  onFlush: (deltasByKey: Record<string, string>) => void,
  options?: DeltaBatcherOptions,
): KeyedDeltaBatcher {
  const minIntervalMs = Math.max(0, options?.minIntervalMs ?? 0);
  const pendingByKey = new Map<string, string>();
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let microtaskScheduled = false;
  let canceled = false;
  let lastFlushAt: number | null = null;

  const hasRaf = () =>
    typeof globalThis.requestAnimationFrame === "function" &&
    typeof globalThis.cancelAnimationFrame === "function";

  const clearScheduled = () => {
    if (rafId !== null && hasRaf()) {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    } else {
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    microtaskScheduled = false;
  };

  const scheduleImmediateFrame = () => {
    if (hasRaf()) {
      if (rafId === null) {
        rafId = globalThis.requestAnimationFrame(() => {
          rafId = null;
          if (canceled) return;
          flush();
        });
      }
    } else if (!microtaskScheduled) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        if (canceled) return;
        flush();
      });
    }
  };

  const flush = (key?: string) => {
    if (key !== undefined) {
      const chunk = pendingByKey.get(key);
      if (!chunk) return;
      pendingByKey.delete(key);
      if (pendingByKey.size === 0) {
        clearScheduled();
      }
      lastFlushAt = Date.now();
      onFlush({ [key]: chunk });
      return;
    }

    clearScheduled();
    if (pendingByKey.size === 0) return;
    const deltas: Record<string, string> = {};
    for (const [entryKey, chunk] of pendingByKey.entries()) {
      if (chunk) {
        deltas[entryKey] = chunk;
      }
    }
    pendingByKey.clear();
    if (Object.keys(deltas).length === 0) return;
    lastFlushAt = Date.now();
    onFlush(deltas);
  };

  const push = (key: string, delta: string) => {
    if (!key || !delta) return;
    canceled = false;
    pendingByKey.set(key, (pendingByKey.get(key) ?? "") + delta);

    if (rafId !== null || timerId !== null || microtaskScheduled) {
      return;
    }

    if (minIntervalMs > 0 && lastFlushAt !== null) {
      const elapsed = Date.now() - lastFlushAt;
      if (elapsed < minIntervalMs) {
        const remaining = minIntervalMs - elapsed;
        timerId = setTimeout(() => {
          timerId = null;
          if (canceled || pendingByKey.size === 0) return;
          if (hasRaf()) {
            scheduleImmediateFrame();
          } else {
            flush();
          }
        }, remaining);
        return;
      }
    }

    scheduleImmediateFrame();
  };

  const cancel = (key?: string) => {
    if (key !== undefined) {
      pendingByKey.delete(key);
      if (pendingByKey.size === 0) {
        clearScheduled();
      }
      return;
    }
    canceled = true;
    clearScheduled();
    pendingByKey.clear();
  };

  const hasPending = (key?: string) => {
    if (key !== undefined) {
      return Boolean(pendingByKey.get(key));
    }
    return pendingByKey.size > 0;
  };

  return { push, flush, cancel, hasPending };
}
