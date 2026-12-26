import {
  detectBatchTimetableConflicts,
  type TimetableSlotLike,
} from "../../shared/timetable-engine";
import type {
  DayOfWeek,
  SchoolClassSummary,
  TimetableConflict,
  TimetableDateOverride,
  TimetableSlot,
} from "../../shared/types";

export interface NormalizedSchoolTimetableResponse {
  slots: TimetableSlot[];
  teachers: string[];
  rooms: string[];
}

/**
 * Safely normalizes GET /api/school/timetable responses so slots, teachers, and rooms
 * are always valid arrays even if a legacy response omits teachers or rooms.
 */
export function normalizeSchoolTimetableResponse(
  raw: Partial<{
    slots: unknown;
    teachers: unknown;
    rooms: unknown;
  }> | null | undefined,
): NormalizedSchoolTimetableResponse {
  const slots: TimetableSlot[] = Array.isArray(raw?.slots)
    ? (raw.slots as TimetableSlot[])
    : [];

  let teachers: string[];
  if (Array.isArray(raw?.teachers)) {
    const unique = new Set<string>();
    for (const item of raw.teachers) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed) unique.add(trimmed);
      }
    }
    teachers = Array.from(unique).sort();
  } else {
    const derived = new Set<string>();
    for (const slot of slots) {
      const label = (slot.teacherName || "").trim() || (slot.teacherUserId || "").trim();
      if (label) derived.add(label);
    }
    teachers = Array.from(derived).sort();
  }

  let rooms: string[];
  if (Array.isArray(raw?.rooms)) {
    const unique = new Set<string>();
    for (const item of raw.rooms) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed) unique.add(trimmed);
      }
    }
    rooms = Array.from(unique).sort();
  } else {
    const derived = new Set<string>();
    for (const slot of slots) {
      const room = (slot.room || "").trim();
      if (room) derived.add(room);
    }
    rooms = Array.from(derived).sort();
  }

  return { slots, teachers, rooms };
}

export interface AutoScheduleClassConfig {
  classId: string;
  className: string;
  subject: string;
  teacherUserId: string;
  teacherLabel: string;
  room: string;
  weeklyPeriods: number;
  enabled: boolean;
}

/**
 * Derives realistic initial auto-schedule configurations from existing classes and
 * school timetable slots without injecting hardcoded demo placeholders like "Math" or "Room-101".
 */
export function buildDefaultAutoScheduleConfigs(
  classes: readonly SchoolClassSummary[],
  existingSchoolSlots: readonly TimetableSlot[],
  periodsPerDay: number,
  pickLabel: (zh: string, en: string) => string = (zh, en) => zh || en,
): AutoScheduleClassConfig[] {
  const defaultWeekly = Math.min(5, Math.max(2, Math.floor(Math.max(4, Math.min(6, periodsPerDay)) / 2) + 1));

  return classes.map((cls) => {
    const classSlots = existingSchoolSlots.filter((s) => s.classId === cls.id);
    const firstSlot = classSlots[0];
    const teacherUserId = (cls.homeroomTeacherId || firstSlot?.teacherUserId || "").trim();
    const teacherLabel =
      (firstSlot?.teacherName || "").trim() || teacherUserId;
    const subject = (cls.subject || firstSlot?.subject || "").trim();
    const room = (firstSlot?.room || "").trim();

    return {
      classId: cls.id,
      className: pickLabel(cls.className, cls.classNameEn),
      subject,
      teacherUserId,
      teacherLabel,
      room,
      weeklyPeriods: defaultWeekly,
      enabled: true,
    };
  });
}

export interface BulkOverwriteClassDiff {
  classId: string;
  className: string;
  existingCount: number;
  incomingCount: number;
}

export interface BulkOverwritePreview {
  replaceClassIds: string[];
  affectedClasses: BulkOverwriteClassDiff[];
  totalExistingCount: number;
  totalIncomingCount: number;
  conflicts: TimetableConflict[];
}

/**
 * Summarizes the impact of a bulk timetable overwrite operation (auto-schedule save or CSV import)
 * including per-class existing vs. incoming lesson counts and 3D conflict checks.
 */
export function buildBulkOverwritePreview(
  existingSchoolSlots: readonly TimetableSlot[],
  incomingSlots: readonly TimetableSlotLike[],
  replaceClassIds: readonly string[],
  classes: readonly SchoolClassSummary[],
  pickLabel: (zh: string, en: string) => string = (zh, en) => zh || en,
): BulkOverwritePreview {
  const uniqueReplaceIds = Array.from(
    new Set(replaceClassIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  );
  const replaceSet = new Set(uniqueReplaceIds);

  const classMap = new Map<string, string>();
  for (const cls of classes) {
    classMap.set(cls.id, pickLabel(cls.className, cls.classNameEn));
  }
  for (const slot of existingSchoolSlots) {
    if (!classMap.has(slot.classId) && slot.className) {
      classMap.set(slot.classId, slot.className);
    }
  }
  for (const slot of incomingSlots) {
    if (!classMap.has(slot.classId) && slot.className) {
      classMap.set(slot.classId, slot.className);
    }
  }

  const affectedIdSet = new Set<string>(uniqueReplaceIds);
  for (const slot of incomingSlots) {
    if (slot.classId) affectedIdSet.add(slot.classId);
  }

  const affectedClasses: BulkOverwriteClassDiff[] = Array.from(affectedIdSet).map((classId) => {
    const existingCount = replaceSet.has(classId)
      ? existingSchoolSlots.filter((s) => s.classId === classId).length
      : 0;
    const incomingCount = incomingSlots.filter((s) => s.classId === classId).length;
    return {
      classId,
      className: classMap.get(classId) || classId,
      existingCount,
      incomingCount,
    };
  });

  const totalExistingCount = affectedClasses.reduce((sum, item) => sum + item.existingCount, 0);
  const totalIncomingCount = incomingSlots.length;

  const untouchedExisting: TimetableSlotLike[] = existingSchoolSlots
    .filter((s) => !replaceSet.has(s.classId))
    .map((s) => ({
      id: s.id,
      classId: s.classId,
      className: s.className,
      teacherUserId: s.teacherUserId,
      teacherName: s.teacherName,
      dayOfWeek: s.dayOfWeek,
      periodLabel: s.periodLabel,
      startTime: s.startTime,
      endTime: s.endTime,
      subject: s.subject,
      room: s.room,
      note: s.note,
    }));

  const conflicts = detectBatchTimetableConflicts(incomingSlots, untouchedExisting);

  return {
    replaceClassIds: uniqueReplaceIds,
    affectedClasses,
    totalExistingCount,
    totalIncomingCount,
    conflicts,
  };
}

const WEEKDAY_KEYS_SUN_FIRST: DayOfWeek[] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
];

function dateStringToDayOfWeek(dateStr: string): DayOfWeek {
  const parts = dateStr.split("-").map(Number);
  if (parts.length === 3 && !parts.some((n) => Number.isNaN(n))) {
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return WEEKDAY_KEYS_SUN_FIRST[d.getDay()] ?? "Mon";
  }
  return WEEKDAY_KEYS_SUN_FIRST[new Date().getDay()] ?? "Mon";
}

/**
 * 结合当日临时调代课记录解析教师考勤点名可用的有效课节列表：
 * - 自动过滤当日已停课（cancelled）的课节；
 * - 将代课/调课后的学科、时间、教室、任课教师与节次标签合并展示，同时保留原 baseSlot.id 以供后端校验落库。
 */
export function resolveAttendanceDaySlots(
  baseSlots: readonly TimetableSlot[],
  overrides: readonly TimetableDateOverride[] | undefined,
  recordDate: string,
): TimetableSlot[] {
  const targetDay = dateStringToDayOfWeek(recordDate);
  const dayBaseSlots = baseSlots.filter((s) => s.dayOfWeek === targetDay);
  const overrideByBaseId = new Map<string, TimetableDateOverride>();
  for (const ov of overrides ?? []) {
    if (ov.overrideDate === recordDate && ov.baseSlotId?.trim()) {
      overrideByBaseId.set(ov.baseSlotId.trim(), ov);
    }
  }

  const effective: TimetableSlot[] = [];
  for (const slot of dayBaseSlots) {
    const ov = overrideByBaseId.get(slot.id);
    if (ov?.overrideType === "cancelled") {
      continue;
    }
    if (ov) {
      effective.push({
        ...slot,
        subject: ov.subject || slot.subject,
        startTime: ov.startTime || slot.startTime,
        endTime: ov.endTime || slot.endTime,
        periodLabel: ov.periodLabel || slot.periodLabel,
        room: ov.room || slot.room,
        teacherUserId: ov.teacherUserId || slot.teacherUserId,
        teacherName: ov.teacherName || slot.teacherName,
        teacherNameEn: ov.teacherNameEn || slot.teacherNameEn,
      });
    } else {
      effective.push(slot);
    }
  }

  return effective.sort((a, b) => a.startTime.localeCompare(b.startTime));
}
