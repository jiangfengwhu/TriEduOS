import { useEffect, useRef } from "react";
import { subscribeWindowResume } from "./polling";

export interface VisibilityPollingOptions {
  enabled?: boolean;
  debounceMs?: number;
}

/**
 * Runs a periodic callback while the page is visible and refreshes when the
 * window regains visibility/focus (debounced via `subscribeWindowResume`).
 */
export function useVisibilityPolling(
  callback: () => void,
  intervalMs: number,
  enabledOrOptions: boolean | VisibilityPollingOptions = true,
): void {
  const enabled =
    typeof enabledOrOptions === "boolean"
      ? enabledOrOptions
      : (enabledOrOptions.enabled ?? true);
  const debounceMs =
    typeof enabledOrOptions === "boolean"
      ? 1500
      : (enabledOrOptions.debounceMs ?? 1500);

  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled) return;

    const runIfVisible = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      callbackRef.current();
    };

    const intervalId = setInterval(runIfVisible, intervalMs);
    const unsubscribeResume = subscribeWindowResume(runIfVisible, debounceMs);

    return () => {
      clearInterval(intervalId);
      unsubscribeResume();
    };
  }, [enabled, intervalMs, debounceMs]);
}
