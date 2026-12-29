import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpenCheck,
  CalendarClock,
  CalendarHeart,
  CheckCircle2,
  Loader2,
  Pencil,
  Play,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Settings2,
  Share2,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
} from "lucide-react";
import type {
  AgentWorkflowItem,
  LinkedChildSummary,
  UpdateParentWeeklyReportRequest,
} from "@shared/types";
import {
  cancelAgentRunApi,
  createAgentWorkflowApi,
  deleteAgentWorkflowApi,
  generateParentWeeklyReportApi,
  getBrowserTimezone,
  listAgentWorkflowsApi,
  toggleAgentWorkflowApi,
  triggerAgentWorkflowApi,
  updateAgentWorkflowApi,
  updateParentWeeklyReportApi,
  updateParentWeeklyReportChecklist,
  type ParentWeeklyReportWithChecklist,
} from "@/api";
import { useI18n } from "@/core";
import { normalizePercentage0To100 } from "@/lib/parent-hub";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { BarChart, ChartContainer, LineChart, type ChartConfig } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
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

export interface ParentWeeklyReportViewProps {
  activeChild: LinkedChildSummary;
  classId?: string | null;
  reports: ParentWeeklyReportWithChecklist[];
  reportsError?: string | null;
  onRetryReports?: () => void;
  onReportsChanged?: (reports: ParentWeeklyReportWithChecklist[]) => void;
  defaultAutoSettingsOpen?: boolean;
}

const GROWTH_CHART_CONFIG = {
  attendancePct: { label: "出勤率 (%)", color: "var(--ll-green)" },
  completionPct: { label: "作业完成 (%)", color: "var(--ll-ink-you)" },
} satisfies ChartConfig;

const SUBJECT_CHART_CONFIG = {
  completionPct: { label: "学科完成率 (%)", color: "var(--ll-marker)" },
} satisfies ChartConfig;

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
  const startDay = formatShortDay(weekStart);
  const endDay = formatShortDay(weekEnd);
  const period = startDay === endDay ? startDay : `${startDay} ~ ${endDay}`;
  const createdDay = createdAt ? formatShortDay(createdAt) : "";
  if (createdDay && createdDay !== "—" && createdDay !== endDay) {
    return `${period} · 生成于 ${createdDay}`;
  }
  return period;
}

export type AutoWeeklyReportMode = "friday" | "sunday" | "off";
export type AutoWorkflowLoadStatus = "loading" | "loaded" | "error";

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

export function ParentWeeklyReportView({
  activeChild,
  classId,
  reports,
  reportsError,
  onRetryReports,
  onReportsChanged,
  defaultAutoSettingsOpen = false,
}: ParentWeeklyReportViewProps) {
  const { locale } = useI18n();
  const autoCopy = locale === "en" ? AUTO_REPORT_COPY.en : AUTO_REPORT_COPY["zh-CN"];
  const { guardWrite } = useRoleSandboxWriteGuard("家长");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareLinkDialogTarget | null>(null);
  const [checklistOverrides, setChecklistOverrides] = useState<Record<string, string[]>>({});
  const [autoWorkflow, setAutoWorkflow] = useState<AgentWorkflowItem | null>(null);
  const [childCustomWorkflows, setChildCustomWorkflows] = useState<AgentWorkflowItem[]>([]);
  const [autoPromptDraft, setAutoPromptDraft] = useState("");
  const [savingAutoPrompt, setSavingAutoPrompt] = useState(false);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customWfName, setCustomWfName] = useState("");
  const [customWfPrompt, setCustomWfPrompt] = useState("");
  const [customWfCron, setCustomWfCron] = useState("0 19 * * 5");
  const [creatingCustomWf, setCreatingCustomWf] = useState(false);
  const [busyCustomWfId, setBusyCustomWfId] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [deleteWorkflowTarget, setDeleteWorkflowTarget] = useState<AgentWorkflowItem | null>(null);
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null);
  const [autoWorkflowStatus, setAutoWorkflowStatus] = useState<AutoWorkflowLoadStatus>("loading");
  const [autoWorkflowRetryNonce, setAutoWorkflowRetryNonce] = useState(0);
  const [savingAutoMode, setSavingAutoMode] = useState(false);
  const [weeklyDraftNonce, setWeeklyDraftNonce] = useState(0);
  const [autoSettingsOpen, setAutoSettingsOpen] = useState(defaultAutoSettingsOpen);
  const autoSettingsRef = useRef<HTMLDivElement | null>(null);
  const prevStudentIdRef = useRef(activeChild.studentId);

  useEffect(() => {
    setSelectedReportId(null);
    setChecklistOverrides({});
    setWeeklyDraftNonce(0);
    setCustomFormOpen(false);
    if (prevStudentIdRef.current !== activeChild.studentId) {
      prevStudentIdRef.current = activeChild.studentId;
      setAutoSettingsOpen(false);
    }
  }, [activeChild.studentId]);

  useEffect(() => {
    if (!autoSettingsOpen || typeof document === "undefined") return;
    const handlePointerDown = (event: MouseEvent) => {
      if (deleteWorkflowTarget) return;
      const target = event.target as Node | null;
      if (autoSettingsRef.current && target && !autoSettingsRef.current.contains(target)) {
        setAutoSettingsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleteWorkflowTarget) {
        setAutoSettingsOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [autoSettingsOpen, deleteWorkflowTarget]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setAutoWorkflow(null);
    setChildCustomWorkflows([]);
    setAutoPromptDraft("");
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
        setAutoPromptDraft(matched?.customPrompt ?? "");
        setChildCustomWorkflows(
          allWorkflows.filter(
            (wf) =>
              wf.templateType === "custom_prompt" &&
              wf.studentId === activeChild.studentId,
          ),
        );
        setAutoWorkflowStatus("loaded");
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setAutoWorkflow(null);
        setChildCustomWorkflows([]);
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

  const handleSaveAutoPrompt = async () => {
    if (savingAutoPrompt || autoWorkflowStatus !== "loaded") return;
    if (!guardWrite("保存自动周报补充关注点")) return;
    const trimmedPrompt = autoPromptDraft.trim().slice(0, 1000);
    setSavingAutoPrompt(true);
    try {
      if (autoWorkflow) {
        const res = await updateAgentWorkflowApi(autoWorkflow.id, {
          customPrompt: trimmedPrompt,
        });
        setAutoWorkflow(res.workflow);
        setAutoPromptDraft(res.workflow.customPrompt);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: "parent_weekly_growth_brief",
          studentId: activeChild.studentId,
          cronExpr: AUTO_WEEKLY_REPORT_CRON.friday,
          timezone: getBrowserTimezone(),
          customPrompt: trimmedPrompt,
          enabled: false,
        });
        setAutoWorkflow(res.workflow);
        setAutoPromptDraft(res.workflow.customPrompt);
      }
      toast.success("已保存自动周报补充要求");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存补充要求失败");
    } finally {
      setSavingAutoPrompt(false);
    }
  };

  const handleCreateChildCustomWorkflow = async () => {
    if (creatingCustomWf) return;
    if (!guardWrite("新建孩子自定义定时计划")) return;
    const name = customWfName.trim();
    const prompt = customWfPrompt.trim();
    if (!name || !prompt) {
      toast.error("请填写计划名称与自然语言执行指令");
      return;
    }
    setCreatingCustomWf(true);
    try {
      const res = await createAgentWorkflowApi({
        templateType: "custom_prompt",
        studentId: activeChild.studentId,
        name: name.slice(0, 120),
        customPrompt: prompt.slice(0, 1000),
        cronExpr: customWfCron,
        timezone: getBrowserTimezone(),
        enabled: true,
      });
      setChildCustomWorkflows((prev) => [res.workflow, ...prev]);
      setCustomWfName("");
      setCustomWfPrompt("");
      setCustomFormOpen(false);
      toast.success(`已创建定时计划「${res.workflow.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建自定义计划失败");
    } finally {
      setCreatingCustomWf(false);
    }
  };

  const handleToggleChildCustomWorkflow = async (wf: AgentWorkflowItem, enabled: boolean) => {
    if (!guardWrite(`${enabled ? "启用" : "停用"}定时计划「${wf.name}」`)) return;
    setBusyCustomWfId(wf.id);
    try {
      const res = await toggleAgentWorkflowApi(wf.id, enabled);
      setChildCustomWorkflows((prev) =>
        prev.map((item) => (item.id === wf.id ? res.workflow : item)),
      );
      toast.success(enabled ? `已开启「${wf.name}」` : `已暂停「${wf.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新计划状态失败");
    } finally {
      setBusyCustomWfId(null);
    }
  };

  const handleTriggerChildCustomWorkflow = async (wf: AgentWorkflowItem) => {
    if (!guardWrite(`立即运行「${wf.name}」`)) return;
    setBusyCustomWfId(wf.id);
    try {
      const res = await triggerAgentWorkflowApi(wf.id);
      setChildCustomWorkflows((prev) =>
        prev.map((item) => (item.id === wf.id ? res.workflow : item)),
      );
      toast.success(`已触发「${wf.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "立即运行失败");
    } finally {
      setBusyCustomWfId(null);
    }
  };

  const handleCancelParentWorkflowRun = async (wf: AgentWorkflowItem, runId: string) => {
    if (!guardWrite(`中止「${wf.name}」运行`)) return;
    setCancellingRunId(runId);
    try {
      await cancelAgentRunApi(runId);
      if (autoWorkflow?.id === wf.id) {
        setAutoWorkflow((prev) => (prev ? { ...prev, lastRunStatus: "cancelled" } : prev));
      }
      setChildCustomWorkflows((prev) =>
        prev.map((item) =>
          item.id === wf.id ? { ...item, lastRunStatus: "cancelled" } : item,
        ),
      );
      toast.success(`已中止「${wf.name}」当前运行`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "中止运行失败");
    } finally {
      setCancellingRunId(null);
    }
  };

  const handleConfirmDeleteParentWorkflow = async () => {
    if (!deleteWorkflowTarget) return;
    if (!guardWrite(`删除定时计划「${deleteWorkflowTarget.name}」`)) return;
    const target = deleteWorkflowTarget;
    setDeletingWorkflowId(target.id);
    try {
      await deleteAgentWorkflowApi(target.id);
      if (autoWorkflow?.id === target.id) {
        setAutoWorkflow(null);
        setAutoPromptDraft("");
      }
      setChildCustomWorkflows((prev) => prev.filter((item) => item.id !== target.id));
      setDeleteWorkflowTarget(null);
      toast.success(`已删除定时计划「${target.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除定时计划失败");
    } finally {
      setDeletingWorkflowId(null);
    }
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
        <span className="whitespace-nowrap">自动周报：{autoShortStatus}</span>
      </Button>

      {autoSettingsOpen ? (
        <Paper
          stock="slip"
          seed={`weekly-report-auto-bar-${activeChild.studentId}`}
          role="dialog"
          aria-label={autoCopy.title}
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

          {autoWorkflowStatus === "loaded" ? (
            <div className="space-y-3 border-t border-line-soft pt-3">
              {/* 周报补充要求（customPrompt） */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">补充关注点（可选）</span>
                  <span className="text-ink-muted">{autoPromptDraft.length}/1000</span>
                </div>
                <Textarea
                  rows={2}
                  maxLength={1000}
                  data-testid="weekly-report-auto-prompt-input"
                  value={autoPromptDraft}
                  disabled={savingAutoPrompt}
                  placeholder="例如：请重点汇总本周数学错题与英语阅读作业完成情况"
                  onChange={(e) => setAutoPromptDraft(e.target.value)}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {autoWorkflow &&
                    (autoWorkflow.lastRunStatus === "queued" ||
                      autoWorkflow.lastRunStatus === "running") &&
                    autoWorkflow.lastRunId ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="text-red hover:text-red"
                        disabled={cancellingRunId === autoWorkflow.lastRunId}
                        data-testid="weekly-report-auto-cancel-run-btn"
                        onClick={() =>
                          void handleCancelParentWorkflowRun(autoWorkflow, autoWorkflow.lastRunId!)
                        }
                      >
                        <Square className="size-3" />
                        <span>中止运行</span>
                      </Button>
                    ) : null}
                    {autoWorkflow ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="text-red hover:text-red"
                        disabled={deletingWorkflowId === autoWorkflow.id}
                        data-testid="weekly-report-auto-delete-btn"
                        onClick={() => setDeleteWorkflowTarget(autoWorkflow)}
                      >
                        <Trash2 className="size-3" />
                        <span>删除计划</span>
                      </Button>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={savingAutoPrompt}
                    data-testid="weekly-report-auto-save-prompt"
                    onClick={() => void handleSaveAutoPrompt()}
                  >
                    {savingAutoPrompt ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Save className="size-3" />
                    )}
                    <span>保存补充要求</span>
                  </Button>
                </div>
              </div>

              {/* 家长自定义定时伴学计划 */}
              <div className="space-y-2 border-t border-line-soft pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink">
                    自定义伴学计划（{childCustomWorkflows.length}）
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid="parent-custom-workflow-toggle-form"
                    onClick={() => setCustomFormOpen((prev) => !prev)}
                  >
                    <Plus className="size-3" />
                    <span>{customFormOpen ? "收起" : "新建计划"}</span>
                  </Button>
                </div>

                {customFormOpen ? (
                  <div
                    className="space-y-2 rounded-sm border border-line-soft bg-paper-warm/25 p-2.5"
                    data-testid="parent-custom-workflow-form"
                  >
                    <Input
                      value={customWfName}
                      maxLength={120}
                      placeholder="计划名称，如：每晚作业提醒"
                      data-testid="parent-custom-workflow-name-input"
                      onChange={(e) => setCustomWfName(e.target.value)}
                    />
                    <Textarea
                      rows={2}
                      maxLength={1000}
                      value={customWfPrompt}
                      placeholder="自然语言指令，如：汇总孩子本周待巩固错题并给出家庭陪伴建议"
                      data-testid="parent-custom-workflow-prompt-input"
                      onChange={(e) => setCustomWfPrompt(e.target.value)}
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { cron: "0 19 * * 5", label: "每周五 19:00" },
                        { cron: "0 19 * * 0", label: "每周日 19:00" },
                        { cron: "0 20 * * *", label: "每晚 20:00" },
                      ].map((opt) => (
                        <Button
                          key={opt.cron}
                          type="button"
                          size="xs"
                          variant={customWfCron === opt.cron ? "default" : "outline"}
                          onClick={() => setCustomWfCron(opt.cron)}
                        >
                          {opt.label}
                        </Button>
                      ))}
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={creatingCustomWf}
                        onClick={() => setCustomFormOpen(false)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        disabled={creatingCustomWf}
                        data-testid="parent-custom-workflow-submit-btn"
                        onClick={() => void handleCreateChildCustomWorkflow()}
                      >
                        {creatingCustomWf ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Save className="size-3" />
                        )}
                        <span>保存计划</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {childCustomWorkflows.length > 0 ? (
                  <ul className="space-y-1.5">
                    {childCustomWorkflows.map((wf, idx) => {
                      const isActiveRun =
                        (wf.lastRunStatus === "queued" || wf.lastRunStatus === "running") &&
                        Boolean(wf.lastRunId);
                      return (
                        <li
                          key={wf.id}
                          data-testid={`parent-custom-workflow-item-${idx}`}
                          className="space-y-1.5 rounded-sm border border-line-soft bg-paper-warm/20 p-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-ink">{wf.name}</span>
                            <Switch
                              checked={wf.enabled}
                              disabled={busyCustomWfId === wf.id}
                              aria-label={`切换${wf.name}`}
                              onCheckedChange={(checked) =>
                                void handleToggleChildCustomWorkflow(wf, checked)
                              }
                            />
                          </div>
                          <p className="line-clamp-2 text-xs text-ink-muted">{wf.customPrompt}</p>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {isActiveRun && wf.lastRunId ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                className="text-red hover:text-red"
                                disabled={cancellingRunId === wf.lastRunId}
                                data-testid={`parent-custom-workflow-cancel-${idx}`}
                                onClick={() =>
                                  void handleCancelParentWorkflowRun(wf, wf.lastRunId!)
                                }
                              >
                                <Square className="size-3" />
                                <span>中止运行</span>
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busyCustomWfId === wf.id}
                              onClick={() => void handleTriggerChildCustomWorkflow(wf)}
                            >
                              <Play className="size-3" />
                              <span>立即运行</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="text-red hover:text-red"
                              disabled={deletingWorkflowId === wf.id}
                              data-testid={`parent-custom-workflow-delete-${idx}`}
                              onClick={() => setDeleteWorkflowTarget(wf)}
                            >
                              <Trash2 className="size-3" />
                              <span>删除</span>
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            </div>
          ) : null}
        </Paper>
      ) : null}

      <AlertDialog
        open={Boolean(deleteWorkflowTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteWorkflowTarget(null);
        }}
      >
        <AlertDialogContent data-testid="parent-workflow-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除该定时计划？</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteWorkflowTarget
                ? `删除「${deleteWorkflowTarget.name}」后将停止后续自动触发。`
                : "删除后将停止后续自动触发。"}
              {deleteWorkflowTarget &&
              (deleteWorkflowTarget.lastRunStatus === "queued" ||
                deleteWorkflowTarget.lastRunStatus === "running")
                ? " 当前计划有正在运行的任务，建议先中止或等待执行结束后再删除。"
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingWorkflowId)}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingWorkflowId)}
              data-testid="parent-workflow-delete-confirm-btn"
              onClick={() => void handleConfirmDeleteParentWorkflow()}
            >
              {deletingWorkflowId ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
      const curComp =
        cur.metricsSnapshot.totalAssignments > 0
          ? Math.round(
              (cur.metricsSnapshot.completedAssignments / cur.metricsSnapshot.totalAssignments) *
                100,
            )
          : 100;
      const prevComp =
        prev.totalAssignments > 0
          ? Math.round((prev.completedAssignments / prev.totalAssignments) * 100)
          : 100;
      return [
        {
          week: formatShortDay(prev.weekStart).slice(5),
          attendancePct: normalizePercentage0To100(prev.attendanceRate, 95) ?? 95,
          completionPct: prevComp,
        },
        {
          week: formatShortDay(cur.weekStart).slice(5),
          attendancePct: normalizePercentage0To100(cur.metricsSnapshot.attendanceRate, 0) ?? 0,
          completionPct: curComp,
        },
      ];
    }
    return ordered.map((r) => ({
      week: formatShortDay(r.weekStart).slice(5),
      attendancePct: normalizePercentage0To100(r.metricsSnapshot.attendanceRate, 0) ?? 0,
      completionPct:
        r.metricsSnapshot.totalAssignments > 0
          ? Math.round(
              (r.metricsSnapshot.completedAssignments / r.metricsSnapshot.totalAssignments) * 100,
            )
          : 100,
    }));
  }, [reports]);

  const subjectChartData = useMemo(() => {
    const subjects = activeReport?.metricsSnapshot.subjectBreakdown ?? [];
    if (subjects.length === 0) {
      return [];
    }
    return subjects.slice(0, 6).map((s) => ({
      subject: s.subjectZh || s.subjectEn || "学科",
      completionPct:
        s.totalAssignments > 0
          ? Math.round((s.completedAssignments / s.totalAssignments) * 100)
          : 100,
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

  if (!activeReport) {
    return (
      <div className="flex flex-col gap-4 sm:gap-6" data-parent-view="weekly-report">
        {reportsErrorBanner}
        <ParentTermReportCardSection
          studentId={activeChild.studentId}
          studentName={activeChild.displayName}
        />
        <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
          {autoSchedulePopover}
        </div>
        {weeklyReportDraftShell}
        {!reportsError ? (
          <Paper stock="paper" rules="ruled" seed="parent-report-empty-sheet" className="p-6 sm:p-8">
            <Empty>
              <EmptyMedia doodle="sprout" size={78} seed="parent-report-empty-doodle" />
              <EmptyHeader>
                <EmptyTitle>{activeChild.displayName} 尚未生成成长周报</EmptyTitle>
                <EmptyDescription>
                  点击下方按钮，AI 助教将结合本周出勤、作业与课堂闪光点，为您印制一封温暖的活页成长周报。
                </EmptyDescription>
              </EmptyHeader>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  disabled={generating}
                  data-testid="weekly-report-generate-btn"
                  onClick={() => void handleGenerateReport()}
                >
                  <Sparkles className="size-4" />
                  <span>{generating ? "正在印制周报..." : "生成本周周报"}</span>
                </Button>
              </div>
            </Empty>
          </Paper>
        ) : null}
      </div>
    );
  }

  const m = activeReport.metricsSnapshot;
  const attendancePct = normalizePercentage0To100(m.attendanceRate, 0) ?? 0;
  const completionPct =
    m.totalAssignments > 0 ? Math.round((m.completedAssignments / m.totalAssignments) * 100) : 100;
  const mistakePct =
    m.totalMistakes > 0 ? Math.round((m.masteredMistakes / m.totalMistakes) * 100) : 100;
  const prevPeriod = m.previousPeriod;
  const mistakeWowDelta =
    m.totalMistakes > 0 && prevPeriod && prevPeriod.totalMistakes > 0
      ? mistakePct - Math.round((prevPeriod.masteredMistakes / prevPeriod.totalMistakes) * 100)
      : null;

  return (
    <div className="flex flex-col gap-4 sm:gap-6" data-parent-view="weekly-report">
      {reportsErrorBanner}
      {/* 历史周报切换与极简操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 print:hidden">
        {reports.length > 1 ? (
          <ScrollCueContainer
            direction="horizontal"
            showHorizontalHint
            hintLabel="左右滑动切换周次"
            className="max-w-full"
          >
            <Tabs
              value={activeReport.id}
              onValueChange={(val) => setSelectedReportId(val)}
              className="w-max"
            >
              <TabsList>
                {reports.slice(0, 5).map((rep) => (
                  <TabsTrigger
                    key={rep.id}
                    value={rep.id}
                    className="ll-num whitespace-nowrap text-xs tabular-nums"
                  >
                    {formatShortDay(rep.weekStart).slice(5)} ~ {formatShortDay(rep.weekEnd).slice(5)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </ScrollCueContainer>
        ) : (
          <Badge variant="outline" className="font-hand text-xs whitespace-nowrap">
            <span className="hidden sm:inline">当前期次：</span>
            <span className="ll-num whitespace-nowrap tabular-nums">
              {formatShortDay(activeReport.weekStart)} ~ {formatShortDay(activeReport.weekEnd)}
            </span>
          </Badge>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {autoSchedulePopover}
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
          <Button
            type="button"
            size="sm"
            className="min-h-9 sm:min-h-0"
            disabled={generating}
            data-testid="weekly-report-generate-btn"
            onClick={() => void handleGenerateReport()}
          >
            <Sparkles className="size-4" />
            <span>{generating ? "印制中..." : "生成本周周报"}</span>
          </Button>
        </div>
      </div>

      {/* 正式学期成绩评语报告单归档 */}
      <ParentTermReportCardSection
        studentId={activeChild.studentId}
        studentName={activeChild.displayName}
      />

      {/* 原位 AI 结构化周报草稿区（无聊天气泡） */}
      {weeklyReportDraftShell}

      {/* 活页信纸质感周报正文（左侧装订孔安全留白） */}
      <Paper
        stock="paper"
        rules="ruled"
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
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              {activeReport.title}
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
              text="WEEK"
              tone="green"
              size={46}
              seed={`report-seal-${activeReport.id}`}
              decorative
            />
            <Stamp
              text="PRINTED"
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

        {/* 4 项核心指标 IndexCard */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <IndexCard seed="report-kpi-1" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <CalendarHeart className="size-3.5 text-green" />
                <span>本周出勤节奏</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {attendancePct}%
            </IndexCardContent>
            <IndexCardFooter className="ll-num text-xs tabular-nums text-ink-muted">
              准时 {m.presentCount} · 请假 {m.excusedCount}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-2" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <BookOpenCheck className="size-3.5 text-ink-you" />
                <span>作业完成度</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {completionPct}%
            </IndexCardContent>
            <IndexCardFooter className="ll-num text-xs tabular-nums text-ink-muted">
              已完成 {m.completedAssignments}/{m.totalAssignments} 份
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-3" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <TrendingUp className="size-3.5 text-marker" />
                <span>错题巩固率</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="flex flex-wrap items-baseline gap-2">
              <span className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
                {mistakePct}%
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
            <IndexCardFooter className="ll-num text-xs tabular-nums text-ink-muted">
              已掌握 {m.masteredMistakes} · 复习中 {m.reviewingMistakes}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-4" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Sparkles className="size-3.5 text-green" />
                <span>本周亮点记录</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
              {activeReport.highlights.length} 条
            </IndexCardContent>
            <IndexCardFooter className="ll-num text-xs tabular-nums text-ink-muted">
              习惯建议 {activeReport.studyHabits.length} 条
            </IndexCardFooter>
          </IndexCard>
        </div>

        {/* 多周成长趋势图表（Looseleaf 原生 ChartContainer） */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <IndexCard seed="report-trend-chart" className="h-full">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  多周出勤与作业完成趋势
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent>
                {trendData.length >= 2 ? (
                  <ChartContainer config={GROWTH_CHART_CONFIG} className="h-56 w-full">
                    <LineChart
                      data={trendData}
                      xKey="week"
                      series={["attendancePct", "completionPct"]}
                      showGrid
                      label="多周出勤与作业完成趋势"
                    />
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
                          积累 2 期及以上成长周报后，将在此自动绘制多周出勤与作业完成趋势曲线；您可以点击右上角「生成新一期周报」补充最新周报。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                )}
              </IndexCardContent>
            </IndexCard>
          </div>

          <div className="lg:col-span-5">
            <IndexCard seed="report-subject-chart" className="h-full">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  各学科参与节奏
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent>
                {subjectChartData.length > 0 ? (
                  <ChartContainer config={SUBJECT_CHART_CONFIG} className="h-56 w-full">
                    <BarChart
                      data={subjectChartData}
                      xKey="subject"
                      series={["completionPct"]}
                      showValues
                      showGrid
                      label="各学科作业完成率"
                    />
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
                          孩子完成本周各科作业或测验后，将在此自动汇总各学科真实进度；您也可以在有新记录后点击右上角「生成新一期周报」刷新统计。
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
              <h3 className="font-hand text-lg font-bold text-ink">家庭陪伴行动清单</h3>
              <Callout direction="left" tone="blue" arrow={false} seed="report-tips-callout">
                今晚花 10 分钟轻松聊聊
              </Callout>
            </div>

            {m.parentActionItems && m.parentActionItems.length > 0 ? (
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
