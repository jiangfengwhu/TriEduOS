/**
 * Shared-device privacy cleanup executed during user sign-out and account removal.
 * Clears BYOK AI API keys, student assignment drafts, chat drafts, and session storage entries
 * while preserving non-sensitive UI preferences (theme, locale).
 */

import { ACCOUNT_SYNC_STORAGE_KEY } from "./account-sync";
import { clearMemoryAISettings } from "./ai-settings";
import { RECENT_COMMANDS_STORAGE_PREFIX } from "./command-recent";
import {
  clearFeatureFlagRuntimeState,
  FEATURE_FLAGS_STORAGE_KEY,
  FEATURE_FLAGS_STORAGE_KEY_PREFIX,
} from "./featureFlags";

export {
  ACCOUNT_SYNC_STORAGE_KEY,
  FEATURE_FLAGS_STORAGE_KEY,
  FEATURE_FLAGS_STORAGE_KEY_PREFIX,
  RECENT_COMMANDS_STORAGE_PREFIX,
};

export const AI_SETTINGS_STORAGE_KEY = "trieduos_ai_settings_v1";
export const STUDENT_DRAFT_KEY_PREFIX = "triedu:draft:";
export const TEACHER_DRAFT_KEY_PREFIX = "triedu:teacher-draft:";
export const CHAT_DRAFT_KEY_PREFIX = "triedu:chat-draft:";
export const PARENT_WEEKLY_CHECKLIST_KEY_PREFIX = "trieduos:parent-weekly-checklist:";
export const TEXTBOOK_RESUME_STORAGE_KEY = "trieduos:student:textbook-resume:v1";
export const TEXTBOOK_RESUME_STORAGE_KEY_PREFIX = `${TEXTBOOK_RESUME_STORAGE_KEY}:`;
export const PENDING_JOIN_CODE_SESSION_KEY = "triedu:pendingJoinCode";

const SENSITIVE_LOCAL_STORAGE_PREFIXES = [
  STUDENT_DRAFT_KEY_PREFIX,
  TEACHER_DRAFT_KEY_PREFIX,
  CHAT_DRAFT_KEY_PREFIX,
  PARENT_WEEKLY_CHECKLIST_KEY_PREFIX,
  RECENT_COMMANDS_STORAGE_PREFIX,
  TEXTBOOK_RESUME_STORAGE_KEY_PREFIX,
  `${AI_SETTINGS_STORAGE_KEY}:`,
  FEATURE_FLAGS_STORAGE_KEY_PREFIX,
  "trieduos_auth_",
  "triedu:auth:",
];

const SENSITIVE_LOCAL_STORAGE_EXACT_KEYS = new Set<string>([
  AI_SETTINGS_STORAGE_KEY,
  FEATURE_FLAGS_STORAGE_KEY,
  ACCOUNT_SYNC_STORAGE_KEY,
  TEXTBOOK_RESUME_STORAGE_KEY,
  "trieduos_auth_token",
  PENDING_JOIN_CODE_SESSION_KEY,
]);

export interface StorageCleanupOptions {
  localStorage?: Storage | null;
  sessionStorage?: Storage | null;
}

export interface UserStorageCleanupOptions extends StorageCleanupOptions {
  /** Optional linked student IDs (e.g. for a departing parent) whose weekly checklist keys should also be cleared. */
  studentIds?: ReadonlyArray<string>;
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

export function isSensitiveKeyForUser(
  key: string,
  userId: string,
  options?: { studentIds?: ReadonlyArray<string> },
): boolean {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) return false;

  if (key === `${AI_SETTINGS_STORAGE_KEY}:${normalizedUserId}`) {
    return true;
  }
  if (key === `${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${normalizedUserId}`) {
    return true;
  }
  if (key.startsWith(`${STUDENT_DRAFT_KEY_PREFIX}${normalizedUserId}:`)) {
    return true;
  }
  if (key.startsWith(`${TEACHER_DRAFT_KEY_PREFIX}${normalizedUserId}:`)) {
    return true;
  }
  if (
    key.startsWith(`${CHAT_DRAFT_KEY_PREFIX}agent:${normalizedUserId}::`) ||
    key.startsWith(`${CHAT_DRAFT_KEY_PREFIX}tutor:${normalizedUserId}::`)
  ) {
    return true;
  }
  if (key.startsWith(`${RECENT_COMMANDS_STORAGE_PREFIX}:${normalizedUserId}:`)) {
    return true;
  }
  if (
    key === `${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${normalizedUserId}` ||
    key === TEXTBOOK_RESUME_STORAGE_KEY
  ) {
    return true;
  }
  if (options?.studentIds && options.studentIds.length > 0) {
    for (const rawStudentId of options.studentIds) {
      const sid = rawStudentId.trim();
      if (sid && key.startsWith(`${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:${sid}:`)) {
        return true;
      }
    }
  }
  return false;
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

function resolveLocalStore(options?: StorageCleanupOptions): Storage | null {
  if (options && "localStorage" in options) {
    return options.localStorage ?? null;
  }
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveSessionStore(options?: StorageCleanupOptions): Storage | null {
  if (options && "sessionStorage" in options) {
    return options.sessionStorage ?? null;
  }
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Removes sensitive user credentials (BYOK AI API keys), drafts, and sync metadata
 * for a single departing/removed `userId` from both localStorage and sessionStorage,
 * while preserving other saved accounts and non-sensitive UI preferences (theme, locale).
 */
export function clearSensitiveClientStorageForUser(
  userId: string,
  options?: UserStorageCleanupOptions,
): StorageCleanupResult {
  const removedLocalKeys: string[] = [];
  const removedSessionKeys: string[] = [];
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) {
    return { removedLocalKeys, removedSessionKeys };
  }

  clearMemoryAISettings(normalizedUserId);
  clearFeatureFlagRuntimeState(normalizedUserId);

  const localStore = resolveLocalStore(options);
  const sessionStore = resolveSessionStore(options);
  const matchOptions = { studentIds: options?.studentIds };
  const scopedAISettingsKey = `${AI_SETTINGS_STORAGE_KEY}:${normalizedUserId}`;
  const scopedFeatureFlagsKey = `${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${normalizedUserId}`;
  const scopedTextbookResumeKey = `${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${normalizedUserId}`;

  if (localStore) {
    try {
      const keys = collectStorageKeys(localStore);
      for (const key of keys) {
        if (isSensitiveKeyForUser(key, normalizedUserId, matchOptions)) {
          localStore.removeItem(key);
          removedLocalKeys.push(key);
        }
      }
      for (const explicitKey of [
        scopedAISettingsKey,
        scopedFeatureFlagsKey,
        FEATURE_FLAGS_STORAGE_KEY,
        scopedTextbookResumeKey,
        TEXTBOOK_RESUME_STORAGE_KEY,
      ]) {
        if (!removedLocalKeys.includes(explicitKey)) {
          try {
            if (localStore.getItem(explicitKey) !== null) {
              localStore.removeItem(explicitKey);
              removedLocalKeys.push(explicitKey);
            }
          } catch {
            // Ignore individual key errors
          }
        }
      }
    } catch {
      // Ignore storage access errors (e.g. restricted private browsing)
    }
  }

  if (sessionStore) {
    try {
      const keys = collectStorageKeys(sessionStore);
      for (const key of keys) {
        if (isSensitiveKeyForUser(key, normalizedUserId, matchOptions)) {
          sessionStore.removeItem(key);
          removedSessionKeys.push(key);
        }
      }
      if (!removedSessionKeys.includes(scopedAISettingsKey)) {
        try {
          if (sessionStore.getItem(scopedAISettingsKey) !== null) {
            sessionStore.removeItem(scopedAISettingsKey);
            removedSessionKeys.push(scopedAISettingsKey);
          }
        } catch {
          // Ignore individual key errors
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }

  return { removedLocalKeys, removedSessionKeys };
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

  clearMemoryAISettings();
  clearFeatureFlagRuntimeState();

  const localStore = resolveLocalStore(options);
  const sessionStore = resolveSessionStore(options);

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
      for (const exactKey of SENSITIVE_LOCAL_STORAGE_EXACT_KEYS) {
        if (!removedLocalKeys.includes(exactKey)) {
          try {
            if (localStore.getItem(exactKey) !== null) {
              localStore.removeItem(exactKey);
              removedLocalKeys.push(exactKey);
            }
          } catch {
            // Ignore individual key errors
          }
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
