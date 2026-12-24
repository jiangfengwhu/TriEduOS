import {
  Calendar,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  Plus,
  PlusCircle,
  Save,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type {
  AttendanceItem,
  BulkAttendanceEntry,
  ClassStudentSummary,
  DayOfWeek,
  SchoolClassSummary,
  TimetableSlot,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  bulkMarkAttendance,
  createTimetableSlot,
  deleteTimetableSlot,
  fetchClassAttendance,
  listClassTimetable,
  updateTimetableSlot,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { useConfirm } from "../ui/ConfirmDialog";
import { TableSkeleton, TimelineSkeleton } from "../ui/Skeleton";

interface AttendanceTimetablePanelProps {
  mode: "attendance" | "timetable";
  classes: SchoolClassSummary[];
  onRefreshDashboard: () => Promise<void>;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
}

const DAYS_ORDER: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS_ORDER: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];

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

export function AttendanceTimetablePanel({
  mode,
  classes,
  onRefreshDashboard,
  selectedClassId: controlledClassId,
  onSelectClassId,
}: AttendanceTimetablePanelProps) {
  const { t, pick } = useI18n();
  const confirm = useConfirm();
  const [localClassId, setLocalClassId] = useState<string>(
    controlledClassId || classes[0]?.id || "",
  );
  const selectedClassId =
    controlledClassId && classes.some((c) => c.id === controlledClassId)
      ? controlledClassId
      : localClassId;

  const setSelectedClassId = (nextId: string) => {
    setLocalClassId(nextId);
    onSelectClassId?.(nextId);
  };

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setLocalClassId(classes[0].id);
    } else if (selectedClassId && !classes.some((c) => c.id === selectedClassId)) {
      setLocalClassId(classes[0]?.id ?? "");
    }
  }, [classes, selectedClassId]);

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId],
  );

  // ---------------- Attendance State ----------------
  const [recordDate, setRecordDate] = useState<string>(todayDateString());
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
  const [attNotice, setAttNotice] = useState<string | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  const loadAttendance = useCallback(async () => {
    if (!selectedClassId) return;
    setLoadingAttendance(true);
    setAttError(null);
    try {
      const [dayRes, historyRes] = await Promise.all([
        fetchClassAttendance(selectedClassId, recordDate),
        fetchClassAttendance(selectedClassId, {
          fromDate: historyFromDate || undefined,
          toDate: historyToDate || undefined,
          limit: 150,
        }),
      ]);
      setStudents(dayRes.students);
      setHistoryRecords(historyRes.records);

      const nextDraft: Record<
        string,
        { status: "present" | "late" | "absent" | "excused"; note: string }
      > = {};
      for (const stu of dayRes.students) {
        const existing = dayRes.records.find(
          (rec) => rec.studentId === stu.studentId && rec.recordDate === recordDate,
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
  }, [historyFromDate, historyToDate, pick, recordDate, selectedClassId, t]);

  useEffect(() => {
    if (mode === "attendance" && selectedClassId) {
      void loadAttendance();
    }
  }, [mode, selectedClassId, recordDate, loadAttendance]);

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
      await bulkMarkAttendance(selectedClassId, {
        recordDate,
        records,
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
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [savingSlot, setSavingSlot] = useState(false);
  const [ttError, setTtError] = useState<string | null>(null);
  const [showWeekend, setShowWeekend] = useState(false);
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>("Mon");
  const [periodLabel, setPeriodLabel] = useState("");
  const [startTime, setStartTime] = useState("08:30");
  const [endTime, setEndTime] = useState("09:15");
  const [subject, setSubject] = useState("");
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    // Reset editing state when switching classes to avoid editing a slot from another class
    setEditingSlotId(null);
    setTtError(null);
  }, [selectedClassId]);

  useEffect(() => {
    if (activeClass?.subject && !editingSlotId && !subject) {
      setSubject(activeClass.subject);
    }
  }, [activeClass, editingSlotId, subject]);

  const loadTimetable = useCallback(async () => {
    if (!selectedClassId) return;
    setLoadingSlots(true);
    setTtError(null);
    try {
      const res = await listClassTimetable(selectedClassId);
      setSlots(res.slots);
    } catch (err) {
      setTtError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingSlots(false);
    }
  }, [selectedClassId, t]);

  useEffect(() => {
    if (mode === "timetable" && selectedClassId) {
      void loadTimetable();
    }
  }, [mode, selectedClassId, loadTimetable]);

  function resetSlotForm() {
    setEditingSlotId(null);
    setDayOfWeek("Mon");
    setPeriodLabel("");
    setStartTime("08:30");
    setEndTime("09:15");
    setSubject(activeClass?.subject ?? "");
    setRoom("");
    setNote("");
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
  }

  async function handleSubmitSlot(e: FormEvent) {
    e.preventDefault();
    if (!selectedClassId || !subject.trim()) return;
    if (startTime >= endTime) {
      setTtError(t.teacher.ttInvalidTimeRange);
      return;
    }
    setSavingSlot(true);
    setTtError(null);
    try {
      if (editingSlotId) {
        await updateTimetableSlot(editingSlotId, {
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
          dayOfWeek,
          periodLabel: periodLabel.trim(),
          startTime,
          endTime,
          subject: subject.trim(),
          room: room.trim(),
          note: note.trim(),
        });
      }
      resetSlotForm();
      await loadTimetable();
    } catch (err) {
      setTtError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingSlot(false);
    }
  }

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

  const visibleDays = useMemo(() => {
    const hasWeekendSlots = slots.some((s) => s.dayOfWeek === "Sat" || s.dayOfWeek === "Sun");
    return showWeekend || hasWeekendSlots ? DAYS_ORDER : WEEKDAYS_ORDER;
  }, [showWeekend, slots]);

  const timeRows = useMemo(() => {
    const rowMap = new Map<string, { startTime: string; endTime: string; periodLabel: string }>();
    for (const slot of slots) {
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
  }, [slots]);

  if (classes.length === 0) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
        <p className="text-sm text-slate-500">{t.teacher.noClassesYet}</p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Class Selector Bar */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="flex items-center gap-3">
          {mode === "attendance" ? (
            <Calendar className="h-5 w-5 text-indigo-600" />
          ) : (
            <CalendarClock className="h-5 w-5 text-indigo-600" />
          )}
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {mode === "attendance" ? t.teacher.attendanceTitle : t.teacher.ttTitle}
            </h2>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-slate-600">
              {t.teacher.selectClassLabel}
            </label>
            <select
              value={selectedClassId}
              onChange={(e) => void handleSelectClassWithGuard(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-800"
            >
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
          </div>

          {mode === "attendance" && (
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">{t.teacher.attDateLabel}</label>
              <input
                type="date"
                value={recordDate}
                onChange={(e) => void handleChangeDateWithGuard(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-800"
              />
            </div>
          )}
        </div>
      </section>

      {/* Attendance Mode */}
      {mode === "attendance" && (
        <div className="grid gap-6 xl:grid-cols-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-3">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900">
                {activeClass ? pick(activeClass.className, activeClass.classNameEn) : ""} ·{" "}
                {recordDate}
              </div>
              <div className="flex items-center gap-2">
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
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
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
            ) : students.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">{t.teacher.attNoStudents}</p>
            ) : (
              <div className="space-y-3">
                {students.map((stu) => {
                  const entry = draftStatuses[stu.studentId] ?? { status: "present", note: "" };
                  return (
                    <div
                      key={stu.studentId}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            {pick(stu.displayName, stu.displayNameEn)}
                          </p>
                          <p className="text-xs text-slate-500">{stu.email}</p>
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
                                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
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
                        className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                {t.teacher.attHistoryTitle}
              </h3>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {t.teacher.attRecordsCount.replace("{count}", String(historyRecords.length))}
              </span>
            </div>

            {/* Date Range Filter */}
            <div className="mb-3 flex flex-wrap items-end gap-2 rounded-xl border border-slate-100 bg-slate-50/80 p-2.5">
              <div className="flex-1 min-w-[110px]">
                <label className="mb-0.5 block text-[10px] font-medium text-slate-500">
                  {t.teacher.attRangeFromLabel}
                </label>
                <input
                  type="date"
                  value={historyFromDate}
                  onChange={(e) => setHistoryFromDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                />
              </div>
              <div className="flex-1 min-w-[110px]">
                <label className="mb-0.5 block text-[10px] font-medium text-slate-500">
                  {t.teacher.attRangeToLabel}
                </label>
                <input
                  type="date"
                  value={historyToDate}
                  onChange={(e) => setHistoryToDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                />
              </div>
              {(historyFromDate || historyToDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoryFromDate("");
                    setHistoryToDate("");
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  {t.teacher.attClearRangeBtn}
                </button>
              )}
            </div>

            {historyGroupedByDate.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">{t.common.noData}</p>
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
                      className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/50"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistoryDates((prev) => ({
                            ...prev,
                            [dateKey]: !isOpen,
                          }))
                        }
                        className="flex w-full items-center justify-between gap-2 bg-white px-3 py-2 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          {isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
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
                        <div className="divide-y divide-slate-100 border-t border-slate-100">
                          {recs.map((rec) => (
                            <div
                              key={rec.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-slate-900">
                                  {pick(rec.studentName, rec.studentNameEn)}
                                </p>
                                {pick(rec.noteZh, rec.noteEn) && (
                                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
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
      )}

      {/* Timetable Mode */}
      {mode === "timetable" && (
        <div className="grid gap-6 xl:grid-cols-3">
          {/* Add / Edit Slot Form */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <PlusCircle className="h-4 w-4 text-indigo-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                {editingSlotId ? t.teacher.ttUpdateSlotBtn : t.teacher.ttAddSlotBtn}
              </h3>
            </div>

            <form onSubmit={handleSubmitSlot} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.ttDayLabel}
                  </label>
                  <select
                    value={dayOfWeek}
                    onChange={(e) => setDayOfWeek(e.target.value as DayOfWeek)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                  >
                    {DAYS_ORDER.map((d) => (
                      <option key={d} value={d}>
                        {dayLabel(d)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.ttPeriodLabel}
                  </label>
                  <input
                    type="text"
                    value={periodLabel}
                    onChange={(e) => setPeriodLabel(e.target.value)}
                    placeholder={t.teacher.ttPeriodPlaceholder}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.ttStartTimeLabel}
                  </label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.ttEndTimeLabel}
                  </label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.ttSubjectLabel}
                </label>
                <input
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t.teacher.subjectPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.ttRoomLabel}
                </label>
                <input
                  type="text"
                  value={room}
                  onChange={(e) => setRoom(e.target.value)}
                  placeholder={t.teacher.ttRoomPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.ttNoteLabel}
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={t.teacher.ttNotePlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>

              {ttError && <p className="text-xs font-medium text-rose-600">{ttError}</p>}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={savingSlot || !subject.trim()}
                  className="flex-1 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingSlot
                    ? t.common.saving
                    : editingSlotId
                      ? t.teacher.ttUpdateSlotBtn
                      : t.teacher.ttAddSlotBtn}
                </button>
                {editingSlotId && (
                  <button
                    type="button"
                    onClick={resetSlotForm}
                    className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {t.teacher.ttCancelEditBtn}
                  </button>
                )}
              </div>
            </form>
          </section>

          {/* 2D Weekly Timetable Matrix Grid */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">{t.teacher.ttClickEmptyHint}</p>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={showWeekend}
                  onChange={(e) => setShowWeekend(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>{t.teacher.ttShowWeekendToggle}</span>
              </label>
            </div>

            {loadingSlots ? (
              <TimelineSkeleton count={4} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[580px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600">
                      <th className="w-24 px-2.5 py-2 font-semibold">
                        <Clock className="inline h-3.5 w-3.5 text-indigo-600" />
                      </th>
                      {visibleDays.map((day) => (
                        <th key={day} className="px-2 py-2 text-center font-semibold text-indigo-700">
                          {dayLabel(day)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {timeRows.map((row) => (
                      <tr key={`${row.startTime}-${row.endTime}`} className="align-top">
                        <td className="border-r border-slate-100 bg-slate-50/50 px-2.5 py-2.5 tabular-nums">
                          {row.periodLabel && (
                            <p className="text-[11px] font-semibold text-slate-800">
                              {row.periodLabel}
                            </p>
                          )}
                          <p className="text-[10px] text-slate-500">
                            {row.startTime}-{row.endTime}
                          </p>
                        </td>
                        {visibleDays.map((day) => {
                          const cellSlots = slots.filter(
                            (s) =>
                              s.dayOfWeek === day &&
                              s.startTime === row.startTime &&
                              s.endTime === row.endTime,
                          );
                          return (
                            <td key={day} className="border-r border-slate-100 p-1.5 last:border-r-0">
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
                                  }}
                                  className="group flex h-16 w-full items-center justify-center rounded-lg border border-dashed border-transparent text-slate-300 transition hover:border-indigo-300 hover:bg-indigo-50/40 hover:text-indigo-500"
                                  title={t.teacher.ttAddSlotBtn}
                                >
                                  <Plus className="h-4 w-4 opacity-0 transition group-hover:opacity-100" />
                                </button>
                              ) : (
                                <div className="space-y-1.5">
                                  {cellSlots.map((slot) => {
                                    const isEditing = editingSlotId === slot.id;
                                    return (
                                      <div
                                        key={slot.id}
                                        className={`group relative rounded-lg border p-2 transition ${
                                          isEditing
                                            ? "border-indigo-500 bg-indigo-50 ring-1 ring-indigo-400"
                                            : "border-indigo-100 bg-indigo-50/50 hover:border-indigo-300"
                                        }`}
                                      >
                                        <button
                                          type="button"
                                          onClick={() => startEditSlot(slot)}
                                          className="block w-full text-left"
                                        >
                                          <p className="truncate text-xs font-semibold text-slate-900">
                                            {slot.subject}
                                          </p>
                                          {slot.room && (
                                            <p className="mt-0.5 truncate text-[10px] text-slate-500">
                                              {slot.room}
                                            </p>
                                          )}
                                        </button>
                                        <div className="mt-1 flex items-center justify-end gap-0.5 opacity-80 group-hover:opacity-100">
                                          <button
                                            type="button"
                                            onClick={() => startEditSlot(slot)}
                                            title={t.teacher.lpEditBtn}
                                            className="rounded p-0.5 text-slate-500 hover:bg-white hover:text-indigo-600"
                                          >
                                            <Edit3 className="h-3 w-3" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => void handleDeleteSlot(slot.id)}
                                            title={t.teacher.lpDeleteBtn}
                                            className="rounded p-0.5 text-slate-500 hover:bg-white hover:text-rose-600"
                                          >
                                            <Trash2 className="h-3 w-3" />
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
            )}
          </section>
        </div>
      )}
    </div>
  );
}
