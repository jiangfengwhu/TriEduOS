import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  BookOpenCheck,
  CalendarClock,
  CalendarHeart,
  CheckCircle2,
  History,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Settings2,
  Share2,
  Sparkles,
  Trash2,
  TrendingUp,
} from "lucide-react";
import type {
  AgentWorkflowItem,
  LinkedChildSummary,
  ParentWeeklyReportMetrics,
  UpdateParentWeeklyReportRequest,
} from "@shared/types";
import {
  createAgentWorkflowApi,
  generateParentWeeklyReportApi,
  getBrowserTimezone,
  listAgentWorkflowsApi,
  listParentChildTermReportCardsApi,
  toggleAgentWorkflowApi,
  updateAgentWorkflowApi,
  updateParentWeeklyReportApi,
  updateParentWeeklyReportChecklist,
  type ParentWeeklyReportWithChecklist,
} from "@/api";
import { useI18n } from "@/core";
import { normalizePercentage0To100 } from "@/lib/parent-hub";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { BarChart, ChartContainer, ChartLegend, ChartTooltip, LineChart, type ChartConfig } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Quote, QuoteAttribution, QuoteText } from "@/components/ui/quote";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  openAIAutomationHub,
  PARENT_WORKFLOWS_UPDATED_EVENT,
} from "@/features/shell/ai-automation-hub-events";
import { InlineStructuredDraftShell } from "@/features/agent/InlineStructuredDraftShell";
import {
  formatWeeklyReportDraftShareText,
  parseParentWeeklyReportDraft,
  requestStructuredAIDraft,
  type ParentWeeklyReportDraft,
} from "@/features/agent/structuredDraftParsers";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { formatShortDay, relationshipLabel } from "./shared";
import { ParentTermReportCardSection } from "./ParentTermReportCardSection";
import { ShareLinkDialog, type ShareLinkDialogTarget } from "@/features/share/ShareLinkDialog";
import {
  useParentViewAssistantContext,
  type ParentViewAssistantContextInput,
} from "./useParentViewAssistantContext";

export interface ParentWeeklyReportFocus {
  targetEntityId: string | null;
  category?: string | null;
  childStudentId?: string | null;
  nonce: number;
}

export interface ParentWeeklyReportViewProps {
  activeChild: LinkedChildSummary;
  classId?: string | null;
  reports: ParentWeeklyReportWithChecklist[];
  reportsError?: string | null;
  onRetryReports?: () => void;
  onReportsChanged?: (reports: ParentWeeklyReportWithChecklist[]) => void;
  defaultAutoSettingsOpen?: boolean;
  notificationFocus?: ParentWeeklyReportFocus | null;
  onClearNotificationFocus?: () => void;
}

const GROWTH_CHART_CONFIG = {
  attendancePct: { label: "出勤率 (%)", color: "var(--ll-green)" },
  completionPct: { label: "作业完成 (%)", color: "var(--ll-ink-you)" },
  mistakePct: { label: "错题巩固率 (%)", color: "var(--ll-marker)" },
} satisfies ChartConfig;

const SUBJECT_CHART_CONFIG = {
  completionPct: { label: "学科完成率 (%)", color: "var(--ll-marker)" },
} satisfies ChartConfig;

/**
 * 计算出勤率百分比；当本周无考勤样本时返回 `null`，避免虚构百分比。
 */
export function resolveWeeklyAttendancePct(
  metrics?: ParentWeeklyReportMetrics | null,
): number | null {
  if (!metrics) return null;
  const recordCount =
    typeof metrics.attendanceRecordsCount === "number"
      ? metrics.attendanceRecordsCount
      : (metrics.presentCount ?? 0) +
        (metrics.lateCount ?? 0) +
        (metrics.absentCount ?? 0) +
        (metrics.excusedCount ?? 0);
  if (recordCount <= 0) return null;
  return normalizePercentage0To100(metrics.attendanceRate, 0);
}

/**
 * 计算作业完成度百分比；当本周未布置作业（totalAssignments <= 0）时返回 `null`。
 */
export function resolveWeeklyCompletionPct(
  metrics?: Pick<ParentWeeklyReportMetrics, "completedAssignments" | "totalAssignments"> | null,
): number | null {
  if (!metrics || metrics.totalAssignments <= 0) return null;
  return Math.round((metrics.completedAssignments / metrics.totalAssignments) * 100);
}

/**
 * 计算错题巩固率百分比；当本周无错题样本（totalMistakes <= 0）时返回 `null`。
 */
export function resolveWeeklyMistakePct(
  metrics?: Pick<ParentWeeklyReportMetrics, "masteredMistakes" | "totalMistakes"> | null,
): number | null {
  if (!metrics || metrics.totalMistakes <= 0) return null;
  return Math.round((metrics.masteredMistakes / metrics.totalMistakes) * 100);
}

/**
 * 格式化完整统计周期：`YYYY-MM-DD ~ YYYY-MM-DD`（起止同日自动去重）。
 */
export function formatWeeklyReportFullPeriod(
  weekStart?: string | null,
  weekEnd?: string | null,
): string {
  const startDay = formatShortDay(weekStart);
  const endDay = formatShortDay(weekEnd);
  return startDay === endDay ? startDay : `${startDay} ~ ${endDay}`;
}

/**
 * 格式化紧凑期次胶囊：`MM-DD ~ MM-DD`（起止同日自动去重）。
 */
export function formatWeeklyReportCompactPeriod(
  weekStart?: string | null,
  weekEnd?: string | null,
): string {
  const startDay = formatShortDay(weekStart);
  const endDay = formatShortDay(weekEnd);
  const shortStart = startDay.length >= 10 ? startDay.slice(5) : startDay;
  const shortEnd = endDay.length >= 10 ? endDay.slice(5) : endDay;
  return shortStart === shortEnd ? shortStart : `${shortStart} ~ ${shortEnd}`;
}

const LEGACY_TITLE_DATE_SUFFIX_RE =
  /[·•\s]*[（(]\s*\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,2})?\s*(?:-|~|至|–|—)\s*\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,2})?\s*[）)]\s*$/;

const INLINE_MIXED_DATE_RANGE_RE =
  /(\d{4})[/-](\d{2})[/-](\d{2})\s*(?:-|至|–|—)\s*(\d{4})[/-](\d{2})[/-](\d{2})/g;

/**
 * 规范化周报大标题日期格式：
 * - 将历史遗留的 `（12/17 - 12/23）`、`(12/17 - 12/23)` 等尾缀统一替换为 ` · YYYY-MM-DD ~ YYYY-MM-DD`；
 * - 将标题中混用的 `YYYY-MM-DD - YYYY-MM-DD` / `YYYY/MM/DD` 统一为 `YYYY-MM-DD ~ YYYY-MM-DD`。
 */
export function formatWeeklyReportTitle(
  title: string,
  weekStart?: string | null,
  weekEnd?: string | null,
): string {
  const trimmed = title.trim();
  const fullPeriod = formatWeeklyReportFullPeriod(weekStart, weekEnd);
  if (!trimmed) {
    return fullPeriod !== "—" ? `本周学情周报 · ${fullPeriod}` : "本周学情周报";
  }
  if (LEGACY_TITLE_DATE_SUFFIX_RE.test(trimmed)) {
    const base = trimmed.replace(LEGACY_TITLE_DATE_SUFFIX_RE, "").trim();
    if (fullPeriod && fullPeriod !== "—") {
      return `${base} · ${fullPeriod}`;
    }
    return base;
  }
  return trimmed.replace(INLINE_MIXED_DATE_RANGE_RE, "$1-$2-$3 ~ $4-$5-$6");
}

/**
 * 格式化周报副标题统计周期与生成日期：
 * - 当 `weekStart === weekEnd` 时仅展示单日；
 * - 当 `createdAt` 与 `weekEnd` 为同一天时自动去重，避免出现「2026-12-17 ~ 2026-12-23 · 2026-12-23」。
 */
export function formatWeeklyReportSubtitlePeriod(
  weekStart?: string | null,
  weekEnd?: string | null,
  createdAt?: string | null,
): string {
  const endDay = formatShortDay(weekEnd);
  const period = formatWeeklyReportFullPeriod(weekStart, weekEnd);
  const createdDay = createdAt ? formatShortDay(createdAt) : "";
  if (createdDay && createdDay !== "—" && createdDay !== endDay) {
    return `${period} · 生成于 ${createdDay}`;
  }
  return period;
}

export type AutoWeeklyReportMode = "friday" | "sunday" | "off";
export type AutoWorkflowLoadStatus = "loading" | "loaded" | "error";
export type AutoWeeklyReportWorkflowStatus = AutoWorkflowLoadStatus;

export const AUTO_WEEKLY_REPORT_CRON = {
  friday: "0 19 * * 5",
  sunday: "0 19 * * 0",
} as const;

const AUTO_REPORT_COPY = {
  "zh-CN": {
    badgeActive: "自动周报已开启",
    badgeOff: "自动周报已关闭",
    badgeLoading: "读取配置中...",
    badgeError: "配置加载失败",
    title: "每周自动成长周报",
    descFriday: "每周五 19:00 自动汇总本周出勤、作业进展与家庭微建议并存入成长周报。",
    descSunday: "每周日 19:00 自动汇总本周出勤、作业进展与家庭微建议并存入成长周报。",
    descOff: "当前仅手动生成周报；开启后系统将按时自动印制并温和提醒您查收。",
    descLoading: "正在读取当前孩子的自动成长周报配置，请稍候...",
    descError: "自动周报配置加载失败，可能是网络波动所致，请重试加载后再调整开关。",
    optionFriday: "每周五 19:00",
    optionSunday: "每周日 19:00",
    optionOff: "关闭",
    retry: "重试加载配置",
    saving: "保存中...",
    guardAction: "调整自动成长周报推送周期",
    toastFriday: "已设为每周五 19:00 自动生成成长周报",
    toastSunday: "已设为每周日 19:00 自动生成成长周报",
    toastOff: "已关闭自动成长周报，仍可随时手动生成",
    toastFailed: "更新自动周报计划失败，请稍后重试",
  },
  en: {
    badgeActive: "Auto Report On",
    badgeOff: "Auto Report Off",
    badgeLoading: "Loading...",
    badgeError: "Load Failed",
    title: "Automatic Weekly Growth Report",
    descFriday: "Automatically generated every Friday at 19:00 with highlights and gentle home tips.",
    descSunday: "Automatically generated every Sunday at 19:00 with highlights and gentle home tips.",
    descOff: "Manual generation only. Turn on to receive a weekly growth report automatically.",
    descLoading: "Loading this child's automatic weekly report schedule...",
    descError: "Could not load the automatic report schedule. Please retry before changing settings.",
    optionFriday: "Fridays 19:00",
    optionSunday: "Sundays 19:00",
    optionOff: "Off",
    retry: "Retry",
    saving: "Saving...",
    guardAction: "update automatic weekly report schedule",
    toastFriday: "Automatic weekly report set to Fridays at 19:00",
    toastSunday: "Automatic weekly report set to Sundays at 19:00",
    toastOff: "Automatic weekly report turned off; manual generation remains available",
    toastFailed: "Failed to update automatic weekly report schedule",
  },
} as const;

/**
 * 严格按 studentId 匹配当前孩子的自动成长周报工作流，禁止跨子女回退命中其他孩子规则。
 */
export function findChildAutoWeeklyReportWorkflow(
  workflows: readonly AgentWorkflowItem[],
  studentId: string,
): AgentWorkflowItem | null {
  const targetId = studentId.trim();
  if (!targetId) return null;
  return (
    workflows.find(
      (wf) =>
        wf.templateType === "parent_weekly_growth_brief" &&
        wf.studentId === targetId,
    ) ?? null
  );
}

/**
 * 解析当前孩子对应的自动成长周报模式（每周五 19:00 / 每周日 19:00 / 关闭）。
 * 当加载状态不是 `"loaded"`（或兼容布尔值 `false`）时返回 `null`，避免未确认服务端状态时误判。
 */
export function resolveAutoWeeklyReportMode(
  workflow: Pick<AgentWorkflowItem, "enabled" | "cronExpr"> | null,
  status: AutoWorkflowLoadStatus | boolean = "loaded",
): AutoWeeklyReportMode | null {
  const isLoaded = status === true || status === "loaded";
  if (!isLoaded) {
    return null;
  }
  if (!workflow) {
    return "off";
  }
  if (!workflow.enabled) {
    return "off";
  }
  return workflow.cronExpr.trim() === AUTO_WEEKLY_REPORT_CRON.sunday ? "sunday" : "friday";
}

/**
 * 根据深链/通知聚焦上下文解析当前孩子周报列表中应自动选中的目标周报 ID。
 */
export function resolveFocusedWeeklyReportId(
  reports: ReadonlyArray<Pick<ParentWeeklyReportWithChecklist, "id">>,
  activeStudentId: string,
  notificationFocus?: ParentWeeklyReportFocus | null,
): string | null {
  if (!notificationFocus) return null;
  const targetId = (notificationFocus.targetEntityId ?? "").trim();
  if (!targetId) return null;
  const targetChildId = (notificationFocus.childStudentId ?? "").trim();
  if (targetChildId && targetChildId !== activeStudentId.trim()) {
    return null;
  }
  const matched = reports.find((r) => r.id === targetId);
  return matched ? matched.id : null;
}

export function ParentWeeklyReportView({
  activeChild,
  classId,
  reports,
  reportsError,
  onRetryReports,
  onReportsChanged,
  defaultAutoSettingsOpen = false,
  notificationFocus,
  onClearNotificationFocus,
}: ParentWeeklyReportViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const autoCopy = isEn ? AUTO_REPORT_COPY.en : AUTO_REPORT_COPY["zh-CN"];
  const { guardWrite } = useRoleSandboxWriteGuard("家长");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [activeSubtab, setActiveSubtab] = useState<"weekly" | "term-cards">("weekly");
  const [unackedTermCardCount, setUnackedTermCardCount] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareLinkDialogTarget | null>(null);
  const [checklistOverrides, setChecklistOverrides] = useState<Record<string, string[]>>({});
  const [autoWorkflow, setAutoWorkflow] = useState<AgentWorkflowItem | null>(null);
  const [autoWorkflowStatus, setAutoWorkflowStatus] = useState<AutoWorkflowLoadStatus>("loading");
  const [autoWorkflowRetryNonce, setAutoWorkflowRetryNonce] = useState(0);
  const [savingAutoMode, setSavingAutoMode] = useState(false);
  const [weeklyDraftNonce, setWeeklyDraftNonce] = useState(0);
  const [autoSettingsOpen, setAutoSettingsOpen] = useState(defaultAutoSettingsOpen);
  const [allHistoryOpen, setAllHistoryOpen] = useState(false);
  const autoSettingsRef = useRef<HTMLDivElement | null>(null);
  const prevStudentIdRef = useRef(activeChild.studentId);
  const consumedFocusNonceRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedReportId(null);
    setActiveSubtab("weekly");
    setUnackedTermCardCount(0);
    setChecklistOverrides({});
    setWeeklyDraftNonce(0);
    setAllHistoryOpen(false);
    if (prevStudentIdRef.current !== activeChild.studentId) {
      prevStudentIdRef.current = activeChild.studentId;
      setAutoSettingsOpen(false);
    }
  }, [activeChild.studentId]);

  useEffect(() => {
    if (!notificationFocus) return;
    if (consumedFocusNonceRef.current === notificationFocus.nonce) return;
    const focusedReportId = resolveFocusedWeeklyReportId(
      reports,
      activeChild.studentId,
      notificationFocus,
    );
    if (!focusedReportId) return;
    consumedFocusNonceRef.current = notificationFocus.nonce;
    setActiveSubtab("weekly");
    setSelectedReportId(focusedReportId);
    onClearNotificationFocus?.();
  }, [activeChild.studentId, notificationFocus, onClearNotificationFocus, reports]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void listParentChildTermReportCardsApi(activeChild.studentId, controller.signal)
      .then((res) => {
        if (!active) return;
        const unacked = (res.reportCards ?? []).filter((c) => !c.parentAcknowledgedAt).length;
        setUnackedTermCardCount(unacked);
      })
      .catch(() => {
        // ignore transient error; archive tab will load its own state
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeChild.studentId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUpdated = () => {
      setAutoWorkflowRetryNonce((n) => n + 1);
    };
    window.addEventListener(PARENT_WORKFLOWS_UPDATED_EVENT, handleUpdated);
    return () => {
      window.removeEventListener(PARENT_WORKFLOWS_UPDATED_EVENT, handleUpdated);
    };
  }, []);

  useEffect(() => {
    if (!autoSettingsOpen || typeof document === "undefined") return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (autoSettingsRef.current && target && !autoSettingsRef.current.contains(target)) {
        setAutoSettingsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAutoSettingsOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [autoSettingsOpen]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setAutoWorkflow(null);
    setAutoWorkflowStatus("loading");

    void listAgentWorkflowsApi({ studentId: activeChild.studentId }, controller.signal)
      .then((res) => {
        if (!active) return;
        const allWorkflows = res.workflows ?? [];
        const matched = findChildAutoWeeklyReportWorkflow(
          allWorkflows,
          activeChild.studentId,
        );
        setAutoWorkflow(matched);
        setAutoWorkflowStatus("loaded");
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setAutoWorkflow(null);
        setAutoWorkflowStatus("error");
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeChild.studentId, autoWorkflowRetryNonce]);

  const autoMode = resolveAutoWeeklyReportMode(autoWorkflow, autoWorkflowStatus);
  const isAutoControlsDisabled = savingAutoMode || autoWorkflowStatus !== "loaded";

  const handleSelectAutoMode = async (nextMode: AutoWeeklyReportMode) => {
    if (savingAutoMode || autoWorkflowStatus !== "loaded" || nextMode === autoMode) return;
    if (!guardWrite(autoCopy.guardAction)) return;

    setSavingAutoMode(true);
    try {
      if (nextMode === "off") {
        if (autoWorkflow) {
          const res = await toggleAgentWorkflowApi(autoWorkflow.id, false);
          setAutoWorkflow(res.workflow);
        }
        setAutoWorkflowStatus("loaded");
        toast.success(autoCopy.toastOff);
        return;
      }

      const cronExpr =
        nextMode === "sunday" ? AUTO_WEEKLY_REPORT_CRON.sunday : AUTO_WEEKLY_REPORT_CRON.friday;
      const browserTimezone = getBrowserTimezone();
      if (autoWorkflow) {
        const res = await updateAgentWorkflowApi(autoWorkflow.id, {
          cronExpr,
          timezone: browserTimezone,
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: "parent_weekly_growth_brief",
          studentId: activeChild.studentId,
          cronExpr,
          timezone: browserTimezone,
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      }
      setAutoWorkflowStatus("loaded");
      toast.success(nextMode === "sunday" ? autoCopy.toastSunday : autoCopy.toastFriday);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : autoCopy.toastFailed);
    } finally {
      setSavingAutoMode(false);
    }
  };

  const handleOpenCompanionHub = () => {
    setAutoSettingsOpen(false);
    openAIAutomationHub({
      section: "parent-companion",
      studentId: activeChild.studentId,
      studentName: activeChild.displayName,
    });
  };

  const autoBadgeLabel =
    autoWorkflowStatus === "loading"
      ? autoCopy.badgeLoading
      : autoWorkflowStatus === "error"
        ? autoCopy.badgeError
        : autoMode === "off"
          ? autoCopy.badgeOff
          : autoCopy.badgeActive;

  const autoDescription =
    autoWorkflowStatus === "loading"
      ? autoCopy.descLoading
      : autoWorkflowStatus === "error"
        ? autoCopy.descError
        : autoMode === "friday"
          ? autoCopy.descFriday
          : autoMode === "sunday"
            ? autoCopy.descSunday
            : autoCopy.descOff;

  const autoShortStatus =
    autoWorkflowStatus === "loading"
      ? "读取中"
      : autoWorkflowStatus === "error"
        ? "加载失败"
        : autoMode === "friday"
          ? "每周五 19:00"
          : autoMode === "sunday"
            ? "每周日 19:00"
            : "已关闭";

  const autoSchedulePopover = (
    <div ref={autoSettingsRef} className="relative inline-block print:hidden">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={autoSettingsOpen}
        aria-haspopup="dialog"
        data-testid="weekly-report-auto-settings-trigger"
        data-auto-workflow-status={autoWorkflowStatus}
        onClick={() => setAutoSettingsOpen((prev) => !prev)}
        className="min-h-9 gap-1.5 sm:min-h-0"
      >
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${
            autoWorkflowStatus === "error"
              ? "bg-red"
              : autoMode === "friday" || autoMode === "sunday"
                ? "bg-green"
                : "bg-ink-muted/60"
          }`}
        />
        <Settings2 className="size-3.5 text-ink-muted" />
        <span className="whitespace-nowrap">周报设置</span>
        <span className="hidden text-xs text-ink-muted sm:inline">· {autoShortStatus}</span>
      </Button>

      {autoSettingsOpen ? (
        <Paper
          stock="slip"
          seed={`weekly-report-auto-bar-${activeChild.studentId}`}
          role="dialog"
          aria-label="周报设置"
          className="absolute right-0 top-full z-30 mt-2 w-80 space-y-3 border border-line bg-paper p-4 shadow-md sm:w-96"
          data-testid="weekly-report-auto-schedule-bar"
          data-auto-workflow-status={autoWorkflowStatus}
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CalendarClock className="size-4 shrink-0 text-green" />
              <span className="font-hand text-sm font-bold text-ink">{autoCopy.title}</span>
              <Badge
                variant={
                  autoWorkflowStatus === "error"
                    ? "destructive"
                    : autoWorkflowStatus === "loading" || autoMode === "off"
                      ? "outline"
                      : "secondary"
                }
                className="text-xs"
                data-testid="weekly-report-auto-status-badge"
              >
                {autoBadgeLabel}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-ink-soft">{autoDescription}</p>
          </div>

          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={autoCopy.title}
          >
            {autoWorkflowStatus === "error" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-9 sm:min-h-0"
                data-testid="weekly-report-auto-retry"
                onClick={() => setAutoWorkflowRetryNonce((n) => n + 1)}
              >
                <RefreshCw className="size-3.5" />
                <span>{autoCopy.retry}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant={autoMode === "friday" ? "default" : "outline"}
              className="min-h-9 sm:min-h-0"
              disabled={isAutoControlsDisabled}
              aria-pressed={autoMode === "friday"}
              data-testid="weekly-report-auto-friday"
              onClick={() => void handleSelectAutoMode("friday")}
            >
              {autoCopy.optionFriday}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={autoMode === "sunday" ? "default" : "outline"}
              className="min-h-9 sm:min-h-0"
              disabled={isAutoControlsDisabled}
              aria-pressed={autoMode === "sunday"}
              data-testid="weekly-report-auto-sunday"
              onClick={() => void handleSelectAutoMode("sunday")}
            >
              {autoCopy.optionSunday}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={autoMode === "off" ? "default" : "outline"}
              className="min-h-9 sm:min-h-0"
              disabled={isAutoControlsDisabled}
              aria-pressed={autoMode === "off"}
              data-testid="weekly-report-auto-off"
              onClick={() => void handleSelectAutoMode("off")}
            >
              {savingAutoMode ? autoCopy.saving : autoCopy.optionOff}
            </Button>
          </div>

          <div className="space-y-2 border-t border-line-soft pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-muted">立即刷新本周最新数据并重新印制</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={generating}
                data-testid="weekly-report-generate-btn"
                onClick={() => {
                  setAutoSettingsOpen(false);
                  void handleGenerateReport();
                }}
              >
                <Sparkles className="size-3.5 text-marker" />
                <span>{generating ? "印制中..." : "重新生成本周周报"}</span>
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-muted">
                补充关注点与自定义伴学计划
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="shrink-0 gap-1"
                data-testid="weekly-report-open-automation-hub"
                onClick={handleOpenCompanionHub}
              >
                <span>打开完整伴学计划</span>
                <ArrowUpRight className="size-3.5" />
              </Button>
            </div>
          </div>
        </Paper>
      ) : null}
    </div>
  );

  const activeReport = useMemo(() => {
    if (reports.length === 0) return null;
    if (selectedReportId) {
      const found = reports.find((r) => r.id === selectedReportId);
      if (found) return found;
    }
    return reports[0];
  }, [reports, selectedReportId]);

  const weeklyReportAssistantInput = useMemo<ParentViewAssistantContextInput>(() => {
    const metrics = activeReport?.metricsSnapshot;
    const completionRate =
      metrics && metrics.totalAssignments > 0
        ? Math.round((metrics.completedAssignments / metrics.totalAssignments) * 100)
        : null;
    const attendanceRate =
      metrics && typeof metrics.attendanceRate === "number"
        ? normalizePercentage0To100(metrics.attendanceRate)
        : null;
    return {
      view: "weekly-report",
      child: {
        studentId: activeChild.studentId,
        displayName: activeChild.displayName,
        className: activeChild.className,
        relationshipLabel: relationshipLabel(activeChild.relationship),
      },
      classId: classId ?? null,
      classNameLabel: activeChild.className || null,
      reportCount: reports.length,
      activeReport: activeReport
        ? {
            id: activeReport.id,
            title: activeReport.title,
            periodLabel: `${formatShortDay(activeReport.weekStart)} ~ ${formatShortDay(activeReport.weekEnd)}`,
            attendanceRate,
            completionRate,
            highlights: activeReport.highlights,
            weakPoints: activeReport.weakPoints,
          }
        : null,
    };
  }, [
    activeChild.className,
    activeChild.displayName,
    activeChild.relationship,
    activeChild.studentId,
    activeReport,
    classId,
    reports.length,
  ]);
  useParentViewAssistantContext(weeklyReportAssistantInput);

  const trendData = useMemo(() => {
    if (reports.length === 0) {
      return [];
    }
    const ordered = [...reports].reverse().slice(-6);
    if (ordered.length === 1) {
      const cur = ordered[0];
      const prev = cur.metricsSnapshot.previousPeriod;
      if (!prev) {
        return [];
      }
      const prevAttendancePct =
        prev.attendanceRecordsCount > 0 && prev.attendanceRate != null
          ? normalizePercentage0To100(prev.attendanceRate, 0)
          : null;
      return [
        {
          week: formatShortDay(prev.weekStart).slice(5),
          attendancePct: prevAttendancePct,
          completionPct: resolveWeeklyCompletionPct(prev),
          mistakePct: resolveWeeklyMistakePct(prev),
        },
        {
          week: formatShortDay(cur.weekStart).slice(5),
          attendancePct: resolveWeeklyAttendancePct(cur.metricsSnapshot),
          completionPct: resolveWeeklyCompletionPct(cur.metricsSnapshot),
          mistakePct: resolveWeeklyMistakePct(cur.metricsSnapshot),
        },
      ];
    }
    return ordered.map((r) => ({
      week: formatShortDay(r.weekStart).slice(5),
      attendancePct: resolveWeeklyAttendancePct(r.metricsSnapshot),
      completionPct: resolveWeeklyCompletionPct(r.metricsSnapshot),
      mistakePct: resolveWeeklyMistakePct(r.metricsSnapshot),
    }));
  }, [reports]);

  const hasTrendPoints = useMemo(
    () =>
      trendData.length >= 2 &&
      trendData.some(
        (point) =>
          point.attendancePct !== null ||
          point.completionPct !== null ||
          point.mistakePct !== null,
      ),
    [trendData],
  );

  const subjectChartData = useMemo(() => {
    const subjects = (activeReport?.metricsSnapshot.subjectBreakdown ?? []).filter(
      (s) => s.totalAssignments > 0,
    );
    if (subjects.length === 0) {
      return [];
    }
    return subjects.slice(0, 6).map((s) => ({
      subject: s.subjectZh || s.subjectEn || "学科",
      completionPct: Math.round((s.completedAssignments / s.totalAssignments) * 100),
    }));
  }, [activeReport]);

  const checkedActionIds = useMemo(() => {
    if (!activeReport) return [];
    return checklistOverrides[activeReport.id] ?? activeReport.checklistState ?? [];
  }, [activeReport, checklistOverrides]);

  const handleToggleChecklist = async (actionId: string) => {
    if (!activeReport) return;
    if (!guardWrite("更新家庭陪伴清单")) return;
    const exists = checkedActionIds.includes(actionId);
    const next = exists
      ? checkedActionIds.filter((id) => id !== actionId)
      : [...checkedActionIds, actionId];

    setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: next }));
    try {
      const res = await updateParentWeeklyReportChecklist(
        activeChild.studentId,
        activeReport.id,
        next,
      );
      setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: res.checklistState }));
      toast.success(exists ? "已取消勾选该陪伴行动" : "太棒了！已完成一项家庭陪伴互动");
    } catch (err) {
      setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: checkedActionIds }));
      toast.error(err instanceof Error ? err.message : "保存清单状态失败");
    }
  };

  const handleGenerateReport = async () => {
    if (!guardWrite("生成最新 AI 成长周报")) return;
    setGenerating(true);
    try {
      const res = await generateParentWeeklyReportApi(activeChild.studentId, {});
      const updated = [res.report, ...reports.filter((r) => r.id !== res.report.id)];
      onReportsChanged?.(updated);
      setSelectedReportId(res.report.id);
      toast.success("已生成最新一期印制成长周报！");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成周报失败，请稍后重试");
    } finally {
      setGenerating(false);
    }
  };

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  const handleGenerateWeeklyDraft = async ({
    signal,
    setProgressText,
  }: {
    signal: AbortSignal;
    setProgressText: (text: string) => void;
  }): Promise<ParentWeeklyReportDraft> => {
    if (!guardWrite("生成 AI 本周学习周报草稿")) {
      throw new Error("当前为体验沙盒模式，请登录后生成本周学习周报草稿");
    }
    const metrics = activeReport?.metricsSnapshot;
    const contextParts = [
      `孩子姓名：${activeChild.displayName}`,
      `所在班级：${activeChild.className}`,
      metrics
        ? `本周出勤率：${normalizePercentage0To100(metrics.attendanceRate, 0) ?? 0}%，作业完成：${metrics.completedAssignments}/${metrics.totalAssignments}，错题已掌握：${metrics.masteredMistakes}/${metrics.totalMistakes}`
        : `近期作业完成：${activeChild.completedAssignments ?? 0}/${activeChild.totalAssignments ?? 0}`,
      activeReport?.highlights?.length
        ? `已有课堂亮点参考：${activeReport.highlights.slice(0, 3).join("；")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    return requestStructuredAIDraft<ParentWeeklyReportDraft>({
      role: "parent",
      scenario: "parent_weekly_report",
      activeTab: "weekly-report",
      tabLabel: "本周学习周报",
      studentId: activeChild.studentId,
      signal,
      onProgress: setProgressText,
      contextHint: `孩子:${activeChild.displayName} · 班级:${activeChild.className}`,
      input: contextParts,
      parse: (raw) => parseParentWeeklyReportDraft(raw, activeChild.displayName, activeReport),
    });
  };

  const handleShareWeeklyDraft = async (draft: ParentWeeklyReportDraft) => {
    const shareText = formatWeeklyReportDraftShareText(draft, activeChild.displayName);
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title: draft.title, text: shareText });
        toast.success("已调起系统分享本周学习周报");
        return;
      }
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
        toast.success("已复制周报摘要，可直接粘贴分享给家人");
        return;
      }
      toast.success("已生成可分享周报摘要");
    } catch {
      toast.error("分享或复制失败，请手动选中内容复制");
    }
  };

  const handleConfirmWeeklyDraft = async (draft: ParentWeeklyReportDraft) => {
    if (!guardWrite("保存本周学习周报")) return;

    const payload: UpdateParentWeeklyReportRequest = {
      title:
        draft.title.trim() ||
        activeReport?.title ||
        `${activeChild.displayName} 本周学习周报`,
      summary:
        draft.summary.trim() ||
        activeReport?.summary ||
        `${activeChild.displayName} 本周学习节奏稳步推进。`,
      highlights: draft.highlights.map((s) => s.trim()).filter(Boolean),
      weakPoints: draft.weakPoints.map((s) => s.trim()).filter(Boolean),
      parentTips: draft.companionshipTips.map((s) => s.trim()).filter(Boolean),
    };

    try {
      let targetReportId = activeReport?.id ?? "";
      if (!targetReportId) {
        const generated = await generateParentWeeklyReportApi(activeChild.studentId, {});
        targetReportId = generated.report.id;
      }

      const res = await updateParentWeeklyReportApi(
        activeChild.studentId,
        targetReportId,
        payload,
      );
      const updated = [res.report, ...reports.filter((r) => r.id !== res.report.id)];
      onReportsChanged?.(updated);
      setSelectedReportId(res.report.id);
      toast.success("已保存本周学习周报");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存本周学习周报失败，请稍后重试");
      throw err;
    }
  };

  const weeklyReportDraftShell = (
    <InlineStructuredDraftShell<ParentWeeklyReportDraft>
      key={`parent-weekly-draft-${activeChild.studentId}`}
      title="AI 本周学习周报草稿"
      description="可按家庭观察微调本周亮点、待关注薄弱项与 3 条下周家庭陪伴建议，确认后保存或分享"
      triggerLabel="AI 生成本周学习周报"
      confirmLabel="确认保存周报"
      loadingLabel={`正在为 ${activeChild.displayName} 汇总本周学习周报草稿...`}
      seed={`parent-weekly-draft-${activeChild.studentId}`}
      testIdPrefix="parent-weekly-report-draft"
      hideTriggerWhenIdle
      externalTriggerNonce={weeklyDraftNonce}
      onGenerate={handleGenerateWeeklyDraft}
      onConfirm={handleConfirmWeeklyDraft}
      extraDraftActions={(draft) => (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="parent-weekly-draft-share-btn"
          onClick={() => void handleShareWeeklyDraft(draft)}
        >
          <Share2 className="size-3.5" />
          <span>分享周报</span>
        </Button>
      )}
      renderDraft={(draft, updateDraft) => (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="parent-draft-title" className="text-xs font-bold text-ink">
                周报标题
              </Label>
              <Input
                id="parent-draft-title"
                value={draft.title}
                onChange={(e) => updateDraft((prev) => ({ ...prev, title: e.target.value }))}
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="parent-draft-summary" className="text-xs font-bold text-ink">
                本周温暖总评
              </Label>
              <Input
                id="parent-draft-summary"
                value={draft.summary}
                onChange={(e) => updateDraft((prev) => ({ ...prev, summary: e.target.value }))}
                className="h-8 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* 本周亮点 */}
            <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
              <div className="flex items-center justify-between">
                <span className="font-hand text-sm font-bold text-ink">本周亮点</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    updateDraft((prev) => ({
                      ...prev,
                      highlights: [...prev.highlights, ""],
                    }))
                  }
                >
                  <Plus className="size-3.5" />
                  <span>添一条</span>
                </Button>
              </div>
              {draft.highlights.map((item, idx) => (
                <div key={`hl-${idx}`} className="flex items-center gap-1.5">
                  <Input
                    value={item}
                    placeholder={`亮点 ${idx + 1}`}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        highlights: prev.highlights.map((h, i) => (i === idx ? e.target.value : h)),
                      }))
                    }
                    className="h-8 flex-1 text-xs"
                  />
                  {draft.highlights.length > 1 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label="移除该亮点"
                      className="min-h-9 min-w-9 px-2 text-ink-muted hover:text-red sm:min-h-0 sm:min-w-0 sm:h-7"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          highlights: prev.highlights.filter((_, i) => i !== idx),
                        }))
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>

            {/* 待关注薄弱项 */}
            <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
              <div className="flex items-center justify-between">
                <span className="font-hand text-sm font-bold text-ink">待关注薄弱项</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    updateDraft((prev) => ({
                      ...prev,
                      weakPoints: [...prev.weakPoints, ""],
                    }))
                  }
                >
                  <Plus className="size-3.5" />
                  <span>添一条</span>
                </Button>
              </div>
              {draft.weakPoints.map((item, idx) => (
                <div key={`wp-${idx}`} className="flex items-center gap-1.5">
                  <Input
                    value={item}
                    placeholder={`待关注方向 ${idx + 1}`}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        weakPoints: prev.weakPoints.map((w, i) => (i === idx ? e.target.value : w)),
                      }))
                    }
                    className="h-8 flex-1 text-xs"
                  />
                  {draft.weakPoints.length > 1 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label="移除该薄弱项"
                      className="min-h-9 min-w-9 px-2 text-ink-muted hover:text-red sm:min-h-0 sm:min-w-0 sm:h-7"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          weakPoints: prev.weakPoints.filter((_, i) => i !== idx),
                        }))
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>

          {/* 下周家庭陪伴建议 3 条 */}
          <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
            <span className="font-hand text-sm font-bold text-ink">下周家庭陪伴建议（3 条）</span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {draft.companionshipTips.map((tip, idx) => (
                <div key={`tip-${idx}`} className="space-y-1">
                  <Label htmlFor={`parent-draft-tip-${idx}`} className="text-xs text-ink-muted">
                    陪伴建议 {idx + 1}
                  </Label>
                  <Textarea
                    id={`parent-draft-tip-${idx}`}
                    rows={3}
                    value={tip}
                    onChange={(e) =>
                      updateDraft((prev) => {
                        const nextTips: [string, string, string] = [...prev.companionshipTips] as [
                          string,
                          string,
                          string,
                        ];
                        nextTips[idx] = e.target.value;
                        return { ...prev, companionshipTips: nextTips };
                      })
                    }
                    className="text-xs"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    />
  );

  const reportsErrorBanner = reportsError ? (
    <Alert
      variant="destructive"
      seed={`parent-reports-error-${activeChild.studentId}`}
      data-testid="parent-reports-error-alert"
      className="print:hidden"
    >
      <AlertCircle className="size-4" />
      <AlertTitle>成长周报暂时未能加载</AlertTitle>
      <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
        <span>{reportsError}</span>
        {onRetryReports ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="parent-reports-retry-btn"
            onClick={onRetryReports}
          >
            <RefreshCw className="size-3.5" />
            <span>重新加载</span>
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  ) : null;

  const m = activeReport?.metricsSnapshot;
  const attendancePct = resolveWeeklyAttendancePct(m);
  const completionPct = resolveWeeklyCompletionPct(m);
  const mistakePct = resolveWeeklyMistakePct(m);
  const prevPeriod = m?.previousPeriod;
  const prevMistakePct = resolveWeeklyMistakePct(prevPeriod);
  const mistakeWowDelta =
    mistakePct !== null && prevMistakePct !== null ? mistakePct - prevMistakePct : null;

  const recentReports = useMemo(() => reports.slice(0, 5), [reports]);
  const quickSwitchReports = useMemo(() => {
    if (!activeReport) return recentReports;
    if (recentReports.some((r) => r.id === activeReport.id)) {
      return recentReports;
    }
    return [...recentReports, activeReport];
  }, [activeReport, recentReports]);

  return (
    <div className="flex flex-col gap-4 sm:gap-6" data-parent-view="weekly-report">
      <Tabs
        value={activeSubtab}
        onValueChange={(val) => setActiveSubtab(val as "weekly" | "term-cards")}
        className="w-full space-y-4 sm:space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <TabsList layout="scroll" data-testid="parent-weekly-report-subtabs">
            <TabsTrigger
              value="weekly"
              data-testid="parent-weekly-tab-weekly"
              className="gap-1.5 whitespace-nowrap"
            >
              <BookOpenCheck className="size-4 text-green" />
              <span>成长周报</span>
            </TabsTrigger>
            <TabsTrigger
              value="term-cards"
              data-testid="parent-weekly-tab-term-cards"
              className="gap-1.5 whitespace-nowrap"
            >
              <Award className="size-4 text-marker" />
              <span>学期报告单归档</span>
              {unackedTermCardCount > 0 ? (
                <Badge
                  variant="secondary"
                  className="ll-num px-1.5 py-0 text-xs tabular-nums"
                  data-testid="parent-weekly-tab-term-cards-badge"
                >
                  {unackedTermCardCount}
                </Badge>
              ) : null}
            </TabsTrigger>
          </TabsList>

          {activeSubtab === "weekly" ? (
            <div className="flex flex-wrap items-center gap-2">
              {activeReport ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="weekly-report-wechat-share-btn"
                    onClick={() =>
                      setShareTarget({
                        resourceType: "weekly_report",
                        resourceId: activeReport.id,
                        title: activeReport.title || `${activeChild.displayName}的成长周报`,
                        body: activeReport.summary,
                        studentName: activeChild.displayName,
                        periodLabel: `${formatShortDay(activeReport.weekStart)} ~ ${formatShortDay(activeReport.weekEnd)}`,
                      })
                    }
                  >
                    <Share2 className="size-4" />
                    <span>转发微信群</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="hidden sm:inline-flex"
                    onClick={handlePrint}
                  >
                    <Printer className="size-4" />
                    <span>打印留念</span>
                  </Button>
                </>
              ) : null}
              {autoSchedulePopover}
            </div>
          ) : null}
        </div>

        <TabsContent value="weekly" className="mt-0 space-y-4 sm:space-y-6">
          {reportsErrorBanner}

          {!activeReport ? (
            <>
              {weeklyReportDraftShell}
              {!reportsError ? (
                <Paper stock="paper" rules="none" seed="parent-report-empty-sheet" className="p-6 sm:p-8">
                  <Empty>
                    <EmptyMedia doodle="sprout" size={78} seed="parent-report-empty-doodle" />
                    <EmptyHeader>
                      <EmptyTitle>{activeChild.displayName} 尚未生成成长周报</EmptyTitle>
                      <EmptyDescription>
                        系统将按自动周报计划定期汇总本周出勤、作业与课堂闪光点；您也可立即手动印制第一封成长周报。
                      </EmptyDescription>
                    </EmptyHeader>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Button
                        type="button"
                        disabled={generating}
                        data-testid="weekly-report-empty-generate-btn"
                        onClick={() => void handleGenerateReport()}
                      >
                        <Sparkles className="size-4" />
                        <span>{generating ? "正在印制周报..." : "生成本周周报"}</span>
                      </Button>
                    </div>
                  </Empty>
                </Paper>
              ) : null}
            </>
          ) : (
            <>
              {/* 历史周报期次切换条（自动优先零点击直读最新一期，超过 5 期支持展开全量归档） */}
              <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 print:hidden">
                {reports.length > 1 ? (
                  <ScrollCueContainer
                    direction="horizontal"
                    showHorizontalHint
                    hintLabel="左右滑动切换周次"
                    className="min-w-0 max-w-full flex-1"
                  >
                    <Tabs
                      value={activeReport.id}
                      onValueChange={(val) => setSelectedReportId(val)}
                      className="w-max"
                    >
                      <TabsList>
                        {quickSwitchReports.map((rep) => (
                          <TabsTrigger
                            key={rep.id}
                            value={rep.id}
                            className="ll-num whitespace-nowrap text-xs tabular-nums"
                          >
                            {formatWeeklyReportCompactPeriod(rep.weekStart, rep.weekEnd)}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  </ScrollCueContainer>
                ) : (
                  <Badge variant="outline" className="font-hand text-xs whitespace-nowrap">
                    <span className="hidden sm:inline">当前期次：</span>
                    <span className="ll-num whitespace-nowrap tabular-nums">
                      {formatWeeklyReportFullPeriod(activeReport.weekStart, activeReport.weekEnd)}
                    </span>
                  </Badge>
                )}

                {reports.length > 5 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="weekly-report-all-history-trigger"
                    onClick={() => setAllHistoryOpen(true)}
                    className="min-h-9 shrink-0 gap-1.5 whitespace-nowrap sm:min-h-0"
                  >
                    <History className="size-3.5 text-ink-muted" />
                    <span>全部历史（共 {reports.length} 期）</span>
                  </Button>
                ) : null}
              </div>

              {/* 原位 AI 结构化周报草稿区（无聊天气泡） */}
              {weeklyReportDraftShell}

              {/* 素纸质感周报正文 */}
              <Paper
                stock="paper"
                rules="none"
                seed={`weekly-report-letter-${activeReport.id}`}
                data-testid="weekly-report-paper"
                className="space-y-5 py-5 pr-4 pl-7 sm:space-y-6 sm:py-8 sm:pr-8 sm:pl-12 print:shadow-none"
              >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs leading-relaxed text-ink-muted" data-testid="weekly-report-subtitle">
              家校成长周报 · {activeChild.displayName}（{activeChild.className}）·{" "}
              <span className="ll-num whitespace-nowrap tabular-nums">
                {formatWeeklyReportSubtitlePeriod(
                  activeReport.weekStart,
                  activeReport.weekEnd,
                  activeReport.createdAt,
                )}
              </span>
            </p>
            <h2
              data-testid="weekly-report-title"
              className="font-hand text-2xl font-bold text-ink sm:text-3xl"
            >
              {formatWeeklyReportTitle(
                activeReport.title,
                activeReport.weekStart,
                activeReport.weekEnd,
              )}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="parent-ai-weekly-draft-btn"
              onClick={() => setWeeklyDraftNonce((n) => n + 1)}
              className="min-h-9 print:hidden sm:min-h-0"
            >
              <Pencil className="size-3.5 text-marker" />
              <span>微调编辑</span>
            </Button>
            <Seal
              variant="scallop"
              text={isEn ? "WEEK" : "周报"}
              tone="green"
              size={46}
              seed={`report-seal-${activeReport.id}`}
              decorative
            />
            <Stamp
              text={isEn ? "PRINTED" : "已归档"}
              shape="rect"
              ink="ink-you"
              w={82}
              h={28}
              tilt={-2}
              seed={`report-stamp-${activeReport.id}`}
            />
          </div>
        </div>

        <p className="text-sm leading-relaxed text-ink-soft sm:text-base">{activeReport.summary}</p>

        <Separator />

        {/* 4 项核心指标 IndexCard（无装订孔遮挡，保留清晰底部留白） */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <IndexCard
            seed="report-kpi-1"
            rules="none"
            data-testid="weekly-report-kpi-attendance"
            className="min-h-0 max-w-none pb-4"
          >
            <IndexCardHeader className="h-auto pt-4 pb-1">
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <CalendarHeart className="size-3.5 text-green" />
                <span>本周出勤节奏</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {attendancePct !== null ? `${attendancePct}%` : "—"}
            </IndexCardContent>
            <IndexCardFooter className="ll-num pt-1 text-xs leading-normal tabular-nums text-ink-muted">
              {attendancePct !== null
                ? `准时 ${m?.presentCount ?? 0} · 请假 ${m?.excusedCount ?? 0}`
                : "本周暂无考勤记录"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard
            seed="report-kpi-2"
            rules="none"
            data-testid="weekly-report-kpi-completion"
            className="min-h-0 max-w-none pb-4"
          >
            <IndexCardHeader className="h-auto pt-4 pb-1">
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <BookOpenCheck className="size-3.5 text-ink-you" />
                <span>作业完成度</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {completionPct !== null ? `${completionPct}%` : "—"}
            </IndexCardContent>
            <IndexCardFooter className="ll-num pt-1 text-xs leading-normal tabular-nums text-ink-muted">
              {m && m.totalAssignments > 0
                ? `已完成 ${m.completedAssignments}/${m.totalAssignments} 份`
                : "本周暂无布置作业"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard
            seed="report-kpi-3"
            rules="none"
            data-testid="weekly-report-kpi-mistakes"
            className="min-h-0 max-w-none pb-4"
          >
            <IndexCardHeader className="h-auto pt-4 pb-1">
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <TrendingUp className="size-3.5 text-marker" />
                <span>错题巩固率</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="flex flex-wrap items-baseline gap-2">
              <span className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
                {mistakePct !== null ? `${mistakePct}%` : "—"}
              </span>
              {mistakeWowDelta !== null ? (
                <Badge
                  variant={mistakeWowDelta > 0 ? "secondary" : "outline"}
                  data-testid="weekly-report-mistake-wow"
                  className={`ll-num text-xs tabular-nums ${
                    mistakeWowDelta > 0
                      ? "text-green"
                      : mistakeWowDelta < 0
                        ? "text-ink-soft"
                        : "text-ink-muted"
                  }`}
                >
                  {mistakeWowDelta > 0
                    ? `较上周 +${mistakeWowDelta}%`
                    : mistakeWowDelta < 0
                      ? `较上周 ${mistakeWowDelta}%`
                      : "与上周持平"}
                </Badge>
              ) : null}
            </IndexCardContent>
            <IndexCardFooter className="ll-num pt-1 text-xs leading-normal tabular-nums text-ink-muted">
              {m && m.totalMistakes > 0
                ? `已掌握 ${m.masteredMistakes} · 复习中 ${m.reviewingMistakes ?? 0}`
                : "本周暂无新增错题"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard
            seed="report-kpi-4"
            rules="none"
            data-testid="weekly-report-kpi-highlights"
            className="min-h-0 max-w-none pb-4"
          >
            <IndexCardHeader className="h-auto pt-4 pb-1">
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Sparkles className="size-3.5 text-green" />
                <span>本周亮点记录</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {activeReport.highlights.length} 条
            </IndexCardContent>
            <IndexCardFooter className="ll-num pt-1 text-xs leading-normal tabular-nums text-ink-muted">
              习惯建议 {activeReport.studyHabits.length} 条
            </IndexCardFooter>
          </IndexCard>
        </div>

        {/* 多周成长趋势图表（Looseleaf 原生 ChartContainer，三曲线 + 分科参与节奏） */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <IndexCard seed="report-trend-chart" rules="none" className="h-full max-w-none">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  多周出勤、作业与错题巩固趋势
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent>
                {hasTrendPoints ? (
                  <ChartContainer
                    config={GROWTH_CHART_CONFIG}
                    data-testid="weekly-report-trend-chart"
                    className="h-64 w-full"
                  >
                    <ChartLegend verticalAlign="top" />
                    <LineChart
                      data={trendData}
                      xKey="week"
                      series={["attendancePct", "completionPct", "mistakePct"]}
                      yDomain={[0, 100]}
                      showGrid
                      label="多周出勤、作业与错题巩固趋势"
                    />
                    <ChartTooltip />
                  </ChartContainer>
                ) : (
                  <div
                    className="flex h-56 items-center justify-center p-4"
                    data-testid="weekly-report-trend-empty"
                  >
                    <Empty>
                      <EmptyMedia doodle="sun" size={68} seed="parent-report-trend-empty-doodle" />
                      <EmptyHeader>
                        <EmptyTitle>等待更多周次形成成长趋势</EmptyTitle>
                        <EmptyDescription>
                          积累 2 期及以上成长周报后，将在此自动绘制多周出勤、作业与错题巩固趋势曲线，无需手动操作。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                )}
              </IndexCardContent>
            </IndexCard>
          </div>

          <div className="lg:col-span-5">
            <IndexCard seed="report-subject-chart" rules="none" className="h-full max-w-none">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  各学科参与节奏
                </IndexCardTitle>
                {m && m.totalAssignments > 0 ? (
                  <span className="ll-num shrink-0 text-xs tabular-nums text-ink-muted">
                    本周作业 {m.completedAssignments}/{m.totalAssignments} 份
                  </span>
                ) : null}
              </IndexCardHeader>
              <IndexCardContent>
                {subjectChartData.length > 0 ? (
                  <ChartContainer config={SUBJECT_CHART_CONFIG} className="h-64 w-full">
                    <BarChart
                      data={subjectChartData}
                      xKey="subject"
                      series={["completionPct"]}
                      yDomain={[0, 100]}
                      showValues
                      showGrid
                      label="各学科作业完成率"
                    />
                    <ChartTooltip />
                  </ChartContainer>
                ) : (
                  <div
                    className="flex min-h-56 items-center justify-center px-3 py-4"
                    data-testid="weekly-report-subject-empty"
                  >
                    <Empty className="py-2">
                      <EmptyMedia doodle="sprout" size={52} seed="parent-report-subject-empty-doodle" />
                      <EmptyHeader>
                        <EmptyTitle>本周暂无分科作业统计</EmptyTitle>
                        <EmptyDescription>
                          孩子完成本周各科作业或测验后，将在此自动汇总各学科真实进度，无需手动操作。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                )}
              </IndexCardContent>
            </IndexCard>
          </div>
        </div>

        {/* 老师温暖评语（Quote）+ 家庭陪伴建议（Callout + 清单） */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-6">
            <Quote>
              <QuoteText size="sm" tone="green" seed={`report-quote-${activeReport.id}`}>
                {activeReport.highlights[0] ||
                  `${activeChild.displayName} 本周学习状态稳步向前，课堂参与积极，值得肯定！`}
              </QuoteText>
              <QuoteAttribution>班主任与 AI 伴学观察</QuoteAttribution>
            </Quote>

            {activeReport.highlights.length > 0 ? (
              <div className="space-y-2">
                <h3 className="font-hand text-lg font-bold text-ink">本周进步亮点</h3>
                <ul className="space-y-1.5 text-sm text-ink-soft">
                  {activeReport.highlights.map((h, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {activeReport.weakPoints.length > 0 ? (
              <div className="space-y-2">
                <h3 className="font-hand text-lg font-bold text-ink">可温和巩固的方向</h3>
                <ul className="space-y-1.5 text-sm text-ink-soft">
                  {activeReport.weakPoints.map((wp, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="mt-1 size-1.5 shrink-0 rounded-full bg-marker" />
                      <span>{wp}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="space-y-4 lg:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="shrink-0 font-hand text-lg font-bold text-ink">家庭陪伴行动清单</h3>
              <Callout
                direction="left"
                tone="blue"
                arrow={false}
                seed="report-tips-callout"
                className="shrink-0 whitespace-nowrap [&_[data-slot=callout-text]]:max-w-none"
              >
                今晚花 10 分钟轻松聊聊
              </Callout>
            </div>

            {m?.parentActionItems && m.parentActionItems.length > 0 ? (
              <div className="space-y-3">
                <div className="space-y-2.5">
                  {m.parentActionItems.map((action) => {
                    const checked = checkedActionIds.includes(action.id);
                    return (
                      <Paper
                        key={action.id}
                        stock="slip"
                        seed={`report-action-${action.id}`}
                        className="flex items-start gap-3 p-3.5"
                      >
                        <Checkbox
                          id={`checklist-${action.id}`}
                          checked={checked}
                          onCheckedChange={() => void handleToggleChecklist(action.id)}
                          className="mt-0.5"
                        />
                        <label
                          htmlFor={`checklist-${action.id}`}
                          className="min-w-0 flex-1 cursor-pointer space-y-1"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`font-hand text-sm font-bold ${
                                checked ? "text-ink-muted line-through" : "text-ink"
                              }`}
                            >
                              {action.title}
                            </span>
                            <Badge variant="outline" className="text-xs">
                              约 {action.durationMinutes} 分钟
                            </Badge>
                          </div>
                          <p className="text-xs leading-relaxed text-ink-soft">
                            开场白参考：「{action.openingScript}」
                          </p>
                        </label>
                      </Paper>
                    );
                  })}
                </div>
                {activeReport.parentTips.length > 0 ? (
                  <div className="space-y-2 pt-1" data-testid="weekly-report-parent-tips">
                    <p className="font-hand text-sm font-bold text-ink">家长陪伴建议备注</p>
                    {activeReport.parentTips.map((tip, idx) => (
                      <Paper
                        key={idx}
                        stock="slip"
                        seed={`report-tip-${idx}`}
                        className="p-3 text-sm text-ink-soft"
                      >
                        {tip}
                      </Paper>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2" data-testid="weekly-report-parent-tips">
                {activeReport.parentTips.map((tip, idx) => (
                  <Paper key={idx} stock="slip" seed={`report-tip-${idx}`} className="p-3 text-sm text-ink-soft">
                    {tip}
                  </Paper>
                ))}
              </div>
            )}
          </div>
        </div>
              </Paper>
            </>
          )}
        </TabsContent>

        <TabsContent value="term-cards" className="mt-0">
          <ParentTermReportCardSection
            studentId={activeChild.studentId}
            studentName={activeChild.displayName}
            onUnreadCountChange={setUnackedTermCardCount}
          />
        </TabsContent>
      </Tabs>

      <Dialog open={allHistoryOpen} onOpenChange={setAllHistoryOpen}>
        <DialogContent
          data-testid="weekly-report-all-history-dialog"
          seed={`weekly-report-history-dialog-${activeChild.studentId}`}
          className="sm:max-w-2xl"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <History className="size-4 text-green" />
              <span>全部历史成长周报（共 {reports.length} 期）</span>
            </DialogTitle>
            <DialogDescription>
              点击任意期次即可在主工作区切换查看 {activeChild.displayName} 的完整成长周报记录。
            </DialogDescription>
          </DialogHeader>
          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            className="max-h-[65vh]"
            viewportClassName="space-y-2 pr-0.5"
          >
            {reports.map((rep, idx) => {
              const isSelected = activeReport?.id === rep.id;
              const repAtt = resolveWeeklyAttendancePct(rep.metricsSnapshot);
              const repComp = resolveWeeklyCompletionPct(rep.metricsSnapshot);
              const repMistake = resolveWeeklyMistakePct(rep.metricsSnapshot);
              return (
                <button
                  key={rep.id}
                  type="button"
                  data-testid={`weekly-report-history-item-${rep.id}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => {
                    setSelectedReportId(rep.id);
                    setAllHistoryOpen(false);
                  }}
                  className={`flex w-full flex-col gap-1.5 rounded-md border p-3.5 text-left transition-colors ${
                    isSelected
                      ? "border-marker bg-slip shadow-xs"
                      : "border-line-soft bg-paper/75 hover:border-line hover:bg-slip/60"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="ll-num text-xs font-semibold tabular-nums text-ink-muted">
                      第 {reports.length - idx} 期 ·{" "}
                      {formatWeeklyReportFullPeriod(rep.weekStart, rep.weekEnd)}
                    </span>
                    {isSelected ? (
                      <Badge variant="secondary" className="text-xs">
                        当前查看
                      </Badge>
                    ) : null}
                  </div>
                  <div className="font-hand text-base font-bold text-ink">
                    {formatWeeklyReportTitle(rep.title, rep.weekStart, rep.weekEnd)}
                  </div>
                  <div className="ll-num flex flex-wrap items-center gap-3 text-xs tabular-nums text-ink-muted">
                    <span>出勤 {repAtt !== null ? `${repAtt}%` : "—"}</span>
                    <span>作业 {repComp !== null ? `${repComp}%` : "—"}</span>
                    <span>错题巩固 {repMistake !== null ? `${repMistake}%` : "—"}</span>
                  </div>
                </button>
              );
            })}
          </ScrollCueContainer>
        </DialogContent>
      </Dialog>

      <ShareLinkDialog
        open={Boolean(shareTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setShareTarget(null);
        }}
        target={shareTarget}
      />
    </div>
  );
}
