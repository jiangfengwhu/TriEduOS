import type { DayOfWeek, SchoolClassSummary } from "../../shared/types";
import {
  isLegacyXlsFile,
  parseCsvMatrix,
  parseWorkbookFromXlsxBuffer,
  type ParsedWorkbook,
} from "./roster-import";

export { isLegacyXlsFile };

export interface ParsedTimetableSlotInput {
  classId: string;
  teacherUserId: string;
  dayOfWeek: DayOfWeek;
  periodLabel: string;
  startTime: string;
  endTime: string;
  subject: string;
  room: string;
  note: string;
  /** True when the period start/end time was extrapolated beyond the default 10-period schedule. */
  timeInferred?: boolean;
}

export interface InferredTimetablePeriod {
  row: number;
  periodLabel: string;
  startTime: string;
  endTime: string;
}

export interface TimetableImportError {
  row: number;
  column?: string;
  rawValue: string;
  code:
    | "INVALID_DAY"
    | "INVALID_TIME"
    | "INVALID_TIME_RANGE"
    | "MISSING_SUBJECT"
    | "UNKNOWN_CLASS"
    | "EMPTY_TIMETABLE";
  message: string;
}

export interface ParsedTimetableResult {
  format: "matrix" | "long";
  slots: ParsedTimetableSlotInput[];
  errors: TimetableImportError[];
  replaceClassIds: string[];
  /** Deduplicated subjects parsed from valid slots, preserving order of appearance. */
  subjects: string[];
  /** Matrix periods whose start/end times were automatically extrapolated beyond period 10. */
  inferredPeriods: InferredTimetablePeriod[];
  encoding?: "utf-8" | "gb18030";
}

const DEFAULT_PERIOD_TIMES: Array<{ label: string; startTime: string; endTime: string }> = [
  { label: "第1节", startTime: "08:00", endTime: "08:45" },
  { label: "第2节", startTime: "08:55", endTime: "09:40" },
  { label: "第3节", startTime: "10:00", endTime: "10:45" },
  { label: "第4节", startTime: "10:55", endTime: "11:40" },
  { label: "第5节", startTime: "14:00", endTime: "14:45" },
  { label: "第6节", startTime: "14:55", endTime: "15:40" },
  { label: "第7节", startTime: "15:55", endTime: "16:40" },
  { label: "第8节", startTime: "16:50", endTime: "17:35" },
  { label: "第9节", startTime: "19:00", endTime: "19:45" },
  { label: "第10节", startTime: "19:55", endTime: "20:40" },
];

const WEEKDAY_MAP: Record<string, DayOfWeek> = {
  mon: "Mon",
  monday: "Mon",
  "mon.": "Mon",
  周一: "Mon",
  星期一: "Mon",
  礼拜一: "Mon",
  tue: "Tue",
  tues: "Tue",
  "tue.": "Tue",
  tuesday: "Tue",
  周二: "Tue",
  星期二: "Tue",
  礼拜二: "Tue",
  wed: "Wed",
  "wed.": "Wed",
  wednesday: "Wed",
  周三: "Wed",
  星期三: "Wed",
  礼拜三: "Wed",
  thu: "Thu",
  thur: "Thu",
  thurs: "Thu",
  "thu.": "Thu",
  thursday: "Thu",
  周四: "Thu",
  星期四: "Thu",
  礼拜四: "Thu",
  fri: "Fri",
  "fri.": "Fri",
  friday: "Fri",
  周五: "Fri",
  星期五: "Fri",
  礼拜五: "Fri",
  sat: "Sat",
  "sat.": "Sat",
  saturday: "Sat",
  周六: "Sat",
  星期六: "Sat",
  礼拜六: "Sat",
  sun: "Sun",
  "sun.": "Sun",
  sunday: "Sun",
  周日: "Sun",
  周天: "Sun",
  星期日: "Sun",
  星期天: "Sun",
  礼拜日: "Sun",
  礼拜天: "Sun",
};

const SUSPECT_WEEKDAY_RE = /^(周|星期|礼拜).+/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const TIME_RANGE_RE = /([01]?\d|2[0-3]):([0-5]\d)\s*[-~–—至]\s*([01]?\d|2[0-3]):([0-5]\d)/;

/**
 * Strictly parses Chinese and English weekday names to DayOfWeek ("Mon".."Sun").
 * Returns null for any unrecognized or illegal value (e.g. "周八") — never silently falls back to "Mon".
 */
export function parseWeekdayStrict(raw: string): DayOfWeek | null {
  const cleaned = raw.trim().replace(/\s+/g, "").toLowerCase();
  if (!cleaned) return null;
  return WEEKDAY_MAP[cleaned] ?? null;
}

const EXTRAPOLATED_BREAK_MINUTES = 10;
const EXTRAPOLATED_LESSON_MINUTES = 45;
const MAX_MINUTES_OF_DAY = 23 * 60 + 59;

function parseHHMMToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  return Number(hStr) * 60 + Number(mStr);
}

function formatMinutesToHHMM(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function normalizeTimeHHMM(raw: string): string | null {
  const m = TIME_RE.exec(raw.trim());
  if (!m) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

function matchSchoolClass(
  rawClassRef: string,
  classes: SchoolClassSummary[],
  fallbackClassId?: string,
): SchoolClassSummary | null {
  const trimmed = rawClassRef.trim();
  if (!trimmed) {
    if (fallbackClassId) {
      return classes.find((c) => c.id === fallbackClassId) ?? null;
    }
    return null;
  }
  const lower = trimmed.toLowerCase();
  return (
    classes.find((c) => c.id === trimmed) ??
    classes.find((c) => c.className.trim().toLowerCase() === lower) ??
    classes.find((c) => c.classNameEn.trim().toLowerCase() === lower) ??
    classes.find((c) => c.className.replace(/\s+/g, "") === trimmed.replace(/\s+/g, "")) ??
    null
  );
}

function parseMatrixCell(rawCell: string): { subject: string; room: string; note: string } | null {
  const cleaned = rawCell.trim();
  if (!cleaned || cleaned === "-" || cleaned === "—" || cleaned === "无" || cleaned === "空") {
    return null;
  }
  // Split by newline or "/" or "|"
  const parts = cleaned
    .split(/[\r\n/|｜]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;
  const firstTokens = parts[0].split(/\s+/).filter(Boolean);
  const subject = firstTokens[0] ?? parts[0];
  const restTokens = [...firstTokens.slice(1), ...parts.slice(1)];

  let room = "";
  const notes: string[] = [];
  for (const tok of restTokens) {
    if (
      !room &&
      /(室|楼|场|馆|房|room|lab|\d{3,4})/i.test(tok)
    ) {
      room = tok;
    } else {
      notes.push(tok);
    }
  }
  return {
    subject,
    room,
    note: notes.join(" "),
  };
}

function detectMatrixHeaderRow(rows: string[][]): {
  headerRowIdx: number;
  dayCols: Array<{ colIdx: number; day: DayOfWeek }>;
  invalidHeaderDays: Array<{ colIdx: number; raw: string }>;
} | null {
  const scanLimit = Math.min(rows.length, 10);
  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!row) continue;
    const dayCols: Array<{ colIdx: number; day: DayOfWeek }> = [];
    const invalidHeaderDays: Array<{ colIdx: number; raw: string }> = [];
    row.forEach((cell, colIdx) => {
      const trimmed = cell.trim();
      if (!trimmed) return;
      const day = parseWeekdayStrict(trimmed);
      if (day) {
        dayCols.push({ colIdx, day });
      } else if (SUSPECT_WEEKDAY_RE.test(trimmed)) {
        invalidHeaderDays.push({ colIdx, raw: trimmed });
      }
    });
    if (dayCols.length >= 2) {
      return { headerRowIdx: r, dayCols, invalidHeaderDays };
    }
  }
  return null;
}

export interface ParseTimetableOptions {
  classes: SchoolClassSummary[];
  targetClassId?: string;
  encoding?: "utf-8" | "gb18030";
  /** Optional subject -> teacherUserId overrides applied during matrix timetable import. */
  subjectTeacherMap?: Record<string, string>;
}

export function parseTimetableSheet(
  rows: string[][],
  options: ParseTimetableOptions,
): ParsedTimetableResult {
  const nonEmptyRows = rows.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmptyRows.length === 0) {
    return {
      format: "long",
      slots: [],
      errors: [
        {
          row: 1,
          rawValue: "",
          code: "EMPTY_TIMETABLE",
          message: "未检测到有效课表数据",
        },
      ],
      replaceClassIds: [],
      subjects: [],
      inferredPeriods: [],
      encoding: options.encoding,
    };
  }

  const matrixHeader = detectMatrixHeaderRow(rows);
  if (matrixHeader) {
    return parseMatrixTimetable(rows, matrixHeader, options);
  }
  return parseLongTableTimetable(rows, options);
}

function parseMatrixTimetable(
  rows: string[][],
  header: {
    headerRowIdx: number;
    dayCols: Array<{ colIdx: number; day: DayOfWeek }>;
    invalidHeaderDays: Array<{ colIdx: number; raw: string }>;
  },
  options: ParseTimetableOptions,
): ParsedTimetableResult {
  const errors: TimetableImportError[] = [];
  const slots: ParsedTimetableSlotInput[] = [];
  const inferredPeriods: InferredTimetablePeriod[] = [];

  for (const bad of header.invalidHeaderDays) {
    errors.push({
      row: header.headerRowIdx + 1,
      column: `Col ${bad.colIdx + 1}`,
      rawValue: bad.raw,
      code: "INVALID_DAY",
      message: `第 ${header.headerRowIdx + 1} 行表头包含非法星期 "${bad.raw}"`,
    });
  }

  const normalizedTargetClassId = options.targetClassId?.trim() ?? "";
  const targetClass = normalizedTargetClassId
    ? options.classes.find((c) => c.id === normalizedTargetClassId) ?? null
    : null;
  if (!targetClass) {
    errors.push({
      row: header.headerRowIdx + 1,
      rawValue: options.targetClassId ?? "",
      code: "UNKNOWN_CLASS",
      message: "请先选择目标班级后再导入二维矩阵课表",
    });
    return {
      format: "matrix",
      slots: [],
      errors,
      replaceClassIds: [],
      subjects: [],
      inferredPeriods: [],
      encoding: options.encoding,
    };
  }

  const dayColIndices = new Set(header.dayCols.map((d) => d.colIdx));
  let periodSeq = 0;
  let lastValidEndMinutes: number | null = null;

  for (let r = header.headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => !c.trim())) continue;

    // Collect non-day leading cells for period label and optional time range
    const leadCells: string[] = [];
    for (let c = 0; c < row.length; c++) {
      if (!dayColIndices.has(c) && row[c].trim()) {
        leadCells.push(row[c].trim());
      }
    }
    const leadJoined = leadCells.join(" ");

    // Skip break / noon divider rows if no weekday cell has content
    const hasAnyCourse = header.dayCols.some(({ colIdx }) => Boolean(parseMatrixCell(row[colIdx] ?? "")));
    if (!hasAnyCourse) continue;

    const currentPeriodIdx = periodSeq;
    periodSeq += 1;

    const defaultPeriod = DEFAULT_PERIOD_TIMES[currentPeriodIdx] ?? null;
    const defaultLabel = defaultPeriod?.label ?? `第${currentPeriodIdx + 1}节`;
    const periodLabel =
      leadCells[0]?.replace(TIME_RANGE_RE, "").trim() || defaultLabel;

    let startTime = "";
    let endTime = "";
    let timeInferred = false;

    const rangeMatch = TIME_RANGE_RE.exec(leadJoined);
    if (rangeMatch) {
      startTime = `${rangeMatch[1].padStart(2, "0")}:${rangeMatch[2]}`;
      endTime = `${rangeMatch[3].padStart(2, "0")}:${rangeMatch[4]}`;
      if (startTime >= endTime) {
        errors.push({
          row: r + 1,
          rawValue: rangeMatch[0],
          code: "INVALID_TIME_RANGE",
          message: `第 ${r + 1} 行时间段无效（开始时间必须早于结束时间）：${rangeMatch[0]}`,
        });
        continue;
      }
    } else if (defaultPeriod) {
      startTime = defaultPeriod.startTime;
      endTime = defaultPeriod.endTime;
    } else {
      const baseEndMinutes =
        lastValidEndMinutes ??
        parseHHMMToMinutes(DEFAULT_PERIOD_TIMES[DEFAULT_PERIOD_TIMES.length - 1].endTime);
      const nextStartMinutes = baseEndMinutes + EXTRAPOLATED_BREAK_MINUTES;
      const nextEndMinutes = nextStartMinutes + EXTRAPOLATED_LESSON_MINUTES;
      if (nextStartMinutes > MAX_MINUTES_OF_DAY || nextEndMinutes > MAX_MINUTES_OF_DAY) {
        errors.push({
          row: r + 1,
          rawValue: leadJoined || periodLabel,
          code: "INVALID_TIME_RANGE",
          message: `第 ${r + 1} 行（${periodLabel}）自动推算时间超出当日 23:59，请显式填写起止时间`,
        });
        continue;
      }
      startTime = formatMinutesToHHMM(nextStartMinutes);
      endTime = formatMinutesToHHMM(nextEndMinutes);
      timeInferred = true;
      inferredPeriods.push({
        row: r + 1,
        periodLabel,
        startTime,
        endTime,
      });
    }

    lastValidEndMinutes = parseHHMMToMinutes(endTime);

    for (const { colIdx, day } of header.dayCols) {
      const parsedCell = parseMatrixCell(row[colIdx] ?? "");
      if (!parsedCell) continue;
      const mappedTeacherId = options.subjectTeacherMap?.[parsedCell.subject]?.trim();
      slots.push({
        classId: targetClass.id,
        teacherUserId: mappedTeacherId || targetClass.homeroomTeacherId || "",
        dayOfWeek: day,
        periodLabel,
        startTime,
        endTime,
        subject: parsedCell.subject,
        room: parsedCell.room,
        note: parsedCell.note,
        ...(timeInferred ? { timeInferred: true } : {}),
      });
    }
  }

  return {
    format: "matrix",
    slots,
    errors,
    replaceClassIds: slots.length > 0 ? [targetClass.id] : [],
    subjects: Array.from(new Set(slots.map((s) => s.subject))),
    inferredPeriods,
    encoding: options.encoding,
  };
}

function isLongTableHeaderRow(row: string[]): boolean {
  const joined = row.map((c) => c.trim().toLowerCase()).join("|");
  return (
    joined.includes("dayofweek") ||
    joined.includes("classid") ||
    joined.includes("星期") ||
    joined.includes("节次") ||
    joined.includes("科目") ||
    joined.includes("课程")
  );
}

function parseLongTableTimetable(
  rows: string[][],
  options: ParseTimetableOptions,
): ParsedTimetableResult {
  const errors: TimetableImportError[] = [];
  const slots: ParsedTimetableSlotInput[] = [];

  let startIdx = 0;
  let classCol = 0;
  let dayCol = 1;
  let periodCol = 2;
  let startCol = 3;
  let endCol = 4;
  let subjectCol = 5;
  let roomCol = 6;

  if (rows.length > 0 && isLongTableHeaderRow(rows[0])) {
    startIdx = 1;
    const h = rows[0].map((c) => c.trim().toLowerCase());
    const findCol = (preds: string[], fallback: number) => {
      const idx = h.findIndex((cell) => preds.some((p) => cell.includes(p)));
      return idx >= 0 ? idx : fallback;
    };
    classCol = findCol(["classid", "class", "班级"], 0);
    dayCol = findCol(["dayofweek", "day", "星期", "周几"], 1);
    periodCol = findCol(["period", "节次"], 2);
    startCol = findCol(["start", "开始"], 3);
    endCol = findCol(["end", "结束"], 4);
    subjectCol = findCol(["subject", "科目", "课程"], 5);
    roomCol = findCol(["room", "教室", "地点"], 6);
  }

  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i].map((c) => c.trim());
    if (cols.every((c) => !c)) continue;
    const rowNum = i + 1;

    const rawClass = cols[classCol] ?? "";
    const rawDay = cols[dayCol] ?? "";
    const rawPeriod = cols[periodCol] ?? "";
    const rawStart = cols[startCol] ?? "";
    const rawEnd = cols[endCol] ?? "";
    const rawSubject = cols[subjectCol] ?? "";
    const rawRoom = cols[roomCol] ?? "";

    const matchedClass = matchSchoolClass(rawClass, options.classes, options.targetClassId);
    if (!matchedClass) {
      errors.push({
        row: rowNum,
        column: "class",
        rawValue: rawClass,
        code: "UNKNOWN_CLASS",
        message: `第 ${rowNum} 行未匹配到本校班级 "${rawClass || "(空)"}"`,
      });
      continue;
    }

    const day = parseWeekdayStrict(rawDay);
    if (!day) {
      errors.push({
        row: rowNum,
        column: "dayOfWeek",
        rawValue: rawDay,
        code: "INVALID_DAY",
        message: `第 ${rowNum} 行星期格式非法 "${rawDay || "(空)"}"（仅支持周一至周日 / Mon-Sun）`,
      });
      continue;
    }

    const startTime = normalizeTimeHHMM(rawStart || "08:00");
    const endTime = normalizeTimeHHMM(rawEnd || "08:45");
    if (!startTime || !endTime) {
      errors.push({
        row: rowNum,
        column: "time",
        rawValue: `${rawStart}-${rawEnd}`,
        code: "INVALID_TIME",
        message: `第 ${rowNum} 行时间格式非法 "${rawStart} - ${rawEnd}"（需为 HH:MM）`,
      });
      continue;
    }
    if (startTime >= endTime) {
      errors.push({
        row: rowNum,
        column: "time",
        rawValue: `${startTime}-${endTime}`,
        code: "INVALID_TIME_RANGE",
        message: `第 ${rowNum} 行开始时间（${startTime}）必须早于结束时间（${endTime}）`,
      });
      continue;
    }

    const subject = rawSubject || matchedClass.subject || "";
    if (!subject) {
      errors.push({
        row: rowNum,
        column: "subject",
        rawValue: "",
        code: "MISSING_SUBJECT",
        message: `第 ${rowNum} 行缺少科目名称`,
      });
      continue;
    }

    slots.push({
      classId: matchedClass.id,
      teacherUserId: matchedClass.homeroomTeacherId ?? "",
      dayOfWeek: day,
      periodLabel: rawPeriod,
      startTime,
      endTime,
      subject,
      room: rawRoom,
      note: "",
    });
  }

  return {
    format: "long",
    slots,
    errors,
    replaceClassIds: Array.from(new Set(slots.map((s) => s.classId))),
    subjects: Array.from(new Set(slots.map((s) => s.subject))),
    inferredPeriods: [],
    encoding: options.encoding,
  };
}

export function parseTimetableCsvText(
  rawText: string,
  options: ParseTimetableOptions,
): ParsedTimetableResult {
  const matrix = parseCsvMatrix(rawText);
  return parseTimetableSheet(matrix, options);
}

export function parseTimetableXlsxWorkbook(buffer: Uint8Array): ParsedWorkbook {
  return parseWorkbookFromXlsxBuffer(buffer);
}
