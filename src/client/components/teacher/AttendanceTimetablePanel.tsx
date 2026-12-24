import {
  Calendar,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  Clock,
  Edit3,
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

interface AttendanceTimetablePanelProps {
  mode: "attendance" | "timetable";
  classes: SchoolClassSummary[];
  onRefreshDashboard: () => Promise<void>;
}

const DAYS_ORDER: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const ATTENDANCE_STATUSES: Array<"present" | "late" | "absent" | "excused"> = [
  "present",
  "late",
  "absent",
  "excused",
];

function todayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

export function AttendanceTimetablePanel({
  mode,
  classes,
  onRefreshDashboard,
}: AttendanceTimetablePanelProps) {
  const { t, pick } = useI18n();
  const confirm = useConfirm();
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id ?? "");

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setSelectedClassId(classes[0].id);
    } else if (selectedClassId && !classes.some((c) => c.id === selectedClassId)) {
      setSelectedClassId(classes[0]?.id ?? "");
    }
  }, [classes, selectedClassId]);

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId],
  );

  // ---------------- Attendance State ----------------
  const [recordDate, setRecordDate] = useState<string>(todayDateString());
  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [historyRecords, setHistoryRecords] = useState<AttendanceItem[]>([]);
  const [draftStatuses, setDraftStatuses] = useState<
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
        fetchClassAttendance(selectedClassId),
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
    } catch (err) {
      setAttError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingAttendance(false);
    }
  }, [pick, recordDate, selectedClassId, t]);

  useEffect(() => {
    if (mode === "attendance" && selectedClassId) {
      void loadAttendance();
    }
  }, [mode, selectedClassId, recordDate, loadAttendance]);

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
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>("Mon");
  const [periodLabel, setPeriodLabel] = useState("");
  const [startTime, setStartTime] = useState("08:30");
  const [endTime, setEndTime] = useState("09:15");
  const [subject, setSubject] = useState("");
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");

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

  const slotsByDay = useMemo(() => {
    const grouped: Record<DayOfWeek, TimetableSlot[]> = {
      Mon: [],
      Tue: [],
      Wed: [],
      Thu: [],
      Fri: [],
      Sat: [],
      Sun: [],
    };
    for (const slot of slots) {
      grouped[slot.dayOfWeek].push(slot);
    }
    return grouped;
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
              onChange={(e) => setSelectedClassId(e.target.value)}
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
                onChange={(e) => setRecordDate(e.target.value)}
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
              <p className="py-8 text-center text-sm text-slate-400">{t.common.loading}</p>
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
                        className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-2">
            <h3 className="mb-4 text-sm font-semibold text-slate-900">
              {t.teacher.attHistoryTitle}
            </h3>
            {historyRecords.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">{t.common.noData}</p>
            ) : (
              <div className="max-h-[480px] space-y-2.5 overflow-y-auto pr-1">
                {historyRecords.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {pick(rec.studentName, rec.studentNameEn)}
                      </p>
                      <p className="mt-0.5 text-slate-500">
                        {rec.recordDate}
                        {pick(rec.noteZh, rec.noteEn) ? ` · ${pick(rec.noteZh, rec.noteEn)}` : ""}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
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
          </section>
        </div>
      )}

      {/* Timetable Mode */}
      {mode === "timetable" && (
        <div className="grid gap-6 xl:grid-cols-3">
          {/* Add / Edit Slot Form */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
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
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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

          {/* Weekly Timetable Grid */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-2">
            {loadingSlots ? (
              <p className="py-10 text-center text-sm text-slate-400">{t.common.loading}</p>
            ) : slots.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-500">{t.teacher.ttEmpty}</p>
            ) : (
              <div className="space-y-4">
                {DAYS_ORDER.filter((d) => slotsByDay[d].length > 0).map((day) => (
                  <div key={day} className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
                      {dayLabel(day)}
                    </h4>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {slotsByDay[day].map((slot) => (
                        <div
                          key={slot.id}
                          className="flex items-start justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-indigo-700">
                              <Clock className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {slot.startTime} - {slot.endTime}
                              </span>
                              {slot.periodLabel && (
                                <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px]">
                                  {slot.periodLabel}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-sm font-semibold text-slate-900">
                              {slot.subject}
                            </p>
                            {(slot.room || slot.note) && (
                              <p className="mt-0.5 text-xs text-slate-500">
                                {[slot.room, slot.note].filter(Boolean).join(" · ")}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => startEditSlot(slot)}
                              title={t.teacher.lpEditBtn}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-indigo-600"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSlot(slot.id)}
                              title={t.teacher.lpDeleteBtn}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
