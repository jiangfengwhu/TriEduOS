/**
 * Accessible motion helpers, prefers-reduced-motion hooks & overlay a11y guards.
 * Ensures programmatic smooth scrolling, canvas chart animations, and custom
 * overlays gracefully degrade when the user enables reduced motion at the OS/browser level.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export const OVERLAY_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia(REDUCED_MOTION_QUERY).matches);
}

/**
 * Subscribes to OS/browser `prefers-reduced-motion: reduce` media query changes.
 * Safe in SSR and Node test environments (returns a no-op unsubscribe).
 */
export function subscribePrefersReducedMotion(
  onChange: (reduced: boolean) => void,
): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia(REDUCED_MOTION_QUERY);
  const handleChange = (event?: MediaQueryListEvent) => {
    onChange(typeof event?.matches === "boolean" ? event.matches : Boolean(mql.matches));
  };

  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", handleChange);
    return () => mql.removeEventListener("change", handleChange);
  }
  if (typeof mql.addListener === "function") {
    mql.addListener(handleChange);
    return () => mql.removeListener(handleChange);
  }
  return () => {};
}

/**
 * React hook tracking `prefers-reduced-motion: reduce` with live media-query updates
 * and SSR/test-safe fallback (`false`).
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    setReduced(prefersReducedMotion());
    return subscribePrefersReducedMotion(setReduced);
  }, []);

  return reduced;
}

/**
 * Returns an ECharts option with canvas animations disabled when reduced motion is active,
 * preserving caller-supplied options unchanged under normal motion mode.
 */
export function resolveChartOptionForMotion<T extends Record<string, unknown>>(
  option: T,
  reducedMotion: boolean = prefersReducedMotion(),
): T {
  if (!reducedMotion) {
    return option;
  }
  return {
    ...option,
    animation: false,
    animationDuration: 0,
    animationDurationUpdate: 0,
  };
}

export interface FocusTrapTabKeyOptions {
  shouldTrap?: () => boolean;
  preventDefaultWhenEmpty?: boolean;
}

/**
 * Handles `Tab` / `Shift+Tab` focus cycling within a container element,
 * filtering out hidden elements (`offsetParent === null`).
 * Safe in SSR and Node test environments without `document`.
 * Returns `true` when focus wrapping or empty-trap prevention was performed.
 */
export function handleFocusTrapTabKey(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">,
  container: HTMLElement | null | undefined,
  options?: FocusTrapTabKeyOptions,
): boolean {
  if (event.key !== "Tab" || !container || typeof document === "undefined") {
    return false;
  }
  if (options?.shouldTrap && !options.shouldTrap()) {
    return false;
  }

  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(OVERLAY_FOCUSABLE_SELECTOR),
  ).filter((el) => el.offsetParent !== null);

  if (focusables.length === 0) {
    if (options?.preventDefaultWhenEmpty ?? true) {
      event.preventDefault();
      return true;
    }
    return false;
  }

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const activeElement = document.activeElement;

  if (event.shiftKey) {
    if (activeElement === first || !container.contains(activeElement)) {
      event.preventDefault();
      last.focus();
      return true;
    }
  } else if (activeElement === last || !container.contains(activeElement)) {
    event.preventDefault();
    first.focus();
    return true;
  }

  return false;
}

export interface UseFocusTrapOptions {
  enabled: boolean;
  containerRef: RefObject<HTMLElement | null>;
  shouldTrap?: () => boolean;
  preventDefaultWhenEmpty?: boolean;
}

/**
 * Low-level document `Tab` / `Shift+Tab` focus-trap hook for dialogs and drawers.
 * Supports dynamic `shouldTrap` guards and SSR-safe degradation.
 */
export function useFocusTrap({
  enabled,
  containerRef,
  shouldTrap,
  preventDefaultWhenEmpty = true,
}: UseFocusTrapOptions): void {
  const shouldTrapRef = useRef(shouldTrap);
  const preventDefaultWhenEmptyRef = useRef(preventDefaultWhenEmpty);
  shouldTrapRef.current = shouldTrap;
  preventDefaultWhenEmptyRef.current = preventDefaultWhenEmpty;

  useEffect(() => {
    if (!enabled || typeof document === "undefined") {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      handleFocusTrapTabKey(event, containerRef.current, {
        shouldTrap: shouldTrapRef.current,
        preventDefaultWhenEmpty: preventDefaultWhenEmptyRef.current,
      });
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, containerRef]);
}

export interface OverlayA11yOptions {
  open: boolean;
  onClose: () => void;
  panelRef: RefObject<HTMLElement | null>;
  closeOnEscape?: boolean;
}

/**
 * Shared keyboard & focus accessibility hook for custom `fixed inset-0` overlays
 * (modals, drawers, lightboxes) that cannot directly wrap `<Dialog>`.
 * Handles initial focus, Tab focus loop, Escape-to-close, and focus restoration.
 */
export function useOverlayA11y({
  open,
  onClose,
  panelRef,
  closeOnEscape = true,
}: OverlayA11yOptions): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const closeOnEscapeRef = useRef(closeOnEscape);
  onCloseRef.current = onClose;
  closeOnEscapeRef.current = closeOnEscape;

  useFocusTrap({
    enabled: open,
    containerRef: panelRef,
  });

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") {
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      const focusables = panel.querySelectorAll<HTMLElement>(OVERLAY_FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        panel.focus();
      }
    }, 0);

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && closeOnEscapeRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus();
      }
    };
  }, [open, panelRef]);
}

export function resolveScrollBehavior(behavior?: ScrollBehavior): ScrollBehavior {
  if (behavior === "smooth" && prefersReducedMotion()) {
    return "auto";
  }
  return behavior ?? "auto";
}

export function safeScrollIntoView(
  element: Pick<Element, "scrollIntoView"> | null | undefined,
  options?: ScrollIntoViewOptions,
): void {
  if (!element || typeof element.scrollIntoView !== "function") {
    return;
  }
  if (!options) {
    element.scrollIntoView();
    return;
  }
  const behavior = resolveScrollBehavior(options.behavior);
  element.scrollIntoView({ ...options, behavior });
}

type ScrollableTarget =
  | (Pick<Element, "scrollTo"> & { scrollTop?: number })
  | Window;

export function safeScrollTo(
  target: ScrollableTarget | null | undefined,
  options: ScrollToOptions,
): void {
  if (!target) {
    return;
  }
  const behavior = resolveScrollBehavior(options.behavior);
  if (typeof target.scrollTo === "function") {
    target.scrollTo({ ...options, behavior });
    return;
  }
  if ("scrollTop" in target && typeof options.top === "number") {
    target.scrollTop = options.top;
  }
}
