/**
 * Accessible motion helpers & prefers-reduced-motion scroll guards.
 * Ensures programmatic smooth scrolling gracefully degrades to instant ("auto")
 * when the user has enabled reduced motion at the OS/browser level.
 */

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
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
