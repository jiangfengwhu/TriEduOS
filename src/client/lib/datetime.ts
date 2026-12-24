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

export function formatLocalDate(
  iso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
): string {
  const date = parseDateSafe(iso);
  if (!date) return iso || "";
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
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

export function formatLocalTime(
  iso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
): string {
  const date = parseDateSafe(iso);
  if (!date) return iso || "";
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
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
