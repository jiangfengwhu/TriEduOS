/**
 * 统一的减弱动效检测与脚本滚动行为工具。
 * 同时检测系统媒体查询 `(prefers-reduced-motion: reduce)` 与 DOM 根节点/宿主上的 `[data-motion="reduced"]`。
 */
export function prefersReducedMotion(el?: Element | null): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      return true;
    }
  } catch {
    // 忽略受限环境或测试替身中的 matchMedia 异常
  }

  if (el?.closest?.('[data-motion="reduced"]')) {
    return true;
  }

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (root?.getAttribute?.("data-motion") === "reduced") {
      return true;
    }
    if (document.body?.getAttribute?.("data-motion") === "reduced") {
      return true;
    }
    if (document.querySelector?.('[data-motion="reduced"]')) {
      return true;
    }
  }

  return false;
}

/**
 * 返回符合当前减弱动效偏好的滚动行为：
 * 开启减弱动效时返回 `"auto"`，否则返回 `"smooth"`。
 */
export function getScrollBehavior(el?: Element | null): ScrollBehavior {
  return prefersReducedMotion(el) ? "auto" : "smooth";
}
