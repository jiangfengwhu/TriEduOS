import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BellRing,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock3,
  ExternalLink,
  History,
  Lock,
  MessageSquarePlus,
  Play,
  Plus,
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
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { openGlobalAssistant } from "@/features/agent/GlobalAssistantContext";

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
  cadence: string;
  time: string;
}

export const STUDENT_SCHEDULE_PRESETS: StudentSchedulePreset[] = [
  { id: "nightly", label: "每晚 19:30", cadence: "everyday", time: "19:30" },
  { id: "weekdays", label: "每个工作日 19:30", cadence: "weekdays", time: "19:30" },
  { id: "sunday", label: "每周日 19:00", cadence: "0", time: "19:00" },
];

const STUDENT_CADENCE_OPTIONS = [
  { value: "everyday", label: "每天" },
  { value: "weekdays", label: "每个工作日（周一至周五）" },
  { value: "1", label: "每周一" },
  { value: "2", label: "每周二" },
  { value: "3", label: "每周三" },
  { value: "4", label: "每周四" },
  { value: "5", label: "每周五" },
  { value: "6", label: "每周六" },
  { value: "0", label: "每周日" },
] as const;

const STUDENT_TIMEZONE_OPTIONS = [
  { value: "Asia/Shanghai", label: "北京时间（UTC+8）" },
  { value: "Asia/Tokyo", label: "东京时间（UTC+9）" },
  { value: "UTC", label: "协调世界时（UTC）" },
] as const;

const WEEKDAY_LABEL_MAP: Record<string, string> = {
  "0": "每周日",
  "1": "每周一",
  "2": "每周二",
  "3": "每周三",
  "4": "每周四",
  "5": "每周五",
  "6": "每周六",
  "7": "每周日",
};

interface StudentScheduleDraft {
  cadence: string;
  time: string;
  timezone: string;
}

export function parseStudentWorkflowSchedule(
  cronExpr: string,
  timezone?: string | null,
): StudentScheduleDraft {
  const safeTimezone = timezone?.trim() || "Asia/Shanghai";
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { cadence: "0", time: "19:00", timezone: safeTimezone };
  }
  const [minRaw, hourRaw, dom, month, dow] = parts;
  if (dom !== "*" || month !== "*" || !/^\d{1,2}$/.test(minRaw) || !/^\d{1,2}$/.test(hourRaw)) {
    return { cadence: "0", time: "19:00", timezone: safeTimezone };
  }
  const minute = Number(minRaw);
  const hour = Number(hourRaw);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) {
    return { cadence: "0", time: "19:00", timezone: safeTimezone };
  }
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (dow === "*") {
    return { cadence: "everyday", time, timezone: safeTimezone };
  }
  if (dow === "1-5") {
    return { cadence: "weekdays", time, timezone: safeTimezone };
  }
  if (/^[0-7]$/.test(dow)) {
    return { cadence: dow === "7" ? "0" : dow, time, timezone: safeTimezone };
  }
  return { cadence: "0", time, timezone: safeTimezone };
}

export function buildStudentWorkflowCronExpr(cadence: string, time: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  const hour = match ? Math.min(23, Math.max(0, Number(match[1]))) : 19;
  const minute = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
  if (cadence === "everyday") {
    return `${minute} ${hour} * * *`;
  }
  if (cadence === "weekdays") {
    return `${minute} ${hour} * * 1-5`;
  }
  const dow = /^[0-6]$/.test(cadence) ? cadence : "0";
  return `${minute} ${hour} * * ${dow}`;
}

export function formatStudentScheduleLabel(cronExpr: string, timezone?: string | null): string {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return "按自定义学习节奏执行";
  const [minRaw, hourRaw, dom, month, dow] = parts;
  if (dom !== "*" || month !== "*" || !/^\d{1,2}$/.test(minRaw) || !/^\d{1,2}$/.test(hourRaw)) {
    return "按自定义学习节奏执行";
  }
  const time = `${String(Number(hourRaw)).padStart(2, "0")}:${String(Number(minRaw)).padStart(2, "0")}`;
  let base = `每周日 ${time}`;
  if (dow === "*") {
    base = `每天 ${time}`;
  } else if (dow === "1-5") {
    base = `每个工作日 ${time}`;
  } else if (WEEKDAY_LABEL_MAP[dow]) {
    base = `${WEEKDAY_LABEL_MAP[dow]} ${time}`;
  } else {
    return "按自定义学习节奏执行";
  }
  const safeTz = timezone?.trim() || "Asia/Shanghai";
  if (safeTz !== "Asia/Shanghai") {
    const matched = STUDENT_TIMEZONE_OPTIONS.find((item) => item.value === safeTz);
    return `${base}（${matched?.label ?? safeTz}）`;
  }
  return base;
}

export function canCancelStudentWorkflowRun(
  status: AgentWorkflowRunStatus | string | null | undefined,
): boolean {
  return status === "queued" || status === "running";
}

function formatRunStatusLabel(status: AgentWorkflowRunStatus | string | null | undefined): {
  label: string;
  variant: "default" | "secondary" | "outline" | "destructive";
} {
  switch (status) {
    case "completed":
      return { label: "已完成", variant: "secondary" };
    case "running":
      return { label: "生成中", variant: "secondary" };
    case "queued":
      return { label: "排队中", variant: "outline" };
    case "cancelled":
      return { label: "已中止", variant: "outline" };
    case "skipped_quota":
      return { label: "已跳过（今日限额）", variant: "outline" };
    case "failed":
    case "timed_out":
      return { label: "本次未完成", variant: "destructive" };
    default:
      return { label: "尚未运行", variant: "outline" };
  }
}

function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return "待排期";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待排期";
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export interface StudentWorkflowsContentProps {
  isExamLocked?: boolean;
  onClose?: () => void;
  initialWorkflows?: AgentWorkflowItem[];
  initialTemplates?: AgentWorkflowTemplateInfo[];
  initialRunsByWorkflowId?: Record<string, AgentWorkflowRunItem[]>;
}

export function StudentWorkflowsContent({
  isExamLocked = false,
  onClose,
  initialWorkflows,
  initialTemplates,
  initialRunsByWorkflowId,
}: StudentWorkflowsContentProps) {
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

  // 预设复习提醒的调度与补充要求
  const [presetPromptOpen, setPresetPromptOpen] = useState(false);
  const [presetPromptText, setPresetPromptText] = useState("");
  const [presetSchedule, setPresetSchedule] = useState<StudentScheduleDraft>({
    cadence: "0",
    time: "19:00",
    timezone: "Asia/Shanghai",
  });

  // 自定义学习提醒新建表单
  const [createFormOpen, setCreateFormOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [newSchedule, setNewSchedule] = useState<StudentScheduleDraft>({
    cadence: "everyday",
    time: "19:30",
    timezone: "Asia/Shanghai",
  });

  // 自定义提醒行内编辑
  const [editingWorkflowId, setEditingWorkflowId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [editSchedule, setEditSchedule] = useState<StudentScheduleDraft>({
    cadence: "everyday",
    time: "19:30",
    timezone: "Asia/Shanghai",
  });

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
        toast.error(err instanceof Error ? err.message : "加载定时学习提醒失败");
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

  const activeCount = useMemo(
    () => workflows.filter((w) => w.enabled).length,
    [workflows],
  );

  useEffect(() => {
    if (presetWorkflow) {
      setPresetPromptText(presetWorkflow.customPrompt ?? "");
      setPresetSchedule(parseStudentWorkflowSchedule(presetWorkflow.cronExpr, presetWorkflow.timezone));
    } else {
      setPresetPromptText("");
      setPresetSchedule(
        parseStudentWorkflowSchedule(presetTemplate.defaultCronExpr, presetTemplate.defaultTimezone),
      );
    }
  }, [presetTemplate.defaultCronExpr, presetTemplate.defaultTimezone, presetWorkflow]);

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

  const handleTogglePreset = async (nextEnabled: boolean) => {
    setSavingKey("preset-toggle");
    try {
      const cronExpr = buildStudentWorkflowCronExpr(presetSchedule.cadence, presetSchedule.time);
      if (presetWorkflow) {
        await updateAgentWorkflowApi(presetWorkflow.id, { enabled: nextEnabled });
      } else {
        await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: presetSchedule.timezone,
          customPrompt: presetPromptText.trim(),
          enabled: nextEnabled,
        });
      }
      toast.success(nextEnabled ? "已开启每周个人复盘提醒" : "已暂停每周个人复盘提醒");
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新提醒状态失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleSavePresetSettings = async () => {
    setSavingKey("preset-save");
    try {
      const cronExpr = buildStudentWorkflowCronExpr(presetSchedule.cadence, presetSchedule.time);
      if (presetWorkflow) {
        await updateAgentWorkflowApi(presetWorkflow.id, {
          cronExpr,
          timezone: presetSchedule.timezone,
          customPrompt: presetPromptText.trim(),
        });
      } else {
        await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: presetSchedule.timezone,
          customPrompt: presetPromptText.trim(),
          enabled: true,
        });
      }
      toast.success("已保存每周复盘提醒设置");
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存提醒设置失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleCreateCustomWorkflow = async () => {
    const trimmedName = newName.trim();
    const trimmedPrompt = newPrompt.trim();
    if (!trimmedName) {
      toast.error("请先填写学习提醒名称");
      return;
    }
    if (!trimmedPrompt) {
      toast.error("请填写希望 AI 定时帮你梳理的复习要求");
      return;
    }
    setSavingKey("create-custom");
    try {
      const cronExpr = buildStudentWorkflowCronExpr(newSchedule.cadence, newSchedule.time);
      await createAgentWorkflowApi({
        templateType: "custom_prompt",
        name: trimmedName,
        customPrompt: trimmedPrompt,
        cronExpr,
        timezone: newSchedule.timezone,
        enabled: true,
      });
      toast.success(`已创建定时学习提醒「${trimmedName}」`);
      setNewName("");
      setNewPrompt("");
      setCreateFormOpen(false);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建学习提醒失败");
    } finally {
      setSavingKey(null);
    }
  };

  const handleStartEditCustom = (wf: AgentWorkflowItem) => {
    setEditingWorkflowId(wf.id);
    setEditName(wf.name);
    setEditPrompt(wf.customPrompt ?? "");
    setEditSchedule(parseStudentWorkflowSchedule(wf.cronExpr, wf.timezone));
  };

  const handleSaveEditCustom = async (wf: AgentWorkflowItem) => {
    const trimmedName = editName.trim();
    const trimmedPrompt = editPrompt.trim();
    if (!trimmedName || !trimmedPrompt) {
      toast.error("名称与复习要求均不能为空");
      return;
    }
    setSavingKey(`edit:${wf.id}`);
    try {
      const cronExpr = buildStudentWorkflowCronExpr(editSchedule.cadence, editSchedule.time);
      await updateAgentWorkflowApi(wf.id, {
        name: trimmedName,
        customPrompt: trimmedPrompt,
        cronExpr,
        timezone: editSchedule.timezone,
      });
      toast.success(`已更新「${trimmedName}」`);
      setEditingWorkflowId(null);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新学习提醒失败");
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
        const cronExpr = buildStudentWorkflowCronExpr(presetSchedule.cadence, presetSchedule.time);
        const created = await createAgentWorkflowApi({
          templateType: "student_weekly_review_brief",
          name: presetTemplate.titleZh,
          cronExpr,
          timezone: presetSchedule.timezone,
          customPrompt: presetPromptText.trim(),
          enabled: true,
        });
        targetWorkflowId = created.workflow.id;
      }
      await triggerAgentWorkflowApi(targetWorkflowId);
      toast.success("已发起试跑，稍后可在学习助手或运行记录中查看结果");
      await loadWorkflows(true);
      if (expandedHistoryId === targetWorkflowId) {
        const runsRes = await listAgentWorkflowRunsApi(targetWorkflowId, 8);
        setRunsByWorkflowId((prev) => ({ ...prev, [targetWorkflowId!]: runsRes.runs ?? [] }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "立即试跑失败");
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
      toast.error(err instanceof Error ? err.message : "中止任务失败");
    } finally {
      setCancellingRunId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingWorkflowId(target.id);
    try {
      await deleteAgentWorkflowApi(target.id);
      toast.success(`已删除学习提醒「${target.name}」`);
      if (expandedHistoryId === target.id) {
        setExpandedHistoryId(null);
      }
      setDeleteTarget(null);
      await loadWorkflows(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除学习提醒失败");
    } finally {
      setDeletingWorkflowId(null);
    }
  };

  const handleViewResult = (sessionId: string, runId?: string | null) => {
    openGlobalAssistant({
      sessionId,
      runId: runId ?? undefined,
    });
    onClose?.();
  };

  const renderRunHistory = (wf: AgentWorkflowItem) => {
    if (expandedHistoryId !== wf.id) return null;
    const runs = runsByWorkflowId[wf.id] ?? [];
    const isLoadingRuns = loadingHistoryId === wf.id;

    return (
      <div className="mt-3 rounded-md border border-rule bg-paper-warm/70 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-bold text-ink">最近运行记录</span>
          {isLoadingRuns ? <span className="text-xs text-ink-muted">读取中…</span> : null}
        </div>
        {runs.length === 0 && !isLoadingRuns ? (
          <p className="text-xs text-ink-muted">暂无运行记录，可点击「立即试跑」体验一次。</p>
        ) : (
          <div className="space-y-2">
            {runs.map((run) => {
              const statusMeta = formatRunStatusLabel(run.status);
              const cancellable = canCancelStudentWorkflowRun(run.status) && Boolean(run.runId);
              return (
                <div
                  key={run.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-rule/80 bg-paper px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={statusMeta.variant} className="text-xs">
                        {statusMeta.label}
                      </Badge>
                      <span className="ll-num text-ink-muted">
                        {formatShortDateTime(run.updatedAt ?? run.createdAt ?? run.scheduledFor)}
                      </span>
                    </div>
                    {run.errorMessage ? (
                      <p className="line-clamp-2 text-xs text-red">{run.errorMessage}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {cancellable && run.runId ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="student-workflow-cancel-run-btn"
                        disabled={cancellingRunId === run.runId}
                        className="gap-1 border-red/40 text-xs text-red hover:bg-red/10"
                        onClick={() => handleCancelRun(wf.id, run.runId!)}
                      >
                        <Square className="size-3" />
                        <span>{cancellingRunId === run.runId ? "中止中…" : "中止运行"}</span>
                      </Button>
                    ) : null}
                    {run.status === "completed" && run.sessionId ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="gap-1 text-xs text-ink-you"
                        onClick={() => handleViewResult(run.sessionId!, run.runId)}
                      >
                        <ExternalLink className="size-3" />
                        <span>查看结果</span>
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
    <div className="flex flex-col gap-4" data-testid="student-workflows-content">
      {/* 只读安全边界提示 + 配额进度 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rule bg-paper-warm/80 px-3.5 py-2.5">
        <div className="flex min-w-0 items-start gap-2 text-xs text-ink-soft">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ink-you" aria-hidden="true" />
          <span>仅基于本人学习数据生成只读复习提醒，不修改作业或对外发送消息。</span>
        </div>
        <Badge
          variant="secondary"
          data-testid="student-workflow-quota-badge"
          className="ll-num shrink-0 text-xs tabular-nums"
        >
          已启用 {activeCount} / {STUDENT_MAX_ACTIVE_WORKFLOWS}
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
          <span>限时测验进行中，定时学习提醒的立即试跑与自动触发已临时暂停，交卷后自动恢复。</span>
        </div>
      ) : null}

      {/* 顶部操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink-muted">学习提醒清单</span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="gap-1 text-xs text-ink-muted"
            disabled={loading}
            onClick={() => void loadWorkflows()}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="default"
            data-testid="student-workflow-new-custom-btn"
            className="gap-1 text-xs"
            onClick={() => setCreateFormOpen((prev) => !prev)}
          >
            <Plus className="size-3.5" />
            <span>新建学习提醒</span>
          </Button>
        </div>
      </div>

      {/* 新建自定义学习提醒表单 */}
      {createFormOpen ? (
        <Paper
          stock="slip"
          seed="student-custom-workflow-form"
          data-testid="student-workflow-create-form"
          className="space-y-3 border border-ink-you/30 p-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-sm font-bold text-ink">
              <Sparkles className="size-4 text-marker" />
              <span>新建个人定时学习提醒</span>
            </div>
            <Badge variant="outline" className="text-xs">
              只读伴学
            </Badge>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-ink" htmlFor="student-wf-new-name">
              提醒名称
            </label>
            <Input
              id="student-wf-new-name"
              value={newName}
              maxLength={120}
              placeholder="例如：每晚睡前错题速览"
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-bold text-ink" htmlFor="student-wf-new-prompt">
                想让 AI 按时帮你整理什么？
              </label>
              <span className="ll-num text-xs text-ink-muted">{newPrompt.length} / 1000</span>
            </div>
            <Textarea
              id="student-wf-new-prompt"
              rows={3}
              maxLength={1000}
              value={newPrompt}
              placeholder="例如：帮我挑出今天到期的 3 道数学错题和明天截止的作业，按轻重缓急排个 15 分钟复习顺序。"
              onChange={(e) => setNewPrompt(e.target.value)}
            />
          </div>

          {/* 快捷时间预设 */}
          <div className="space-y-1.5">
            <span className="block text-xs font-bold text-ink">快捷时间</span>
            <div className="flex flex-wrap gap-1.5">
              {STUDENT_SCHEDULE_PRESETS.map((preset) => {
                const active =
                  newSchedule.cadence === preset.cadence && newSchedule.time === preset.time;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    className="text-xs"
                    onClick={() =>
                      setNewSchedule((prev) => ({
                        ...prev,
                        cadence: preset.cadence,
                        time: preset.time,
                      }))
                    }
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Select
              value={newSchedule.cadence}
              onValueChange={(value) => setNewSchedule((prev) => ({ ...prev, cadence: value }))}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="提醒频率" />
              </SelectTrigger>
              <SelectContent>
                {STUDENT_CADENCE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value} className="text-xs">
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="time"
              value={newSchedule.time}
              className="h-8 text-xs"
              onChange={(e) => setNewSchedule((prev) => ({ ...prev, time: e.target.value }))}
            />
            <Select
              value={newSchedule.timezone}
              onValueChange={(value) => setNewSchedule((prev) => ({ ...prev, timezone: value }))}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="时区" />
              </SelectTrigger>
              <SelectContent>
                {STUDENT_TIMEZONE_OPTIONS.map((tz) => (
                  <SelectItem key={tz.value} value={tz.value} className="text-xs">
                    {tz.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-xs"
              onClick={() => setCreateFormOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="xs"
              data-testid="student-workflow-create-submit-btn"
              disabled={savingKey === "create-custom"}
              className="text-xs"
              onClick={() => void handleCreateCustomWorkflow()}
            >
              {savingKey === "create-custom" ? "创建中…" : "保存并启用"}
            </Button>
          </div>
        </Paper>
      ) : null}

      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <div className="space-y-3">
          {/* 1. 官方推荐：每周个人错题与作业复盘 */}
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
                  <h4 className="text-sm font-bold text-ink">{presetTemplate.titleZh}</h4>
                  <Badge variant="secondary" className="text-xs">
                    官方推荐
                  </Badge>
                  {presetWorkflow?.lastRunStatus ? (
                    <Badge
                      variant={formatRunStatusLabel(presetWorkflow.lastRunStatus).variant}
                      className="text-xs"
                    >
                      {formatRunStatusLabel(presetWorkflow.lastRunStatus).label}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs leading-relaxed text-ink-soft">
                  {presetTemplate.descriptionZh}
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs text-ink-muted">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock className="size-3.5" />
                    <span>
                      {presetWorkflow
                        ? formatStudentScheduleLabel(presetWorkflow.cronExpr, presetWorkflow.timezone)
                        : presetTemplate.scheduleHintZh}
                    </span>
                  </span>
                  {presetWorkflow?.nextRunAt && presetWorkflow.enabled ? (
                    <span className="ll-num inline-flex items-center gap-1">
                      <Clock3 className="size-3.5" />
                      <span>下次：{formatShortDateTime(presetWorkflow.nextRunAt)}</span>
                    </span>
                  ) : null}
                </div>
              </div>

              <Switch
                aria-label="开关每周个人复盘提醒"
                checked={Boolean(presetWorkflow?.enabled)}
                disabled={savingKey === "preset-toggle"}
                onCheckedChange={(checked) => void handleTogglePreset(checked)}
              />
            </div>

            {/* 快捷时间 & 补充要求折叠区 */}
            <div className="space-y-2 rounded-md border border-rule/80 bg-paper-warm/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink">提醒时间</span>
                <div className="flex flex-wrap gap-1.5">
                  {STUDENT_SCHEDULE_PRESETS.map((preset) => {
                    const active =
                      presetSchedule.cadence === preset.cadence &&
                      presetSchedule.time === preset.time;
                    return (
                      <Button
                        key={preset.id}
                        type="button"
                        size="xs"
                        variant={active ? "secondary" : "ghost"}
                        className="h-6 px-2 text-xs"
                        onClick={() =>
                          setPresetSchedule((prev) => ({
                            ...prev,
                            cadence: preset.cadence,
                            time: preset.time,
                          }))
                        }
                      >
                        {preset.label}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-6 gap-1 px-1.5 text-xs text-ink-muted"
                  onClick={() => setPresetPromptOpen((prev) => !prev)}
                >
                  <MessageSquarePlus className="size-3.5" />
                  <span>{presetPromptText.trim() ? "编辑补充要求" : "添加补充要求"}</span>
                  {presetPromptOpen ? (
                    <ChevronUp className="size-3" />
                  ) : (
                    <ChevronDown className="size-3" />
                  )}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={savingKey === "preset-save"}
                  className="h-7 text-xs"
                  onClick={() => void handleSavePresetSettings()}
                >
                  {savingKey === "preset-save" ? "保存中…" : "保存设置"}
                </Button>
              </div>

              {presetPromptOpen ? (
                <div className="space-y-1 pt-1">
                  <Textarea
                    rows={2}
                    maxLength={1000}
                    value={presetPromptText}
                    placeholder="可选：例如优先帮我复习数学和英语的到期错题，每科挑 2 道最容易错的。"
                    onChange={(e) => setPresetPromptText(e.target.value)}
                  />
                  <div className="text-right text-xs text-ink-muted ll-num">
                    {presetPromptText.length} / 1000
                  </div>
                </div>
              ) : null}
            </div>

            {/* 操作行 */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="student-workflow-preset-trigger-btn"
                  disabled={isExamLocked || triggeringKey !== null}
                  className="gap-1 text-xs"
                  onClick={() => void handleTriggerNow(presetWorkflow)}
                >
                  <Play className="size-3" />
                  <span>
                    {triggeringKey === (presetWorkflow?.id ?? "preset-create-run")
                      ? "启动中…"
                      : "立即试跑"}
                  </span>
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
                    <span>中止运行</span>
                  </Button>
                ) : null}
                {presetWorkflow?.lastRunStatus === "completed" && presetWorkflow.lastSessionId ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="gap-1 text-xs text-ink-you"
                    onClick={() =>
                      handleViewResult(presetWorkflow.lastSessionId!, presetWorkflow.lastRunId)
                    }
                  >
                    <ExternalLink className="size-3" />
                    <span>查看最近结果</span>
                  </Button>
                ) : null}
              </div>

              {presetWorkflow ? (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="gap-1 text-xs text-ink-muted"
                    onClick={() => void handleToggleHistory(presetWorkflow.id)}
                  >
                    <History className="size-3.5" />
                    <span>记录</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid="student-workflow-preset-delete-btn"
                    className="gap-1 text-xs text-red hover:bg-red/10"
                    onClick={() => setDeleteTarget(presetWorkflow)}
                  >
                    <Trash2 className="size-3.5" />
                    <span>删除</span>
                  </Button>
                </div>
              ) : null}
            </div>

            {presetWorkflow ? renderRunHistory(presetWorkflow) : null}
          </Paper>

          {/* 2. 我的自定义定时提醒列表 */}
          {customWorkflows.length > 0 ? (
            <div className="space-y-2.5">
              <Separator />
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink-muted">我的自定义学习提醒</span>
                <span className="ll-num text-xs text-ink-muted">{customWorkflows.length} 条</span>
              </div>

              {customWorkflows.map((wf) => {
                const statusMeta = formatRunStatusLabel(wf.lastRunStatus);
                const isEditing = editingWorkflowId === wf.id;
                const cancellable =
                  canCancelStudentWorkflowRun(wf.lastRunStatus) && Boolean(wf.lastRunId);

                return (
                  <Paper
                    key={wf.id}
                    stock="paper"
                    seed={`student-custom-wf-${wf.name}`}
                    data-testid="student-workflow-custom-card"
                    className="space-y-3 p-4"
                  >
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <Input
                          value={editName}
                          maxLength={120}
                          placeholder="提醒名称"
                          onChange={(e) => setEditName(e.target.value)}
                        />
                        <Textarea
                          rows={3}
                          maxLength={1000}
                          value={editPrompt}
                          placeholder="希望 AI 按时整理的复习要求"
                          onChange={(e) => setEditPrompt(e.target.value)}
                        />
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <Select
                            value={editSchedule.cadence}
                            onValueChange={(value) =>
                              setEditSchedule((prev) => ({ ...prev, cadence: value }))
                            }
                          >
                            <SelectTrigger className="h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {STUDENT_CADENCE_OPTIONS.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Input
                            type="time"
                            value={editSchedule.time}
                            className="h-8 text-xs"
                            onChange={(e) =>
                              setEditSchedule((prev) => ({ ...prev, time: e.target.value }))
                            }
                          />
                          <Select
                            value={editSchedule.timezone}
                            onValueChange={(value) =>
                              setEditSchedule((prev) => ({ ...prev, timezone: value }))
                            }
                          >
                            <SelectTrigger className="h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {STUDENT_TIMEZONE_OPTIONS.map((tz) => (
                                <SelectItem key={tz.value} value={tz.value} className="text-xs">
                                  {tz.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-xs"
                            onClick={() => setEditingWorkflowId(null)}
                          >
                            取消
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            disabled={savingKey === `edit:${wf.id}`}
                            className="text-xs"
                            onClick={() => void handleSaveEditCustom(wf)}
                          >
                            {savingKey === `edit:${wf.id}` ? "保存中…" : "保存修改"}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h4 className="text-sm font-bold text-ink">{wf.name}</h4>
                              <Badge variant="outline" className="text-xs">
                                自定义
                              </Badge>
                              {wf.lastRunStatus ? (
                                <Badge variant={statusMeta.variant} className="text-xs">
                                  {statusMeta.label}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="line-clamp-2 text-xs leading-relaxed text-ink-soft">
                              {wf.customPrompt}
                            </p>
                            <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                              <span className="inline-flex items-center gap-1">
                                <CalendarClock className="size-3.5" />
                                <span>{formatStudentScheduleLabel(wf.cronExpr, wf.timezone)}</span>
                              </span>
                              {wf.nextRunAt && wf.enabled ? (
                                <span className="ll-num inline-flex items-center gap-1">
                                  <Clock3 className="size-3.5" />
                                  <span>下次：{formatShortDateTime(wf.nextRunAt)}</span>
                                </span>
                              ) : null}
                            </div>
                          </div>

                          <Switch
                            aria-label={`开关学习提醒 ${wf.name}`}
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
                              <span>{triggeringKey === wf.id ? "启动中…" : "立即试跑"}</span>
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
                                <span>中止运行</span>
                              </Button>
                            ) : null}
                            {wf.lastRunStatus === "completed" && wf.lastSessionId ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                className="gap-1 text-xs text-ink-you"
                                onClick={() => handleViewResult(wf.lastSessionId!, wf.lastRunId)}
                              >
                                <ExternalLink className="size-3" />
                                <span>查看结果</span>
                              </Button>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="text-xs text-ink-muted"
                              onClick={() => handleStartEditCustom(wf)}
                            >
                              编辑
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="gap-1 text-xs text-ink-muted"
                              onClick={() => void handleToggleHistory(wf.id)}
                            >
                              <History className="size-3.5" />
                              <span>记录</span>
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
                              <span>删除</span>
                            </Button>
                          </div>
                        </div>

                        {renderRunHistory(wf)}
                      </>
                    )}
                  </Paper>
                );
              })}
            </div>
          ) : null}
        </div>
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
            <AlertDialogTitle>确认删除这条定时学习提醒？</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{deleteTarget?.name ?? ""}」后，系统将不再按计划自动生成该提醒。
              {deleteTarget && canCancelStudentWorkflowRun(deleteTarget.lastRunStatus)
                ? "当前有正在运行的任务，删除计划不会强制中断已在后台执行的任务，如需立即停止请先点击「中止运行」。"
                : "过往已在 AI 学习助手中生成的复习记录仍会保留。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingWorkflowId)}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingWorkflowId)}
              onClick={() => void handleConfirmDelete()}
            >
              {deletingWorkflowId ? "删除中…" : "确认删除"}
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,980px)] flex-col overflow-y-auto bg-paper sm:max-w-[min(94vw,980px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
        data-testid="student-workflows-sheet"
        data-layout-mode="workspace"
      >
        <DialogHeader className="pb-2">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BellRing className="size-5 text-ink-you" />
            <span>定时学习提醒</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-soft">
            为自己设定轻量的定时复习与作业复盘计划，按时在学习助手中生成专属清单。
          </DialogDescription>
        </DialogHeader>
        <div className="mt-3">
          {open ? (
            <StudentWorkflowsContent
              isExamLocked={isExamLocked}
              onClose={() => onOpenChange(false)}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
