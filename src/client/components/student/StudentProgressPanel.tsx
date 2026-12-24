import {
  Award,
  BookMarked,
  CalendarCheck2,
  CheckCircle2,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { StudentProgressResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchStudentProgress } from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

export function StudentProgressPanel() {
  const { locale, t, pick } = useI18n();
  const [progress, setProgress] = useState<StudentProgressResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProgress = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchStudentProgress(signal);
        if (signal?.aborted) return;
        setProgress(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadProgress(controller.signal);
    return () => controller.abort();
  }, [loadProgress]);

  if (loading && !progress) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        {t.common.loading}
      </div>
    );
  }

  if (error && !progress) {
    return (
      <InlineErrorAlert
        message={error}
        retryLabel={t.common.retry}
        onRetry={() => void loadProgress()}
      />
    );
  }

  if (!progress) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        {t.common.noData}
      </div>
    );
  }

  const attendanceStatusBadge = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return { label: t.common.statusPresent, cls: "bg-emerald-100 text-emerald-700" };
    if (status === "late") return { label: t.common.statusLate, cls: "bg-amber-100 text-amber-800" };
    if (status === "excused") return { label: t.common.statusExcused, cls: "bg-sky-100 text-sky-700" };
    return { label: t.common.statusAbsent, cls: "bg-rose-100 text-rose-700" };
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard
          icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
          label={t.student.progressCompletionRate}
          value={`${progress.overview.completionRate}%`}
          sub={`${progress.overview.completedAssignments}/${progress.overview.totalAssignments}`}
        />
        <KpiCard
          icon={<Award className="h-5 w-5 text-indigo-600" />}
          label={t.student.progressAvgScore}
          value={
            progress.overview.averageScorePercent !== null
              ? `${progress.overview.averageScorePercent}%`
              : "—"
          }
          sub={`${progress.overview.gradedAssignments} ${t.student.filterGraded}`}
        />
        <KpiCard
          icon={<BookMarked className="h-5 w-5 text-amber-600" />}
          label={t.student.progressMasteryRate}
          value={`${progress.mistakesSummary.masteryRate}%`}
          sub={`${progress.mistakesSummary.mastered}/${progress.mistakesSummary.total}`}
        />
        <KpiCard
          icon={<CalendarCheck2 className="h-5 w-5 text-sky-600" />}
          label={t.student.progressAttendanceRate}
          value={`${progress.attendance.attendanceRate}%`}
          sub={`${progress.attendance.present}/${progress.attendance.total}`}
        />
      </div>

      {/* Subject Mastery & Score Trend */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-emerald-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {t.student.subjectMasteryTitle}
              </h2>
              <p className="text-xs text-slate-500">{t.student.progressSubtitle}</p>
            </div>
          </div>

          {progress.subjectMastery.length === 0 ? (
            <p className="text-sm text-slate-500">{t.common.noData}</p>
          ) : (
            <div className="space-y-4">
              {progress.subjectMastery.map((item) => (
                <div key={item.courseId || item.subject} className="space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium text-slate-800">
                      {pick(item.subject, item.subjectEn)}
                    </span>
                    <span className="font-bold text-emerald-700 tabular-nums">
                      {item.masteryPercent}%
                    </span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, item.masteryPercent))}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3 text-[11px] text-slate-500">
                    <span>
                      {t.student.progressAvgScore}:{" "}
                      {item.averageScorePercent !== null ? `${item.averageScorePercent}%` : "—"}
                    </span>
                    <span>
                      {t.student.masteryMastered}: {item.mistakesMastered}/{item.mistakesTotal}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Score Trend */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Award className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {t.student.progressScoreTrendTitle}
            </h2>
          </div>

          {progress.scoreTrend.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
              {t.student.progressScoreTrendEmpty}
            </p>
          ) : (
            <div className="space-y-3">
              {progress.scoreTrend.map((point) => (
                <div
                  key={point.assignmentId}
                  className="rounded-xl border border-slate-100 bg-slate-50/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900">
                      {pick(point.titleZh, point.titleEn)}
                    </span>
                    <span className="font-bold text-indigo-700 tabular-nums">
                      {point.score}/{point.maxScore} ({point.percent}%)
                    </span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-indigo-500"
                      style={{ width: `${Math.min(100, Math.max(0, point.percent))}%` }}
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
                    {point.subject} · {formatLocalDate(point.gradedAt, locale)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Mistake Mastery Breakdown & Attendance Summary */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <BookMarked className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {t.student.progressMistakesBreakdown}
            </h2>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-rose-50 p-3">
              <p className="text-xs font-medium text-rose-700">{t.student.masteryUnmastered}</p>
              <p className="mt-1 text-2xl font-bold text-rose-800">
                {progress.mistakesSummary.unmastered}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50 p-3">
              <p className="text-xs font-medium text-amber-700">{t.student.masteryReviewing}</p>
              <p className="mt-1 text-2xl font-bold text-amber-800">
                {progress.mistakesSummary.reviewing}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 p-3">
              <p className="text-xs font-medium text-emerald-700">{t.student.masteryMastered}</p>
              <p className="mt-1 text-2xl font-bold text-emerald-800">
                {progress.mistakesSummary.mastered}
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {t.student.progressPracticeCompleted}:{" "}
            <span className="font-semibold text-slate-800">
              {progress.mistakesSummary.practiceSessionsCompleted}
            </span>
          </p>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <CalendarCheck2 className="h-5 w-5 text-sky-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {t.student.progressAttendanceTitle}
            </h2>
          </div>

          {progress.attendance.recent.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
              {t.student.progressAttendanceEmpty}
            </p>
          ) : (
            <div className="space-y-2">
              {progress.attendance.recent.map((rec) => {
                const badge = attendanceStatusBadge(rec.status);
                return (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">{rec.recordDate}</span>
                      {(rec.noteZh || rec.noteEn) && (
                        <p className="mt-0.5 text-slate-500">{pick(rec.noteZh, rec.noteEn)}</p>
                      )}
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 font-semibold ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400 tabular-nums">{sub}</p>
    </div>
  );
}
