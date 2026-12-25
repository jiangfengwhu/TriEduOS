import { useCallback, useEffect, useRef } from "react";
import { safeScrollTo } from "../../lib/motion";

/**
 * Smart auto-scroll hook for AI chat feeds.
 * Automatically scrolls to bottom when messages or thinking state update,
 * pauses when the user scrolls up to read history, and resumes when near bottom.
 */
export function useChatScroll(deps: readonly unknown[]) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 64;
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    shouldAutoScrollRef.current = true;
    const el = containerRef.current;
    if (!el) return;
    safeScrollTo(el, { top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    safeScrollTo(el, { top: el.scrollHeight, behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return {
    containerRef,
    endRef,
    handleScroll,
    scrollToBottom,
  };
}
