import type { ApiErrorCode } from "../../shared/error-codes";
import type { AnnouncementItem, DayOfWeek } from "../../shared/types";

export class WorkbenchError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const VALID_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function dayOrder(day: DayOfWeek): number {
  const idx = VALID_DAYS.indexOf(day);
  return idx === -1 ? 99 : idx;
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function requireD1Database(db?: D1Database): D1Database {
  if (!db) {
    throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database binding is not available");
  }
  return db;
}

export interface AnnouncementRowBase {
  id: string;
  class_id: string | null;
  author_user_id: string;
  audience: "all" | "teachers" | "students" | "parents";
  title_zh: string;
  title_en: string;
  body_zh: string;
  body_en: string;
  priority: "normal" | "important" | "urgent";
  is_pinned?: number | null;
  published_at: string;
  attachment_key?: string | null;
  attachment_name?: string | null;
  attachment_mime?: string | null;
  updated_at?: string | null;
  last_reminded_at?: string | null;
  author_name: string;
  author_name_en: string;
}

export type AnnouncementExtras = Partial<
  Pick<
    AnnouncementItem,
    "acknowledgedCount" | "targetParentCount" | "acknowledgedByMe" | "acknowledgedAt"
  >
>;

export function mapAnnouncementRow(
  row: AnnouncementRowBase,
  extras?: AnnouncementExtras,
): AnnouncementItem {
  return {
    id: row.id,
    classId: row.class_id,
    audience: row.audience,
    titleZh: row.title_zh,
    titleEn: row.title_en,
    bodyZh: row.body_zh,
    bodyEn: row.body_en,
    priority: row.priority,
    isPinned: Boolean(row.is_pinned),
    authorId: row.author_user_id,
    authorName: row.author_name,
    authorNameEn: row.author_name_en,
    publishedAt: row.published_at,
    updatedAt: row.updated_at ?? null,
    lastRemindedAt: row.last_reminded_at ?? null,
    attachmentKey: row.attachment_key ?? null,
    attachmentName: row.attachment_name ?? null,
    attachmentMime: row.attachment_mime ?? null,
    ...extras,
  };
}
