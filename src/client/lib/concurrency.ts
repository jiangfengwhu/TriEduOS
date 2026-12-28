export type ConcurrencyItemResult<R> =
  | { status: "fulfilled"; value: R }
  | { status: "rejected"; reason: unknown };

export interface RunWithConcurrencyOptions<R> {
  /** 最大并发数，默认 4，自动钳位到 [1, items.length] */
  concurrency?: number;
  /** 可选取消信号；触发后停止领取新任务并透传给 worker */
  signal?: AbortSignal;
  /** 每完成一项（成功或失败）时的进度回调 */
  onProgress?: (completed: number, total: number, result: ConcurrencyItemResult<R>) => void;
}

export function createConcurrencyAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError";
}

/**
 * 共享有界并发执行器（固定 worker 池模式）：
 * - 按输入顺序返回每项的 fulfilled / rejected 结果，隔离单条失败
 * - 默认并发上限 4，防止大批量操作触发浏览器连接队头阻塞或后端限流
 * - 支持 AbortSignal 取消与逐项进度回调
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number, signal?: AbortSignal) => Promise<R>,
  options: RunWithConcurrencyOptions<R> = {},
): Promise<Array<ConcurrencyItemResult<R>>> {
  const total = items.length;
  if (total === 0) return [];

  const { concurrency = 4, signal, onProgress } = options;
  const normalizedConcurrency =
    typeof concurrency === "number" && Number.isFinite(concurrency) ? Math.floor(concurrency) : 4;
  const workerCount = Math.max(1, Math.min(total, normalizedConcurrency));

  const results: Array<ConcurrencyItemResult<R> | undefined> = new Array<
    ConcurrencyItemResult<R> | undefined
  >(total).fill(undefined);

  if (signal?.aborted) {
    const abortErr = createConcurrencyAbortError();
    return items.map(() => ({ status: "rejected", reason: abortErr }));
  }

  let nextIndex = 0;
  let completed = 0;

  const runWorker = async () => {
    while (true) {
      if (signal?.aborted) return;
      const currentIndex = nextIndex;
      if (currentIndex >= total) return;
      nextIndex = currentIndex + 1;

      let result: ConcurrencyItemResult<R>;
      try {
        const value = await worker(items[currentIndex], currentIndex, signal);
        result = { status: "fulfilled", value };
      } catch (reason) {
        result = { status: "rejected", reason };
      }

      results[currentIndex] = result;
      completed += 1;
      onProgress?.(completed, total, result);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const abortErr = createConcurrencyAbortError();
  return results.map((entry) => entry ?? { status: "rejected", reason: abortErr });
}
