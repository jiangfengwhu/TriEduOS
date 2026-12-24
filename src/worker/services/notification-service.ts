import type {
  AuthUser,
  NotificationCategory,
  NotificationItem,
  NotificationListResponse,
  NotificationPreferences,
  NotificationSeverity,
  UpdateNotificationPreferencesRequest,
  UserRole,
} from "../../shared/types";
import { WorkbenchError } from "./teacher-workbench";

interface NotificationRow {
  id: string;
  school_id: string;
  user_id: string;
  role: UserRole;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  body: string;
  target_view: string;
  target_entity_id: string | null;
  child_student_id: string | null;
  is_read: number;
  read_at: string | null;
  created_at: string;
}

interface NotificationPreferenceRow {
  user_id: string;
  enable_grade_alerts: number;
  grade_threshold: number;
  enable_assignment_alerts: number;
  enable_announcement_alerts: number;
  enable_attendance_alerts: number;
  enable_message_alerts: number;
  enable_agent_alerts?: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  updated_at: string;
}

export interface CreateNotificationInput {
  schoolId: string;
  userId: string;
  role: UserRole;
  category: NotificationCategory;
  severity?: NotificationSeverity;
  title: string;
  body?: string;
  targetView?: string;
  targetEntityId?: string | null;
  childStudentId?: string | null;
  /** Optional score (0-100) for grade alerts so preference threshold can elevate severity */
  gradeScore?: number | null;
}

const VALID_CATEGORIES: readonly NotificationCategory[] = [
  "grade",
  "assignment",
  "announcement",
  "attendance",
  "message",
  "agent",
];

function isValidTimeHHMM(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function mapNotificationRow(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    schoolId: row.school_id,
    userId: row.user_id,
    role: row.role,
    category: row.category,
    severity: row.severity,
    title: row.title,
    body: row.body,
    targetView: row.target_view,
    targetEntityId: row.target_entity_id,
    childStudentId: row.child_student_id,
    isRead: Number(row.is_read) === 1,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

function defaultPreferences(userId: string): NotificationPreferences {
  return {
    userId,
    enableGradeAlerts: true,
    gradeThreshold: 75,
    enableAssignmentAlerts: true,
    enableAnnouncementAlerts: true,
    enableAttendanceAlerts: true,
    enableMessageAlerts: true,
    enableAgentAlerts: true,
    quietHoursStart: null,
    quietHoursEnd: null,
    updatedAt: new Date().toISOString(),
  };
}

function mapPreferenceRow(row: NotificationPreferenceRow): NotificationPreferences {
  return {
    userId: row.user_id,
    enableGradeAlerts: Number(row.enable_grade_alerts) === 1,
    gradeThreshold: Number(row.grade_threshold ?? 75),
    enableAssignmentAlerts: Number(row.enable_assignment_alerts) === 1,
    enableAnnouncementAlerts: Number(row.enable_announcement_alerts) === 1,
    enableAttendanceAlerts: Number(row.enable_attendance_alerts) === 1,
    enableMessageAlerts: Number(row.enable_message_alerts) === 1,
    enableAgentAlerts: row.enable_agent_alerts === undefined ? true : Number(row.enable_agent_alerts) === 1,
    quietHoursStart: row.quiet_hours_start,
    quietHoursEnd: row.quiet_hours_end,
    updatedAt: row.updated_at,
  };
}

export class NotificationService {
  private readonly db?: D1Database;

  constructor(db?: D1Database) {
    this.db = db;
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database is not configured");
    }
    return this.db;
  }

  async getPreferences(userId: string): Promise<NotificationPreferences> {
    if (!this.db) return defaultPreferences(userId);
    const row = await this.db
      .prepare("SELECT * FROM notification_preferences WHERE user_id = ? LIMIT 1")
      .bind(userId)
      .first<NotificationPreferenceRow>();
    return row ? mapPreferenceRow(row) : defaultPreferences(userId);
  }

  async updatePreferences(
    user: AuthUser,
    input: UpdateNotificationPreferencesRequest,
  ): Promise<NotificationPreferences> {
    const db = this.requireDb();
    const current = await this.getPreferences(user.id);

    const nextGradeThreshold =
      input.gradeThreshold !== undefined ? Math.round(Number(input.gradeThreshold)) : current.gradeThreshold;
    if (Number.isNaN(nextGradeThreshold) || nextGradeThreshold < 0 || nextGradeThreshold > 100) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "gradeThreshold must be an integer between 0 and 100",
      );
    }

    const quietStart =
      input.quietHoursStart !== undefined
        ? input.quietHoursStart?.trim() || null
        : current.quietHoursStart;
    const quietEnd =
      input.quietHoursEnd !== undefined
        ? input.quietHoursEnd?.trim() || null
        : current.quietHoursEnd;

    if (quietStart && !isValidTimeHHMM(quietStart)) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "quietHoursStart must be in HH:MM format");
    }
    if (quietEnd && !isValidTimeHHMM(quietEnd)) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "quietHoursEnd must be in HH:MM format");
    }

    const next: NotificationPreferences = {
      userId: user.id,
      enableGradeAlerts:
        input.enableGradeAlerts !== undefined
          ? Boolean(input.enableGradeAlerts)
          : current.enableGradeAlerts,
      gradeThreshold: nextGradeThreshold,
      enableAssignmentAlerts:
        input.enableAssignmentAlerts !== undefined
          ? Boolean(input.enableAssignmentAlerts)
          : current.enableAssignmentAlerts,
      enableAnnouncementAlerts:
        input.enableAnnouncementAlerts !== undefined
          ? Boolean(input.enableAnnouncementAlerts)
          : current.enableAnnouncementAlerts,
      enableAttendanceAlerts:
        input.enableAttendanceAlerts !== undefined
          ? Boolean(input.enableAttendanceAlerts)
          : current.enableAttendanceAlerts,
      enableMessageAlerts:
        input.enableMessageAlerts !== undefined
          ? Boolean(input.enableMessageAlerts)
          : current.enableMessageAlerts,
      enableAgentAlerts:
        input.enableAgentAlerts !== undefined
          ? Boolean(input.enableAgentAlerts)
          : current.enableAgentAlerts,
      quietHoursStart: quietStart,
      quietHoursEnd: quietEnd,
      updatedAt: new Date().toISOString(),
    };

    await db
      .prepare(
        `INSERT INTO notification_preferences (
           user_id, enable_grade_alerts, grade_threshold, enable_assignment_alerts,
           enable_announcement_alerts, enable_attendance_alerts, enable_message_alerts,
           enable_agent_alerts, quiet_hours_start, quiet_hours_end, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           enable_grade_alerts = excluded.enable_grade_alerts,
           grade_threshold = excluded.grade_threshold,
           enable_assignment_alerts = excluded.enable_assignment_alerts,
           enable_announcement_alerts = excluded.enable_announcement_alerts,
           enable_attendance_alerts = excluded.enable_attendance_alerts,
           enable_message_alerts = excluded.enable_message_alerts,
           enable_agent_alerts = excluded.enable_agent_alerts,
           quiet_hours_start = excluded.quiet_hours_start,
           quiet_hours_end = excluded.quiet_hours_end,
           updated_at = excluded.updated_at`,
      )
      .bind(
        next.userId,
        next.enableGradeAlerts ? 1 : 0,
        next.gradeThreshold,
        next.enableAssignmentAlerts ? 1 : 0,
        next.enableAnnouncementAlerts ? 1 : 0,
        next.enableAttendanceAlerts ? 1 : 0,
        next.enableMessageAlerts ? 1 : 0,
        next.enableAgentAlerts ? 1 : 0,
        next.quietHoursStart,
        next.quietHoursEnd,
        next.updatedAt,
      )
      .run();

    return next;
  }

  async listNotifications(
    user: AuthUser,
    options?: {
      unreadOnly?: boolean;
      category?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<NotificationListResponse> {
    if (!this.db) {
      return { notifications: [], unreadCount: 0, total: 0 };
    }

    const unreadOnly = Boolean(options?.unreadOnly);
    const category =
      options?.category && VALID_CATEGORIES.includes(options.category as NotificationCategory)
        ? (options.category as NotificationCategory)
        : undefined;
    const rawLimit = Number(options?.limit ?? 30);
    const limit = Math.min(30, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 30));
    const rawOffset = Number(options?.offset ?? 0);
    const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.floor(rawOffset) : 0);

    const conditions = ["user_id = ?"];
    const params: unknown[] = [user.id];
    if (unreadOnly) {
      conditions.push("is_read = 0");
    }
    if (category) {
      conditions.push("category = ?");
      params.push(category);
    }

    const whereSql = conditions.join(" AND ");

    const unreadRow = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0")
      .bind(user.id)
      .first<{ cnt: number }>();

    const totalRow = await this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE ${whereSql}`)
      .bind(...params)
      .first<{ cnt: number }>();

    const rows = await this.db
      .prepare(
        `SELECT * FROM notifications
         WHERE ${whereSql}
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, limit, offset)
      .all<NotificationRow>();

    return {
      notifications: (rows.results ?? []).map(mapNotificationRow),
      unreadCount: Number(unreadRow?.cnt ?? 0),
      total: Number(totalRow?.cnt ?? 0),
    };
  }

  async markRead(user: AuthUser, notificationId: string): Promise<NotificationItem> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT * FROM notifications WHERE id = ? LIMIT 1")
      .bind(notificationId)
      .first<NotificationRow>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Notification not found");
    }
    if (existing.user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You cannot modify another user's notification");
    }

    const nowIso = existing.read_at || new Date().toISOString();
    if (Number(existing.is_read) === 0) {
      await db
        .prepare("UPDATE notifications SET is_read = 1, read_at = ? WHERE id = ? AND user_id = ?")
        .bind(nowIso, notificationId, user.id)
        .run();
    }

    return mapNotificationRow({
      ...existing,
      is_read: 1,
      read_at: nowIso,
    });
  }

  async markAllRead(user: AuthUser): Promise<{ markedCount: number }> {
    const db = this.requireDb();
    const nowIso = new Date().toISOString();
    const res = await db
      .prepare("UPDATE notifications SET is_read = 1, read_at = ? WHERE user_id = ? AND is_read = 0")
      .bind(nowIso, user.id)
      .run();
    return { markedCount: Number(res.meta?.changes ?? 0) };
  }

  async createNotificationsForUsers(inputs: CreateNotificationInput[]): Promise<number> {
    if (!this.db || inputs.length === 0) return 0;

    // Fetch preferences for all distinct recipient user IDs
    const uniqueUserIds = Array.from(new Set(inputs.map((i) => i.userId)));
    const placeholders = uniqueUserIds.map(() => "?").join(", ");
    const prefRows = await this.db
      .prepare(`SELECT * FROM notification_preferences WHERE user_id IN (${placeholders})`)
      .bind(...uniqueUserIds)
      .all<NotificationPreferenceRow>();

    const prefMap = new Map<string, NotificationPreferences>();
    for (const row of prefRows.results ?? []) {
      prefMap.set(row.user_id, mapPreferenceRow(row));
    }

    let inserted = 0;
    const nowIso = new Date().toISOString();

    for (const item of inputs) {
      const prefs = prefMap.get(item.userId) ?? defaultPreferences(item.userId);
      if (!isCategoryEnabled(prefs, item.category)) {
        continue;
      }

      let severity: NotificationSeverity = item.severity ?? "info";
      if (
        item.category === "grade" &&
        typeof item.gradeScore === "number" &&
        Number.isFinite(item.gradeScore) &&
        item.gradeScore < prefs.gradeThreshold
      ) {
        severity = "warning";
      }

      const id = `ntf_${crypto.randomUUID().slice(0, 12)}`;
      await this.db
        .prepare(
          `INSERT INTO notifications (
             id, school_id, user_id, role, category, severity, title, body,
             target_view, target_entity_id, child_student_id, is_read, read_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .bind(
          id,
          item.schoolId,
          item.userId,
          item.role,
          item.category,
          severity,
          item.title.slice(0, 200),
          (item.body ?? "").slice(0, 600),
          item.targetView ?? "overview",
          item.targetEntityId ?? null,
          item.childStudentId ?? null,
          nowIso,
        )
        .run();
      inserted++;
    }

    return inserted;
  }

  /**
   * Non-blocking helper for core write paths (grading, announcements, attendance, messaging, leave requests).
   * Never throws back to the caller.
   */
  async dispatchSafely(inputs: CreateNotificationInput[]): Promise<void> {
    if (!this.db || inputs.length === 0) return;
    try {
      await this.createNotificationsForUsers(inputs);
    } catch (err) {
      console.error("[NotificationService] Non-blocking dispatch failed:", err);
    }
  }
}

function isCategoryEnabled(prefs: NotificationPreferences, category: NotificationCategory): boolean {
  switch (category) {
    case "grade":
      return prefs.enableGradeAlerts;
    case "assignment":
      return prefs.enableAssignmentAlerts;
    case "announcement":
      return prefs.enableAnnouncementAlerts;
    case "attendance":
      return prefs.enableAttendanceAlerts;
    case "message":
      return prefs.enableMessageAlerts;
    case "agent":
      return prefs.enableAgentAlerts;
  }
}
