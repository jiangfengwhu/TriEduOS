import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  FileText,
  HeartHandshake,
  Lightbulb,
  Loader2,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientAISettings, ParentWeeklyReportItem } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { generateParentWeeklyReportApi, listParentWeeklyReports } from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { AIChatPanel } from "../AIChatPanel";

interface ParentWeeklyReportPanelProps {
  studentId?: string;
  aiSettings: ClientAISettings;
}

function getDefaultDates(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { start, end };
}

export function ParentWeeklyReportPanel({ studentId, aiSettings }: ParentWeeklyReportPanelProps) {
  const { locale, t } = useI18n();
  const defaults = getDefaultDates();

  const [reports, setReports] = useState<ParentWeeklyReportItem[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [weekStart, setWeekStart] = useState(defaults.start);
  const [weekEnd, setWeekEnd] = useState(defaults.end);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeStudentIdRef = useRef<string | undefined>(studentId);
  activeStudentIdRef.current = studentId;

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
    if (!studentId) return;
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

  if (!studentId) {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 text-sm text-amber-900">
        {t.parent.noLinkedChildren}
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Action & Period Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.parent.weeklyReportTitle}
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">{t.parent.weeklyReportSubtitle}</p>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-500">
                {t.parent.weeklyReportWeekStartLabel}
              </label>
              <input
                type="date"
                value={weekStart}
                onChange={(e) => setWeekStart(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-500">
                {t.parent.weeklyReportWeekEndLabel}
              </label>
              <input
                type="date"
                value={weekEnd}
                onChange={(e) => setWeekEnd(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
              />
            </div>
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerateReport()}
              className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-amber-700 disabled:opacity-50"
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
        <aside className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs xl:col-span-4">
          <div className="mb-3 flex items-center gap-2">
            <FileText className="h-4 w-4 text-amber-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              {t.parent.weeklyReportHistoryTitle}
            </h3>
          </div>

          {loading ? (
            <p className="py-6 text-center text-xs text-slate-500">{t.common.loading}</p>
          ) : reports.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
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
                        ? "border-amber-400 bg-amber-50/70 ring-1 ring-amber-400/30"
                        : "border-slate-100 bg-slate-50/70 hover:bg-slate-100"
                    }`}
                  >
                    <p className="line-clamp-1 text-xs font-semibold text-slate-900">{rep.title}</p>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        {rep.weekStart} ~ {rep.weekEnd}
                      </span>
                      <span>{formatLocalDate(rep.createdAt, locale)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Active Report Detail */}
        <div className="xl:col-span-8">
          {!activeReport ? (
            <section className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-2xs">
              {t.parent.weeklyReportEmpty}
            </section>
          ) : (
            <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
              {/* Header & Metadata */}
              <div className="border-b border-slate-100 pb-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">{activeReport.title}</h3>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      {t.parent.weeklyReportPeriodLabel}: {activeReport.weekStart} ~{" "}
                      {activeReport.weekEnd} · {formatLocalDate(activeReport.createdAt, locale)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {import.meta.env.DEV && activeReport.aiProvider && (
                      <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 font-mono font-medium text-indigo-700">
                        {activeReport.aiProvider}
                      </span>
                    )}
                    {import.meta.env.DEV && activeReport.usedFallback && (
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-medium text-amber-800">
                        {t.parent.weeklyReportFallbackBadge}
                      </span>
                    )}
                  </div>
                </div>

                {/* Snapshot Metrics Strip */}
                <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <MetricBadge
                    label={t.parent.statAttendanceRate}
                    value={`${activeReport.metricsSnapshot.attendanceRate}%`}
                  />
                  <MetricBadge
                    label={t.parent.statAvgScore}
                    value={
                      activeReport.metricsSnapshot.averageScore !== null
                        ? String(activeReport.metricsSnapshot.averageScore)
                        : "—"
                    }
                  />
                  <MetricBadge
                    label={t.parent.statCompletedTasks}
                    value={`${activeReport.metricsSnapshot.completedAssignments}/${activeReport.metricsSnapshot.totalAssignments}`}
                  />
                  <MetricBadge
                    label={t.parent.statMistakeMastery}
                    value={`${activeReport.metricsSnapshot.masteredMistakes}/${activeReport.metricsSnapshot.totalMistakes}`}
                  />
                </div>
              </div>

              {/* Plain-Language Summary */}
              <div className="rounded-xl bg-amber-50/60 p-4">
                <h4 className="text-xs font-bold uppercase tracking-wide text-amber-800">
                  {t.parent.weeklyReportSummaryTitle}
                </h4>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-800">
                  {activeReport.summary}
                </p>
              </div>

              {/* 4 Structured Insight Cards */}
              <div className="grid gap-4 md:grid-cols-2">
                <InsightListCard
                  title={t.parent.weeklyReportHighlightsTitle}
                  icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}
                  items={activeReport.highlights}
                  accent="border-emerald-100 bg-emerald-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyReportWeakPointsTitle}
                  icon={<AlertTriangle className="h-4 w-4 text-rose-600" />}
                  items={activeReport.weakPoints}
                  accent="border-rose-100 bg-rose-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyReportHabitsTitle}
                  icon={<HeartHandshake className="h-4 w-4 text-indigo-600" />}
                  items={activeReport.studyHabits}
                  accent="border-indigo-100 bg-indigo-50/40"
                />
                <InsightListCard
                  title={t.parent.weeklyReportTipsTitle}
                  icon={<Lightbulb className="h-4 w-4 text-amber-600" />}
                  items={activeReport.parentTips}
                  accent="border-amber-100 bg-amber-50/40"
                />
              </div>
            </section>
          )}
        </div>
      </div>

      {/* AI Family Education Advisor Chat */}
      <AIChatPanel
        key={studentId}
        workspaceRole="parent"
        aiSettings={aiSettings}
        title={t.parent.aiAdvisorTitle}
        subtitle={t.parent.aiAdvisorSubtitle}
      />
    </div>
  );
}

function MetricBadge({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">{value}</p>
    </div>
  );
}

function InsightListCard({
  title,
  icon,
  items,
  accent,
}: {
  title: string;
  icon: React.ReactNode;
  items: string[];
  accent: string;
}) {
  return (
    <div className={`rounded-xl border p-4 ${accent}`}>
      <div className="mb-2 flex items-center gap-2">
        {icon}
        <h4 className="text-xs font-bold text-slate-900">{title}</h4>
      </div>
      <ul className="space-y-1.5 text-xs leading-relaxed text-slate-700">
        {items.map((item, idx) => (
          <li key={idx} className="flex items-start gap-2">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
