import type { EChartsCoreOption } from "echarts/core";
import {
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  FileText,
  HeartHandshake,
  Lightbulb,
  Loader2,
  MessageCircleHeart,
  Printer,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ClientAISettings,
  Locale,
  ParentAIChatContext,
  ParentWeeklyActionItem,
  ParentWeeklyReportItem,
  ParentWeeklyReportMetrics,
  ParentWeeklyReportPreviousMetrics,
} from "../../../shared/types";
import { useOptionalGlobalAgentActions } from "../../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { AIFallbackBanner } from "../AIFallbackBanner";
import {
  generateParentWeeklyReportApi,
  listParentWeeklyReports,
  type ParentWeeklyReportWithChecklist,
  updateParentWeeklyReportChecklist,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { formatIsoDateOnly, getWeeklyPresetMatch } from "../../lib/ui-semantics";
import { isAbortError } from "../../lib/useAsyncResource";
import { useTheme } from "../../theme/context";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { EChartsBox } from "../charts/EChartsBox";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import { ParentUnlinkedGuard } from "./ParentUnlinkedGuard";

interface ParentWeeklyReportPanelProps {
  studentId?: string;
  aiSettings: ClientAISettings;
  onChildLinked?: (studentId: string) => Promise<void>;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
}

export type TrendFocusMetric =
  | "all"
  | "attendanceRate"
  | "averageScore"
  | "completionRate"
  | "mistakeMasteryRate";

export interface WeeklyTrendPoint {
  reportId: string;
  weekStart: string;
  weekEnd: string;
  label: string;
  attendanceRate: number | null;
  averageScore: number | null;
  completionRate: number | null;
  mistakeMasteryRate: number | null;
}

const CHECKLIST_STORAGE_PREFIX = "trieduos:parent-weekly-checklist:v1";

export function getChecklistStorageKey(studentId: string, reportId: string): string {
  return `${CHECKLIST_STORAGE_PREFIX}:${studentId}:${reportId}`;
}

export function loadChecklistState(
  storage: Pick<Storage, "getItem"> | null | undefined,
  studentId: string,
  reportId: string,
): string[] {
  if (!storage || !studentId || !reportId) return [];
  try {
    const raw = storage.getItem(getChecklistStorageKey(studentId, reportId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

const MAX_CHECKLIST_ITEMS = 50;
const MAX_CHECKLIST_ACTION_ID_LEN = 64;

export function normalizeChecklistActionIds(ids: readonly unknown[] | null | undefined): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of ids) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_CHECKLIST_ACTION_ID_LEN) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_CHECKLIST_ITEMS) break;
  }
  return out;
}

export function resolveInitialChecklistState(
  cloudState: readonly string[] | null | undefined,
  localState: readonly string[] | null | undefined,
): { initialChecked: string[]; shouldMigrateToCloud: boolean } {
  const normalizedCloud = normalizeChecklistActionIds(cloudState);
  if (normalizedCloud.length > 0) {
    return { initialChecked: normalizedCloud, shouldMigrateToCloud: false };
  }
  const normalizedLocal = normalizeChecklistActionIds(localState);
  if (normalizedLocal.length > 0) {
    return { initialChecked: normalizedLocal, shouldMigrateToCloud: true };
  }
  return { initialChecked: [], shouldMigrateToCloud: false };
}

export function saveChecklistState(
  storage: Pick<Storage, "setItem"> | null | undefined,
  studentId: string,
  reportId: string,
  checkedIds: string[],
): void {
  if (!storage || !studentId || !reportId) return;
  try {
    storage.setItem(getChecklistStorageKey(studentId, reportId), JSON.stringify(checkedIds));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function computeMistakeMasteryDelta(
  current: Pick<ParentWeeklyReportMetrics, "masteredMistakes" | "totalMistakes"> | null | undefined,
  previous:
    | Pick<ParentWeeklyReportPreviousMetrics, "masteredMistakes" | "totalMistakes">
    | null
    | undefined,
): number | null {
  if (!current || !previous) return null;
  if (current.totalMistakes <= 0 || previous.totalMistakes <= 0) return null;
  const curPct = Math.round((current.masteredMistakes / current.totalMistakes) * 100);
  const prevPct = Math.round((previous.masteredMistakes / previous.totalMistakes) * 100);
  return curPct - prevPct;
}

export function upsertWeeklyReportInList<T extends ParentWeeklyReportItem>(
  reports: T[],
  nextReport: T,
): { reports: T[]; replaced: boolean } {
  let replaced = false;
  const remaining = reports.filter((item) => {
    const sameId = item.id === nextReport.id;
    const samePeriod =
      item.studentUserId === nextReport.studentUserId &&
      item.weekStart === nextReport.weekStart &&
      item.weekEnd === nextReport.weekEnd;
    if (sameId || samePeriod) {
      replaced = true;
      return false;
    }
    return true;
  });
  return {
    reports: [nextReport, ...remaining],
    replaced,
  };
}

function formatShortPeriodLabel(weekStart: string, weekEnd: string): string {
  const s = formatIsoDateOnly(weekStart);
  const e = formatIsoDateOnly(weekEnd);
  const sShort = s.length >= 10 ? s.slice(5) : s;
  const eShort = e.length >= 10 ? e.slice(5) : e;
  return `${sShort}~${eShort}`;
}

export function buildWeeklyTrendSeries(
  reports: ParentWeeklyReportItem[],
  maxWeeks = 8,
): WeeklyTrendPoint[] {
  if (reports.length === 0) return [];
  const byPeriod = new Map<string, ParentWeeklyReportItem>();
  for (const rep of reports) {
    const key = `${rep.weekStart}__${rep.weekEnd}`;
    const existing = byPeriod.get(key);
    if (!existing || rep.createdAt > existing.createdAt) {
      byPeriod.set(key, rep);
    }
  }
  const sorted = Array.from(byPeriod.values()).sort((a, b) => {
    if (a.weekStart !== b.weekStart) return a.weekStart.localeCompare(b.weekStart);
    if (a.weekEnd !== b.weekEnd) return a.weekEnd.localeCompare(b.weekEnd);
    return a.createdAt.localeCompare(b.createdAt);
  });
  const sliced = sorted.length > maxWeeks ? sorted.slice(sorted.length - maxWeeks) : sorted;
  return sliced.map((rep) => {
    const m = rep.metricsSnapshot;
    const attendanceRate =
      m.attendanceRecordsCount === 0
        ? null
        : Math.round(Math.min(100, Math.max(0, m.attendanceRate)));
    const averageScore =
      m.averageScore !== null && Number.isFinite(m.averageScore)
        ? Math.round(Math.min(100, Math.max(0, m.averageScore)) * 10) / 10
        : null;
    const completionRate =
      m.totalAssignments > 0
        ? Math.round((m.completedAssignments / m.totalAssignments) * 100)
        : null;
    const mistakeMasteryRate =
      m.totalMistakes > 0 ? Math.round((m.masteredMistakes / m.totalMistakes) * 100) : null;
    return {
      reportId: rep.id,
      weekStart: rep.weekStart,
      weekEnd: rep.weekEnd,
      label: formatShortPeriodLabel(rep.weekStart, rep.weekEnd),
      attendanceRate,
      averageScore,
      completionRate,
      mistakeMasteryRate,
    };
  });
}

function extractDurationMinutes(text: string): number {
  const match = text.match(/(\d{1,2})\s*(?:分钟|min(?:ute)?s?)/i);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 3 && parsed <= 60) {
      return parsed;
    }
  }
  return 10;
}

function buildFallbackOpeningScript(idx: number, locale: Locale): string {
  if (locale === "en") {
    const scripts = [
      "\"Could you walk me through how you solved this? I'd love to learn your way of thinking.\"",
      "\"I'm proud of how steadily you worked this week — which part felt best to finish?\"",
      "\"Let's spend 10 calm minutes together picking one small step for tomorrow.\"",
    ];
    return scripts[idx % scripts.length];
  }
  const scripts = [
    "“这道题挺有意思，你能当一回小老师，一步一步讲给我听你是怎么想的吗？”",
    "“这周看你一直在稳稳坚持，特别棒！你自己觉得哪一块最有成就感？”",
    "“我们今晚花 10 分钟轻松看一个小目标就好，你来决定先从哪一步开始。”",
  ];
  return scripts[idx % scripts.length];
}

export function normalizeParentActionItems(
  report: Pick<ParentWeeklyReportItem, "parentTips" | "metricsSnapshot">,
  locale: Locale,
): ParentWeeklyActionItem[] {
  const structured = report.metricsSnapshot.parentActionItems;
  if (Array.isArray(structured) && structured.length > 0) {
    return structured
      .filter((item) => item && typeof item.title === "string" && item.title.trim().length > 0)
      .map((item, idx) => ({
        id: item.id && item.id.trim() ? item.id.trim() : `act-${idx + 1}`,
        title: item.title.trim(),
        durationMinutes:
          typeof item.durationMinutes === "number" &&
          item.durationMinutes >= 3 &&
          item.durationMinutes <= 60
            ? Math.round(item.durationMinutes)
            : extractDurationMinutes(item.title),
        openingScript:
          typeof item.openingScript === "string" && item.openingScript.trim().length > 0
            ? item.openingScript.trim()
            : buildFallbackOpeningScript(idx, locale),
        subject: item.subject?.trim() || undefined,
      }));
  }

  return (report.parentTips ?? [])
    .filter((tip) => typeof tip === "string" && tip.trim().length > 0)
    .map((tip, idx) => ({
      id: `tip-${idx + 1}`,
      title: tip.trim(),
      durationMinutes: extractDurationMinutes(tip),
      openingScript: buildFallbackOpeningScript(idx, locale),
    }));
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

export async function copyTextToClipboard(
  text: string,
  clipboard?: Pick<Clipboard, "writeText"> | null,
): Promise<boolean> {
  const target =
    clipboard !== undefined
      ? clipboard
      : typeof navigator !== "undefined"
        ? navigator.clipboard
        : null;
  if (!target?.writeText) {
    return false;
  }
  try {
    await target.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ParentWeeklyReportPanel({
  studentId,
  aiSettings,
  onChildLinked,
  initialPrompt,
  onConsumeInitialPrompt,
}: ParentWeeklyReportPanelProps) {
  const { locale, t } = useI18n();
  const { theme } = useTheme();
  const agent = useOptionalGlobalAgentActions();
  const defaults = useMemo(() => getThisWeekRange(), []);
  const isEn = locale === "en";

  const [reports, setReports] = useState<ParentWeeklyReportWithChecklist[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [weekStart, setWeekStart] = useState(defaults.start);
  const [weekEnd, setWeekEnd] = useState(defaults.end);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [trendFocus, setTrendFocus] = useState<TrendFocusMetric>("all");
  const [checkedActionIds, setCheckedActionIds] = useState<string[]>([]);
  const [syncingChecklist, setSyncingChecklist] = useState(false);
  const [checklistSyncError, setChecklistSyncError] = useState<{
    message: string;
    failedActionId: string;
  } | null>(null);
  const [sessionInitialPrompt, setSessionInitialPrompt] = useState<string | null>(null);
  const [showGeneratorControls, setShowGeneratorControls] = useState(false);
  const [showHistoryList, setShowHistoryList] = useState(false);

  const activeStudentIdRef = useRef<string | undefined>(studentId);
  activeStudentIdRef.current = studentId;
  const checkedActionIdsRef = useRef<string[]>(checkedActionIds);
  checkedActionIdsRef.current = checkedActionIds;
  const migratedReportKeysRef = useRef<Set<string>>(new Set());
  const checklistRequestSeqRef = useRef(0);
  const consumeInitialPromptRef = useRef(onConsumeInitialPrompt);
  consumeInitialPromptRef.current = onConsumeInitialPrompt;

  // Consume external initialPrompt once so it does not linger across tab switches
  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      setSessionInitialPrompt(initialPrompt);
      consumeInitialPromptRef.current?.();
    }
  }, [initialPrompt]);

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
      let wasReplaced = false;
      setReports((prev) => {
        const next = upsertWeeklyReportInList(prev, res.report);
        wasReplaced = next.replaced;
        return next.reports;
      });
      setSelectedReportId(res.report.id);
      setNotice(
        wasReplaced
          ? isEn
            ? "Updated the existing weekly report for this period."
            : "已原地更新该周期的学情周报。"
          : t.parent.weeklyReportGeneratedSuccess,
      );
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
  const activeReportId = activeReport?.id ?? null;
  const activeReportCloudChecklist = activeReport?.checklistState;

  // Load persisted checklist state whenever studentId or activeReport changes.
  // Prefer cloud state; if cloud is empty and legacy localStorage has entries, silently migrate once.
  useEffect(() => {
    setChecklistSyncError(null);
    if (!studentId || !activeReportId) {
      setCheckedActionIds([]);
      return;
    }
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    const localState = loadChecklistState(storage, studentId, activeReportId);
    const { initialChecked, shouldMigrateToCloud } = resolveInitialChecklistState(
      activeReportCloudChecklist,
      localState,
    );
    setCheckedActionIds(initialChecked);
    checkedActionIdsRef.current = initialChecked;

    if (!shouldMigrateToCloud && initialChecked.length > 0) {
      saveChecklistState(storage, studentId, activeReportId, initialChecked);
    }

    const migrationKey = `${studentId}:${activeReportId}`;
    if (shouldMigrateToCloud && !migratedReportKeysRef.current.has(migrationKey)) {
      migratedReportKeysRef.current.add(migrationKey);
      let cancelled = false;
      void updateParentWeeklyReportChecklist(studentId, activeReportId, initialChecked)
        .then((res) => {
          if (cancelled || activeStudentIdRef.current !== studentId) return;
          const synced = normalizeChecklistActionIds(res.checklistState);
          saveChecklistState(storage, studentId, activeReportId, synced);
          setReports((prev) =>
            prev.map((item) =>
              item.id === activeReportId ? { ...item, checklistState: synced } : item,
            ),
          );
        })
        .catch(() => {
          // Silent best-effort migration; keep local fallback until next manual toggle
        });
      return () => {
        cancelled = true;
      };
    }
  }, [studentId, activeReportId, activeReportCloudChecklist]);

  const handleToggleAction = useCallback(
    (actionId: string) => {
      if (!studentId || !activeReportId) return;
      const targetStudentId = studentId;
      const targetReportId = activeReportId;
      const storage = typeof window !== "undefined" ? window.localStorage : null;
      const prev = checkedActionIdsRef.current;
      const exists = prev.includes(actionId);
      const next = normalizeChecklistActionIds(
        exists ? prev.filter((id) => id !== actionId) : [...prev, actionId],
      );

      // Optimistic UI & local cache update
      const requestSeq = ++checklistRequestSeqRef.current;
      checkedActionIdsRef.current = next;
      setCheckedActionIds(next);
      setChecklistSyncError(null);
      setSyncingChecklist(true);
      saveChecklistState(storage, targetStudentId, targetReportId, next);
      setReports((prevReports) =>
        prevReports.map((item) =>
          item.id === targetReportId ? { ...item, checklistState: next } : item,
        ),
      );

      void updateParentWeeklyReportChecklist(targetStudentId, targetReportId, next)
        .then((res) => {
          if (
            checklistRequestSeqRef.current !== requestSeq ||
            activeStudentIdRef.current !== targetStudentId
          ) {
            return;
          }
          const synced = normalizeChecklistActionIds(res.checklistState);
          checkedActionIdsRef.current = synced;
          setCheckedActionIds(synced);
          saveChecklistState(storage, targetStudentId, targetReportId, synced);
          setReports((prevReports) =>
            prevReports.map((item) =>
              item.id === targetReportId ? { ...item, checklistState: synced } : item,
            ),
          );
        })
        .catch(() => {
          if (
            checklistRequestSeqRef.current !== requestSeq ||
            activeStudentIdRef.current !== targetStudentId
          ) {
            return;
          }
          // Roll back optimistic state on sync failure and invite gentle retry
          checkedActionIdsRef.current = prev;
          setCheckedActionIds(prev);
          saveChecklistState(storage, targetStudentId, targetReportId, prev);
          setReports((prevReports) =>
            prevReports.map((item) =>
              item.id === targetReportId ? { ...item, checklistState: prev } : item,
            ),
          );
          setChecklistSyncError({
            message: isEn
              ? "Could not sync this check-in just now. Your previous state was restored — please try again."
              : "刚才的打卡同步未完成，已恢复原状态，请稍后重试。",
            failedActionId: actionId,
          });
        })
        .finally(() => {
          if (checklistRequestSeqRef.current === requestSeq) {
            setSyncingChecklist(false);
          }
        });
    },
    [studentId, activeReportId, isEn],
  );

  const actionItems = useMemo(() => {
    if (!activeReport) return [];
    return normalizeParentActionItems(activeReport, locale);
  }, [activeReport, locale]);

  const trendPoints = useMemo(() => buildWeeklyTrendSeries(reports, 8), [reports]);

  const trendChartOption: EChartsCoreOption = useMemo(() => {
    const labels = trendPoints.map((pt) => pt.label);
    const seriesDefs: Array<{
      key: Exclude<TrendFocusMetric, "all">;
      name: string;
      color: string;
      data: Array<number | null>;
    }> = [
      {
        key: "attendanceRate",
        name: t.parent.statAttendanceRate,
        color: "#059669",
        data: trendPoints.map((pt) => pt.attendanceRate),
      },
      {
        key: "averageScore",
        name: t.parent.statAvgScore,
        color: "#d97706",
        data: trendPoints.map((pt) => pt.averageScore),
      },
      {
        key: "completionRate",
        name: t.parent.statCompletedTasks,
        color: "#0d9488",
        data: trendPoints.map((pt) => pt.completionRate),
      },
      {
        key: "mistakeMasteryRate",
        name: t.parent.statMistakeMastery,
        color: "#c2410c",
        data: trendPoints.map((pt) => pt.mistakeMasteryRate),
      },
    ];

    const visibleSeries =
      trendFocus === "all" ? seriesDefs : seriesDefs.filter((s) => s.key === trendFocus);
    const isDark = theme === "dark";

    return {
      tooltip: {
        trigger: "axis",
        backgroundColor: isDark ? "rgba(20, 20, 24, 0.96)" : "rgba(255, 252, 247, 0.96)",
        borderColor: isDark ? "rgba(255, 255, 255, 0.12)" : "#e7ddd1",
        textStyle: { color: isDark ? "#f4f4f5" : "#292524", fontSize: 12 },
      },
      legend: {
        bottom: 0,
        textStyle: { color: isDark ? "#a1a1aa" : "#57534e", fontSize: 11 },
        itemWidth: 12,
        itemHeight: 8,
      },
      grid: {
        top: 18,
        left: 36,
        right: 16,
        bottom: 36,
        containLabel: false,
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: labels,
        axisLine: { lineStyle: { color: isDark ? "rgba(255, 255, 255, 0.14)" : "#d6d3d1" } },
        axisLabel: { color: isDark ? "#a1a1aa" : "#57534e", fontSize: 11 },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        splitNumber: 4,
        axisLabel: { color: isDark ? "#a1a1aa" : "#78716c", fontSize: 11, formatter: "{value}%" },
        splitLine: {
          lineStyle: {
            color: isDark ? "rgba(255, 255, 255, 0.08)" : "#ede7df",
            type: "dashed",
          },
        },
      },
      series: visibleSeries.map((s) => ({
        name: s.name,
        type: "line",
        smooth: 0.35,
        connectNulls: true,
        symbol: "circle",
        symbolSize: trendFocus === "all" ? 6 : 8,
        lineStyle: { width: trendFocus === "all" ? 2.2 : 3, color: s.color },
        itemStyle: { color: s.color },
        areaStyle:
          trendFocus !== "all"
            ? {
                color: s.color,
                opacity: 0.1,
              }
            : undefined,
        data: s.data,
      })),
    };
  }, [
    theme,
    trendPoints,
    trendFocus,
    t.parent.statAttendanceRate,
    t.parent.statAvgScore,
    t.parent.statCompletedTasks,
    t.parent.statMistakeMastery,
  ]);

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

  const reportTransientEntity = useMemo(() => {
    if (!activeReport) return undefined;
    return {
      type: "weekly_report" as const,
      id: activeReport.id,
      label: `${activeReport.weekStart} ~ ${activeReport.weekEnd}`,
      sublabel: activeReport.title,
    };
  }, [activeReport]);

  const weeklyReportBridgeLayer = useMemo(() => {
    if (!activeReport || !reportTransientEntity) return null;
    return {
      studentId,
      parentContext: parentAiContext,
      entities: [reportTransientEntity],
      summary: activeReport.summary,
    };
  }, [activeReport, parentAiContext, reportTransientEntity, studentId]);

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

  function handleExpandActionWithAI(action: ParentWeeklyActionItem) {
    if (!activeReport) return;
    const prompt = isEn
      ? `Based on this weekly report (${activeReport.weekStart} ~ ${activeReport.weekEnd}), please break down this family micro-action into gentle, concrete step-by-step guidance (~${action.durationMinutes} min): "${action.title}". Include what to say if my child feels stuck.`
      : `结合这份学情周报（${activeReport.weekStart} ~ ${activeReport.weekEnd}），请把这条家庭伴学微行动拆解成轻松、可落地的分步陪伴指南（约 ${action.durationMinutes} 分钟）：“${action.title}”。也请给我 1-2 句孩子卡壳时的温和安抚话术。`;
    agent?.triggerInlinePrompt({
      prompt,
      autoSend: true,
      transientEntity: reportTransientEntity,
      targetSlot: "parent-weekly-report-ai",
    });
  }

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
      ...actionItems.map((act) => `- ${act.title} (~${act.durationMinutes}${isEn ? "m" : "分钟"})`),
    ];
    const ok = await copyTextToClipboard(lines.join("\n"));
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

  const inlineAiBar = (
    <InlineContextualAgentBar
      role="parent"
      slotId="parent-weekly-report-ai"
      testId="parent-weekly-report-inline-ai"
      title={t.parent.aiAdvisorTitle}
      subtitle={t.parent.aiAdvisorSubtitle}
      placeholder={
        isEn
          ? "Ask AI to expand any weekly action step or suggest gentle wording..."
          : "点击上方「问 AI 展开步骤」或直接输入想细化的周报伴学问题…"
      }
      quickPrompts={[
        ...(sessionInitialPrompt ? [sessionInitialPrompt] : []),
        t.ai.quickPromptParent1,
        t.ai.quickPromptParent2,
      ]}
      transientEntity={reportTransientEntity}
      compact
    />
  );

  if (!studentId) {
    return (
      <div className="space-y-5">
        <ParentUnlinkedGuard onChildLinked={onChildLinked} />
        <div className="print-hidden">{inlineAiBar}</div>
      </div>
    );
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

  const mistakeDelta = computeMistakeMasteryDelta(m, previousMetrics);

  const subjectBreakdown = m?.subjectBreakdown ?? [];
  const completedActionsCount = actionItems.filter((a) => checkedActionIds.includes(a.id)).length;
  const allActionsCompleted =
    actionItems.length > 0 && completedActionsCount === actionItems.length;

  const trendTabs: Array<{ id: TrendFocusMetric; label: string }> = [
    { id: "all", label: isEn ? "All Metrics" : "全部指标" },
    { id: "attendanceRate", label: t.parent.statAttendanceRate },
    { id: "averageScore", label: t.parent.statAvgScore },
    { id: "completionRate", label: t.parent.statCompletedTasks },
    { id: "mistakeMasteryRate", label: t.parent.statMistakeMastery },
  ];

  return (
    <div className="space-y-5">
      {/* Compact Top Reading Bar with On-Demand History & Generator Toggles */}
      <section className="parent-editorial-card print-hidden rounded-2xl px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--role-primary)]" />
            <h2 className="text-sm font-bold text-[var(--ink-primary)] sm:text-base">
              {t.parent.weeklyReportTitle}
            </h2>
            {reports.length > 0 && (
              <span className="rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                {reports.length}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="weekly-report-history-toggle"
              aria-expanded={showHistoryList}
              onClick={() => setShowHistoryList((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                showHistoryList
                  ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{t.parent.weeklyReportHistoryTitle}</span>
              <span className="rounded-full bg-[var(--surface-card)] px-1.5 py-0.2 text-[10px] font-bold tabular-nums">
                {reports.length}
              </span>
            </button>
            <button
              type="button"
              data-testid="weekly-report-generator-toggle"
              aria-expanded={showGeneratorControls}
              onClick={() => setShowGeneratorControls((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
                showGeneratorControls
                  ? "border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs hover:bg-[var(--role-primary-hover)]"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t.parent.weeklyReportGenerateBtn}</span>
            </button>
          </div>
        </div>

        {/* Collapsible Date-Range & Period Generator Controls */}
        {(showGeneratorControls || reports.length === 0) && (
          <div
            data-testid="weekly-report-generator-panel"
            className="mt-3 flex flex-wrap items-end justify-between gap-2.5 border-t border-[var(--surface-border)] pt-3"
          >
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
                    ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs"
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
                    ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs"
                    : "text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-card)]"
                }`}
              >
                {t.parent.weeklyPresetLastWeek}
              </button>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                  {t.parent.weeklyReportWeekStartLabel}
                </label>
                <input
                  type="date"
                  value={weekStart}
                  max={weekEnd || undefined}
                  onChange={(e) => setWeekStart(e.target.value)}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              <button
                type="button"
                disabled={generating || isDateRangeInvalid}
                onClick={() => void handleGenerateReport()}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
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
        )}

        {isDateRangeInvalid && (
          <p className="mt-2.5 text-xs font-medium text-[var(--tone-warning-ink)]">{t.parent.weeklyInvalidDateRange}</p>
        )}
        {notice && (
          <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
            <CheckCircle2 className="h-4 w-4" />
            {notice}
          </p>
        )}
        {error && <p className="mt-2.5 text-xs font-medium text-[var(--tone-warning-ink)]">{error}</p>}
      </section>

      {/* Main Report Grid (Centered editorial view by default; expands to split grid when History is opened) */}
      <div className={showHistoryList ? "grid gap-6 xl:grid-cols-12" : "mx-auto max-w-4xl"}>
        {/* On-Demand Past Reports List */}
        {showHistoryList && (
        <aside
          data-testid="weekly-report-history-panel"
          className="parent-editorial-card print-hidden rounded-2xl p-4 xl:col-span-4"
        >
          <div className="mb-3 flex items-center gap-2">
            <FileText className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">{t.parent.weeklyReportHistoryTitle}</h3>
          </div>

          {loading ? (
            <CardListSkeleton count={3} />
          ) : reports.length === 0 ? (
            <EmptyState
              illustration="schedule"
              title={t.parent.weeklyReportEmpty}
              compact
            />
          ) : (
            <ContentFadeIn className="space-y-2">
              {reports.map((rep) => {
                const active = activeReport?.id === rep.id;
                return (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => {
                      setSelectedReportId(rep.id);
                      setShowHistoryList(false);
                    }}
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
            </ContentFadeIn>
          )}
        </aside>
        )}

        {/* Active Report Detail (Magazine Editorial Print Surface) */}
        <div className={showHistoryList ? "xl:col-span-8" : ""}>
          {!activeReport || !m ? (
            <div className="space-y-5">
              <section className="parent-editorial-card rounded-2xl p-8 text-center text-sm text-[var(--ink-secondary)]">
                {t.parent.weeklyReportEmpty}
              </section>
              <div className="print-hidden">{inlineAiBar}</div>
            </div>
          ) : (
            <section className="parent-editorial-card print-report-surface space-y-6 rounded-2xl p-5 sm:p-7">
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
                        <Check className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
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
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--parent-accent-bg)] bg-[var(--parent-accent-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--parent-accent-ink)] transition hover:bg-[var(--parent-accent-hover)]"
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
                    delta={mistakeDelta}
                    deltaUnit="%"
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

              {/* Multi-Week Longitudinal Growth Trend Card */}
              <div
                data-testid="parent-weekly-trend-card"
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-[var(--role-primary)]" />
                      <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                        {isEn ? "Multi-Week Growth Trajectory" : "近数周纵向成长趋势"}
                      </h4>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                      {isEn
                        ? "Tracking your child's own steady progress over recent weeks — no peer rankings."
                        : "仅记录孩子自身的纵向变化，用温和视角看见长期稳步进步。"}
                    </p>
                  </div>

                  {trendPoints.length >= 2 && (
                    <div
                      role="tablist"
                      aria-label={isEn ? "Focus metric" : "切换聚焦指标"}
                      className="print-hidden flex flex-wrap items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1"
                    >
                      {trendTabs.map((tab) => {
                        const active = trendFocus === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setTrendFocus(tab.id)}
                            className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                              active
                                ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs"
                                : "text-[var(--ink-secondary)] hover:bg-[var(--parent-card-sub)] hover:text-[var(--ink-primary)]"
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {trendPoints.length >= 2 ? (
                  <div className="mt-4 overflow-hidden rounded-xl border border-[var(--surface-border)]/70 bg-[var(--surface-card)] p-2 sm:p-3">
                    <EChartsBox
                      option={trendChartOption}
                      height={230}
                      ariaLabel={
                        isEn
                          ? "Multi-week longitudinal learning growth trend chart"
                          : "多周学情纵向成长趋势折线图"
                      }
                    />
                  </div>
                ) : (
                  <EmptyState
                    illustration="schedule"
                    title={
                      isEn
                        ? "Generate reports across 2 or more weeks to unlock the growth curve"
                        : "累计生成 2 周及以上周报后，这里将自动呈现孩子的纵向成长曲线"
                    }
                    description={
                      isEn
                        ? "Try selecting Last Week above and generating a snapshot to compare progress over time."
                        : "可以点击上方「上周」生成一份历史周报，立刻对比近期出勤、作业与错题掌握变化。"
                    }
                    compact
                    className="mt-3"
                  />
                )}

                {/* Per-Subject Breakdown (Child-Only Longitudinal View) */}
                {subjectBreakdown.length > 0 && (
                  <div className="mt-4 border-t border-[var(--surface-border)] pt-4">
                    <div className="mb-2.5 flex items-center gap-1.5">
                      <BookOpen className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                      <h5 className="text-xs font-bold text-[var(--ink-primary)]">
                        {isEn ? "This Week by Subject" : "本周期分学科表现"}
                      </h5>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {subjectBreakdown.map((sub) => {
                        const subName = isEn ? sub.subjectEn || sub.subjectZh : sub.subjectZh || sub.subjectEn;
                        const subCompPct =
                          sub.totalAssignments > 0
                            ? Math.round((sub.completedAssignments / sub.totalAssignments) * 100)
                            : null;
                        return (
                          <div
                            key={`${sub.subjectZh}-${sub.subjectEn}`}
                            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                                {subName}
                              </span>
                              {sub.averageScore !== null && (
                                <span className="shrink-0 rounded-full bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                                  {isEn ? `Avg ${sub.averageScore}` : `均分 ${sub.averageScore}`}
                                </span>
                              )}
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                              <span>
                                {isEn ? "Tasks" : "作业"}: {sub.completedAssignments}/{sub.totalAssignments}
                                {subCompPct !== null ? ` (${subCompPct}%)` : ""}
                              </span>
                              {sub.totalMistakes > 0 && (
                                <span>
                                  {isEn ? "Mistakes" : "错题"}: {sub.masteredMistakes}/{sub.totalMistakes}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Gentle Fallback Notice when AI narrative service was unavailable */}
              {(activeReport.usedFallback || activeReport.degraded) && (
                <div data-testid="parent-weekly-report-fallback-note">
                  <AIFallbackBanner
                    usedFallback={activeReport.usedFallback}
                    degraded={activeReport.degraded}
                    reason={
                      activeReport.degradeReason ||
                      (isEn
                        ? "Gentle note: This report was assembled directly from your child's real weekly attendance, assignment, and mistake records while AI narrative generation was unavailable. You can regenerate anytime for richer commentary."
                        : "温馨提示：本次周报由系统基于孩子本周真实出勤、作业与错题数据自动汇总生成（AI 深度解读服务暂未就绪），待网络或模型恢复后可随时重新生成个性化解读。")
                    }
                    provider={activeReport.aiProvider}
                    model={activeReport.aiModel}
                    variant="warm"
                  />
                </div>
              )}

              {/* Editorial Summary Pullquote */}
              <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--role-soft)] p-4 sm:p-5">
                <h4 className="text-xs font-bold tracking-wider text-[var(--parent-soft-pill-ink)] uppercase">
                  {t.parent.weeklyReportSummaryTitle}
                </h4>
                <div className="mt-2 text-sm leading-7 text-[var(--ink-primary)]">
                  <RichContentRenderer content={activeReport.summary} />
                </div>
              </div>

              {/* 3 Structured Warm Insight Cards (Low-Anxiety Palette) */}
              <div className="grid gap-4 md:grid-cols-3">
                <InsightListCard
                  title={t.parent.weeklyReportHighlightsTitle}
                  icon={<TrendingUp className="h-4 w-4 text-[var(--tone-success-ink)]" />}
                  items={activeReport.highlights}
                  accent="border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]"
                />
                <InsightListCard
                  title={t.parent.weeklyGrowthOpportunitiesTitle}
                  subtitle={t.parent.weeklyGrowthOpportunitiesHint}
                  icon={<Compass className="h-4 w-4 text-[var(--tone-warning-ink)]" />}
                  items={activeReport.weakPoints}
                  accent="border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                />
                <InsightListCard
                  title={t.parent.weeklyReportHabitsTitle}
                  icon={<HeartHandshake className="h-4 w-4 text-[var(--tone-info-ink)]" />}
                  items={activeReport.studyHabits}
                  accent="border-[var(--tone-info-border)] bg-[var(--tone-info-bg)]"
                />
              </div>

              {/* Actionable Family Companion Micro-Action Checklist */}
              <div
                data-testid="parent-weekly-action-checklist"
                className="rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lightbulb className="h-4 w-4 text-[var(--role-primary)]" />
                    <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                      {t.parent.weeklyReportTipsTitle}
                    </h4>
                  </div>
                  {actionItems.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--parent-soft-pill-ink)] tabular-nums">
                      {syncingChecklist ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--role-primary)]" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
                      )}
                      {isEn
                        ? `${completedActionsCount}/${actionItems.length} Checked`
                        : `本周伴学打卡 ${completedActionsCount}/${actionItems.length}`}
                    </span>
                  )}
                </div>

                {checklistSyncError && (
                  <div
                    role="status"
                    data-testid="parent-weekly-checklist-sync-error"
                    className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]"
                  >
                    <span>{checklistSyncError.message}</span>
                    <button
                      type="button"
                      onClick={() => handleToggleAction(checklistSyncError.failedActionId)}
                      className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--tone-warning-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {isEn ? "Retry" : "重试"}
                    </button>
                  </div>
                )}

                {actionItems.length > 0 && (
                  <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-border)]">
                    <div
                      className="h-full rounded-full bg-[var(--tone-success-ink)] transition-[width] duration-300"
                      style={{
                        width: `${Math.round((completedActionsCount / actionItems.length) * 100)}%`,
                      }}
                    />
                  </div>
                )}

                {allActionsCompleted ? (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" />
                    <span>
                      {isEn
                        ? "Wonderful! Every micro-action for this week is complete — warm 10-minute check-ins build lasting confidence."
                        : "太棒了！本周亲子伴学微行动已全部打卡完成，每一次轻松的 10 分钟陪伴都在滋养孩子的自信。"}
                    </span>
                  </div>
                ) : completedActionsCount > 0 ? (
                  <p className="mt-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
                    {isEn
                      ? `Great start — ${completedActionsCount} completed! Small, calm daily moments matter most.`
                      : `已打卡 ${completedActionsCount} 项，稳稳的日常陪伴最有力量，继续保持这份轻松节奏。`}
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-[var(--ink-secondary)]">
                    {isEn
                      ? "Pick one bite-sized action tonight — check it off as you go or ask AI for a step-by-step script."
                      : "每晚只需挑 1 条 5–10 分钟的小行动，完成后轻点打卡，也可一键请 AI 展开具体陪伴步骤。"}
                  </p>
                )}

                {actionItems.length === 0 ? (
                  <EmptyState
                    illustration="ai"
                    title={
                      isEn
                        ? "No family micro-actions listed for this report yet."
                        : "本周期暂无可打卡的家庭伴学建议。"
                    }
                    compact
                    className="mt-3"
                  />
                ) : (
                  <div className="mt-3.5 space-y-3">
                    {actionItems.map((action) => {
                      const isChecked = checkedActionIds.includes(action.id);
                      return (
                        <div
                          key={action.id}
                          className={`rounded-xl border p-3.5 transition ${
                            isChecked
                              ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]"
                              : "border-[var(--surface-border)] bg-[var(--surface-card)]"
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={isChecked}
                              aria-label={
                                isEn
                                  ? `Mark "${action.title}" as ${isChecked ? "incomplete" : "complete"}`
                                  : `将「${action.title}」标记为${isChecked ? "未完成" : "已完成"}`
                              }
                              onClick={() => handleToggleAction(action.id)}
                              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                                isChecked
                                  ? "border-[var(--tone-success-ink)] bg-[var(--tone-success-ink)] text-[var(--ink-inverse)]"
                                  : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-transparent hover:border-[var(--role-primary)]"
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p
                                  className={`text-xs font-semibold leading-5 ${
                                    isChecked
                                      ? "text-[var(--tone-success-ink)] line-through opacity-80"
                                      : "text-[var(--ink-primary)]"
                                  }`}
                                >
                                  {action.title}
                                </p>
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--parent-soft-pill)] px-2 py-0.5 text-[10px] font-semibold text-[var(--parent-soft-pill-ink)] tabular-nums">
                                  <Clock className="h-3 w-3" />
                                  {isEn
                                    ? `~${action.durationMinutes} min`
                                    : `约 ${action.durationMinutes} 分钟`}
                                </span>
                                {action.subject && (
                                  <span className="inline-flex shrink-0 rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                                    {action.subject}
                                  </span>
                                )}
                              </div>

                              {/* Gentle Parent Opening Script */}
                              <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-[var(--parent-card-sub)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                                <MessageCircleHeart className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
                                <div>
                                  <span className="font-semibold text-[var(--ink-primary)]">
                                    {isEn ? "Gentle opener: " : "亲子开场话术："}
                                  </span>
                                  <span>{action.openingScript}</span>
                                </div>
                              </div>

                              <div className="print-hidden mt-2.5 flex flex-wrap items-center justify-between gap-2">
                                {isChecked ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--tone-success-ink)]">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    {isEn ? "Checked off — nicely done!" : "已打卡完成，给今晚的陪伴点个赞"}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-[var(--ink-secondary)]">
                                    {isEn ? "Tap the box when done" : "完成后勾选记录本次陪伴"}
                                  </span>
                                )}

                                <button
                                  type="button"
                                  onClick={() => handleExpandActionWithAI(action)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-primary)] hover:text-[var(--role-primary-ink)]"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  <span>{isEn ? "Ask AI for Steps" : "问 AI 展开步骤"}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* In-place AI Family Companion Bar inside Weekly Report */}
              <div className="print-hidden mt-4 border-t border-[var(--surface-border)] pt-4">
                {inlineAiBar}
              </div>
            </section>
          )}
        </div>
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
        ? "text-[var(--tone-success-ink)]"
        : delta < 0
          ? "text-[var(--tone-warning-ink)]"
          : "text-[var(--ink-secondary)]";

  return (
    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2.5">
      <p className="text-[11px] font-medium text-[var(--ink-secondary)]">{label}</p>
      <p className="mt-0.5 text-base font-bold text-[var(--ink-primary)] tabular-nums">{value}</p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-border)]">
        <div
          className="h-full rounded-full bg-[var(--role-primary)] transition-[width]"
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
            <div className="min-w-0 flex-1">
              <RichContentRenderer content={item} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
