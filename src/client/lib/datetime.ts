import type { Locale } from "../../shared/types";

function parseDateSafe(input: string | null | undefined): Date | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Treat YYYY-MM-DD as local calendar date to avoid UTC midnight day-shift
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    const localDate = new Date(y, m - 1, d);
    return Number.isNaN(localDate.getTime()) ? null : localDate;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatParts(
  date: Date,
  locale: Locale,
  withTime: boolean,
  timeZone?: string,
): Record<string, string> {
  const formatter = new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
    ...(timeZone ? { timeZone } : {}),
  });
  const out: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      out[part.type] = part.value;
    }
  }
  return out;
}

export function formatLocalDate(
  iso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
): string {
  const date = parseDateSafe(iso);
  if (!date) return iso || "";
  if (locale === "zh-CN") {
    const parts = formatParts(date, locale, false, timeZone);
    if (parts.year && parts.month && parts.day) {
      return `${parts.year}-${parts.month}-${parts.day}`;
    }
  }
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function formatLocalMonthDay(
  iso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
): string {
  const date = parseDateSafe(iso);
  if (!date) return iso || "";
  const parts = formatParts(date, locale, false, timeZone);
  if (parts.month && parts.day) {
    return locale === "zh-CN" ? `${parts.month}-${parts.day}` : `${parts.month}/${parts.day}`;
  }
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    month: "2-digit",
    day: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function formatLocalDateTime(
  iso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
): string {
  const date = parseDateSafe(iso);
  if (!date) return iso || "";
  if (locale === "zh-CN") {
    const parts = formatParts(date, locale, true, timeZone);
    if (parts.year && parts.month && parts.day && parts.hour && parts.minute) {
      const hour = parts.hour === "24" ? "00" : parts.hour;
      return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}`;
    }
  }
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function formatGradeLevel(gradeLevel: number, locale: Locale): string {
  if (locale === "zh-CN") {
    const names = [
      "",
      "一年级",
      "二年级",
      "三年级",
      "四年级",
      "五年级",
      "六年级",
      "七年级",
      "八年级",
      "九年级",
      "高一",
      "高二",
      "高三",
    ];
    return names[gradeLevel] || `${gradeLevel}年级`;
  }
  return `Grade ${gradeLevel}`;
}
