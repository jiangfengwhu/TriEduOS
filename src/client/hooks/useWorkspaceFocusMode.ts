import { useCallback, useEffect, useState } from "react";

/**
 * 通用工作台沉浸/专注模式 Hook（支持教师端、家长端等高频深度工作场景）：
 * - 开启时在 `document.documentElement.dataset.workspaceFocusMode = "true"` 写入状态，
 *   配合 index.css 自动隐藏侧边栏、面包屑与次要导航，把完整视口留给核心工作画布。
 * - 支持按 Esc 一键退出（自动避让弹窗 dialog、IME 输入法组合态与内部沉浸态）。
 */
export function useWorkspaceFocusMode(options?: {
  enabled?: boolean;
  initialActive?: boolean;
}) {
  const enabled = options?.enabled ?? true;
  const [focusMode, setFocusMode] = useState<boolean>(Boolean(options?.initialActive));

  const enterFocusMode = useCallback(() => {
    setFocusMode(true);
  }, []);

  const exitFocusMode = useCallback(() => {
    setFocusMode(false);
  }, []);

  const toggleFocusMode = useCallback(() => {
    setFocusMode((prev) => !prev);
  }, []);

  // 当离开支持专注模式的页签时自动退出，避免影响其他浏览型页面
  useEffect(() => {
    if (!enabled && focusMode) {
      setFocusMode(false);
    }
  }, [enabled, focusMode]);

  const effectiveFocusMode = enabled && focusMode;

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (effectiveFocusMode) {
      document.documentElement.dataset.workspaceFocusMode = "true";
    } else {
      delete document.documentElement.dataset.workspaceFocusMode;
    }
    return () => {
      delete document.documentElement.dataset.workspaceFocusMode;
    };
  }, [effectiveFocusMode]);

  useEffect(() => {
    if (!effectiveFocusMode || typeof window === "undefined") return;

    function handleFocusEscape(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (
        document.querySelector(
          "[role='dialog'][aria-modal='true'], [data-immersive-review-active='true']",
        )
      ) {
        return;
      }
      setFocusMode(false);
    }

    window.addEventListener("keydown", handleFocusEscape);
    return () => window.removeEventListener("keydown", handleFocusEscape);
  }, [effectiveFocusMode]);

  return {
    focusMode: effectiveFocusMode,
    enterFocusMode,
    exitFocusMode,
    toggleFocusMode,
  };
}
