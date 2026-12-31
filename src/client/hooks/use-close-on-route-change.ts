import { useEffect, useRef } from "react";

function getCurrentRouteKey(): string {
  if (typeof window === "undefined" || !window.location) return "";
  return `${window.location.pathname ?? ""}${window.location.search ?? ""}${window.location.hash ?? ""}`;
}

/**
 * 监听浏览器路由（pathname / search / hash）变化并在变化时自动关闭弹窗。
 * 兼容 hashchange 与 popstate 导航，避免路由切换后旧弹窗残留遮挡新页面。
 */
export function useCloseOnRouteChange(open: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (
      !open ||
      typeof window === "undefined" ||
      !window.location ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }

    const initialRouteKey = getCurrentRouteKey();
    const handleRouteChange = () => {
      const nextRouteKey = getCurrentRouteKey();
      if (nextRouteKey !== initialRouteKey) {
        onCloseRef.current();
      }
    };

    window.addEventListener("hashchange", handleRouteChange);
    window.addEventListener("popstate", handleRouteChange);
    return () => {
      window.removeEventListener("hashchange", handleRouteChange);
      window.removeEventListener("popstate", handleRouteChange);
    };
  }, [open]);
}
