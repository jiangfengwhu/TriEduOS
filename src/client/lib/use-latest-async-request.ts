import { useEffect, useMemo } from "react";
import { isAbortLikeError } from "./abort";

export interface AsyncRequestHandle {
  /** 本次请求的递增代数序号 */
  readonly seq: number;
  /** 绑定至本次请求的 AbortSignal，新请求发起或组件卸载时自动触发 abort */
  readonly signal: AbortSignal;
  /** 校验本次请求是否仍为最新且未被中止/卸载 */
  readonly isCurrent: () => boolean;
}

export interface LatestAsyncRequestGuard {
  /** 开启新一轮请求，自动中止上一次在途请求并递增代数 */
  begin: () => AsyncRequestHandle;
  /** 主动取消当前在途请求并使所有旧代数失效 */
  cancel: () => void;
  /** 判断给定代数序号是否仍有效 */
  isCurrent: (seq: number) => boolean;
  /** 获取当前代数序号 */
  getCurrentSeq: () => number;
}

/**
 * 纯函数工厂：用于协调高频切换场景下的异步请求代数与 AbortController，
 * 防止慢响应乱序覆盖新状态（如切班、切学生、切作业、切筛选条件）。
 */
export function createLatestAsyncRequestGuard(): LatestAsyncRequestGuard {
  let seq = 0;
  let controller: AbortController | null = null;

  const abortActive = () => {
    if (controller) {
      controller.abort();
      controller = null;
    }
  };

  return {
    begin(): AsyncRequestHandle {
      abortActive();
      seq += 1;
      const mySeq = seq;
      const nextController = new AbortController();
      controller = nextController;
      return {
        seq: mySeq,
        signal: nextController.signal,
        isCurrent: () => seq === mySeq && !nextController.signal.aborted,
      };
    },
    cancel(): void {
      seq += 1;
      abortActive();
    },
    isCurrent(targetSeq: number): boolean {
      return seq === targetSeq && !(controller?.signal.aborted ?? false);
    },
    getCurrentSeq(): number {
      return seq;
    },
  };
}

/**
 * React Hook：封装最新请求代数与中止控制器，组件卸载时自动取消在途请求。
 */
export function useLatestAsyncRequest(): LatestAsyncRequestGuard {
  const guard = useMemo(() => createLatestAsyncRequestGuard(), []);

  useEffect(() => {
    return () => {
      guard.cancel();
    };
  }, [guard]);

  return guard;
}

/**
 * 统一提取面向中文界面的异步错误文案。
 */
export function getAsyncErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export { isAbortLikeError };
