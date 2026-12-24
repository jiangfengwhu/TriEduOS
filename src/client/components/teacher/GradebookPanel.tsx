import { AlertTriangle, BarChart3, CheckCircle2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { GradebookResponse, GradebookStudentRow, SchoolClassSummary } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchClassGradebook } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

interface GradebookPanelProps {
  classes: SchoolClassSummary[];
}

export function GradebookPanel({ classes }: GradebookPanelProps) {
  const { t, pick } = useI18n();
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id ?? "");
  const [gradebook, setGradebook] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadGradebook = useCallback(
    async (clsId: string, signal?: AbortSignal) => {
      if (!clsId) return;
      setLoading(true);
      setLoadError(null);
      try {
        const data = await fetchClassGradebook(clsId, signal);
        if (signal?.aborted) return;
        setGradebook(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setSelectedClassId(classes[0].id);
    }
  }, [classes, selectedClassId]);

  useEffect(() => {
    if (!selectedClassId) return;
    const controller = new AbortController();
    void loadGradebook(selectedClassId, controller.signal);
    return () => controller.abort();
  }, [selectedClassId, loadGradebook]);

  const masteryBadge = (level: GradebookStudentRow["masteryLevel"]) => {
    switch (level) {
      case "excellent":
        return (
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
            {t.teacher.gbMasteryExcellent}
          </span>
        );
      case "proficient":
        return (
          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
            {t.teacher.gbMasteryProficient}
          </span>
        );
      case "developing":
        return (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
            {t.teacher.gbMasteryDeveloping}
          </span>
        );
      case "needs-support":
        return (
          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
            {t.teacher.gbMasteryNeedsSupport}
          </span>
        );
      default:
        return (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
            {t.teacher.gbMasteryNoData}
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Class Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 shadow-2xs">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-5 w-5 text-indigo-600" />
          <h2 className="text-base font-semibold text-slate-900">{t.teacher.gbTitle}</h2>
        </div>
        <select
          value={selectedClassId}
          onChange={(e) => setSelectedClassId(e.target.value)}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-medium text-slate-800"
        >
          {classes.map((cls) => (
            <option key={cls.id} value={cls.id}>
              {pick(cls.className, cls.classNameEn)}
            </option>
          ))}
        </select>
      </div>

      {loadError && (
        <InlineErrorAlert
          message={loadError}
          retryLabel={t.common.retry}
          onRetry={() => void loadGradebook(selectedClassId)}
        />
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          {t.common.loading}
        </div>
      ) : !gradebook || gradebook.students.length === 0 ? (
        !loadError ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            {t.teacher.gbEmpty}
          </div>
        ) : null
      ) : (
        <>
          {/* Summary KPIs */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <p className="text-xs text-slate-500">{t.teacher.gbClassAvg}</p>
              <p className="mt-1 text-2xl font-bold text-indigo-700 tabular-nums">
                {gradebook.classAveragePercent !== null ? `${gradebook.classAveragePercent}%` : "—"}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <p className="text-xs text-slate-500">{t.teacher.gbCompletionRate}</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                {gradebook.overallCompletionRate}%
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <p className="text-xs text-slate-500">{t.teacher.gbStudentsCount}</p>
              <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                {gradebook.totalStudents}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <p className="text-xs text-slate-500">{t.teacher.gbAssignmentsCount}</p>
              <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                {gradebook.totalAssignments}
              </p>
            </div>
          </div>

          {/* Score Matrix */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">{t.teacher.gbStudentCol}</th>
                    {gradebook.assignments.map((asg) => (
                      <th key={asg.id} className="px-3 py-3 font-semibold">
                        <div className="max-w-[140px] truncate" title={pick(asg.titleZh, asg.titleEn)}>
                          {pick(asg.titleZh, asg.titleEn)}
                        </div>
                        <div className="text-[10px] font-normal text-slate-400 tabular-nums">
                          /{asg.maxScore} ·{" "}
                          {asg.averageScore !== null
                            ? `${t.common.avgPrefix} ${asg.averageScore}`
                            : "—"}
                        </div>
                      </th>
                    ))}
                    <th className="px-3 py-3 font-semibold">{t.teacher.gbAverageCol}</th>
                    <th className="px-3 py-3 font-semibold">{t.teacher.gbCompletionCol}</th>
                    <th className="px-4 py-3 font-semibold">{t.teacher.gbMasteryCol}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {gradebook.students.map((st) => (
                    <tr key={st.studentId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {pick(st.displayName, st.displayNameEn)}
                      </td>
                      {gradebook.assignments.map((asg) => {
                        const cell = st.scores[asg.id];
                        return (
                          <td key={asg.id} className="px-3 py-3 tabular-nums">
                            {cell?.score !== null && cell?.score !== undefined ? (
                              <span className="font-semibold text-slate-900">{cell.score}</span>
                            ) : cell?.status === "submitted" || cell?.status === "late" ? (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                                {t.common.submissionSubmitted}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-3 font-semibold text-indigo-700 tabular-nums">
                        {st.averageScore !== null ? `${st.averageScore}%` : "—"}
                      </td>
                      <td className="px-3 py-3 text-slate-600 tabular-nums">
                        {st.completionRate}%
                      </td>
                      <td className="px-4 py-3">{masteryBadge(st.masteryLevel)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Weak-Point & Mastery Insights */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-3 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              <h3 className="text-base font-semibold text-slate-900">
                {t.teacher.gbWeakPointsTitle}
              </h3>
            </div>
            {gradebook.weakPoints.length === 0 ? (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                {t.teacher.gbNoWeakPoints}
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {gradebook.weakPoints.map((wp) => (
                  <div
                    key={wp.assignmentId}
                    className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-slate-900">{pick(wp.titleZh, wp.titleEn)}</p>
                      <span className="rounded-full bg-amber-200/70 px-2 py-0.5 font-semibold text-amber-900 tabular-nums">
                        {wp.averagePercent}%
                      </span>
                    </div>
                    <p className="mt-1 text-slate-600">
                      {wp.belowThresholdCount} {t.teacher.gbBelowThresholdLabel}
                    </p>
                    {wp.knowledgeGaps.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {wp.knowledgeGaps.map((gap, idx) => (
                          <span
                            key={idx}
                            className="rounded-md bg-white px-2 py-0.5 text-[11px] text-rose-700 shadow-2xs"
                          >
                            {gap}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
