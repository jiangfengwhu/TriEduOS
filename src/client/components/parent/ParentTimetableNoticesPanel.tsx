import { Calendar, CalendarCheck, Megaphone, Pin } from "lucide-react";
import { useMemo, useState } from "react";
import type { DayOfWeek, ParentChildHubResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { formatLocalDate } from "../../lib/datetime";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

interface ParentTimetableNoticesPanelProps {
  hub: ParentChildHubResponse | null;
  loading: boolean;
  hubError?: string | null;
  hasLinkedChild?: boolean;
  onRetry?: () => void;
}

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function getTodayDayOfWeek(): DayOfWeek {
  const jsDay = new Date().getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? "Sun" : ORDERED_DAYS[jsDay - 1];
}

export function ParentTimetableNoticesPanel({
  hub,
  loading,
  hubError,
  hasLinkedChild,
  onRetry,
}: ParentTimetableNoticesPanelProps) {
  const { locale, t, pick } = useI18n();
  const todayDay = useMemo(() => getTodayDayOfWeek(), []);
  const [selectedMobileDay, setSelectedMobileDay] = useState<DayOfWeek>(todayDay);

  const dayLabel = (day: DayOfWeek): string => {
    const map: Record<DayOfWeek, string> = {
      Mon: t.teacher.ttDaysMon,
      Tue: t.teacher.ttDaysTue,
      Wed: t.teacher.ttDaysWed,
      Thu: t.teacher.ttDaysThu,
      Fri: t.teacher.ttDaysFri,
      Sat: t.teacher.ttDaysSat,
      Sun: t.teacher.ttDaysSun,
    };
    return map[day];
  };

  const attendanceLabel = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return t.common.statusPresent;
    if (status === "late") return t.common.statusLate;
    if (status === "absent") return t.common.statusAbsent;
    return t.common.statusExcused;
  };

  if (loading && !hub) {
    return (
      <div className="flex min-h-[200px] items-center justify-center rounded-2xl border border-slate-200 bg-white text-sm text-slate-500">
        {t.common.loading}
      </div>
    );
  }

  if (hubError && !hub) {
    return <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />;
  }

  if (!hub || hasLinkedChild === false) {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 text-sm text-amber-900">
        {t.parent.noLinkedChildren}
      </section>
    );
  }

  const groupedTimetable = ORDERED_DAYS.map((day) => ({
    day,
    slots: hub.timetable.filter((s) => s.dayOfWeek === day),
  })).filter((g) => g.slots.length > 0);

  const activeMobileDayGroup =
    groupedTimetable.find((g) => g.day === selectedMobileDay) ?? groupedTimetable[0] ?? null;

  return (
    <div className="space-y-6">
      {hubError && (
        <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />
      )}

      {/* Weekly Timetable */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-amber-600" />
          <h2 className="text-base font-semibold text-slate-900">{t.parent.timetableTitle}</h2>
        </div>

        {groupedTimetable.length === 0 ? (
          <p className="text-sm text-slate-500">{t.parent.timetableEmpty}</p>
        ) : (
          <>
            {/* Mobile Day-Tabbed View */}
            <div className="md:hidden">
              <div className="mb-3 flex flex-nowrap gap-1.5 overflow-x-auto pb-1">
                {groupedTimetable.map((group) => {
                  const isSelected = activeMobileDayGroup?.day === group.day;
                  const isToday = group.day === todayDay;
                  return (
                    <button
                      key={group.day}
                      type="button"
                      onClick={() => setSelectedMobileDay(group.day)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        isSelected
                          ? "border-amber-500 bg-amber-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-700"
                      }`}
                    >
                      <span>{dayLabel(group.day)}</span>
                      {isToday && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                            isSelected ? "bg-white/20 text-white" : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {t.common.todayBadge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {activeMobileDayGroup && (
                <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  {activeMobileDayGroup.slots.map((slot) => (
                    <div key={slot.id} className="rounded-lg bg-white p-3 text-xs shadow-2xs">
                      <p className="font-semibold text-slate-900">{slot.subject}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                        {slot.startTime} - {slot.endTime}
                        {slot.room ? ` · ${slot.room}` : ""}
                      </p>
                      {slot.note && (
                        <p className="mt-1 text-[11px] text-slate-400">{slot.note}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Desktop Multi-Column Grid */}
            <div className="hidden gap-3 md:grid md:grid-cols-2 xl:grid-cols-5">
              {groupedTimetable.map((group) => {
                const isToday = group.day === todayDay;
                return (
                  <div
                    key={group.day}
                    className={`rounded-xl border p-3.5 ${
                      isToday
                        ? "border-amber-300 bg-amber-50/40"
                        : "border-slate-100 bg-slate-50/70"
                    }`}
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-1">
                      <p className="text-xs font-bold text-amber-700">{dayLabel(group.day)}</p>
                      {isToday && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          {t.common.todayBadge}
                        </span>
                      )}
                    </div>
                    <div className="space-y-2">
                      {group.slots.map((slot) => (
                        <div key={slot.id} className="rounded-lg bg-white p-2.5 text-xs shadow-2xs">
                          <p className="font-semibold text-slate-900">{slot.subject}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                            {slot.startTime} - {slot.endTime}
                            {slot.room ? ` · ${slot.room}` : ""}
                          </p>
                          {slot.note && (
                            <p className="mt-1 text-[11px] text-slate-400">{slot.note}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Attendance & Announcements */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarCheck className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.parent.attendanceSummaryTitle}
              </h2>
            </div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
              {hub.attendanceSummary.rate}%
            </span>
          </div>

          <div className="mb-4 grid grid-cols-4 gap-2 text-center text-xs">
            <div className="rounded-xl bg-emerald-50 p-2">
              <p className="text-[11px] text-emerald-700">{t.parent.attendanceCountsPresent}</p>
              <p className="font-bold text-emerald-900">{hub.attendanceSummary.present}</p>
            </div>
            <div className="rounded-xl bg-amber-50 p-2">
              <p className="text-[11px] text-amber-700">{t.parent.attendanceCountsLate}</p>
              <p className="font-bold text-amber-900">{hub.attendanceSummary.late}</p>
            </div>
            <div className="rounded-xl bg-rose-50 p-2">
              <p className="text-[11px] text-rose-700">{t.parent.attendanceCountsAbsent}</p>
              <p className="font-bold text-rose-900">{hub.attendanceSummary.absent}</p>
            </div>
            <div className="rounded-xl bg-slate-100 p-2">
              <p className="text-[11px] text-slate-600">{t.parent.attendanceCountsExcused}</p>
              <p className="font-bold text-slate-900">{hub.attendanceSummary.excused}</p>
            </div>
          </div>

          <div className="space-y-2.5">
            {hub.attendanceRecords.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              hub.attendanceRecords.map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-sm"
                >
                  <div>
                    <p className="font-medium text-slate-900">{rec.recordDate}</p>
                    <p className="text-xs text-slate-500">{pick(rec.noteZh, rec.noteEn)}</p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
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
              ))
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-semibold text-slate-900">{t.parent.noticesTitle}</h2>
          </div>
          <div className="space-y-3">
            {hub.announcements.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              hub.announcements.map((ann) => (
                <article
                  key={ann.id}
                  className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                    {ann.isPinned && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                        <Pin className="h-3 w-3" />
                        {t.teacher.annPinnedBadge}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    {pick(ann.bodyZh, ann.bodyEn)}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-400 tabular-nums">
                    {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                    {formatLocalDate(ann.publishedAt, locale)}
                  </p>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
