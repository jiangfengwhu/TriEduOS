import { requestJson } from "./api";

export type RecycleBinEntityType =
  | "assignment"
  | "lesson_plan"
  | "announcement"
  | "textbook_document";

export type RecycleBinFilterType = "all" | RecycleBinEntityType;

export interface RecycleBinItem {
  id: string;
  entityType: RecycleBinEntityType;
  titleZh: string;
  titleEn: string;
  subtitle?: string;
  classId?: string | null;
  className?: string | null;
  classNameEn?: string | null;
  deletedAt: string;
  deletedBy?: string | null;
  deletedByName?: string | null;
  deletedByNameEn?: string | null;
  expiresAt: string;
  remainingDays: number;
  meta?: Record<string, unknown>;
}

export interface RecycleBinCounts {
  all: number;
  assignment: number;
  lesson_plan: number;
  announcement: number;
  textbook_document: number;
}

export interface RecycleBinListResponse {
  items: RecycleBinItem[];
  counts: RecycleBinCounts;
  retentionDays: number;
}

export interface PurgeExpiredRecycleBinResponse {
  assignments: number;
  lessonPlans: number;
  announcements: number;
  textbookDocuments: number;
  total: number;
}

export async function listRecycleBin(
  entityType: RecycleBinFilterType = "all",
  signal?: AbortSignal,
): Promise<RecycleBinListResponse> {
  const qs = entityType && entityType !== "all" ? `?entityType=${encodeURIComponent(entityType)}` : "";
  return requestJson<RecycleBinListResponse>(`/recycle-bin${qs}`, { signal });
}

export async function restoreRecycleBinItem(
  entityType: RecycleBinEntityType,
  id: string,
): Promise<{ restored: boolean; entityType: RecycleBinEntityType; id: string }> {
  return requestJson(`/recycle-bin/${encodeURIComponent(entityType)}/${encodeURIComponent(id)}/restore`, {
    method: "POST",
  });
}

export async function permanentDeleteRecycleBinItem(
  entityType: RecycleBinEntityType,
  id: string,
): Promise<{ deleted: boolean; permanent: boolean; entityType: RecycleBinEntityType; id: string }> {
  return requestJson(`/recycle-bin/${encodeURIComponent(entityType)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function purgeExpiredRecycleBin(): Promise<PurgeExpiredRecycleBinResponse> {
  return requestJson<PurgeExpiredRecycleBinResponse>("/recycle-bin/purge-expired", {
    method: "POST",
  });
}
