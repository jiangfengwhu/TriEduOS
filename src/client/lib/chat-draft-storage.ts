/**
 * Scoped browser storage utility for unsent chat drafts (Global Agent & Socratic Tutor).
 *
 * Isolates drafts by `userId + role + scopeKey` (and tutor `sessionId`), debounces writes
 * to `localStorage`, and silently falls back to an in-memory Map when `localStorage` is
 * unavailable or throws (e.g. private/incognito browsing or QuotaExceededError).
 */

export const CHAT_DRAFT_KEY_PREFIX = "triedu:chat-draft:";
export const MAX_CHAT_DRAFT_CHARS = 20_000;
export const DEFAULT_CHAT_DRAFT_DEBOUNCE_MS = 250;

const memoryFallbackStore = new Map<string, string>();

interface ActiveDraftWriterEntry {
  getPendingKey: () => string | null;
  cancel: () => void;
}

const activeDraftWriters = new Set<ActiveDraftWriterEntry>();
const cancelledDraftUsers = new Set<string>();

export function extractUserIdFromChatDraftKey(key: string): string | null {
  const agentPrefix = `${CHAT_DRAFT_KEY_PREFIX}agent:`;
  if (key.startsWith(agentPrefix)) {
    const rest = key.slice(agentPrefix.length);
    const sepIndex = rest.indexOf("::");
    return sepIndex > 0 ? rest.slice(0, sepIndex) : null;
  }
  const tutorPrefix = `${CHAT_DRAFT_KEY_PREFIX}tutor:`;
  if (key.startsWith(tutorPrefix)) {
    const rest = key.slice(tutorPrefix.length);
    const sepIndex = rest.indexOf("::");
    return sepIndex > 0 ? rest.slice(0, sepIndex) : null;
  }
  return null;
}

export function isChatDraftKeyForUser(key: string, userId: string): boolean {
  const normalized = userId.trim();
  if (!normalized) return false;
  return (
    key.startsWith(`${CHAT_DRAFT_KEY_PREFIX}agent:${normalized}::`) ||
    key.startsWith(`${CHAT_DRAFT_KEY_PREFIX}tutor:${normalized}::`)
  );
}

export function isChatDraftCancelledForUser(userId?: string | null): boolean {
  const normalized = userId?.trim();
  if (!normalized) return false;
  return cancelledDraftUsers.has(normalized);
}

export function isChatDraftCancelledForKey(key: string): boolean {
  const uid = extractUserIdFromChatDraftKey(key);
  return uid ? cancelledDraftUsers.has(uid) : false;
}

/**
 * Cancels pending debounced chat draft timers and clears the in-memory fallback store,
 * either scoped to a specific `userId` or globally when `userId` is omitted.
 */
export function cancelPendingChatDraftWrites(userId?: string | null): void {
  const normalized = userId?.trim() || "";
  if (normalized) {
    cancelledDraftUsers.add(normalized);
    for (const entry of Array.from(activeDraftWriters)) {
      const pendingKey = entry.getPendingKey();
      if (pendingKey && isChatDraftKeyForUser(pendingKey, normalized)) {
        entry.cancel();
      }
    }
    for (const key of Array.from(memoryFallbackStore.keys())) {
      if (isChatDraftKeyForUser(key, normalized)) {
        memoryFallbackStore.delete(key);
      }
    }
    return;
  }

  for (const entry of Array.from(activeDraftWriters)) {
    const pendingKey = entry.getPendingKey();
    if (pendingKey) {
      const uid = extractUserIdFromChatDraftKey(pendingKey);
      if (uid) cancelledDraftUsers.add(uid);
    }
    entry.cancel();
  }
  memoryFallbackStore.clear();
}

function resolveStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) {
    return override;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function buildAgentDraftStorageKey(scopeKey: string): string {
  const normalized = scopeKey.trim() || "anonymous::default";
  return `${CHAT_DRAFT_KEY_PREFIX}agent:${normalized}`;
}

export function buildTutorDraftStorageKey(
  scopeKey: string,
  sessionId?: string | null,
): string {
  const normalizedScope = scopeKey.trim() || "anonymous::student::default";
  const normalizedSession = sessionId?.trim() || "new";
  return `${CHAT_DRAFT_KEY_PREFIX}tutor:${normalizedScope}::${normalizedSession}`;
}

/**
 * Reads an unsent draft for the given storage key.
 * Falls back to the in-memory store if `localStorage` is unavailable or throws.
 */
export function readChatDraft(key: string, storage?: Storage | null): string {
  const store = resolveStorage(storage);
  if (store) {
    try {
      const value = store.getItem(key);
      if (typeof value === "string") {
        return value;
      }
      return memoryFallbackStore.get(key) ?? "";
    } catch {
      return memoryFallbackStore.get(key) ?? "";
    }
  }
  return memoryFallbackStore.get(key) ?? "";
}

/**
 * Persists an unsent draft for the given storage key.
 * Empty strings clear the stored entry. Storage errors are caught and fall back to memory.
 */
export function writeChatDraft(key: string, value: string, storage?: Storage | null): void {
  const normalized =
    value.length > MAX_CHAT_DRAFT_CHARS ? value.slice(0, MAX_CHAT_DRAFT_CHARS) : value;

  if (!normalized) {
    clearChatDraft(key, storage);
    return;
  }

  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(key, normalized);
      memoryFallbackStore.delete(key);
      return;
    } catch {
      // Incognito / SecurityError / QuotaExceededError -> silent fallback to memory
    }
  }
  memoryFallbackStore.set(key, normalized);
}

/**
 * Clears the stored draft for a specific key from both `localStorage` and memory fallback.
 */
export function clearChatDraft(key: string, storage?: Storage | null): void {
  memoryFallbackStore.delete(key);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.removeItem(key);
    } catch {
      // Ignore storage access errors
    }
  }
}

/**
 * Clears all chat drafts from the in-memory fallback store (and optionally from `localStorage`).
 */
export function clearAllMemoryChatDrafts(): void {
  memoryFallbackStore.clear();
}

export function clearAllChatDrafts(storage?: Storage | null): void {
  memoryFallbackStore.clear();
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (typeof k === "string" && k.startsWith(CHAT_DRAFT_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      store.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

export interface DebouncedDraftWriter {
  schedule: (key: string, value: string) => void;
  flush: () => void;
  cancel: () => void;
  clear: (key: string) => void;
}

/**
 * Creates a debounced writer that coalesces rapid keystrokes before persisting to storage.
 */
export function createDebouncedDraftWriter(
  delayMs = DEFAULT_CHAT_DRAFT_DEBOUNCE_MS,
  storage?: Storage | null,
): DebouncedDraftWriter {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { key: string; value: string } | null = null;

  const entry: ActiveDraftWriterEntry = {
    getPendingKey: () => pending?.key ?? null,
    cancel: () => {
      cancel();
    },
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
    activeDraftWriters.delete(entry);
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    activeDraftWriters.delete(entry);
    if (pending) {
      const { key, value } = pending;
      pending = null;
      writeChatDraft(key, value, storage);
    }
  };

  const schedule = (key: string, value: string) => {
    const uid = extractUserIdFromChatDraftKey(key);
    if (uid) {
      cancelledDraftUsers.delete(uid);
    }
    if (pending && pending.key !== key) {
      flush();
    }
    pending = { key, value };
    activeDraftWriters.add(entry);
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      activeDraftWriters.delete(entry);
      if (pending) {
        const { key: k, value: v } = pending;
        pending = null;
        writeChatDraft(k, v, storage);
      }
    }, delayMs);
  };

  const clear = (key: string) => {
    if (pending?.key === key) {
      cancel();
    }
    clearChatDraft(key, storage);
  };

  return { schedule, flush, cancel, clear };
}
