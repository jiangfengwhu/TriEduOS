import { useCallback, useEffect, useState } from "react";
import {
  offlineWriteQueue,
  type OfflineQueueSnapshot,
  type OfflineReplayResult,
  type OfflineRetryItemResult,
} from "@/lib/offline-queue";

export interface UseOfflineQueueResult extends OfflineQueueSnapshot {
  syncNow: () => Promise<OfflineReplayResult>;
  retryItem: (id: string) => Promise<OfflineRetryItemResult>;
  cancelItem: (id: string) => Promise<void>;
  resumePausedAuth: () => Promise<number>;
}

export function useOfflineQueue(): UseOfflineQueueResult {
  const [snapshot, setSnapshot] = useState<OfflineQueueSnapshot>(() =>
    offlineWriteQueue.getSnapshot(),
  );

  useEffect(() => {
    return offlineWriteQueue.subscribe(setSnapshot);
  }, []);

  const syncNow = useCallback(async () => {
    return offlineWriteQueue.replayQueue();
  }, []);

  const retryItem = useCallback(async (id: string) => {
    return offlineWriteQueue.retryItem(id);
  }, []);

  const cancelItem = useCallback(async (id: string) => {
    await offlineWriteQueue.cancelItem(id);
  }, []);

  const resumePausedAuth = useCallback(async () => {
    return offlineWriteQueue.resumePausedAuthAndReplay();
  }, []);

  return {
    ...snapshot,
    syncNow,
    retryItem,
    cancelItem,
    resumePausedAuth,
  };
}
