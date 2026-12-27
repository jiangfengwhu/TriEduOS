import {
  Award,
  BarChart3,
  BookMarked,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  GitBranch,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts/core";
import type {
  ScoreTrendPoint,
  StudentKnowledgeMasterySummary,
  StudentProgressResponse,
  SubjectMasteryItem,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchStudentProgress } from "../../lib/api";
import { formatLocalDate, formatLocalMonthDay } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { useFeatureFlags } from "../../lib/featureFlags";
import { isAbortError } from "../../lib/useAsyncResource";
import { useTheme, type AppearanceTheme } from "../../theme/context";
import { EChartsBox } from "../charts/EChartsBox";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import type { TutorLaunchContext } from "./SocraticTutorPanel";

const KnowledgeGraphPanel = lazy(() => import("./KnowledgeGraphPanel"));

export interface WeakKnowledgePointActionItem {
  id: string;
  nodeId?: string;
  titleZh: string;
  titleEn: string;
  subjectZh: string;
  subjectEn: string;
  subjectCode?: string;
  textbookId?: string | null;
  chapterId?: string | null;
  masteryPercent: number;
  band: "weak" | "developing" | "mastered";
}

export function deriveWeakKnowledgePointsTop3(
  knowledgeMastery?: StudentKnowledgeMasterySummary | null,
  subjectMastery: SubjectMasteryItem[] = [],
): WeakKnowledgePointActionItem[] {
  const nodes = knowledgeMastery?.nodes ?? [];
  if (nodes.length > 0) {
    return [...nodes]
      .sort((a, b) => a.pKnow - b.pKnow)
      .slice(0, 3)
      .map((node) => ({
        id: node.nodeId,
        nodeId: node.nodeId,
        titleZh: node.nameZh,
        titleEn: node.nameEn,
        subjectZh: node.subjectZh,
        subjectEn: node.subjectEn,
        subjectCode: node.subjectCode,
        textbookId: node.textbookId ?? null,
        chapterId: node.chapterId ?? null,
        masteryPercent: Math.max(0, Math.min(100, Math.round(node.pKnow * 100))),
        band: node.masteryBand,
      }));
  }

  return [...subjectMastery]
    .sort((a, b) => a.masteryPercent - b.masteryPercent)
    .slice(0, 3)
    .map((item) => {
      const pct = Math.max(0, Math.min(100, Math.round(item.masteryPercent)));
      return {
        id: item.courseId || item.subject,
        titleZh: item.subject,
        titleEn: item.subjectEn || item.subject,
        subjectZh: item.subject,
        subjectEn: item.subjectEn || item.subject,
        textbookId: null,
        chapterId: null,
        masteryPercent: pct,
        band: pct < 60 ? "weak" : pct < 85 ? "developing" : "mastered",
      };
    });
}

interface StudentProgressPanelProps {
  onOpenTextbookChapter?: (payload: {
    textbookId?: string | null;
    chapterId?: string | null;
    subjectCode?: string | null;
  }) => void;
  onPracticeWeakPoint?: (item: WeakKnowledgePointActionItem) => void;
  onOpenMistakes?: () => void;
  onStartTutor?: (opts: TutorLaunchContext) => void;
  initialProgress?: StudentProgressResponse | null;
  knowledgeMastery?: StudentKnowledgeMasterySummary | null;
}

export function StudentProgressPanel({
  onOpenTextbookChapter,
  onPracticeWeakPoint,
  onOpenMistakes,
  onStartTutor,
  initialProgress,
  knowledgeMastery,
}: StudentProgressPanelProps) {
  const { locale, t, pick } = useI18n();
  const isEn = locale === "en";
  const featureFlags = useFeatureFlags("student");
  const [activeTab, setActiveTab] = useState<"analytics" | "knowledge">("analytics");
  const [targetPracticeNodeId, setTargetPracticeNodeId] = useState<string | null>(null);
  const effectiveTab = featureFlags.enableKnowledgeGraphDag ? activeTab : "analytics";
  const [progress, setProgress] = useState<StudentProgressResponse | null>(initialProgress ?? null);
  const [loading, setLoading] = useState(!initialProgress);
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
      <div className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-6 text-sm text-[var(--ink-muted)]">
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
  const weakPointsTop3 = deriveWeakKnowledgePointsTop3(knowledgeMastery, subjectMastery);

  const attendanceStatusBadge = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return { label: t.common.statusPresent, cls: "bg-emerald-100 text-emerald-700" };
    if (status === "late") return { label: t.common.statusLate, cls: "bg-amber-100 text-amber-800" };
    if (status === "excused") return { label: t.common.statusExcused, cls: "bg-teal-100 text-teal-700" };
    return { label: t.common.statusAbsent, cls: "bg-rose-100 text-rose-700" };
  };

  return (
    <div className="space-y-6">
      {/* View Switcher: Analytics vs Knowledge Map & Practice (DAG gated by enableKnowledgeGraphDag) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="student-progress-tab-analytics"
            onClick={() => setActiveTab("analytics")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              effectiveTab === "analytics"
                ? "bg-[var(--role-primary)] text-white shadow-2xs"
                : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>{isEn ? "Analytics & Action Plan" : "学情统计与薄弱点"}</span>
          </button>
          {featureFlags.enableKnowledgeGraphDag && (
            <button
              type="button"
              data-testid="student-progress-tab-knowledge"
              onClick={() => setActiveTab("knowledge")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                effectiveTab === "knowledge"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span>{isEn ? "Knowledge Map & Practice" : "学习路径图与巩固题库"}</span>
            </button>
          )}
        </div>

        {progress.statistics && effectiveTab === "analytics" && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
            <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-emerald-800">
              {isEn ? "Median" : "中位数"} {progress.statistics.median}%
            </span>
            <span className="rounded-lg bg-[var(--surface-muted)] px-2 py-0.5">
              {isEn ? "Spread" : "波动幅度"} {progress.statistics.stdDev}
            </span>
            <span className="rounded-lg bg-[var(--surface-muted)] px-2 py-0.5">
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

      {featureFlags.enableKnowledgeGraphDag && effectiveTab === "knowledge" ? (
        <Suspense
          fallback={
            <div className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-6">
              <CardListSkeleton count={3} />
            </div>
          }
        >
          <ContentFadeIn>
            <KnowledgeGraphPanel
              initialNodeId={targetPracticeNodeId}
              onConsumeInitialNode={() => setTargetPracticeNodeId(null)}
              onOpenTextbookChapter={onOpenTextbookChapter}
              onStartTutor={onStartTutor}
            />
          </ContentFadeIn>
        </Suspense>
      ) : (
        <>
          {/* Lightweight Top 3 Weak Knowledge Points Action List (Default Daily Retention View) */}
          <section
            data-testid="student-weak-points-top3"
            className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
          >
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                  <Target className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[var(--ink-primary)] sm:text-base">
                    {isEn ? "Top 3 Weak Knowledge Points · Action Plan" : "薄弱知识点 Top 3 行动清单"}
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {isEn
                      ? "Focus on one small concept at a time — practice or ask your AI Tutor for step-by-step hints."
                      : "每次聚焦 1 个薄弱点，一键巩固练习或向 AI 学伴获取分步启发。"}
                  </p>
                </div>
              </div>
              {featureFlags.enableKnowledgeGraphDag && (
                <button
                  type="button"
                  onClick={() => setActiveTab("knowledge")}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>{isEn ? "Open Knowledge Graph" : "查看完整知识图谱"}</span>
                </button>
              )}
            </div>

            {weakPointsTop3.length === 0 ? (
              <p className="rounded-xl bg-[var(--student-soft-card)] px-4 py-3 text-xs text-[var(--ink-muted)]">
                {isEn
                  ? "Great job! Complete more homework or quizzes to unlock personalized weak-point recommendations."
                  : "暂无明显薄弱知识点，继续完成作业或测验后将自动生成针对性巩固清单。"}
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-3">
                {weakPointsTop3.map((item, idx) => {
                  const title = pick(item.titleZh, item.titleEn);
                  const subjectLabel = pick(item.subjectZh, item.subjectEn);
                  const barToneClass =
                    item.masteryPercent < 60
                      ? "bg-rose-500"
                      : item.masteryPercent < 85
                        ? "bg-amber-500"
                        : "bg-emerald-500";
                  const badgeToneClass =
                    item.masteryPercent < 60
                      ? "bg-rose-100 text-rose-800"
                      : item.masteryPercent < 85
                        ? "bg-amber-100 text-amber-800"
                        : "bg-emerald-100 text-emerald-800";

                  return (
                    <article
                      key={item.id}
                      data-testid={`student-weak-point-item-${idx + 1}`}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-3.5"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="inline-flex items-center rounded-md bg-[var(--surface-card)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ink-muted)]">
                              #{idx + 1} · {subjectLabel}
                            </span>
                            <h3 className="mt-1 truncate text-sm font-bold text-[var(--ink-primary)]">
                              {title}
                            </h3>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${badgeToneClass}`}
                          >
                            {item.masteryPercent}%
                          </span>
                        </div>

                        <div
                          className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]"
                          role="progressbar"
                          aria-valuenow={item.masteryPercent}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={title}
                        >
                          <div
                            className={`h-full rounded-full transition-[width] ${barToneClass}`}
                            style={{ width: `${Math.max(4, item.masteryPercent)}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {(onPracticeWeakPoint || onOpenMistakes || onOpenTextbookChapter) && (
                          <button
                            type="button"
                            data-testid={`weak-point-practice-btn-${idx + 1}`}
                            onClick={() => {
                              if ((item.textbookId || item.chapterId) && onOpenTextbookChapter) {
                                onOpenTextbookChapter({
                                  textbookId: item.textbookId ?? null,
                                  chapterId: item.chapterId ?? null,
                                  subjectCode: item.subjectCode ?? null,
                                });
                              } else if (item.nodeId && featureFlags.enableKnowledgeGraphDag) {
                                setTargetPracticeNodeId(item.nodeId);
                                setActiveTab("knowledge");
                              } else if (onPracticeWeakPoint) {
                                onPracticeWeakPoint(item);
                              } else if (item.subjectCode && onOpenTextbookChapter) {
                                onOpenTextbookChapter({ subjectCode: item.subjectCode });
                              } else if (onOpenMistakes) {
                                onOpenMistakes();
                              } else if (onOpenTextbookChapter) {
                                onOpenTextbookChapter({ subjectCode: null });
                              }
                            }}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <BookOpen className="h-3 w-3 shrink-0" />
                            <span>{isEn ? "Practice" : "一键练习"}</span>
                          </button>
                        )}
                        {onStartTutor && (
                          <button
                            type="button"
                            data-testid={`weak-point-tutor-btn-${idx + 1}`}
                            onClick={() =>
                              onStartTutor({
                                subject: subjectLabel,
                                knowledgePoint: title,
                                initialPrompt: isEn
                                  ? `Please guide me step by step on "${title}" (${subjectLabel}, current mastery ${item.masteryPercent}%) with a small warm-up question first.`
                                  : `我在「${title}」（${subjectLabel}，当前掌握度 ${item.masteryPercent}%）还比较薄弱，请先给我出一道循序渐进的基础引导题。`,
                              })
                            }
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)]"
                          >
                            <Sparkles className="h-3 w-3 shrink-0" />
                            <span>{isEn ? "Ask AI Tutor" : "问 AI 学伴"}</span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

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
            <div
              data-testid="class-anonymous-benchmark"
              className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)] px-4 py-2.5 text-xs text-[var(--ink-secondary)] tabular-nums"
            >
              <span className="font-semibold text-[var(--role-soft-ink)]">
                {isEn ? "Anonymous Class Benchmark" : "班级匿名参考分布"}:
              </span>
              <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[var(--ink-primary)] shadow-2xs">
                P25: <strong>{progress.classAnonymousDistribution.q1}%</strong>
              </span>
              <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[var(--ink-primary)] shadow-2xs">
                {isEn ? "Median" : "中位数"}: <strong>{progress.classAnonymousDistribution.median}%</strong>
              </span>
              <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[var(--ink-primary)] shadow-2xs">
                P75: <strong>{progress.classAnonymousDistribution.q3}%</strong>
              </span>
              <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[var(--ink-primary)] shadow-2xs">
                {isEn ? "Mean" : "均值"}: <strong>{progress.classAnonymousDistribution.mean}%</strong>
              </span>
            </div>
          )}

          {/* Subject Mastery Radar Chart & Score Trend Line Chart (ECharts) */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <TrendingUp className="h-5 w-5 text-emerald-600" />
                <div>
                  <h2 className="text-base font-bold text-[var(--ink-primary)]">
                    {t.student.radarChartTitle}
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">{t.student.radarChartSubtitle}</p>
                </div>
              </div>

              {subjectMastery.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-[var(--ink-muted)]">{t.common.noData}</p>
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
                          <p className="truncate font-semibold text-[var(--ink-primary)]">
                            {pick(item.subject, item.subjectEn)}
                          </p>
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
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
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Award className="h-5 w-5 text-teal-600" />
                <div>
                  <h2 className="text-base font-bold text-[var(--ink-primary)]">
                    {t.student.progressScoreTrendTitle}
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">{t.student.scoreTrendChartSubtitle}</p>
                </div>
              </div>

              {scoreTrend.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-[var(--ink-muted)]">
                  {t.student.progressScoreTrendEmpty}
                </p>
              ) : (
                <div className="space-y-4">
                  <ScoreTrendLineChart
                    points={scoreTrend}
                    getTitle={(pt) => pick(pt.titleZh, pt.titleEn)}
                    formatDate={(iso) => formatLocalMonthDay(iso, locale)}
                    classMedian={progress.classAnonymousDistribution?.median}
                  />
                  <div className="space-y-2">
                    {scoreTrend.map((point) => (
                      <div
                        key={point.assignmentId}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-[var(--ink-primary)]">
                            {pick(point.titleZh, point.titleEn)}
                          </p>
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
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
            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <BookMarked className="h-5 w-5 text-amber-600" />
                <h2 className="text-base font-bold text-[var(--ink-primary)]">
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
              <p className="mt-3 text-xs text-[var(--ink-muted)]">
                {t.student.progressPracticeCompleted}:{" "}
                <span className="font-semibold text-[var(--ink-primary)] tabular-nums">
                  {mistakesSummary.practiceSessionsCompleted}
                </span>
              </p>
            </section>

            <section className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <CalendarCheck2 className="h-5 w-5 text-teal-600" />
                <h2 className="text-base font-bold text-[var(--ink-primary)]">
                  {t.student.progressAttendanceTitle}
                </h2>
              </div>

              {attendanceRecent.length === 0 ? (
                <p className="rounded-xl bg-[var(--student-soft-card)] p-4 text-sm text-[var(--ink-muted)]">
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
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ink-primary)] tabular-nums">
                              {rec.recordDate}
                            </span>
                            <span className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                              {rec.periodLabel?.trim() || t.student.progressAttendanceFullDay}
                            </span>
                          </div>
                          {(rec.noteZh || rec.noteEn) && (
                            <p className="mt-0.5 text-[var(--ink-muted)]">{pick(rec.noteZh, rec.noteEn)}</p>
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

export interface StudentProgressChartPalette {
  axisLabel: string;
  radarAxisName: string;
  radarSplitArea: [string, string];
  radarSplitLine: string;
  radarAxisLine: string;
  gridSplitLine: string;
  axisLine: string;
  primaryLine: string;
  radarAreaFill: string;
  trendAreaTop: string;
  trendAreaBottom: string;
  medianLine: string;
  medianLabelColor: string;
  medianLabelBg: string;
  medianLabelBorder: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
}

export function buildStudentProgressChartPalette(
  theme: AppearanceTheme,
): StudentProgressChartPalette {
  if (theme === "dark") {
    return {
      axisLabel: "#a1a1aa",
      radarAxisName: "#e4e4e7",
      radarSplitArea: ["rgba(255, 255, 255, 0.03)", "rgba(255, 255, 255, 0.06)"],
      radarSplitLine: "rgba(255, 255, 255, 0.12)",
      radarAxisLine: "rgba(255, 255, 255, 0.16)",
      gridSplitLine: "rgba(255, 255, 255, 0.09)",
      axisLine: "rgba(255, 255, 255, 0.16)",
      primaryLine: "#34d399",
      radarAreaFill: "rgba(52, 211, 153, 0.24)",
      trendAreaTop: "rgba(52, 211, 153, 0.30)",
      trendAreaBottom: "rgba(52, 211, 153, 0.03)",
      medianLine: "#2dd4bf",
      medianLabelColor: "#99f6e4",
      medianLabelBg: "rgba(17, 17, 20, 0.92)",
      medianLabelBorder: "rgba(45, 212, 191, 0.36)",
      tooltipBg: "#18181b",
      tooltipBorder: "rgba(255, 255, 255, 0.14)",
      tooltipText: "#f4f4f5",
    };
  }

  return {
    axisLabel: "#52525b",
    radarAxisName: "#1e293b",
    radarSplitArea: ["#f8fafc", "#f1f5f9"],
    radarSplitLine: "rgba(15, 23, 42, 0.10)",
    radarAxisLine: "rgba(15, 23, 42, 0.14)",
    gridSplitLine: "rgba(15, 23, 42, 0.08)",
    axisLine: "rgba(15, 23, 42, 0.16)",
    primaryLine: "#047857",
    radarAreaFill: "rgba(4, 120, 87, 0.22)",
    trendAreaTop: "rgba(4, 120, 87, 0.26)",
    trendAreaBottom: "rgba(4, 120, 87, 0.02)",
    medianLine: "#0d9488",
    medianLabelColor: "#065f46",
    medianLabelBg: "rgba(238, 246, 242, 0.94)",
    medianLabelBorder: "#a7f3d0",
    tooltipBg: "#ffffff",
    tooltipBorder: "rgba(17, 24, 39, 0.12)",
    tooltipText: "#111827",
  };
}

function escapeChartHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Formats a subject label for the mastery radar chart axis:
 * - Strips parenthetical annotations
 * - Strips redundant leading grade prefixes (e.g. "Grade 8 English" -> "English", "八年级数学" -> "数学")
 * - Wraps long names onto multiple lines instead of hard-truncating mid-word
 */
export function formatRadarSubjectLabel(rawLabel: string, isEn: boolean): string {
  const withoutParens = rawLabel.replace(/（.*?）|\(.*?\)/g, "").trim();
  const base = withoutParens || rawLabel.trim();
  if (!base) return "—";

  const stripped = isEn
    ? base.replace(/^(?:Grade\s*\d+|G\d+)\s+/i, "").trim() || base
    : base.replace(/^(?:[一二三四五六七八九十]+年级|初[一二三]|高[一二三]|\d+年级)\s*/, "").trim() || base;

  if (isEn) {
    if (stripped.length <= 14) return stripped;
    const words = stripped.split(/\s+/);
    if (words.length <= 1) return stripped;
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (`${current} ${word}`.length <= 14) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    return lines.join("\n");
  }

  if (stripped.length <= 7) return stripped;
  const chunks: string[] = [];
  for (let i = 0; i < stripped.length; i += 6) {
    chunks.push(stripped.slice(i, i + 6));
  }
  return chunks.join("\n");
}

function normalizeTrendAxisDateLabel(formatted: string): string {
  const trimmed = formatted.trim();
  if (!trimmed) return "";
  // Full ISO date YYYY-MM-DD -> MM-DD
  const isoMatch = trimmed.match(/^\d{4}-(\d{2}-\d{2})$/);
  if (isoMatch?.[1]) return isoMatch[1];
  // US date MM/DD/YYYY -> MM/DD
  const usMatch = trimmed.match(/^(\d{1,2}\/\d{1,2})\/\d{4}$/);
  if (usMatch?.[1]) return usMatch[1];
  return trimmed;
}

export function buildSubjectMasteryRadarOption(
  items: SubjectMasteryItem[],
  getLabel: (item: SubjectMasteryItem) => string,
  isEn: boolean,
  theme: AppearanceTheme,
): EChartsCoreOption {
  const palette = buildStudentProgressChartPalette(theme);
  const fullNames = items.map((it) => getLabel(it).trim() || "—");
  const indicators = items.map((it) => ({
    name: formatRadarSubjectLabel(getLabel(it), isEn),
    max: 100,
  }));
  const values = items.map((it) => Math.min(100, Math.max(0, it.masteryPercent)));
  while (indicators.length < 3) {
    indicators.push({ name: "—", max: 100 });
    fullNames.push("—");
    values.push(0);
  }

  return {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
      formatter: (params: unknown) => {
        const item = params as { name?: string; value?: number[] };
        const vals = Array.isArray(item?.value) ? item.value : values;
        const header = escapeChartHtml(item?.name || (isEn ? "Mastery %" : "学科掌握度 %"));
        const rows = fullNames
          .map((name, idx) =>
            name === "—" ? null : `${escapeChartHtml(name)}: <strong>${vals[idx] ?? 0}%</strong>`,
          )
          .filter(Boolean);
        return `<strong>${header}</strong><br/>${rows.join("<br/>")}`;
      },
    },
    radar: {
      indicator: indicators,
      radius: "62%",
      splitNumber: 4,
      axisName: { color: palette.radarAxisName, fontSize: 11, fontWeight: 600, lineHeight: 14 },
      axisLine: { lineStyle: { color: palette.radarAxisLine } },
      splitLine: { lineStyle: { color: palette.radarSplitLine } },
      splitArea: { areaStyle: { color: palette.radarSplitArea } },
    },
    series: [
      {
        type: "radar",
        data: [
          {
            value: values,
            name: isEn ? "Mastery %" : "学科掌握度 %",
            areaStyle: { color: palette.radarAreaFill },
            lineStyle: { color: palette.primaryLine, width: 2.2 },
            itemStyle: { color: palette.primaryLine },
          },
        ],
      },
    ],
  };
}

export function buildScoreTrendLineOption(
  points: ScoreTrendPoint[],
  getTitle: (point: ScoreTrendPoint) => string,
  formatDate: (iso: string) => string,
  classMedian: number | undefined,
  isEn: boolean,
  theme: AppearanceTheme,
): EChartsCoreOption {
  const palette = buildStudentProgressChartPalette(theme);
  const labels = points.map((pt) => normalizeTrendAxisDateLabel(formatDate(pt.gradedAt)));
  const values = points.map((pt) => ({
    value: Math.min(100, Math.max(0, pt.percent)),
    title: getTitle(pt),
    scoreText: `${pt.score}/${pt.maxScore}`,
  }));

  return {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as {
          data?: { value?: number; title?: string; scoreText?: string };
        };
        if (!first?.data) return "";
        return `<strong>${first.data.title}</strong><br/>${first.data.scoreText} (${first.data.value}%)`;
      },
    },
    grid: { left: 16, right: 20, top: 32, bottom: 16, containLabel: true },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: palette.axisLine } },
      axisTick: { lineStyle: { color: palette.axisLine } },
      axisLabel: { color: palette.axisLabel, fontSize: 10 },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      axisLabel: { color: palette.axisLabel, fontSize: 10, formatter: "{value}%" },
      splitLine: { lineStyle: { type: "dashed", color: palette.gridSplitLine } },
    },
    series: [
      {
        name: isEn ? "Score %" : "得分率",
        type: "line",
        smooth: true,
        symbolSize: 8,
        data: values,
        lineStyle: { color: palette.primaryLine, width: 2.5 },
        itemStyle: { color: palette.primaryLine },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: palette.trendAreaTop },
              { offset: 1, color: palette.trendAreaBottom },
            ],
          },
        },
        ...(classMedian !== undefined
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                lineStyle: { type: "dashed", color: palette.medianLine, width: 1.5 },
                label: {
                  position: "insideEndTop",
                  distance: [0, 4],
                  formatter: `${isEn ? "Class Median" : "班级中位数"} ${classMedian}%`,
                  color: palette.medianLabelColor,
                  backgroundColor: palette.medianLabelBg,
                  borderColor: palette.medianLabelBorder,
                  borderWidth: 1,
                  borderRadius: 4,
                  padding: [2, 6],
                  fontSize: 10,
                  fontWeight: 600,
                },
                data: [{ yAxis: classMedian }],
              },
            }
          : {}),
      },
    ],
  };
}

function SubjectMasteryRadarChart({
  items,
  getLabel,
}: {
  items: SubjectMasteryItem[];
  getLabel: (item: SubjectMasteryItem) => string;
}) {
  const { t, locale } = useI18n();
  const { theme } = useTheme();
  const isEn = locale === "en";

  const option = useMemo<EChartsCoreOption>(
    () => buildSubjectMasteryRadarOption(items, getLabel, isEn, theme),
    [items, getLabel, isEn, theme],
  );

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
  const { theme } = useTheme();
  const isEn = locale === "en";

  const option = useMemo<EChartsCoreOption>(
    () => buildScoreTrendLineOption(points, getTitle, formatDate, classMedian, isEn, theme),
    [points, getTitle, formatDate, classMedian, isEn, theme],
  );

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
    <div className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-[var(--ink-muted)]">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-2xl font-bold text-[var(--ink-primary)] tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-[var(--ink-muted)] tabular-nums">{sub}</p>
    </div>
  );
}
