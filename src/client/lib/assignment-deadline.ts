import type {
  ClassStudyGroup,
  RemindMissingSubmissionsResponse,
} from "../../shared/types";

export type DeadlinePresetKey = "tonight2130" | "tomorrow2000" | "weekend2000";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Formats a local Date instance as `YYYY-MM-DDTHH:mm` suitable for `<input type="datetime-local">`.
 */
export function formatLocalDateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Converts a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm` in user's local timezone)
 * into a standard ISO 8601 UTC string (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 * Falls back cleanly if a date-only string (`YYYY-MM-DD`) is passed.
 */
export function localDateTimeInputToIsoUtc(localValue: string): string {
  const trimmed = localValue.trim();
  if (!trimmed) {
    throw new Error("Deadline value is required");
  }
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T21:30`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid local datetime value: ${localValue}`);
  }
  return parsed.toISOString();
}

/**
 * Converts an ISO 8601 UTC timestamp into a local `YYYY-MM-DDTHH:mm` value
 * for `<input type="datetime-local">`.
 */
export function isoUtcToLocalDateTimeInput(isoValue: string | null | undefined): string {
  if (!isoValue || !isoValue.trim()) return "";
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) return "";
  return formatLocalDateTimeInput(parsed);
}

/**
 * Computes a default deadline `daysAhead` days from `now` at 21:30 local time.
 */
export function defaultDueDateTimeInput(daysAhead = 3, now = new Date()): string {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + daysAhead);
  d.setHours(21, 30, 0, 0);
  return formatLocalDateTimeInput(d);
}

/**
 * Computes quick deadline preset values in local `YYYY-MM-DDTHH:mm` format.
 */
export function getDeadlinePresetValue(preset: DeadlinePresetKey, now = new Date()): string {
  const d = new Date(now.getTime());
  if (preset === "tonight2130") {
    d.setHours(21, 30, 0, 0);
    return formatLocalDateTimeInput(d);
  }
  if (preset === "tomorrow2000") {
    d.setDate(d.getDate() + 1);
    d.setHours(20, 0, 0, 0);
    return formatLocalDateTimeInput(d);
  }
  // "weekend2000": upcoming Sunday at 20:00 local time (if today is Sunday after 20:00, next Sunday)
  const dayOfWeek = d.getDay(); // 0 = Sunday
  let daysUntilSunday = (7 - dayOfWeek) % 7;
  if (daysUntilSunday === 0 && d.getHours() >= 20) {
    daysUntilSunday = 7;
  }
  d.setDate(d.getDate() + daysUntilSunday);
  d.setHours(20, 0, 0, 0);
  return formatLocalDateTimeInput(d);
}

/**
 * Matches study group IDs whose tier equals the incoming lesson-plan layerFilter
 * (`foundation` | `standard` | `challenge`).
 */
export function matchStudyGroupsForLayer(
  groups: ClassStudyGroup[],
  layerFilter?: "all" | "foundation" | "standard" | "challenge",
): string[] {
  if (!layerFilter || layerFilter === "all") return [];
  return groups.filter((g) => g.tier === layerFilter).map((g) => g.id);
}

/**
 * Formats dual-channel manual reminder response into a localized teacher toast message.
 */
export function formatRemindMissingSummary(
  res: RemindMissingSubmissionsResponse,
  templates: {
    none: string;
    dualSuccess: string;
  },
): string {
  const students = res.remindedStudents ?? res.remindedCount ?? 0;
  const parents = res.remindedParents ?? res.notifiedParents ?? 0;
  const skipped = res.alreadyRemindedCount ?? 0;
  if (students === 0 && skipped === 0) {
    return templates.none;
  }
  return templates.dualSuccess
    .replace("{students}", String(students))
    .replace("{parents}", String(parents))
    .replace("{skipped}", String(skipped));
}
