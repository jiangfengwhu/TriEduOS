export interface DeltaBatcher {
  push: (delta: string) => void;
  flush: () => void;
  cancel: () => void;
}

/**
 * Batches high-frequency SSE text deltas into at most one UI state commit per
 * animation frame. Falls back to microtask scheduling in non-browser environments.
 */
export function createDeltaBatcher(onFlush: (chunk: string) => void): DeltaBatcher {
  let pending = "";
  let rafId: number | null = null;
  let microtaskScheduled = false;
  let canceled = false;

  const hasRaf =
    typeof globalThis.requestAnimationFrame === "function" &&
    typeof globalThis.cancelAnimationFrame === "function";

  const flush = () => {
    if (rafId !== null && hasRaf) {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    }
    microtaskScheduled = false;
    if (!pending) return;
    const chunk = pending;
    pending = "";
    onFlush(chunk);
  };

  const push = (delta: string) => {
    if (!delta) return;
    canceled = false;
    pending += delta;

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

  const cancel = () => {
    canceled = true;
    if (rafId !== null && hasRaf) {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    }
    microtaskScheduled = false;
    pending = "";
  };

  return { push, flush, cancel };
}
