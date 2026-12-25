import {
  Calendar,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  FileText,
  HeartHandshake,
  Lightbulb,
  Loader2,
  Printer,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ClientAISettings,
  ParentAIChatContext,
  ParentWeeklyReportItem,
  ParentWeeklyReportPreviousMetrics,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { generateParentWeeklyReportApi, listParentWeeklyReports } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { formatIsoDateOnly, getWeeklyPresetMatch } from "../../lib/ui-semantics";
import { isAbortError } from "../../lib/useAsyncResource";
import { AgentQuickLaunchCard } from "../agent/AgentQuickLaunchCard";
import { CardListSkeleton } from "../ui/Skeleton";
import { ParentUnlinkedGuard } from "./ParentUnlinkedGuard";

interface ParentWeeklyReportPanelProps {
  studentId?: string;
  aiSettings: ClientAISettings;
  onChildLinked?: (studentId: string) => Promise<void>;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
}

function formatDateIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getThisWeekRange(): { start: string; end: string } {
  const now = new Date();
  const end = formatDateIso(now);
  const startDate = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
  return { start: formatDateIso(startDate), end };
}

function getLastWeekRange(): { start: string; end: string } {
  const now = new Date();
  const endDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const startDate = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
  return { start: formatDateIso(startDate), end: formatDateIso(endDate) };
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function ParentWeeklyReportPanel({
  studentId,
  aiSettings,
  onChildLinked,
  initialPrompt,
  onConsumeInitialPrompt: _onConsumeInitialPrompt,
}: ParentWeeklyReportPanelProps) {
  const { locale, t } = useI18n();
  const defaults = useMemo(() => getThisWeekRange(), []);

  const [reports, setReports] = useState<ParentWeeklyReportItem[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [weekStart, setWeekStart] = useState(defaults.start);
  const [weekEnd, setWeekEnd] = useState(defaults.end);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const activeStudentIdRef = useRef<string | undefined>(studentId);
  activeStudentIdRef.current = studentId;

  const isDateRangeInvalid = Boolean(weekStart && weekEnd && weekStart > weekEnd);

  const loadReports = useCallback(
    async (targetStudentId: string, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listParentWeeklyReports(targetStudentId, signal);
        if (signal?.aborted || activeStudentIdRef.current !== targetStudentId) return;
        setReports(res.reports);
        setSelectedReportId((prev) =>
          prev && res.reports.some((r) => r.id === prev) ? prev : (res.reports[0]?.id ?? null),
        );
      } catch (err) {
        if (isAbortError(err) || signal?.aborted || activeStudentIdRef.current !== targetStudentId) {
          return;
        }
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        if (!signal?.aborted && activeStudentIdRef.current === targetStudentId) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    setNotice(null);
    setError(null);
    if (!studentId) {
      setReports([]);
      setSelectedReportId(null);
      return;
    }
    const controller = new AbortController();
    void loadReports(studentId, controller.signal);
    return () => controller.abort();
  }, [studentId, loadReports]);

  async function handleGenerateReport() {
    if (!studentId || isDateRangeInvalid) return;
    const targetStudentId = studentId;
    setGenerating(true);
    setNotice(null);
    setError(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await generateParentWeeklyReportApi(targetStudentId, {
        ...providerCfg,
        locale,
        weekStart,
        weekEnd,
      });
      if (activeStudentIdRef.current !== targetStudentId) return;
      setReports((prev) => [res.report, ...prev]);
      setSelectedReportId(res.report.id);
      setNotice(t.parent.weeklyReportGeneratedSuccess);
    } catch (err) {
      if (activeStudentIdRef.current !== targetStudentId) return;
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      if (activeStudentIdRef.current === targetStudentId) {
        setGenerating(false);
      }
    }
  }

  const activeReport = reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;

  const parentAiContext: ParentAIChatContext | undefined = useMemo(() => {
    if (!activeReport) return undefined;
    return {
      weekStart: activeReport.weekStart,
      weekEnd: activeReport.weekEnd,
      summary: activeReport.summary,
      highlights: activeReport.highlights,
      weakPoints: activeReport.weakPoints,
      metrics: activeReport.metricsSnapshot,
    };
  }, [activeReport]);

  const weeklyReportBridgeLayer = useMemo(() => {
    if (!activeReport) return null;
    return {
      studentId,
      parentContext: parentAiContext,
      entities: [
        {
          type: "weekly_report" as const,
          id: activeReport.id,
          label: `${activeReport.weekStart} ~ ${activeReport.weekEnd}`,
          sublabel: activeReport.title,
        },
      ],
      summary: activeReport.summary,
    };
  }, [activeReport, parentAiContext, studentId]);

  useAgentContextBridge("parent-weekly-report", weeklyReportBridgeLayer);

  // Resolve previous-period comparison metrics (backend previousPeriod preferred; fallback to next-older report)
  const previousMetrics: ParentWeeklyReportPreviousMetrics | null = useMemo(() => {
    if (!activeReport) return null;
    if (activeReport.metricsSnapshot.previousPeriod) {
      return activeReport.metricsSnapshot.previousPeriod;
    }
    const idx = reports.findIndex((r) => r.id === activeReport.id);
    if (idx >= 0 && idx + 1 < reports.length) {
      const older = reports[idx + 1];
      return {
        weekStart: older.weekStart,
        weekEnd: older.weekEnd,
        attendanceRate: older.metricsSnapshot.attendanceRate,
        attendanceRecordsCount: older.metricsSnapshot.attendanceRecordsCount ?? 1,
        averageScore: older.metricsSnapshot.averageScore,
        completedAssignments: older.metricsSnapshot.completedAssignments,
        totalAssignments: older.metricsSnapshot.totalAssignments,
        masteredMistakes: older.metricsSnapshot.masteredMistakes,
        totalMistakes: older.metricsSnapshot.totalMistakes,
      };
    }
    return null;
  }, [activeReport, reports]);

  async function handleCopySummary() {
    if (!activeReport) return;
    const m = activeReport.metricsSnapshot;
    const lines = [
      `${activeReport.title}`,
      `${t.parent.weeklyReportPeriodLabel}: ${activeReport.weekStart} ~ ${activeReport.weekEnd}`,
      "",
      `${t.parent.statAttendanceRate}: ${m.attendanceRecordsCount === 0 ? t.parent.weeklyNoAttendanceInPeriod : `${m.attendanceRate}%`} | ${t.parent.statAvgScore}: ${m.averageScore !== null ? m.averageScore : "—"} | ${t.parent.statCompletedTasks}: ${m.completedAssignments}/${m.totalAssignments} | ${t.parent.statMistakeMastery}: ${m.masteredMistakes}/${m.totalMistakes}`,
      "",
      `【${t.parent.weeklyReportSummaryTitle}】`,
      activeReport.summary,
      "",
      `【${t.parent.weeklyReportHighlightsTitle}】`,
      ...activeReport.highlights.map((h) => `- ${h}`),
      "",
      `【${t.parent.weeklyReportWeakPointsTitle}】`,
      ...activeReport.weakPoints.map((w) => `- ${w}`),
      "",
      `【${t.parent.weeklyReportTipsTitle}】`,
      ...activeReport.parentTips.map((tip) => `- ${tip}`),
    ];
    const ok = await copyTextWithFallback(lines.join("\n"));
    if (ok) {
      setCopied(true);
      setCopyFailed(false);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setCopyFailed(true);
      setTimeout(() => setCopyFailed(false), 2500);
    }
  }

  function handlePrintReport() {
    if (typeof window !== "undefined") {
      window.print();
    }
  }

  const thisWeekRange = useMemo(() => getThisWeekRange(), []);
  const lastWeekRange = useMemo(() => getLastWeekRange(), []);
  const activePreset = getWeeklyPresetMatch(weekStart, weekEnd, thisWeekRange, lastWeekRange);

  if (!studentId) {
    return <ParentUnlinkedGuard onChildLinked={onChildLinked} />;
  }

  const m = activeReport?.metricsSnapshot;
  const hasAttendanceInPeriod = m ? m.attendanceRecordsCount !== 0 : false;
  const completionPct =
    m && m.totalAssignments > 0
      ? Math.round((m.completedAssignments / m.totalAssignments) * 100)
      : 0;
  const prevCompletionPct =
    previousMetrics && previousMetrics.totalAssignments > 0
      ? Math.round((previousMetrics.completedAssignments / previousMetrics.totalAssignments) * 100)
      : null;
  const mistakePct =
    m && m.totalMistakes > 0 ? Math.round((m.masteredMistakes / m.totalMistakes) * 100) : 0;

  const attendanceDelta =
    m &&
    hasAttendanceInPeriod &&
    previousMetrics &&
    previousMetrics.attendanceRecordsCount > 0 &&
    previousMetrics.attendanceRate !== null
      ? m.attendanceRate - previousMetrics.attendanceRate
      : null;

  const scoreDelta =
    m &&
    m.averageScore !== null &&
    previousMetrics &&
    previousMetrics.averageScore !== null
      ? Math.round((m.averageScore - previousMetrics.averageScore) * 10) / 10
      : null;

  const completionDelta =
    m && m.totalAssignments > 0 && prevCompletionPct !== null
      ? completionPct - prevCompletionPct
      : null;

  return (
    <div className="space-y-6">
      {/* Top Action & Period Bar */}
      <section className="parent-editorial-card print-hidden rounded-2xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-[var(--role-primary)]" />
              <h2 className="text-base font-bold text-[var(--ink-primary)]">{t.parent.weeklyReportTitle}</h2>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">{t.parent.weeklyReportSubtitle}</p>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            {/* Quick Period Presets */}
            <div className="flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-1">
              <button
                type="button"
                aria-pressed={activePreset === "thisWeek"}
                onClick={() => {
                  const range = getThisWeekRange();
                  setWeekStart(range.start);
                  setWeekEnd(range.end);
                }}
                className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  activePreset === "thisWeek"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-card)]"
                }`}
              >
                {t.parent.weeklyPresetThisWeek}
              </button>
              <button
                type="button"
                aria-pressed={activePreset === "lastWeek"}
                onClick={() => {
                  const range = getLastWeekRange();
                  setWeekStart(range.start);
                  setWeekEnd(range.end);
                }}
                className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  activePreset === "lastWeek"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-card)]"
                }`}
              >
                {t.parent.weeklyPresetLastWeek}
              </button>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                {t.parent.weeklyReportWeekStartLabel}
              </label>
              <input
                type="date"
                value={weekStart}
                max={weekEnd || undefined}
                onChange={(e) => setWeekStart(e.target.value)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                {t.parent.weeklyReportWeekEndLabel}
              </label>
              <input
                type="date"
                value={weekEnd}
                min={weekStart || undefined}
                onChange={(e) => setWeekEnd(e.target.value)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <button
              type="button"
              disabled={generating || isDateRangeInvalid}
              onClick={() => void handleGenerateReport()}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {generating ? t.parent.weeklyReportGeneratingBtn : t.parent.weeklyReportGenerateBtn}
              </span>
            </button>
          </div>
        </div>

        {isDateRangeInvalid && (
          <p className="mt-3 text-xs font-medium text-rose-600">{t.parent.weeklyInvalidDateRange}</p>
        )}
        {notice && (
          <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            {notice}
          </p>
        )}
        {error && <p className="mt-3 text-xs font-medium text-rose-600">{error}</p>}
      </section>

      {/* Main Report Grid */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Past Reports List */}
        <aside className="parent-editorial-card print-hidden rounded-2xl p-4 xl:col-span-4">
          <div className="mb-3 flex items-center gap-2">
            <FileText className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">{t.parent.weeklyReportHistoryTitle}</h3>
          </div>

          {loading ? (
            <CardListSkeleton count={3} />
          ) : reports.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-4 text-center text-xs text-[var(--ink-secondary)]">
              {t.parent.weeklyReportEmpty}
            </p>
          ) : (
            <div className="space-y-2">
              {reports.map((rep) => {
                const active = activeReport?.id === rep.id;
                return (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => setSelectedReportId(rep.id)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-1 ring-[var(--role-border)]"
                        : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <p className="line-clamp-1 text-xs font-semibold text-[var(--ink-primary)]">{rep.title}</p>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
                        <Calendar className="h-3 w-3 shrink-0" />
                        {formatIsoDateOnly(rep.weekStart)} ~ {formatIsoDateOnly(rep.weekEnd)}
                      </span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">
                        {formatIsoDateOnly(rep.createdAt)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Active Report Detail (Magazine Editorial Print Surface) */}
        <div className="xl:col-span-8">
          {!activeReport || !m ? (
            <section className="parent-editorial-card rounded-2xl p-8 text-center text-sm text-[var(--ink-secondary)]">
              {t.parent.weeklyReportEmpty}
            </section>
          ) : (
            <section className="parent-editorial-card print-report-surface space-y-6 rounded-2xl p-6 sm:p-7">
              {/* Magazine Header & Copy/Print Actions */}
              <div className="border-b border-[var(--surface-border)] pb-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-[var(--parent-soft-pill-ink)] uppercase">
                      {t.parent.weeklyPromoTag}
                    </span>
                    <h3 className="mt-2 text-xl font-bold tracking-tight text-[var(--ink-primary)]">
                      {activeReport.title}
                    </h3>
                    <p className="mt-1 text-xs text-[var(--ink-secondary)] tabular-nums">
                      {t.parent.weeklyReportPeriodLabel}:{" "}
                      <span className="whitespace-nowrap">
                        {formatIsoDateOnly(activeReport.weekStart)} ~{" "}
                        {formatIsoDateOnly(activeReport.weekEnd)}
                      </span>{" "}
                      ·{" "}
                      <span className="whitespace-nowrap">
                        {formatIsoDateOnly(activeReport.createdAt)}
                      </span>
                    </p>
                  </div>

                  {/* Copy Summary & Print / Export PDF */}
                  <div className="print-hidden flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopySummary()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)]"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                      )}
                      <span>
                        {copied
                          ? t.parent.weeklyCopiedBtn
                          : copyFailed
                            ? t.parent.weeklyCopyFailed
                            : t.parent.weeklyCopyBtn}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handlePrintReport}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--parent-accent-bg)] bg-[var(--parent-accent-bg)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--parent-accent-hover)]"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      <span>{t.parent.weeklyPrintBtn}</span>
                    </button>
                  </div>
                </div>

                {/* Snapshot Metrics Strip with Week-over-Week Deltas & Mini Bars */}
                <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <MetricBadge
                    label={t.parent.statAttendanceRate}
                    value={
                      hasAttendanceInPeriod
                        ? `${m.attendanceRate}%`
                        : t.parent.weeklyNoAttendanceInPeriod
                    }
                    progressPct={hasAttendanceInPeriod ? m.attendanceRate : 0}
                    delta={attendanceDelta}
                    deltaUnit="%"
                    deltaLabel={t.parent.weeklyDeltaVsPrev}
                    flatLabel={t.parent.weeklyDeltaFlat}
                  />
                  <MetricBadge
                    label={t.parent.statAvgScore}
                    value={m.averageScore !== null ? String(m.averageScore) : "—"}
                    progressPct={m.averageScore !== null ? Math.min(100, m.averageScore) : 0}
                    delta={scoreDelta}
                    deltaUnit=""
                    deltaLabel={t.parent.weeklyDeltaVsPrev}
                    flatLabel={t.parent.weeklyDeltaFlat}
                  />
                  <MetricBadge
                    label={t.parent.statCompletedTasks}
                    value={`${m.completedAssignments}/${m.totalAssignments}`}
                    progressPct={completionPct}
                    delta={completionDelta}
                    deltaUnit="%"
                    deltaLabel={t.parent.weeklyDeltaVsPrev}
                    flatLabel={t.parent.weeklyDeltaFlat}
                  />
                  <MetricBadge
                    label={t.parent.statMistakeMastery}
                    value={`${m.masteredMistakes}/${m.totalMistakes}`}
                    progressPct={mistakePct}
                    delta={null}
                    deltaUnit=""
                    deltaLabel={t.parent.weeklyDeltaVsPrev}
                    flatLabel={t.parent.weeklyDeltaFlat}
                    subtext={
                      typeof m.cumulativeTotalMistakes === "number"
                        ? `${t.parent.weeklyCumulativeBaseline}: ${m.cumulativeMasteredMistakes ?? 0}/${m.cumulativeTotalMistakes}`
                        : undefined
                    }
                  />
                </div>
              </div>

              {/* Editorial Summary Pullquote */}
              <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--role-soft)] p-4 sm:p-5">
                <h4 className="text-xs font-bold tracking-wider text-[var(--parent-soft-pill-ink)] uppercase">
                  {t.parent.weeklyReportSummaryTitle}
                </h4>
                <p className="mt-2 text-sm leading-7 text-[var(--ink-primary)]">{activeReport.summary}</p>
              </div>

              {/* 4 Structured Insight Cards (Zero Indigo Bleed) */}
              <div className="grid gap-4 md:grid-cols-2">
                <InsightListCard
                  title={t.parent.weeklyReportHighlightsTitle}
                  icon={<TrendingUp className="h-4 w-4 text-emerald-700" />}
                  items={activeReport.highlights}
                  accent="border-emerald-200/70 bg-emerald-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyGrowthOpportunitiesTitle}
                  subtitle={t.parent.weeklyGrowthOpportunitiesHint}
                  icon={<Compass className="h-4 w-4 text-amber-700" />}
                  items={activeReport.weakPoints}
                  accent="border-amber-200/80 bg-amber-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyReportHabitsTitle}
                  icon={<HeartHandshake className="h-4 w-4 text-teal-700" />}
                  items={activeReport.studyHabits}
                  accent="border-teal-200/70 bg-teal-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyReportTipsTitle}
                  icon={<Lightbulb className="h-4 w-4 text-[var(--role-primary)]" />}
                  items={activeReport.parentTips}
                  accent="border-amber-200/80 bg-amber-50/45"
                />
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Warm AI Family Education Advisor Quick-Launch Card */}
      <div className="print-hidden">
        <AgentQuickLaunchCard
          role="parent"
          title={t.parent.aiAdvisorTitle}
          subtitle={t.parent.aiAdvisorSubtitle}
          quickPrompts={[
            ...(initialPrompt ? [initialPrompt] : []),
            t.ai.quickPromptParent1,
            t.ai.quickPromptParent2,
          ]}
          transientEntity={
            activeReport
              ? {
                  type: "weekly_report",
                  id: activeReport.id,
                  label: `${activeReport.weekStart} ~ ${activeReport.weekEnd}`,
                  sublabel: activeReport.title,
                }
              : undefined
          }
          testId="parent-weekly-report-agent-quick-launch"
        />
      </div>
    </div>
  );
}

function MetricBadge({
  label,
  value,
  progressPct,
  delta,
  deltaUnit,
  deltaLabel,
  flatLabel,
  subtext,
}: {
  label: string;
  value: string;
  progressPct: number;
  delta: number | null;
  deltaUnit: string;
  deltaLabel: string;
  flatLabel: string;
  subtext?: string;
}) {
  const deltaText =
    delta === null
      ? null
      : delta === 0
        ? `${deltaLabel} ${flatLabel}`
        : `${deltaLabel} ${delta > 0 ? "+" : ""}${delta}${deltaUnit}`;
  const deltaTone =
    delta === null
      ? ""
      : delta > 0
        ? "text-emerald-700"
        : delta < 0
          ? "text-rose-700"
          : "text-[var(--ink-secondary)]";

  return (
    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2.5">
      <p className="text-[11px] font-medium text-[var(--ink-secondary)]">{label}</p>
      <p className="mt-0.5 text-base font-bold text-[var(--ink-primary)] tabular-nums">{value}</p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-border)]">
        <div
          className="h-full rounded-full bg-[var(--role-primary)] transition-all"
          style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
        />
      </div>
      {deltaText && (
        <p className={`mt-1 text-[10px] font-semibold tabular-nums ${deltaTone}`}>{deltaText}</p>
      )}
      {subtext && <p className="mt-1 text-[10px] text-[var(--ink-secondary)] tabular-nums">{subtext}</p>}
    </div>
  );
}

function InsightListCard({
  title,
  subtitle,
  icon,
  items,
  accent,
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  items: string[];
  accent: string;
}) {
  return (
    <div className={`rounded-xl border p-4 ${accent}`}>
      <div className="mb-2 flex items-center gap-2">
        {icon}
        <h4 className="text-xs font-bold text-[var(--ink-primary)]">{title}</h4>
      </div>
      {subtitle && (
        <p className="mb-2.5 text-[11px] leading-relaxed text-[var(--ink-secondary)]">{subtitle}</p>
      )}
      <ul className="space-y-1.5 text-xs leading-relaxed text-[var(--ink-primary)]">
        {items.map((item, idx) => (
          <li key={idx} className="flex items-start gap-2">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-muted)]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
