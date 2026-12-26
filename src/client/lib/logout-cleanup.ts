/**
 * Shared-device privacy cleanup executed during user sign-out.
 * Clears BYOK AI API keys, student assignment drafts, and session storage entries
 * while preserving non-sensitive UI preferences (theme, locale).
 */

export const AI_SETTINGS_STORAGE_KEY = "trieduos_ai_settings_v1";
export const STUDENT_DRAFT_KEY_PREFIX = "triedu:draft:";
export const CHAT_DRAFT_KEY_PREFIX = "triedu:chat-draft:";
export const PARENT_WEEKLY_CHECKLIST_KEY_PREFIX = "trieduos:parent-weekly-checklist:";
export const PENDING_JOIN_CODE_SESSION_KEY = "triedu:pendingJoinCode";

const SENSITIVE_LOCAL_STORAGE_PREFIXES = [
  STUDENT_DRAFT_KEY_PREFIX,
  CHAT_DRAFT_KEY_PREFIX,
  PARENT_WEEKLY_CHECKLIST_KEY_PREFIX,
  `${AI_SETTINGS_STORAGE_KEY}:`,
  "trieduos_auth_",
  "triedu:auth:",
];

const SENSITIVE_LOCAL_STORAGE_EXACT_KEYS = new Set<string>([
  AI_SETTINGS_STORAGE_KEY,
  "trieduos_auth_token",
  PENDING_JOIN_CODE_SESSION_KEY,
]);

export interface StorageCleanupOptions {
  localStorage?: Storage | null;
  sessionStorage?: Storage | null;
}

export interface StorageCleanupResult {
  removedLocalKeys: string[];
  removedSessionKeys: string[];
}

export function isSensitiveLocalStorageKey(key: string): boolean {
  if (SENSITIVE_LOCAL_STORAGE_EXACT_KEYS.has(key)) {
    return true;
  }
  return SENSITIVE_LOCAL_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function collectStorageKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (typeof key === "string") {
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Removes sensitive user credentials (BYOK AI API keys) and student assignment drafts
 * from localStorage, and clears sessionStorage completely.
 * Safe to call in SSR or restricted storage environments (errors are swallowed).
 */
export function clearSensitiveClientStorage(
  options?: StorageCleanupOptions,
): StorageCleanupResult {
  const removedLocalKeys: string[] = [];
  const removedSessionKeys: string[] = [];

  const localStore =
    options && "localStorage" in options
      ? options.localStorage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;

  const sessionStore =
    options && "sessionStorage" in options
      ? options.sessionStorage
      : typeof window !== "undefined"
        ? window.sessionStorage
        : null;

  if (localStore) {
    try {
      const keys = collectStorageKeys(localStore);
      for (const key of keys) {
        if (isSensitiveLocalStorageKey(key)) {
          localStore.removeItem(key);
          removedLocalKeys.push(key);
        }
      }
      // Explicitly attempt removing known sensitive keys even if a custom Storage mock omits length/key().
      if (!removedLocalKeys.includes(AI_SETTINGS_STORAGE_KEY)) {
        try {
          if (localStore.getItem(AI_SETTINGS_STORAGE_KEY) !== null) {
            localStore.removeItem(AI_SETTINGS_STORAGE_KEY);
            removedLocalKeys.push(AI_SETTINGS_STORAGE_KEY);
          }
        } catch {
          // Ignore individual key errors
        }
      }
    } catch {
      // Ignore storage access errors (e.g. restricted private browsing)
    }
  }

  if (sessionStore) {
    try {
      const keys = collectStorageKeys(sessionStore);
      removedSessionKeys.push(...keys);
      sessionStore.clear();
    } catch {
      // Ignore storage access errors
    }
  }

  return { removedLocalKeys, removedSessionKeys };
}
