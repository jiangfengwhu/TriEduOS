import { useCallback, useEffect, useState } from "react";
import type { SchoolClassSummary } from "../../../shared/types";

export interface ResolveSelectedClassIdInput {
  classes: ReadonlyArray<Pick<SchoolClassSummary, "id">>;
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
  allowEmpty = false,
  resetOnMissing = false,
}: {
  classes: ReadonlyArray<Pick<SchoolClassSummary, "id">>;
  selectedClassId: string;
  allowEmpty?: boolean;
  resetOnMissing?: boolean;
}): string | null {
  if (allowEmpty) {
    return null;
  }
  if (!selectedClassId && classes[0]?.id) {
    return classes[0].id;
  }
  if (resetOnMissing && selectedClassId && !classes.some((c) => c.id === selectedClassId)) {
    return classes[0]?.id ?? "";
  }
  return null;
}

export interface UseSelectedClassIdOptions {
  classes: ReadonlyArray<Pick<SchoolClassSummary, "id">>;
  controlledClassId?: string;
  onSelectClassId?: (classId: string) => void;
  allowEmpty?: boolean;
  resetOnMissing?: boolean;
}

export function useSelectedClassId({
  classes,
  controlledClassId,
  onSelectClassId,
  allowEmpty = false,
  resetOnMissing = false,
}: UseSelectedClassIdOptions): [string, (next: string) => void] {
  const [localClassId, setLocalClassId] = useState<string>(() =>
    allowEmpty ? (controlledClassId ?? "") : controlledClassId || classes[0]?.id || "",
  );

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
      allowEmpty,
      resetOnMissing,
    });
    if (synced !== null) {
      setLocalClassId(synced);
    }
  }, [classes, selectedClassId, allowEmpty, resetOnMissing]);

  return [selectedClassId, setSelectedClassId];
}
