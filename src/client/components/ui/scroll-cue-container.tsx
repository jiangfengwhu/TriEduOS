"use client";

import * as React from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";

import { useMergedRef } from "@/lib/ink/react";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { cn } from "@/lib/utils";

export type ScrollCueDirection = "horizontal" | "vertical" | "both";

export interface ScrollCueState {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

export type ScrollCueControlsPlacement = "inline" | "top" | "bottom";

export interface ScrollCueContainerProps extends React.ComponentProps<"div"> {
  direction?: ScrollCueDirection;
  showHorizontalHint?: boolean;
  showScrollButtons?: boolean;
  controlsPlacement?: ScrollCueControlsPlacement;
  hintLabel?: string;
  fadeSize?: number;
  viewportClassName?: string;
  viewportRef?: React.Ref<HTMLDivElement>;
  onScrollStateChange?: (state: ScrollCueState) => void;
  deferInitialSync?: boolean;
}

const EDGE_EPSILON = 8;

const EMPTY_STATE: ScrollCueState = {
  left: false,
  right: false,
  top: false,
  bottom: false,
};

function getElementChildren(parent: HTMLElement): Element[] {
  const result: Element[] = [];
  if (parent.children && typeof parent.children.length === "number") {
    for (let i = 0; i < parent.children.length; i += 1) {
      const child = parent.children[i];
      if (child) result.push(child);
    }
    return result;
  }
  if (parent.childNodes) {
    for (let i = 0; i < parent.childNodes.length; i += 1) {
      const node = parent.childNodes[i];
      if (node && node.nodeType === 1) {
        result.push(node as unknown as Element);
      }
    }
  }
  return result;
}

function computeScrollCueState(
  el: HTMLElement,
  direction: ScrollCueDirection,
): ScrollCueState {
  const trackX = direction === "horizontal" || direction === "both";
  const trackY = direction === "vertical" || direction === "both";

  const left = trackX && el.scrollLeft > EDGE_EPSILON;
  const right =
    trackX && el.scrollWidth - el.clientWidth - el.scrollLeft > EDGE_EPSILON;
  const top = trackY && el.scrollTop > EDGE_EPSILON;
  const bottom =
    trackY && el.scrollHeight - el.clientHeight - el.scrollTop > EDGE_EPSILON;

  return { left, right, top, bottom };
}

function sameScrollState(a: ScrollCueState, b: ScrollCueState): boolean {
  return (
    a.left === b.left &&
    a.right === b.right &&
    a.top === b.top &&
    a.bottom === b.bottom
  );
}

interface ScrollCueSyncTask {
  read: () => ScrollCueState | null;
  write: (next: ScrollCueState) => void;
}

const pendingSyncTasks = new Set<ScrollCueSyncTask>();
let sharedRafId: number | null = null;
let sharedRafToken = 0;

function flushPendingSyncTasks(): void {
  sharedRafId = null;
  if (pendingSyncTasks.size === 0) return;

  const tasks = Array.from(pendingSyncTasks);
  pendingSyncTasks.clear();

  // Phase 1: Batch all DOM geometry reads before any state writes
  const measurements: Array<{
    task: ScrollCueSyncTask;
    next: ScrollCueState;
  }> = [];

  for (const task of tasks) {
    const next = task.read();
    if (next) {
      measurements.push({ task, next });
    }
  }

  // Phase 2: Batch all React state writes and change callbacks
  for (const { task, next } of measurements) {
    task.write(next);
  }
}

function scheduleScrollCueTask(task: ScrollCueSyncTask): void {
  if (typeof requestAnimationFrame !== "function") {
    const next = task.read();
    if (next) {
      task.write(next);
    }
    return;
  }

  pendingSyncTasks.add(task);
  if (sharedRafId === null) {
    const token = ++sharedRafToken;
    sharedRafId = requestAnimationFrame(() => {
      if (token !== sharedRafToken) return;
      flushPendingSyncTasks();
    });
  }
}

function cancelScrollCueTask(task: ScrollCueSyncTask): void {
  pendingSyncTasks.delete(task);
  if (pendingSyncTasks.size === 0 && sharedRafId !== null) {
    sharedRafToken += 1;
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(sharedRafId);
    }
    sharedRafId = null;
  }
}

export interface UseScrollCueOptions {
  enabled?: boolean;
  fadeSize?: number;
  onScrollStateChange?: (state: ScrollCueState) => void;
  fallbackDependency?: unknown;
  deferInitialSync?: boolean;
}

export interface ScrollCueViewportProps {
  className: string;
  style?: React.CSSProperties;
  "data-can-scroll-left": "true" | "false";
  "data-can-scroll-right": "true" | "false";
  "data-can-scroll-top": "true" | "false";
  "data-can-scroll-bottom": "true" | "false";
  "data-has-x-mask": "true" | "false";
  "data-has-y-mask": "true" | "false";
}

export interface UseScrollCueResult<T extends HTMLElement = HTMLDivElement> {
  ref: React.RefObject<T | null>;
  cueState: ScrollCueState;
  hasScrolledHorizontal: boolean;
  scheduleSync: () => void;
  scrollCueProps: ScrollCueViewportProps;
}

function addViewportClass(el: HTMLElement): void {
  if (el.classList && typeof el.classList.add === "function") {
    el.classList.add("ll-scroll-cue-viewport");
    return;
  }
  const current = el.getAttribute("class") ?? "";
  const tokens = current ? current.split(/\s+/).filter(Boolean) : [];
  if (!tokens.includes("ll-scroll-cue-viewport")) {
    tokens.push("ll-scroll-cue-viewport");
    el.setAttribute("class", tokens.join(" "));
  }
}

function applyScrollCueAttributes(el: HTMLElement, state: ScrollCueState): void {
  const hasXMask = state.left || state.right;
  const hasYMask = state.top || state.bottom;
  el.setAttribute("data-can-scroll-left", state.left ? "true" : "false");
  el.setAttribute("data-can-scroll-right", state.right ? "true" : "false");
  el.setAttribute("data-can-scroll-top", state.top ? "true" : "false");
  el.setAttribute("data-can-scroll-bottom", state.bottom ? "true" : "false");
  el.setAttribute("data-has-x-mask", hasXMask ? "true" : "false");
  el.setAttribute("data-has-y-mask", hasYMask ? "true" : "false");
}

function attachScrollCueToElement(
  el: HTMLElement,
  direction: ScrollCueDirection = "horizontal",
): () => void {
  let disposed = false;
  let lastState: ScrollCueState = EMPTY_STATE;

  addViewportClass(el);
  applyScrollCueAttributes(el, EMPTY_STATE);

  const syncTask: ScrollCueSyncTask = {
    read: () => {
      if (disposed) return null;
      return computeScrollCueState(el, direction);
    },
    write: (next) => {
      if (disposed) return;
      if (!sameScrollState(lastState, next)) {
        lastState = next;
        applyScrollCueAttributes(el, next);
      }
    },
  };

  const scheduleSync = () => {
    if (disposed) return;
    scheduleScrollCueTask(syncTask);
  };

  scheduleSync();

  el.addEventListener("scroll", scheduleSync, { passive: true });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", scheduleSync);
  }

  let ro: ResizeObserver | null = null;
  const observedChildren = new Set<Element>();

  const syncObservedChildren = () => {
    if (!ro) return;
    const currentChildren = new Set<Element>(getElementChildren(el));
    for (const child of observedChildren) {
      if (!currentChildren.has(child)) {
        ro.unobserve(child);
        observedChildren.delete(child);
      }
    }
    for (const child of currentChildren) {
      if (!observedChildren.has(child)) {
        ro.observe(child);
        observedChildren.add(child);
      }
    }
  };

  if (typeof ResizeObserver === "function") {
    ro = new ResizeObserver(scheduleSync);
    ro.observe(el);
    syncObservedChildren();
  }

  let mo: MutationObserver | null = null;
  if (typeof MutationObserver === "function") {
    mo = new MutationObserver(() => {
      syncObservedChildren();
      scheduleSync();
    });
    mo.observe(el, { childList: true, subtree: false });
  }

  return () => {
    disposed = true;
    el.removeEventListener("scroll", scheduleSync);
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", scheduleSync);
    }
    if (mo) {
      mo.disconnect();
    }
    if (ro) {
      ro.disconnect();
    }
    observedChildren.clear();
    cancelScrollCueTask(syncTask);
  };
}

function useScrollCue<T extends HTMLElement = HTMLDivElement>(
  direction: ScrollCueDirection = "horizontal",
  options: UseScrollCueOptions = {},
): UseScrollCueResult<T> {
  const {
    enabled = true,
    fadeSize = 24,
    onScrollStateChange,
    fallbackDependency,
    deferInitialSync = false,
  } = options;

  const ref = React.useRef<T | null>(null);
  const [cueState, setCueState] = React.useState<ScrollCueState>(EMPTY_STATE);
  const [hasScrolledHorizontal, setHasScrolledHorizontal] =
    React.useState(false);

  const stateRef = React.useRef<ScrollCueState>(EMPTY_STATE);
  const hasScrolledHorizontalRef = React.useRef(false);
  const onChangeRef = React.useRef(onScrollStateChange);
  onChangeRef.current = onScrollStateChange;
  const scheduleSyncRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    if (!enabled) {
      scheduleSyncRef.current = null;
      if (!sameScrollState(stateRef.current, EMPTY_STATE)) {
        stateRef.current = EMPTY_STATE;
        setCueState(EMPTY_STATE);
        onChangeRef.current?.(EMPTY_STATE);
      }
      return;
    }

    const el = ref.current;
    if (!el) return;

    let disposed = false;

    const syncTask: ScrollCueSyncTask = {
      read: () => {
        if (disposed) return null;
        const currentEl = ref.current;
        if (!currentEl) return null;
        return computeScrollCueState(currentEl, direction);
      },
      write: (next) => {
        if (disposed) return;
        if (next.left && !hasScrolledHorizontalRef.current) {
          hasScrolledHorizontalRef.current = true;
          setHasScrolledHorizontal(true);
        }
        if (!sameScrollState(stateRef.current, next)) {
          stateRef.current = next;
          setCueState(next);
          onChangeRef.current?.(next);
        }
      },
    };

    const scheduleSync = () => {
      if (disposed) return;
      scheduleScrollCueTask(syncTask);
    };

    scheduleSyncRef.current = scheduleSync;
    if (!deferInitialSync) {
      scheduleSync();
    }

    el.addEventListener("scroll", scheduleSync, { passive: true });
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", scheduleSync);
    }

    let ro: ResizeObserver | null = null;
    const observedChildren = new Set<Element>();

    const syncObservedChildren = () => {
      if (!ro) return;
      const currentChildren = new Set<Element>(getElementChildren(el));
      for (const child of observedChildren) {
        if (!currentChildren.has(child)) {
          ro.unobserve(child);
          observedChildren.delete(child);
        }
      }
      for (const child of currentChildren) {
        if (!observedChildren.has(child)) {
          ro.observe(child);
          observedChildren.add(child);
        }
      }
    };

    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(scheduleSync);
      ro.observe(el);
      syncObservedChildren();
    }

    let mo: MutationObserver | null = null;
    if (typeof MutationObserver === "function") {
      mo = new MutationObserver(() => {
        syncObservedChildren();
        scheduleSync();
      });
      mo.observe(el, { childList: true, subtree: false });
    }

    return () => {
      disposed = true;
      if (scheduleSyncRef.current === scheduleSync) {
        scheduleSyncRef.current = null;
      }
      el.removeEventListener("scroll", scheduleSync);
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", scheduleSync);
      }
      if (mo) {
        mo.disconnect();
      }
      if (ro) {
        ro.disconnect();
      }
      observedChildren.clear();
      cancelScrollCueTask(syncTask);
    };
  }, [direction, enabled, deferInitialSync]);

  // Fallback for environments lacking ResizeObserver or MutationObserver:
  // still routes through RAF batching instead of synchronous layout reads.
  React.useEffect(() => {
    if (!enabled || deferInitialSync) return;
    if (
      typeof ResizeObserver === "function" &&
      typeof MutationObserver === "function"
    ) {
      return;
    }
    scheduleSyncRef.current?.();
  }, [enabled, deferInitialSync, fallbackDependency]);

  const scheduleSync = React.useCallback(() => {
    scheduleSyncRef.current?.();
  }, []);

  const effectiveState = enabled ? cueState : EMPTY_STATE;
  const hasXMask = effectiveState.left || effectiveState.right;
  const hasYMask = effectiveState.top || effectiveState.bottom;

  const scrollCueProps: ScrollCueViewportProps = {
    className: enabled ? "ll-scroll-cue-viewport" : "",
    ...(fadeSize !== 24
      ? {
          style: {
            "--ll-scroll-fade": `${fadeSize}px`,
          } as React.CSSProperties,
        }
      : {}),
    "data-can-scroll-left": effectiveState.left ? "true" : "false",
    "data-can-scroll-right": effectiveState.right ? "true" : "false",
    "data-can-scroll-top": effectiveState.top ? "true" : "false",
    "data-can-scroll-bottom": effectiveState.bottom ? "true" : "false",
    "data-has-x-mask": hasXMask ? "true" : "false",
    "data-has-y-mask": hasYMask ? "true" : "false",
  };

  return {
    ref,
    cueState: effectiveState,
    hasScrolledHorizontal,
    scheduleSync,
    scrollCueProps,
  };
}

function ScrollCueContainer({
  direction = "horizontal",
  showHorizontalHint = false,
  showScrollButtons = true,
  controlsPlacement = "inline",
  hintLabel = "左右滑动查看更多",
  fadeSize = 24,
  className,
  viewportClassName,
  viewportRef,
  onScrollStateChange,
  deferInitialSync = false,
  children,
  style,
  ...props
}: ScrollCueContainerProps) {
  const {
    ref: internalViewportRef,
    cueState,
    hasScrolledHorizontal,
    scheduleSync,
    scrollCueProps,
  } = useScrollCue<HTMLDivElement>(direction, {
    onScrollStateChange,
    fallbackDependency: children,
    deferInitialSync,
  });
  const mergedViewportRef = useMergedRef<HTMLDivElement>(
    internalViewportRef,
    viewportRef,
  );

  const handleHorizontalStep = React.useCallback((dir: "left" | "right") => {
    const el = internalViewportRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.72));
    const delta = dir === "right" ? step : -step;
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextScrollLeft = Math.max(
      0,
      Math.min(maxScrollLeft, el.scrollLeft + delta),
    );
    if (typeof el.scrollBy === "function") {
      el.scrollBy({ left: delta, behavior: getScrollBehavior(el) });
    } else {
      el.scrollLeft = nextScrollLeft;
      scheduleSync();
    }
  }, [internalViewportRef, scheduleSync]);

  const overflowClass =
    direction === "horizontal"
      ? "overflow-x-auto overflow-y-hidden"
      : direction === "vertical"
        ? "overflow-y-auto overflow-x-hidden"
        : "overflow-auto";

  const isHorizontalTrack = direction === "horizontal" || direction === "both";
  const isVerticalOnly = direction === "vertical";
  const canShowHint = showHorizontalHint && isHorizontalTrack && cueState.right;
  const hintVisible = canShowHint && !hasScrolledHorizontal;
  const isExternalControls =
    isHorizontalTrack && (controlsPlacement === "top" || controlsPlacement === "bottom");
  const showInlinePrevButton =
    !isExternalControls && showScrollButtons && isHorizontalTrack && cueState.left;
  const showInlineNextButton =
    !isExternalControls && showScrollButtons && isHorizontalTrack && cueState.right;
  const showExternalBar =
    isExternalControls &&
    ((showScrollButtons && (cueState.left || cueState.right)) ||
      (showHorizontalHint && (cueState.left || cueState.right)));

  const fadeVars =
    fadeSize !== 24
      ? ({
          "--ll-scroll-fade": `${fadeSize}px`,
          ...style,
        } as React.CSSProperties)
      : style;

  const externalControlsBar = showExternalBar ? (
    <div
      data-slot="scroll-cue-controls"
      data-placement={controlsPlacement}
      className={cn(
        "flex items-center justify-end gap-2 print:hidden",
        controlsPlacement === "top" ? "pb-2" : "pt-2",
      )}
    >
      <div className="inline-flex items-center gap-1 rounded-sm border border-line bg-paper/95 px-1.5 py-0.5 shadow-xs">
        {showScrollButtons ? (
          <button
            type="button"
            data-slot="scroll-cue-prev"
            aria-label="向左滚动查看更多"
            disabled={!cueState.left}
            onClick={() => handleHorizontalStep("left")}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm text-ink transition hover:bg-paper-shade active:scale-95 disabled:pointer-events-none disabled:opacity-35 sm:size-6"
          >
            <ChevronLeft className="size-3.5" />
          </button>
        ) : null}
        {showHorizontalHint ? (
          <span
            aria-hidden="true"
            data-slot="scroll-cue-hint"
            data-visible={hintVisible ? "true" : "false"}
            className="inline-flex select-none items-center gap-1 px-1.5 text-xs font-medium text-ink-soft"
          >
            <span>{hintLabel}</span>
          </span>
        ) : null}
        {showScrollButtons ? (
          <button
            type="button"
            data-slot="scroll-cue-next"
            aria-label="向右滚动查看更多"
            disabled={!cueState.right}
            onClick={() => handleHorizontalStep("right")}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm text-ink transition hover:bg-paper-shade active:scale-95 disabled:pointer-events-none disabled:opacity-35 sm:size-6"
          >
            <ChevronRight className="size-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div
      data-slot="scroll-cue-container"
      data-scroll-direction={direction}
      data-controls-placement={controlsPlacement}
      data-can-scroll-left={cueState.left ? "true" : "false"}
      data-can-scroll-right={cueState.right ? "true" : "false"}
      data-can-scroll-top={cueState.top ? "true" : "false"}
      data-can-scroll-bottom={cueState.bottom ? "true" : "false"}
      className={cn(
        "relative min-w-0",
        isVerticalOnly
          ? "flex flex-col"
          : isExternalControls
            ? "flex flex-col"
            : isHorizontalTrack && (showScrollButtons || showHorizontalHint) && "flex flex-col",
        className,
      )}
      style={fadeVars}
      {...props}
    >
      {controlsPlacement === "top" ? externalControlsBar : null}

      <div
        className={cn(
          "min-w-0",
          isVerticalOnly && "flex min-h-0 flex-1 flex-col",
          !isExternalControls && isHorizontalTrack && showScrollButtons && "flex items-center gap-1",
          isExternalControls && "flex-1 min-h-0",
        )}
      >
        {showInlinePrevButton ? (
          <button
            type="button"
            data-slot="scroll-cue-prev"
            aria-label="向左滚动查看更多"
            onClick={() => handleHorizontalStep("left")}
            className="z-10 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper/95 text-ink shadow-xs transition hover:bg-paper active:scale-95 sm:size-7"
          >
            <ChevronLeft className="size-3.5" />
          </button>
        ) : null}

        <div
          ref={mergedViewportRef}
          data-slot="scroll-cue-viewport"
          {...scrollCueProps}
          className={cn(
            scrollCueProps.className,
            "min-w-0",
            isVerticalOnly && "min-h-0 flex-1",
            !isExternalControls && isHorizontalTrack && showScrollButtons && "flex-1 self-stretch",
            overflowClass,
            viewportClassName,
          )}
        >
          {children}
        </div>

        {showInlineNextButton ? (
          <button
            type="button"
            data-slot="scroll-cue-next"
            aria-label="向右滚动查看更多"
            onClick={() => handleHorizontalStep("right")}
            className="z-10 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper/95 text-ink shadow-xs transition hover:bg-paper active:scale-95 sm:size-7"
          >
            <ChevronRight className="size-3.5" />
          </button>
        ) : null}
      </div>

      {controlsPlacement === "bottom" ? externalControlsBar : null}

      {!isExternalControls && showHorizontalHint && isHorizontalTrack ? (
        <div
          className={cn(
            "flex items-center justify-end pt-1.5 print:hidden",
            !hintVisible && "hidden",
          )}
        >
          <div
            aria-hidden="true"
            data-slot="scroll-cue-hint"
            data-visible={hintVisible ? "true" : "false"}
            className={cn(
              "ll-scroll-cue-hint inline-flex select-none items-center gap-1 rounded-full border border-line-soft bg-paper/95 px-2.5 py-0.5 text-xs font-medium text-ink-soft shadow-xs",
              hintVisible ? "opacity-100" : "opacity-0",
            )}
          >
            <span>{hintLabel}</span>
            <ArrowRight className="size-3" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export {
  ScrollCueContainer,
  attachScrollCueToElement,
  computeScrollCueState,
  useScrollCue,
};
