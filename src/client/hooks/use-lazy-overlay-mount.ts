"use client";

import { useEffect, useState } from "react";

/**
 * 延迟挂载退场钩子：
 * - 首次打开前返回 `false`，保持 `React.lazy` 懒加载弹层分包不提前下载；
 * - 首次 `open` 为 `true` 后锁存为 `true`，关闭时保留 Radix 根节点挂载，
 *   确保 `data-[state=closed]:animate-out` 淡出/滑出退场动画完整播放。
 */
export function useLazyOverlayMount(open: boolean): boolean {
  const [hasOpened, setHasOpened] = useState(open);

  useEffect(() => {
    if (open && !hasOpened) {
      setHasOpened(true);
    }
  }, [open, hasOpened]);

  return hasOpened || open;
}

/**
 * 保留最近一次非空对象载荷快照：
 * 配合 `useLazyOverlayMount` 使用，防止依赖对象载荷的弹层在关闭退场动画期间
 * 因载荷被置空而提前清空弹窗内容。
 */
export function useRetainedOverlayData<T>(data: T | null | undefined): T | null {
  const [retained, setRetained] = useState<T | null>(() => data ?? null);

  useEffect(() => {
    if (data !== null && data !== undefined) {
      setRetained(data);
    }
  }, [data]);

  return data !== null && data !== undefined ? data : retained;
}
