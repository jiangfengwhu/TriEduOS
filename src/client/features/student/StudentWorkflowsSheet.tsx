import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BellRing,
  CalendarClock,
  CheckCircle2,
  Clock3,
  ExternalLink,
  History,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type {
  AgentWorkflowItem,
  AgentWorkflowRunItem,
  AgentWorkflowRunStatus,
  AgentWorkflowTemplateInfo,
} from "@shared/types";
import {
  cancelAgentRunApi,
  createAgentWorkflowApi,
  deleteAgentWorkflowApi,
  listAgentWorkflowRunsApi,
  listAgentWorkflowsApi,
  triggerAgentWorkflowApi,
  updateAgentWorkflowApi,
} from "@/api";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { useI18nNamespace } from "@/core";
import { openGlobalAssistant } from "@/features/agent/GlobalAssistantContext";
import { formatLocalDateTime } from "@/lib/datetime";
import {
  buildWorkflowCronExpr,
  canCancelWorkflowRun,
  detectBrowserTimezone,
  formatWorkflowRunStatusMeta,
  formatWorkflowScheduleLabel,
  parseWorkflowSchedule,
  STUDENT_WORKFLOW_SCHEDULE_RULE,
} from "@/lib/workflow-schedule";

const STUDENT_MAX_ACTIVE_WORKFLOWS = 3;

export const DEFAULT_STUDENT_WORKFLOW_TEMPLATE: AgentWorkflowTemplateInfo = {
  templateType: "student_weekly_review_brief",
  allowedRoles: ["student"],
  titleZh: "每周个人错题与作业复盘",
  titleEn: "Weekly Personal Review Brief",
  descriptionZh: "按设定时间自动梳理本人近期待交作业、到期错题与薄弱知识点，生成轻量的只读复习清单。",
  descriptionEn: "Automatically summarize your upcoming homework, due mistakes, and weak topics.",
  defaultCronExpr: "0 19 * * 0",
  defaultTimezone: "Asia/Shanghai",
  scheduleHintZh: "每周日 19:00",
  scheduleHintEn: "Every Sunday 19:00",
  requiresStudentId: false,
  supportsClassScope: false,
};

export interface StudentSchedulePreset {
  id: string;
  label: string;
  subtitle: string;
  cadence: string;
  time: string;
}

export const STUDENT_SCHEDULE_PRESETS: StudentSchedulePreset[] = [
  {
    id: "nightly",
    label: "每晚 19:30",
    subtitle: "适合每天晚自习前快速过一遍到期错题与明日作业",
    cadence: "everyday",
    time: "19:30",
  },
  {
    id: "weekdays",
    label: "工作日 19:30",
    subtitle: "周一至周五放学后提醒，周末保持轻松不打扰",
    cadence: "weekdays",
    time: "19:30",
  },
  {
    id: "sunday",
    label: "每周日 19:00",
    subtitle: "每周一次全局复盘，整理本周错题与薄弱点",
    cadence: "0",
    time: "19:00",
  },
];

interface StudentScheduleDraft {
  cadence: string;
  time: string;
  timezone: string;
}

export function parseStudentWorkflowSchedule(
  cronExpr: string,
  timezone?: string | null,
): StudentScheduleDraft {
  const { cadence, time, timezone: resolvedTimezone } = parseWorkflowSchedule(
    STUDENT_WORKFLOW_SCHEDULE_RULE,
    cronExpr,
    timezone,
  );
  return { cadence, time, timezone: resolvedTimezone };
}

export function buildStudentWorkflowCronExpr(cadence: string, time: string): string {
  return buildWorkflowCronExpr(STUDENT_WORKFLOW_SCHEDULE_RULE, cadence, time);
}

export function formatStudentScheduleLabel(cronExpr: string, timezone?: string | null): string {
  return formatWorkflowScheduleLabel({
    role: "student",
    rule: STUDENT_WORKFLOW_SCHEDULE_RULE,
    cronExpr,
    timezone,
  });
}

export function canCancelStudentWorkflowRun(
  status: AgentWorkflowRunStatus | string | null | undefined,
): boolean {
  return canCancelWorkflowRun(status);
}

export interface StudentWorkflowsContentProps {
  isExamLocked?: boolean;
  onClose?: () => void;
  initialWorkflows?: AgentWorkflowItem[];
  initialTemplates?: AgentWorkflowTemplateInfo[];
  initialRunsByWorkflowId?: Record<string, AgentWorkflowRunItem[]>;
}

/**
 * 学生端去技术化学习节奏面板：
 * - 不暴露 cronExpr、timezone 选择器与 1000 字符提示词工程表单；
 * - 提供「每晚 19:30 / 工作日 19:30 / 每周日 19:00」简洁学习节奏卡片与只读伴学任务开关；
 * - 保留运行历史查看与一键跳转 AI 学习助手简报，严格遵守只读边界与考试锁门禁。
 */
export function StudentWorkflowsContent({
  isExamLocked = false,
  onClose,
  initialWorkflows,
  initialTemplates,
  initialRunsByWorkflowId,
}: StudentWorkflowsContentProps) {
  const { locale, tn } = useI18nNamespace("student");
  const [workflows, setWorkflows] = useState<AgentWorkflowItem[]>(initialWorkflows ?? []);
  const [templates, setTemplates] = useState<AgentWorkflowTemplateInfo[]>(
    initialTemplates ?? [DEFAULT_STUDENT_WORKFLOW_TEMPLATE],
  );
  const [loading, setLoading] = useState<boolean>(!initialWorkflows);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [triggeringKey, setTriggeringKey] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentWorkflowItem | null>(null);

  const defaultLocalTimezone = useMemo(() => detectBrowserTimezone(), []);

  // 执行历史
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [runsByWorkflowId, setRunsByWorkflowId] = useState<Record<string, AgentWorkflowRunItem[]>>(
    initialRunsByWorkflowId ?? {},
  );
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null);

  const loadWorkflows = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await listAgentWorkflowsApi();
      setWorkflows(res.workflows ?? []);
      const studentTpl = (res.templates ?? []).filter(
        (t) => t.templateType === "student_weekly_review_brief" || t.allowedRoles.includes("student"),
      );
      setTemplates(studentTpl.length > 0 ? studentTpl : [DEFAULT_STUDENT_WORKFLOW_TEMPLATE]);
    } catch (err) {
      if (!silent) {
        toast.error(err instanceof Error ? err.message : "加载学习节奏提醒失败");
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialWorkflows) return;
    void loadWorkflows();
  }, [initialWorkflows, loadWorkflows]);

  const presetTemplate = useMemo(
    () =>
      templates.find((t) => t.templateType === "student_weekly_review_brief") ??
      DEFAULT_STUDENT_WORKFLOW_TEMPLATE,
    [templates],
  );

  const presetWorkflow = useMemo(
    () => workflows.find((w) => w.templateType === "student_weekly_review_brief") ?? null,
    [workflows],
  );

  const customWorkflows = useMemo(
    () => workflows.filter((w) => w.templateType === "custom_prompt"),
    [workflows],
  );

  const activeCount = useMemo(() => workflows.filter((w) => w.enabled).length, [workflows]);

  const activeRhythmId = useMemo(() => {
    if (!presetWorkflow) return "sunday";
    const parsed = parseStudentWorkflowSchedule(presetWorkflow.cronExpr, presetWorkflow.timezone);
    const matched = STUDENT_SCHEDULE_PRESETS.find(
      (preset) => preset.cadence === parsed.cadence && preset.time === parsed.time,
    );
    return matched?.id ?? "sunday";
  }, [presetWorkflow]);

  const handleSelectRhythmPreset = async (preset: StudentSchedulePreset) => {
    if (isExamLocked) {
      toast.error("限时测验进行中，暂不支持调整学习节奏");
      return;
    }
    setSavingKey(`rhythm:${preset.id}`);
    try {
      const cronExpr = buildStudentWorkflowCronExpr(preset.cadence, preset.time);
      if (presetWorkflow) {
        await updateAgentWorkflowApi(presetWorkflow.id, {
          cronExpr,
          timezone: defaultLocalTimezone,
          enabled: true,
        });
      } else {
        await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: defaultLocalTimezone,
          enabled: true,
        });
      }
      toast.success(`已切换学习节奏为「${preset.label}」`);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换学习节奏失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleTogglePreset = async (nextEnabled: boolean) => {
    setSavingKey("preset-toggle");
    try {
      const activePreset =
        STUDENT_SCHEDULE_PRESETS.find((p) => p.id === activeRhythmId) ??
        STUDENT_SCHEDULE_PRESETS[2];
      const cronExpr = buildStudentWorkflowCronExpr(activePreset.cadence, activePreset.time);
      if (presetWorkflow) {
        await updateAgentWorkflowApi(presetWorkflow.id, { enabled: nextEnabled });
      } else {
        await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: defaultLocalTimezone,
          enabled: nextEnabled,
        });
      }
      toast.success(nextEnabled ? "已开启自动复习提醒" : "已暂停自动复习提醒");
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新提醒状态失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleToggleCustom = async (wf: AgentWorkflowItem, nextEnabled: boolean) => {
    setSavingKey(`toggle:${wf.id}`);
    try {
      await updateAgentWorkflowApi(wf.id, { enabled: nextEnabled });
      toast.success(nextEnabled ? `已启用「${wf.name}」` : `已暂停「${wf.name}」`);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换提醒状态失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleToggleHistory = async (workflowId: string) => {
    if (expandedHistoryId === workflowId) {
      setExpandedHistoryId(null);
      return;
    }
    setExpandedHistoryId(workflowId);
    setLoadingHistoryId(workflowId);
    try {
      const res = await listAgentWorkflowRunsApi(workflowId, 8);
      setRunsByWorkflowId((prev) => ({
        ...prev,
        [workflowId]: res.runs ?? [],
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载运行记录失败");
    } finally {
      setLoadingHistoryId(null);
    }
  };

  const handleTriggerNow = async (wf: AgentWorkflowItem | null) => {
    if (isExamLocked) {
      toast.error("限时测验进行中，暂不支持试跑 AI 学习提醒");
      return;
    }
    const key = wf ? wf.id : "preset-create-run";
    setTriggeringKey(key);
    try {
      let targetWorkflowId = wf?.id ?? null;
      if (!targetWorkflowId) {
        const activePreset =
          STUDENT_SCHEDULE_PRESETS.find((p) => p.id === activeRhythmId) ??
          STUDENT_SCHEDULE_PRESETS[2];
        const cronExpr = buildStudentWorkflowCronExpr(activePreset.cadence, activePreset.time);
        const created = await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: defaultLocalTimezone,
          enabled: true,
        });
        targetWorkflowId = created.workflow.id;
      }
      await triggerAgentWorkflowApi(targetWorkflowId);
      toast.success("已发起复习简报生成，稍后可在学习助手或运行记录中查看");
      await loadWorkflows(true);
      if (expandedHistoryId === targetWorkflowId) {
        const runsRes = await listAgentWorkflowRunsApi(targetWorkflowId, 8);
        setRunsByWorkflowId((prev) => ({ ...prev, [targetWorkflowId!]: runsRes.runs ?? [] }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "立即生成失败");
    } finally {
      setTriggeringKey(null);
    }
  };

  const handleCancelRun = async (workflowId: string, runId: string) => {
    setCancellingRunId(runId);
    try {
      await cancelAgentRunApi(runId);
      toast.success("已中止当前运行任务");
      await loadWorkflows(true);
      if (expandedHistoryId === workflowId) {
        const runsRes = await listAgentWorkflowRunsApi(workflowId, 8);
        setRunsByWorkflowId((prev) => ({ ...prev, [workflowId]: runsRes.runs ?? [] }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "中止运行失败");
    } finally {
      setCancellingRunId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeletingWorkflowId(deleteTarget.id);
    try {
      await deleteAgentWorkflowApi(deleteTarget.id);
      toast.success(`已移除「${deleteTarget.name}」`);
      setDeleteTarget(null);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除提醒失败");
    } finally {
      setDeletingWorkflowId(null);
    }
  };

  const handleViewResult = (sessionId: string, runId?: string | null) => {
    if (isExamLocked) {
      toast.error("限时测验进行中，交卷后再查看学习助手简报");
      return;
    }
    onClose?.();
    openGlobalAssistant({
      sessionId,
      runId: runId ?? undefined,
    });
  };

  const renderRunHistory = (wf: AgentWorkflowItem) => {
    if (expandedHistoryId !== wf.id) return null;
    const runs = runsByWorkflowId[wf.id] ?? [];
    const isLoadingRuns = loadingHistoryId === wf.id;

    return (
      <div
        data-testid={`student-workflow-history-${wf.id}`}
        className="mt-3 space-y-2 border-t border-line-soft pt-3"
      >
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="font-medium text-ink">最近复习简报记录</span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isLoadingRuns}
            onClick={() => {
              setLoadingHistoryId(wf.id);
              void listAgentWorkflowRunsApi(wf.id, 8)
                .then((res) => {
                  setRunsByWorkflowId((prev) => ({ ...prev, [wf.id]: res.runs ?? [] }));
                })
                .catch(() => {})
                .finally(() => setLoadingHistoryId(null));
            }}
          >
            <RefreshCw className={`size-3 ${isLoadingRuns ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </Button>
        </div>

        {isLoadingRuns ? (
          <Skeleton className="h-12 w-full" />
        ) : runs.length === 0 ? (
          <p className="text-xs text-ink-muted">{tn("workflows.emptyHistory", "暂无历史生成记录，可点击上方「生成简报」立即体验。")}</p>
        ) : (
          <div className="space-y-1.5">
            {runs.map((run) => {
              const statusMeta = formatWorkflowRunStatusMeta(run.status, { tone: "student" });
              return (
                <div
                  key={run.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge variant={statusMeta.variant} className="text-xs">
                      {statusMeta.label}
                    </Badge>
                    <span className="ll-num text-ink-muted">
                      {formatLocalDateTime(run.createdAt, locale)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canCancelStudentWorkflowRun(run.status) ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={cancellingRunId === run.id}
                        className="border-red/40 text-xs text-red hover:bg-red/10"
                        onClick={() => void handleCancelRun(wf.id, run.id)}
                      >
                        <Square className="size-3" />
                        <span>{tn("workflows.abortRun", "中止运行")}</span>
                      </Button>
                    ) : null}
                    {run.sessionId ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isExamLocked}
                        className="gap-1 text-xs text-ink-you"
                        onClick={() => handleViewResult(run.sessionId!, run.id)}
                      >
                        <ExternalLink className="size-3" />
                        <span>{tn("workflows.viewBrief", "查看助手简报")}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5" data-testid="student-workflows-content">
      {/* 只读安全边界提示 + 配额进度 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rule bg-paper-warm/80 px-3.5 py-2.5">
        <div className="flex min-w-0 items-start gap-2 text-xs text-ink-soft">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ink-you" aria-hidden="true" />
          <span>{tn("workflows.readonlyNotice", "仅基于本人学习数据生成只读复习提醒，不修改作业或对外发送消息。")}</span>
        </div>
        <Badge
          variant="secondary"
          data-testid="student-workflow-quota-badge"
          className="ll-num shrink-0 text-xs tabular-nums"
        >
          {tn("workflows.quotaBadge", "已启用 {active} / {max}", { active: activeCount, max: STUDENT_MAX_ACTIVE_WORKFLOWS })}
        </Badge>
      </div>

      {/* 测验防作弊锁提示 */}
      {isExamLocked ? (
        <div
          role="alert"
          data-testid="student-workflow-exam-lock-notice"
          className="flex items-start gap-2 rounded-md border border-red/40 bg-red/5 px-3.5 py-2.5 text-xs text-ink"
        >
          <Lock className="mt-0.5 size-4 shrink-0 text-red" aria-hidden="true" />
          <span>{tn("workflows.examLockNotice", "限时测验进行中，定时学习提醒的立即生成与自动触发已临时暂停，交卷后自动恢复。")}</span>
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : (
        <Reveal effect="soak" threshold={0.01} className="space-y-5">
          {/* 1. 简洁学习节奏卡片：三选一零技术参数 */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-4 text-marker" />
                <span className="font-hand text-sm font-bold text-ink">{tn("workflows.chooseRhythmTitle", "选择我的学习节奏")}</span>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="gap-1 text-xs text-ink-muted"
                disabled={loading}
                onClick={() => void loadWorkflows()}
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>{tn("workflows.refresh", "刷新")}</span>
              </Button>
            </div>

            <div
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              data-testid="student-rhythm-cards"
              role="radiogroup"
              aria-label={tn("workflows.rhythmGroupAria", "学习节奏预设")}
            >
              {STUDENT_SCHEDULE_PRESETS.map((preset) => {
                const isSelected = activeRhythmId === preset.id && Boolean(presetWorkflow?.enabled);
                const isBusy = savingKey === `rhythm:${preset.id}`;
                const presetLabelKey =
                  preset.id === "nightly"
                    ? "workflows.presetNightlyLabel"
                    : preset.id === "weekdays"
                      ? "workflows.presetWeekdaysLabel"
                      : "workflows.presetSundayLabel";
                const presetSubtitleKey =
                  preset.id === "nightly"
                    ? "workflows.presetNightlySubtitle"
                    : preset.id === "weekdays"
                      ? "workflows.presetWeekdaysSubtitle"
                      : "workflows.presetSundaySubtitle";
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isExamLocked || savingKey !== null}
                    data-testid={`student-rhythm-card-${preset.id}`}
                    onClick={() => void handleSelectRhythmPreset(preset)}
                    className={`flex flex-col items-start gap-1.5 rounded-md border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                      isSelected
                        ? "border-ink-you bg-paper-warm shadow-xs"
                        : "border-line-soft bg-paper hover:border-line hover:bg-paper-shade/40"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-hand text-sm font-bold text-ink">{tn(presetLabelKey, preset.label)}</span>
                      {isSelected ? (
                        <CheckCircle2 className="size-4 shrink-0 text-ink-you" />
                      ) : (
                        <CalendarClock className="size-4 shrink-0 text-ink-muted" />
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-ink-soft">{tn(presetSubtitleKey, preset.subtitle)}</p>
                    <span className="text-xs font-medium text-ink-you">
                      {isBusy
                        ? tn("workflows.saving", "保存中…")
                        : isSelected
                          ? tn("workflows.currentRhythm", "当前节奏")
                          : tn("workflows.selectRhythm", "点此选用")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. 只读伴学任务开关与运行简报 */}
          <Paper
            stock="paper"
            seed="student-preset-workflow-card"
            data-testid="student-workflow-preset-card"
            className="space-y-3 p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <BellRing className="size-4 shrink-0 text-ink-you" />
                  <h4 className="text-sm font-bold text-ink">
                    {locale === "en" ? presetTemplate.titleEn : presetTemplate.titleZh}
                  </h4>
                  <Badge variant="secondary" className="text-xs">
                    {tn("workflows.readonlyTag", "只读伴学")}
                  </Badge>
                  {presetWorkflow?.lastRunStatus ? (
                    <Badge
                      variant={
                        formatWorkflowRunStatusMeta(presetWorkflow.lastRunStatus, {
                          tone: "student",
                        }).variant
                      }
                      className="text-xs"
                    >
                      {
                        formatWorkflowRunStatusMeta(presetWorkflow.lastRunStatus, {
                          tone: "student",
                        }).label
                      }
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs leading-relaxed text-ink-soft">
                  {locale === "en" ? presetTemplate.descriptionEn : presetTemplate.descriptionZh}
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs text-ink-muted">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock className="size-3.5" />
                    <span>
                      {presetWorkflow
                        ? formatStudentScheduleLabel(presetWorkflow.cronExpr, presetWorkflow.timezone)
                        : locale === "en"
                          ? presetTemplate.scheduleHintEn
                          : presetTemplate.scheduleHintZh}
                    </span>
                  </span>
                  {presetWorkflow?.nextRunAt && presetWorkflow.enabled ? (
                    <span className="ll-num inline-flex items-center gap-1">
                      <Clock3 className="size-3.5" />
                      <span>
                        {tn("workflows.nextRunPrefix", "下次：")}
                        {formatLocalDateTime(presetWorkflow.nextRunAt, locale) || tn("workflows.nextRunPending", "待排期")}
                      </span>
                    </span>
                  ) : null}
                </div>
              </div>

              <Switch
                aria-label={locale === "en" ? presetTemplate.titleEn : "开关每周个人复盘提醒"}
                checked={Boolean(presetWorkflow?.enabled)}
                disabled={savingKey === "preset-toggle"}
                onCheckedChange={(checked) => void handleTogglePreset(checked)}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isExamLocked || triggeringKey !== null}
                  className="gap-1 text-xs"
                  onClick={() => void handleTriggerNow(presetWorkflow)}
                >
                  <Play className="size-3" />
                  <span>{triggeringKey ? tn("workflows.generating", "生成中…") : tn("workflows.generateNow", "立即生成简报")}</span>
                </Button>
                {presetWorkflow &&
                canCancelStudentWorkflowRun(presetWorkflow.lastRunStatus) &&
                presetWorkflow.lastRunId ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="student-workflow-preset-cancel-btn"
                    disabled={cancellingRunId === presetWorkflow.lastRunId}
                    className="gap-1 border-red/40 text-xs text-red hover:bg-red/10"
                    onClick={() => void handleCancelRun(presetWorkflow.id, presetWorkflow.lastRunId!)}
                  >
                    <Square className="size-3" />
                    <span>{tn("workflows.abortRun", "中止运行")}</span>
                  </Button>
                ) : null}
                {presetWorkflow?.lastRunStatus === "completed" && presetWorkflow.lastSessionId ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isExamLocked}
                    className="gap-1 text-xs text-ink-you"
                    onClick={() =>
                      handleViewResult(presetWorkflow.lastSessionId!, presetWorkflow.lastRunId)
                    }
                  >
                    <ExternalLink className="size-3" />
                    <span>{tn("workflows.viewBrief", "查看助手简报")}</span>
                  </Button>
                ) : null}
              </div>

              {presetWorkflow ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="gap-1 text-xs text-ink-muted"
                  onClick={() => void handleToggleHistory(presetWorkflow.id)}
                >
                  <History className="size-3.5" />
                  <span>{tn("workflows.runHistory", "运行历史")}</span>
                </Button>
              ) : null}
            </div>

            {presetWorkflow ? renderRunHistory(presetWorkflow) : null}
          </Paper>

          {/* 3. 已有个人伴学任务（只读开关与运行历史，不暴露技术表单） */}
          {customWorkflows.length > 0 ? (
            <div className="space-y-3">
              <span className="text-xs font-bold text-ink-muted">{tn("workflows.otherRemindersTitle", "我的其他伴学提醒")}</span>
              {customWorkflows.map((wf) => {
                const cancellable = canCancelStudentWorkflowRun(wf.lastRunStatus);
                return (
                  <Paper
                    key={wf.id}
                    stock="paper"
                    seed={`student-custom-wf-${wf.id}`}
                    className="space-y-3 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-ink">{wf.name}</h4>
                          <Badge variant={wf.enabled ? "secondary" : "outline"} className="text-xs">
                            {wf.enabled ? tn("workflows.enabled", "已开启") : tn("workflows.paused", "已暂停")}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                          <span className="inline-flex items-center gap-1">
                            <CalendarClock className="size-3.5" />
                            <span>{formatStudentScheduleLabel(wf.cronExpr, wf.timezone)}</span>
                          </span>
                        </div>
                      </div>

                      <Switch
                        aria-label={wf.name}
                        checked={wf.enabled}
                        disabled={savingKey === `toggle:${wf.id}`}
                        onCheckedChange={(checked) => void handleToggleCustom(wf, checked)}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={isExamLocked || triggeringKey !== null}
                          className="gap-1 text-xs"
                          onClick={() => void handleTriggerNow(wf)}
                        >
                          <Play className="size-3" />
                          <span>{triggeringKey === wf.id ? tn("workflows.generating", "生成中…") : tn("workflows.generateNow", "立即生成简报")}</span>
                        </Button>
                        {cancellable && wf.lastRunId ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid="student-workflow-custom-cancel-btn"
                            disabled={cancellingRunId === wf.lastRunId}
                            className="gap-1 border-red/40 text-xs text-red hover:bg-red/10"
                            onClick={() => void handleCancelRun(wf.id, wf.lastRunId!)}
                          >
                            <Square className="size-3" />
                            <span>{tn("workflows.abortRun", "中止运行")}</span>
                          </Button>
                        ) : null}
                        {wf.lastRunStatus === "completed" && wf.lastSessionId ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={isExamLocked}
                            className="gap-1 text-xs text-ink-you"
                            onClick={() => handleViewResult(wf.lastSessionId!, wf.lastRunId)}
                          >
                            <ExternalLink className="size-3" />
                            <span>{tn("workflows.viewBrief", "查看助手简报")}</span>
                          </Button>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="gap-1 text-xs text-ink-muted"
                          onClick={() => void handleToggleHistory(wf.id)}
                        >
                          <History className="size-3.5" />
                          <span>{tn("workflows.runHistory", "运行历史")}</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          data-testid="student-workflow-custom-delete-btn"
                          className="gap-1 text-xs text-red hover:bg-red/10"
                          onClick={() => setDeleteTarget(wf)}
                        >
                          <Trash2 className="size-3.5" />
                          <span>{tn("workflows.delete", "删除")}</span>
                        </Button>
                      </div>
                    </div>

                    {renderRunHistory(wf)}
                  </Paper>
                );
              })}
            </div>
          ) : null}
        </Reveal>
      )}

      {/* 删除确认弹窗 */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tn("workflows.deleteDialogTitle", "确认移除这条学习提醒？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {tn("workflows.deleteDialogDesc", "移除「{name}」后，系统将不再按计划自动生成该提醒；过往已在学习助手中生成的复习简报仍会保留。", { name: deleteTarget?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingWorkflowId)}>{tn("workflows.cancel", "取消")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingWorkflowId)}
              onClick={() => void handleConfirmDelete()}
            >
              {deletingWorkflowId ? tn("workflows.removing", "移除中…") : tn("workflows.confirmRemove", "确认移除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export interface StudentWorkflowsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isExamLocked?: boolean;
}

export function StudentWorkflowsSheet({
  open,
  onOpenChange,
  isExamLocked = false,
}: StudentWorkflowsSheetProps) {
  const { tn } = useI18nNamespace("student");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,980px)] flex-col overflow-hidden bg-paper sm:max-w-[min(94vw,980px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
        data-testid="student-workflows-sheet"
        data-layout-mode="workspace"
      >
        <DialogHeader className="shrink-0 pb-2">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BellRing className="size-5 text-ink-you" />
            <span>{tn("workflows.sheetTitle", "学习节奏与伴学提醒")}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-soft">
            {tn("workflows.sheetDesc", "选择适合自己的复习节奏卡片，按时在学习助手中查看只读复盘简报。")}
          </DialogDescription>
        </DialogHeader>
        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="mt-3 min-h-0 flex-1"
          viewportClassName="pr-1"
        >
          {open ? (
            <StudentWorkflowsContent
              isExamLocked={isExamLocked}
              onClose={() => onOpenChange(false)}
            />
          ) : null}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
