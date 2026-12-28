import type { WorkspaceRole } from "@shared/types";

export const RECENT_COMMANDS_STORAGE_PREFIX = "trieduos.cmdk.recent.v1";
export const MAX_RECENT_COMMAND_ITEMS = 5;

export interface RecentCommandEntry {
  id: string;
  label: string;
  description?: string;
  targetTab: string;
  entityType?: string;
  entityId?: string;
  classId?: string;
  childStudentId?: string;
  visitedAt: number;
}

export function buildRecentCommandStorageKey(
  userId: string | null | undefined,
  role: WorkspaceRole,
): string | null {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId) return null;
  return `${RECENT_COMMANDS_STORAGE_PREFIX}:${normalizedUserId}:${role}`;
}

function isValidRecentEntry(value: unknown): value is RecentCommandEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.trim().length > 0 &&
    typeof candidate.label === "string" &&
    candidate.label.trim().length > 0 &&
    typeof candidate.targetTab === "string" &&
    candidate.targetTab.trim().length > 0 &&
    typeof candidate.visitedAt === "number" &&
    Number.isFinite(candidate.visitedAt)
  );
}

export function loadRecentCommandItems(
  userId: string | null | undefined,
  role: WorkspaceRole,
): RecentCommandEntry[] {
  if (typeof window === "undefined") return [];
  const key = buildRecentCommandStorageKey(userId, role);
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidRecentEntry)
      .sort((a, b) => b.visitedAt - a.visitedAt)
      .slice(0, MAX_RECENT_COMMAND_ITEMS);
  } catch {
    return [];
  }
}

export function recordRecentCommandItem(
  userId: string | null | undefined,
  role: WorkspaceRole,
  entry: Omit<RecentCommandEntry, "visitedAt"> & { visitedAt?: number },
): RecentCommandEntry[] {
  const nextEntry: RecentCommandEntry = {
    ...entry,
    id: entry.id.trim(),
    label: entry.label.trim(),
    targetTab: entry.targetTab.trim(),
    visitedAt: entry.visitedAt ?? Date.now(),
  };
  if (!nextEntry.id || !nextEntry.label || !nextEntry.targetTab) {
    return loadRecentCommandItems(userId, role);
  }

  const existing = loadRecentCommandItems(userId, role);
  const deduped = [
    nextEntry,
    ...existing.filter((item) => item.id !== nextEntry.id),
  ].slice(0, MAX_RECENT_COMMAND_ITEMS);

  if (typeof window !== "undefined") {
    const key = buildRecentCommandStorageKey(userId, role);
    if (key) {
      try {
        window.localStorage.setItem(key, JSON.stringify(deduped));
      } catch {
        // 忽略隐私模式或配额不足导致的存储写入异常
      }
    }
  }

  return deduped;
}

export function clearRecentCommandItems(
  userId: string | null | undefined,
  role: WorkspaceRole,
): void {
  if (typeof window === "undefined") return;
  const key = buildRecentCommandStorageKey(userId, role);
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 忽略存储清理异常
  }
}
