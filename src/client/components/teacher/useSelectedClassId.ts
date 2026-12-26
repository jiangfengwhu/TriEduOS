import { useCallback, useEffect, useState } from "react";
import type { SchoolClassSummary } from "../../../shared/types";

export const TEACHER_SELECTED_CLASS_STORAGE_PREFIX = "trieduos:teacher:selectedClassId:";

export type ClassSelectionCandidate = Pick<SchoolClassSummary, "id"> & {
  studentCount?: number;
  archivedAt?: string | null;
};

export function getTeacherSelectedClassStorageKey(userId: string): string {
  return `${TEACHER_SELECTED_CLASS_STORAGE_PREFIX}${userId.trim()}`;
}

export function readStoredTeacherClassId(userId?: string | null): string {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId || typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(getTeacherSelectedClassStorageKey(normalizedUserId))?.trim() ?? "";
  } catch {
    return "";
  }
}

export function writeStoredTeacherClassId(userId: string | undefined | null, classId: string): void {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId || typeof window === "undefined") return;
  try {
    const key = getTeacherSelectedClassStorageKey(normalizedUserId);
    const trimmed = classId.trim();
    if (!trimmed) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, trimmed);
    }
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function removeStoredTeacherClassId(userId?: string | null): void {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId || typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(getTeacherSelectedClassStorageKey(normalizedUserId));
  } catch {
    // Ignore storage errors
  }
}

export function clearAllStoredTeacherClassIds(): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(TEACHER_SELECTED_CLASS_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function isActiveClass(cls: ClassSelectionCandidate): boolean {
  return !cls.archivedAt || !cls.archivedAt.trim();
}

export interface ResolvePreferredClassIdInput {
  classes: ReadonlyArray<ClassSelectionCandidate>;
  preferredClassId?: string | null;
  storedClassId?: string | null;
}

/**
 * Pure helper deterministically resolving the preferred default active class ID:
 * 1) storedClassId (belongs to current classes and is not archived)
 * 2) preferredClassId (e.g. dashboard.defaultClassId, belongs to current classes and is not archived)
 * 3) first unarchived class with studentCount > 0
 * 4) first unarchived class, or classes[0].id
 * 5) ""
 */
export function resolvePreferredClassId({
  classes,
  preferredClassId,
  storedClassId,
}: ResolvePreferredClassIdInput): string {
  if (classes.length === 0) return "";

  const normalizedStored = storedClassId?.trim() ?? "";
  if (normalizedStored) {
    const storedMatch = classes.find((c) => c.id === normalizedStored && isActiveClass(c));
    if (storedMatch) return storedMatch.id;
  }

  const normalizedPreferred = preferredClassId?.trim() ?? "";
  if (normalizedPreferred) {
    const preferredMatch = classes.find((c) => c.id === normalizedPreferred && isActiveClass(c));
    if (preferredMatch) return preferredMatch.id;
  }

  const firstPopulatedActive = classes.find(
    (c) => isActiveClass(c) && (c.studentCount ?? 0) > 0,
  );
  if (firstPopulatedActive) return firstPopulatedActive.id;

  const firstActive = classes.find((c) => isActiveClass(c));
  if (firstActive) return firstActive.id;

  return classes[0]?.id ?? "";
}

export interface ResolveSelectedClassIdInput {
  classes: ReadonlyArray<ClassSelectionCandidate>;
  controlledClassId?: string;
  localClassId: string;
  allowEmpty?: boolean;
  resetOnMissing?: boolean;
}

/**
 * Pure helper resolving the effective class ID from controlled/uncontrolled inputs.
 */
export function resolveSelectedClassId({
  classes,
  controlledClassId,
  localClassId,
  allowEmpty = false,
}: ResolveSelectedClassIdInput): string {
  if (allowEmpty) {
    return controlledClassId !== undefined ? controlledClassId : localClassId;
  }
  if (controlledClassId && classes.some((c) => c.id === controlledClassId)) {
    return controlledClassId;
  }
  return localClassId;
}

/**
 * Pure helper determining whether local fallback class selection needs syncing
 * when the `classes` list updates. Returns `null` when no change is needed.
 */
export function getSyncedClassId({
  classes,
  selectedClassId,
  preferredClassId,
  allowEmpty = false,
  resetOnMissing = false,
}: {
  classes: ReadonlyArray<ClassSelectionCandidate>;
  selectedClassId: string;
  preferredClassId?: string | null;
  allowEmpty?: boolean;
  resetOnMissing?: boolean;
}): string | null {
  if (allowEmpty) {
    return null;
  }
  const fallback = resolvePreferredClassId({ classes, preferredClassId });
  if (!selectedClassId && fallback) {
    return fallback;
  }
  if (resetOnMissing && selectedClassId && !classes.some((c) => c.id === selectedClassId)) {
    return fallback;
  }
  return null;
}

export interface UseSelectedClassIdOptions {
  classes: ReadonlyArray<ClassSelectionCandidate>;
  controlledClassId?: string;
  preferredClassId?: string | null;
  onSelectClassId?: (classId: string) => void;
  allowEmpty?: boolean;
  resetOnMissing?: boolean;
}

export function useSelectedClassId({
  classes,
  controlledClassId,
  preferredClassId,
  onSelectClassId,
  allowEmpty = false,
  resetOnMissing = false,
}: UseSelectedClassIdOptions): [string, (next: string) => void] {
  const [localClassId, setLocalClassId] = useState<string>(() => {
    if (allowEmpty) {
      return controlledClassId ?? "";
    }
    if (controlledClassId && classes.some((c) => c.id === controlledClassId)) {
      return controlledClassId;
    }
    return controlledClassId || resolvePreferredClassId({ classes, preferredClassId });
  });

  const selectedClassId = resolveSelectedClassId({
    classes,
    controlledClassId,
    localClassId,
    allowEmpty,
    resetOnMissing,
  });

  const setSelectedClassId = useCallback(
    (next: string) => {
      setLocalClassId(next);
      onSelectClassId?.(next);
    },
    [onSelectClassId],
  );

  useEffect(() => {
    const synced = getSyncedClassId({
      classes,
      selectedClassId,
      preferredClassId,
      allowEmpty,
      resetOnMissing,
    });
    if (synced !== null) {
      setLocalClassId(synced);
    }
  }, [classes, selectedClassId, preferredClassId, allowEmpty, resetOnMissing]);

  return [selectedClassId, setSelectedClassId];
}
