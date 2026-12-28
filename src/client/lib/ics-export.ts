import type { DayOfWeek } from "@shared/types";

export interface CalendarAssignmentEventInput {
  id: string;
  titleZh: string;
  titleEn?: string;
  subject?: string;
  className?: string;
  dueAt: string;
  statusLabel?: string;
  description?: string;
}

export interface CalendarTimetableSlotInput {
  id: string;
  dayOfWeek: DayOfWeek | string;
  periodLabel?: string;
  startTime: string; // HH:MM
  endTime: string;   // HH:MM
  subject: string;
  room?: string;
  teacherName?: string;
  className?: string;
  note?: string;
}

const ICS_BYDAY_MAP: Record<string, string> = {
  Mon: "MO",
  Tue: "TU",
  Wed: "WE",
  Thu: "TH",
  Fri: "FR",
  Sat: "SA",
  Sun: "SU",
};

const JS_WEEKDAY_OFFSET: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 0,
};

/**
 * Escapes text values per RFC 5545 Section 3.3.11 (TEXT).
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n/g, "\\n")
    .replace(/\r/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/**
 * Folds an iCalendar content line at 75 UTF-8 octets per RFC 5545 Section 3.1.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) {
    return line;
  }
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = " " + ch;
      currentBytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join("\r\n");
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function formatLocalDateTime(date: Date, hhmm: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const [hStr = "08", mStr = "00"] = hhmm.trim().split(":");
  const h = Math.max(0, Math.min(23, Number.parseInt(hStr, 10) || 8));
  const m = Math.max(0, Math.min(59, Number.parseInt(mStr, 10) || 0));
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `T${pad(h)}${pad(m)}00`
  );
}

function nextOccurrenceDateForWeekday(dayOfWeek: string, baseDate: Date): Date {
  const targetDay = JS_WEEKDAY_OFFSET[dayOfWeek] ?? 1;
  const result = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  const diff = (targetDay - result.getDay() + 7) % 7;
  result.setDate(result.getDate() + diff);
  return result;
}

/**
 * Generates an RFC 5545 compliant .ics calendar string for filtered assignment deadlines.
 */
export function generateAssignmentsIcs(
  items: CalendarAssignmentEventInput[],
  options?: { calendarName?: string; locale?: "zh-CN" | "en"; now?: Date },
): string {
  const locale = options?.locale ?? "zh-CN";
  const now = options?.now ?? new Date();
  const dtStamp = formatUtcTimestamp(now);
  const calName =
    options?.calendarName?.trim() ||
    (locale === "en" ? "TriEduOS Assignment Deadlines" : "TriEduOS 作业截止日历");

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TriEduOS//Assignment Deadline Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  for (const item of items) {
    const dueDate = new Date(item.dueAt);
    if (Number.isNaN(dueDate.getTime())) continue;
    // Represent deadline as a 30-minute block ending at dueAt
    const startDate = new Date(dueDate.getTime() - 30 * 60 * 1000);
    const title = locale === "en" && item.titleEn?.trim() ? item.titleEn.trim() : item.titleZh.trim();
    const summaryPrefix = item.subject?.trim() ? `[${item.subject.trim()}] ` : "";
    const summary = `${summaryPrefix}${title}`;

    const descParts: string[] = [];
    if (item.className?.trim()) {
      descParts.push(locale === "en" ? `Class: ${item.className.trim()}` : `班级：${item.className.trim()}`);
    }
    if (item.subject?.trim()) {
      descParts.push(locale === "en" ? `Subject: ${item.subject.trim()}` : `学科：${item.subject.trim()}`);
    }
    if (item.statusLabel?.trim()) {
      descParts.push(locale === "en" ? `Status: ${item.statusLabel.trim()}` : `状态：${item.statusLabel.trim()}`);
    }
    if (item.description?.trim()) {
      descParts.push(item.description.trim());
    }

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:assignment-${escapeIcsText(item.id)}@trieduos.local`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${formatUtcTimestamp(startDate)}`);
    lines.push(`DTEND:${formatUtcTimestamp(dueDate)}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (descParts.length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n"))}`);
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

/**
 * Generates an RFC 5545 compliant .ics calendar string for a weekly class or personal timetable
 * with weekly RRULE recurrence.
 */
export function generateTimetableIcs(
  slots: CalendarTimetableSlotInput[],
  options?: { calendarName?: string; locale?: "zh-CN" | "en"; weeksCount?: number; now?: Date },
): string {
  const locale = options?.locale ?? "zh-CN";
  const now = options?.now ?? new Date();
  const weeksCount = Math.max(1, Math.min(52, options?.weeksCount ?? 18));
  const dtStamp = formatUtcTimestamp(now);
  const calName =
    options?.calendarName?.trim() ||
    (locale === "en" ? "TriEduOS Weekly Timetable" : "TriEduOS 周课表");

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TriEduOS//Weekly Timetable//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  for (const slot of slots) {
    const byDay = ICS_BYDAY_MAP[slot.dayOfWeek];
    if (!byDay || !slot.startTime || !slot.endTime) continue;

    const firstDate = nextOccurrenceDateForWeekday(slot.dayOfWeek, now);
    const summaryParts = [slot.subject.trim()];
    if (slot.className?.trim()) {
      summaryParts.push(`(${slot.className.trim()})`);
    }
    const summary = summaryParts.join(" ");

    const descParts: string[] = [];
    if (slot.periodLabel?.trim()) {
      descParts.push(locale === "en" ? `Period: ${slot.periodLabel.trim()}` : `节次：${slot.periodLabel.trim()}`);
    }
    if (slot.teacherName?.trim()) {
      descParts.push(locale === "en" ? `Teacher: ${slot.teacherName.trim()}` : `任课教师：${slot.teacherName.trim()}`);
    }
    if (slot.note?.trim()) {
      descParts.push(locale === "en" ? `Note: ${slot.note.trim()}` : `备注：${slot.note.trim()}`);
    }

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:timetable-${escapeIcsText(slot.id)}@trieduos.local`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${formatLocalDateTime(firstDate, slot.startTime)}`);
    lines.push(`DTEND:${formatLocalDateTime(firstDate, slot.endTime)}`);
    lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${byDay};COUNT=${weeksCount}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (slot.room?.trim()) {
      lines.push(`LOCATION:${escapeIcsText(slot.room.trim())}`);
    }
    if (descParts.length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n"))}`);
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

/**
 * Triggers a browser file download for an .ics calendar payload.
 */
export function downloadIcsFile(filename: string, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const safeName = filename.endsWith(".ics") ? filename : `${filename}.ics`;
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
