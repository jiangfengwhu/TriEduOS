"use client";

import { useEffect, useState } from "react";
import { prefersReducedMotion } from "@/lib/scroll-behavior";

/**
 * 响应式的减弱动效状态钩子：
 * - 复用 `@/lib/scroll-behavior` 中的 `prefersReducedMotion()`，同时检测系统
 *   `(prefers-reduced-motion: reduce)` 媒体查询与站内 `[data-motion="reduced"]` 属性；
 * - 当系统偏好或站内减弱动效开关动态切换时，自动更新状态，供学科教具动画循环即时停止或恢复。
 */
export function usePrefersReducedMotion(el?: Element | null): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion(el));

  useEffect(() => {
    if (typeof window === "undefined") return;

    const sync = () => {
      setReduced(prefersReducedMotion(el));
    };

    sync();

    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
      mql?.addEventListener?.("change", sync);
    } catch {
      // 忽略受限环境或测试替身中的 matchMedia 异常
    }

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.documentElement) {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-motion"],
        subtree: true,
      });
    }

    return () => {
      try {
        mql?.removeEventListener?.("change", sync);
      } catch {
        // 忽略卸载清理异常
      }
      observer?.disconnect();
    };
  }, [el]);

  return reduced;
}
