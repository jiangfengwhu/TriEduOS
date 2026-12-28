import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearTeacherDraft,
  readTeacherDraft,
  writeTeacherDraft,
  type StoredTeacherDraft,
  type TeacherDraftEntityType,
} from "../lib/teacher-draft-guard";

export interface UseTeacherDraftGuardOptions<T> {
  /** Whether the form/editor is currently open and active. */
  enabled: boolean;
  /** Current authenticated user ID for multi-account isolation. */
  userId: string;
  /** Current school ID for multi-tenant isolation. */
  schoolId: string;
  /** Authoring entity type. */
  entityType: TeacherDraftEntityType;
  /** Entity identifier (e.g. "new" or an existing entity ID). */
  entityId: string;
  /** Current form state snapshot. */
  data: T;
  /** Whether the form has unsaved modifications relative to its baseline. */
  isDirty: boolean;
  /** Debounce delay in milliseconds (default 500ms). */
  debounceMs?: number;
  /** Callback invoked when the user chooses to restore a stored draft. */
  onRestore?: (data: T) => void;
}

export interface UseTeacherDraftGuardResult<T> {
  /** Stored draft detected when opening/switching to this scope, if any. */
  pendingDraft: StoredTeacherDraft<T> | null;
  /** ISO timestamp of the most recent successful local draft save. */
  draftSavedAt: string | null;
  /** Restore the pending draft into the form and dismiss the banner. */
  restorePendingDraft: () => void;
  /** Discard the pending draft from localStorage and dismiss the banner. */
  discardPendingDraft: () => void;
  /** Immediately flush the current form state to localStorage if dirty. */
  flushDraftNow: () => void;
  /** Clear the local draft (call after successful submit/save). */
  clearDraft: () => void;
}

export function useTeacherDraftGuard<T>({
  enabled,
  userId,
  schoolId,
  entityType,
  entityId,
  data,
  isDirty,
  debounceMs = 500,
  onRestore,
}: UseTeacherDraftGuardOptions<T>): UseTeacherDraftGuardResult<T> {
  const scope = useMemo(
    () => ({ userId, schoolId, entityType, entityId }),
    [userId, schoolId, entityType, entityId],
  );
  const scopeKey = `${scope.userId}::${scope.schoolId}::${scope.entityType}::${scope.entityId}`;

  const [pendingDraft, setPendingDraft] = useState<StoredTeacherDraft<T> | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const skipNextCleanupFlushRef = useRef(false);

  const latestRef = useRef({
    enabled,
    scope,
    scopeKey,
    data,
    isDirty,
    pendingDraft,
    onRestore,
  });

  useEffect(() => {
    latestRef.current = {
      enabled,
      scope,
      scopeKey,
      data,
      isDirty,
      pendingDraft,
      onRestore,
    };
  }, [enabled, scope, scopeKey, data, isDirty, pendingDraft, onRestore]);

  // Check for existing draft whenever editor opens or scope changes
  useEffect(() => {
    if (!enabled || !userId.trim()) {
      setPendingDraft(null);
      return;
    }
    const existing = readTeacherDraft<T>(scope);
    setPendingDraft(existing);
    setDraftSavedAt(existing?.savedAt ?? null);
  }, [enabled, userId, scope, scopeKey]);

  const flushDraftNow = useCallback(() => {
    const cur = latestRef.current;
    if (!cur.enabled || !cur.isDirty || cur.pendingDraft !== null || !cur.scope.userId.trim()) {
      return;
    }
    const saved = writeTeacherDraft(cur.scope, cur.data);
    if (saved) {
      setDraftSavedAt(saved.savedAt);
    }
  }, []);

  const clearDraft = useCallback(() => {
    if (timerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    skipNextCleanupFlushRef.current = true;
    latestRef.current.isDirty = false;
    latestRef.current.pendingDraft = null;
    const cur = latestRef.current;
    if (cur.scope.userId.trim()) {
      clearTeacherDraft(cur.scope);
    }
    setPendingDraft(null);
    setDraftSavedAt(null);
  }, []);

  const restorePendingDraft = useCallback(() => {
    if (!pendingDraft) return;
    const draftData = pendingDraft.data;
    skipNextCleanupFlushRef.current = false;
    latestRef.current.pendingDraft = null;
    setPendingDraft(null);
    latestRef.current.onRestore?.(draftData);
  }, [pendingDraft]);

  const discardPendingDraft = useCallback(() => {
    clearDraft();
  }, [clearDraft]);

  // Flush the previous scope's dirty snapshot synchronously before scope change, drawer close, or unmount
  useEffect(() => {
    if (enabled) {
      skipNextCleanupFlushRef.current = false;
    }
    return () => {
      const prev = latestRef.current;
      if (
        !skipNextCleanupFlushRef.current &&
        prev.enabled &&
        prev.isDirty &&
        prev.pendingDraft === null &&
        prev.scope.userId.trim()
      ) {
        writeTeacherDraft(prev.scope, prev.data);
      }
      if (timerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [scopeKey, enabled]);

  // 500ms debounced auto-save to localStorage while dirty and no pending recovery banner is open
  useEffect(() => {
    if (!enabled || !isDirty || pendingDraft !== null || !userId.trim()) return;
    skipNextCleanupFlushRef.current = false;
    const timer = window.setTimeout(() => {
      timerRef.current = null;
      flushDraftNow();
    }, debounceMs);
    timerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (timerRef.current === timer) {
        timerRef.current = null;
      }
    };
  }, [enabled, isDirty, pendingDraft, userId, data, debounceMs, flushDraftNow]);

  // Flush on pagehide / visibilitychange and guard browser unload when dirty and not awaiting recovery
  useEffect(() => {
    if (!enabled || !isDirty || pendingDraft !== null) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      flushDraftNow();
      event.preventDefault();
    };

    const handlePageHide = () => {
      flushDraftNow();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushDraftNow();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, isDirty, pendingDraft, flushDraftNow]);

  return {
    pendingDraft,
    draftSavedAt,
    restorePendingDraft,
    discardPendingDraft,
    flushDraftNow,
    clearDraft,
  };
}
