import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18nNamespace } from "@/i18n/context";
import {
  normalizeTimetablePeriod,
  type NormalizedTimetablePeriod,
} from "@/lib/timetable-format";
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CalendarCheck,
  CalendarDays,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  Pencil,
  Printer,
  Repeat2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  AttendanceItem,
  AvailableTeacherItem,
  ClassAttendanceResponse,
  DayOfWeek,
  LeaveRequest,
  LessonPlanItem,
  SchoolClassSummary,
  SchoolTeacherOption,
  TimetableDateOverride,
  TimetableOverrideType,
  TimetableSlot,
} from "@shared/types";

type AttendanceStatus = AttendanceItem["status"];
import {
  bulkMarkAttendance,
  bulkSaveSchoolTimetable,
  copyTimetableDay,
  createTimetableOverride,
  createTimetableSlot,
  deleteTimetableOverride,
  deleteTimetableSlot,
  fetchAvailableTeachers,
  fetchClassAttendance,
  fetchClassLeaveRequests,
  listClassTimetable,
  listClassTimetableOverrides,
  listLessonPlans,
  listSchoolTeachers,
  listSchoolTimetable,
  reviewClassLeaveRequestApi,
  swapTimetableDateOverrides,
  swapTimetableSlots,
  updateTimetableSlot,
} from "@/api";
import { downloadIcsFile, generateTimetableIcs } from "@/lib/ics-export";
import { MAX_IMPORT_FILE_BYTES, decodeTextBufferAuto, parseCsvMatrix } from "@/lib/roster-import";
import {
  isLegacyXlsFile,
  parseTimetableSheet,
  parseTimetableXlsxWorkbook,
  type ParsedTimetableResult,
  type ParsedTimetableSlotInput,
} from "@/lib/timetable-import";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ScrollCueContainer, useScrollCue } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { runWithConcurrency } from "@/lib/concurrency";
import { exportClassAttendanceCsv, exportClassTimetableCsv } from "@/lib/wechat-share";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import {
  formatDateOnly,
  type TeacherTabId,
} from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import {
  AvailableTeacherSelector,
  SubstituteHandoverPackSheet,
} from "./SubstituteHandoverPackSheet";
import {
  WorkspacePageView,
  useWorkspaceUrlSubView,
} from "@/features/shell/WorkspaceRouteContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

export interface TeacherAttendanceTimetableViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
  initialAction?: "open-slot" | "view-leaves" | "open-attendance" | "open-handover" | null;
  onClearInitialAction?: () => void;
  initialHandoverOverrideId?: string | null;
  onClearInitialHandover?: () => void;
  onOpenClassroomToolkit?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

const WEEKDAYS: Array<{ key: DayOfWeek; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

const WEEKDAY_LABEL_MAP: Record<DayOfWeek, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

const PERIODS = [
  { label: "第1节", start: "08:00", end: "08:45" },
  { label: "第2节", start: "08:55", end: "09:40" },
  { label: "第3节", start: "10:00", end: "10:45" },
  { label: "第4节", start: "10:55", end: "11:40" },
  { label: "第5节", start: "14:00", end: "14:45" },
  { label: "第6节", start: "14:55", end: "15:40" },
];

export interface AttendanceRollCallEntry {
  studentId: string;
  studentName: string;
  studentNameEn?: string;
  status: AttendanceStatus;
  hasRecord: boolean;
}

/**
 * 合并班级学生花名册与当日考勤记录，以 studentId 去重：
 * - 优先保留当日已有考勤记录（如请假审批自动生成的 excused 状态）；
 * - 尚无当日记录的花名册学生默认回退为 present（出勤）待点名状态；
 * - 兼容仅存在于历史 records 中的转出学生记录。
 */
export function buildAttendanceRollCallEntries(
  attendanceData: ClassAttendanceResponse | null | undefined,
): AttendanceRollCallEntry[] {
  if (!attendanceData) return [];

  const records = attendanceData.records ?? [];
  const students = attendanceData.students ?? [];

  const recordByStudentId = new Map<string, AttendanceItem>();
  for (const rec of records) {
    const sid = rec.studentId?.trim();
    if (!sid || recordByStudentId.has(sid)) continue;
    recordByStudentId.set(sid, rec);
  }

  const entries: AttendanceRollCallEntry[] = [];
  const seenIds = new Set<string>();

  for (const student of students) {
    const sid = student.studentId?.trim();
    if (!sid || seenIds.has(sid)) continue;
    seenIds.add(sid);
    const existing = recordByStudentId.get(sid);
    entries.push({
      studentId: sid,
      studentName: student.displayName || existing?.studentName || student.displayNameEn || sid,
      studentNameEn: student.displayNameEn || existing?.studentNameEn,
      status: existing?.status ?? "present",
      hasRecord: Boolean(existing),
    });
  }

  for (const rec of records) {
    const sid = rec.studentId?.trim();
    if (!sid || seenIds.has(sid)) continue;
    seenIds.add(sid);
    entries.push({
      studentId: sid,
      studentName: rec.studentName || rec.studentNameEn || sid,
      studentNameEn: rec.studentNameEn,
      status: rec.status ?? "present",
      hasRecord: true,
    });
  }

  return entries;
}

function buildAttendanceDraftFromEntries(
  entries: ReadonlyArray<AttendanceRollCallEntry>,
): Record<string, AttendanceStatus> {
  const draft: Record<string, AttendanceStatus> = {};
  for (const entry of entries) {
    draft[entry.studentId] = entry.status;
  }
  return draft;
}

export const ALL_DAY_ATTENDANCE_SLOT = "__all_day__";

export interface AttendanceSlotOption {
  slot: TimetableSlot;
  slotId: string;
  periodLabel: string;
  startTime: string;
  endTime: string;
  subject: string;
  overrideType: TimetableDateOverride["overrideType"] | null;
  overrideLabel: string | null;
  isCancelled: boolean;
  displayLabel: string;
}

const JS_DAY_TO_TIMETABLE_DAY: ReadonlyArray<DayOfWeek> = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
];

/**
 * 将 YYYY-MM-DD 解析为本地日期对应的星期枚举，避免 UTC 偏移导致跨天错位。
 */
export function getDayOfWeekFromDateString(dateStr: string): DayOfWeek | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(year, month - 1, day);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return JS_DAY_TO_TIMETABLE_DAY[dt.getDay()] ?? null;
}

function parseHHMMToMinutes(timeStr: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
  return hours * 60 + mins;
}

function formatLocalDateYYYYMMDD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 根据所选日期对应星期过滤当日课节，结合当日调/代/停课记录标记状态，并按 startTime 升序排列。
 */
export function buildAttendanceDateSlots(
  slots: ReadonlyArray<TimetableSlot>,
  overrides: ReadonlyArray<TimetableDateOverride>,
  dateStr: string,
): AttendanceSlotOption[] {
  const dayOfWeek = getDayOfWeekFromDateString(dateStr);
  if (!dayOfWeek) return [];

  const dateOverrides = overrides.filter((ov) => ov.overrideDate?.slice(0, 10) === dateStr);
  const daySlots = slots.filter((slot) => slot.dayOfWeek === dayOfWeek);

  const options: AttendanceSlotOption[] = daySlots.map((slot) => {
    const slotPeriodKey = normalizeTimetablePeriod(slot.periodLabel).key;
    const matchedOverride =
      dateOverrides.find((ov) => ov.baseSlotId && ov.baseSlotId === slot.id) ??
      dateOverrides.find(
        (ov) =>
          ov.periodLabel &&
          slotPeriodKey &&
          normalizeTimetablePeriod(ov.periodLabel).key === slotPeriodKey,
      ) ??
      null;

    const normalizedPeriod = normalizeTimetablePeriod(slot.periodLabel).label || slot.periodLabel;
    const effectiveStart =
      matchedOverride?.overrideType === "reschedule" && matchedOverride.startTime?.trim()
        ? matchedOverride.startTime.trim()
        : slot.startTime;
    const effectiveEnd =
      matchedOverride?.overrideType === "reschedule" && matchedOverride.endTime?.trim()
        ? matchedOverride.endTime.trim()
        : slot.endTime;
    const effectiveSubject = matchedOverride?.subject?.trim() || slot.subject;

    let overrideLabel: string | null = null;
    if (matchedOverride?.overrideType === "cancelled") {
      overrideLabel = "停课";
    } else if (matchedOverride?.overrideType === "reschedule") {
      overrideLabel = "调课";
    } else if (matchedOverride?.overrideType === "substitute") {
      overrideLabel = "代课";
    }

    const timeRange =
      effectiveStart && effectiveEnd ? `${effectiveStart}-${effectiveEnd}` : effectiveStart || "";
    const labelParts = [normalizedPeriod, timeRange, effectiveSubject].filter(Boolean);
    const displayLabel = `${labelParts.join(" ")}${overrideLabel ? `（${overrideLabel}）` : ""}`;

    return {
      slot,
      slotId: slot.id,
      periodLabel: normalizedPeriod,
      startTime: effectiveStart,
      endTime: effectiveEnd,
      subject: effectiveSubject,
      overrideType: matchedOverride?.overrideType ?? null,
      overrideLabel,
      isCancelled: matchedOverride?.overrideType === "cancelled",
      displayLabel,
    };
  });

  options.sort((a, b) => {
    const minA = parseHHMMToMinutes(a.startTime);
    const minB = parseHHMMToMinutes(b.startTime);
    if (minA !== null && minB !== null && minA !== minB) {
      return minA - minB;
    }
    const timeCmp = a.startTime.localeCompare(b.startTime);
    if (timeCmp !== 0) return timeCmp;
    const periodCmp = a.periodLabel.localeCompare(b.periodLabel, "zh-CN");
    if (periodCmp !== 0) return periodCmp;
    return a.slotId.localeCompare(b.slotId);
  });

  return options;
}

/**
 * 若所选日期为今日且存在非停课课节，自动默认选中当前进行中或下一节最近课节；
 * 当日课节均已结束时回落最近一节非停课课节；非今日或无排课日期回落空字符串（全天汇总）。
 */
export function pickDefaultAttendanceSlotId(
  daySlots: ReadonlyArray<AttendanceSlotOption>,
  dateStr: string,
  now: Date = new Date(),
): string {
  if (daySlots.length === 0) return "";
  if (dateStr.trim() !== formatLocalDateYYYYMMDD(now)) return "";

  const activeSlots = daySlots.filter((opt) => !opt.isCancelled);
  if (activeSlots.length === 0) return "";

  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  // 1. 优先匹配当前正在进行的课节
  for (const opt of activeSlots) {
    const startMin = parseHHMMToMinutes(opt.startTime);
    const endMin = parseHHMMToMinutes(opt.endTime);
    if (startMin !== null && endMin !== null && startMin <= nowMinutes && nowMinutes <= endMin) {
      return opt.slotId;
    }
  }

  // 2. 其次匹配下一节最近的课节
  for (const opt of activeSlots) {
    const startMin = parseHHMMToMinutes(opt.startTime);
    if (startMin !== null && startMin > nowMinutes) {
      return opt.slotId;
    }
  }

  // 3. 若当日所有非停课课节均已结束，选中最近一节
  return activeSlots[activeSlots.length - 1]?.slotId ?? "";
}

export interface DisplayTimetablePeriod {
  key: string;
  label: string;
  start: string;
  end: string;
  periodNumber: number | null;
}

export { normalizeTimetablePeriod, type NormalizedTimetablePeriod };

export function buildTimetableCellKey(dayOfWeek: DayOfWeek, periodLabel: string): string {
  const normalized = normalizeTimetablePeriod(periodLabel);
  return `${dayOfWeek}-${normalized.key || periodLabel.trim()}`;
}

export function buildSlotByCellKeyMap(
  slots: ReadonlyArray<TimetableSlot>,
): Map<string, TimetableSlot> {
  const map = new Map<string, TimetableSlot>();
  for (const s of slots) {
    const cellKey = buildTimetableCellKey(s.dayOfWeek, s.periodLabel ?? "");
    if (!map.has(cellKey)) {
      map.set(cellKey, s);
    }
  }
  return map;
}

/**
 * 按规范化节次键合并默认模板 PERIODS 与后端排课槽位：
 * - 命中默认模板时采用后端实际起止时间覆盖默认时间段，并保持纯中文规范标签；
 * - 保留非编号自定义节次，按开始时间与节次序号稳定排序。
 */
export function mergeDisplayPeriods(
  slots: ReadonlyArray<Pick<TimetableSlot, "periodLabel" | "startTime" | "endTime">>,
  defaultPeriods: ReadonlyArray<{ label: string; start: string; end: string }> = PERIODS,
): DisplayTimetablePeriod[] {
  const map = new Map<string, DisplayTimetablePeriod>();
  const overriddenBySlot = new Set<string>();

  for (const p of defaultPeriods) {
    const normalized = normalizeTimetablePeriod(p.label);
    if (!normalized.key) continue;
    map.set(normalized.key, {
      key: normalized.key,
      label: normalized.label,
      start: p.start,
      end: p.end,
      periodNumber: normalized.periodNumber,
    });
  }

  for (const s of slots) {
    const normalized = normalizeTimetablePeriod(s.periodLabel ?? "");
    if (!normalized.key) continue;
    const existing = map.get(normalized.key);
    if (existing) {
      if (!overriddenBySlot.has(normalized.key) && (s.startTime || s.endTime)) {
        map.set(normalized.key, {
          ...existing,
          start: s.startTime || existing.start,
          end: s.endTime || existing.end,
        });
        overriddenBySlot.add(normalized.key);
      }
    } else {
      map.set(normalized.key, {
        key: normalized.key,
        label: normalized.label,
        start: s.startTime || "",
        end: s.endTime || "",
        periodNumber: normalized.periodNumber,
      });
      if (s.startTime || s.endTime) {
        overriddenBySlot.add(normalized.key);
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const timeCmp = (a.start || "").localeCompare(b.start || "");
    if (timeCmp !== 0) return timeCmp;
    if (a.periodNumber !== null && b.periodNumber !== null) {
      return a.periodNumber - b.periodNumber;
    }
    if (a.periodNumber !== null) return -1;
    if (b.periodNumber !== null) return 1;
    return a.label.localeCompare(b.label, "zh-CN");
  });
}

const ATTENDANCE_STATUS_META: Record<
  AttendanceStatus,
  { label: string; stamp: string; ink: "green" | "ink-you" | "red" | "ink" }
> = {
  present: { label: "出勤", stamp: "全勤", ink: "green" },
  late: { label: "迟到", stamp: "迟到", ink: "ink-you" },
  excused: { label: "请假", stamp: "请假", ink: "ink" },
  absent: { label: "缺勤", stamp: "缺勤", ink: "red" },
};

const LEAVE_UNDO_WINDOW_MS = 5000;

export function resolveOverrideTargetSlot(
  slots: TimetableSlot[],
  targetSlotId?: string | null,
): TimetableSlot | null {
  if (!targetSlotId) return null;
  return slots.find((slot) => slot.id === targetSlotId) ?? null;
}

export type SubjectTeacherMatchSource =
  | "class_history"
  | "school_history"
  | "homeroom_fallback"
  | "manual"
  | "unassigned";

export interface SubjectTeacherAssignment {
  teacherUserId: string;
  source: SubjectTeacherMatchSource;
}

const SAMPLE_MATRIX_TIMETABLE_CSV = [
  "节次,周一,周二,周三,周四,周五",
  "第1节,语文,数学,英语,物理,数学",
  "第2节,数学,英语,语文,数学,语文",
  "第3节,英语,物理,数学,语文,英语",
  "第4节,物理,化学,历史,英语,化学",
  "第5节,生物,地理,政治,化学,物理",
  "第6节,体育,音乐,美术,信息,班会",
  "第7节,数学,语文,物理,英语,数学",
  "第8节,英语,数学,化学,语文,物理",
  "第9节,语文自习,数学自习,英语自习,物理自习,综合自习",
  "第10节,晚自习一,晚自习一,晚自习一,晚自习一,晚自习一",
  "第11节,晚自习二,晚自习二,晚自习二,晚自习二,晚自习二",
  "第12节,晚自习三,晚自习三,晚自习三,晚自习三,晚自习三",
].join("\n");

/**
 * Derives default subject -> teacher assignments for timetable import preview.
 * Priority: target class historical schedule -> school-wide historical schedule -> class homeroom teacher.
 */
export function buildDefaultSubjectTeacherMap(params: {
  subjects: string[];
  classSlots: TimetableSlot[];
  schoolSlots: TimetableSlot[];
  homeroomTeacherId?: string;
}): Record<string, SubjectTeacherAssignment> {
  const result: Record<string, SubjectTeacherAssignment> = {};
  const homeroomId = params.homeroomTeacherId?.trim() ?? "";

  for (const subject of params.subjects) {
    const trimmedSubject = subject.trim();
    if (!trimmedSubject) continue;

    const classMatch = params.classSlots.find(
      (s) => s.subject.trim() === trimmedSubject && Boolean(s.teacherUserId?.trim()),
    );
    if (classMatch?.teacherUserId?.trim()) {
      result[trimmedSubject] = {
        teacherUserId: classMatch.teacherUserId.trim(),
        source: "class_history",
      };
      continue;
    }

    const schoolMatch = params.schoolSlots.find(
      (s) => s.subject.trim() === trimmedSubject && Boolean(s.teacherUserId?.trim()),
    );
    if (schoolMatch?.teacherUserId?.trim()) {
      result[trimmedSubject] = {
        teacherUserId: schoolMatch.teacherUserId.trim(),
        source: "school_history",
      };
      continue;
    }

    if (homeroomId) {
      result[trimmedSubject] = {
        teacherUserId: homeroomId,
        source: "homeroom_fallback",
      };
    } else {
      result[trimmedSubject] = {
        teacherUserId: "",
        source: "unassigned",
      };
    }
  }

  return result;
}

export function applySubjectTeacherMapToSlots(
  slots: ParsedTimetableSlotInput[],
  subjectTeacherMap: Record<string, string>,
  fallbackTeacherId = "",
): ParsedTimetableSlotInput[] {
  return slots.map((slot) => {
    const mapped = subjectTeacherMap[slot.subject]?.trim();
    return {
      ...slot,
      teacherUserId: mapped || fallbackTeacherId || slot.teacherUserId,
    };
  });
}

interface PendingLeaveBatch {
  classId: string;
  decision: "approved" | "rejected";
  items: LeaveRequest[];
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 仅当批量请假审批为「批准」且至少 1 条已通过记录的日期区间覆盖当前考勤日期时，
 * 才需要并行补拉当日考勤数据，避免审批驳回或跨日期请假时重复请求考勤/课表接口。
 */
export function shouldRefreshAttendanceAfterLeaveBatch(
  decision: "approved" | "rejected",
  approvedItems: ReadonlyArray<Pick<LeaveRequest, "startDate" | "endDate">>,
  attendanceDate: string,
): boolean {
  if (decision !== "approved" || !attendanceDate) return false;
  return approvedItems.some((item) => {
    const start = item.startDate?.slice(0, 10) ?? "";
    const end = item.endDate?.slice(0, 10) ?? "";
    if (!start || !end) return false;
    return start <= attendanceDate && attendanceDate <= end;
  });
}

export async function refreshAfterLeaveBatchCommit(params: {
  classId: string;
  decision: "approved" | "rejected";
  approvedItems: ReadonlyArray<Pick<LeaveRequest, "startDate" | "endDate">>;
  attendanceDate: string;
  timetableSlotId?: string;
  fetchLeaves: typeof fetchClassLeaveRequests;
  fetchAttendance: typeof fetchClassAttendance;
}): Promise<{
  leaveRequests?: LeaveRequest[];
  attendance?: ClassAttendanceResponse;
}> {
  const needAttendance = shouldRefreshAttendanceAfterLeaveBatch(
    params.decision,
    params.approvedItems,
    params.attendanceDate,
  );
  if (needAttendance) {
    const [leaveRes, attRes] = await Promise.allSettled([
      params.fetchLeaves(params.classId),
      params.fetchAttendance(
        params.classId,
        params.timetableSlotId
          ? { date: params.attendanceDate, timetableSlotId: params.timetableSlotId }
          : params.attendanceDate,
      ),
    ]);
    return {
      leaveRequests:
        leaveRes.status === "fulfilled" ? (leaveRes.value.leaveRequests ?? []) : undefined,
      attendance: attRes.status === "fulfilled" ? attRes.value : undefined,
    };
  }
  const leaveRes = await params.fetchLeaves(params.classId);
  return {
    leaveRequests: leaveRes.leaveRequests ?? [],
  };
}

type ActiveTimetablePopover =
  | {
      kind: "slot";
      slot: TimetableSlot;
      dayLabel: string;
      periodLabel: string;
    }
  | {
      kind: "quick";
      dayKey: DayOfWeek;
      dayLabel: string;
      periodLabel: string;
      start: string;
      end: string;
    };

type SlotPopoverTarget = Extract<ActiveTimetablePopover, { kind: "slot" }>;

interface TimetableCellPopoverFormProps {
  target: ActiveTimetablePopover;
  defaultSubject: string;
  existingOverride?: TimetableDateOverride;
  onOpenHandoverPack?: (overrideId: string) => void;
  onOpenEditDialog: (target: SlotPopoverTarget) => void;
  onOpenOverrideDialog: (target: SlotPopoverTarget) => void;
  onSaveQuickSlot: (params: {
    dayOfWeek: DayOfWeek;
    periodLabel: string;
    subject: string;
    room: string;
    note: string;
  }) => Promise<boolean>;
  onClose: () => void;
}

const TimetableCellPopoverForm = memo(function TimetableCellPopoverForm({
  target,
  defaultSubject,
  existingOverride,
  onOpenHandoverPack,
  onOpenEditDialog,
  onOpenOverrideDialog,
  onSaveQuickSlot,
  onClose,
}: TimetableCellPopoverFormProps) {
  const [quickSubject, setQuickSubject] = useState(defaultSubject);
  const [quickRoom, setQuickRoom] = useState("本班教室");
  const [quickNote, setQuickNote] = useState("");
  const [saving, setSaving] = useState(false);

  if (target.kind === "slot") {
    const { slot } = target;
    return (
      <div className="space-y-3" data-testid={`timetable-slot-summary-${slot.id}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-hand text-sm font-bold text-ink">
              {target.dayLabel} {target.periodLabel} · {slot.subject}
            </p>
            <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
              {slot.startTime}-{slot.endTime} · {slot.room || "本班教室"}
            </p>
          </div>
          {existingOverride ? (
            <Badge variant="secondary" className="shrink-0 text-xs">
              {existingOverride.overrideType === "cancelled"
                ? "已停课"
                : existingOverride.overrideType === "substitute"
                  ? "已代课"
                  : "已调课"}
            </Badge>
          ) : null}
        </div>

        {slot.note ? (
          <p className="rounded-sm border border-line-soft bg-paper-shade/40 px-2.5 py-1.5 text-xs text-ink-soft">
            备注：{slot.note}
          </p>
        ) : null}

        {existingOverride ? (
          <p className="rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 text-xs text-ink-soft">
            近期调代：{existingOverride.overrideDate} {existingOverride.subject}
            {existingOverride.teacherName ? `（代课：${existingOverride.teacherName}）` : ""}
          </p>
        ) : null}

        <div className="flex flex-col gap-1.5 pt-0.5">
          {existingOverride?.overrideType === "substitute" && onOpenHandoverPack ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-8 w-full justify-start text-xs"
              data-testid={`slot-open-handover-${slot.id}`}
              onClick={() => {
                onOpenHandoverPack(existingOverride.id);
                onClose();
              }}
            >
              <BookOpen className="size-3.5" />
              <span>查看代课教学交接包</span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            className="h-8 w-full justify-start text-xs"
            data-testid={`slot-mode-override-${slot.id}`}
            onClick={() => {
              onOpenOverrideDialog(target);
              onClose();
            }}
          >
            <Repeat2 className="size-3.5" />
            <span>发起定向调代课</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 w-full justify-start text-xs"
            data-testid={`slot-mode-edit-${slot.id}`}
            onClick={() => {
              onOpenEditDialog(target);
              onClose();
            }}
          >
            <Pencil className="size-3.5" />
            <span>编辑基础课节</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-hand text-sm font-bold text-ink">
          原位快排 · {target.dayLabel} {target.periodLabel}
        </span>
        <span className="font-mono text-xs text-ink-muted">
          {target.start}-{target.end}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label className="text-xs">学科</Label>
          <Input
            value={quickSubject}
            onChange={(e) => setQuickSubject(e.target.value)}
            className="mt-1 h-8 text-xs"
          />
        </div>
        <div>
          <Label className="text-xs">教室</Label>
          <Input
            value={quickRoom}
            onChange={(e) => setQuickRoom(e.target.value)}
            className="mt-1 h-8 text-xs"
          />
        </div>
      </div>
      <Input
        value={quickNote}
        onChange={(e) => setQuickNote(e.target.value)}
        placeholder="备注（选填）"
        className="h-8 text-xs"
      />
      <Button
        type="button"
        size="sm"
        className="h-8 w-full text-xs"
        disabled={saving}
        onClick={async () => {
          setSaving(true);
          try {
            const ok = await onSaveQuickSlot({
              dayOfWeek: target.dayKey,
              periodLabel: target.periodLabel,
              subject: quickSubject,
              room: quickRoom,
              note: quickNote,
            });
            if (ok) onClose();
          } finally {
            setSaving(false);
          }
        }}
      >
        {saving ? "保存中..." : "保存至该节次"}
      </Button>
    </div>
  );
});

interface TimetableEditSlotDialogProps {
  target: SlotPopoverTarget | null;
  onClose: () => void;
  onUpdateSlot: (
    slot: TimetableSlot,
    payload: { subject: string; room: string; note: string },
  ) => Promise<boolean>;
  onDeleteSlot: (slotId: string) => Promise<void>;
}

function TimetableEditSlotDialog({
  target,
  onClose,
  onUpdateSlot,
  onDeleteSlot,
}: TimetableEditSlotDialogProps) {
  const [subject, setSubject] = useState(target?.slot.subject ?? "");
  const [room, setRoom] = useState(target?.slot.room || "本班教室");
  const [note, setNote] = useState(target?.slot.note || "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setSubject(target.slot.subject);
    setRoom(target.slot.room || "本班教室");
    setNote(target.slot.note || "");
  }, [target]);

  if (!target) return null;
  const { slot } = target;

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="timetable-edit-slot-dialog">
        <DialogHeader>
          <DialogTitle className="font-hand text-lg">
            编辑基础课节 · {target.dayLabel} {target.periodLabel}
          </DialogTitle>
          <DialogDescription>
            修改该节次的默认学科、上课教室或备注信息（{slot.startTime}-{slot.endTime}）。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">学科</Label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                data-testid="timetable-edit-slot-subject"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">教室</Label>
              <Input
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                data-testid="timetable-edit-slot-room"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">备注（选填）</Label>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：实验课 / 公开课"
              data-testid="timetable-edit-slot-note"
            />
          </div>
        </div>
        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-red"
            aria-label="删除节次"
            onClick={async () => {
              await onDeleteSlot(slot.id);
              onClose();
            }}
          >
            <Trash2 className="size-3.5" />
            <span>删除该节</span>
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              data-testid="timetable-edit-slot-save-btn"
              onClick={async () => {
                setSaving(true);
                try {
                  const ok = await onUpdateSlot(slot, { subject, room, note });
                  if (ok) onClose();
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? "保存中..." : "保存修改"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface TimetableOverrideDialogProps {
  target: SlotPopoverTarget | null;
  schoolTeachers: SchoolTeacherOption[];
  lessonPlans: LessonPlanItem[];
  onClose: () => void;
  onCreateOverride: (
    slotId: string,
    payload: {
      overrideDate: string;
      overrideType: TimetableOverrideType;
      subject: string;
      room: string;
      reason: string;
      teacherUserId?: string;
      lessonPlanId?: string;
      handoverNote?: string;
    },
  ) => Promise<boolean>;
}

function TimetableOverrideDialog({
  target,
  schoolTeachers,
  lessonPlans,
  onClose,
  onCreateOverride,
}: TimetableOverrideDialogProps) {
  const initialDateRef = useRef(formatDateOnly());
  const [overrideDate, setOverrideDate] = useState(() => initialDateRef.current);
  const [overrideType, setOverrideType] = useState<TimetableOverrideType>("substitute");
  const [overrideSubject, setOverrideSubject] = useState("");
  const [overrideRoom, setOverrideRoom] = useState("本班教室");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideTeacherUserId, setOverrideTeacherUserId] = useState("");
  const [overrideLessonPlanId, setOverrideLessonPlanId] = useState("");
  const [overrideHandoverNote, setOverrideHandoverNote] = useState("");
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [dirtyCloseConfirm, setDirtyCloseConfirm] = useState(false);
  const [availableTeachers, setAvailableTeachers] = useState<AvailableTeacherItem[]>([]);
  const [loadingAvailableTeachers, setLoadingAvailableTeachers] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    const today = formatDateOnly();
    initialDateRef.current = today;
    setOverrideDate(today);
    setOverrideType("substitute");
    setOverrideSubject(target.slot.subject);
    setOverrideRoom(target.slot.room || "本班教室");
    setOverrideReason("");
    setOverrideTeacherUserId("");
    setOverrideLessonPlanId("");
    setOverrideHandoverNote("");
    setMoreOptionsOpen(false);
    setDirtyCloseConfirm(false);
  }, [target]);

  useEffect(() => {
    if (!target || overrideType !== "substitute" || !overrideDate) {
      return;
    }
    let cancelled = false;
    setLoadingAvailableTeachers(true);
    void fetchAvailableTeachers({
      date: overrideDate,
      startTime: target.slot.startTime,
      endTime: target.slot.endTime,
      subject: overrideSubject || target.slot.subject,
      baseSlotId: target.slot.id,
      classId: target.slot.classId,
    })
      .then((res) => {
        if (!cancelled) {
          setAvailableTeachers(res.teachers ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableTeachers([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingAvailableTeachers(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, overrideType, overrideDate, overrideSubject]);

  if (!target) return null;
  const { slot } = target;

  const isDirty =
    overrideDate !== initialDateRef.current ||
    overrideType !== "substitute" ||
    overrideSubject.trim() !== slot.subject.trim() ||
    overrideRoom.trim() !== (slot.room || "本班教室").trim() ||
    overrideTeacherUserId.trim().length > 0 ||
    overrideLessonPlanId.trim().length > 0 ||
    overrideHandoverNote.trim().length > 0 ||
    overrideReason.trim().length > 0;

  const handleRequestClose = () => {
    if (isDirty && !dirtyCloseConfirm) {
      setDirtyCloseConfirm(true);
      return;
    }
    setDirtyCloseConfirm(false);
    onClose();
  };

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) {
          handleRequestClose();
        }
      }}
    >
      <DialogContent
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-2xl"
        data-testid="timetable-override-dialog"
        onInteractOutside={(e) => {
          if (isDirty) {
            e.preventDefault();
            setDirtyCloseConfirm(true);
          }
        }}
        onEscapeKeyDown={(e) => {
          if (isDirty) {
            e.preventDefault();
            setDirtyCloseConfirm(true);
          }
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Repeat2 className="size-5 text-ink-you" />
            <span>发起定向调代课</span>
          </DialogTitle>
          <DialogDescription>
            绑定节次：{target.dayLabel} {slot.periodLabel}（{slot.startTime}-{slot.endTime}）·{" "}
            {slot.subject} · {slot.room || "本班教室"}
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="pr-0.5"
        >

        {dirtyCloseConfirm ? (
          <Paper
            stock="slip"
            edge="cut"
            tilt={false}
            seed="override-dirty-guard"
            data-testid="timetable-override-dirty-guard"
            className="flex flex-wrap items-center justify-between gap-2 border-red/40 bg-paper-shade/60 p-3 text-xs"
          >
            <div className="flex items-center gap-2 text-ink">
              <AlertTriangle className="size-4 shrink-0 text-red" />
              <span>当前调代课草稿尚未提交，关闭后将丢失已填写的内容。</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                data-testid="timetable-override-keep-editing-btn"
                onClick={() => setDirtyCloseConfirm(false)}
              >
                继续编辑
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-7 text-xs"
                data-testid="timetable-override-discard-close-btn"
                onClick={() => {
                  setDirtyCloseConfirm(false);
                  onClose();
                }}
              >
                放弃草稿并关闭
              </Button>
            </div>
          </Paper>
        ) : null}

        <div className="space-y-4 py-1">
          {/* 核心 3 字段：日期、调代类型、空闲代课教师 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="override-date-input" className="text-xs font-medium">
                日期
              </Label>
              <Input
                id="override-date-input"
                type="date"
                value={overrideDate}
                data-testid="timetable-override-date-input"
                onChange={(e) => setOverrideDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">调代类型</Label>
              <Select
                value={overrideType}
                onValueChange={(v) => setOverrideType(v as TimetableOverrideType)}
              >
                <SelectTrigger data-testid="timetable-override-type-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="substitute">代课</SelectItem>
                  <SelectItem value="reschedule">调课</SelectItem>
                  <SelectItem value="cancelled">停课</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {overrideType === "substitute" ? (
            <div className="space-y-2.5">
              <AvailableTeacherSelector
                value={overrideTeacherUserId}
                onChange={setOverrideTeacherUserId}
                availableTeachers={availableTeachers}
                fallbackTeachers={schoolTeachers}
                loading={loadingAvailableTeachers}
                subjectLabel={overrideSubject || slot.subject}
                testId={`popover-substitute-teacher-select-${slot.id}`}
              />
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-soft"
                data-testid="timetable-override-auto-lesson-hint"
              >
                <span>
                  关联教案：
                  {overrideLessonPlanId
                    ? `已手动指定《${lessonPlans.find((lp) => lp.id === overrideLessonPlanId)?.topic ?? "教案"}》`
                    : "自动匹配本班最新教案"}
                </span>
                <Badge variant="outline" className="text-xs">
                  {overrideLessonPlanId ? "手动指定" : "自动关联"}
                </Badge>
              </div>
            </div>
          ) : null}

          {/* 渐进披露：低频 5 字段收起至「更多选项」 */}
          <div className="rounded-sm border border-line-soft bg-paper/70">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="flex h-9 w-full items-center justify-between px-3 text-xs font-medium text-ink"
              data-testid="timetable-override-more-options-toggle"
              onClick={() => setMoreOptionsOpen((prev) => !prev)}
            >
              <span>更多选项（调整学科/教室、手动切换教案、交接叮嘱、原因说明）</span>
              {moreOptionsOpen ? (
                <ChevronUp className="size-4 text-ink-muted" />
              ) : (
                <ChevronDown className="size-4 text-ink-muted" />
              )}
            </Button>

            {moreOptionsOpen ? (
              <div
                className="space-y-3 border-t border-line-soft p-3"
                data-testid="timetable-override-more-options-panel"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">调整学科</Label>
                    <Input
                      value={overrideSubject}
                      data-testid="timetable-override-subject-input"
                      onChange={(e) => setOverrideSubject(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">调整教室</Label>
                    <Input
                      value={overrideRoom}
                      data-testid="timetable-override-room-input"
                      onChange={(e) => setOverrideRoom(e.target.value)}
                    />
                  </div>
                </div>

                {overrideType === "substitute" ? (
                  <>
                    <div className="space-y-1">
                      <Label className="text-xs">手动切换关联教案（默认自动匹配最新教案）</Label>
                      <Select
                        value={overrideLessonPlanId || "__auto__"}
                        onValueChange={(v) => setOverrideLessonPlanId(v === "__auto__" ? "" : v)}
                      >
                        <SelectTrigger data-testid="timetable-override-lesson-plan-select">
                          <SelectValue placeholder="不指定则自动匹配最新教案" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__auto__">不指定（自动匹配本班最新教案）</SelectItem>
                          {lessonPlans.map((lp) => (
                            <SelectItem key={lp.id} value={lp.id}>
                              {lp.topic}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">交接叮嘱（选填）</Label>
                      <Textarea
                        rows={2}
                        value={overrideHandoverNote}
                        data-testid="timetable-override-handover-note-input"
                        onChange={(e) => setOverrideHandoverNote(e.target.value)}
                        placeholder="例如：本节重点讲解例题 3-5，课后布置分层练习第 2 题"
                      />
                    </div>
                  </>
                ) : null}

                <div className="space-y-1">
                  <Label className="text-xs">原因说明（选填）</Label>
                  <Input
                    value={overrideReason}
                    data-testid="timetable-override-reason-input"
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="例如：全区教研会 / 临时公出"
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>
        </ScrollCueContainer>

        <DialogFooter className="shrink-0 gap-2">
          <Button type="button" variant="outline" onClick={handleRequestClose}>
            取消
          </Button>
          <Button
            type="button"
            disabled={saving}
            data-testid={`confirm-targeted-override-${slot.id}`}
            onClick={async () => {
              setSaving(true);
              try {
                const ok = await onCreateOverride(slot.id, {
                  overrideDate,
                  overrideType,
                  subject: overrideSubject,
                  room: overrideRoom,
                  reason: overrideReason,
                  teacherUserId: overrideType === "substitute" ? overrideTeacherUserId : undefined,
                  lessonPlanId: overrideType === "substitute" ? overrideLessonPlanId : undefined,
                  handoverNote: overrideType === "substitute" ? overrideHandoverNote : undefined,
                });
                if (ok) {
                  setDirtyCloseConfirm(false);
                  onClose();
                }
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "登记中..." : "登记定向调代课"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface AttendanceStudentCardProps {
  studentId: string;
  studentName: string;
  currentStatus: AttendanceStatus;
  onSelectStatus: (studentId: string, status: AttendanceStatus) => void;
}

const ATTENDANCE_STATUS_ORDER: AttendanceStatus[] = ["present", "late", "excused", "absent"];

const AttendanceStudentCard = memo(function AttendanceStudentCard({
  studentId,
  studentName,
  currentStatus,
  onSelectStatus,
}: AttendanceStudentCardProps) {
  const meta = ATTENDANCE_STATUS_META[currentStatus];
  return (
    <Paper
      stock="slip"
      edge="cut"
      tilt={false}
      seed={`att-${studentId}`}
      className="space-y-2.5 p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-hand text-base font-bold text-ink">{studentName}</span>
        <Stamp
          text={meta.stamp}
          shape="rect"
          ink={meta.ink}
          w={48}
          h={22}
          seed={`att-st-${studentId}-${currentStatus}`}
        />
      </div>
      <div className="grid grid-cols-4 gap-1">
        {ATTENDANCE_STATUS_ORDER.map((st) => (
          <Button
            key={st}
            type="button"
            size="sm"
            variant={currentStatus === st ? "default" : "outline"}
            className="h-7 px-1.5 text-xs"
            onClick={() => onSelectStatus(studentId, st)}
          >
            {ATTENDANCE_STATUS_META[st].label}
          </Button>
        ))}
      </div>
    </Paper>
  );
});

export interface TimetableOverrideBadgeInfo {
  label: string;
  tooltip: string;
  isCancelled: boolean;
}

/**
 * 格式化五日周课表课节卡片上的调代课/停课状态徽章与悬浮详情文案。
 */
export function formatTimetableOverrideSummary(
  ov: Pick<
    TimetableDateOverride,
    "overrideDate" | "overrideType" | "subject" | "teacherName" | "room" | "reason"
  >,
): TimetableOverrideBadgeInfo {
  const isCancelled = ov.overrideType === "cancelled";
  const label = isCancelled ? "已停课" : "已调代课";
  const parts: string[] = [`${ov.overrideDate} ${label}`];
  if (ov.subject?.trim()) {
    parts.push(ov.subject.trim());
  }
  if (!isCancelled && ov.teacherName?.trim()) {
    parts.push(`代课：${ov.teacherName.trim()}`);
  }
  if (ov.room?.trim()) {
    parts.push(`教室 ${ov.room.trim()}`);
  }
  if (ov.reason?.trim()) {
    parts.push(`原因：${ov.reason.trim()}`);
  }
  return {
    label,
    tooltip: parts.join(" · "),
    isCancelled,
  };
}

export function TeacherAttendanceTimetableView({
  classes,
  selectedClassId,
  initialAction,
  onClearInitialAction,
  initialHandoverOverrideId,
  onClearInitialHandover,
  onOpenClassroomToolkit,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherAttendanceTimetableViewProps) {
  const { tn } = useI18nNamespace("teacher");
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );
  const isSubstituteClass = activeClass?.myRole === "substitute";

  const [activeSubTab, setActiveSubTab] = useState<"timetable" | "attendance" | "leaves">(
    "timetable",
  );
  const [mobileSelectedDay, setMobileSelectedDay] = useState<DayOfWeek>("Mon");
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [overrides, setOverrides] = useState<TimetableDateOverride[]>([]);
  const [attendanceDate, setAttendanceDate] = useState(() => formatDateOnly());
  const [selectedAttendanceSlotId, setSelectedAttendanceSlotId] = useState<string>("");
  const selectedAttendanceSlotIdRef = useRef<string>("");
  selectedAttendanceSlotIdRef.current = selectedAttendanceSlotId;
  const [attendanceData, setAttendanceData] = useState<ClassAttendanceResponse | null>(null);
  const [attendanceDraft, setAttendanceDraft] = useState<Record<string, AttendanceStatus>>({});
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [lessonPlans, setLessonPlans] = useState<LessonPlanItem[]>([]);
  const attendanceFetchSeqRef = useRef(0);

  // Substitute Handover Pack Secondary View
  const [handoverOverrideId, setHandoverOverrideId] = useState<string | null>(null);
  const [handoverSheetOpen, setHandoverSheetOpen] = useState(false);

  // Singleton controlled Popover state + virtual anchor ref for timetable cells
  const [activePopover, setActivePopover] = useState<ActiveTimetablePopover | null>(null);
  const [overrideDialogTarget, setOverrideDialogTarget] = useState<SlotPopoverTarget | null>(null);
  const [editSlotDialogTarget, setEditSlotDialogTarget] = useState<SlotPopoverTarget | null>(null);

  // Single-Day Dual-Teacher Atomic Override Swap Dialog state
  const [dateSwapDialogOpen, setDateSwapDialogOpen] = useState(false);
  const [swapDateA, setSwapDateA] = useState(() => formatDateOnly());
  const [swapSlotIdA, setSwapSlotIdA] = useState("");
  const [swapDateB, setSwapDateB] = useState(() => formatDateOnly());
  const [swapSlotIdB, setSwapSlotIdB] = useState("");
  const [swapReason, setSwapReason] = useState("双师临时互换调课");
  const [swapHandoverNote, setSwapHandoverNote] = useState("");
  const [swappingDateOverrides, setSwappingDateOverrides] = useState(false);
  const [swapDateError, setSwapDateError] = useState<string | null>(null);
  const popoverAnchorRef = useRef<HTMLButtonElement | null>(null);
  const importTextareaScrollCue = useScrollCue<HTMLTextAreaElement>("vertical");
  const urlSubView = useWorkspaceUrlSubView();

  // Leave approval batch selection & delayed-commit undo queue
  const [selectedLeaveIds, setSelectedLeaveIds] = useState<string[]>([]);
  const pendingLeaveBatchesRef = useRef<Map<string, PendingLeaveBatch>>(new Map());
  const mountedRef = useRef(true);
  const consumedPrefillNonceRef = useRef<number>(0);
  const consumedFocusNonceRef = useRef<number>(0);
  const pendingAttendanceDraftRef = useRef<{
    date?: string;
    records: Record<string, AttendanceStatus>;
  } | null>(null);

  const timetableAssistantInput = useMemo<TeacherViewAssistantContextInput>(() => {
    const absentCount = Object.values(attendanceDraft).filter((s) => s === "absent").length;
    const pendingLeaveCount = leaveRequests.filter((l) => l.status === "pending").length;
    const activeHandover = handoverOverrideId
      ? overrides.find((o) => o.id === handoverOverrideId) ?? null
      : null;
    return {
      view: "timetable",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      activeSubTab,
      attendanceDate,
      slotCount: slots.length,
      overrideCount: overrides.length,
      absentCount,
      pendingLeaveCount,
      selectedLeaveCount: selectedLeaveIds.length,
      handoverOverrideId,
      handoverSubject: activeHandover?.subject ?? null,
    };
  }, [
    activeClass,
    activeSubTab,
    attendanceDate,
    attendanceDraft,
    handoverOverrideId,
    leaveRequests,
    overrides,
    selectedLeaveIds.length,
    slots.length,
  ]);
  useTeacherViewAssistantContext(timetableAssistantInput);

  // Batch Timetable Import Dialog (strict target class selection + subject-teacher mapping preview)
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importTargetClassId, setImportTargetClassId] = useState("");
  const [importPasteText, setImportPasteText] = useState("");
  const [importRawRows, setImportRawRows] = useState<string[][] | null>(null);
  const [importFileName, setImportFileName] = useState("");
  const [importEncoding, setImportEncoding] = useState<"utf-8" | "gb18030" | undefined>(undefined);
  const [schoolTeachers, setSchoolTeachers] = useState<SchoolTeacherOption[]>([]);
  const [schoolTimetableSlots, setSchoolTimetableSlots] = useState<TimetableSlot[]>([]);
  const [subjectTeacherAssignments, setSubjectTeacherAssignments] = useState<
    Record<string, SubjectTeacherAssignment>
  >({});
  const [importingTimetable, setImportingTimetable] = useState(false);

  const [pendingAutoOpenTodayHandover, setPendingAutoOpenTodayHandover] = useState(false);

  const applyAttendanceResponse = useCallback(
    (attValue: ClassAttendanceResponse, date: string) => {
      setAttendanceData(attValue);
      const baseDraft = buildAttendanceDraftFromEntries(buildAttendanceRollCallEntries(attValue));
      const pendingDraft = pendingAttendanceDraftRef.current;
      if (pendingDraft && (!pendingDraft.date || pendingDraft.date === date)) {
        setAttendanceDraft({ ...baseDraft, ...pendingDraft.records });
        pendingAttendanceDraftRef.current = null;
      } else {
        setAttendanceDraft(baseDraft);
      }
    },
    [],
  );

  const loadAll = useCallback(
    async (classId: string, date: string, skipLeaves = false, explicitSlotId?: string) => {
      if (!classId) return;
      const seq = ++attendanceFetchSeqRef.current;
      const [slotRes, ovRes, leaveRes] = await Promise.allSettled([
        listClassTimetable(classId),
        listClassTimetableOverrides(classId),
        skipLeaves ? Promise.resolve({ leaveRequests: [] }) : fetchClassLeaveRequests(classId),
      ]);
      if (!mountedRef.current || seq !== attendanceFetchSeqRef.current) return;

      const loadedSlots = slotRes.status === "fulfilled" ? (slotRes.value.slots ?? []) : [];
      const loadedOverrides = ovRes.status === "fulfilled" ? (ovRes.value.overrides ?? []) : [];
      if (slotRes.status === "fulfilled") setSlots(loadedSlots);
      if (ovRes.status === "fulfilled") setOverrides(loadedOverrides);
      if (leaveRes.status === "fulfilled") setLeaveRequests(leaveRes.value.leaveRequests ?? []);

      const daySlots = buildAttendanceDateSlots(loadedSlots, loadedOverrides, date);
      const resolvedSlotId =
        explicitSlotId !== undefined &&
        (explicitSlotId === "" || daySlots.some((opt) => opt.slotId === explicitSlotId))
          ? explicitSlotId
          : pickDefaultAttendanceSlotId(daySlots, date);
      setSelectedAttendanceSlotId(resolvedSlotId);

      try {
        const attValue = await fetchClassAttendance(
          classId,
          resolvedSlotId ? { date, timetableSlotId: resolvedSlotId } : date,
        );
        if (!mountedRef.current || seq !== attendanceFetchSeqRef.current) return;
        applyAttendanceResponse(attValue, date);
      } catch {
        // 保留当前考勤状态，避免静默异常覆盖页面
      }
    },
    [applyAttendanceResponse],
  );

  const handleSelectAttendanceSlot = useCallback(
    async (nextSlotId: string) => {
      setSelectedAttendanceSlotId(nextSlotId);
      if (!activeClass?.id) return;
      const seq = ++attendanceFetchSeqRef.current;
      try {
        const attValue = await fetchClassAttendance(
          activeClass.id,
          nextSlotId ? { date: attendanceDate, timetableSlotId: nextSlotId } : attendanceDate,
        );
        if (!mountedRef.current || seq !== attendanceFetchSeqRef.current) return;
        applyAttendanceResponse(attValue, attendanceDate);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "切换课节加载考勤失败");
      }
    },
    [activeClass?.id, applyAttendanceResponse, attendanceDate],
  );

  const commitLeaveBatch = useCallback(
    async (batchKey: string) => {
      const batch = pendingLeaveBatchesRef.current.get(batchKey);
      if (!batch) return;
      clearTimeout(batch.timer);
      pendingLeaveBatchesRef.current.delete(batchKey);

      const reviewNote =
        batch.decision === "approved"
          ? "已批准请假，注意休息与补看课堂笔记。"
          : "请联系班主任核实请假时段。";

      const results = await runWithConcurrency(
        batch.items,
        (req, _idx, signal) =>
          reviewClassLeaveRequestApi(
            batch.classId,
            req.id,
            {
              decision: batch.decision,
              reviewNote,
            },
            signal,
          ),
        { concurrency: 4 },
      );

      const failedIds: string[] = [];
      const succeededItems: LeaveRequest[] = [];
      results.forEach((entry, idx) => {
        const req = batch.items[idx];
        if (!req) return;
        if (entry.status === "fulfilled") {
          succeededItems.push(req);
        } else {
          failedIds.push(req.id);
        }
      });

      if (!mountedRef.current) return;

      if (failedIds.length > 0) {
        setLeaveRequests((prev) =>
          prev.map((item) =>
            failedIds.includes(item.id) ? { ...item, status: "pending" } : item,
          ),
        );
        toast.error(`有 ${failedIds.length} 条请假审批提交失败，已恢复为待审批状态`);
      } else if (activeClass?.id === batch.classId) {
        try {
          const refreshed = await refreshAfterLeaveBatchCommit({
            classId: batch.classId,
            decision: batch.decision,
            approvedItems: succeededItems,
            attendanceDate,
            timetableSlotId: selectedAttendanceSlotIdRef.current || undefined,
            fetchLeaves: fetchClassLeaveRequests,
            fetchAttendance: fetchClassAttendance,
          });
          if (!mountedRef.current) return;
          if (refreshed.leaveRequests) {
            setLeaveRequests(refreshed.leaveRequests);
          }
          if (refreshed.attendance) {
            setAttendanceData(refreshed.attendance);
            setAttendanceDraft(
              buildAttendanceDraftFromEntries(buildAttendanceRollCallEntries(refreshed.attendance)),
            );
          }
        } catch {
          // 忽略静默刷新异常，保留已提交的本地状态
        }
      }
    },
    [activeClass?.id, attendanceDate],
  );

  const flushAllPendingLeaveBatches = useCallback(() => {
    const keys = Array.from(pendingLeaveBatchesRef.current.keys());
    for (const key of keys) {
      void commitLeaveBatch(key);
    }
  }, [commitLeaveBatch]);

  useEffect(() => {
    mountedRef.current = true;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushAllPendingLeaveBatches();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      flushAllPendingLeaveBatches();
      mountedRef.current = false;
    };
  }, [flushAllPendingLeaveBatches]);

  // Flush pending leave commits and reset selection when class changes
  useEffect(() => {
    flushAllPendingLeaveBatches();
    setSelectedLeaveIds([]);
    setActivePopover(null);
    setSelectedAttendanceSlotId("");
  }, [activeClass?.id, flushAllPendingLeaveBatches]);

  useEffect(() => {
    if (activeClass?.id) {
      void loadAll(activeClass.id, attendanceDate, isSubstituteClass);
    }
  }, [activeClass?.id, attendanceDate, isSubstituteClass, loadAll]);

  // 消费考勤与请假审批预填草稿
  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      consumedPrefillNonceRef.current === pendingAgentPrefill.nonce
    ) {
      return;
    }
    const draft = pendingAgentPrefill.draftParams ?? {};
    if (pendingAgentPrefill.formKey === "attendance") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      setActiveSubTab("attendance");
      const targetDate =
        (typeof draft.recordDate === "string" && draft.recordDate.trim()) ||
        (typeof draft.attendanceDate === "string" && draft.attendanceDate.trim()) ||
        undefined;
      if (targetDate) {
        setAttendanceDate(formatDateOnly(targetDate));
      }
      const nextPatch: Record<string, AttendanceStatus> = {};
      const validStatuses = new Set<AttendanceStatus>(["present", "late", "absent", "excused"]);
      if (Array.isArray(draft.records)) {
        for (const rec of draft.records) {
          if (!rec || typeof rec !== "object") continue;
          const r = rec as Record<string, unknown>;
          const sid =
            (typeof r.studentUserId === "string" && r.studentUserId.trim()) ||
            (typeof r.studentId === "string" && r.studentId.trim()) ||
            "";
          const st = typeof r.status === "string" ? (r.status.trim() as AttendanceStatus) : null;
          if (sid && st && validStatuses.has(st)) {
            nextPatch[sid] = st;
          }
        }
      } else if (typeof draft.studentId === "string" && typeof draft.status === "string") {
        const st = draft.status.trim() as AttendanceStatus;
        if (draft.studentId.trim() && validStatuses.has(st)) {
          nextPatch[draft.studentId.trim()] = st;
        }
      }
      if (Object.keys(nextPatch).length > 0) {
        pendingAttendanceDraftRef.current = {
          date: targetDate ? formatDateOnly(targetDate) : undefined,
          records: nextPatch,
        };
        setAttendanceDraft((prev) => ({ ...prev, ...nextPatch }));
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
      return;
    }
    if (pendingAgentPrefill.formKey === "leave_review") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      if (!isSubstituteClass) {
        setActiveSubTab("leaves");
        const leaveId =
          (typeof draft.leaveRequestId === "string" && draft.leaveRequestId.trim()) ||
          (typeof draft.requestId === "string" && draft.requestId.trim()) ||
          "";
        if (leaveId) {
          setSelectedLeaveIds([leaveId]);
        }
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
    }
  }, [isSubstituteClass, onClearPendingPrefill, pendingAgentPrefill]);

  // 消费课表/考勤/请假深链定位
  useEffect(() => {
    if (!pendingEntityFocus || consumedFocusNonceRef.current === pendingEntityFocus.nonce) {
      return;
    }
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    if (pendingEntityFocus.subtab === "attendance") {
      setActiveSubTab("attendance");
    } else if (pendingEntityFocus.subtab === "leaves" && !isSubstituteClass) {
      setActiveSubTab("leaves");
    } else if (pendingEntityFocus.subtab === "timetable") {
      setActiveSubTab("timetable");
    }
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [isSubstituteClass, onClearEntityFocus, pendingEntityFocus]);

  useAgentWorkspaceRefresh(
    ["attendance", "leaves"],
    () => {
      if (activeClass?.id) {
        void loadAll(activeClass.id, attendanceDate, isSubstituteClass, selectedAttendanceSlotId);
      }
    },
    { enabled: Boolean(activeClass?.id) },
  );

  // Handle ⌘K & substitute guard deep action triggers
  useEffect(() => {
    if (!initialAction) return;
    if (initialAction === "open-slot") {
      if (!isSubstituteClass) {
        setActiveSubTab("timetable");
        toast.info("请点击周课表空白格原位快排，或点击已有节次进行编辑与调代课");
      }
    } else if (initialAction === "view-leaves") {
      if (!isSubstituteClass) {
        setActiveSubTab("leaves");
      }
    } else if (initialAction === "open-attendance") {
      setActiveSubTab("attendance");
    } else if (initialAction === "open-handover") {
      setActiveSubTab("timetable");
      setPendingAutoOpenTodayHandover(true);
    }
    onClearInitialAction?.();
  }, [initialAction, isSubstituteClass, onClearInitialAction]);

  // Auto-open today's substitute handover pack when requested from guard panel or ⌘K
  useEffect(() => {
    if (!pendingAutoOpenTodayHandover || overrides.length === 0) return;
    const todayStr = formatDateOnly();
    const matched =
      overrides.find((ov) => ov.overrideType === "substitute" && ov.overrideDate === todayStr) ??
      overrides.find((ov) => ov.overrideType === "substitute");
    if (matched) {
      setHandoverOverrideId(matched.id);
      setHandoverSheetOpen(true);
    } else {
      toast.info("当前班级今日暂无关联的教学交接包记录");
    }
    setPendingAutoOpenTodayHandover(false);
  }, [overrides, pendingAutoOpenTodayHandover]);

  // 同步 URL 二级子视图（课表批量导入 / 代课教学交接包）
  useEffect(() => {
    if (urlSubView?.subview === "timetable-import" && !importDialogOpen) {
      setActiveSubTab("timetable");
      setImportDialogOpen(true);
    } else if (
      urlSubView?.subview === "substitute-handover" &&
      urlSubView.entityId &&
      (!handoverSheetOpen || handoverOverrideId !== urlSubView.entityId)
    ) {
      setActiveSubTab("timetable");
      setHandoverOverrideId(urlSubView.entityId);
      setHandoverSheetOpen(true);
    }
  }, [handoverOverrideId, handoverSheetOpen, importDialogOpen, urlSubView]);

  // Handle notification deep-link directly opening a substitute handover pack drawer
  useEffect(() => {
    if (!initialHandoverOverrideId) return;
    setActiveSubTab("timetable");
    setHandoverOverrideId(initialHandoverOverrideId);
    setHandoverSheetOpen(true);
    onClearInitialHandover?.();
  }, [initialHandoverOverrideId, onClearInitialHandover]);

  const handleOpenHandoverPack = useCallback((overrideId: string) => {
    setHandoverOverrideId(overrideId);
    setHandoverSheetOpen(true);
  }, []);

  const displayPeriods = useMemo(() => mergeDisplayPeriods(slots), [slots]);

  const slotByCellKey = useMemo(() => buildSlotByCellKeyMap(slots), [slots]);

  const dayAttendanceSlots = useMemo(
    () => buildAttendanceDateSlots(slots, overrides, attendanceDate),
    [slots, overrides, attendanceDate],
  );

  const selectedAttendanceSlot = useMemo(
    () => dayAttendanceSlots.find((opt) => opt.slotId === selectedAttendanceSlotId) ?? null,
    [dayAttendanceSlots, selectedAttendanceSlotId],
  );

  const rollCallEntries = useMemo(
    () => buildAttendanceRollCallEntries(attendanceData),
    [attendanceData],
  );

  const handleSaveSlot = useCallback(
    async (overrideParams: {
      dayOfWeek: DayOfWeek;
      periodLabel: string;
      subject: string;
      room: string;
      note: string;
    }): Promise<boolean> => {
      if (!activeClass || !guardWrite("保存课表排课")) return false;
      const targetDay = overrideParams.dayOfWeek;
      const rawTargetPeriod = overrideParams.periodLabel;
      const normalizedTarget = normalizeTimetablePeriod(rawTargetPeriod);
      const targetPeriod = normalizedTarget.label || rawTargetPeriod;
      const targetSubject = overrideParams.subject.trim() || "数学";
      const targetRoom = overrideParams.room.trim() || "本班教室";
      const targetNote = overrideParams.note.trim();
      const periodSpec =
        displayPeriods.find((p) => p.key === normalizedTarget.key) ??
        PERIODS.find((p) => normalizeTimetablePeriod(p.label).key === normalizedTarget.key) ??
        displayPeriods[0] ??
        PERIODS[0];

      try {
        await createTimetableSlot(activeClass.id, {
          dayOfWeek: targetDay,
          periodLabel: targetPeriod,
          startTime: periodSpec.start,
          endTime: periodSpec.end,
          subject: targetSubject,
          room: targetRoom,
          note: targetNote,
        });
        toast.success(`已排入 ${WEEKDAY_LABEL_MAP[targetDay]} ${targetPeriod}《${targetSubject}》`);
        await loadAll(activeClass.id, attendanceDate);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "保存课表失败");
        return false;
      }
    },
    [activeClass, attendanceDate, displayPeriods, guardWrite, loadAll],
  );

  const handleUpdateSlot = useCallback(
    async (
      slot: TimetableSlot,
      payload: { subject: string; room: string; note: string },
    ): Promise<boolean> => {
      if (!activeClass || !guardWrite("编辑课表节次")) return false;
      const nextSubject = payload.subject.trim();
      if (!nextSubject) {
        toast.error("请填写学科名称");
        return false;
      }
      try {
        await updateTimetableSlot(slot.id, {
          dayOfWeek: slot.dayOfWeek,
          periodLabel: slot.periodLabel,
          startTime: slot.startTime,
          endTime: slot.endTime,
          subject: nextSubject,
          room: payload.room.trim() || "本班教室",
          note: payload.note.trim(),
        });
        toast.success(`已更新 ${WEEKDAY_LABEL_MAP[slot.dayOfWeek]} ${slot.periodLabel}《${nextSubject}》`);
        await loadAll(activeClass.id, attendanceDate);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "更新课表节次失败");
        return false;
      }
    },
    [activeClass, attendanceDate, guardWrite, loadAll],
  );

  const handleDeleteSlot = useCallback(
    async (slotId: string) => {
      if (!activeClass || !guardWrite("删除课表节次")) return;
      try {
        await deleteTimetableSlot(slotId);
        setSlots((prev) => prev.filter((s) => s.id !== slotId));
        setActivePopover((prev) => (prev?.kind === "slot" && prev.slot.id === slotId ? null : prev));
        toast.success("已移除该课表节次");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "删除失败");
      }
    },
    [activeClass, guardWrite],
  );

  // 复制当天课表弹窗与原子节次互换模式状态
  const [copyDayDialogOpen, setCopyDayDialogOpen] = useState(false);
  const [copySourceDay, setCopySourceDay] = useState<DayOfWeek>("Mon");
  const [copyTargetDays, setCopyTargetDays] = useState<DayOfWeek[]>(["Tue"]);
  const [copyReplaceTarget, setCopyReplaceTarget] = useState(true);
  const [copyingDay, setCopyingDay] = useState(false);
  const [copyConflictMsg, setCopyConflictMsg] = useState<string | null>(null);

  const [swapMode, setSwapMode] = useState(false);
  const [swapFirstSlotId, setSwapFirstSlotId] = useState<string | null>(null);
  const [swappingSlots, setSwappingSlots] = useState(false);

  const handleConfirmCopyDay = useCallback(async () => {
    if (!activeClass || !guardWrite("复制当天课表")) return;
    const validTargets = copyTargetDays.filter((d) => d !== copySourceDay);
    if (validTargets.length === 0) {
      toast.error("请至少选择一个不同于源日期的目标星期");
      return;
    }
    setCopyingDay(true);
    setCopyConflictMsg(null);
    try {
      const res = await copyTimetableDay(activeClass.id, {
        sourceDay: copySourceDay,
        targetDays: validTargets,
        replaceTarget: copyReplaceTarget,
      });
      toast.success(`已成功复制 ${res.copiedCount} 节课至目标日期`);
      setCopyDayDialogOpen(false);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "复制课表失败，存在排课冲突";
      setCopyConflictMsg(msg);
      toast.error(msg);
    } finally {
      setCopyingDay(false);
    }
  }, [activeClass, attendanceDate, copyReplaceTarget, copySourceDay, copyTargetDays, guardWrite, loadAll]);

  const handleSwapSlotSelect = useCallback(
    async (slot: TimetableSlot) => {
      if (!activeClass || !guardWrite("互换课表节次")) return;
      if (!swapFirstSlotId) {
        setSwapFirstSlotId(slot.id);
        toast.info(`已选中「${slot.subject}」，请点击第二个节次完成互换`);
        return;
      }
      if (swapFirstSlotId === slot.id) {
        setSwapFirstSlotId(null);
        return;
      }
      setSwappingSlots(true);
      try {
        await swapTimetableSlots({ slotAId: swapFirstSlotId, slotBId: slot.id });
        toast.success("已原子互换两个节次，无三维排课冲突");
        setSwapFirstSlotId(null);
        setSwapMode(false);
        await loadAll(activeClass.id, attendanceDate);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "互换节次失败，存在三维排课冲突");
      } finally {
        setSwappingSlots(false);
      }
    },
    [activeClass, attendanceDate, guardWrite, loadAll, swapFirstSlotId],
  );

  const handlePrintTimetable = useCallback(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    document.body.classList.add("printing-timetable");
    const cleanup = () => {
      document.body.classList.remove("printing-timetable");
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  }, []);

  const handleCreateOverride = useCallback(
    async (
      explicitSlotId: string,
      explicitPayload: {
        overrideDate: string;
        overrideType: TimetableOverrideType;
        subject: string;
        room: string;
        reason: string;
        teacherUserId?: string;
        lessonPlanId?: string;
        handoverNote?: string;
      },
    ): Promise<boolean> => {
      if (!activeClass || !guardWrite("登记调代课或停课")) return false;
      const targetSlot = resolveOverrideTargetSlot(slots, explicitSlotId);
      if (!targetSlot) {
        toast.error("请先点击课表节次再发起调代课");
        return false;
      }
      const nextDate = explicitPayload.overrideDate;
      const nextType = explicitPayload.overrideType;
      const nextSubject = explicitPayload.subject.trim() || targetSlot.subject;
      const nextRoom = explicitPayload.room.trim() || targetSlot.room;
      const nextReason = explicitPayload.reason.trim() || "教研活动临时调课";
      const nextTeacherId = (explicitPayload.teacherUserId ?? "").trim();
      const nextLessonPlanId = (explicitPayload.lessonPlanId ?? "").trim();
      const nextHandoverNote = (explicitPayload.handoverNote ?? "").trim();
      try {
        await createTimetableOverride(activeClass.id, {
          baseSlotId: targetSlot.id,
          overrideDate: nextDate,
          overrideType: nextType,
          periodLabel: targetSlot.periodLabel,
          startTime: targetSlot.startTime,
          endTime: targetSlot.endTime,
          subject: nextSubject,
          room: nextRoom,
          reason: nextReason,
          teacherUserId: nextType === "substitute" && nextTeacherId ? nextTeacherId : undefined,
          lessonPlanId: nextType === "substitute" && nextLessonPlanId ? nextLessonPlanId : undefined,
          handoverNote: nextType === "substitute" && nextHandoverNote ? nextHandoverNote : undefined,
        });
        toast.success(
          `已为 ${WEEKDAY_LABEL_MAP[targetSlot.dayOfWeek]} ${targetSlot.periodLabel}《${targetSlot.subject}》登记调代课`,
        );
        await loadAll(activeClass.id, attendanceDate);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "登记调课失败");
        return false;
      }
    },
    [activeClass, attendanceDate, guardWrite, loadAll, slots],
  );

  const handleClosePopover = useCallback(() => {
    setActivePopover(null);
  }, []);

  const handleSelectAttendanceStatus = useCallback(
    (studentId: string, status: AttendanceStatus) => {
      setAttendanceDraft((prev) =>
        prev[studentId] === status ? prev : { ...prev, [studentId]: status },
      );
    },
    [],
  );

  const handleMarkAllPresent = () => {
    if (rollCallEntries.length === 0) {
      toast.error("当前班级暂无学生可点名");
      return;
    }
    const next: Record<string, AttendanceStatus> = {};
    for (const entry of rollCallEntries) {
      next[entry.studentId] = "present";
    }
    setAttendanceDraft(next);
    toast.success("已一键预填全班出勤，点击「提交点名」生效");
  };

  const handleSubmitAttendance = async () => {
    if (!activeClass || !attendanceData || !guardWrite("提交课堂点名考勤")) return;
    const records = rollCallEntries.map((entry) => ({
      studentUserId: entry.studentId,
      status: attendanceDraft[entry.studentId] ?? entry.status ?? "present",
    }));
    if (records.length === 0) {
      toast.error("当前班级暂无学生可点名");
      return;
    }
    setSavingAttendance(true);
    try {
      await bulkMarkAttendance(activeClass.id, {
        recordDate: attendanceDate,
        ...(selectedAttendanceSlot
          ? {
              timetableSlotId: selectedAttendanceSlot.slotId,
              periodLabel: selectedAttendanceSlot.periodLabel,
            }
          : {}),
        records,
      });
      const slotToastText = selectedAttendanceSlot
        ? ` ${selectedAttendanceSlot.periodLabel}（${selectedAttendanceSlot.subject}）`
        : " 全天汇总";
      toast.success(`已完成 ${attendanceDate}${slotToastText} 课堂点名（${records.length} 人）`);
      await loadAll(
        activeClass.id,
        attendanceDate,
        isSubstituteClass,
        selectedAttendanceSlot?.slotId ?? "",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交考勤失败");
    } finally {
      setSavingAttendance(false);
    }
  };

  const enqueueLeaveDecision = useCallback(
    (targets: LeaveRequest[], decision: "approved" | "rejected") => {
      if (!activeClass || !guardWrite("审批家长请假条")) return;
      const actionable = targets.filter((item) => item.status === "pending");
      if (actionable.length === 0) return;

      const targetIds = new Set(actionable.map((item) => item.id));
      setLeaveRequests((prev) =>
        prev.map((item) => (targetIds.has(item.id) ? { ...item, status: decision } : item)),
      );
      setSelectedLeaveIds((prev) => prev.filter((id) => !targetIds.has(id)));

      const batchKey = `${activeClass.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        void commitLeaveBatch(batchKey);
      }, LEAVE_UNDO_WINDOW_MS);

      pendingLeaveBatchesRef.current.set(batchKey, {
        classId: activeClass.id,
        decision,
        items: actionable,
        timer,
      });

      const actionLabel = decision === "approved" ? "已批准" : "已驳回";
      const summary =
        actionable.length === 1
          ? `${actionLabel}「${actionable[0].studentName}」的请假申请`
          : `${actionLabel} ${actionable.length} 条请假申请`;

      toast.success(summary, {
        duration: LEAVE_UNDO_WINDOW_MS,
        action: {
          label: "撤销",
          onClick: () => {
            const pending = pendingLeaveBatchesRef.current.get(batchKey);
            if (!pending) return;
            clearTimeout(pending.timer);
            pendingLeaveBatchesRef.current.delete(batchKey);
            const restoreIds = new Set(pending.items.map((item) => item.id));
            setLeaveRequests((prev) =>
              prev.map((item) => (restoreIds.has(item.id) ? { ...item, status: "pending" } : item)),
            );
            toast.info("已撤销请假审批，恢复待审批状态");
          },
        },
      });
    },
    [activeClass, commitLeaveBatch, guardWrite],
  );

  const pendingLeaves = useMemo(
    () => leaveRequests.filter((l) => l.status === "pending"),
    [leaveRequests],
  );

  const selectedPendingLeaves = useMemo(
    () => pendingLeaves.filter((l) => selectedLeaveIds.includes(l.id)),
    [pendingLeaves, selectedLeaveIds],
  );

  const allPendingSelected =
    pendingLeaves.length > 0 && selectedPendingLeaves.length === pendingLeaves.length;

  const toggleSelectAllPendingLeaves = (checked: boolean) => {
    if (checked) {
      setSelectedLeaveIds(pendingLeaves.map((l) => l.id));
    } else {
      setSelectedLeaveIds([]);
    }
  };

  const toggleLeaveSelection = (leaveId: string, checked: boolean) => {
    setSelectedLeaveIds((prev) =>
      checked ? (prev.includes(leaveId) ? prev : [...prev, leaveId]) : prev.filter((id) => id !== leaveId),
    );
  };

  // Load school teachers and historical timetable slots when import dialog opens
  useEffect(() => {
    if (!importDialogOpen) return;
    let cancelled = false;
    void Promise.allSettled([listSchoolTeachers(), listSchoolTimetable()]).then(
      ([teachersRes, timetableRes]) => {
        if (cancelled) return;
        if (teachersRes.status === "fulfilled") {
          setSchoolTeachers(teachersRes.value.teachers ?? []);
        }
        if (timetableRes.status === "fulfilled") {
          setSchoolTimetableSlots(timetableRes.value.slots ?? []);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [importDialogOpen]);

  const importTargetClass = useMemo(
    () => classes.find((c) => c.id === importTargetClassId) ?? null,
    [classes, importTargetClassId],
  );

  const flatSubjectTeacherMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [subject, entry] of Object.entries(subjectTeacherAssignments)) {
      if (entry.teacherUserId.trim()) {
        map[subject] = entry.teacherUserId.trim();
      }
    }
    return map;
  }, [subjectTeacherAssignments]);

  const importPreview = useMemo<ParsedTimetableResult | null>(() => {
    if (!importRawRows) return null;
    return parseTimetableSheet(importRawRows, {
      classes,
      targetClassId: importTargetClassId || undefined,
      encoding: importEncoding,
      subjectTeacherMap: flatSubjectTeacherMap,
    });
  }, [importRawRows, classes, importTargetClassId, importEncoding, flatSubjectTeacherMap]);

  // Synchronize default subject -> teacher assignments when target class or parsed subjects change
  const parsedSubjectsKey = importPreview?.subjects.join("|") ?? "";
  useEffect(() => {
    if (!importPreview || importPreview.subjects.length === 0) return;
    const classHistorySlots = importTargetClassId
      ? schoolTimetableSlots.filter((s) => s.classId === importTargetClassId)
      : [];
    const effectiveClassSlots =
      classHistorySlots.length > 0
        ? classHistorySlots
        : importTargetClassId && importTargetClassId === activeClass?.id
          ? slots
          : [];
    const defaults = buildDefaultSubjectTeacherMap({
      subjects: importPreview.subjects,
      classSlots: effectiveClassSlots,
      schoolSlots: schoolTimetableSlots,
      homeroomTeacherId: importTargetClass?.homeroomTeacherId,
    });
    setSubjectTeacherAssignments((prev) => {
      const next: Record<string, SubjectTeacherAssignment> = {};
      for (const subject of importPreview.subjects) {
        const existing = prev[subject];
        if (existing?.source === "manual") {
          next[subject] = existing;
        } else {
          next[subject] = defaults[subject] ?? { teacherUserId: "", source: "unassigned" };
        }
      }
      return next;
    });
  }, [
    parsedSubjectsKey,
    importPreview,
    importTargetClassId,
    importTargetClass?.homeroomTeacherId,
    schoolTimetableSlots,
    activeClass?.id,
    slots,
  ]);

  const openTimetableImportDialog = () => {
    setImportTargetClassId("");
    setImportPasteText("");
    setImportRawRows(null);
    setImportFileName("");
    setImportEncoding(undefined);
    setSubjectTeacherAssignments({});
    setImportDialogOpen(true);
  };

  const handleImportFileChange = async (file: File | null) => {
    if (!file) return;
    if (isLegacyXlsFile(file.name)) {
      toast.error("暂不支持旧版 .xls 二进制格式，请先另存为 .xlsx 或 .csv 后上传");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(
        `导入文件超过 ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB 上限，请拆分或精简后上传`,
      );
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (file.name.toLowerCase().endsWith(".xlsx")) {
        const workbook = parseTimetableXlsxWorkbook(buf);
        const firstSheet = workbook.sheets[0];
        if (!firstSheet) {
          toast.error("Excel 文件中未读取到有效工作表");
          return;
        }
        setImportFileName(file.name);
        setImportEncoding("utf-8");
        setImportRawRows(firstSheet.rows);
      } else {
        const decoded = decodeTextBufferAuto(buf);
        setImportFileName(file.name);
        setImportEncoding(decoded.encoding);
        setImportPasteText(decoded.text);
        setImportRawRows(parseCsvMatrix(decoded.text));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解析课表文件失败");
    }
  };

  const handleImportPasteChange = (value: string) => {
    setImportPasteText(value);
    setImportFileName("");
    setImportEncoding("utf-8");
    setImportRawRows(value.trim() ? parseCsvMatrix(value) : null);
  };

  const handleFillSampleMatrix = () => {
    setImportFileName("");
    setImportEncoding("utf-8");
    setImportPasteText(SAMPLE_MATRIX_TIMETABLE_CSV);
    setImportRawRows(parseCsvMatrix(SAMPLE_MATRIX_TIMETABLE_CSV));
  };

  const handleConfirmTimetableImport = async () => {
    if (!guardWrite("批量导入班级课表")) return;
    if (!importTargetClassId) {
      toast.error("请先选择目标班级后再确认导入");
      return;
    }
    if (!importPreview || importPreview.slots.length === 0 || importPreview.errors.length > 0) {
      toast.error("当前课表预览存在错误或为空，请修正后再导入");
      return;
    }
    setImportingTimetable(true);
    try {
      const payloadSlots = importPreview.slots.map(({ timeInferred: _inferred, ...slot }) => slot);
      const res = await bulkSaveSchoolTimetable({
        slots: payloadSlots,
        replaceClassIds: importPreview.replaceClassIds,
      });
      toast.success(`已成功导入 ${res.savedCount ?? payloadSlots.length} 节课表排课`);
      setImportDialogOpen(false);
      if (activeClass?.id) {
        await loadAll(activeClass.id, attendanceDate);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量导入课表失败");
    } finally {
      setImportingTimetable(false);
    }
  };

  const teacherNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const teacher of schoolTeachers) {
      map.set(teacher.id, teacher.displayName);
    }
    return map;
  }, [schoolTeachers]);

  const overrideBySlotId = useMemo(() => {
    const map = new Map<string, TimetableDateOverride>();
    for (const ov of overrides) {
      if (ov.baseSlotId && !map.has(ov.baseSlotId)) {
        map.set(ov.baseSlotId, ov);
      }
    }
    return map;
  }, [overrides]);

  // Load school teachers & class lesson plans when slot popover opens
  const schoolTeachersLoadedRef = useRef(false);
  useEffect(() => {
    if (isSubstituteClass) return;
    const needMeta = activePopover?.kind === "slot";
    if (!needMeta || !activeClass?.id) return;
    let cancelled = false;
    const fetchTeachersPromise = schoolTeachersLoadedRef.current
      ? Promise.resolve(null)
      : listSchoolTeachers();
    void Promise.allSettled([fetchTeachersPromise, listLessonPlans(activeClass.id)]).then(
      ([teachersRes, plansRes]) => {
        if (cancelled) return;
        if (teachersRes.status === "fulfilled" && teachersRes.value) {
          schoolTeachersLoadedRef.current = true;
          setSchoolTeachers(teachersRes.value.teachers ?? []);
        }
        if (plansRes.status === "fulfilled") {
          setLessonPlans(plansRes.value.lessonPlans ?? []);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeClass?.id, activePopover?.kind, isSubstituteClass]);

  return (
    <div className="flex flex-col gap-6">
      <Tabs
        value={activeSubTab}
        onValueChange={(v) => setActiveSubTab(v as "timetable" | "attendance" | "leaves")}
        className="w-full"
      >
        <TabsList layout="wrap" className="w-full sm:w-auto">
          <TabsTrigger value="timetable" className="min-h-9 gap-1.5 sm:min-h-0" data-testid="timetable-tab-grid">
            <CalendarDays className="size-4" />
            <span>{tn("timetable.tabGrid", "五日周课表")}</span>
          </TabsTrigger>
          <TabsTrigger value="attendance" className="min-h-9 gap-1.5 sm:min-h-0" data-testid="timetable-tab-attendance">
            <CalendarCheck className="size-4" />
            <span>{tn("timetable.tabAttendance", "进班点名考勤")}</span>
          </TabsTrigger>
          <TabsTrigger value="leaves" className="min-h-9 gap-1.5 sm:min-h-0" data-testid="timetable-tab-leaves">
            <Clock className="size-4" />
            <span>
              {tn("timetable.tabLeaves", "请假审批 ({count})", { count: pendingLeaves.length })}
            </span>
          </TabsTrigger>
        </TabsList>

        {/* 五日素纸周课表 */}
        <TabsContent value="timetable" className="mt-4 space-y-4">
          <Paper stock="paper" rules="none" seed="timetable-graph-paper" className="p-3.5 sm:p-5">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2 className="font-hand text-xl font-bold text-ink sm:text-2xl">
                  {tn("timetable.gridHeading", "{className} · 五日周课表", {
                    className: activeClass?.className ?? "班级",
                  })}
                </h2>
                <p className="text-xs text-ink-muted">
                  {tn(
                    "timetable.gridSubtitle",
                    "点击空白格原位快排，点击已有节次可直接编辑或发起定向调代课",
                  )}
                </p>
              </div>
              {/* 移动端单行紧凑工具栏（复制当天 / 互换节次 / 更多操作） */}
              <div
                className={`print:hidden sm:hidden ${
                  !isSubstituteClass ? "grid grid-cols-3 gap-2" : "flex items-center justify-end gap-2"
                }`}
                data-testid="timetable-mobile-toolbar"
              >
                {!isSubstituteClass ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-10 min-w-0 px-2 text-xs"
                      disabled={!activeClass?.id || slots.length === 0}
                      onClick={() => {
                        setCopyConflictMsg(null);
                        setCopyDayDialogOpen(true);
                      }}
                    >
                      <Copy className="size-3.5 shrink-0" />
                      <span className="truncate">{tn("timetable.copyDay", "复制当天")}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={swapMode ? "default" : "outline"}
                      className="min-h-10 min-w-0 px-2 text-xs"
                      disabled={!activeClass?.id || slots.length < 2 || swappingSlots}
                      onClick={() => {
                        setSwapMode((prev) => {
                          const next = !prev;
                          if (!next) setSwapFirstSlotId(null);
                          else setActivePopover(null);
                          return next;
                        });
                      }}
                    >
                      <ArrowLeftRight className="size-3.5 shrink-0" />
                      <span className="truncate">
                        {swapMode
                          ? tn("timetable.exitSwap", "退出互换")
                          : tn("timetable.swapSlots", "互换节次")}
                      </span>
                    </Button>
                  </>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-10 min-w-0 px-2 text-xs"
                      data-testid="timetable-more-actions-btn"
                    >
                      <span className="truncate">更多操作</span>
                      <ChevronDown className="size-3.5 shrink-0" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    <DropdownMenuItem
                      disabled={!activeClass?.id}
                      onSelect={handlePrintTimetable}
                    >
                      <Printer className="size-4" />
                      <span>{tn("timetable.print", "打印课表")}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!activeClass?.id || slots.length === 0}
                      onSelect={() => {
                        const ics = generateTimetableIcs(
                          slots.map((s) => ({
                            id: s.id,
                            dayOfWeek: s.dayOfWeek,
                            periodLabel: s.periodLabel,
                            startTime: s.startTime,
                            endTime: s.endTime,
                            subject: s.subject,
                            room: s.room,
                            className: activeClass?.className,
                          })),
                          {
                            calendarName: `${activeClass?.className ?? "班级"} 周课表`,
                            locale: "zh-CN",
                          },
                        );
                        downloadIcsFile(`timetable-${activeClass?.className ?? "class"}.ics`, ics);
                        toast.success("已导出班级周课表 (.ics)");
                      }}
                    >
                      <Download className="size-4" />
                      <span>{tn("timetable.exportIcs", "导出 .ics")}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!activeClass?.id}
                      onSelect={() => {
                        if (!activeClass?.id) return;
                        void exportClassTimetableCsv(activeClass.id)
                          .then(() => toast.success("已导出班级周课表（Excel UTF-8 CSV）"))
                          .catch((err) =>
                            toast.error(err instanceof Error ? err.message : "导出课表失败"),
                          );
                      }}
                    >
                      <Download className="size-4" />
                      <span>{tn("timetable.exportCsv", "导出 CSV")}</span>
                    </DropdownMenuItem>
                    {!isSubstituteClass ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={openTimetableImportDialog}>
                          <Upload className="size-4" />
                          <span>批量导入</span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {/* 桌面端完整直达工具栏 */}
              <div className="hidden flex-wrap items-center gap-2 print:hidden sm:flex">
                {overrides.length > 0 ? (
                  <Badge variant="secondary">本周调代课记录 {overrides.length} 条</Badge>
                ) : null}
                {!isSubstituteClass ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="timetable-copy-day-btn"
                      disabled={!activeClass?.id || slots.length === 0}
                      onClick={() => {
                        setCopyConflictMsg(null);
                        setCopyDayDialogOpen(true);
                      }}
                    >
                      <Copy className="size-4" />
                      <span>{tn("timetable.copyDay", "复制当天")}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={swapMode ? "default" : "outline"}
                      data-testid="timetable-swap-mode-btn"
                      disabled={!activeClass?.id || slots.length < 2 || swappingSlots}
                      onClick={() => {
                        setSwapMode((prev) => {
                          const next = !prev;
                          if (!next) setSwapFirstSlotId(null);
                          else setActivePopover(null);
                          return next;
                        });
                      }}
                    >
                      <ArrowLeftRight className="size-4" />
                      <span>
                        {swapMode
                          ? tn("timetable.exitSwap", "退出互换")
                          : tn("timetable.swapSlots", "互换节次")}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="timetable-date-swap-btn"
                      disabled={!activeClass?.id || slots.length < 2}
                      onClick={() => {
                        setSwapDateError(null);
                        setSwapDateA(attendanceDate || formatDateOnly());
                        setSwapDateB(attendanceDate || formatDateOnly());
                        setSwapSlotIdA(slots[0]?.id ?? "");
                        setSwapSlotIdB(slots[1]?.id ?? "");
                        setSwapReason("双师临时互换调课");
                        setSwapHandoverNote("");
                        setDateSwapDialogOpen(true);
                      }}
                    >
                      <Repeat2 className="size-4" />
                      <span>双师互换调课</span>
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="timetable-print-btn"
                  disabled={!activeClass?.id}
                  onClick={handlePrintTimetable}
                >
                  <Printer className="size-4" />
                  <span>{tn("timetable.print", "打印课表")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="timetable-export-ics-btn"
                  disabled={!activeClass?.id || slots.length === 0}
                  onClick={() => {
                    const ics = generateTimetableIcs(
                      slots.map((s) => ({
                        id: s.id,
                        dayOfWeek: s.dayOfWeek,
                        periodLabel: s.periodLabel,
                        startTime: s.startTime,
                        endTime: s.endTime,
                        subject: s.subject,
                        room: s.room,
                        className: activeClass?.className,
                      })),
                      {
                        calendarName: `${activeClass?.className ?? "班级"} 周课表`,
                        locale: "zh-CN",
                      },
                    );
                    downloadIcsFile(`timetable-${activeClass?.className ?? "class"}.ics`, ics);
                    toast.success("已导出班级周课表 (.ics)");
                  }}
                >
                  <Download className="size-4" />
                  <span>{tn("timetable.exportIcs", "导出 .ics")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="timetable-export-csv-btn"
                  disabled={!activeClass?.id}
                  onClick={() => {
                    if (!activeClass?.id) return;
                    void exportClassTimetableCsv(activeClass.id)
                      .then(() => toast.success("已导出班级周课表（Excel UTF-8 CSV）"))
                      .catch((err) =>
                        toast.error(err instanceof Error ? err.message : "导出课表失败"),
                      );
                  }}
                >
                  <Download className="size-4" />
                  <span>{tn("timetable.exportCsv", "导出 CSV")}</span>
                </Button>
                {!isSubstituteClass ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="timetable-open-import-btn"
                    onClick={openTimetableImportDialog}
                  >
                    <Upload className="size-4" />
                    <span>批量导入</span>
                  </Button>
                ) : null}
              </div>
            </div>
            {swapMode ? (
              <div
                data-testid="timetable-swap-mode-banner"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-ink-you/40 bg-ink-you/10 px-3.5 py-2 text-xs text-ink print:hidden"
              >
                <span>
                  {swapFirstSlotId
                    ? "已选中第一个节次，请点击另一个课表节次完成原子互换（自动校验教师/教室/班级冲突）。"
                    : "互换节次模式已开启：请先点击第一个要互换的课表节次。"}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setSwapMode(false);
                    setSwapFirstSlotId(null);
                  }}
                >
                  取消互换
                </Button>
              </div>
            ) : null}
            {slots.length === 0 && !isSubstituteClass ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="timetable-empty-guide"
                data-testid="timetable-empty-inline-guide"
                className="mb-4 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-ink-soft"
              >
                <span>
                  当前班级尚未排课：直接点击下方网格中的任意空白格即可原位快排，或点击右上角「批量导入课表」一键导入全周课表。
                </span>
              </Paper>
            ) : null}

            {/* 移动端单日课表视图（<640px） */}
            <div className="space-y-3 sm:hidden" data-testid="timetable-mobile-single-day">
              <div
                role="tablist"
                aria-label="星期切换"
                data-testid="timetable-mobile-day-switcher"
                className="grid grid-cols-5 gap-1 rounded-md border border-line-soft bg-paper-shade/50 p-1"
              >
                {WEEKDAYS.map((d) => {
                  const isActiveDay = mobileSelectedDay === d.key;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      role="tab"
                      aria-selected={isActiveDay}
                      data-testid={`timetable-mobile-day-${d.key}`}
                      onClick={() => setMobileSelectedDay(d.key)}
                      className={`min-h-9 rounded-sm text-xs transition-colors ${
                        isActiveDay
                          ? "border border-marker bg-marker font-bold text-primary-foreground shadow-xs"
                          : "font-medium text-ink-muted hover:bg-paper/70 hover:text-ink"
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2.5" data-testid="timetable-mobile-day-list">
                {(() => {
                  const selectedDayObj =
                    WEEKDAYS.find((d) => d.key === mobileSelectedDay) ?? WEEKDAYS[0];
                  return displayPeriods.map((p) => {
                    const cellKey = buildTimetableCellKey(selectedDayObj.key, p.label);
                    const slot = slotByCellKey.get(cellKey);
                    const ov = slot ? overrideBySlotId.get(slot.id) : undefined;
                    const ovSummary = ov ? formatTimetableOverrideSummary(ov) : null;
                    return (
                      <div
                        key={`mobile-${cellKey}`}
                        className="grid grid-cols-[88px_1fr] items-stretch gap-2.5"
                      >
                        <div className="flex flex-col items-center justify-center rounded-md border border-line-soft bg-paper/75 px-2 py-2 text-center">
                          <span className="font-hand text-xs font-bold text-ink">{p.label}</span>
                          <span className="mt-0.5 font-mono text-xs tabular-nums text-ink-muted">
                            {p.start}-{p.end}
                          </span>
                        </div>
                        <div className="min-w-0 overflow-hidden">
                          {slot ? (
                            <Button
                              type="button"
                              variant="ghost"
                              data-testid={`timetable-mobile-slot-${slot.id}`}
                              title={ovSummary?.tooltip}
                              aria-expanded={
                                activePopover?.kind === "slot" && activePopover.slot.id === slot.id
                              }
                              onClick={(e) => {
                                if (isSubstituteClass) {
                                  if (ov?.overrideType === "substitute") {
                                    handleOpenHandoverPack(ov.id);
                                  }
                                  return;
                                }
                                if (swapMode) {
                                  void handleSwapSlotSelect(slot);
                                  return;
                                }
                                popoverAnchorRef.current = e.currentTarget;
                                setActivePopover((prev) =>
                                  prev?.kind === "slot" && prev.slot.id === slot.id
                                    ? null
                                    : {
                                        kind: "slot",
                                        slot,
                                        dayLabel: selectedDayObj.label,
                                        periodLabel: p.label,
                                      },
                                );
                              }}
                              className={`relative min-h-[68px] h-auto w-full flex-col items-stretch justify-center gap-1 overflow-hidden rounded-md border border-line bg-paper p-3 text-left font-normal whitespace-normal transition-colors hover:bg-paper-shade/50 ${
                                swapFirstSlotId === slot.id
                                  ? "ring-2 ring-ink-you bg-ink-you/10"
                                  : swapMode
                                    ? "ring-1 ring-dashed ring-ink-you/50"
                                    : ""
                              }`}
                            >
                              <Pencil className="pointer-events-none absolute top-2.5 right-2.5 size-3.5 text-ink-muted" />
                              <div className="min-w-0 pr-6">
                                <span className="block break-words line-clamp-2 font-hand text-sm font-bold leading-snug text-ink">
                                  {slot.subject}
                                </span>
                                <p className="mt-0.5 truncate text-xs text-ink-muted">
                                  {slot.room || "本班教室"}
                                </p>
                              </div>
                              {ovSummary ? (
                                <Badge
                                  disableInk
                                  variant="outline"
                                  size="sm"
                                  title={ovSummary.tooltip}
                                  className={`h-5 w-fit max-w-full px-1.5 font-sans text-xs font-semibold leading-none ${
                                    ovSummary.isCancelled
                                      ? "border-check-no/60 bg-slip text-check-no dark:border-red/60 dark:bg-slip dark:text-red"
                                      : "border-orange-text/60 bg-slip text-orange-text dark:border-orange-text/60 dark:bg-slip dark:text-orange-text"
                                  }`}
                                >
                                  <span className="truncate">{ovSummary.label}</span>
                                </Badge>
                              ) : null}
                            </Button>
                          ) : !isSubstituteClass ? (
                            <Button
                              type="button"
                              variant="ghost"
                              data-testid={`timetable-mobile-empty-${selectedDayObj.key}-${p.label}`}
                              aria-expanded={
                                activePopover?.kind === "quick" &&
                                activePopover.dayKey === selectedDayObj.key &&
                                activePopover.periodLabel === p.label
                              }
                              onClick={(e) => {
                                popoverAnchorRef.current = e.currentTarget;
                                setActivePopover((prev) =>
                                  prev?.kind === "quick" &&
                                  prev.dayKey === selectedDayObj.key &&
                                  prev.periodLabel === p.label
                                    ? null
                                    : {
                                        kind: "quick",
                                        dayKey: selectedDayObj.key,
                                        dayLabel: selectedDayObj.label,
                                        periodLabel: p.label,
                                        start: p.start,
                                        end: p.end,
                                      },
                                );
                              }}
                              className="min-h-11 h-auto w-full justify-center rounded-md border border-dashed border-line bg-paper/60 px-3 py-2 font-sans text-xs font-medium text-ink-muted hover:bg-paper hover:text-ink"
                            >
                              + 原位排课
                            </Button>
                          ) : (
                            <div className="flex min-h-11 w-full items-center justify-center rounded-md border border-dashed border-line-soft text-xs text-ink-muted">
                              —
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>

            {/* 桌面端完整五日周课表网格（>=640px） */}
            <div className="hidden sm:block">
            <ScrollCueContainer
              direction="horizontal"
              showHorizontalHint
              hintLabel="左右滑动查看完整课表"
            >
              <div className="grid min-w-[680px] grid-cols-6 gap-2" data-testid="timetable-weekly-grid">
                <div className="p-2 text-center font-hand text-xs font-bold text-ink-muted">
                  节次 / 星期
                </div>
                {WEEKDAYS.map((d) => (
                  <div
                    key={d.key}
                    className="rounded-sm border border-line-soft bg-paper/80 p-2 text-center font-hand text-sm font-bold text-ink"
                  >
                    {d.label}
                  </div>
                ))}

                {displayPeriods.map((p) => (
                  <div key={p.key} className="contents">
                    <div className="flex flex-col justify-center rounded-sm border border-line-soft bg-paper/70 p-2 text-center">
                      <span className="font-hand text-xs font-bold text-ink">{p.label}</span>
                      <span className="font-mono text-xs tabular-nums text-ink-muted">
                        {p.start}-{p.end}
                      </span>
                    </div>
                    {WEEKDAYS.map((d) => {
                      const cellKey = buildTimetableCellKey(d.key, p.label);
                      const slot = slotByCellKey.get(cellKey);
                      const ov = slot ? overrideBySlotId.get(slot.id) : undefined;
                      const ovSummary = ov ? formatTimetableOverrideSummary(ov) : null;
                      return (
                        <div
                          key={cellKey}
                          className="min-h-20 min-w-0 overflow-hidden rounded-sm border border-line-soft bg-paper/85 p-2"
                        >
                          {slot ? (
                            <Button
                              type="button"
                              variant="ghost"
                              data-testid={`timetable-slot-${slot.id}`}
                              title={ovSummary?.tooltip}
                              aria-expanded={
                                activePopover?.kind === "slot" && activePopover.slot.id === slot.id
                              }
                              onClick={(e) => {
                                if (isSubstituteClass) {
                                  if (ov?.overrideType === "substitute") {
                                    handleOpenHandoverPack(ov.id);
                                  }
                                  return;
                                }
                                if (swapMode) {
                                  void handleSwapSlotSelect(slot);
                                  return;
                                }
                                popoverAnchorRef.current = e.currentTarget;
                                setActivePopover((prev) =>
                                  prev?.kind === "slot" && prev.slot.id === slot.id
                                    ? null
                                    : {
                                        kind: "slot",
                                        slot,
                                        dayLabel: d.label,
                                        periodLabel: p.label,
                                      },
                                );
                              }}
                              className={`size-full h-auto min-w-0 flex-col items-stretch justify-between gap-1 overflow-hidden rounded-sm p-0.5 text-left font-normal whitespace-normal transition-colors hover:bg-paper-shade/50 ${
                                swapFirstSlotId === slot.id
                                  ? "ring-2 ring-ink-you bg-ink-you/10"
                                  : swapMode
                                    ? "ring-1 ring-dashed ring-ink-you/50"
                                    : ""
                              }`}
                            >
                              <div className="flex w-full min-w-0 items-start justify-between gap-1">
                                <span className="min-w-0 flex-1 break-words line-clamp-2 font-hand text-sm font-bold text-ink">
                                  {slot.subject}
                                </span>
                                <Pencil className="size-3 shrink-0 text-ink-muted" />
                              </div>
                              <p className="w-full truncate text-xs text-ink-muted">
                                {slot.room || "本班教室"}
                              </p>
                              {ovSummary ? (
                                <Badge
                                  disableInk
                                  variant="outline"
                                  size="sm"
                                  title={ovSummary.tooltip}
                                  data-testid={`timetable-slot-override-badge-${slot.id}`}
                                  className={`h-5 w-fit max-w-full px-1.5 font-sans text-xs font-semibold leading-none ${
                                    ovSummary.isCancelled
                                      ? "border-check-no/60 bg-slip text-check-no dark:border-red/60 dark:bg-slip dark:text-red"
                                      : "border-orange-text/60 bg-slip text-orange-text dark:border-orange-text/60 dark:bg-slip dark:text-orange-text"
                                  }`}
                                >
                                  <span className="truncate">{ovSummary.label}</span>
                                </Badge>
                              ) : null}
                            </Button>
                          ) : !isSubstituteClass ? (
                            <Button
                              type="button"
                              variant="ghost"
                              data-testid={`timetable-empty-${d.key}-${p.label}`}
                              aria-expanded={
                                activePopover?.kind === "quick" &&
                                activePopover.dayKey === d.key &&
                                activePopover.periodLabel === p.label
                              }
                              onClick={(e) => {
                                popoverAnchorRef.current = e.currentTarget;
                                setActivePopover((prev) =>
                                  prev?.kind === "quick" &&
                                  prev.dayKey === d.key &&
                                  prev.periodLabel === p.label
                                    ? null
                                    : {
                                        kind: "quick",
                                        dayKey: d.key,
                                        dayLabel: d.label,
                                        periodLabel: p.label,
                                        start: p.start,
                                        end: p.end,
                                      },
                                );
                              }}
                              className="size-full min-h-10 h-auto justify-center px-1 py-2 font-sans text-xs font-normal text-ink-muted hover:bg-paper-shade/40 hover:text-ink"
                            >
                              + 原位排课
                            </Button>
                          ) : (
                            <div className="flex size-full min-h-10 items-center justify-center text-xs text-ink-muted">
                              —
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </ScrollCueContainer>
            </div>

            {/* 网格外单例受控 Popover + 虚拟锚点委托，彻底消除 50+ 单元格预挂载弹层开销 */}
            <Popover
              open={Boolean(activePopover)}
              onOpenChange={(open) => {
                if (!open) setActivePopover(null);
              }}
            >
              <PopoverAnchor virtualRef={popoverAnchorRef} />
              {activePopover ? (
                <PopoverContent
                  collisionPadding={12}
                  className={
                    activePopover.kind === "slot"
                      ? "w-72 p-3.5"
                      : "w-64 p-3.5"
                  }
                  data-testid={
                    activePopover.kind === "slot"
                      ? `timetable-slot-popover-${activePopover.slot.id}`
                      : `timetable-quick-popover-${activePopover.dayKey}-${activePopover.periodLabel}`
                  }
                >
                  <TimetableCellPopoverForm
                    key={
                      activePopover.kind === "slot"
                        ? `slot-${activePopover.slot.id}`
                        : `quick-${activePopover.dayKey}-${activePopover.periodLabel}`
                    }
                    target={activePopover}
                    defaultSubject={activeClass?.subject || "数学"}
                    existingOverride={
                      activePopover.kind === "slot"
                        ? overrideBySlotId.get(activePopover.slot.id)
                        : undefined
                    }
                    onOpenHandoverPack={handleOpenHandoverPack}
                    onOpenEditDialog={setEditSlotDialogTarget}
                    onOpenOverrideDialog={setOverrideDialogTarget}
                    onSaveQuickSlot={handleSaveSlot}
                    onClose={handleClosePopover}
                  />
                </PopoverContent>
              ) : null}
            </Popover>

            <TimetableEditSlotDialog
              target={editSlotDialogTarget}
              onClose={() => setEditSlotDialogTarget(null)}
              onUpdateSlot={handleUpdateSlot}
              onDeleteSlot={handleDeleteSlot}
            />

            <TimetableOverrideDialog
              target={overrideDialogTarget}
              schoolTeachers={schoolTeachers}
              lessonPlans={lessonPlans}
              onClose={() => setOverrideDialogTarget(null)}
              onCreateOverride={handleCreateOverride}
            />

            {/* 宽幅居中弹窗：单日/跨日双师原子互换调课 */}
            <Dialog open={dateSwapDialogOpen} onOpenChange={setDateSwapDialogOpen}>
              <DialogContent className="max-w-3xl" data-testid="timetable-date-swap-dialog">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Repeat2 className="size-4 text-blue" />
                    <span>双师原子互换调课</span>
                  </DialogTitle>
                  <DialogDescription>
                    在单事务内原子互换两节课程的时间与节次，自动排除互换双方原占位并执行全校三维（教师 / 班级 / 教室）防冲突校验。
                  </DialogDescription>
                </DialogHeader>

                {(() => {
                  const slotAObj = slots.find((s) => s.id === swapSlotIdA) ?? null;
                  const slotBObj = slots.find((s) => s.id === swapSlotIdB) ?? null;
                  return (
                    <div className="space-y-4 py-2">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {/* 课程 A */}
                        <div className="space-y-2.5 rounded-md border border-line bg-paper-dim/40 p-3">
                          <p className="font-hand text-sm font-bold text-ink">课程 A</p>
                          <div className="space-y-1">
                            <Label htmlFor="swap-date-a" className="text-xs">
                              调课日期 A
                            </Label>
                            <Input
                              id="swap-date-a"
                              type="date"
                              data-testid="timetable-date-swap-date-a"
                              value={swapDateA}
                              onChange={(e) => setSwapDateA(e.target.value)}
                              className="h-9 text-sm"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">选择节次 A</Label>
                            <Select value={swapSlotIdA} onValueChange={setSwapSlotIdA}>
                              <SelectTrigger data-testid="timetable-date-swap-slot-a">
                                <SelectValue placeholder="请选择课程 A 节次" />
                              </SelectTrigger>
                              <SelectContent>
                                {slots.map((s) => (
                                  <SelectItem key={s.id} value={s.id}>
                                    {WEEKDAY_LABEL_MAP[s.dayOfWeek]} {s.periodLabel}（{s.startTime}-
                                    {s.endTime}）· {s.subject}
                                    {s.teacherName ? ` · ${s.teacherName}` : ""}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>

                        {/* 课程 B */}
                        <div className="space-y-2.5 rounded-md border border-line bg-paper-dim/40 p-3">
                          <p className="font-hand text-sm font-bold text-ink">课程 B</p>
                          <div className="space-y-1">
                            <Label htmlFor="swap-date-b" className="text-xs">
                              调课日期 B
                            </Label>
                            <Input
                              id="swap-date-b"
                              type="date"
                              data-testid="timetable-date-swap-date-b"
                              value={swapDateB}
                              onChange={(e) => setSwapDateB(e.target.value)}
                              className="h-9 text-sm"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">选择节次 B</Label>
                            <Select value={swapSlotIdB} onValueChange={setSwapSlotIdB}>
                              <SelectTrigger data-testid="timetable-date-swap-slot-b">
                                <SelectValue placeholder="请选择课程 B 节次" />
                              </SelectTrigger>
                              <SelectContent>
                                {slots.map((s) => (
                                  <SelectItem key={s.id} value={s.id}>
                                    {WEEKDAY_LABEL_MAP[s.dayOfWeek]} {s.periodLabel}（{s.startTime}-
                                    {s.endTime}）· {s.subject}
                                    {s.teacherName ? ` · ${s.teacherName}` : ""}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>

                      {/* 互换前后对比预览 */}
                      {slotAObj && slotBObj ? (
                        <div
                          className="rounded-md border border-blue/30 bg-blue/5 p-3 text-xs"
                          data-testid="timetable-date-swap-preview"
                        >
                          <p className="mb-2 font-bold text-ink">互换前后预览</p>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="rounded border border-line-soft bg-paper p-2.5">
                              <p className="font-medium text-ink-muted">互换前</p>
                              <p className="mt-1 text-ink">
                                • {swapDateA} {slotAObj.periodLabel}（{slotAObj.startTime}-
                                {slotAObj.endTime}）：<strong>{slotAObj.subject}</strong>
                                {slotAObj.teacherName ? `（${slotAObj.teacherName}）` : ""}
                              </p>
                              <p className="mt-1 text-ink">
                                • {swapDateB} {slotBObj.periodLabel}（{slotBObj.startTime}-
                                {slotBObj.endTime}）：<strong>{slotBObj.subject}</strong>
                                {slotBObj.teacherName ? `（${slotBObj.teacherName}）` : ""}
                              </p>
                            </div>
                            <div className="rounded border border-green/40 bg-paper p-2.5">
                              <p className="font-medium text-green">互换后（原子写入两条调课记录）</p>
                              <p className="mt-1 text-ink">
                                • {swapDateA} {slotAObj.periodLabel}（{slotAObj.startTime}-
                                {slotAObj.endTime}）：<strong>{slotBObj.subject}</strong>
                                {slotBObj.teacherName ? `（${slotBObj.teacherName}）` : ""}
                              </p>
                              <p className="mt-1 text-ink">
                                • {swapDateB} {slotBObj.periodLabel}（{slotBObj.startTime}-
                                {slotBObj.endTime}）：<strong>{slotAObj.subject}</strong>
                                {slotAObj.teacherName ? `（${slotAObj.teacherName}）` : ""}
                              </p>
                            </div>
                          </div>
                        </div>
                      ) : null}

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label htmlFor="swap-reason-input" className="text-xs">
                            调课原因
                          </Label>
                          <Input
                            id="swap-reason-input"
                            data-testid="timetable-date-swap-reason"
                            value={swapReason}
                            onChange={(e) => setSwapReason(e.target.value)}
                            placeholder="例如：外出教研、公开课调换"
                            className="h-9 text-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="swap-note-input" className="text-xs">
                            补充交接备注（可选）
                          </Label>
                          <Input
                            id="swap-note-input"
                            value={swapHandoverNote}
                            onChange={(e) => setSwapHandoverNote(e.target.value)}
                            placeholder="例如：教室设备已提前调试"
                            className="h-9 text-sm"
                          />
                        </div>
                      </div>

                      {swapDateError ? (
                        <div
                          className="flex items-start gap-2 rounded-md border border-red/40 bg-red/10 p-3 text-xs text-red"
                          data-testid="timetable-date-swap-conflict-error"
                        >
                          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                          <span>{swapDateError}</span>
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDateSwapDialogOpen(false)}
                    disabled={swappingDateOverrides}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    data-testid="timetable-date-swap-submit-btn"
                    disabled={
                      swappingDateOverrides ||
                      !activeClass?.id ||
                      !swapSlotIdA ||
                      !swapSlotIdB ||
                      (swapDateA === swapDateB && swapSlotIdA === swapSlotIdB)
                    }
                    onClick={async () => {
                      if (!activeClass?.id || !guardWrite("双师原子互换调课")) return;
                      setSwappingDateOverrides(true);
                      setSwapDateError(null);
                      try {
                        await swapTimetableDateOverrides({
                          slotA: {
                            classId: activeClass.id,
                            baseSlotId: swapSlotIdA,
                            overrideDate: swapDateA,
                          },
                          slotB: {
                            classId: activeClass.id,
                            baseSlotId: swapSlotIdB,
                            overrideDate: swapDateB,
                          },
                          reason: swapReason.trim() || "双师临时互换调课",
                          handoverNote: swapHandoverNote.trim() || undefined,
                        });
                        toast.success("双师原子互换调课成功，已同步通知相关师生与家长");
                        setDateSwapDialogOpen(false);
                        await loadAll(activeClass.id, attendanceDate);
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : "双师互换调课失败";
                        setSwapDateError(msg);
                        toast.error(msg);
                      } finally {
                        setSwappingDateOverrides(false);
                      }
                    }}
                  >
                    <Repeat2 className="size-4" />
                    <span>{swappingDateOverrides ? "原子互换中..." : "确认双师原子互换"}</span>
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {overrides.length > 0 ? (
              <div className="mt-4 space-y-2 border-t border-line-soft pt-3">
                <p className="font-hand text-xs font-bold text-ink">近期调代课 / 停课批注</p>
                <div className="flex flex-wrap gap-2">
                  {overrides.map((ov) => (
                    <Badge key={ov.id} variant="outline" className="gap-1.5 py-1">
                      <span>
                        {ov.overrideDate} · {ov.periodLabel} {ov.subject}
                        {ov.teacherName ? `（代课：${ov.teacherName}）` : ""} ·{" "}
                        {ov.overrideType === "cancelled"
                          ? "停课"
                          : ov.overrideType === "substitute"
                            ? "代课"
                            : "调课"}
                        ：{ov.reason}
                      </span>
                      {ov.overrideType === "substitute" ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="h-5 px-1.5 text-xs"
                          data-testid={`open-handover-pack-${ov.id}`}
                          onClick={() => handleOpenHandoverPack(ov.id)}
                        >
                          <BookOpen className="size-3" />
                          <span>交接包</span>
                        </Button>
                      ) : null}
                      {!isSubstituteClass ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="size-4 p-0"
                          aria-label="撤销调课记录"
                          onClick={() => {
                            if (!guardWrite("撤销调课记录")) return;
                            void deleteTimetableOverride(ov.id).then(() => {
                              setOverrides((prev) => prev.filter((item) => item.id !== ov.id));
                              toast.success("已撤销调课记录");
                            });
                          }}
                        >
                          <X className="size-3" />
                        </Button>
                      ) : null}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </Paper>
        </TabsContent>

        {/* 进班点名考勤区 */}
        <TabsContent value="attendance" className="mt-4">
          <Paper stock="paper" rules="none" seed="attendance-rollcall-paper" className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">进班点名考勤台账</h3>
                <p className="text-xs text-ink-muted">
                  一键全勤或逐位切换出勤/迟到/请假/缺勤印章
                  {dayAttendanceSlots.length === 0 ? (
                    <span className="ml-2 text-ink-soft">（当日暂无排课，已自动回落为全天汇总）</span>
                  ) : selectedAttendanceSlot?.isCancelled ? (
                    <span className="ml-2 text-red">（该节已标记停课）</span>
                  ) : null}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={attendanceDate}
                  onChange={(e) => setAttendanceDate(e.target.value)}
                  className="w-40 tabular-nums"
                />
                <Select
                  value={selectedAttendanceSlotId || ALL_DAY_ATTENDANCE_SLOT}
                  onValueChange={(val) =>
                    void handleSelectAttendanceSlot(val === ALL_DAY_ATTENDANCE_SLOT ? "" : val)
                  }
                >
                  <SelectTrigger
                    data-testid="attendance-slot-select"
                    className="w-64 max-w-full tabular-nums"
                    aria-label="选择点名课节"
                  >
                    <SelectValue placeholder="全天汇总" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      value={ALL_DAY_ATTENDANCE_SLOT}
                      data-testid="attendance-slot-option-all-day"
                    >
                      全天汇总
                    </SelectItem>
                    {dayAttendanceSlots.map((opt) => (
                      <SelectItem
                        key={opt.slotId}
                        value={opt.slotId}
                        data-testid={`attendance-slot-option-${opt.slotId}`}
                        className="tabular-nums"
                      >
                        {opt.displayLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="attendance-export-csv-btn"
                  disabled={!activeClass?.id}
                  onClick={() => {
                    if (!activeClass?.id) return;
                    void exportClassAttendanceCsv(activeClass.id, {
                      date: attendanceDate,
                      ...(selectedAttendanceSlotId
                        ? { timetableSlotId: selectedAttendanceSlotId }
                        : {}),
                    })
                      .then(() =>
                        toast.success(
                          selectedAttendanceSlot
                            ? `已导出 ${selectedAttendanceSlot.periodLabel} 考勤明细（Excel UTF-8 CSV）`
                            : "已导出考勤明细（Excel UTF-8 CSV）",
                        ),
                      )
                      .catch((err) =>
                        toast.error(err instanceof Error ? err.message : "导出考勤失败"),
                      );
                  }}
                >
                  <Download className="size-4" />
                  <span>导出考勤 CSV</span>
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={handleMarkAllPresent}>
                  <CheckCheck className="size-4" />
                  <span>一键全勤</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingAttendance}
                  onClick={() => void handleSubmitAttendance()}
                >
                  {savingAttendance ? "提交中..." : "提交点名"}
                </Button>
              </div>
            </div>

            <Separator className="my-4" />

            {!attendanceData || rollCallEntries.length === 0 ? (
              <Empty seed="attendance-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="cup" size={56} />
                  <EmptyTitle>暂无点名名单</EmptyTitle>
                  <EmptyDescription>请先在班级花名册中添加学生，再开启进班点名。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {rollCallEntries.map((entry) => (
                  <AttendanceStudentCard
                    key={entry.studentId}
                    studentId={entry.studentId}
                    studentName={entry.studentName}
                    currentStatus={attendanceDraft[entry.studentId] ?? entry.status}
                    onSelectStatus={handleSelectAttendanceStatus}
                  />
                ))}
              </div>
            )}
          </Paper>
        </TabsContent>

        {/* 家长请假审批队列（单点生效 + 5 秒撤销窗口 + 批量一键审批） */}
        <TabsContent value="leaves" className="mt-4">
          <Paper stock="paper" rules="none" seed="leave-queue-paper" className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">家长请假审批队列</h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  点击批准或驳回立即生效，5 秒内可在提示条点击「撤销」恢复待审状态；批准后自动联动当日考勤。
                </p>
              </div>
              {pendingLeaves.length > 0 ? (
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-testid="leave-batch-toolbar"
                >
                  <label className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs font-medium text-ink">
                    <Checkbox
                      checked={allPendingSelected}
                      aria-label="全选待审请假"
                      data-testid="leave-select-all-checkbox"
                      onCheckedChange={(checked) => toggleSelectAllPendingLeaves(checked === true)}
                    />
                    <span>全选待审 ({pendingLeaves.length})</span>
                  </label>
                  {selectedPendingLeaves.length > 0 ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-red"
                        data-testid="leave-batch-reject-btn"
                        onClick={() => enqueueLeaveDecision(selectedPendingLeaves, "rejected")}
                      >
                        <X className="size-3.5" />
                        <span>批量驳回 ({selectedPendingLeaves.length})</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        data-testid="leave-batch-approve-btn"
                        onClick={() => enqueueLeaveDecision(selectedPendingLeaves, "approved")}
                      >
                        <Check className="size-3.5" />
                        <span>批量批准 ({selectedPendingLeaves.length})</span>
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            <Separator className="my-4" />

            {leaveRequests.length === 0 ? (
              <Empty seed="leaves-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="leaf" size={56} />
                  <EmptyTitle>当前暂无家长请假申请</EmptyTitle>
                  <EmptyDescription>家长端发起请假后，请假便签会实时出现在此队列中。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {leaveRequests.map((req) => {
                  const isPending = req.status === "pending";
                  const isSelected = selectedLeaveIds.includes(req.id);
                  return (
                    <IndexCard
                      key={req.id}
                      seed={`leave-${req.id}`}
                      rules="none"
                      hole
                      className={isSelected ? "ring-2 ring-ink-you/60" : ""}
                    >
                      <IndexCardHeader className="pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {isPending ? (
                              <Checkbox
                                checked={isSelected}
                                aria-label={`勾选 ${req.studentName} 的请假申请`}
                                data-testid={`leave-checkbox-${req.id}`}
                                onCheckedChange={(checked) =>
                                  toggleLeaveSelection(req.id, checked === true)
                                }
                              />
                            ) : null}
                            <IndexCardTitle className="font-hand text-base font-bold text-ink">
                              {req.studentName} · 请假条
                            </IndexCardTitle>
                          </div>
                          <Badge
                            disableInk
                            variant="outline"
                            data-testid={`leave-status-badge-${req.id}`}
                            className={`h-6 shrink-0 px-2.5 font-sans text-xs font-semibold leading-none ${
                              req.status === "approved"
                                ? "border-check-ink/45 bg-green/10 text-check-ink dark:border-green/55 dark:bg-green/15 dark:text-green"
                                : req.status === "rejected"
                                  ? "border-check-no/45 bg-red/10 text-check-no dark:border-red/55 dark:bg-red/15 dark:text-red"
                                  : "border-ink-you/45 bg-ink-you/10 text-ink-you dark:border-ink-you/55 dark:bg-ink-you/15 dark:text-ink-you"
                            }`}
                          >
                            {req.status === "approved"
                              ? "已批准"
                              : req.status === "rejected"
                                ? "已驳回"
                                : "待审批"}
                          </Badge>
                        </div>
                      </IndexCardHeader>
                      <IndexCardContent className="space-y-1 text-xs text-ink-soft">
                        <p>
                          时段：{req.startDate} 至 {req.endDate}
                        </p>
                        <p>事由：{req.reason}</p>
                      </IndexCardContent>
                      {isPending ? (
                        <IndexCardFooter className="flex items-center justify-end gap-2 pt-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-red"
                            data-testid={`leave-reject-${req.id}`}
                            onClick={() => enqueueLeaveDecision([req], "rejected")}
                          >
                            <X className="size-3.5" />
                            <span>驳回</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            data-testid={`leave-approve-${req.id}`}
                            onClick={() => enqueueLeaveDecision([req], "approved")}
                          >
                            <Check className="size-3.5" />
                            <span>批准请假</span>
                          </Button>
                        </IndexCardFooter>
                      ) : null}
                    </IndexCard>
                  );
                })}
              </div>
            )}
          </Paper>
        </TabsContent>
      </Tabs>

      {/* 二维矩阵 / 长表批量导入课表主工作区二级视图（强制显式选班 + 超 10 节外推核对 + 学科任课教师映射） */}
      <WorkspacePageView
        open={importDialogOpen}
        onClose={() => setImportDialogOpen(false)}
        subviewId="timetable-import"
        data-testid="timetable-import-dialog"
        breadcrumbLabel="批量导入班级课表"
        title="批量导入班级课表（二维矩阵 / 长表）"
        description="支持上传 .xlsx / .csv 或粘贴二维矩阵课表；第 11 节及以后若未填时间段将自动按上一节结束时间顺延推算，导入前可按学科核对任课教师。"
        icon={<FileSpreadsheet className="size-5 text-ink" />}
        isDirty={Boolean(importPasteText.trim() || importFileName)}
        dirtyConfirmTitle="放弃尚未提交的课表导入？"
        dirtyConfirmDescription="当前已解析或粘贴的课表草稿尚未导入，离开后将不会保存。"
      >
        <Paper
          stock="paper"
          seed="timetable-import-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
        >
          <div className="space-y-4">
            {/* 强制显式选择目标班级（禁止静默兜底 classes[0]） */}
            <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3">
              <Label className="text-xs font-bold text-ink">目标班级（必选，确认后整班覆盖）</Label>
              <Select
                value={importTargetClassId}
                onValueChange={(val) => {
                  setImportTargetClassId(val);
                  setSubjectTeacherAssignments({});
                }}
              >
                <SelectTrigger data-testid="timetable-import-class-select">
                  <SelectValue placeholder="请选择目标班级" />
                </SelectTrigger>
                <SelectContent>
                  {classes.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.className}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!importTargetClassId ? (
                <p
                  className="text-xs text-red"
                  data-testid="timetable-import-class-required-hint"
                >
                  请先显式选择目标班级；未选择目标班级前无法执行整班课表导入。
                </p>
              ) : null}
            </div>

            {/* 上传文件或粘贴矩阵文本 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/75 p-3">
                <Label htmlFor="tt-import-file" className="text-xs">
                  方式一：上传课表文件（.xlsx / .csv）
                </Label>
                <Input
                  id="tt-import-file"
                  type="file"
                  accept=".xlsx,.csv,.tsv,.txt"
                  onChange={(e) => void handleImportFileChange(e.target.files?.[0] ?? null)}
                />
                {importFileName ? (
                  <p className="truncate text-xs text-ink-muted">已载入文件：{importFileName}</p>
                ) : null}
              </div>

              <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/75 p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="tt-import-paste" className="text-xs">
                    方式二：粘贴二维矩阵 / CSV 课表
                  </Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    data-testid="timetable-import-sample-btn"
                    onClick={handleFillSampleMatrix}
                  >
                    填充 12 节示例
                  </Button>
                </div>
                <Textarea
                  id="tt-import-paste"
                  ref={importTextareaScrollCue.ref}
                  rows={4}
                  value={importPasteText}
                  data-testid="timetable-import-textarea"
                  onChange={(e) => handleImportPasteChange(e.target.value)}
                  placeholder="例如：节次,周一,周二,周三,周四,周五&#10;第1节,语文,数学,英语,物理,数学"
                  {...importTextareaScrollCue.scrollCueProps}
                  className={[
                    importTextareaScrollCue.scrollCueProps.className,
                    "max-h-32 overflow-y-auto font-mono text-xs",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
              </div>
            </div>

            {/* 解析错误列表 */}
            {importPreview && importPreview.errors.length > 0 ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="tt-import-errors"
                data-testid="timetable-import-errors"
                className="space-y-1.5 border-red/40 p-3"
              >
                <p className="flex items-center gap-1.5 font-hand text-sm font-bold text-red">
                  <AlertTriangle className="size-4" />
                  <span>解析发现 {importPreview.errors.length} 项待修正问题</span>
                </p>
                <ul className="list-disc space-y-1 pl-5 text-xs text-ink-soft">
                  {importPreview.errors.map((err, idx) => (
                    <li key={`${err.code}-${err.row}-${idx}`}>{err.message}</li>
                  ))}
                </ul>
              </Paper>
            ) : null}

            {/* 超 10 节自动外推时段核对提示 */}
            {importPreview && importPreview.inferredPeriods.length > 0 ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="tt-import-inferred-periods"
                data-testid="timetable-import-inferred-notice"
                className="space-y-1.5 border-ink-you/40 p-3"
              >
                <p className="font-hand text-sm font-bold text-ink">
                  已为超出 10 节的无时间段行自动推算作息（课间 10 分钟 / 课时 45 分钟），请核对：
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {importPreview.inferredPeriods.map((item) => (
                    <Badge key={`${item.row}-${item.periodLabel}`} variant="secondary" className="text-xs">
                      {item.periodLabel}：{item.startTime}-{item.endTime}
                    </Badge>
                  ))}
                </div>
              </Paper>
            ) : null}

            {/* 学科 -> 任课教师映射预览 */}
            {importPreview && importPreview.subjects.length > 0 ? (
              <div
                className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
                data-testid="timetable-subject-teacher-map"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-hand text-sm font-bold text-ink">
                      学科-任课教师映射预览（共 {importPreview.subjects.length} 科）
                    </p>
                    <p className="text-xs text-ink-muted">
                      默认优先匹配本班或本校历史排课记录，无匹配时回退至班主任；修改后实时更新待提交排课。
                    </p>
                  </div>
                  <Badge variant="outline" className="tabular-nums text-xs">
                    预计导入 {importPreview.slots.length} 节
                  </Badge>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {importPreview.subjects.map((subject) => {
                    const entry = subjectTeacherAssignments[subject] ?? {
                      teacherUserId: importTargetClass?.homeroomTeacherId ?? "",
                      source: "unassigned" as SubjectTeacherMatchSource,
                    };
                    const sourceLabel =
                      entry.source === "class_history"
                        ? "匹配本班排课"
                        : entry.source === "school_history"
                          ? "匹配本校排课"
                          : entry.source === "homeroom_fallback"
                            ? "默认班主任（无历史匹配）"
                            : entry.source === "manual"
                              ? "已手动指定"
                              : "未指定教师";
                    return (
                      <div
                        key={subject}
                        className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper/85 p-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-hand text-sm font-bold text-ink">{subject}</p>
                          <p className="text-xs text-ink-muted">{sourceLabel}</p>
                        </div>
                        <Select
                          value={entry.teacherUserId || "__unassigned__"}
                          onValueChange={(val) => {
                            const nextTeacherId = val === "__unassigned__" ? "" : val;
                            setSubjectTeacherAssignments((prev) => ({
                              ...prev,
                              [subject]: {
                                teacherUserId: nextTeacherId,
                                source: "manual",
                              },
                            }));
                          }}
                        >
                          <SelectTrigger
                            className="h-8 w-36 shrink-0 text-xs"
                            data-testid={`subject-teacher-select-${subject}`}
                          >
                            <SelectValue placeholder="选择任课教师" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__unassigned__">暂不指定</SelectItem>
                            {schoolTeachers.map((t) => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.displayName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* 排课明细预览（前 20 条） */}
            {importPreview && importPreview.slots.length > 0 ? (
              <ScrollCueContainer
                direction="vertical"
                className="rounded-sm border border-line-soft bg-paper/80"
                viewportClassName="max-h-48 p-2.5"
              >
                <p className="mb-2 text-xs font-medium text-ink-muted">
                  排课预览（共 {importPreview.slots.length} 节，展示前 20 节）
                </p>
                <div className="space-y-1 text-xs">
                  {importPreview.slots.slice(0, 20).map((slot, idx) => (
                    <div
                      key={`${slot.dayOfWeek}-${slot.periodLabel}-${slot.subject}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft/50 py-1 last:border-b-0"
                    >
                      <span className="font-mono tabular-nums text-ink">
                        {WEEKDAY_LABEL_MAP[slot.dayOfWeek]} · {slot.periodLabel}（{slot.startTime}-
                        {slot.endTime}）
                      </span>
                      <div className="flex items-center gap-1.5">
                        {slot.timeInferred ? (
                          <Badge variant="outline" className="text-xs">
                            自动推算
                          </Badge>
                        ) : null}
                        <span className="font-bold text-ink">{slot.subject}</span>
                        <span className="text-ink-muted">
                          {teacherNameMap.get(slot.teacherUserId) ??
                            (slot.teacherUserId ? slot.teacherUserId : "未指定")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </ScrollCueContainer>
            ) : null}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
            <Button type="button" variant="outline" onClick={() => setImportDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              data-testid="timetable-import-confirm-btn"
              disabled={
                !importTargetClassId ||
                !importPreview ||
                importPreview.slots.length === 0 ||
                importPreview.errors.length > 0 ||
                importingTimetable
              }
              onClick={() => void handleConfirmTimetableImport()}
            >
              {importingTimetable
                ? "导入中..."
                : `确认导入 (${importPreview?.slots.length ?? 0} 节)`}
            </Button>
          </div>
        </Paper>
      </WorkspacePageView>

      {/* 复制当天课表弹窗 */}
      <Dialog open={copyDayDialogOpen} onOpenChange={setCopyDayDialogOpen}>
        <DialogContent className="max-w-md" data-testid="timetable-copy-day-dialog">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">复制当天课表</DialogTitle>
            <DialogDescription>
              将源日期的全部节次原子复制到选定的目标星期，后端事务将自动校验教师、教室与班级三维冲突。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>源日期</Label>
              <Select
                value={copySourceDay}
                onValueChange={(val) => {
                  const next = val as DayOfWeek;
                  setCopySourceDay(next);
                  setCopyTargetDays((prev) => prev.filter((d) => d !== next));
                }}
              >
                <SelectTrigger data-testid="timetable-copy-source-day">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAYS.map((d) => (
                    <SelectItem key={d.key} value={d.key}>
                      {d.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>目标星期（可多选）</Label>
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((d) => {
                  const disabled = d.key === copySourceDay;
                  const checked = copyTargetDays.includes(d.key);
                  return (
                    <label
                      key={d.key}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs ${
                        disabled
                          ? "cursor-not-allowed border-line-soft opacity-40"
                          : checked
                            ? "border-ink-you bg-ink-you/10 text-ink"
                            : "border-line bg-paper text-ink-soft"
                      }`}
                    >
                      <Checkbox
                        disabled={disabled}
                        checked={checked}
                        onCheckedChange={(val) => {
                          setCopyTargetDays((prev) =>
                            val ? [...prev, d.key] : prev.filter((x) => x !== d.key),
                          );
                        }}
                      />
                      <span>{d.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
              <Checkbox
                checked={copyReplaceTarget}
                onCheckedChange={(val) => setCopyReplaceTarget(Boolean(val))}
              />
              <span>覆盖目标日期已有排课（不勾选则在空节次上追加）</span>
            </label>

            {copyConflictMsg ? (
              <div className="rounded-md border border-red/40 bg-red/10 p-2.5 text-xs text-red">
                {copyConflictMsg}
              </div>
            ) : null}
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setCopyDayDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              data-testid="timetable-copy-day-confirm-btn"
              disabled={copyingDay || copyTargetDays.length === 0}
              onClick={() => void handleConfirmCopyDay()}
            >
              {copyingDay ? "复制中..." : "确认复制"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 横向 A4 打印专用课表纸页 */}
      <div className="timetable-print-sheet" data-testid="timetable-print-sheet">
        <div className="mb-3 flex items-baseline justify-between border-b border-ink pb-2">
          <h1 className="text-xl font-bold">
            {activeClass?.className ?? "班级"} · 周课表
          </h1>
          <span className="text-xs">
            打印日期：{formatDateOnly(new Date().toISOString())}
          </span>
        </div>
        <table>
          <thead>
            <tr>
              <th style={{ width: "14%" }}>节次 / 时间</th>
              {WEEKDAYS.map((d) => (
                <th key={d.key}>{d.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayPeriods.map((p) => (
              <tr key={p.key}>
                <td>
                  <div className="font-bold">{p.label}</div>
                  <div className="text-xs">{p.start}-{p.end}</div>
                </td>
                {WEEKDAYS.map((d) => {
                  const slot = slotByCellKey.get(buildTimetableCellKey(d.key, p.label));
                  return (
                    <td key={`${d.key}-${p.key}`}>
                      {slot ? (
                        <div>
                          <div className="font-bold">{slot.subject}</div>
                          <div className="text-xs">{slot.room || "本班教室"}</div>
                        </div>
                      ) : (
                        <span className="text-xs opacity-40">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 代课教学交接包抽屉 */}
      <SubstituteHandoverPackSheet
        overrideId={handoverOverrideId}
        open={handoverSheetOpen}
        onOpenChange={setHandoverSheetOpen}
        onStartRollcall={(date) => {
          if (date) {
            setAttendanceDate(date);
          }
          setActiveSubTab("attendance");
        }}
        onOpenBehaviorToolkit={onOpenClassroomToolkit}
      />
    </div>
  );
}
