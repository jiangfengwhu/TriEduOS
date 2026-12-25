import { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion, resolveScrollBehavior, safeScrollTo } from "../../lib/motion";

/**
 * Returns the accessible scroll behavior honoring OS/browser
 * `prefers-reduced-motion: reduce`.
 */
export function getPreferredScrollBehavior(
  preferred: ScrollBehavior = "smooth",
): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : resolveScrollBehavior(preferred);
}

/**
 * Smart accessible auto-scroll hook for AI chat feeds.
 * - Automatically scrolls to bottom when messages or thinking state update.
 * - Pauses when the user scrolls up to read history so scroll position is never hijacked.
 * - Honors `prefers-reduced-motion: reduce` by downgrading smooth scroll to instant ("auto").
 */
export function useChatScroll(deps: readonly unknown[]) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const [isUserScrolledUp, setIsUserScrolledUp] = useState(false);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 64;
    shouldAutoScrollRef.current = nearBottom;
    setIsUserScrolledUp(!nearBottom);
  }, []);

  const scrollToBottom = useCallback((behavior?: ScrollBehavior) => {
    shouldAutoScrollRef.current = true;
    setIsUserScrolledUp(false);
    const el = containerRef.current;
    if (!el) return;
    safeScrollTo(el, {
      top: el.scrollHeight,
      behavior: getPreferredScrollBehavior(behavior ?? "smooth"),
    });
  }, []);

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    safeScrollTo(el, {
      top: el.scrollHeight,
      behavior: getPreferredScrollBehavior("smooth"),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return {
    containerRef,
    endRef,
    isUserScrolledUp,
    handleScroll,
    scrollToBottom,
  };
}
