import { useCallback, useEffect, useState } from "react";
import {
  offlineWriteQueue,
  type OfflineQueueSnapshot,
} from "@/lib/offline-queue";

export interface UseOfflineQueueResult extends OfflineQueueSnapshot {
  syncNow: () => Promise<void>;
  retryItem: (id: string) => Promise<void>;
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
    await offlineWriteQueue.replayQueue();
  }, []);

  const retryItem = useCallback(async (id: string) => {
    await offlineWriteQueue.retryItem(id);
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
