import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Building2,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Download,
  Edit3,
  FileCheck2,
  Plus,
  PlusCircle,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SubmitEvent,
} from "react";
import { safeScrollIntoView } from "../../lib/motion";
import {
  DEFAULT_PERIOD_TEMPLATES,
  detectTimetableSlotConflicts,
  recommendAvailableSlots,
  type AutoScheduleInput,
  type AutoScheduleProgress,
  type AutoScheduleResult,
} from "../../../shared/timetable-engine";
import type {
  AgentFocusedEntity,
  AttendanceItem,
  BulkAttendanceEntry,
  ClassStudentSummary,
  DayOfWeek,
  LeaveRequest,
  SchoolClassSummary,
  SchoolTeacherOption,
  TeacherQuotaAllocationResult,
  TimetableConflict,
  TimetableDateOverride,
  TimetableOverrideType,
  TimetableSlot,
} from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { useI18n } from "../../i18n/context";
import {
  allocateTeacherQuotas,
  ApiError,
  buildStorageDownloadUrl,
  bulkMarkAttendance,
  bulkSaveSchoolTimetable,
  createTimetableOverride,
  createTimetableSlot,
  deleteTimetableOverride,
  deleteTimetableSlot,
  fetchClassAttendance,
  fetchClassLeaveRequests,
  listClassTimetable,
  listClassTimetableOverrides,
  listSchoolTeachers,
  listSchoolTimetable,
  reviewClassLeaveRequestApi,
  updateTimetableSlot,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { useFeatureFlags } from "../../lib/featureFlags";
import {
  buildBulkOverwritePreview,
  buildDefaultAutoScheduleConfigs,
  normalizeSchoolTimetableResponse,
  resolveAttendanceDaySlots,
  type AutoScheduleClassConfig,
  type BulkOverwritePreview,
} from "../../lib/timetable-utils";
import type { ParsedWorkbook } from "../../lib/roster-import";
import type { ParsedTimetableResult } from "../../lib/timetable-import";
import type { TimetableWorkerResponse } from "../../workers/timetable-solver.worker";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { ContentFadeIn, TableSkeleton, TimelineSkeleton } from "../ui/Skeleton";
import { useSelectedClassId } from "./useSelectedClassId";

const LazyClassroomToolkitDrawer = lazy(() =>
  import("./ClassroomToolkitDrawer").then((m) => ({ default: m.ClassroomToolkitDrawer })),
);

interface AttendanceTimetablePanelProps {
  mode: "attendance" | "timetable";
  classes: SchoolClassSummary[];
  onRefreshDashboard: () => Promise<void>;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  focusLeaveRequestId?: string | null;
  onConsumeFocusLeaveRequest?: () => void;
  initialAttendanceDate?: string | null;
  initialTimetableSlotId?: string | null;
  onConsumeAttendanceTarget?: () => void;
  onOpenAttendanceForSlot?: (payload: { classId: string; date: string; slotId: string }) => void;
  onOpenLessonPrepForSlot?: (payload: { classId: string; subject: string }) => void;
}

const DAYS_ORDER: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS_ORDER: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];

const TIME_24H_PATTERN = /^\d{2}:\d{2}$/;

/** 生成 24 小时制 HH:mm 下拉选项（默认 5 分钟步进，若当前值不在步进内则自动保留并排序） */
export function build24HourTimeOptions(stepMinutes = 5, currentValue?: string): string[] {
  const safeStep = Number.isFinite(stepMinutes) && stepMinutes > 0 ? Math.floor(stepMinutes) : 5;
  const options: string[] = [];
  for (let total = 0; total < 24 * 60; total += safeStep) {
    const h = String(Math.floor(total / 60)).padStart(2, "0");
    const m = String(total % 60).padStart(2, "0");
    options.push(`${h}:${m}`);
  }
  const trimmed = currentValue?.trim();
  if (trimmed && TIME_24H_PATTERN.test(trimmed) && !options.includes(trimmed)) {
    options.push(trimmed);
    options.sort();
  }
  return options;
}

function Time24Select({
  value,
  onChange,
  required,
  ariaLabel,
  testId,
}: {
  value: string;
  onChange: (nextValue: string) => void;
  required?: boolean;
  ariaLabel?: string;
  testId?: string;
}) {
  const options = useMemo(() => build24HourTimeOptions(5, value), [value]);
  return (
    <select
      required={required}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={ariaLabel}
      data-testid={testId}
      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm tabular-nums text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
    >
      {options.map((opt) => (
        <option key={opt} value={opt}>
          {opt}
        </option>
      ))}
    </select>
  );
}

const ATTENDANCE_STATUSES: Array<"present" | "late" | "absent" | "excused"> = [
  "present",
  "late",
  "absent",
  "excused",
];

function todayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getMondayOfDate(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  const d =
    parts.length === 3 && !parts.some((n) => Number.isNaN(n))
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function addDaysToIso(dateStr: string, offset: number): string {
  const parts = dateStr.split("-").map(Number);
  const d =
    parts.length === 3 && !parts.some((n) => Number.isNaN(n))
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();
  d.setDate(d.getDate() + offset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

export function AttendanceTimetablePanel({
  mode,
  classes,
  onRefreshDashboard,
  selectedClassId: controlledClassId,
  onSelectClassId,
  focusLeaveRequestId,
  onConsumeFocusLeaveRequest,
  initialAttendanceDate,
  initialTimetableSlotId,
  onConsumeAttendanceTarget,
  onOpenAttendanceForSlot,
  onOpenLessonPrepForSlot,
}: AttendanceTimetablePanelProps) {
  const { t, pick, locale } = useI18n();
  const confirm = useConfirm();
  const [selectedClassId, setSelectedClassId] = useSelectedClassId({
    classes,
    controlledClassId,
    onSelectClassId,
    resetOnMissing: true,
  });

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId],
  );

  const [highlightedLeaveId, setHighlightedLeaveId] = useState<string | null>(null);

  // ---------------- Attendance State ----------------
  const [recordDate, setRecordDate] = useState<string>(todayDateString());
  const [selectedSlotId, setSelectedSlotId] = useState<string>("");
  const [attendanceViewMode, setAttendanceViewMode] = useState<"period" | "overview">("period");
  const [dayTimetableSlots, setDayTimetableSlots] = useState<TimetableSlot[]>([]);
  const [dayAllRecords, setDayAllRecords] = useState<AttendanceItem[]>([]);
  const [leaveOverwriteWarning, setLeaveOverwriteWarning] = useState<string | null>(null);
  const featureFlags = useFeatureFlags("teacher");
  const [toolkitOpen, setToolkitOpen] = useState(false);

  useEffect(() => {
    if (mode !== "attendance") return;
    if (initialAttendanceDate || initialTimetableSlotId !== undefined) {
      if (initialAttendanceDate) {
        setRecordDate(initialAttendanceDate);
      }
      if (initialTimetableSlotId !== null && initialTimetableSlotId !== undefined) {
        setSelectedSlotId(initialTimetableSlotId);
        setAttendanceViewMode("period");
      }
      onConsumeAttendanceTarget?.();
    }
  }, [mode, initialAttendanceDate, initialTimetableSlotId, onConsumeAttendanceTarget]);

  const attendanceAgentContext = useMemo(() => {
    const className = activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined;
    const entities: AgentFocusedEntity[] = [];
    if (mode === "attendance" && selectedClassId) {
      entities.push({
        type: "attendance",
        id: `${selectedClassId}:${recordDate}`,
        label: recordDate,
        sublabel: className,
      });
    }
    if (!selectedClassId && entities.length === 0) return null;
    return {
      classId: selectedClassId || undefined,
      className,
      entities,
      summary: mode === "attendance" ? recordDate : undefined,
    };
  }, [mode, selectedClassId, activeClass, recordDate, pick]);
  // Context bridge registered via attDraftConsumer below once attendance/leave state is declared.
  const [historyFromDate, setHistoryFromDate] = useState<string>("");
  const [historyToDate, setHistoryToDate] = useState<string>("");
  const [expandedHistoryDates, setExpandedHistoryDates] = useState<Record<string, boolean>>({});
  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [historyRecords, setHistoryRecords] = useState<AttendanceItem[]>([]);
  const [draftStatuses, setDraftStatuses] = useState<
    Record<string, { status: "present" | "late" | "absent" | "excused"; note: string }>
  >({});
  const [baselineStatuses, setBaselineStatuses] = useState<
    Record<string, { status: "present" | "late" | "absent" | "excused"; note: string }>
  >({});
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [notifyGuardiansOnAnomaly, setNotifyGuardiansOnAnomaly] = useState(true);
  const [attNotice, setAttNotice] = useState<string | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  // Leave Review Queue State
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);

  useEffect(() => {
    if (mode !== "attendance" || !focusLeaveRequestId) return;
    if (!leaveRequests.some((r) => r.id === focusLeaveRequestId)) return;
    setHighlightedLeaveId(focusLeaveRequestId);
    window.setTimeout(() => {
      safeScrollIntoView(document.getElementById(`teacher-leave-${focusLeaveRequestId}`), {
        behavior: "smooth",
        block: "center",
      });
    }, 80);
    onConsumeFocusLeaveRequest?.();
  }, [mode, focusLeaveRequestId, leaveRequests, onConsumeFocusLeaveRequest]);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const attDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "teacher-attendance-timetable",
    contextLayer: attendanceAgentContext,
    targetTab: "classes",
    formKeys: ["attendance", "leave_review"],
    captureSnapshot: () => ({
      recordDate,
      notifyGuardiansOnAnomaly,
      draftStatuses,
      reviewNotes,
      highlightedLeaveId,
    }),
    restoreSnapshot: (snap) => {
      setRecordDate(snap.recordDate);
      setNotifyGuardiansOnAnomaly(snap.notifyGuardiansOnAnomaly);
      setDraftStatuses(snap.draftStatuses);
      setReviewNotes(snap.reviewNotes);
      setHighlightedLeaveId(snap.highlightedLeaveId);
    },
    onApplyDraft: (values, meta) => {
      if (typeof values.classId === "string" && values.classId.trim()) {
        setSelectedClassId(values.classId.trim());
      }
      if (meta.formKey === "leave_review") {
        const reqId = typeof values.requestId === "string" ? values.requestId.trim() : "";
        const note =
          (typeof values.reviewerNote === "string" && values.reviewerNote) ||
          (typeof values.reviewNote === "string" && values.reviewNote) ||
          "";
        if (reqId) {
          setHighlightedLeaveId(reqId);
          if (note) {
            setReviewNotes((prev) => ({ ...prev, [reqId]: note }));
          }
          window.setTimeout(() => {
            safeScrollIntoView(document.getElementById(`teacher-leave-${reqId}`), {
              behavior: "smooth",
              block: "center",
            });
          }, 100);
        }
        return true;
      }
      if (typeof values.recordDate === "string" && values.recordDate.trim()) {
        setRecordDate(values.recordDate.trim().slice(0, 10));
      } else if (typeof values.attendanceDate === "string" && values.attendanceDate.trim()) {
        setRecordDate(values.attendanceDate.trim().slice(0, 10));
      }
      if (typeof values.notifyGuardiansOnAnomaly === "boolean") {
        setNotifyGuardiansOnAnomaly(values.notifyGuardiansOnAnomaly);
      }
      if (Array.isArray(values.records)) {
        setDraftStatuses((prev) => {
          const next = { ...prev };
          for (const raw of values.records as Array<Record<string, unknown>>) {
            const sid =
              (typeof raw.studentUserId === "string" && raw.studentUserId.trim()) ||
              (typeof raw.studentId === "string" && raw.studentId.trim()) ||
              "";
            if (!sid) continue;
            const st =
              raw.status === "present" ||
              raw.status === "late" ||
              raw.status === "absent" ||
              raw.status === "excused"
                ? raw.status
                : "present";
            const note =
              (typeof raw.noteZh === "string" && raw.noteZh) ||
              (typeof raw.note === "string" && raw.note) ||
              "";
            next[sid] = { status: st, note };
          }
          return next;
        });
      }
      return true;
    },
  });
  const [reviewingLeaveId, setReviewingLeaveId] = useState<string | null>(null);
  const [leaveFeedback, setLeaveFeedback] = useState<string | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  const loadClassLeaves = useCallback(async () => {
    if (!selectedClassId) return;
    try {
      const res = await fetchClassLeaveRequests(selectedClassId);
      setLeaveRequests(res.leaveRequests);
    } catch {
      // ignore transient leave queue fetch errors
    }
  }, [selectedClassId]);

  const loadAttendance = useCallback(async () => {
    if (!selectedClassId) return;
    setLoadingAttendance(true);
    setAttError(null);
    try {
      const [dayRes, historyRes, ttRes, ovRes] = await Promise.all([
        fetchClassAttendance(selectedClassId, { date: recordDate }),
        fetchClassAttendance(selectedClassId, {
          fromDate: historyFromDate || undefined,
          toDate: historyToDate || undefined,
          limit: 150,
        }),
        listClassTimetable(selectedClassId).catch(() => ({ slots: [] as TimetableSlot[] })),
        listClassTimetableOverrides(selectedClassId, {
          fromDate: recordDate,
          toDate: recordDate,
        }).catch(() => ({ overrides: [] as TimetableDateOverride[] })),
      ]);
      setStudents(dayRes.students);
      setDayAllRecords(dayRes.records);
      setHistoryRecords(historyRes.records);

      const matchingDaySlots = resolveAttendanceDaySlots(
        ttRes.slots ?? [],
        ovRes.overrides ?? [],
        recordDate,
      );
      setDayTimetableSlots(matchingDaySlots);

      const effectiveSlotId =
        selectedSlotId && matchingDaySlots.some((s) => s.id === selectedSlotId)
          ? selectedSlotId
          : "";
      if (selectedSlotId && effectiveSlotId !== selectedSlotId) {
        setSelectedSlotId("");
      }

      const nextDraft: Record<
        string,
        { status: "present" | "late" | "absent" | "excused"; note: string }
      > = {};
      for (const stu of dayRes.students) {
        const existing = dayRes.records.find(
          (rec) =>
            rec.studentId === stu.studentId &&
            rec.recordDate === recordDate &&
            (rec.timetableSlotId ?? "") === effectiveSlotId,
        );
        nextDraft[stu.studentId] = {
          status: existing?.status ?? "present",
          note: existing ? pick(existing.noteZh, existing.noteEn) : "",
        };
      }
      setDraftStatuses(nextDraft);
      setBaselineStatuses(nextDraft);
    } catch (err) {
      setAttError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingAttendance(false);
    }
  }, [historyFromDate, historyToDate, pick, recordDate, selectedClassId, selectedSlotId, t]);

  useEffect(() => {
    if (mode === "attendance" && selectedClassId) {
      void loadAttendance();
      void loadClassLeaves();
    }
  }, [mode, selectedClassId, recordDate, selectedSlotId, loadAttendance, loadClassLeaves]);

  useAgentWorkspaceRefresh(
    ["attendance", "leaves"],
    () => {
      if (selectedClassId) {
        void loadAttendance();
        void loadClassLeaves();
      }
    },
    Boolean(selectedClassId),
  );

  async function handleReviewLeave(leaveId: string, decision: "approved" | "rejected") {
    if (!selectedClassId) return;
    setReviewingLeaveId(leaveId);
    setLeaveFeedback(null);
    setLeaveOverwriteWarning(null);
    setLeaveError(null);
    try {
      const res = await reviewClassLeaveRequestApi(selectedClassId, leaveId, {
        decision,
        reviewNote: reviewNotes[leaveId]?.trim() || undefined,
      });
      setLeaveFeedback(
        decision === "approved"
          ? t.loop9.leaveApprovedSuccess.replace("{days}", String(res.syncedAttendanceDays))
          : t.loop9.leaveRejectedSuccess,
      );
      if (decision === "approved" && (res.overwrittenPresentDays ?? 0) > 0) {
        setLeaveOverwriteWarning(
          t.classroomOps.leaveOverwriteWarning.replace(
            "{days}",
            String(res.overwrittenPresentDays),
          ),
        );
      }
      await loadClassLeaves();
      if (decision === "approved") {
        await loadAttendance();
        await onRefreshDashboard();
      }
    } catch (err) {
      setLeaveError(getLocalizedErrorMessage(err, t));
    } finally {
      setReviewingLeaveId(null);
    }
  }

  const hasUnsavedAttendance = useMemo(() => {
    if (mode !== "attendance") return false;
    return students.some((stu) => {
      const current = draftStatuses[stu.studentId];
      const base = baselineStatuses[stu.studentId];
      if (!current || !base) return false;
      return current.status !== base.status || current.note !== base.note;
    });
  }, [baselineStatuses, draftStatuses, mode, students]);

  async function handleSelectClassWithGuard(nextId: string) {
    if (nextId === selectedClassId) return;
    if (hasUnsavedAttendance) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    setSelectedSlotId("");
    setSelectedClassId(nextId);
  }

  async function handleChangeDateWithGuard(nextDate: string) {
    if (nextDate === recordDate) return;
    if (hasUnsavedAttendance) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    setSelectedSlotId("");
    setRecordDate(nextDate);
  }

  function handleMarkAllPresent() {
    setDraftStatuses((prev) => {
      const updated = { ...prev };
      for (const stu of students) {
        updated[stu.studentId] = {
          status: "present",
          note: prev[stu.studentId]?.note ?? "",
        };
      }
      return updated;
    });
  }

  async function handleSaveAttendance() {
    if (!selectedClassId || students.length === 0) return;
    setSavingAttendance(true);
    setAttNotice(null);
    setAttError(null);
    try {
      const records: BulkAttendanceEntry[] = students.map((stu) => {
        const entry = draftStatuses[stu.studentId] ?? { status: "present", note: "" };
        return {
          studentUserId: stu.studentId,
          status: entry.status,
          noteZh: entry.note.trim(),
          noteEn: entry.note.trim(),
        };
      });
      const activeSlotObj = dayTimetableSlots.find((s) => s.id === selectedSlotId);
      const effectiveSlotId = activeSlotObj ? activeSlotObj.id : "";
      await bulkMarkAttendance(selectedClassId, {
        recordDate,
        timetableSlotId: effectiveSlotId,
        periodLabel: activeSlotObj
          ? activeSlotObj.periodLabel || activeSlotObj.subject
          : "",
        records,
        notifyGuardiansOnAnomaly,
      });
      setAttNotice(t.teacher.attSavedSuccess);
      await loadAttendance();
      await onRefreshDashboard();
    } catch (err) {
      setAttError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingAttendance(false);
    }
  }

  // ---------------- Timetable State ----------------
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [schoolSlots, setSchoolSlots] = useState<TimetableSlot[]>([]);
  const [schoolTeachers, setSchoolTeachers] = useState<string[]>([]);
  const [schoolRooms, setSchoolRooms] = useState<string[]>([]);
  const [timetableViewMode, setTimetableViewMode] = useState<"class" | "teacher" | "room">("class");
  const [selectedTeacherView, setSelectedTeacherView] = useState<string>("");
  const [selectedRoomView, setSelectedRoomView] = useState<string>("");
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [savingSlot, setSavingSlot] = useState(false);
  const [ttError, setTtError] = useState<string | null>(null);
  const [serverConflicts, setServerConflicts] = useState<TimetableConflict[]>([]);
  const [showWeekend, setShowWeekend] = useState(false);
  const [slotDrawerOpen, setSlotDrawerOpen] = useState(false);
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>("Mon");
  const [periodLabel, setPeriodLabel] = useState("");
  const [startTime, setStartTime] = useState("08:30");
  const [endTime, setEndTime] = useState("09:15");
  const [subject, setSubject] = useState("");
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");
  const [teacherUserId, setTeacherUserId] = useState("");
  const [schoolTeacherOptions, setSchoolTeacherOptions] = useState<SchoolTeacherOption[]>([]);

  // Weekly date range & temporary date overrides state
  const [weekStart, setWeekStart] = useState<string>(() => getMondayOfDate(todayDateString()));
  const [weekOverrides, setWeekOverrides] = useState<TimetableDateOverride[]>([]);
  const [overrideModalSlot, setOverrideModalSlot] = useState<{
    slot: TimetableSlot;
    date: string;
  } | null>(null);
  const [overrideType, setOverrideType] = useState<TimetableOverrideType>("substitute");
  const [overrideSubject, setOverrideSubject] = useState("");
  const [overrideTeacherId, setOverrideTeacherId] = useState("");
  const [overrideStartTime, setOverrideStartTime] = useState("");
  const [overrideEndTime, setOverrideEndTime] = useState("");
  const [overrideRoom, setOverrideRoom] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideSaving, setOverrideSaving] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [overrideConflicts, setOverrideConflicts] = useState<TimetableConflict[]>([]);

  const weekEnd = useMemo(() => addDaysToIso(weekStart, 6), [weekStart]);
  const weekDateByDay = useMemo<Record<DayOfWeek, string>>(
    () => ({
      Mon: weekStart,
      Tue: addDaysToIso(weekStart, 1),
      Wed: addDaysToIso(weekStart, 2),
      Thu: addDaysToIso(weekStart, 3),
      Fri: addDaysToIso(weekStart, 4),
      Sat: addDaysToIso(weekStart, 5),
      Sun: addDaysToIso(weekStart, 6),
    }),
    [weekStart],
  );

  // Loop 7: Timetable File / 2D Matrix / CSV Import Modal State
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [csvWorkbook, setCsvWorkbook] = useState<ParsedWorkbook | null>(null);
  const [csvSheetIndex, setCsvSheetIndex] = useState<number>(0);
  const [csvTargetClassId, setCsvTargetClassId] = useState<string>("");
  const [csvParsedTimetable, setCsvParsedTimetable] = useState<ParsedTimetableResult | null>(null);
  const [csvDragActive, setCsvDragActive] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvFeedback, setCsvFeedback] = useState<string | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  // Loop 7: Smart Auto-Schedule Web Worker & Quota Modal State
  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [autoPeriodsPerDay, setAutoPeriodsPerDay] = useState<number>(6);
  const [autoConfigs, setAutoConfigs] = useState<AutoScheduleClassConfig[]>([]);
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoProgress, setAutoProgress] = useState<AutoScheduleProgress | null>(null);
  const [autoResult, setAutoResult] = useState<AutoScheduleResult | null>(null);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoSavedMsg, setAutoSavedMsg] = useState<string | null>(null);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [yalpsLoading, setYalpsLoading] = useState(false);
  const [yalpsResult, setYalpsResult] = useState<TeacherQuotaAllocationResult | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState<{
    source: "auto" | "csv";
    payload: {
      replaceClassIds: string[];
      slots: Array<{
        classId: string;
        teacherUserId?: string;
        dayOfWeek: DayOfWeek;
        periodLabel: string;
        startTime: string;
        endTime: string;
        subject: string;
        room: string;
        note: string;
      }>;
    };
    preview: BulkOverwritePreview;
  } | null>(null);
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Reset editing state when switching classes to avoid editing a slot from another class
    setEditingSlotId(null);
    setTtError(null);
    setServerConflicts([]);
  }, [selectedClassId]);

  useEffect(() => {
    if (activeClass?.subject && !editingSlotId && !subject) {
      setSubject(activeClass.subject);
    }
  }, [activeClass, editingSlotId, subject]);

  const loadTimetable = useCallback(async () => {
    if (!selectedClassId && classes.length === 0) return;
    setLoadingSlots(true);
    setTtError(null);
    try {
      const [classRes, schoolRes, teacherOptsRes] = await Promise.all([
        selectedClassId
          ? listClassTimetable(selectedClassId, { weekStart, weekEnd })
          : Promise.resolve({ slots: [] as TimetableSlot[], overrides: [] as TimetableDateOverride[] }),
        listSchoolTimetable().catch(() => ({ slots: [] as TimetableSlot[], teachers: [] as string[], rooms: [] as string[] })),
        listSchoolTeachers().catch(() => ({ teachers: [] as SchoolTeacherOption[] })),
      ]);
      const safeClassSlots = Array.isArray(classRes?.slots) ? classRes.slots : [];
      const normalizedSchool = normalizeSchoolTimetableResponse(schoolRes);
      setSlots(safeClassSlots);
      setWeekOverrides(Array.isArray(classRes?.overrides) ? classRes.overrides : []);
      setSchoolTeacherOptions(Array.isArray(teacherOptsRes?.teachers) ? teacherOptsRes.teachers : []);
      setSchoolSlots(normalizedSchool.slots.length > 0 ? normalizedSchool.slots : safeClassSlots);
      setSchoolTeachers(normalizedSchool.teachers);
      setSchoolRooms(normalizedSchool.rooms);
      if (normalizedSchool.teachers.length > 0) {
        setSelectedTeacherView((prev) =>
          prev && normalizedSchool.teachers.includes(prev) ? prev : normalizedSchool.teachers[0],
        );
      } else {
        setSelectedTeacherView("");
      }
      if (normalizedSchool.rooms.length > 0) {
        setSelectedRoomView((prev) =>
          prev && normalizedSchool.rooms.includes(prev) ? prev : normalizedSchool.rooms[0],
        );
      } else {
        setSelectedRoomView("");
      }
    } catch (err) {
      setTtError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingSlots(false);
    }
  }, [selectedClassId, classes.length, weekStart, weekEnd, t]);

  useEffect(() => {
    if (mode === "timetable" && (selectedClassId || classes.length > 0)) {
      void loadTimetable();
    }
  }, [mode, selectedClassId, classes.length, loadTimetable]);

  // Real-time 3D conflict detection on the client using shared timetable-engine
  const liveConflicts = useMemo<TimetableConflict[]>(() => {
    if (!selectedClassId || !startTime || !endTime || startTime >= endTime) return [];
    const teacherId = teacherUserId || activeClass?.homeroomTeacherId || "";
    return detectTimetableSlotConflicts(
      {
        id: editingSlotId ?? undefined,
        classId: selectedClassId,
        className: activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined,
        teacherUserId: teacherId,
        dayOfWeek,
        periodLabel,
        startTime,
        endTime,
        subject: subject.trim() || activeClass?.subject || "",
        room: room.trim(),
      },
      schoolSlots,
      { ignoreSlotId: editingSlotId ?? undefined },
    );
  }, [
    selectedClassId,
    teacherUserId,
    activeClass,
    pick,
    editingSlotId,
    dayOfWeek,
    periodLabel,
    startTime,
    endTime,
    subject,
    room,
    schoolSlots,
  ]);

  const activeConflicts = serverConflicts.length > 0 ? serverConflicts : liveConflicts;

  const recommendedSlots = useMemo(() => {
    if (activeConflicts.length === 0 || !selectedClassId) return [];
    return recommendAvailableSlots(
      {
        classId: selectedClassId,
        teacherUserId: teacherUserId || activeClass?.homeroomTeacherId || "",
        room: room.trim(),
        ignoreSlotId: editingSlotId ?? undefined,
      },
      schoolSlots,
      DEFAULT_PERIOD_TEMPLATES,
      4,
    );
  }, [activeConflicts.length, selectedClassId, teacherUserId, activeClass?.homeroomTeacherId, room, editingSlotId, schoolSlots]);

  function resetSlotForm() {
    setEditingSlotId(null);
    setDayOfWeek("Mon");
    setPeriodLabel("");
    setStartTime("08:30");
    setEndTime("09:15");
    setSubject(activeClass?.subject ?? "");
    setRoom("");
    setNote("");
    setTeacherUserId("");
    setServerConflicts([]);
  }

  function closeSlotDrawer() {
    setSlotDrawerOpen(false);
    setTtError(null);
    resetSlotForm();
  }

  function openNewSlotDrawer() {
    resetSlotForm();
    setTtError(null);
    setSlotDrawerOpen(true);
  }

  function startEditSlot(slot: TimetableSlot) {
    setEditingSlotId(slot.id);
    setDayOfWeek(slot.dayOfWeek);
    setPeriodLabel(slot.periodLabel);
    setStartTime(slot.startTime);
    setEndTime(slot.endTime);
    setSubject(slot.subject);
    setRoom(slot.room);
    setNote(slot.note);
    setTeacherUserId(slot.teacherUserId ?? "");
    setServerConflicts([]);
    setTtError(null);
    setSlotDrawerOpen(true);
  }

  function openOverrideModal(slot: TimetableSlot, date: string) {
    setOverrideModalSlot({ slot, date });
    setOverrideType("substitute");
    setOverrideSubject(slot.subject);
    setOverrideTeacherId(slot.teacherUserId ?? "");
    setOverrideStartTime(slot.startTime);
    setOverrideEndTime(slot.endTime);
    setOverrideRoom(slot.room ?? "");
    setOverrideReason("");
    setOverrideError(null);
    setOverrideConflicts([]);
  }

  async function handleSaveOverride(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!overrideModalSlot) return;
    setOverrideSaving(true);
    setOverrideError(null);
    setOverrideConflicts([]);
    try {
      await createTimetableOverride(overrideModalSlot.slot.classId, {
        baseSlotId: overrideModalSlot.slot.id,
        overrideDate: overrideModalSlot.date,
        overrideType,
        teacherUserId: overrideTeacherId || undefined,
        periodLabel: overrideModalSlot.slot.periodLabel,
        startTime: overrideStartTime || overrideModalSlot.slot.startTime,
        endTime: overrideEndTime || overrideModalSlot.slot.endTime,
        subject: overrideSubject.trim() || overrideModalSlot.slot.subject,
        room: overrideRoom.trim(),
        reason: overrideReason.trim(),
      });
      setOverrideModalSlot(null);
      await loadTimetable();
    } catch (err) {
      if (err instanceof ApiError && err.code === "TIMETABLE_CONFLICT") {
        const detailConflicts = err.details?.conflicts;
        if (Array.isArray(detailConflicts)) {
          setOverrideConflicts(detailConflicts as TimetableConflict[]);
        }
      }
      setOverrideError(getLocalizedErrorMessage(err, t));
    } finally {
      setOverrideSaving(false);
    }
  }

  async function handleCancelOverride(overrideId: string) {
    const ok = await confirm({
      title: t.classroomOps.ttOverrideCancelBtn,
      description: t.classroomOps.ttOverrideCancelConfirm,
      confirmLabel: t.confirm.confirm,
      variant: "danger",
    });
    if (!ok) return;
    try {
      await deleteTimetableOverride(overrideId);
      await loadTimetable();
    } catch (err) {
      setTtError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleSubmitSlot(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedClassId || !subject.trim()) return;
    if (startTime >= endTime) {
      setTtError(t.teacher.ttInvalidTimeRange);
      return;
    }
    setSavingSlot(true);
    setTtError(null);
    setServerConflicts([]);
    try {
      if (editingSlotId) {
        await updateTimetableSlot(editingSlotId, {
          teacherUserId: teacherUserId || undefined,
          dayOfWeek,
          periodLabel: periodLabel.trim(),
          startTime,
          endTime,
          subject: subject.trim(),
          room: room.trim(),
          note: note.trim(),
        });
      } else {
        await createTimetableSlot(selectedClassId, {
          teacherUserId: teacherUserId || undefined,
          dayOfWeek,
          periodLabel: periodLabel.trim(),
          startTime,
          endTime,
          subject: subject.trim(),
          room: room.trim(),
          note: note.trim(),
        });
      }
      closeSlotDrawer();
      await loadTimetable();
    } catch (err) {
      if (err instanceof ApiError && err.code === "TIMETABLE_CONFLICT") {
        const detailConflicts = err.details?.conflicts;
        if (Array.isArray(detailConflicts)) {
          setServerConflicts(detailConflicts as TimetableConflict[]);
        }
      }
      setTtError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingSlot(false);
    }
  }

  function openAutoScheduleModal() {
    setAutoError(null);
    setAutoSavedMsg(null);
    setAutoResult(null);
    setAutoProgress(null);
    setYalpsResult(null);
    setAutoConfigs(buildDefaultAutoScheduleConfigs(classes, schoolSlots, autoPeriodsPerDay, pick));
    setAutoModalOpen(true);
  }

  function updateAutoConfig(
    classId: string,
    patch: Partial<Omit<AutoScheduleClassConfig, "classId" | "className">>,
  ) {
    setAutoConfigs((prev) =>
      prev.map((item) => (item.classId === classId ? { ...item, ...patch } : item)),
    );
  }

  async function recomputeTimetableFilePreview(
    wb: ParsedWorkbook,
    sheetIdx: number,
    targetClassOverride?: string,
  ) {
    const sheet = wb.sheets[sheetIdx] ?? wb.sheets[0];
    if (!sheet) {
      setCsvParsedTimetable(null);
      return;
    }
    const { parseTimetableSheet } = await import("../../lib/timetable-import");
    const resolvedTarget = targetClassOverride ?? csvTargetClassId ?? selectedClassId;
    const parsed = parseTimetableSheet(sheet.rows, {
      classes,
      targetClassId: resolvedTarget || classes[0]?.id,
      encoding: wb.encoding,
    });
    setCsvParsedTimetable(parsed);
  }

  async function handleTimetableFileSelected(file: File) {
    setCsvError(null);
    setCsvFeedback(null);
    const lowerName = file.name.toLowerCase();
    try {
      const { isLegacyXlsFile, parseTimetableXlsxWorkbook } = await import(
        "../../lib/timetable-import"
      );
      const { decodeTextBufferAuto, parseCsvMatrix } = await import("../../lib/roster-import");
      if (isLegacyXlsFile(lowerName)) {
        setCsvError(t.loop7.timetableXlsUnsupported);
        setCsvFileName(null);
        setCsvWorkbook(null);
        setCsvParsedTimetable(null);
        return;
      }
      const buffer = new Uint8Array(await file.arrayBuffer());
      let wb: ParsedWorkbook;
      if (lowerName.endsWith(".xlsx")) {
        wb = parseTimetableXlsxWorkbook(buffer);
      } else {
        const { text, encoding } = decodeTextBufferAuto(buffer);
        wb = {
          sheets: [
            {
              name: file.name,
              path: file.name,
              rows: parseCsvMatrix(text),
              mergeRanges: [],
            },
          ],
          encoding,
        };
      }
      const resolvedTarget = csvTargetClassId || selectedClassId || classes[0]?.id || "";
      setCsvTargetClassId(resolvedTarget);
      setCsvFileName(file.name);
      setCsvWorkbook(wb);
      setCsvSheetIndex(0);
      await recomputeTimetableFilePreview(wb, 0, resolvedTarget);
    } catch {
      setCsvError(t.loop7.csvEmptyError);
    }
  }

  async function handleImportTimetableCsv() {
    setCsvError(null);
    setCsvFeedback(null);

    let parsed = csvParsedTimetable;
    if (!parsed) {
      if (!csvText.trim()) {
        setCsvError(t.loop7.csvEmptyError);
        return;
      }
      const { parseTimetableCsvText } = await import("../../lib/timetable-import");
      parsed = parseTimetableCsvText(csvText, {
        classes,
        targetClassId: csvTargetClassId || selectedClassId || classes[0]?.id,
      });
      setCsvParsedTimetable(parsed);
    }

    if (parsed.errors.length > 0) {
      setCsvError(
        t.loop7.timetableValidationErrorsTitle.replace("{count}", String(parsed.errors.length)),
      );
      return;
    }

    if (parsed.slots.length === 0) {
      setCsvError(t.loop7.csvEmptyError);
      return;
    }

    const preview = buildBulkOverwritePreview(
      schoolSlots,
      parsed.slots,
      parsed.replaceClassIds,
      classes,
      pick,
    );
    setBulkConfirm({
      source: "csv",
      payload: {
        replaceClassIds: parsed.replaceClassIds,
        slots: parsed.slots,
      },
      preview,
    });
  }

  function handleRunAutoSchedule() {
    const activeConfigs = autoConfigs.filter((cfg) => cfg.enabled && cfg.subject.trim().length > 0);
    if (activeConfigs.length === 0) {
      setAutoError(t.loop7.autoScheduleSelectAtLeastOne);
      return;
    }
    workerRef.current?.terminate();
    setAutoRunning(true);
    setAutoResult(null);
    setAutoProgress(null);
    setAutoSavedMsg(null);
    setAutoError(null);

    const periods = DEFAULT_PERIOD_TEMPLATES.slice(0, Math.max(4, Math.min(6, autoPeriodsPerDay)));
    const demands = activeConfigs.map((cfg) => ({
      classId: cfg.classId,
      className: cfg.className,
      subject: cfg.subject.trim(),
      teacherUserId: cfg.teacherUserId.trim() || cfg.classId,
      teacherName: cfg.teacherLabel.trim() || undefined,
      room: cfg.room.trim(),
      weeklyPeriods: Math.min(periods.length * 5, Math.max(1, cfg.weeklyPeriods)),
    }));

    const input: AutoScheduleInput = {
      demands,
      days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      periods,
      maxLocalSearchIterations: 800,
      seed: 42,
    };

    try {
      const worker = new Worker(
        new URL("../../workers/timetable-solver.worker.ts", import.meta.url),
        { type: "module" },
      );
      workerRef.current = worker;
      worker.onmessage = (event: MessageEvent<TimetableWorkerResponse>) => {
        const msg = event.data;
        if (msg.type === "progress") {
          setAutoProgress(msg.progress);
        } else if (msg.type === "done") {
          setAutoResult(msg.result);
          setAutoRunning(false);
          worker.terminate();
          workerRef.current = null;
        } else if (msg.type === "error") {
          setAutoError(msg.message);
          setAutoRunning(false);
          worker.terminate();
          workerRef.current = null;
        }
      };
      worker.onerror = (err) => {
        setAutoError(err.message || "Worker error");
        setAutoRunning(false);
        worker.terminate();
        workerRef.current = null;
      };
      worker.postMessage({ type: "solve", input });
    } catch (err) {
      setAutoError(err instanceof Error ? err.message : "Failed to start solver worker");
      setAutoRunning(false);
    }
  }

  async function handleRunYalpsQuota() {
    const activeConfigs = autoConfigs.filter((cfg) => cfg.enabled && cfg.subject.trim().length > 0);
    if (activeConfigs.length === 0) {
      setAutoError(t.loop7.autoScheduleSelectAtLeastOne);
      return;
    }
    setYalpsLoading(true);
    setAutoError(null);
    try {
      const uniqueTeachers = Array.from(
        new Map(
          activeConfigs.map((cfg) => {
            const tid = cfg.teacherUserId.trim() || cfg.classId;
            return [
              tid,
              {
                teacherId: tid,
                teacherName: cfg.teacherLabel.trim() || tid,
                preferredSubjects: Array.from(
                  new Set(
                    activeConfigs
                      .filter((c) => (c.teacherUserId.trim() || c.classId) === tid)
                      .map((c) => c.subject.trim()),
                  ),
                ),
                maxWeeklyPeriods: 20,
              },
            ];
          }),
        ).values(),
      );
      const allTeacherIds = uniqueTeachers.map((item) => item.teacherId);
      const res = await allocateTeacherQuotas({
        teachers: uniqueTeachers,
        requirements: activeConfigs.map((cfg) => {
          const tid = cfg.teacherUserId.trim();
          return {
            classId: cfg.classId,
            subject: cfg.subject.trim(),
            weeklyPeriods: Math.max(1, cfg.weeklyPeriods),
            eligibleTeacherIds: tid ? [tid] : allTeacherIds,
          };
        }),
      });
      setYalpsResult(res);
    } catch (err) {
      setAutoError(getLocalizedErrorMessage(err, t));
    } finally {
      setYalpsLoading(false);
    }
  }

  function handleSaveAutoSchedule() {
    if (!autoResult || autoResult.slots.length === 0) return;
    setAutoError(null);
    setAutoSavedMsg(null);
    const replaceClassIds = Array.from(new Set(autoResult.slots.map((s) => s.classId)));
    const payloadSlots = autoResult.slots.map((s) => ({
      classId: s.classId,
      teacherUserId: s.teacherUserId || undefined,
      dayOfWeek: s.dayOfWeek,
      periodLabel: s.periodLabel || "",
      startTime: s.startTime,
      endTime: s.endTime,
      subject: s.subject,
      room: s.room || "",
      note: s.note || "",
    }));
    const preview = buildBulkOverwritePreview(
      schoolSlots,
      autoResult.slots,
      replaceClassIds,
      classes,
      pick,
    );
    setBulkConfirm({
      source: "auto",
      payload: {
        replaceClassIds,
        slots: payloadSlots,
      },
      preview,
    });
  }

  async function handleConfirmBulkOverwrite() {
    if (!bulkConfirm) return;
    const { source, payload } = bulkConfirm;
    if (source === "auto") {
      setAutoSaving(true);
      setAutoError(null);
      setAutoSavedMsg(null);
    } else {
      setCsvImporting(true);
      setCsvError(null);
      setCsvFeedback(null);
    }
    try {
      const res = await bulkSaveSchoolTimetable(payload);
      setBulkConfirm(null);
      if (source === "auto") {
        setAutoSavedMsg(t.loop7.autoScheduleSaved.replace("{count}", String(res.savedCount)));
      } else {
        setCsvFeedback(t.loop7.timetableCsvImportSuccess.replace("{count}", String(res.savedCount)));
      }
      await loadTimetable();
    } catch (err) {
      setBulkConfirm(null);
      const msg = getLocalizedErrorMessage(err, t);
      if (source === "auto") {
        setAutoError(msg);
      } else {
        setCsvError(msg);
      }
    } finally {
      if (source === "auto") {
        setAutoSaving(false);
      } else {
        setCsvImporting(false);
      }
    }
  }

  const formatQuotaStatus = (status: string): string => {
    if (status === "optimal") return t.loop7.quotaStatusOptimal;
    if (status === "feasible") return t.loop7.quotaStatusFeasible;
    return t.loop7.quotaStatusInfeasible;
  };

  async function handleDeleteSlot(slotId: string) {
    const ok = await confirm({
      title: t.confirm.deleteTimetableSlotTitle,
      description: t.confirm.deleteTimetableSlotDesc,
      variant: "danger",
    });
    if (!ok) return;
    setTtError(null);
    try {
      await deleteTimetableSlot(slotId);
      if (editingSlotId === slotId) {
        resetSlotForm();
      }
      await loadTimetable();
    } catch (err) {
      setTtError(getLocalizedErrorMessage(err, t));
    }
  }

  const attendanceLabel = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return t.common.statusPresent;
    if (status === "late") return t.common.statusLate;
    if (status === "absent") return t.common.statusAbsent;
    return t.common.statusExcused;
  };

  const dayLabel = (day: DayOfWeek) => {
    switch (day) {
      case "Mon":
        return t.teacher.ttDaysMon;
      case "Tue":
        return t.teacher.ttDaysTue;
      case "Wed":
        return t.teacher.ttDaysWed;
      case "Thu":
        return t.teacher.ttDaysThu;
      case "Fri":
        return t.teacher.ttDaysFri;
      case "Sat":
        return t.teacher.ttDaysSat;
      case "Sun":
        return t.teacher.ttDaysSun;
    }
  };

  const historyGroupedByDate = useMemo(() => {
    const groups = new Map<string, AttendanceItem[]>();
    for (const rec of historyRecords) {
      const list = groups.get(rec.recordDate) ?? [];
      list.push(rec);
      groups.set(rec.recordDate, list);
    }
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [historyRecords]);

  const displayedSlots = useMemo(() => {
    if (timetableViewMode === "teacher") {
      if (!selectedTeacherView) return schoolSlots;
      return schoolSlots.filter((s) => (s.teacherName || s.teacherUserId) === selectedTeacherView);
    }
    if (timetableViewMode === "room") {
      if (!selectedRoomView) return schoolSlots;
      return schoolSlots.filter((s) => s.room === selectedRoomView);
    }
    return slots;
  }, [timetableViewMode, selectedTeacherView, selectedRoomView, schoolSlots, slots]);

  const visibleDays = useMemo(() => {
    const hasWeekendSlots = displayedSlots.some(
      (s) => s.dayOfWeek === "Sat" || s.dayOfWeek === "Sun",
    );
    return showWeekend || hasWeekendSlots ? DAYS_ORDER : WEEKDAYS_ORDER;
  }, [showWeekend, displayedSlots]);

  const timeRows = useMemo(() => {
    const rowMap = new Map<string, { startTime: string; endTime: string; periodLabel: string }>();
    for (const slot of displayedSlots) {
      const key = `${slot.startTime}-${slot.endTime}`;
      if (!rowMap.has(key)) {
        rowMap.set(key, {
          startTime: slot.startTime,
          endTime: slot.endTime,
          periodLabel: slot.periodLabel,
        });
      }
    }
    if (rowMap.size === 0) {
      return [
        { startTime: "08:00", endTime: "08:45", periodLabel: "1" },
        { startTime: "08:55", endTime: "09:40", periodLabel: "2" },
        { startTime: "10:00", endTime: "10:45", periodLabel: "3" },
        { startTime: "14:00", endTime: "14:45", periodLabel: "4" },
      ];
    }
    return Array.from(rowMap.values()).sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [displayedSlots]);

  if (classes.length === 0) {
    return (
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6 text-center shadow-2xs">
        <p className="text-sm text-[var(--ink-muted)]">{t.teacher.noClassesYet}</p>
      </section>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Compact Class & Date Selector Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs">
        <div className="flex items-center gap-2">
          {mode === "attendance" ? (
            <Calendar className="h-4 w-4 text-[var(--role-soft-ink)]" />
          ) : (
            <CalendarClock className="h-4 w-4 text-[var(--role-soft-ink)]" />
          )}
          <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
            {mode === "attendance" ? t.teacher.attendanceTitle : t.teacher.ttTitle}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              {t.teacher.selectClassLabel}
            </label>
            <select
              value={selectedClassId}
              onChange={(e) => void handleSelectClassWithGuard(e.target.value)}
              className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)]"
            >
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
          </div>

          {mode === "attendance" && (
            <>
              <div className="flex items-center gap-1.5">
                <label className="text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.attDateLabel}
                </label>
                <div className="relative inline-flex min-w-[132px] items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1 text-xs text-[var(--ink-primary)] transition-colors focus-within:border-[var(--surface-border-focus)] focus-within:ring-1 focus-within:ring-[var(--input-focus-ring)]">
                  <span data-testid="attendance-date-display" className="tabular-nums">
                    {recordDate || (locale === "zh-CN" ? "选择日期" : "YYYY-MM-DD")}
                  </span>
                  <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                  <input
                    type="date"
                    lang={locale}
                    aria-label={t.teacher.attDateLabel}
                    value={recordDate}
                    onClick={(e) => {
                      try {
                        e.currentTarget.showPicker?.();
                      } catch {
                        // Ignore browsers without showPicker
                      }
                    }}
                    onChange={(e) => void handleChangeDateWithGuard(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <label className="text-xs font-medium text-[var(--ink-secondary)]">
                  {t.classroomOps.periodSelectLabel}
                </label>
                <select
                  data-testid="attendance-period-select"
                  value={selectedSlotId}
                  onChange={(e) => {
                    setSelectedSlotId(e.target.value);
                    setAttendanceViewMode("period");
                  }}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)]"
                >
                  <option value="">{t.classroomOps.periodFullDayOption}</option>
                  {dayTimetableSlots.map((slot) => (
                    <option key={slot.id} value={slot.id}>
                      {slot.periodLabel ? `${slot.periodLabel} · ` : ""}
                      {slot.startTime}-{slot.endTime} {slot.subject}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                data-testid="attendance-overview-toggle"
                onClick={() =>
                  setAttendanceViewMode((v) => (v === "overview" ? "period" : "overview"))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  attendanceViewMode === "overview"
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                <span>
                  {attendanceViewMode === "overview"
                    ? t.classroomOps.periodEditToggle
                    : t.classroomOps.periodOverviewToggle}
                </span>
              </button>

              {featureFlags.enableClassroomToolkit && (
                <button
                  type="button"
                  data-testid="open-classroom-toolkit-btn"
                  onClick={() => setToolkitOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t.classroomOps.toolkitOpenBtn}</span>
                </button>
              )}
            </>
          )}
        </div>
      </section>

      {/* Attendance Mode */}
      {mode === "attendance" && (
        <div className="space-y-3.5">
          <AiPrefillBanner
            appliedDraft={attDraftConsumer.appliedDraft}
            canUndo={attDraftConsumer.canUndo}
            onUndo={attDraftConsumer.undoDraft}
            onDismiss={attDraftConsumer.dismissBanner}
          />
          {/* Teacher Pending Leave Requests Queue (Compact single-line when empty) */}
          <section
            data-testid="teacher-leave-queue"
            className={`rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs ${
              leaveRequests.length === 0 && !leaveFeedback && !leaveError
                ? "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                : "p-4"
            }`}
          >
            <div className={`flex flex-wrap items-center justify-between gap-2 ${leaveRequests.length > 0 || leaveFeedback || leaveError ? "mb-3" : ""}`}>
              <div className="flex items-center gap-2">
                <FileCheck2 className="h-4 w-4 text-[var(--role-soft-ink)]" />
                <h3 className="text-xs font-semibold text-[var(--ink-primary)] sm:text-sm">
                  {t.loop9.leaveReviewQueueTitle}
                </h3>
                {leaveRequests.filter((r) => r.status === "pending").length > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 tabular-nums">
                    {leaveRequests.filter((r) => r.status === "pending").length}{" "}
                    {t.loop9.leavePendingBadge}
                  </span>
                )}
              </div>
            </div>

            {leaveFeedback && (
              <p className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
                {leaveFeedback}
              </p>
            )}
            {leaveOverwriteWarning && (
              <div
                data-testid="leave-overwrite-warning"
                className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-900"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{leaveOverwriteWarning}</span>
              </div>
            )}
            {leaveError && (
              <p className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {leaveError}
              </p>
            )}

            {leaveRequests.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">{t.loop9.leaveEmpty}</p>
            ) : (
              <div className="space-y-2.5">
                {leaveRequests.map((lr) => {
                  const isPending = lr.status === "pending";
                  const statusBadge =
                    lr.status === "approved"
                      ? "bg-emerald-100 text-emerald-700"
                      : lr.status === "rejected"
                        ? "bg-rose-100 text-rose-700"
                        : lr.status === "cancelled"
                          ? "bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                          : "bg-amber-100 text-amber-800";
                  const statusText =
                    lr.status === "approved"
                      ? t.loop9.leaveStatusApproved
                      : lr.status === "rejected"
                        ? t.loop9.leaveStatusRejected
                        : lr.status === "cancelled"
                          ? t.loop9.leaveStatusCancelled
                          : t.loop9.leaveStatusPending;
                  return (
                    <div
                      key={lr.id}
                      id={`teacher-leave-${lr.id}`}
                      className={`rounded-xl border p-3.5 transition ${
                        highlightedLeaveId === lr.id
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/80 ring-2 ring-[var(--role-border)]"
                          : "border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-[var(--ink-primary)]">
                              {pick(lr.studentName ?? lr.studentId, lr.studentNameEn ?? lr.studentName ?? lr.studentId)}
                            </span>
                            <span className="rounded-md bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                              {lr.leaveType === "sick"
                                ? t.loop9.leaveTypeSick
                                : t.loop9.leaveTypePersonal}
                            </span>
                            <span className="text-xs text-[var(--ink-secondary)] tabular-nums">
                              {lr.startDate} ~ {lr.endDate}
                            </span>
                            {lr.durationSlot && lr.durationSlot !== "full_day" && (
                              <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                                {lr.durationSlot === "morning"
                                  ? t.loop9.leaveDurationMorning
                                  : t.loop9.leaveDurationAfternoon}
                              </span>
                            )}
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadge}`}>
                              {statusText}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--ink-secondary)]">{lr.reason}</p>
                          {lr.attachmentKey && (
                            <a
                              href={buildStorageDownloadUrl(lr.attachmentKey, "inline")}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                            >
                              <Download className="h-3 w-3" />
                              <span>{lr.attachmentName || t.loop9.leaveViewAttachment}</span>
                            </a>
                          )}
                        </div>

                        {isPending && (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={reviewNotes[lr.id] ?? ""}
                              onChange={(e) =>
                                setReviewNotes((prev) => ({ ...prev, [lr.id]: e.target.value }))
                              }
                              placeholder={t.loop9.leaveReviewNotePlaceholder}
                              className="w-44 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1 text-xs text-[var(--ink-primary)]"
                            />
                            <button
                              type="button"
                              disabled={reviewingLeaveId === lr.id}
                              onClick={() => void handleReviewLeave(lr.id, "approved")}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {t.loop9.leaveApproveBtn}
                            </button>
                            <button
                              type="button"
                              disabled={reviewingLeaveId === lr.id}
                              onClick={() => void handleReviewLeave(lr.id, "rejected")}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                            >
                              {t.loop9.leaveRejectBtn}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="grid gap-6 xl:grid-cols-5">
          <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs xl:col-span-3">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                {activeClass ? pick(activeClass.className, activeClass.classNameEn) : ""} ·{" "}
                {recordDate}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    data-testid="notify-guardians-checkbox"
                    checked={notifyGuardiansOnAnomaly}
                    onChange={(e) => setNotifyGuardiansOnAnomaly(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--role-primary)]"
                  />
                  <span>{t.loop9.attNotifyGuardiansLabel}</span>
                </label>
                <button
                  type="button"
                  onClick={handleMarkAllPresent}
                  disabled={students.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  <span>{t.teacher.attMarkAllPresentBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAttendance()}
                  disabled={savingAttendance || students.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingAttendance ? t.common.saving : t.teacher.attSaveBulkBtn}</span>
                </button>
              </div>
            </div>

            {attNotice && (
              <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                {attNotice}
              </p>
            )}
            {attError && <p className="mb-3 text-xs font-medium text-rose-600">{attError}</p>}

            {loadingAttendance ? (
              <TableSkeleton rows={5} cols={3} />
            ) : attendanceViewMode === "overview" ? (
              <div data-testid="attendance-day-overview" className="space-y-3">
                <h4 className="text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.classroomOps.periodOverviewTitle} ({recordDate})
                </h4>
                {dayAllRecords.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[var(--ink-muted)]">
                    {t.classroomOps.periodOverviewEmpty}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                          <th className="px-3 py-2 font-semibold">{t.teacher.gbStudentCol}</th>
                          <th className="px-3 py-2 font-semibold">{t.classroomOps.periodSelectLabel}</th>
                          <th className="px-3 py-2 font-semibold">{pick("状态", "Status")}</th>
                          <th className="px-3 py-2 font-semibold">{t.teacher.ttNoteLabel}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--surface-border)]">
                        {dayAllRecords.map((rec) => (
                          <tr key={rec.id}>
                            <td className="px-3 py-2 font-medium text-[var(--ink-primary)]">
                              {pick(rec.studentName, rec.studentNameEn || rec.studentName)}
                            </td>
                            <td className="px-3 py-2 text-[var(--ink-secondary)]">
                              {rec.periodLabel ||
                                (rec.timetableSlotId
                                  ? rec.timetableSlotId
                                  : t.classroomOps.periodFullDayOption)}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  rec.status === "present"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : rec.status === "late"
                                      ? "bg-amber-100 text-amber-800"
                                      : rec.status === "absent"
                                        ? "bg-rose-100 text-rose-700"
                                        : "bg-sky-100 text-sky-700"
                                }`}
                              >
                                {attendanceLabel(rec.status)}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-[var(--ink-muted)]">
                              {pick(rec.noteZh, rec.noteEn) || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : students.length === 0 ? (
              <p className="py-8 text-center text-sm text-[var(--ink-muted)]">{t.teacher.attNoStudents}</p>
            ) : (
              <ContentFadeIn className="space-y-3">
                {students.map((stu) => {
                  const entry = draftStatuses[stu.studentId] ?? { status: "present", note: "" };
                  return (
                    <div
                      key={stu.studentId}
                      className="rounded-xl border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[var(--ink-primary)]">
                            {pick(stu.displayName, stu.displayNameEn)}
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">{stu.email}</p>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {ATTENDANCE_STATUSES.map((st) => {
                            const active = entry.status === st;
                            const activeStyle =
                              st === "present"
                                ? "bg-emerald-600 text-white border-emerald-600"
                                : st === "late"
                                  ? "bg-amber-500 text-white border-amber-500"
                                  : st === "absent"
                                    ? "bg-rose-600 text-white border-rose-600"
                                    : "bg-sky-600 text-white border-sky-600";
                            return (
                              <button
                                key={st}
                                type="button"
                                onClick={() =>
                                  setDraftStatuses((prev) => ({
                                    ...prev,
                                    [stu.studentId]: { ...entry, status: st },
                                  }))
                                }
                                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                  active
                                    ? activeStyle
                                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                }`}
                              >
                                {attendanceLabel(st)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <input
                        type="text"
                        value={entry.note}
                        onChange={(e) =>
                          setDraftStatuses((prev) => ({
                            ...prev,
                            [stu.studentId]: { ...entry, note: e.target.value },
                          }))
                        }
                        placeholder={t.teacher.attNotePlaceholder}
                        className="mt-2.5 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>
                  );
                })}
              </ContentFadeIn>
            )}
          </section>

          <section className="min-w-0 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs xl:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                {t.teacher.attHistoryTitle}
              </h3>
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                {t.teacher.attRecordsCount.replace("{count}", String(historyRecords.length))}
              </span>
            </div>

            {/* Date Range Filter */}
            <div className="mb-3 flex flex-wrap items-end gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-2.5">
              <div className="flex-1 min-w-[116px]">
                <label className="mb-0.5 block text-[10px] font-medium text-[var(--ink-muted)]">
                  {t.teacher.attRangeFromLabel}
                </label>
                <div className="relative flex items-center justify-between gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs text-[var(--ink-primary)] transition-colors focus-within:border-[var(--surface-border-focus)] focus-within:ring-1 focus-within:ring-[var(--input-focus-ring)]">
                  <span className="truncate tabular-nums">
                    {historyFromDate || (locale === "zh-CN" ? "YYYY-MM-DD" : "Start date")}
                  </span>
                  <Calendar className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                  <input
                    type="date"
                    lang={locale}
                    aria-label={t.teacher.attRangeFromLabel}
                    value={historyFromDate}
                    onClick={(e) => {
                      try {
                        e.currentTarget.showPicker?.();
                      } catch {
                        // Ignore browsers without showPicker
                      }
                    }}
                    onChange={(e) => setHistoryFromDate(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
              </div>
              <div className="flex-1 min-w-[116px]">
                <label className="mb-0.5 block text-[10px] font-medium text-[var(--ink-muted)]">
                  {t.teacher.attRangeToLabel}
                </label>
                <div className="relative flex items-center justify-between gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs text-[var(--ink-primary)] transition-colors focus-within:border-[var(--surface-border-focus)] focus-within:ring-1 focus-within:ring-[var(--input-focus-ring)]">
                  <span className="truncate tabular-nums">
                    {historyToDate || (locale === "zh-CN" ? "YYYY-MM-DD" : "End date")}
                  </span>
                  <Calendar className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                  <input
                    type="date"
                    lang={locale}
                    aria-label={t.teacher.attRangeToLabel}
                    value={historyToDate}
                    onClick={(e) => {
                      try {
                        e.currentTarget.showPicker?.();
                      } catch {
                        // Ignore browsers without showPicker
                      }
                    }}
                    onChange={(e) => setHistoryToDate(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
              </div>
              {(historyFromDate || historyToDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoryFromDate("");
                    setHistoryToDate("");
                  }}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {t.teacher.attClearRangeBtn}
                </button>
              )}
            </div>

            {historyGroupedByDate.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--ink-muted)]">{t.common.noData}</p>
            ) : (
              <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
                {historyGroupedByDate.map(([dateKey, recs], idx) => {
                  const isOpen = expandedHistoryDates[dateKey] ?? idx === 0;
                  const presentCnt = recs.filter((r) => r.status === "present").length;
                  const absentCnt = recs.filter((r) => r.status === "absent").length;
                  const lateCnt = recs.filter((r) => r.status === "late").length;
                  return (
                    <div
                      key={dateKey}
                      className="overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistoryDates((prev) => ({
                            ...prev,
                            [dateKey]: !isOpen,
                          }))
                        }
                        className="flex w-full items-center justify-between gap-2 bg-[var(--surface-card)] px-3 py-2 text-left text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          {isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                          )}
                          <span>{dateKey}</span>
                        </span>
                        <span className="flex items-center gap-1.5 text-[10px] font-medium tabular-nums">
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                            {t.common.statusPresent} {presentCnt}
                          </span>
                          {lateCnt > 0 && (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
                              {t.common.statusLate} {lateCnt}
                            </span>
                          )}
                          {absentCnt > 0 && (
                            <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">
                              {t.common.statusAbsent} {absentCnt}
                            </span>
                          )}
                        </span>
                      </button>
                      {isOpen && (
                        <div className="divide-y divide-[var(--surface-border)] border-t border-[var(--surface-border-subtle)]">
                          {recs.map((rec) => (
                            <div
                              key={rec.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-[var(--ink-primary)]">
                                  {pick(rec.studentName, rec.studentNameEn)}
                                </p>
                                {pick(rec.noteZh, rec.noteEn) && (
                                  <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                                    {pick(rec.noteZh, rec.noteEn)}
                                  </p>
                                )}
                              </div>
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  rec.status === "present"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : rec.status === "absent"
                                      ? "bg-rose-100 text-rose-700"
                                      : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {attendanceLabel(rec.status)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          </div>
        </div>
      )}

      {/* Timetable Mode */}
      {mode === "timetable" && (
        <div className="space-y-4">
          {/* Loop 7: School-wide 3-View Switcher + CSV Import + Smart Auto-Schedule Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-3 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTimetableViewMode("class")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold transition ${
                    timetableViewMode === "class"
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <span>{t.loop7.viewByClass}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTimetableViewMode("teacher")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold transition ${
                    timetableViewMode === "teacher"
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>{t.loop7.viewByTeacher}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTimetableViewMode("room")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold transition ${
                    timetableViewMode === "room"
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  <span>{t.loop7.viewByRoom}</span>
                </button>
              </div>

              {timetableViewMode === "teacher" &&
                (schoolTeachers.length > 0 ? (
                  <select
                    value={selectedTeacherView}
                    onChange={(e) => setSelectedTeacherView(e.target.value)}
                    aria-label={t.loop7.selectTeacherView}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    {schoolTeachers.map((teacher) => (
                      <option key={teacher} value={teacher}>
                        {teacher}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="rounded-xl bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--ink-muted)]">
                    {t.loop7.emptyTeacherView}
                  </span>
                ))}

              {timetableViewMode === "room" &&
                (schoolRooms.length > 0 ? (
                  <select
                    value={selectedRoomView}
                    onChange={(e) => setSelectedRoomView(e.target.value)}
                    aria-label={t.loop7.selectRoomView}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    {schoolRooms.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="rounded-xl bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--ink-muted)]">
                    {t.loop7.emptyRoomView}
                  </span>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="timetable-add-slot-btn"
                onClick={openNewSlotDrawer}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.teacher.ttAddSlotBtn}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCsvError(null);
                  setCsvFeedback(null);
                  setCsvModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t.loop7.timetableCsvImportBtn}</span>
              </button>
              {featureFlags.enableSchoolAutoSchedule && (
                <button
                  type="button"
                  data-testid="open-auto-schedule-btn"
                  onClick={openAutoScheduleModal}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t.loop7.autoScheduleBtn}</span>
                </button>
              )}
            </div>
          </div>

          {/* Full-Width 2D Weekly Timetable Matrix Grid */}
          <section
            data-testid="weekly-timetable-section"
            className="min-w-0 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-[var(--ink-muted)]">{t.teacher.ttClickEmptyHint}</p>
                <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setWeekStart((w) => addDaysToIso(w, -7))}
                    title={t.classroomOps.ttPrevWeek}
                    className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekStart(getMondayOfDate(todayDateString()))}
                    className="px-1.5 font-medium text-[var(--ink-secondary)] tabular-nums hover:text-[var(--role-soft-ink)]"
                  >
                    {weekStart} ~ {weekEnd}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekStart((w) => addDaysToIso(w, 7))}
                    title={t.classroomOps.ttNextWeek}
                    className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {showWeekend && (
                  <span
                    data-testid="timetable-weekend-scroll-hint"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-muted)]"
                  >
                    <ArrowLeftRight className="h-3 w-3 shrink-0" />
                    <span>{t.classroomOps.ttWeekendScrollHint}</span>
                  </span>
                )}
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={showWeekend}
                    onChange={(e) => setShowWeekend(e.target.checked)}
                    className="rounded border-[var(--surface-border)] text-[var(--role-soft-ink)] focus:ring-[var(--role-primary)]"
                  />
                  <span>{t.teacher.ttShowWeekendToggle}</span>
                </label>
              </div>
            </div>

            {loadingSlots ? (
              <TimelineSkeleton count={4} />
            ) : (
              <div className="relative">
                <div className="w-full overflow-x-auto">
                  <table
                    data-testid="weekly-timetable-grid"
                    className={`w-full table-fixed border-collapse text-left text-xs ${
                      showWeekend ? "min-w-[960px]" : "min-w-[640px] md:min-w-0"
                    }`}
                  >
                    <thead>
                      <tr className="border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/80 text-[var(--ink-secondary)]">
                        <th className="w-20 px-2 py-2 font-semibold">
                          <Clock className="inline h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                        </th>
                        {visibleDays.map((day) => (
                          <th key={day} className="px-2 py-2 text-center font-semibold text-[var(--role-soft-ink)]">
                            {dayLabel(day)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--surface-border)]">
                      {timeRows.map((row) => (
                        <tr key={`${row.startTime}-${row.endTime}`} className="align-top">
                          <td className="border-r border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/50 px-2 py-2.5 tabular-nums">
                            {row.periodLabel && (
                              <p className="text-[11px] font-semibold text-[var(--ink-primary)]">
                                {row.periodLabel}
                              </p>
                            )}
                            <p className="text-[10px] text-[var(--ink-muted)]">
                              {row.startTime}-{row.endTime}
                            </p>
                          </td>
                          {visibleDays.map((day) => {
                            const cellSlots = displayedSlots.filter(
                              (s) =>
                                s.dayOfWeek === day &&
                                s.startTime === row.startTime &&
                                s.endTime === row.endTime,
                            );
                            return (
                              <td key={day} className="border-r border-[var(--surface-border-subtle)] p-1.5 last:border-r-0">
                                {cellSlots.length === 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingSlotId(null);
                                      setDayOfWeek(day);
                                      setStartTime(row.startTime);
                                      setEndTime(row.endTime);
                                      setPeriodLabel(row.periodLabel);
                                      setSubject(activeClass?.subject ?? "");
                                      setRoom("");
                                      setNote("");
                                      setTeacherUserId("");
                                      setServerConflicts([]);
                                      setTtError(null);
                                      setSlotDrawerOpen(true);
                                    }}
                                    className="group flex h-20 w-full items-center justify-center rounded-lg border border-dashed border-transparent text-[var(--ink-muted)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)]/60 hover:text-[var(--role-soft-ink)]"
                                    title={t.teacher.ttAddSlotBtn}
                                    aria-label={t.teacher.ttAddSlotBtn}
                                  >
                                    <Plus className="h-4 w-4 opacity-0 transition group-hover:opacity-100" />
                                  </button>
                                ) : (
                                  <div className="space-y-1.5">
                                    {cellSlots.map((slot) => {
                                      const isEditing = editingSlotId === slot.id;
                                      const dayDate = weekDateByDay[day];
                                      const activeOverride = weekOverrides.find(
                                        (ov) => ov.baseSlotId === slot.id && ov.overrideDate === dayDate,
                                      );
                                      const isCancelled = activeOverride?.overrideType === "cancelled";
                                      return (
                                        <div
                                          key={slot.id}
                                          className={`group relative min-w-0 rounded-lg border p-1.5 transition ${
                                            isEditing
                                              ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-1 ring-[var(--role-primary)]"
                                              : isCancelled
                                                ? "border-[var(--surface-border)] bg-[var(--surface-muted)]/80 opacity-75"
                                                : activeOverride
                                                  ? "border-amber-300 bg-amber-50/70"
                                                  : "border-[var(--role-border)] bg-[var(--role-soft)]/60 hover:border-[var(--role-border)]"
                                          }`}
                                        >
                                          {activeOverride && (
                                            <div className="mb-1 flex items-center justify-between gap-1">
                                              <span
                                                className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                                  activeOverride.overrideType === "cancelled"
                                                    ? "bg-[var(--surface-hover)] text-[var(--ink-secondary)]"
                                                    : "bg-amber-200 text-amber-900"
                                                }`}
                                              >
                                                {activeOverride.overrideType === "substitute"
                                                  ? t.classroomOps.ttOverrideBadgeSubstitute
                                                  : activeOverride.overrideType === "reschedule"
                                                    ? t.classroomOps.ttOverrideBadgeReschedule
                                                    : t.classroomOps.ttOverrideBadgeCancelled}
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() => void handleCancelOverride(activeOverride.id)}
                                                className="text-[10px] font-medium text-amber-800 hover:underline"
                                              >
                                                {t.classroomOps.ttOverrideCancelBtn}
                                              </button>
                                            </div>
                                          )}
                                          <div className="flex items-start justify-between gap-1">
                                            <button
                                              type="button"
                                              onClick={() => startEditSlot(slot)}
                                              className="block min-w-0 flex-1 text-left"
                                            >
                                              <p
                                                className={`truncate text-xs font-semibold ${
                                                  isCancelled
                                                    ? "text-[var(--ink-muted)] line-through"
                                                    : "text-[var(--ink-primary)]"
                                                }`}
                                              >
                                                {activeOverride?.subject || slot.subject}
                                              </p>
                                              {timetableViewMode !== "class" && slot.className && (
                                                <p className="mt-0.5 truncate text-[10px] font-medium text-[var(--role-soft-ink)]">
                                                  {slot.className}
                                                </p>
                                              )}
                                              {(activeOverride?.teacherName || slot.teacherName) && (
                                                <p className="mt-0.5 truncate text-[10px] text-[var(--ink-secondary)]">
                                                  {activeOverride?.teacherName || slot.teacherName}
                                                </p>
                                              )}
                                              {(activeOverride?.room || slot.room) && (
                                                <p className="mt-0.5 truncate text-[10px] text-[var(--ink-muted)]">
                                                  {activeOverride?.room || slot.room}
                                                </p>
                                              )}
                                            </button>
                                            <div className="flex shrink-0 items-center gap-0.5 opacity-75 group-hover:opacity-100">
                                              <button
                                                type="button"
                                                onClick={() => startEditSlot(slot)}
                                                title={t.teacher.lpEditBtn}
                                                aria-label={t.teacher.lpEditBtn}
                                                className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--role-soft-ink)]"
                                              >
                                                <Edit3 className="h-3 w-3" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handleDeleteSlot(slot.id)}
                                                title={t.teacher.lpDeleteBtn}
                                                aria-label={t.teacher.lpDeleteBtn}
                                                className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-rose-600"
                                              >
                                                <Trash2 className="h-3 w-3" />
                                              </button>
                                            </div>
                                          </div>
                                          <div
                                            data-testid="timetable-card-actions"
                                            className="mt-2 flex items-center justify-between gap-0.5 border-t border-[var(--surface-border)] pt-1.5"
                                          >
                                            {onOpenAttendanceForSlot && !isCancelled && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  onOpenAttendanceForSlot({
                                                    classId: slot.classId,
                                                    date: dayDate,
                                                    slotId: slot.id,
                                                  })
                                                }
                                                title={t.classroomOps.ttQuickAttendance}
                                                aria-label={t.classroomOps.ttQuickAttendance}
                                                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-0.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-[var(--surface-card)]"
                                              >
                                                <ClipboardCheck className="h-2.5 w-2.5 shrink-0" />
                                                <span>{t.classroomOps.ttQuickAttendanceShort}</span>
                                              </button>
                                            )}
                                            {onOpenLessonPrepForSlot && !isCancelled && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  onOpenLessonPrepForSlot({
                                                    classId: slot.classId,
                                                    subject: slot.subject,
                                                  })
                                                }
                                                title={t.classroomOps.ttQuickLessonPrep}
                                                aria-label={t.classroomOps.ttQuickLessonPrep}
                                                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-0.5 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-[var(--surface-card)]"
                                              >
                                                <BookOpen className="h-2.5 w-2.5 shrink-0" />
                                                <span>{t.classroomOps.ttQuickLessonPrepShort}</span>
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() => openOverrideModal(slot, dayDate)}
                                              title={t.classroomOps.ttQuickOverride}
                                              aria-label={t.classroomOps.ttQuickOverride}
                                              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-0.5 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-[var(--surface-card)]"
                                            >
                                              <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
                                              <span>{t.classroomOps.ttQuickOverrideShort}</span>
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {showWeekend && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-white/90 to-transparent xl:hidden"
                  />
                )}
              </div>
            )}
          </section>

          {/* Right Slide-Over Drawer: Add / Edit Timetable Slot with 3D Conflict Detection */}
          <Dialog
            open={slotDrawerOpen}
            onClose={closeSlotDrawer}
            variant="drawer"
            maxWidthClassName="max-w-md"
            ariaLabel={editingSlotId ? t.teacher.ttUpdateSlotBtn : t.teacher.ttAddSlotBtn}
          >
            <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
              <div className="flex items-center gap-2">
                <PlusCircle className="h-4 w-4 text-[var(--role-soft-ink)]" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {editingSlotId ? t.teacher.ttUpdateSlotBtn : t.teacher.ttAddSlotBtn}
                </h3>
              </div>
              <button
                type="button"
                data-testid="timetable-drawer-close-btn"
                onClick={closeSlotDrawer}
                aria-label={t.common.closeDialog}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={handleSubmitSlot}
              data-testid="timetable-slot-drawer-form"
              className="flex flex-1 flex-col overflow-y-auto p-5"
            >
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.ttDayLabel}
                    </label>
                    <select
                      value={dayOfWeek}
                      onChange={(e) => setDayOfWeek(e.target.value as DayOfWeek)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                    >
                      {DAYS_ORDER.map((d) => (
                        <option key={d} value={d}>
                          {dayLabel(d)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.ttPeriodLabel}
                    </label>
                    <input
                      type="text"
                      value={periodLabel}
                      onChange={(e) => setPeriodLabel(e.target.value)}
                      placeholder={t.teacher.ttPeriodPlaceholder}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.ttStartTimeLabel}
                    </label>
                    <Time24Select
                      required
                      value={startTime}
                      onChange={setStartTime}
                      ariaLabel={t.teacher.ttStartTimeLabel}
                      testId="timetable-start-time-select"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.ttEndTimeLabel}
                    </label>
                    <Time24Select
                      required
                      value={endTime}
                      onChange={setEndTime}
                      ariaLabel={t.teacher.ttEndTimeLabel}
                      testId="timetable-end-time-select"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.ttSubjectLabel}
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder={t.teacher.subjectPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.classroomOps.ttTeacherLabel}
                  </label>
                  <select
                    data-testid="timetable-teacher-select"
                    value={teacherUserId}
                    onChange={(e) => setTeacherUserId(e.target.value)}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    <option value="">{t.classroomOps.ttTeacherDefaultSelf}</option>
                    {schoolTeacherOptions.map((teacher) => (
                      <option key={teacher.id} value={teacher.id}>
                        {pick(teacher.displayName, teacher.displayNameEn || teacher.displayName)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.ttRoomLabel}
                  </label>
                  <input
                    type="text"
                    value={room}
                    onChange={(e) => setRoom(e.target.value)}
                    placeholder={t.teacher.ttRoomPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.ttNoteLabel}
                  </label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t.teacher.ttNotePlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>

                {/* Loop 7: Real-time 3D Conflict Detection Alert & Recommended Free Slots */}
                {activeConflicts.length > 0 && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50/90 p-3 text-xs text-rose-800">
                    <div className="flex items-center gap-1.5 font-semibold text-rose-700">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>{t.loop7.conflictDetectedTitle}</span>
                    </div>
                    <ul className="mt-1.5 space-y-1 text-[11px]">
                      {activeConflicts.map((c, idx) => (
                        <li key={`${c.type}-${idx}`} className="flex items-start gap-1.5">
                          <span className="mt-0.5 shrink-0 rounded bg-rose-200/80 px-1 py-0.5 text-[10px] font-semibold text-rose-900">
                            {c.type === "class"
                              ? t.loop7.conflictClassOverlap
                              : c.type === "teacher"
                                ? t.loop7.conflictTeacherOverlap
                                : t.loop7.conflictRoomOverlap}
                          </span>
                          <span>{c.message}</span>
                        </li>
                      ))}
                    </ul>
                    {recommendedSlots.length > 0 && (
                      <div className="mt-2.5 border-t border-rose-200/70 pt-2">
                        <p className="mb-1.5 text-[11px] font-semibold text-rose-900">
                          {t.loop7.recommendedFreeSlots}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {recommendedSlots.map((rec, idx) => (
                            <button
                              key={`${rec.dayOfWeek}-${rec.startTime}-${idx}`}
                              type="button"
                              onClick={() => {
                                setDayOfWeek(rec.dayOfWeek);
                                setStartTime(rec.startTime);
                                setEndTime(rec.endTime);
                                setPeriodLabel(rec.periodLabel);
                                setServerConflicts([]);
                                setTtError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-[var(--surface-card)] px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50"
                            >
                              <Check className="h-3 w-3" />
                              <span>
                                {dayLabel(rec.dayOfWeek)} {rec.startTime}-{rec.endTime}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {ttError && <p className="text-xs font-medium text-rose-600">{ttError}</p>}
              </div>

              <div className="mt-auto flex items-center gap-2 border-t border-[var(--surface-border-subtle)] pt-4">
                <button
                  type="submit"
                  disabled={savingSlot || !subject.trim()}
                  className="flex-1 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  {savingSlot
                    ? t.common.saving
                    : editingSlotId
                      ? t.teacher.ttUpdateSlotBtn
                      : t.teacher.ttAddSlotBtn}
                </button>
                <button
                  type="button"
                  onClick={closeSlotDrawer}
                  className="rounded-xl border border-[var(--surface-border)] px-3 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {editingSlotId ? t.teacher.ttCancelEditBtn : t.confirm.cancel}
                </button>
              </div>
            </form>
          </Dialog>

          {/* Loop 7: Timetable 2D Matrix / Excel / CSV Batch Import Modal */}
          <Dialog
            open={csvModalOpen}
            onClose={() => setCsvModalOpen(false)}
            variant="modal"
            ariaLabel={t.loop7.timetableCsvTitle}
            panelClassName="w-full max-w-2xl rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
          >
            <div className="max-h-[85vh] space-y-4 overflow-y-auto">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-[var(--ink-primary)]">
                    {t.loop7.timetableCsvTitle}
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                    {t.loop7.timetableFileUploadHint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCsvModalOpen(false)}
                  className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Target Class & Worksheet Selectors */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
                    {t.loop7.timetableTargetClassLabel}
                  </span>
                  <select
                    data-testid="timetable-import-class-select"
                    value={csvTargetClassId || selectedClassId || classes[0]?.id || ""}
                    onChange={(e) => {
                      const nextClassId = e.target.value;
                      setCsvTargetClassId(nextClassId);
                      if (csvWorkbook) {
                        void recomputeTimetableFilePreview(csvWorkbook, csvSheetIndex, nextClassId);
                      } else if (csvText.trim()) {
                        void import("../../lib/timetable-import").then(({ parseTimetableCsvText }) => {
                          setCsvParsedTimetable(
                            parseTimetableCsvText(csvText, {
                              classes,
                              targetClassId: nextClassId,
                            }),
                          );
                        });
                      }
                    }}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--ink-primary)]"
                  >
                    {classes.map((cls) => (
                      <option key={cls.id} value={cls.id}>
                        {pick(cls.className, cls.classNameEn)}
                      </option>
                    ))}
                  </select>
                </label>

                {csvWorkbook && csvWorkbook.sheets.length > 1 && (
                  <label className="space-y-1 text-xs">
                    <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {t.loop7.timetableSheetLabel}
                    </span>
                    <select
                      data-testid="timetable-import-sheet-select"
                      value={csvSheetIndex}
                      onChange={(e) => {
                        const nextIdx = Number(e.target.value);
                        setCsvSheetIndex(nextIdx);
                        void recomputeTimetableFilePreview(csvWorkbook, nextIdx);
                      }}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--ink-primary)]"
                    >
                      {csvWorkbook.sheets.map((s, idx) => (
                        <option key={`${s.name}-${idx}`} value={idx}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {/* File Upload Dropzone (.xlsx / .csv) */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setCsvDragActive(true);
                }}
                onDragLeave={() => setCsvDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setCsvDragActive(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleTimetableFileSelected(file);
                }}
                onClick={() => csvFileInputRef.current?.click()}
                className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-4 py-3 text-center transition ${
                  csvDragActive
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)]/60"
                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] hover:border-[var(--role-border)]"
                }`}
              >
                <p className="text-xs font-semibold text-[var(--ink-primary)]">
                  {csvFileName ? csvFileName : t.loop7.timetableFileUploadBtn}
                </p>
                <p className="text-[11px] text-[var(--ink-muted)]">
                  .xlsx / .csv (UTF-8 &amp; GBK)
                </p>
                <input
                  ref={csvFileInputRef}
                  type="file"
                  accept=".xlsx,.csv,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleTimetableFileSelected(file);
                    e.target.value = "";
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {t.loop7.timetableCsvSubtitle}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const sampleClass = activeClass ?? classes[0];
                    const sampleSubject = sampleClass?.subject || t.teacher.subjectPlaceholder;
                    const sampleRoom = schoolRooms[0] || "302室";
                    const matrixSample = [
                      `节次\t周一\t周二\t周三\t周四\t周五`,
                      `第1节 08:00-08:45\t${sampleSubject} ${sampleRoom}\t语文\t英语\t${sampleSubject} ${sampleRoom}\t物理`,
                      `第2节 08:55-09:40\t语文\t${sampleSubject} ${sampleRoom}\t数学\t英语\t化学`,
                    ].join("\n");
                    setCsvFileName(null);
                    setCsvWorkbook(null);
                    setCsvText(matrixSample);
                    void import("../../lib/timetable-import").then(({ parseTimetableCsvText }) => {
                      setCsvParsedTimetable(
                        parseTimetableCsvText(matrixSample, {
                          classes,
                          targetClassId: csvTargetClassId || selectedClassId || classes[0]?.id,
                        }),
                      );
                    });
                  }}
                  className="shrink-0 text-xs font-semibold text-[var(--role-soft-ink)] hover:underline"
                >
                  {t.loop7.timetableCsvTemplate}
                </button>
              </div>

              <textarea
                rows={5}
                value={csvText}
                onChange={(e) => {
                  const val = e.target.value;
                  setCsvText(val);
                  if (csvFileName) {
                    setCsvFileName(null);
                    setCsvWorkbook(null);
                  }
                  if (!val.trim()) {
                    setCsvParsedTimetable(null);
                    setCsvError(null);
                    return;
                  }
                  void import("../../lib/timetable-import").then(({ parseTimetableCsvText }) => {
                    setCsvParsedTimetable(
                      parseTimetableCsvText(val, {
                        classes,
                        targetClassId: csvTargetClassId || selectedClassId || classes[0]?.id,
                      }),
                    );
                  });
                }}
                placeholder={`节次\t周一\t周二\t周三\t周四\t周五\n第1节 08:00-08:45\t数学 302室\t语文\t英语\t数学\t物理`}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />

              {/* Live Parsed Summary & Validation Errors */}
              {csvParsedTimetable && (
                <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                      {csvParsedTimetable.format === "matrix"
                        ? t.loop7.timetableFormatMatrixBadge
                        : t.loop7.timetableFormatLongBadge}
                    </span>
                    <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      {t.loop7.timetablePreviewSummary
                        .replace("{count}", String(csvParsedTimetable.slots.length))
                        .replace("{classes}", String(csvParsedTimetable.replaceClassIds.length))}
                    </span>
                  </div>

                  {csvParsedTimetable.errors.length > 0 && (
                    <div
                      role="alert"
                      data-testid="timetable-import-errors"
                      className="rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-2.5 text-[11px] text-[var(--tone-danger-ink)]"
                    >
                      <p className="font-semibold">
                        {t.loop7.timetableValidationErrorsTitle.replace(
                          "{count}",
                          String(csvParsedTimetable.errors.length),
                        )}
                      </p>
                      <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[10px]">
                        {csvParsedTimetable.errors.map((err, idx) => (
                          <li key={`${err.row}-${err.code}-${idx}`}>{err.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {csvError && <p className="text-xs font-medium text-[var(--tone-danger-ink)]">{csvError}</p>}
              {csvFeedback && (
                <p className="rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs font-medium text-[var(--tone-success-ink)]">
                  {csvFeedback}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCsvModalOpen(false)}
                  className="rounded-xl border border-[var(--surface-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {t.confirm.cancel}
                </button>
                <button
                  type="button"
                  disabled={
                    csvImporting ||
                    (!csvText.trim() && !csvParsedTimetable) ||
                    Boolean(csvParsedTimetable && csvParsedTimetable.errors.length > 0)
                  }
                  onClick={() => void handleImportTimetableCsv()}
                  className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {csvImporting ? t.common.loading : t.loop7.timetableCsvImportConfirm}
                </button>
              </div>
            </div>
          </Dialog>

          {/* Smart Timetable Assistant Modal (Gated by enableSchoolAutoSchedule) */}
          <Dialog
            open={featureFlags.enableSchoolAutoSchedule && autoModalOpen}
            onClose={() => setAutoModalOpen(false)}
            variant="modal"
            ariaLabel={t.loop7.autoScheduleTitle}
            panelClassName="w-full max-w-2xl rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-base font-bold text-[var(--ink-primary)]">
                    <Sparkles className="h-4 w-4 text-[var(--role-soft-ink)]" />
                    <span>{t.loop7.autoScheduleTitle}</span>
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{t.loop7.autoScheduleSubtitle}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoModalOpen(false)}
                  className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs">
                <div>
                  <span className="text-[var(--ink-muted)]">{t.loop7.autoScheduleClassCount}</span>
                  <p className="mt-0.5 text-sm font-bold text-[var(--ink-primary)]">
                    {autoConfigs.filter((c) => c.enabled).length} / {classes.length}
                  </p>
                </div>
                <div>
                  <label className="block text-[var(--ink-muted)]">
                    {t.loop7.autoSchedulePeriodsPerDay}
                  </label>
                  <select
                    value={autoPeriodsPerDay}
                    onChange={(e) => setAutoPeriodsPerDay(Number(e.target.value))}
                    className="mt-0.5 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs font-semibold text-[var(--ink-primary)]"
                  >
                    <option value={4}>4</option>
                    <option value={5}>5</option>
                    <option value={6}>6</option>
                  </select>
                </div>
              </div>

              {/* Editable real class scheduling configuration */}
              {autoConfigs.length > 0 && (
                <div className="space-y-2">
                  <div>
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">
                      {t.loop7.autoScheduleConfigTitle}
                    </p>
                    <p className="text-[11px] text-[var(--ink-muted)]">{t.loop7.autoScheduleConfigHint}</p>
                  </div>
                  <div className="max-h-52 overflow-y-auto rounded-xl border border-[var(--surface-border)]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 bg-[var(--surface-muted)] text-[11px] text-[var(--ink-muted)]">
                        <tr className="border-b border-[var(--surface-border)]">
                          <th className="px-2.5 py-1.5 font-semibold">{t.loop7.autoScheduleColClass}</th>
                          <th className="px-2 py-1.5 font-semibold">{t.loop7.autoScheduleColSubject}</th>
                          <th className="px-2 py-1.5 font-semibold">{t.loop7.autoScheduleColTeacher}</th>
                          <th className="px-2 py-1.5 font-semibold">{t.loop7.autoScheduleColRoom}</th>
                          <th className="px-2 py-1.5 font-semibold">{t.loop7.autoScheduleColWeeklyPeriods}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--surface-border)]">
                        {autoConfigs.map((cfg) => (
                          <tr key={cfg.classId} className={cfg.enabled ? "" : "opacity-50"}>
                            <td className="px-2.5 py-1.5">
                              <label className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                                <input
                                  type="checkbox"
                                  checked={cfg.enabled}
                                  onChange={(e) =>
                                    updateAutoConfig(cfg.classId, { enabled: e.target.checked })
                                  }
                                  className="rounded border-[var(--surface-border)] text-[var(--role-soft-ink)] focus:ring-[var(--role-primary)]"
                                />
                                <span className="truncate max-w-[110px]" title={cfg.className}>
                                  {cfg.className}
                                </span>
                              </label>
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={cfg.subject}
                                disabled={!cfg.enabled}
                                onChange={(e) =>
                                  updateAutoConfig(cfg.classId, { subject: e.target.value })
                                }
                                placeholder={t.loop7.autoScheduleSubjectPlaceholder}
                                className="w-24 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <span
                                className="block max-w-[96px] truncate text-[var(--ink-secondary)]"
                                title={cfg.teacherLabel || cfg.teacherUserId}
                              >
                                {cfg.teacherLabel || cfg.teacherUserId || "-"}
                              </span>
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={cfg.room}
                                disabled={!cfg.enabled}
                                onChange={(e) =>
                                  updateAutoConfig(cfg.classId, { room: e.target.value })
                                }
                                placeholder={t.loop7.autoScheduleRoomPlaceholder}
                                className="w-24 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <select
                                value={cfg.weeklyPeriods}
                                disabled={!cfg.enabled}
                                onChange={(e) =>
                                  updateAutoConfig(cfg.classId, {
                                    weeklyPeriods: Number(e.target.value),
                                  })
                                }
                                className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-1.5 py-1 text-xs font-medium text-[var(--ink-primary)]"
                              >
                                {[1, 2, 3, 4, 5, 6].map((n) => (
                                  <option key={n} value={n}>
                                    {n}
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={autoRunning || classes.length === 0}
                  onClick={handleRunAutoSchedule}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {autoRunning ? t.loop7.autoScheduleRunning : t.loop7.autoScheduleRunBtn}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={yalpsLoading || classes.length === 0}
                  onClick={() => void handleRunYalpsQuota()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  <span>{yalpsLoading ? t.common.loading : t.loop7.yalpsQuotaBtn}</span>
                </button>
              </div>

              {yalpsResult && (
                <div
                  className={`rounded-xl border px-3 py-2 text-xs ${
                    yalpsResult.feasible
                      ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
                      : "border-amber-200 bg-amber-50/80 text-amber-900"
                  }`}
                >
                  <span>
                    {t.loop7.yalpsQuotaResult
                      .replace("{status}", formatQuotaStatus(yalpsResult.status))
                      .replace("{count}", String(yalpsResult.assignments.length))}
                  </span>
                </div>
              )}

              {autoProgress && autoRunning && (
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs">
                  <p className="font-semibold text-[var(--role-soft-ink)]">
                    {autoProgress.phase === "construction"
                      ? t.loop7.autoSchedulePhaseConstruct
                      : t.loop7.autoSchedulePhaseOptimize}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-4 text-[var(--ink-secondary)]">
                    <span>
                      {t.loop7.autoScheduleConflictCount.replace(
                        "{count}",
                        String(Math.abs(autoProgress.score.hardScore)),
                      )}
                    </span>
                    <span>
                      {t.loop7.autoScheduleSoftScore}:{" "}
                      <strong>
                        {autoProgress.score.softScore >= -5
                          ? t.loop7.autoScheduleBalanceGood
                          : t.loop7.autoScheduleBalanceFair}
                      </strong>
                    </span>
                  </div>
                </div>
              )}

              {autoResult && (
                <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {autoResult.finalScore.hardScore === 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                          <CheckCircle2 className="h-3 w-3" />
                          {t.loop7.autoScheduleZeroConflictBadge}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                          <AlertTriangle className="h-3 w-3" />
                          {t.loop7.autoScheduleConflictCount.replace(
                            "{count}",
                            String(Math.abs(autoResult.finalScore.hardScore)),
                          )}
                        </span>
                      )}
                      <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                        {autoResult.finalScore.softScore >= -5
                          ? t.loop7.autoScheduleBalanceGood
                          : t.loop7.autoScheduleBalanceFair}
                      </span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {t.loop7.autoScheduleTotalSlots.replace(
                          "{count}",
                          String(autoResult.slots.length),
                        )}
                      </span>
                    </div>
                    <span className="text-[11px] text-[var(--ink-muted)]">
                      {t.loop7.autoScheduleElapsed}: {autoResult.durationMs}ms
                    </span>
                  </div>
                </div>
              )}

              {autoError && <p className="text-xs font-medium text-rose-600">{autoError}</p>}
              {autoSavedMsg && (
                <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
                  {autoSavedMsg}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAutoModalOpen(false)}
                  className="rounded-xl border border-[var(--surface-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {t.confirm.cancel}
                </button>
                {autoResult && autoResult.finalScore.hardScore === 0 && (
                  <button
                    type="button"
                    disabled={autoSaving}
                    onClick={handleSaveAutoSchedule}
                    className="rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {autoSaving ? t.loop7.autoScheduleSaving : t.loop7.autoScheduleSaveToDb}
                  </button>
                )}
              </div>
            </div>
          </Dialog>

          {/* Batch Overwrite Diff Preview & Secondary Confirmation Modal */}
          <Dialog
            open={bulkConfirm !== null}
            onClose={() => setBulkConfirm(null)}
            variant="modal"
            ariaLabel={t.loop7.bulkConfirmTitle}
            panelClassName="w-full max-w-lg rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
          >
            {bulkConfirm && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <div className="mt-0.5 rounded-lg bg-amber-100 p-1.5 text-amber-700">
                      <AlertTriangle className="h-4 w-4" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-[var(--ink-primary)]">
                        {t.loop7.bulkConfirmTitle}
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                        {bulkConfirm.source === "auto"
                          ? t.loop7.bulkConfirmSubtitleAuto
                          : t.loop7.bulkConfirmSubtitleCsv}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBulkConfirm(null)}
                    className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs font-medium text-amber-900">
                  {t.loop7.bulkConfirmTotalSummary
                    .replace("{classes}", String(bulkConfirm.preview.affectedClasses.length))
                    .replace("{existing}", String(bulkConfirm.preview.totalExistingCount))
                    .replace("{incoming}", String(bulkConfirm.preview.totalIncomingCount))}
                </div>

                <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--surface-border)]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-[var(--surface-muted)] text-[11px] text-[var(--ink-muted)]">
                      <tr className="border-b border-[var(--surface-border)]">
                        <th className="px-3 py-2 font-semibold">
                          {t.loop7.bulkConfirmAffectedClasses}
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          {t.loop7.bulkConfirmExistingSlots}
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          {t.loop7.bulkConfirmIncomingSlots}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--surface-border)]">
                      {bulkConfirm.preview.affectedClasses.map((item) => (
                        <tr key={item.classId}>
                          <td className="px-3 py-2 font-medium text-[var(--ink-primary)]">{item.className}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-amber-700">
                            {item.existingCount}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-700">
                            {item.incomingCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {bulkConfirm.preview.conflicts.length === 0 ? (
                  <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-medium text-emerald-800">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>{t.loop7.bulkConfirmConflictOk}</span>
                  </div>
                ) : (
                  <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-xs text-rose-800">
                    <div className="flex items-center gap-1.5 font-semibold text-rose-700">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        {t.loop7.bulkConfirmConflictWarn.replace(
                          "{count}",
                          String(bulkConfirm.preview.conflicts.length),
                        )}
                      </span>
                    </div>
                    <ul className="mt-1.5 max-h-24 space-y-1 overflow-y-auto text-[11px]">
                      {bulkConfirm.preview.conflicts.slice(0, 5).map((c, idx) => (
                        <li key={`${c.type}-${idx}`}>{c.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={autoSaving || csvImporting}
                    onClick={() => setBulkConfirm(null)}
                    className="rounded-xl border border-[var(--surface-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    {t.confirm.cancel}
                  </button>
                  <button
                    type="button"
                    disabled={autoSaving || csvImporting}
                    onClick={() => void handleConfirmBulkOverwrite()}
                    className="rounded-xl bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {autoSaving || csvImporting
                      ? t.loop7.autoScheduleSaving
                      : t.loop7.bulkConfirmActionBtn}
                  </button>
                </div>
              </div>
            )}
          </Dialog>

          {/* Temporary Single-Date Timetable Override Modal */}
          <Dialog
            open={overrideModalSlot !== null}
            onClose={() => setOverrideModalSlot(null)}
            variant="modal"
            ariaLabel={t.classroomOps.ttOverrideModalTitle}
            panelClassName="w-full max-w-md rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
          >
            {overrideModalSlot && (
              <form onSubmit={handleSaveOverride} className="space-y-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-[var(--ink-primary)]">
                      {t.classroomOps.ttOverrideModalTitle}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                      {overrideModalSlot.slot.subject} · {overrideModalSlot.date}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOverrideModalSlot(null)}
                    className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.classroomOps.ttOverrideTypeLabel}
                  </label>
                  <select
                    value={overrideType}
                    onChange={(e) => setOverrideType(e.target.value as TimetableOverrideType)}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    <option value="substitute">{t.classroomOps.ttOverrideTypeSubstitute}</option>
                    <option value="reschedule">{t.classroomOps.ttOverrideTypeReschedule}</option>
                    <option value="cancelled">{t.classroomOps.ttOverrideTypeCancelled}</option>
                  </select>
                </div>

                {overrideType !== "cancelled" && (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {t.teacher.ttSubjectLabel}
                      </label>
                      <input
                        type="text"
                        required
                        data-testid="override-subject-input"
                        value={overrideSubject}
                        onChange={(e) => setOverrideSubject(e.target.value)}
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {t.classroomOps.ttTeacherLabel}
                      </label>
                      <select
                        value={overrideTeacherId}
                        onChange={(e) => setOverrideTeacherId(e.target.value)}
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                      >
                        <option value="">{t.classroomOps.ttTeacherDefaultSelf}</option>
                        {schoolTeacherOptions.map((teacher) => (
                          <option key={teacher.id} value={teacher.id}>
                            {pick(teacher.displayName, teacher.displayNameEn || teacher.displayName)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                          {t.teacher.ttStartTimeLabel}
                        </label>
                        <Time24Select
                          value={overrideStartTime}
                          onChange={setOverrideStartTime}
                          ariaLabel={t.teacher.ttStartTimeLabel}
                          testId="override-start-time-select"
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                          {t.teacher.ttEndTimeLabel}
                        </label>
                        <Time24Select
                          value={overrideEndTime}
                          onChange={setOverrideEndTime}
                          ariaLabel={t.teacher.ttEndTimeLabel}
                          testId="override-end-time-select"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {t.teacher.ttRoomLabel}
                      </label>
                      <input
                        type="text"
                        value={overrideRoom}
                        onChange={(e) => setOverrideRoom(e.target.value)}
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.classroomOps.ttOverrideReasonLabel}
                  </label>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder={t.classroomOps.ttOverrideReasonPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>

                {overrideConflicts.length > 0 && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                    <div className="flex items-center gap-1.5 font-semibold text-rose-700">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>{t.loop7.conflictDetectedTitle}</span>
                    </div>
                    <ul className="mt-1.5 space-y-1 text-[11px]">
                      {overrideConflicts.map((c, idx) => (
                        <li key={idx}>{c.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {overrideError && (
                  <p className="text-xs font-medium text-rose-600">{overrideError}</p>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setOverrideModalSlot(null)}
                    className="rounded-xl border border-[var(--surface-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    {t.confirm.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={overrideSaving}
                    className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                  >
                    {overrideSaving ? t.common.saving : t.classroomOps.ttOverrideSaveBtn}
                  </button>
                </div>
              </form>
            )}
          </Dialog>
        </div>
      )}

      {/* Classroom Interactive Toolkit Drawer (Lazy-loaded & Gated by enableClassroomToolkit) */}
      {featureFlags.enableClassroomToolkit && toolkitOpen && (
        <Suspense fallback={null}>
          <LazyClassroomToolkitDrawer
            open={toolkitOpen}
            onClose={() => setToolkitOpen(false)}
            classId={selectedClassId}
            classNameLabel={activeClass ? pick(activeClass.className, activeClass.classNameEn) : ""}
            students={students}
            attendanceStatuses={Object.fromEntries(
              Object.entries(draftStatuses).map(([sid, val]) => [sid, val.status]),
            )}
            timetableSlotId={selectedSlotId}
          />
        </Suspense>
      )}
    </div>
  );
}
