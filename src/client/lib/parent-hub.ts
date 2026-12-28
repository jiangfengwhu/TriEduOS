import type {
  AgentFocusedEntity,
  AttendanceItem,
  DayOfWeek,
  LinkedChildSummary,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
  ParentTimelineEvent,
  StudentTimetableSlot,
  TimetableDateOverride,
  TimetableOverrideType,
} from "../../shared/types";
import { formatLocalDateTime } from "./datetime";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
  WORKSPACE_TAB_IDS_BY_ROLE,
  type TabReachabilityFeatureFlags,
} from "./notification-router";

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const VALID_PARENT_TABS = new Set<string>(WORKSPACE_TAB_IDS_BY_ROLE.parent);

/**
 * Validates parent notification targetView against the supported parent tab whitelist and
 * active feature flags, normalizing legacy aliases (e.g. "weekly-reports"/"reports" -> "weekly-report",
 * "attendance"/"schedule"/"notices" -> "timetable", "communication" -> "messages")
 * and falling back to "overview" on unknown or disabled values so parent navigation never
 * lands on a blank screen.
 */
export function resolveParentNotificationTab(
  targetView: string | null | undefined,
  options?: {
    featureFlags?: TabReachabilityFeatureFlags | null;
    userId?: string | null;
  },
): string {
  const canonical = normalizeTabAliasForRole("parent", targetView);
  if (!canonical) return "overview";
  if (isTabReachableForRole("parent", canonical, options)) return canonical;
  return "overview";
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes a backend 0–100 percentage value by rounding and clamping into [0, 100].
 * Returns the clamped fallback (default `null`) when the input is missing or non-finite.
 */
export function normalizePercentage0To100(
  value: number | null | undefined,
  fallback: number | null = null,
): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(100, Math.max(0, Math.round(value)));
  }
  if (typeof fallback === "number" && Number.isFinite(fallback)) {
    return Math.min(100, Math.max(0, Math.round(fallback)));
  }
  return null;
}

/**
 * Normalizes a percentage rate that may arrive either as a fractional ratio in (0, 1)
 * or as a 0–100 percentage, rounding and clamping the result into [0, 100].
 * For backend fields known to use the 0–100 scale, prefer `normalizePercentage0To100`
 * to avoid ambiguity around `1`.
 */
export function normalizePercentRate(
  value: number | null | undefined,
  fallback: number | null = null,
): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const scaled = value > 0 && value < 1 ? value * 100 : value;
    return Math.min(100, Math.max(0, Math.round(scaled)));
  }
  if (typeof fallback === "number" && Number.isFinite(fallback)) {
    const scaled = fallback > 0 && fallback < 1 ? fallback * 100 : fallback;
    return Math.min(100, Math.max(0, Math.round(scaled)));
  }
  return null;
}

export function normalizeDateKey(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!DATE_KEY_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function getLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getDayOfWeekKey(date: Date): DayOfWeek {
  const jsDay = date.getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? "Sun" : ORDERED_DAYS[jsDay - 1];
}

export function getDayOfWeekFromDateKey(dateKey: string, fallbackNow: Date = new Date()): DayOfWeek {
  const normalized = normalizeDateKey(dateKey);
  if (!normalized) return getDayOfWeekKey(fallbackNow);
  const [yStr, mStr, dStr] = normalized.split("-");
  const parsed = new Date(Number(yStr), Number(mStr) - 1, Number(dStr), 12, 0, 0);
  if (Number.isNaN(parsed.getTime())) return getDayOfWeekKey(fallbackNow);
  return getDayOfWeekKey(parsed);
}

/**
 * Resolves the canonical "today" YYYY-MM-DD key shared by Today Companion Summary and
 * the Parent Overview Timeline. Prefers the server-normalized `todayDateKey` when present,
 * smoothly falling back to the client's local calendar date for older payloads.
 */
export function resolveParentTodayDateKey(
  serverTodayDateKey?: string | null,
  now: Date = new Date(),
): string {
  return normalizeDateKey(serverTodayDateKey) ?? getLocalDateKey(now);
}

/**
 * Resolves the canonical YYYY-MM-DD date key for a timeline event.
 * Prefers the explicit `recordDate` (attached to attendance events by the backend) so that
 * cross-timezone timestamp offsets never disagree with attendance record dates, falling back
 * to the local date of `timestamp`.
 */
export function resolveTimelineEventDateKey(
  ev: Pick<ParentTimelineEvent, "type" | "recordDate" | "timestamp">,
): string | null {
  const explicitDate = normalizeDateKey(ev.recordDate);
  if (explicitDate) return explicitDate;
  const parsed = new Date(ev.timestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return getLocalDateKey(parsed);
}

export function isAttendanceRecordForDate(
  record: Pick<AttendanceItem, "recordDate">,
  targetDateKey: string,
): boolean {
  const normalizedTarget = normalizeDateKey(targetDateKey);
  if (!normalizedTarget) return false;
  return normalizeDateKey(record.recordDate) === normalizedTarget;
}

export function isTimelineEventToday(
  ev: Pick<ParentTimelineEvent, "type" | "recordDate" | "timestamp">,
  todayDateKey: string,
): boolean {
  const normalizedToday = normalizeDateKey(todayDateKey);
  if (!normalizedToday) return false;
  return resolveTimelineEventDateKey(ev) === normalizedToday;
}

export interface GroupedParentTimeline {
  today: ParentTimelineEvent[];
  thisWeek: ParentTimelineEvent[];
  earlier: ParentTimelineEvent[];
}

/**
 * Groups parent timeline events into today / thisWeek / earlier using the same canonical
 * `todayDateKey` and event date resolution logic as `buildTodayCompanionSummary`.
 */
export function groupParentTimelineEvents(
  events: readonly ParentTimelineEvent[],
  todayDateKey: string,
  now: Date = new Date(),
): GroupedParentTimeline {
  const resolvedToday = resolveParentTodayDateKey(todayDateKey, now);
  const weekAgoMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;

  const today: ParentTimelineEvent[] = [];
  const thisWeek: ParentTimelineEvent[] = [];
  const earlier: ParentTimelineEvent[] = [];

  for (const ev of events) {
    const evDateKey = resolveTimelineEventDateKey(ev);
    if (evDateKey && evDateKey === resolvedToday) {
      today.push(ev);
      continue;
    }
    const parsed = new Date(ev.timestamp);
    if (Number.isNaN(parsed.getTime())) {
      earlier.push(ev);
      continue;
    }
    if (parsed.getTime() >= weekAgoMs) {
      thisWeek.push(ev);
    } else {
      earlier.push(ev);
    }
  }

  return { today, thisWeek, earlier };
}

/**
 * Formats a UTC Date's calendar date as YYYY-MM-DD without local timezone drift.
 */
function getUtcDateKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Returns YYYY-MM-DD date keys for Mon..Sun of the week containing `reference`.
 * Accepts either a canonical `YYYY-MM-DD` date key (evaluated via pure UTC calendar
 * arithmetic so results are identical across UTC-8 / UTC+0 / UTC+8 and DST transitions)
 * or a `Date` instance (evaluated in local calendar time for backward compatibility).
 */
export function getWeekDateKeys(reference: Date | string = new Date()): Record<DayOfWeek, string> {
  if (typeof reference === "string") {
    const normalized = normalizeDateKey(reference);
    if (normalized) {
      const [yStr, mStr, dStr] = normalized.split("-");
      const year = Number(yStr);
      const monthIndex = Number(mStr) - 1;
      const day = Number(dStr);
      const anchor = new Date(Date.UTC(year, monthIndex, day));
      const utcDay = anchor.getUTCDay(); // 0=Sun, 1=Mon...
      const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
      const result = {} as Record<DayOfWeek, string>;
      for (let i = 0; i < ORDERED_DAYS.length; i++) {
        const d = new Date(Date.UTC(year, monthIndex, day + diffToMonday + i));
        result[ORDERED_DAYS[i]] = getUtcDateKey(d);
      }
      return result;
    }
    reference = new Date();
  }

  const jsDay = reference.getDay(); // 0=Sun, 1=Mon...
  const diffToMonday = jsDay === 0 ? -6 : 1 - jsDay;
  const monday = new Date(
    reference.getFullYear(),
    reference.getMonth(),
    reference.getDate() + diffToMonday,
  );
  const result = {} as Record<DayOfWeek, string>;
  for (let i = 0; i < ORDERED_DAYS.length; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    result[ORDERED_DAYS[i]] = getLocalDateKey(d);
  }
  return result;
}

/**
 * Returns `hub` only when its `child.studentId` strictly matches `activeStudentId`,
 * preventing cross-child data leakage during child switches or stale renders.
 */
export function scopeParentHubForChild(
  hub: ParentChildHubResponse | null | undefined,
  activeStudentId: string | null | undefined,
): ParentChildHubResponse | null {
  const targetId = activeStudentId?.trim() ?? "";
  if (!hub || !targetId) return null;
  return hub.child?.studentId === targetId ? hub : null;
}

export interface ChildAsyncRequestGuard {
  /** Activates a student and returns a monotonically increasing sequence token. */
  begin(studentId: string): { seq: number; studentId: string; isCurrent: () => boolean };
  /** Cancels all in-flight requests (e.g. on unmount or unlinked state). */
  invalidate(nextStudentId?: string): number;
  getActiveStudentId(): string;
  getCurrentSeq(): number;
}

/**
 * Monotonic request-sequence + active-student guard used to discard out-of-order
 * async responses when parents switch quickly between multiple children on slow networks.
 */
export function createChildAsyncRequestGuard(initialStudentId = ""): ChildAsyncRequestGuard {
  let currentSeq = 0;
  let activeStudentId = initialStudentId;

  return {
    begin(studentId: string) {
      currentSeq += 1;
      activeStudentId = studentId;
      const seq = currentSeq;
      return {
        seq,
        studentId,
        isCurrent: () => seq === currentSeq && studentId === activeStudentId,
      };
    },
    invalidate(nextStudentId = "") {
      currentSeq += 1;
      activeStudentId = nextStudentId;
      return currentSeq;
    },
    getActiveStudentId: () => activeStudentId,
    getCurrentSeq: () => currentSeq,
  };
}

export interface EffectiveTimetableSlot extends StudentTimetableSlot {
  overrideId?: string;
  overrideType?: TimetableOverrideType;
  overrideReason?: string;
  overrideTeacherName?: string;
  overrideTeacherNameEn?: string;
  overrideDate?: string;
  isCancelled?: boolean;
}

/**
 * Overlays single-date timetable overrides (substitute / reschedule / cancelled) for a specific
 * YYYY-MM-DD date onto that day's static base slots. Matches overrides by baseSlotId first;
 * unmatched overrides are appended as extra slots for that date.
 */
export function mergeTimetableSlotsWithOverrides(
  baseSlots: readonly StudentTimetableSlot[],
  overrides: readonly TimetableDateOverride[] | undefined,
  dateKey: string,
): EffectiveTimetableSlot[] {
  const dayOverrides = (overrides ?? []).filter((ov) => ov.overrideDate === dateKey);
  if (dayOverrides.length === 0) {
    return baseSlots.slice().sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  const mergedById = new Map<string, EffectiveTimetableSlot>();
  for (const slot of baseSlots) {
    mergedById.set(slot.id, { ...slot });
  }

  const extras: EffectiveTimetableSlot[] = [];
  for (const ov of dayOverrides) {
    const baseId = ov.baseSlotId?.trim() || "";
    const existing = baseId ? mergedById.get(baseId) : undefined;
    if (existing) {
      mergedById.set(baseId, {
        ...existing,
        teacherUserId: ov.teacherUserId || existing.teacherUserId,
        teacherName: ov.teacherName || existing.teacherName,
        periodLabel: ov.periodLabel || existing.periodLabel,
        startTime: ov.startTime || existing.startTime,
        endTime: ov.endTime || existing.endTime,
        subject: ov.subject || existing.subject,
        room: ov.room || existing.room,
        overrideId: ov.id,
        overrideType: ov.overrideType,
        overrideReason: ov.reason || undefined,
        overrideTeacherName: ov.teacherName || undefined,
        overrideTeacherNameEn: ov.teacherNameEn || undefined,
        overrideDate: ov.overrideDate,
        isCancelled: ov.overrideType === "cancelled",
      });
    } else if (!mergedById.has(`override-${ov.id}`)) {
      extras.push({
        id: `override-${ov.id}`,
        classId: ov.classId,
        className: ov.className || "",
        classNameEn: ov.classNameEn || "",
        teacherUserId: ov.teacherUserId,
        teacherName: ov.teacherName || "",
        dayOfWeek: baseSlots[0]?.dayOfWeek ?? getDayOfWeekKey(new Date(`${dateKey}T12:00:00`)),
        periodLabel: ov.periodLabel,
        startTime: ov.startTime,
        endTime: ov.endTime,
        subject: ov.subject,
        room: ov.room,
        note: "",
        createdAt: ov.createdAt,
        updatedAt: ov.updatedAt,
        overrideId: ov.id,
        overrideType: ov.overrideType,
        overrideReason: ov.reason || undefined,
        overrideTeacherName: ov.teacherName || undefined,
        overrideTeacherNameEn: ov.teacherNameEn || undefined,
        overrideDate: ov.overrideDate,
        isCancelled: ov.overrideType === "cancelled",
      });
    }
  }

  return [...mergedById.values(), ...extras].sort((a, b) =>
    a.startTime.localeCompare(b.startTime),
  );
}

export interface TodayCompanionSummary {
  todayDay: DayOfWeek;
  todayDateKey: string;
  todaySlots: EffectiveTimetableSlot[];
  schoolEndTime: string | null;
  todayAttendance: AttendanceItem | null;
  todayAttendanceRecords: AttendanceItem[];
  todayAttendanceAnomalies: AttendanceItem[];
  dueTodayCount: number;
  overdueCount: number;
  returnedCount: number;
  pendingCount: number;
}

const ATTENDANCE_SEVERITY_RANK: Record<AttendanceItem["status"], number> = {
  absent: 4,
  late: 3,
  excused: 2,
  present: 1,
};

/**
 * Aggregates today's timetable preview (with single-date overrides applied), school end time
 * (excluding cancelled periods), today's attendance status (prioritizing absent > late > excused > present),
 * and urgent homework counts.
 */
export function buildTodayCompanionSummary(
  hub: Pick<
    ParentChildHubResponse,
    "timetable" | "timetableOverrides" | "attendanceRecords" | "assignments" | "todayDateKey"
  >,
  now: Date = new Date(),
): TodayCompanionSummary {
  const todayDateKey = resolveParentTodayDateKey(hub.todayDateKey, now);
  const todayDay = getDayOfWeekFromDateKey(todayDateKey, now);
  const nowMs = now.getTime();

  const baseTodaySlots = (hub.timetable ?? []).filter((s) => s.dayOfWeek === todayDay);
  const todaySlots = mergeTimetableSlotsWithOverrides(
    baseTodaySlots,
    hub.timetableOverrides,
    todayDateKey,
  );

  const activeSlots = todaySlots.filter((s) => !s.isCancelled && Boolean(s.endTime));
  const schoolEndTime =
    activeSlots.length > 0
      ? activeSlots.reduce((latest, slot) =>
          slot.endTime.localeCompare(latest) > 0 ? slot.endTime : latest,
        activeSlots[0].endTime)
      : null;

  const todayAttendanceRecords = (hub.attendanceRecords ?? []).filter((r) =>
    isAttendanceRecordForDate(r, todayDateKey),
  );
  let todayAttendance: AttendanceItem | null = null;
  for (const rec of todayAttendanceRecords) {
    if (
      !todayAttendance ||
      ATTENDANCE_SEVERITY_RANK[rec.status] > ATTENDANCE_SEVERITY_RANK[todayAttendance.status]
    ) {
      todayAttendance = rec;
    }
  }
  const todayAttendanceAnomalies = todayAttendanceRecords
    .filter((r) => r.status === "absent" || r.status === "late")
    .sort((a, b) => ATTENDANCE_SEVERITY_RANK[b.status] - ATTENDANCE_SEVERITY_RANK[a.status]);

  let dueTodayCount = 0;
  let overdueCount = 0;
  let returnedCount = 0;
  let pendingCount = 0;

  for (const asg of hub.assignments ?? []) {
    if (asg.submissionStatus === "returned") {
      returnedCount++;
      continue;
    }
    if (asg.submissionStatus === "pending") {
      pendingCount++;
      const dueMs = Date.parse(asg.dueAt);
      if (!Number.isNaN(dueMs)) {
        if (dueMs < nowMs) {
          overdueCount++;
        } else {
          const dueKey = getLocalDateKey(new Date(dueMs));
          if (dueKey === todayDateKey) {
            dueTodayCount++;
          }
        }
      }
    }
  }

  return {
    todayDay,
    todayDateKey,
    todaySlots,
    schoolEndTime,
    todayAttendance,
    todayAttendanceRecords,
    todayAttendanceAnomalies,
    dueTodayCount,
    overdueCount,
    returnedCount,
    pendingCount,
  };
}

export interface AssignmentSubjectOption {
  key: string;
  labelZh: string;
  labelEn: string;
  count: number;
}

export interface GroupedAssignmentsResult {
  subjects: AssignmentSubjectOption[];
  pendingAndOverdue: ParentChildAssignmentItem[];
  returned: ParentChildAssignmentItem[];
  completed: ParentChildAssignmentItem[];
}

export function isAssignmentOverdue(
  asg: Pick<ParentChildAssignmentItem, "submissionStatus" | "dueAt">,
  nowMs: number = Date.now(),
): boolean {
  if (asg.submissionStatus !== "pending") return false;
  const dueMs = Date.parse(asg.dueAt);
  return !Number.isNaN(dueMs) && dueMs < nowMs;
}

/**
 * Extracts subject filter options and partitions assignments into three prioritized groups:
 * 1) pendingAndOverdue (overdue first, then earliest due date)
 * 2) returned (needs revision)
 * 3) completed (submitted / graded / late)
 */
export function groupAndFilterAssignments(
  assignments: readonly ParentChildAssignmentItem[],
  selectedSubject: string = "all",
  nowMs: number = Date.now(),
): GroupedAssignmentsResult {
  const subjectMap = new Map<string, AssignmentSubjectOption>();
  for (const asg of assignments) {
    const key = asg.courseNameZh || asg.courseNameEn || asg.className;
    const existing = subjectMap.get(key);
    if (existing) {
      existing.count++;
    } else {
      subjectMap.set(key, {
        key,
        labelZh: asg.courseNameZh || asg.className,
        labelEn: asg.courseNameEn || asg.classNameEn || asg.courseNameZh,
        count: 1,
      });
    }
  }

  const filtered =
    selectedSubject === "all"
      ? assignments
      : assignments.filter(
          (asg) => (asg.courseNameZh || asg.courseNameEn || asg.className) === selectedSubject,
        );

  const pendingAndOverdue: ParentChildAssignmentItem[] = [];
  const returned: ParentChildAssignmentItem[] = [];
  const completed: ParentChildAssignmentItem[] = [];

  for (const asg of filtered) {
    if (asg.submissionStatus === "pending") {
      pendingAndOverdue.push(asg);
    } else if (asg.submissionStatus === "returned") {
      returned.push(asg);
    } else {
      completed.push(asg);
    }
  }

  // Sort pending: overdue first, then soonest due date
  pendingAndOverdue.sort((a, b) => {
    const aOver = isAssignmentOverdue(a, nowMs) ? 0 : 1;
    const bOver = isAssignmentOverdue(b, nowMs) ? 0 : 1;
    if (aOver !== bOver) return aOver - bOver;
    return Date.parse(a.dueAt) - Date.parse(b.dueAt);
  });

  // Sort returned & completed by most recent due date first
  returned.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));
  completed.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));

  return {
    subjects: Array.from(subjectMap.values()),
    pendingAndOverdue,
    returned,
    completed,
  };
}

/**
 * Builds a pre-filled AI home-tutoring prompt and focused entity for a single assignment card.
 */
export function buildHomeworkTutoringContext(
  asg: ParentChildAssignmentItem,
  childName: string,
  locale: "zh-CN" | "en",
  timeZone?: string,
): { prompt: string; entity: AgentFocusedEntity } {
  const title = locale === "en" ? asg.titleEn || asg.titleZh : asg.titleZh || asg.titleEn;
  const subject =
    locale === "en" ? asg.courseNameEn || asg.courseNameZh : asg.courseNameZh || asg.courseNameEn;
  const dueDate = asg.dueAt ? formatLocalDateTime(asg.dueAt, locale, timeZone) : "";
  const feedbackText = asg.feedback?.trim() || "";
  const childLabel = childName || (locale === "en" ? "my child" : "孩子");

  const prompt =
    locale === "en"
      ? `Please advise me on how to gently guide ${childLabel} at home for the ${subject} assignment "${title}" (due ${dueDate}, status: ${asg.submissionStatus}${feedbackText ? `, teacher feedback: "${feedbackText}"` : ""}). Give me 3 step-by-step home coaching tips without doing the work for them.`
      : `请给我一些温和、可落地的家庭伴学建议：如何引导${childLabel}在家完成${subject}作业《${title}》（截止日期 ${dueDate}，当前状态：${asg.submissionStatus === "returned" ? "待订正" : asg.submissionStatus === "pending" ? "待提交" : "已完成"}${feedbackText ? `，老师评语：「${feedbackText}」` : ""}）？请给出分步辅导方法和鼓励话术。`;

  return {
    prompt,
    entity: {
      type: "assignment",
      id: asg.id,
      label: title,
      sublabel: subject,
    },
  };
}

export type ParentDynamicPromptTab =
  | "overview"
  | "weekly-report"
  | "timetable"
  | "messages"
  | "textbooks";

export interface BuildParentDynamicQuickPromptsInput {
  activeChild: Pick<
    LinkedChildSummary,
    "studentId" | "displayName" | "className" | "relationship"
  > | null;
  tab: ParentDynamicPromptTab;
  hub?: ParentChildHubResponse | null;
  unreadNoticesCount?: number;
  now?: Date;
}

/**
 * Generates 3 warm, low-anxiety Simplified Chinese quick prompts tailored to the active child,
 * current parent workspace tab, and live learning signals (overdue/returned homework,
 * today's attendance anomalies, unread announcements, recent praise, and unmastered mistakes).
 */
export function buildParentDynamicQuickPrompts({
  activeChild,
  tab,
  hub,
  unreadNoticesCount,
  now = new Date(),
}: BuildParentDynamicQuickPromptsInput): string[] {
  if (!activeChild) {
    return [
      "帮我统筹几位孩子今晚的作业顺序，怎样轮流陪伴更轻松？",
      "如何给不同年级的孩子建立不焦虑的晚间学习节奏？",
      "帮我整理近期需要关注的家校通知与沟通重点",
    ];
  }

  const name = activeChild.displayName?.trim() || "孩子";
  const scopedHub = scopeParentHubForChild(hub, activeChild.studentId);
  const todaySummary = scopedHub ? buildTodayCompanionSummary(scopedHub, now) : null;
  const grouped = scopedHub
    ? groupAndFilterAssignments(scopedHub.assignments ?? [], "all", now.getTime())
    : null;

  const derivedUnreadNotices =
    typeof unreadNoticesCount === "number"
      ? unreadNoticesCount
      : (scopedHub?.announcements ?? []).filter((ann) => !ann.acknowledgedByMe).length;
  const recentPraiseCount =
    scopedHub?.classroomHighlights?.weeklyPraiseCount ??
    scopedHub?.classroomHighlights?.items?.length ??
    0;
  const unmasteredMistakes = scopedHub?.mistakesSummary?.unmastered ?? 0;

  const urgentAssignment =
    grouped?.pendingAndOverdue.find((asg) => isAssignmentOverdue(asg, now.getTime())) ??
    grouped?.returned[0] ??
    grouped?.pendingAndOverdue[0] ??
    null;

  if (tab === "weekly-report") {
    return [
      `帮我解读${name}本周成长周报里的亮点和进步，怎么在晚饭后自然肯定孩子？`,
      unmasteredMistakes > 0
        ? `${name}目前还有 ${unmasteredMistakes} 道待巩固错题，帮我安排周末 15 分钟轻松复盘计划`
        : `结合${name}本周学习节奏，给我 3 条温和且不制造焦虑的下周陪伴微建议`,
      `帮我把${name}本周的薄弱项转化成 3 句孩子愿意听的鼓励式开场白`,
    ];
  }

  if (tab === "timetable") {
    const hasAttendanceAnomaly = (todaySummary?.todayAttendanceAnomalies.length ?? 0) > 0;
    return [
      hasAttendanceAnomaly
        ? `${name}今日有考勤异常记录，帮我起草一段温和了解情况并与老师沟通的说明`
        : todaySummary?.schoolEndTime
          ? `${name}今天预计 ${todaySummary.schoolEndTime} 放学，帮我安排放学后的休息与作业节奏`
          : `帮我结合${name}本周课表节奏，规划轻松高效的晚间预习与复习时间`,
      `帮我起草一份礼貌简洁的请假说明，方便在课表页为${name}提交请假申请`,
      derivedUnreadNotices > 0
        ? `${name}班级有 ${derivedUnreadNotices} 条待回执通知，帮我梳理需要准备的事项清单`
        : `如果本周出现临时调课或代课，怎么帮${name}提前做好学习物品与心态准备？`,
    ];
  }

  if (tab === "messages") {
    return [
      urgentAssignment
        ? `我想向老师温和请教${name}的《${urgentAssignment.titleZh || urgentAssignment.titleEn}》作业辅导重点，帮我起草一段简短留言`
        : `帮我给${name}的班主任写一段礼貌简短的家校沟通留言，了解近期课堂专注度`,
      `如果${name}在家写作业容易分心，怎样和任课老师同步情况并一起配合引导？`,
      recentPraiseCount > 0
        ? `${name}本周收获了 ${recentPraiseCount} 次老师表扬，帮我写一段真诚感谢老师的回复`
        : `帮我整理 3 个适合本周末与${name}班主任沟通的温和话题`,
    ];
  }

  if (tab === "textbooks") {
    return [
      `怎么陪${name}用 10 分钟预习下一课教材内容，既轻松又有参与感？`,
      `帮我设计 3 个结合教材重点的亲子小提问，启发${name}自己讲出思路`,
      `孩子读教材觉得枯燥时，有哪些低焦虑的互动伴读小方法？`,
    ];
  }

  // Default: "overview"
  const prompts: string[] = [];

  if (urgentAssignment) {
    const asgTitle = urgentAssignment.titleZh || urgentAssignment.titleEn || "待办作业";
    prompts.push(`帮我规划今晚 15 分钟辅导${name}完成《${asgTitle}》的温和步骤`);
  } else {
    prompts.push(`帮我总结${name}今天的学习重点，规划今晚 15 分钟轻松陪伴安排`);
  }

  if ((todaySummary?.todayAttendanceAnomalies.length ?? 0) > 0) {
    prompts.push(`${name}今日有考勤异常记录，帮我起草一段温和沟通了解情况的话术`);
  } else if (derivedUnreadNotices > 0) {
    prompts.push(`${name}班级有 ${derivedUnreadNotices} 条未读通知，帮我梳理待办要点与回执提醒`);
  } else {
    prompts.push(`怎么用鼓励式提问和${name}聊聊今天的课堂收获？`);
  }

  if (recentPraiseCount > 0) {
    prompts.push(`${name}本周收获了 ${recentPraiseCount} 次老师表扬，帮我写一句具体的肯定便签`);
  } else if (unmasteredMistakes > 0) {
    prompts.push(`${name}有 ${unmasteredMistakes} 道错题待巩固，帮我制定不焦虑的分步复盘建议`);
  } else {
    prompts.push(`结合${name}近期伴学状态，给我 3 条温和培养自主学习习惯的微建议`);
  }

  return prompts.slice(0, 3);
}
