"use client";

import * as React from "react";
import { ArrowRight } from "lucide-react";

import { useMergedRef } from "@/lib/ink/react";
import { cn } from "@/lib/utils";

export type ScrollCueDirection = "horizontal" | "vertical" | "both";

export interface ScrollCueState {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

export interface ScrollCueContainerProps extends React.ComponentProps<"div"> {
  direction?: ScrollCueDirection;
  showHorizontalHint?: boolean;
  hintLabel?: string;
  fadeSize?: number;
  viewportClassName?: string;
  viewportRef?: React.Ref<HTMLDivElement>;
  onScrollStateChange?: (state: ScrollCueState) => void;
}

const EDGE_EPSILON = 2;

const EMPTY_STATE: ScrollCueState = {
  left: false,
  right: false,
  top: false,
  bottom: false,
};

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

function ScrollCueContainer({
  direction = "horizontal",
  showHorizontalHint = false,
  hintLabel = "左右滑动查看更多",
  fadeSize = 24,
  className,
  viewportClassName,
  viewportRef,
  onScrollStateChange,
  children,
  style,
  ...props
}: ScrollCueContainerProps) {
  const internalViewportRef = React.useRef<HTMLDivElement | null>(null);
  const mergedViewportRef = useMergedRef<HTMLDivElement>(
    internalViewportRef,
    viewportRef,
  );
  const [cueState, setCueState] = React.useState<ScrollCueState>(EMPTY_STATE);
  const [hasScrolledHorizontal, setHasScrolledHorizontal] =
    React.useState(false);

  const stateRef = React.useRef<ScrollCueState>(EMPTY_STATE);
  const onChangeRef = React.useRef(onScrollStateChange);
  onChangeRef.current = onScrollStateChange;

  React.useEffect(() => {
    const el = internalViewportRef.current;
    if (!el) return;

    let rafId: number | null = null;

    const sync = () => {
      rafId = null;
      const next = computeScrollCueState(el, direction);
      if (el.scrollLeft > EDGE_EPSILON) {
        setHasScrolledHorizontal(true);
      }
      if (!sameScrollState(stateRef.current, next)) {
        stateRef.current = next;
        setCueState(next);
        onChangeRef.current?.(next);
      }
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(sync);
      } else {
        sync();
      }
    };

    sync();

    el.addEventListener("scroll", scheduleSync, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(scheduleSync);
      ro.observe(el);
      const firstChild = el.firstElementChild;
      if (firstChild) {
        ro.observe(firstChild);
      }
    }

    return () => {
      el.removeEventListener("scroll", scheduleSync);
      if (ro) {
        ro.disconnect();
      }
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [direction]);

  const overflowClass =
    direction === "horizontal"
      ? "overflow-x-auto overflow-y-hidden"
      : direction === "vertical"
        ? "overflow-y-auto overflow-x-hidden"
        : "overflow-auto";

  const hasXMask = cueState.left || cueState.right;
  const hasYMask = cueState.top || cueState.bottom;
  const canShowHint =
    showHorizontalHint &&
    (direction === "horizontal" || direction === "both") &&
    cueState.right;
  const hintVisible = canShowHint && !hasScrolledHorizontal;

  const fadeVars =
    fadeSize !== 24
      ? ({
          "--ll-scroll-fade": `${fadeSize}px`,
          ...style,
        } as React.CSSProperties)
      : style;

  return (
    <div
      data-slot="scroll-cue-container"
      data-scroll-direction={direction}
      data-can-scroll-left={cueState.left ? "true" : "false"}
      data-can-scroll-right={cueState.right ? "true" : "false"}
      data-can-scroll-top={cueState.top ? "true" : "false"}
      data-can-scroll-bottom={cueState.bottom ? "true" : "false"}
      className={cn("relative min-w-0", className)}
      style={fadeVars}
      {...props}
    >
      <div
        ref={mergedViewportRef}
        data-slot="scroll-cue-viewport"
        data-can-scroll-left={cueState.left ? "true" : "false"}
        data-can-scroll-right={cueState.right ? "true" : "false"}
        data-can-scroll-top={cueState.top ? "true" : "false"}
        data-can-scroll-bottom={cueState.bottom ? "true" : "false"}
        data-has-x-mask={hasXMask ? "true" : "false"}
        data-has-y-mask={hasYMask ? "true" : "false"}
        className={cn(
          "ll-scroll-cue-viewport min-w-0",
          overflowClass,
          viewportClassName,
        )}
      >
        {children}
      </div>

      {showHorizontalHint &&
      (direction === "horizontal" || direction === "both") ? (
        <div
          aria-hidden="true"
          data-slot="scroll-cue-hint"
          data-visible={hintVisible ? "true" : "false"}
          className={cn(
            "ll-scroll-cue-hint pointer-events-none absolute right-2 bottom-2 z-10 inline-flex select-none items-center gap-1 rounded-full border border-line-soft bg-paper/95 px-2.5 py-0.5 text-[11px] font-medium text-ink-soft shadow-xs",
            hintVisible ? "opacity-100" : "opacity-0",
          )}
        >
          <span>{hintLabel}</span>
          <ArrowRight className="size-3" />
        </div>
      ) : null}
    </div>
  );
}

export { ScrollCueContainer, computeScrollCueState };
