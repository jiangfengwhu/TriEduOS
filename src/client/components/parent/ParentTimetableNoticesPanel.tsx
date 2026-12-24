import { Calendar, CalendarCheck, Megaphone, Pin } from "lucide-react";
import type { DayOfWeek, ParentChildHubResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";

interface ParentTimetableNoticesPanelProps {
  hub: ParentChildHubResponse | null;
  loading: boolean;
}

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function ParentTimetableNoticesPanel({ hub, loading }: ParentTimetableNoticesPanelProps) {
  const { t, pick } = useI18n();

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

  if (!hub) {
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

  return (
    <div className="space-y-6">
      {/* Weekly Timetable */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-amber-600" />
          <h2 className="text-base font-semibold text-slate-900">{t.parent.timetableTitle}</h2>
        </div>

        {groupedTimetable.length === 0 ? (
          <p className="text-sm text-slate-500">{t.parent.timetableEmpty}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
            {groupedTimetable.map((group) => (
              <div
                key={group.day}
                className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
              >
                <p className="mb-2.5 text-xs font-bold text-amber-700">{dayLabel(group.day)}</p>
                <div className="space-y-2">
                  {group.slots.map((slot) => (
                    <div key={slot.id} className="rounded-lg bg-white p-2.5 text-xs shadow-2xs">
                      <p className="font-semibold text-slate-900">{slot.subject}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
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
            ))}
          </div>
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
                  <p className="mt-2 text-[11px] text-slate-400">
                    {pick(ann.authorName, ann.authorNameEn)} · {ann.publishedAt.slice(0, 10)}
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
