/**
 * Cross-tab account state synchronization for Multi-Account Switching.
 * Uses BroadcastChannel when available, with a localStorage `storage` event fallback
 * so same-origin tabs stay strictly aligned and never submit forms under a stale account.
 */

export const ACCOUNT_SYNC_CHANNEL_NAME = "trieduos_account_sync_v1";
export const ACCOUNT_SYNC_STORAGE_KEY = "triedu:account-sync:event";

export type AccountSyncEventType =
  | "ACCOUNT_SWITCHED"
  | "ACCOUNT_ADDED"
  | "ACCOUNT_REMOVED"
  | "SIGNED_OUT";

export interface AccountSyncMessage {
  type: AccountSyncEventType;
  sourceTabId: string;
  activeUserId: string | null;
  removedUserId?: string;
  timestamp: number;
}

function generateTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const CURRENT_TAB_ID = generateTabId();

export function getCurrentTabId(): string {
  return CURRENT_TAB_ID;
}

export function isValidAccountSyncMessage(raw: unknown): raw is AccountSyncMessage {
  if (!raw || typeof raw !== "object") return false;
  const msg = raw as Record<string, unknown>;
  if (
    msg.type !== "ACCOUNT_SWITCHED" &&
    msg.type !== "ACCOUNT_ADDED" &&
    msg.type !== "ACCOUNT_REMOVED" &&
    msg.type !== "SIGNED_OUT"
  ) {
    return false;
  }
  if (typeof msg.sourceTabId !== "string" || !msg.sourceTabId) return false;
  if (msg.activeUserId !== null && typeof msg.activeUserId !== "string") return false;
  if (typeof msg.timestamp !== "number") return false;
  return true;
}

/**
 * Broadcasts an account lifecycle event to all other same-origin tabs.
 */
export function broadcastAccountSyncEvent(
  event: Omit<AccountSyncMessage, "sourceTabId" | "timestamp"> & { sourceTabId?: string },
): void {
  if (typeof window === "undefined") return;
  const payload: AccountSyncMessage = {
    type: event.type,
    activeUserId: event.activeUserId,
    removedUserId: event.removedUserId,
    sourceTabId: event.sourceTabId ?? CURRENT_TAB_ID,
    timestamp: Date.now(),
  };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(ACCOUNT_SYNC_CHANNEL_NAME);
      channel.postMessage(payload);
      channel.close();
    } catch {
      // Fall through to storage event fallback
    }
  }

  try {
    window.localStorage.setItem(ACCOUNT_SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore restricted/private storage errors
  }
}

/**
 * Subscribes to account sync events originating from OTHER same-origin tabs.
 * Deduplicates messages that arrive via both BroadcastChannel and localStorage.
 */
export function subscribeAccountSync(
  onMessage: (message: AccountSyncMessage) => void,
  options?: { tabId?: string },
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const selfTabId = options?.tabId ?? CURRENT_TAB_ID;
  const seenKeys = new Set<string>();

  const deliver = (raw: unknown) => {
    if (!isValidAccountSyncMessage(raw)) return;
    if (raw.sourceTabId === selfTabId) return;
    const dedupKey = `${raw.sourceTabId}:${raw.type}:${raw.activeUserId ?? ""}:${raw.timestamp}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    if (seenKeys.size > 50) {
      const first = seenKeys.values().next().value;
      if (first) seenKeys.delete(first);
    }
    onMessage(raw);
  };

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(ACCOUNT_SYNC_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent) => {
        deliver(ev.data);
      };
    } catch {
      channel = null;
    }
  }

  const handleStorage = (ev: StorageEvent) => {
    if (ev.key !== ACCOUNT_SYNC_STORAGE_KEY || !ev.newValue) return;
    try {
      const parsed: unknown = JSON.parse(ev.newValue);
      deliver(parsed);
    } catch {
      // Ignore malformed payloads
    }
  };

  window.addEventListener("storage", handleStorage);

  return () => {
    window.removeEventListener("storage", handleStorage);
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore close errors
      }
    }
  };
}
