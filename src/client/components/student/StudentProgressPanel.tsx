import {
  Award,
  BarChart3,
  BookMarked,
  CalendarCheck2,
  CheckCircle2,
  GitBranch,
  TrendingUp,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts/core";
import type {
  ScoreTrendPoint,
  StudentProgressResponse,
  SubjectMasteryItem,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchStudentProgress } from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { EChartsBox } from "../charts/EChartsBox";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton } from "../ui/Skeleton";
import type { TutorLaunchContext } from "./SocraticTutorPanel";

const KnowledgeGraphPanel = lazy(() => import("./KnowledgeGraphPanel"));

interface StudentProgressPanelProps {
  onOpenTextbookChapter?: (payload: {
    textbookId?: string | null;
    chapterId?: string | null;
    subjectCode?: string | null;
  }) => void;
  onStartTutor?: (opts: TutorLaunchContext) => void;
}

export function StudentProgressPanel({
  onOpenTextbookChapter,
  onStartTutor,
}: StudentProgressPanelProps = {}) {
  const { locale, t, pick } = useI18n();
  const isEn = locale === "en";
  const [activeTab, setActiveTab] = useState<"analytics" | "knowledge">("analytics");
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
      <div className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-6">
        <CardListSkeleton count={3} />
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
      <div className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-6 text-sm text-slate-500">
        {t.common.noData}
      </div>
    );
  }

  const overview = progress.overview ?? {
    totalAssignments: 0,
    completedAssignments: 0,
    gradedAssignments: 0,
    pendingAssignments: 0,
    overdueAssignments: 0,
    completionRate: 0,
    averageScorePercent: null,
    overallMasteryPercent: 0,
  };
  const mistakesSummary = progress.mistakesSummary ?? {
    total: 0,
    unmastered: 0,
    reviewing: 0,
    mastered: 0,
    masteryRate: 0,
    practiceSessionsCompleted: 0,
  };
  const attendance = progress.attendance ?? {
    total: 0,
    present: 0,
    late: 0,
    absent: 0,
    excused: 0,
    attendanceRate: 100,
    recent: [],
  };
  const attendanceRecent = attendance.recent ?? [];
  const subjectMastery = progress.subjectMastery ?? [];
  const scoreTrend = progress.scoreTrend ?? [];

  const attendanceStatusBadge = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return { label: t.common.statusPresent, cls: "bg-emerald-100 text-emerald-700" };
    if (status === "late") return { label: t.common.statusLate, cls: "bg-amber-100 text-amber-800" };
    if (status === "excused") return { label: t.common.statusExcused, cls: "bg-teal-100 text-teal-700" };
    return { label: t.common.statusAbsent, cls: "bg-rose-100 text-rose-700" };
  };

  return (
    <div className="space-y-6">
      {/* View Switcher: Analytics vs Knowledge Map & Practice */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--student-soft-border)] bg-white px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("analytics")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "analytics"
                ? "bg-emerald-600 text-white shadow-2xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>{isEn ? "Analytics & Charts" : "学情统计与图表"}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("knowledge")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "knowledge"
                ? "bg-emerald-600 text-white shadow-2xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>{isEn ? "Knowledge Map & Practice" : "学习路径图与巩固题库"}</span>
          </button>
        </div>

        {progress.statistics && activeTab === "analytics" && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-600 tabular-nums">
            <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-emerald-800">
              {isEn ? "Median" : "中位数"} {progress.statistics.median}%
            </span>
            <span className="rounded-lg bg-slate-100 px-2 py-0.5">
              {isEn ? "Spread" : "波动幅度"} {progress.statistics.stdDev}
            </span>
            <span className="rounded-lg bg-slate-100 px-2 py-0.5">
              {isEn ? "Mid-Range" : "中间分差"} {progress.statistics.iqr}
            </span>
            {progress.scoreTrendStats && (
              <span
                className={`rounded-lg px-2 py-0.5 font-semibold ${
                  progress.scoreTrendStats.direction === "improving"
                    ? "bg-emerald-100 text-emerald-800"
                    : progress.scoreTrendStats.direction === "declining"
                      ? "bg-rose-100 text-rose-700"
                      : "bg-amber-100 text-amber-800"
                }`}
              >
                {progress.scoreTrendStats.direction === "improving"
                  ? isEn
                    ? "Trend: Improving"
                    : "趋势：稳步上升"
                  : progress.scoreTrendStats.direction === "declining"
                    ? isEn
                      ? "Trend: Needs Focus"
                      : "趋势：需重点巩固"
                    : isEn
                      ? "Trend: Stable"
                      : "趋势：保持平稳"}
              </span>
            )}
          </div>
        )}
      </div>

      {activeTab === "knowledge" ? (
        <Suspense
          fallback={
            <div className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-6">
              <CardListSkeleton count={3} />
            </div>
          }
        >
          <KnowledgeGraphPanel
            onOpenTextbookChapter={onOpenTextbookChapter}
            onStartTutor={onStartTutor}
          />
        </Suspense>
      ) : (
        <>
          {/* Top KPI Cards (Emerald / Teal / Amber Student Semantic Palette) */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <KpiCard
              icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
              label={t.student.progressCompletionRate}
              value={`${overview.completionRate ?? 0}%`}
              sub={`${overview.completedAssignments ?? 0}/${overview.totalAssignments ?? 0}`}
            />
            <KpiCard
              icon={<Award className="h-5 w-5 text-teal-600" />}
              label={t.student.progressAvgScore}
              value={
                overview.averageScorePercent !== null && overview.averageScorePercent !== undefined
                  ? `${overview.averageScorePercent}%`
                  : "—"
              }
              sub={`${overview.gradedAssignments ?? 0} ${t.student.filterGraded}`}
            />
            <KpiCard
              icon={<BookMarked className="h-5 w-5 text-amber-600" />}
              label={t.student.progressMasteryRate}
              value={`${mistakesSummary.masteryRate ?? 0}%`}
              sub={`${mistakesSummary.mastered ?? 0}/${mistakesSummary.total ?? 0}`}
            />
            <KpiCard
              icon={<CalendarCheck2 className="h-5 w-5 text-emerald-600" />}
              label={t.student.progressAttendanceRate}
              value={`${attendance.attendanceRate ?? 100}%`}
              sub={`${attendance.present ?? 0}/${attendance.total ?? 0}`}
            />
          </div>

          {/* Anonymous Class Benchmark Bar (Privacy-Safe Aggregated Stats) */}
          {progress.classAnonymousDistribution && (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-teal-100 bg-teal-50/50 px-4 py-2.5 text-xs text-slate-700 tabular-nums">
              <span className="font-semibold text-teal-800">
                {isEn ? "Anonymous Class Benchmark" : "班级匿名参考分布"}:
              </span>
              <span className="rounded-lg bg-white px-2.5 py-0.5 shadow-2xs">
                P25: <strong>{progress.classAnonymousDistribution.q1}%</strong>
              </span>
              <span className="rounded-lg bg-white px-2.5 py-0.5 shadow-2xs">
                {isEn ? "Median" : "中位数"}: <strong>{progress.classAnonymousDistribution.median}%</strong>
              </span>
              <span className="rounded-lg bg-white px-2.5 py-0.5 shadow-2xs">
                P75: <strong>{progress.classAnonymousDistribution.q3}%</strong>
              </span>
              <span className="rounded-lg bg-white px-2.5 py-0.5 shadow-2xs">
                {isEn ? "Mean" : "均值"}: <strong>{progress.classAnonymousDistribution.mean}%</strong>
              </span>
            </div>
          )}

          {/* Subject Mastery Radar Chart & Score Trend Line Chart (ECharts) */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <TrendingUp className="h-5 w-5 text-emerald-600" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {t.student.radarChartTitle}
                  </h2>
                  <p className="text-xs text-slate-500">{t.student.radarChartSubtitle}</p>
                </div>
              </div>

              {subjectMastery.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">{t.common.noData}</p>
              ) : (
                <div className="space-y-4">
                  <SubjectMasteryRadarChart
                    items={subjectMastery}
                    getLabel={(item) => pick(item.subject, item.subjectEn)}
                  />
                  <div className="grid gap-2 sm:grid-cols-2">
                    {subjectMastery.map((item) => (
                      <div
                        key={item.courseId || item.subject}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-800">
                            {pick(item.subject, item.subjectEn)}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {t.student.masteryMastered}: {item.mistakesMastered}/{item.mistakesTotal}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800 tabular-nums">
                          {item.masteryPercent}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Score Trend Line Chart */}
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Award className="h-5 w-5 text-teal-600" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {t.student.progressScoreTrendTitle}
                  </h2>
                  <p className="text-xs text-slate-500">{t.student.scoreTrendChartSubtitle}</p>
                </div>
              </div>

              {scoreTrend.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">
                  {t.student.progressScoreTrendEmpty}
                </p>
              ) : (
                <div className="space-y-4">
                  <ScoreTrendLineChart
                    points={scoreTrend}
                    getTitle={(pt) => pick(pt.titleZh, pt.titleEn)}
                    formatDate={(iso) => formatLocalDate(iso, locale)}
                    classMedian={progress.classAnonymousDistribution?.median}
                  />
                  <div className="space-y-2">
                    {scoreTrend.map((point) => (
                      <div
                        key={point.assignmentId}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">
                            {pick(point.titleZh, point.titleEn)}
                          </p>
                          <p className="text-[11px] text-slate-400 tabular-nums">
                            {point.subject} · {formatLocalDate(point.gradedAt, locale)}
                          </p>
                        </div>
                        <span className="shrink-0 font-bold text-emerald-700 tabular-nums">
                          {point.score}/{point.maxScore} ({point.percent}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Mistake Mastery Breakdown & Attendance Summary */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <BookMarked className="h-5 w-5 text-amber-600" />
                <h2 className="text-base font-bold text-slate-900">
                  {t.student.progressMistakesBreakdown}
                </h2>
              </div>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-xl bg-rose-50 p-3">
                  <p className="text-xs font-medium text-rose-700">{t.student.masteryUnmastered}</p>
                  <p className="mt-1 text-2xl font-bold text-rose-800 tabular-nums">
                    {mistakesSummary.unmastered}
                  </p>
                </div>
                <div className="rounded-xl bg-amber-50 p-3">
                  <p className="text-xs font-medium text-amber-700">{t.student.masteryReviewing}</p>
                  <p className="mt-1 text-2xl font-bold text-amber-800 tabular-nums">
                    {mistakesSummary.reviewing}
                  </p>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3">
                  <p className="text-xs font-medium text-emerald-700">{t.student.masteryMastered}</p>
                  <p className="mt-1 text-2xl font-bold text-emerald-800 tabular-nums">
                    {mistakesSummary.mastered}
                  </p>
                </div>
              </div>
              <p className="mt-3 text-xs text-slate-500">
                {t.student.progressPracticeCompleted}:{" "}
                <span className="font-semibold text-slate-800 tabular-nums">
                  {mistakesSummary.practiceSessionsCompleted}
                </span>
              </p>
            </section>

            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <CalendarCheck2 className="h-5 w-5 text-teal-600" />
                <h2 className="text-base font-bold text-slate-900">
                  {t.student.progressAttendanceTitle}
                </h2>
              </div>

              {attendanceRecent.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">
                  {t.student.progressAttendanceEmpty}
                </p>
              ) : (
                <div className="space-y-2">
                  {attendanceRecent.map((rec) => {
                    const badge = attendanceStatusBadge(rec.status);
                    return (
                      <div
                        key={rec.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-slate-900 tabular-nums">
                            {rec.recordDate}
                          </span>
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
        </>
      )}
    </div>
  );
}

function SubjectMasteryRadarChart({
  items,
  getLabel,
}: {
  items: SubjectMasteryItem[];
  getLabel: (item: SubjectMasteryItem) => string;
}) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";

  const option = useMemo<EChartsCoreOption>(() => {
    const indicators = items.map((it) => ({
      name: getLabel(it).replace(/（.*?）|\(.*?\)/g, "").slice(0, 10),
      max: 100,
    }));
    const values = items.map((it) => Math.min(100, Math.max(0, it.masteryPercent)));
    while (indicators.length < 3) {
      indicators.push({ name: "—", max: 100 });
      values.push(0);
    }

    return {
      tooltip: { trigger: "item" },
      radar: {
        indicator: indicators,
        radius: "66%",
        splitNumber: 4,
        axisName: { color: "#334155", fontSize: 11, fontWeight: 600 },
        splitArea: { areaStyle: { color: ["#f8fafc", "#f1f5f9"] } },
      },
      series: [
        {
          type: "radar",
          data: [
            {
              value: values,
              name: isEn ? "Mastery %" : "学科掌握度 %",
              areaStyle: { color: "rgba(16, 185, 129, 0.24)" },
              lineStyle: { color: "#059669", width: 2.2 },
              itemStyle: { color: "#059669" },
            },
          ],
        },
      ],
    };
  }, [items, getLabel, isEn]);

  return (
    <div className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-2">
      <EChartsBox option={option} height={240} ariaLabel={t.common.radarChartAriaLabel} />
    </div>
  );
}

function ScoreTrendLineChart({
  points,
  getTitle,
  formatDate,
  classMedian,
}: {
  points: ScoreTrendPoint[];
  getTitle: (point: ScoreTrendPoint) => string;
  formatDate: (iso: string) => string;
  classMedian?: number;
}) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";

  const option = useMemo<EChartsCoreOption>(() => {
    const labels = points.map((pt) => formatDate(pt.gradedAt).slice(-5));
    const values = points.map((pt) => ({
      value: Math.min(100, Math.max(0, pt.percent)),
      title: getTitle(pt),
      scoreText: `${pt.score}/${pt.maxScore}`,
    }));

    return {
      tooltip: {
        trigger: "axis",
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as {
            data?: { value?: number; title?: string; scoreText?: string };
          };
          if (!first?.data) return "";
          return `<strong>${first.data.title}</strong><br/>${first.data.scoreText} (${first.data.value}%)`;
        },
      },
      grid: { left: 40, right: 20, top: 24, bottom: 28 },
      xAxis: {
        type: "category",
        data: labels,
        axisLabel: { color: "#64748b", fontSize: 10 },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: "#64748b", fontSize: 10, formatter: "{value}%" },
        splitLine: { lineStyle: { type: "dashed", color: "#e2e8f0" } },
      },
      series: [
        {
          name: isEn ? "Score %" : "得分率",
          type: "line",
          smooth: true,
          symbolSize: 8,
          data: values,
          lineStyle: { color: "#059669", width: 2.5 },
          itemStyle: { color: "#059669" },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(16, 185, 129, 0.28)" },
                { offset: 1, color: "rgba(16, 185, 129, 0.02)" },
              ],
            },
          },
          ...(classMedian !== undefined
            ? {
                markLine: {
                  silent: true,
                  symbol: "none",
                  lineStyle: { type: "dashed", color: "#0d9488", width: 1.5 },
                  label: {
                    formatter: `${isEn ? "Class Median" : "班级中位数"} ${classMedian}%`,
                    color: "#0f766e",
                    fontSize: 10,
                  },
                  data: [{ yAxis: classMedian }],
                },
              }
            : {}),
        },
      ],
    };
  }, [points, getTitle, formatDate, classMedian, isEn]);

  return (
    <div className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-2">
      <EChartsBox option={option} height={224} ariaLabel={t.common.trendChartAriaLabel} />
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
    <div className="rounded-2xl border border-[var(--student-soft-border)] bg-white p-4 shadow-2xs">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400 tabular-nums">{sub}</p>
    </div>
  );
}
