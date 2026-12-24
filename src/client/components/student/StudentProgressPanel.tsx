import {
  Award,
  BookMarked,
  CalendarCheck2,
  CheckCircle2,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton } from "../ui/Skeleton";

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

  const attendanceStatusBadge = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return { label: t.common.statusPresent, cls: "bg-emerald-100 text-emerald-700" };
    if (status === "late") return { label: t.common.statusLate, cls: "bg-amber-100 text-amber-800" };
    if (status === "excused") return { label: t.common.statusExcused, cls: "bg-teal-100 text-teal-700" };
    return { label: t.common.statusAbsent, cls: "bg-rose-100 text-rose-700" };
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Cards (Emerald / Teal / Amber Student Semantic Palette) */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard
          icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
          label={t.student.progressCompletionRate}
          value={`${progress.overview.completionRate}%`}
          sub={`${progress.overview.completedAssignments}/${progress.overview.totalAssignments}`}
        />
        <KpiCard
          icon={<Award className="h-5 w-5 text-teal-600" />}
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
          icon={<CalendarCheck2 className="h-5 w-5 text-emerald-600" />}
          label={t.student.progressAttendanceRate}
          value={`${progress.attendance.attendanceRate}%`}
          sub={`${progress.attendance.present}/${progress.attendance.total}`}
        />
      </div>

      {/* Subject Mastery Radar Chart & Score Trend Line Chart */}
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

          {progress.subjectMastery.length === 0 ? (
            <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">{t.common.noData}</p>
          ) : (
            <div className="space-y-4">
              <SubjectMasteryRadarChart
                items={progress.subjectMastery}
                getLabel={(item) => pick(item.subject, item.subjectEn)}
              />
              <div className="grid gap-2 sm:grid-cols-2">
                {progress.subjectMastery.map((item) => (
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

          {progress.scoreTrend.length === 0 ? (
            <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">
              {t.student.progressScoreTrendEmpty}
            </p>
          ) : (
            <div className="space-y-4">
              <ScoreTrendLineChart
                points={progress.scoreTrend}
                getTitle={(pt) => pick(pt.titleZh, pt.titleEn)}
                formatDate={(iso) => formatLocalDate(iso, locale)}
              />
              <div className="space-y-2">
                {progress.scoreTrend.map((point) => (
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
                {progress.mistakesSummary.unmastered}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50 p-3">
              <p className="text-xs font-medium text-amber-700">{t.student.masteryReviewing}</p>
              <p className="mt-1 text-2xl font-bold text-amber-800 tabular-nums">
                {progress.mistakesSummary.reviewing}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 p-3">
              <p className="text-xs font-medium text-emerald-700">{t.student.masteryMastered}</p>
              <p className="mt-1 text-2xl font-bold text-emerald-800 tabular-nums">
                {progress.mistakesSummary.mastered}
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {t.student.progressPracticeCompleted}:{" "}
            <span className="font-semibold text-slate-800 tabular-nums">
              {progress.mistakesSummary.practiceSessionsCompleted}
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

          {progress.attendance.recent.length === 0 ? (
            <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-slate-500">
              {t.student.progressAttendanceEmpty}
            </p>
          ) : (
            <div className="space-y-2">
              {progress.attendance.recent.map((rec) => {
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
  const cx = 160;
  const cy = 128;
  const maxRadius = 86;
  const levels = [25, 50, 75, 100];

  // Ensure at least 3 vertices for a clean radar polygon when 1-2 subjects exist
  const displayAxes: Array<{ label: string; value: number; isPlaceholder?: boolean }> =
    items.map((it) => ({
      label: getLabel(it).replace(/（.*?）|\(.*?\)/g, "").slice(0, 8),
      value: Math.min(100, Math.max(0, it.masteryPercent)),
    }));

  while (displayAxes.length < 3) {
    displayAxes.push({ label: "", value: 0, isPlaceholder: true });
  }

  const count = displayAxes.length;
  const pointAt = (index: number, pct: number) => {
    const angle = (Math.PI * 2 * index) / count - Math.PI / 2;
    const r = (pct / 100) * maxRadius;
    return {
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    };
  };

  const dataPolygon = displayAxes
    .map((axis, idx) => {
      const p = pointAt(idx, axis.value);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    })
    .join(" ");

  const { t } = useI18n();
  return (
    <div className="flex justify-center rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-3">
      <svg
        viewBox="0 0 320 256"
        className="h-56 w-full max-w-[320px]"
        role="img"
        aria-label={t.common.radarChartAriaLabel}
      >
        {/* Concentric grid polygons */}
        {levels.map((lvl) => {
          const pts = displayAxes
            .map((_, idx) => {
              const p = pointAt(idx, lvl);
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            })
            .join(" ");
          return (
            <polygon
              key={lvl}
              points={pts}
              fill="none"
              stroke="var(--chart-grid)"
              strokeWidth="1"
              strokeDasharray={lvl < 100 ? "3 3" : undefined}
            />
          );
        })}

        {/* Axis spokes */}
        {displayAxes.map((_, idx) => {
          const end = pointAt(idx, 100);
          return (
            <line
              key={idx}
              x1={cx}
              y1={cy}
              x2={end.x}
              y2={end.y}
              stroke="var(--chart-axis)"
              strokeWidth="1"
            />
          );
        })}

        {/* Data polygon */}
        <polygon
          points={dataPolygon}
          fill="rgba(16, 185, 129, 0.22)"
          stroke="var(--role-primary)"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />

        {/* Vertex dots + Labels */}
        {displayAxes.map((axis, idx) => {
          const p = pointAt(idx, axis.value);
          const lbl = pointAt(idx, 122);
          const anchor =
            Math.abs(lbl.x - cx) < 12 ? "middle" : lbl.x > cx ? "start" : "end";
          return (
            <g key={idx}>
              {!axis.isPlaceholder && (
                <>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r="4"
                    fill="var(--role-primary)"
                    stroke="var(--chart-dot-stroke)"
                    strokeWidth="1.5"
                  >
                    <title>{`${axis.label}: ${axis.value}%`}</title>
                  </circle>
                  <text
                    x={lbl.x}
                    y={lbl.y + 4}
                    textAnchor={anchor}
                    fill="var(--chart-label)"
                    className="text-[11px] font-semibold"
                  >
                    {axis.label}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ScoreTrendLineChart({
  points,
  getTitle,
  formatDate,
}: {
  points: ScoreTrendPoint[];
  getTitle: (point: ScoreTrendPoint) => string;
  formatDate: (iso: string) => string;
}) {
  const width = 420;
  const height = 210;
  const padLeft = 36;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
    const clamped = Math.min(100, Math.max(0, pt.percent));
    const y = padTop + plotH - (clamped / 100) * plotH;
    return { x, y, pt };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath =
    coords.length > 0
      ? `M ${coords[0].x.toFixed(1)},${(padTop + plotH).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ") +
        ` L ${coords[coords.length - 1].x.toFixed(1)},${(padTop + plotH).toFixed(1)} Z`
      : "";

  const { t } = useI18n();
  const yTicks = [0, 25, 50, 75, 100];

  return (
    <div className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-3">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-52 w-full"
        role="img"
        aria-label={t.common.trendChartAriaLabel}
      >
        <defs>
          <linearGradient id="studentScoreAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--role-primary)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--role-primary)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines & Y-axis labels */}
        {yTicks.map((tick) => {
          const y = padTop + plotH - (tick / 100) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="var(--chart-grid)"
                strokeWidth="1"
                strokeDasharray={tick === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 6}
                y={y + 3.5}
                textAnchor="end"
                fill="var(--chart-label)"
                className="text-[10px] tabular-nums"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {/* Area fill */}
        {areaPath && <path d={areaPath} fill="url(#studentScoreAreaGrad)" />}

        {/* Trend line */}
        {coords.length > 1 && (
          <polyline
            points={polyline}
            fill="none"
            stroke="var(--role-primary)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Data points + X-axis labels */}
        {coords.map(({ x, y, pt }) => (
          <g key={pt.assignmentId}>
            <circle
              cx={x}
              cy={y}
              r="4.5"
              fill="var(--role-primary)"
              stroke="var(--chart-dot-stroke)"
              strokeWidth="2"
            >
              <title>{`${getTitle(pt)} · ${pt.score}/${pt.maxScore} (${pt.percent}%)`}</title>
            </circle>
            <text
              x={x}
              y={y - 9}
              textAnchor="middle"
              className="fill-emerald-800 text-[10px] font-bold tabular-nums"
            >
              {pt.percent}%
            </text>
            <text
              x={x}
              y={height - 10}
              textAnchor="middle"
              className="fill-slate-500 text-[10px] tabular-nums"
            >
              {formatDate(pt.gradedAt).slice(-5)}
            </text>
          </g>
        ))}
      </svg>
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
