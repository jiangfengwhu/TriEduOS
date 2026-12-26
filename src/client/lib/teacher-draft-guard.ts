/**
 * Multi-tenant, multi-account isolated localStorage persistence for teacher authoring forms
 * (Assignments, Lesson Plans, Announcements).
 * Silently degrades when storage quota is exceeded or unavailable (e.g. private browsing).
 */

export const TEACHER_DRAFT_KEY_PREFIX = "triedu:teacher-draft:";

export type TeacherDraftEntityType = "assignment" | "lesson_plan" | "announcement";

export interface TeacherDraftKeyScope {
  userId: string;
  schoolId: string;
  entityType: TeacherDraftEntityType;
  entityId: string;
}

export interface StoredTeacherDraft<T> {
  version: 1;
  savedAt: string;
  data: T;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const trimmed = raw.trim().replaceAll(":", "_");
  return trimmed || fallback;
}

export function buildTeacherDraftStorageKey(scope: TeacherDraftKeyScope): string {
  const userSeg = sanitizeSegment(scope.userId, "anon");
  const schoolSeg = sanitizeSegment(scope.schoolId, "default");
  const entitySeg = sanitizeSegment(scope.entityType, "entity");
  const idSeg = sanitizeSegment(scope.entityId, "new");
  return `${TEACHER_DRAFT_KEY_PREFIX}${userSeg}:${schoolSeg}:${entitySeg}:${idSeg}`;
}

function getDefaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readTeacherDraft<T>(
  scope: TeacherDraftKeyScope,
  storage?: Storage | null,
): StoredTeacherDraft<T> | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(buildTeacherDraftStorageKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTeacherDraft<T>>;
    if (!parsed || parsed.version !== 1 || typeof parsed.savedAt !== "string" || !("data" in parsed)) {
      return null;
    }
    return {
      version: 1,
      savedAt: parsed.savedAt,
      data: parsed.data as T,
    };
  } catch {
    return null;
  }
}

export function writeTeacherDraft<T>(
  scope: TeacherDraftKeyScope,
  data: T,
  storage?: Storage | null,
): StoredTeacherDraft<T> | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  const record: StoredTeacherDraft<T> = {
    version: 1,
    savedAt: new Date().toISOString(),
    data,
  };
  try {
    store.setItem(buildTeacherDraftStorageKey(scope), JSON.stringify(record));
    return record;
  } catch {
    // Silently degrade on QuotaExceededError or restricted private browsing
    return null;
  }
}

export function clearTeacherDraft(
  scope: TeacherDraftKeyScope,
  storage?: Storage | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  try {
    store.removeItem(buildTeacherDraftStorageKey(scope));
  } catch {
    // Silently ignore storage removal errors
  }
}
