import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Globe,
  History,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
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
  AgentWorkflowTemplateType,
  SchoolClassSummary,
} from "@shared/types";
import {
  cancelAgentRunApi,
  createAgentWorkflowApi,
  deleteAgentWorkflowApi,
  listAgentWorkflowRunsApi,
  listAgentWorkflowsApi,
  toggleAgentWorkflowApi,
  triggerAgentWorkflowApi,
  updateAgentWorkflowApi,
} from "@/api";
import { useGlobalAssistantActions } from "@/features/agent/GlobalAssistantContext";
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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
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
import { formatShortDate, useSandboxWriteGuard } from "./shared";

const ALL_CLASSES_SCOPE = "__all_classes__";
export const DEFAULT_TEACHER_WORKFLOW_TIMEZONE = "Asia/Shanghai";

export function detectBrowserTimezone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone?.trim();
    if (resolved) return resolved;
  } catch {
    // 非标准 Intl 环境安全回退至北京时间
  }
  return DEFAULT_TEACHER_WORKFLOW_TIMEZONE;
}

export interface TeacherSchedulePreset {
  id: string;
  label: string;
  cadence: string;
  time: string;
}

export const TEACHER_WORKFLOW_SCHEDULE_PRESETS: Record<
  "teacher_daily_missing_homework" | "teacher_weekly_weakness_brief",
  readonly TeacherSchedulePreset[]
> = {
  teacher_daily_missing_homework: [
    { id: "weekdays-1700", label: "每个工作日 17:00", cadence: "weekdays", time: "17:00" },
    { id: "everyday-2000", label: "每晚 20:00", cadence: "everyday", time: "20:00" },
    { id: "everyday-2100", label: "每天 21:00", cadence: "everyday", time: "21:00" },
  ],
  teacher_weekly_weakness_brief: [
    { id: "fri-1700", label: "每周五 17:00", cadence: "5", time: "17:00" },
    { id: "fri-1800", label: "每周五 18:00", cadence: "5", time: "18:00" },
    { id: "sun-2000", label: "每周日 20:00", cadence: "0", time: "20:00" },
  ],
};

export interface TeacherScheduleOption {
  value: string;
  label: string;
}

export const TEACHER_DAILY_CADENCE_OPTIONS: TeacherScheduleOption[] = [
  { value: "weekdays", label: "每个工作日" },
  { value: "everyday", label: "每天" },
];

export const TEACHER_WEEKLY_CADENCE_OPTIONS: TeacherScheduleOption[] = [
  { value: "1", label: "每周一" },
  { value: "2", label: "每周二" },
  { value: "3", label: "每周三" },
  { value: "4", label: "每周四" },
  { value: "5", label: "每周五" },
  { value: "6", label: "每周六" },
  { value: "0", label: "每周日" },
];

export const TEACHER_CUSTOM_CADENCE_OPTIONS: TeacherScheduleOption[] = [
  ...TEACHER_DAILY_CADENCE_OPTIONS,
  ...TEACHER_WEEKLY_CADENCE_OPTIONS,
];

const MAX_CUSTOM_PROMPT_LENGTH = 1000;

export const TEACHER_WORKFLOW_TIME_OPTIONS: TeacherScheduleOption[] = [
  { value: "16:00", label: "16:00" },
  { value: "16:30", label: "16:30" },
  { value: "17:00", label: "17:00" },
  { value: "17:30", label: "17:30" },
  { value: "18:00", label: "18:00" },
  { value: "18:30", label: "18:30" },
  { value: "19:00", label: "19:00" },
  { value: "19:30", label: "19:30" },
  { value: "20:00", label: "20:00" },
  { value: "20:30", label: "20:30" },
  { value: "21:00", label: "21:00" },
  { value: "21:30", label: "21:30" },
  { value: "22:00", label: "22:00" },
];

export const TEACHER_WORKFLOW_TIMEZONE_OPTIONS: TeacherScheduleOption[] = [
  { value: "Asia/Shanghai", label: "北京时间（UTC+8）" },
  { value: "Asia/Hong_Kong", label: "香港时间（UTC+8）" },
  { value: "Asia/Taipei", label: "台北时间（UTC+8）" },
  { value: "Asia/Singapore", label: "新加坡时间（UTC+8）" },
  { value: "Asia/Tokyo", label: "东京时间（UTC+9）" },
  { value: "Europe/London", label: "伦敦时间" },
  { value: "America/New_York", label: "美东时间（纽约）" },
  { value: "America/Los_Angeles", label: "美西时间（洛杉矶）" },
];

export interface ParsedTeacherWorkflowSchedule {
  cadence: string;
  time: string;
  timezone: string;
  isCustomFallback: boolean;
}

export interface WorkflowFocusAction {
  kind: "approve" | "view_result";
  label: string;
  sessionId?: string;
  runId?: string;
}

export const DEFAULT_TEACHER_WORKFLOW_TEMPLATES: AgentWorkflowTemplateInfo[] = [
  {
    templateType: "teacher_daily_missing_homework",
    allowedRoles: ["teacher", "admin"],
    titleZh: "每日作业催交汇总",
    titleEn: "Daily Missing Homework Digest",
    descriptionZh:
      "自动汇总未提交作业名单，并生成待确认的作业催交通知草案（所有外发提醒均需教师人工确认后生效）。",
    descriptionEn:
      "Summarizes unsubmitted homework and drafts a reminder action for your confirmation.",
    defaultCronExpr: "0 17 * * 1-5",
    defaultTimezone: "Asia/Shanghai",
    scheduleHintZh: "每个工作日 17:00",
    scheduleHintEn: "Weekdays at 17:00",
    requiresStudentId: false,
    supportsClassScope: true,
  },
  {
    templateType: "teacher_weekly_weakness_brief",
    allowedRoles: ["teacher", "admin"],
    titleZh: "每周班级薄弱点预警简报",
    titleEn: "Weekly Class Weakness & Risk Brief",
    descriptionZh:
      "汇总本周班级成绩分布、高频错题薄弱知识点与课堂行为趋势，自动输出下周针对性教学干预建议。",
    descriptionEn:
      "Analyzes weekly gradebook trends, high-error questions, and behavior summary for early intervention.",
    defaultCronExpr: "0 18 * * 5",
    defaultTimezone: "Asia/Shanghai",
    scheduleHintZh: "每周五 18:00",
    scheduleHintEn: "Fridays at 18:00",
    requiresStudentId: false,
    supportsClassScope: true,
  },
];

const TEACHER_TEMPLATE_TYPES = new Set<AgentWorkflowTemplateType>([
  "teacher_daily_missing_homework",
  "teacher_weekly_weakness_brief",
]);

function getDefaultScheduleForTemplate(
  templateType: AgentWorkflowTemplateType,
  timezone?: string | null,
): ParsedTeacherWorkflowSchedule {
  const normalizedTimezone = (timezone ?? "").trim() || DEFAULT_TEACHER_WORKFLOW_TIMEZONE;
  if (templateType === "teacher_weekly_weakness_brief") {
    return {
      cadence: "5",
      time: "18:00",
      timezone: normalizedTimezone,
      isCustomFallback: false,
    };
  }
  return {
    cadence: "weekdays",
    time: "17:00",
    timezone: normalizedTimezone,
    isCustomFallback: false,
  };
}

function formatTimezoneShortLabel(timezone: string): string {
  const matched = TEACHER_WORKFLOW_TIMEZONE_OPTIONS.find((item) => item.value === timezone);
  if (matched) return matched.label;
  return timezone;
}

function getCadenceLabel(templateType: AgentWorkflowTemplateType, cadence: string): string {
  const options =
    templateType === "teacher_weekly_weakness_brief"
      ? TEACHER_WEEKLY_CADENCE_OPTIONS
      : templateType === "custom_prompt"
        ? TEACHER_CUSTOM_CADENCE_OPTIONS
        : TEACHER_DAILY_CADENCE_OPTIONS;
  return options.find((item) => item.value === cadence)?.label ?? options[0].label;
}

/**
 * 解析 5 段标准 Cron 表达式与时区为面向教师的自然语言结构化调度配置。
 * 对非预设复杂 Cron 安全标记 isCustomFallback，绝不透传裸 Cron 给界面文案。
 */
export function parseTeacherWorkflowSchedule(
  templateType: AgentWorkflowTemplateType,
  cronExpr?: string | null,
  timezone?: string | null,
): ParsedTeacherWorkflowSchedule {
  const defaults = getDefaultScheduleForTemplate(templateType, timezone);
  const rawCron = (cronExpr ?? "").trim();
  if (!rawCron) {
    return defaults;
  }

  const parts = rawCron.split(/\s+/);
  if (parts.length !== 5) {
    return { ...defaults, isCustomFallback: true };
  }

  const [minuteField, hourField, domField, monthField, dowField] = parts;
  if (domField !== "*" || monthField !== "*") {
    return { ...defaults, isCustomFallback: true };
  }
  if (!/^\d{1,2}$/.test(minuteField) || !/^\d{1,2}$/.test(hourField)) {
    return { ...defaults, isCustomFallback: true };
  }

  const minute = Number(minuteField);
  const hour = Number(hourField);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) {
    return { ...defaults, isCustomFallback: true };
  }
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  if (templateType === "teacher_daily_missing_homework") {
    if (dowField === "1-5") {
      return { cadence: "weekdays", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (dowField === "*" || dowField === "0-6" || dowField === "1-7") {
      return { cadence: "everyday", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    return { ...defaults, isCustomFallback: true };
  }

  if (templateType === "teacher_weekly_weakness_brief") {
    if (/^[0-7]$/.test(dowField)) {
      const normalizedDow = String(Number(dowField) % 7);
      return {
        cadence: normalizedDow,
        time,
        timezone: defaults.timezone,
        isCustomFallback: false,
      };
    }
    return { ...defaults, isCustomFallback: true };
  }

  if (templateType === "custom_prompt") {
    if (dowField === "1-5") {
      return { cadence: "weekdays", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (dowField === "*" || dowField === "0-6" || dowField === "1-7") {
      return { cadence: "everyday", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (/^[0-7]$/.test(dowField)) {
      const normalizedDow = String(Number(dowField) % 7);
      return {
        cadence: normalizedDow,
        time,
        timezone: defaults.timezone,
        isCustomFallback: false,
      };
    }
    return { ...defaults, isCustomFallback: true };
  }

  return { ...defaults, isCustomFallback: true };
}

/**
 * 将教师面板选择的周期与时刻组装为后端支持的标准 5 段 Cron 表达式。
 */
export function buildTeacherWorkflowCronExpr(
  templateType: AgentWorkflowTemplateType,
  cadence: string,
  time: string,
): string {
  const defaults = getDefaultScheduleForTemplate(templateType);
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  const parsedHour = timeMatch ? Number(timeMatch[1]) : Number(defaults.time.split(":")[0]);
  const parsedMinute = timeMatch ? Number(timeMatch[2]) : Number(defaults.time.split(":")[1]);
  const hour = parsedHour >= 0 && parsedHour <= 23 ? parsedHour : Number(defaults.time.split(":")[0]);
  const minute =
    parsedMinute >= 0 && parsedMinute <= 59 ? parsedMinute : Number(defaults.time.split(":")[1]);

  if (templateType === "teacher_weekly_weakness_brief") {
    const dow = /^[0-6]$/.test(cadence) ? cadence : "5";
    return `${minute} ${hour} * * ${dow}`;
  }

  if (templateType === "custom_prompt" && /^[0-6]$/.test(cadence)) {
    return `${minute} ${hour} * * ${cadence}`;
  }

  const dow = cadence === "everyday" ? "*" : "1-5";
  return `${minute} ${hour} * * ${dow}`;
}

/**
 * 过滤并兜底返回面向教师的预设定时工作流模板列表。
 */
export function resolveTeacherWorkflowTemplates(
  templates?: AgentWorkflowTemplateInfo[] | null,
): AgentWorkflowTemplateInfo[] {
  const matched = (templates ?? []).filter((tpl) => TEACHER_TEMPLATE_TYPES.has(tpl.templateType));
  return matched.length > 0 ? matched : DEFAULT_TEACHER_WORKFLOW_TEMPLATES;
}

/**
 * 将模板或实例级调度转换为面向教师的自然语言日程文案，绝不向界面暴露裸 Cron 表达式。
 */
export function formatTeacherScheduleLabel(
  templateType: AgentWorkflowTemplateType,
  scheduleHintZh?: string | null,
  options?: { cronExpr?: string | null; timezone?: string | null },
): string {
  const instanceCron = (options?.cronExpr ?? "").trim();
  const timezone = (options?.timezone ?? "").trim() || DEFAULT_TEACHER_WORKFLOW_TIMEZONE;
  const tzSuffix =
    timezone !== DEFAULT_TEACHER_WORKFLOW_TIMEZONE
      ? `（${formatTimezoneShortLabel(timezone)}）`
      : "";

  if (instanceCron) {
    const parsed = parseTeacherWorkflowSchedule(templateType, instanceCron, timezone);
    if (!parsed.isCustomFallback) {
      return `${getCadenceLabel(templateType, parsed.cadence)} ${parsed.time}${tzSuffix}`;
    }
    return `按自定义教学节奏自动执行${tzSuffix}`;
  }

  const trimmed = (scheduleHintZh ?? "").trim();
  if (trimmed) {
    if (/[*]/.test(trimmed)) {
      const parsed = parseTeacherWorkflowSchedule(templateType, trimmed, timezone);
      if (!parsed.isCustomFallback) {
        return `${getCadenceLabel(templateType, parsed.cadence)} ${parsed.time}${tzSuffix}`;
      }
      return `按自定义教学节奏自动执行${tzSuffix}`;
    }
    return `${trimmed}${tzSuffix}`;
  }

  if (templateType === "teacher_daily_missing_homework") {
    return `每个工作日 17:00${tzSuffix}`;
  }
  if (templateType === "teacher_weekly_weakness_brief") {
    return `每周五 18:00${tzSuffix}`;
  }
  return `按预设教学节奏自动执行${tzSuffix}`;
}

/**
 * 判断运行状态与会话/运行关联字段，返回对应的全局助手直达动作。
 * 缺失 sessionId 且缺失 runId 时返回 null，不渲染直达按钮。
 */
export function resolveWorkflowFocusAction(
  status?: AgentWorkflowRunStatus | null,
  sessionId?: string | null,
  runId?: string | null,
): WorkflowFocusAction | null {
  const cleanSessionId = (sessionId ?? "").trim() || undefined;
  const cleanRunId = (runId ?? "").trim() || undefined;
  if (!cleanSessionId && !cleanRunId) {
    return null;
  }
  if (status === "awaiting_confirmation") {
    return {
      kind: "approve",
      label: "前往审批",
      sessionId: cleanSessionId,
      runId: cleanRunId,
    };
  }
  if (status === "completed") {
    return {
      kind: "view_result",
      label: "查看结果",
      sessionId: cleanSessionId,
      runId: cleanRunId,
    };
  }
  return null;
}

/**
 * 判断该执行记录是否支持原位重试（失败或超时）。
 */
export function canRetryWorkflowRun(status?: AgentWorkflowRunStatus | null): boolean {
  return status === "failed" || status === "timed_out";
}

/**
 * 判断该执行记录是否处于排队或运行中，支持主动中止。
 */
export function canCancelWorkflowRun(status?: AgentWorkflowRunStatus | null): boolean {
  return status === "queued" || status === "running";
}

function formatWorkflowScheduleError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message.trim();
  if (!msg) return fallback;
  if (msg.includes("WORKFLOW_CRON_TOO_FREQUENT")) {
    return "定时执行频率过高，请选择间隔更长的周期或时刻后重试。";
  }
  return msg;
}

export interface WorkflowRunStatusMeta {
  label: string;
  variant: "default" | "secondary" | "outline" | "destructive";
}

export function formatWorkflowRunStatusMeta(
  status?: AgentWorkflowRunStatus | null,
): WorkflowRunStatusMeta {
  switch (status) {
    case "completed":
      return { label: "已完成", variant: "default" };
    case "awaiting_confirmation":
      return { label: "待人工确认", variant: "secondary" };
    case "running":
      return { label: "执行中", variant: "secondary" };
    case "queued":
      return { label: "排队中", variant: "outline" };
    case "failed":
      return { label: "执行失败", variant: "destructive" };
    case "timed_out":
      return { label: "执行超时", variant: "destructive" };
    case "skipped_quota":
      return { label: "已跳过（配额保护）", variant: "outline" };
    case "skipped_concurrency":
      return { label: "已跳过（并发保护）", variant: "outline" };
    case "cancelled":
      return { label: "已取消", variant: "outline" };
    default:
      return { label: "尚未运行", variant: "outline" };
  }
}

/**
 * 生成面向教师的执行结果摘要文案，严格不拼接任何内部数据库 ID 或裸 Cron 表达式。
 */
export function buildTeacherWorkflowSummaryText(
  workflow: AgentWorkflowItem | null,
  className?: string | null,
): string {
  if (!workflow) {
    return "尚未启用该定时任务，开启开关后将按预设教学节奏自动汇总并生成待确认建议。";
  }
  const scopeLabel = className ? `「${className}」` : "全部授课班级";
  if (!workflow.lastRunAt) {
    return workflow.enabled
      ? `已面向${scopeLabel}开启自动调度，等待首个定时周期触发或手动立即运行。`
      : `已面向${scopeLabel}创建配置，当前处于暂停状态。`;
  }
  const statusMeta = formatWorkflowRunStatusMeta(workflow.lastRunStatus);
  const timeText = formatShortDate(workflow.lastRunAt);
  if (workflow.lastRunStatus === "failed" && workflow.lastErrorMessage) {
    return `最近执行于 ${timeText}（${statusMeta.label}）：${workflow.lastErrorMessage}`;
  }
  if (workflow.lastRunStatus === "awaiting_confirmation") {
    return `最近执行于 ${timeText}（${scopeLabel}），已生成待确认草案，请核对后再正式发出。`;
  }
  return `最近执行于 ${timeText}（${scopeLabel} · ${statusMeta.label}）。`;
}

/**
 * 严格按模板类型与当前所选班级作用域匹配工作流，绝不跨班级回退误触发其他班级任务。
 */
export function matchTeacherWorkflowForScope(
  workflows: readonly AgentWorkflowItem[],
  templateType: AgentWorkflowTemplateType,
  scopeClassId: string,
): AgentWorkflowItem | null {
  const targetClass = scopeClassId === ALL_CLASSES_SCOPE ? null : scopeClassId;
  return (
    workflows.find(
      (wf) => wf.templateType === templateType && (wf.classId ?? null) === targetClass,
    ) ?? null
  );
}

export interface TeacherAgentWorkflowsPanelProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId?: (classId: string) => void;
  onRefreshWorkspace?: () => void;
  onCloseSheet?: () => void;
  onFocusInAssistant?: (target: { sessionId?: string; runId?: string }) => void;
  initialWorkflows?: AgentWorkflowItem[];
  initialTemplates?: AgentWorkflowTemplateInfo[];
  initialRunsByWorkflowId?: Record<string, AgentWorkflowRunItem[]>;
  initialExpandedTemplateType?: AgentWorkflowTemplateType | null;
}

export function TeacherAgentWorkflowsPanel({
  classes,
  selectedClassId,
  onRefreshWorkspace,
  onCloseSheet,
  onFocusInAssistant,
  initialWorkflows,
  initialTemplates,
  initialRunsByWorkflowId,
  initialExpandedTemplateType = null,
}: TeacherAgentWorkflowsPanelProps) {
  const { isSandbox, guardWrite } = useSandboxWriteGuard();
  const { openWithFocusTarget } = useGlobalAssistantActions();
  const [workflows, setWorkflows] = useState<AgentWorkflowItem[]>(initialWorkflows ?? []);
  const [templates, setTemplates] = useState<AgentWorkflowTemplateInfo[]>(() =>
    resolveTeacherWorkflowTemplates(initialTemplates),
  );
  const [loading, setLoading] = useState(!initialWorkflows);
  const [scopeClassId, setScopeClassId] = useState<string>(
    selectedClassId || classes[0]?.id || ALL_CLASSES_SCOPE,
  );
  const [busyTemplate, setBusyTemplate] = useState<string | null>(null);
  const [savingScheduleTemplate, setSavingScheduleTemplate] = useState<string | null>(null);
  const [triggeringTemplate, setTriggeringTemplate] = useState<string | null>(null);
  const [retryingRunKey, setRetryingRunKey] = useState<string | null>(null);
  const [scheduleDrafts, setScheduleDrafts] = useState<
    Partial<Record<AgentWorkflowTemplateType, { cadence: string; time: string; timezone: string }>>
  >({});
  const [expandedRunsType, setExpandedRunsType] = useState<AgentWorkflowTemplateType | null>(
    initialExpandedTemplateType,
  );
  const [runsByWorkflowId, setRunsByWorkflowId] = useState<Record<string, AgentWorkflowRunItem[]>>(
    initialRunsByWorkflowId ?? {},
  );
  const [loadingRunsId, setLoadingRunsId] = useState<string | null>(null);
  const [advancedOpenByType, setAdvancedOpenByType] = useState<Record<string, boolean>>({});
  const defaultLocalTimezone = useMemo(() => detectBrowserTimezone(), []);

  // 补充指令、自定义工作流、删除确认与中止运行状态
  const [promptOpenByType, setPromptOpenByType] = useState<Record<string, boolean>>({});
  const [promptDraftByType, setPromptDraftByType] = useState<Record<string, string>>({});
  const [savingPromptType, setSavingPromptType] = useState<string | null>(null);
  const [createFormOpen, setCreateFormOpen] = useState(false);
  const [newCustomName, setNewCustomName] = useState("");
  const [newCustomPrompt, setNewCustomPrompt] = useState("");
  const [newCustomClassId, setNewCustomClassId] = useState<string>(
    selectedClassId || classes[0]?.id || ALL_CLASSES_SCOPE,
  );
  const [newCustomCadence, setNewCustomCadence] = useState("3");
  const [newCustomTime, setNewCustomTime] = useState("20:00");
  const [newCustomTimezone, setNewCustomTimezone] = useState(defaultLocalTimezone);
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [expandedCustomRunsId, setExpandedCustomRunsId] = useState<string | null>(null);
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [editCustomName, setEditCustomName] = useState("");
  const [editCustomPrompt, setEditCustomPrompt] = useState("");
  const [editCustomCadence, setEditCustomCadence] = useState("weekdays");
  const [editCustomTime, setEditCustomTime] = useState("18:00");
  const [editCustomTimezone, setEditCustomTimezone] = useState(defaultLocalTimezone);
  const [savingCustomId, setSavingCustomId] = useState<string | null>(null);
  const [busyCustomId, setBusyCustomId] = useState<string | null>(null);
  const [triggeringCustomId, setTriggeringCustomId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentWorkflowItem | null>(null);
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedClassId && scopeClassId === ALL_CLASSES_SCOPE && classes.length > 0) {
      setScopeClassId(selectedClassId);
    }
  }, [classes.length, scopeClassId, selectedClassId]);

  const classNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const cls of classes) {
      map.set(cls.id, cls.className);
    }
    return map;
  }, [classes]);

  const loadWorkflows = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const res = await listAgentWorkflowsApi(undefined, signal);
      if (signal?.aborted) return;
      setWorkflows(res.workflows ?? []);
      setTemplates(resolveTeacherWorkflowTemplates(res.templates));
    } catch {
      if (signal?.aborted) return;
      setTemplates((prev) => resolveTeacherWorkflowTemplates(prev));
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (initialWorkflows) return;
    const controller = new AbortController();
    void loadWorkflows(controller.signal);
    return () => {
      controller.abort();
    };
  }, [initialWorkflows, loadWorkflows]);

  const findWorkflowForTemplate = useCallback(
    (templateType: AgentWorkflowTemplateType): AgentWorkflowItem | null =>
      matchTeacherWorkflowForScope(workflows, templateType, scopeClassId),
    [scopeClassId, workflows],
  );

  const resolveEffectiveSchedule = useCallback(
    (
      tpl: AgentWorkflowTemplateInfo,
      workflow: AgentWorkflowItem | null,
    ): ParsedTeacherWorkflowSchedule => {
      const base = parseTeacherWorkflowSchedule(
        tpl.templateType,
        workflow?.cronExpr ?? tpl.defaultCronExpr,
        workflow?.timezone ?? tpl.defaultTimezone ?? defaultLocalTimezone,
      );
      const draft = scheduleDrafts[tpl.templateType];
      if (!draft) return base;
      return {
        cadence: draft.cadence,
        time: draft.time,
        timezone: draft.timezone,
        isCustomFallback: false,
      };
    },
    [defaultLocalTimezone, scheduleDrafts],
  );

  const upsertWorkflowInState = useCallback((updated: AgentWorkflowItem) => {
    setWorkflows((prev) => {
      const idx = prev.findIndex((item) => item.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }, []);

  const refreshWorkflowRuns = useCallback(
    async (workflowId: string, fallbackRun?: AgentWorkflowRunItem) => {
      try {
        const res = await listAgentWorkflowRunsApi(workflowId, 6);
        setRunsByWorkflowId((prev) => ({
          ...prev,
          [workflowId]: res.runs ?? [],
        }));
      } catch {
        if (fallbackRun) {
          setRunsByWorkflowId((prev) => ({
            ...prev,
            [workflowId]: [fallbackRun, ...(prev[workflowId] ?? []).slice(0, 5)],
          }));
        }
      }
    },
    [],
  );

  const handleOpenFocusTarget = useCallback(
    (action: WorkflowFocusAction) => {
      if (onFocusInAssistant) {
        onFocusInAssistant({
          sessionId: action.sessionId,
          runId: action.runId,
        });
        return;
      }
      openWithFocusTarget({
        sessionId: action.sessionId,
        runId: action.runId,
      });
      onCloseSheet?.();
    },
    [onCloseSheet, onFocusInAssistant, openWithFocusTarget],
  );

  const handleUpdateSchedule = async (
    tpl: AgentWorkflowTemplateInfo,
    patch: Partial<{ cadence: string; time: string; timezone: string }>,
  ) => {
    if (!guardWrite(`调整定时工作流「${tpl.titleZh}」调度时间`)) return;
    const existing = findWorkflowForTemplate(tpl.templateType);
    const current = resolveEffectiveSchedule(tpl, existing);
    const nextCadence = patch.cadence ?? current.cadence;
    const nextTime = patch.time ?? current.time;
    const nextTimezone = patch.timezone ?? current.timezone;
    const nextCronExpr = buildTeacherWorkflowCronExpr(tpl.templateType, nextCadence, nextTime);
    const effectiveClassId = scopeClassId === ALL_CLASSES_SCOPE ? null : scopeClassId;

    setScheduleDrafts((prev) => ({
      ...prev,
      [tpl.templateType]: { cadence: nextCadence, time: nextTime, timezone: nextTimezone },
    }));
    setSavingScheduleTemplate(tpl.templateType);
    try {
      if (existing) {
        const res = await updateAgentWorkflowApi(existing.id, {
          classId: effectiveClassId,
          cronExpr: nextCronExpr,
          timezone: nextTimezone,
        });
        upsertWorkflowInState(res.workflow);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: tpl.templateType,
          name: tpl.titleZh,
          classId: effectiveClassId,
          cronExpr: nextCronExpr,
          timezone: nextTimezone,
          enabled: false,
        });
        upsertWorkflowInState(res.workflow);
      }
      setScheduleDrafts((prev) => {
        const next = { ...prev };
        delete next[tpl.templateType];
        return next;
      });
      const updatedLabel = formatTeacherScheduleLabel(tpl.templateType, undefined, {
        cronExpr: nextCronExpr,
        timezone: nextTimezone,
      });
      toast.success(`已更新「${tpl.titleZh}」调度为 ${updatedLabel}`);
      onRefreshWorkspace?.();
    } catch (err) {
      setScheduleDrafts((prev) => {
        const next = { ...prev };
        delete next[tpl.templateType];
        return next;
      });
      toast.error(formatWorkflowScheduleError(err, "更新定时工作流调度失败"));
    } finally {
      setSavingScheduleTemplate(null);
    }
  };

  const handleToggleTemplate = async (
    tpl: AgentWorkflowTemplateInfo,
    nextEnabled: boolean,
  ) => {
    if (!guardWrite(`${nextEnabled ? "启用" : "停用"}定时工作流「${tpl.titleZh}」`)) return;
    setBusyTemplate(tpl.templateType);
    try {
      const existing = findWorkflowForTemplate(tpl.templateType);
      const effectiveClassId = scopeClassId === ALL_CLASSES_SCOPE ? null : scopeClassId;
      const effectiveSchedule = resolveEffectiveSchedule(tpl, existing);
      const effectiveCronExpr = effectiveSchedule.isCustomFallback
        ? existing?.cronExpr ?? tpl.defaultCronExpr
        : buildTeacherWorkflowCronExpr(
            tpl.templateType,
            effectiveSchedule.cadence,
            effectiveSchedule.time,
          );
      const effectiveTimezone = effectiveSchedule.timezone;

      if (existing) {
        const needsConfigSync =
          (existing.classId ?? null) !== effectiveClassId ||
          existing.cronExpr !== effectiveCronExpr ||
          existing.timezone !== effectiveTimezone;
        const res = needsConfigSync
          ? await updateAgentWorkflowApi(existing.id, {
              classId: effectiveClassId,
              cronExpr: effectiveCronExpr,
              timezone: effectiveTimezone,
              enabled: nextEnabled,
            })
          : await toggleAgentWorkflowApi(existing.id, nextEnabled);
        upsertWorkflowInState(res.workflow);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: tpl.templateType,
          name: tpl.titleZh,
          classId: effectiveClassId,
          cronExpr: effectiveCronExpr,
          timezone: effectiveTimezone,
          enabled: nextEnabled,
        });
        upsertWorkflowInState(res.workflow);
      }
      toast.success(
        nextEnabled
          ? `已开启「${tpl.titleZh}」定时自动汇总`
          : `已暂停「${tpl.titleZh}」定时自动汇总`,
      );
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "更新定时工作流状态失败"));
    } finally {
      setBusyTemplate(null);
    }
  };

  const handleTriggerNow = async (tpl: AgentWorkflowTemplateInfo) => {
    if (!guardWrite(`立即运行「${tpl.titleZh}」`)) return;
    setTriggeringTemplate(tpl.templateType);
    try {
      let target = findWorkflowForTemplate(tpl.templateType);
      const effectiveClassId = scopeClassId === ALL_CLASSES_SCOPE ? null : scopeClassId;
      const effectiveSchedule = resolveEffectiveSchedule(tpl, target);
      const effectiveCronExpr = effectiveSchedule.isCustomFallback
        ? target?.cronExpr ?? tpl.defaultCronExpr
        : buildTeacherWorkflowCronExpr(
            tpl.templateType,
            effectiveSchedule.cadence,
            effectiveSchedule.time,
          );
      const effectiveTimezone = effectiveSchedule.timezone;

      if (!target) {
        const created = await createAgentWorkflowApi({
          templateType: tpl.templateType,
          name: tpl.titleZh,
          classId: effectiveClassId,
          cronExpr: effectiveCronExpr,
          timezone: effectiveTimezone,
          enabled: true,
        });
        target = created.workflow;
        upsertWorkflowInState(target);
      }
      const triggered = await triggerAgentWorkflowApi(target.id);
      upsertWorkflowInState(triggered.workflow);
      setRunsByWorkflowId((prev) => ({
        ...prev,
        [target.id]: [triggered.workflowRun, ...(prev[target.id] ?? []).slice(0, 9)],
      }));
      toast.success(`已触发「${tpl.titleZh}」，执行完成后将在本面板更新结果摘要`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "手动触发工作流失败"));
    } finally {
      setTriggeringTemplate(null);
    }
  };

  const handleRetryRun = async (
    tpl: AgentWorkflowTemplateInfo,
    workflow: AgentWorkflowItem,
    retryKey: string,
  ) => {
    if (!guardWrite(`重试定时工作流「${tpl.titleZh}」`)) return;
    setRetryingRunKey(retryKey);
    try {
      const triggered = await triggerAgentWorkflowApi(workflow.id);
      upsertWorkflowInState(triggered.workflow);
      await refreshWorkflowRuns(workflow.id, triggered.workflowRun);
      toast.success(`已重新触发「${tpl.titleZh}」，执行记录与状态摘要已更新`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "重试定时工作流失败"));
    } finally {
      setRetryingRunKey(null);
    }
  };

  const fetchWorkflowRuns = useCallback(async (workflowId: string, showErrorToast = true) => {
    setLoadingRunsId(workflowId);
    try {
      const res = await listAgentWorkflowRunsApi(workflowId, 6);
      setRunsByWorkflowId((prev) => ({
        ...prev,
        [workflowId]: res.runs ?? [],
      }));
    } catch {
      if (showErrorToast) {
        toast.error("加载最近执行记录失败");
      }
    } finally {
      setLoadingRunsId((current) => (current === workflowId ? null : current));
    }
  }, []);

  const handleToggleHistory = async (
    tpl: AgentWorkflowTemplateInfo,
    workflow: AgentWorkflowItem | null,
  ) => {
    if (!workflow) return;
    if (expandedRunsType === tpl.templateType) {
      setExpandedRunsType(null);
      return;
    }
    setExpandedRunsType(tpl.templateType);
    await fetchWorkflowRuns(workflow.id, true);
  };

  const handleSaveTemplateCustomPrompt = async (
    tpl: AgentWorkflowTemplateInfo,
    workflow: AgentWorkflowItem | null,
  ) => {
    if (!guardWrite(`保存「${tpl.titleZh}」补充要求`)) return;
    const rawDraft = promptDraftByType[tpl.templateType] ?? workflow?.customPrompt ?? "";
    const trimmedPrompt = rawDraft.trim().slice(0, MAX_CUSTOM_PROMPT_LENGTH);
    setSavingPromptType(tpl.templateType);
    try {
      if (workflow) {
        const res = await updateAgentWorkflowApi(workflow.id, {
          customPrompt: trimmedPrompt,
        });
        upsertWorkflowInState(res.workflow);
      } else {
        const effectiveClassId = scopeClassId === ALL_CLASSES_SCOPE ? null : scopeClassId;
        const effectiveSchedule = resolveEffectiveSchedule(tpl, null);
        const effectiveCronExpr = buildTeacherWorkflowCronExpr(
          tpl.templateType,
          effectiveSchedule.cadence,
          effectiveSchedule.time,
        );
        const res = await createAgentWorkflowApi({
          templateType: tpl.templateType,
          name: tpl.titleZh,
          classId: effectiveClassId,
          cronExpr: effectiveCronExpr,
          timezone: effectiveSchedule.timezone,
          customPrompt: trimmedPrompt,
          enabled: false,
        });
        upsertWorkflowInState(res.workflow);
      }
      setPromptDraftByType((prev) => ({
        ...prev,
        [tpl.templateType]: trimmedPrompt,
      }));
      toast.success(`已保存「${tpl.titleZh}」的补充要求`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "保存补充要求失败"));
    } finally {
      setSavingPromptType(null);
    }
  };

  const handleCreateCustomWorkflow = async () => {
    if (!guardWrite("新建自定义定时工作流")) return;
    const trimmedName = newCustomName.trim();
    const trimmedPrompt = newCustomPrompt.trim();
    if (!trimmedName) {
      toast.error("请填写自定义计划名称");
      return;
    }
    if (!trimmedPrompt) {
      toast.error("请填写自然语言执行指令");
      return;
    }
    setCreatingCustom(true);
    try {
      const cronExpr = buildTeacherWorkflowCronExpr(
        "custom_prompt",
        newCustomCadence,
        newCustomTime,
      );
      const effectiveClassId = newCustomClassId === ALL_CLASSES_SCOPE ? null : newCustomClassId;
      const res = await createAgentWorkflowApi({
        templateType: "custom_prompt",
        name: trimmedName.slice(0, 120),
        customPrompt: trimmedPrompt.slice(0, MAX_CUSTOM_PROMPT_LENGTH),
        classId: effectiveClassId,
        cronExpr,
        timezone: newCustomTimezone || defaultLocalTimezone,
        enabled: true,
      });
      upsertWorkflowInState(res.workflow);
      setNewCustomName("");
      setNewCustomPrompt("");
      setCreateFormOpen(false);
      toast.success(`已创建并启用自定义计划「${res.workflow.name}」`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "创建自定义定时计划失败"));
    } finally {
      setCreatingCustom(false);
    }
  };

  const handleStartEditCustomWorkflow = (workflow: AgentWorkflowItem) => {
    const parsed = parseTeacherWorkflowSchedule(
      "custom_prompt",
      workflow.cronExpr,
      workflow.timezone || defaultLocalTimezone,
    );
    setEditingCustomId(workflow.id);
    setEditCustomName(workflow.name);
    setEditCustomPrompt(workflow.customPrompt);
    setEditCustomCadence(parsed.cadence);
    setEditCustomTime(parsed.time);
    setEditCustomTimezone(parsed.timezone);
  };

  const handleSaveCustomWorkflowEdit = async (workflow: AgentWorkflowItem) => {
    if (!guardWrite(`编辑自定义计划「${workflow.name}」`)) return;
    const trimmedName = editCustomName.trim();
    const trimmedPrompt = editCustomPrompt.trim();
    if (!trimmedName) {
      toast.error("计划名称不能为空");
      return;
    }
    if (!trimmedPrompt) {
      toast.error("执行指令不能为空");
      return;
    }
    setSavingCustomId(workflow.id);
    try {
      const cronExpr = buildTeacherWorkflowCronExpr(
        "custom_prompt",
        editCustomCadence,
        editCustomTime,
      );
      const res = await updateAgentWorkflowApi(workflow.id, {
        name: trimmedName.slice(0, 120),
        customPrompt: trimmedPrompt.slice(0, MAX_CUSTOM_PROMPT_LENGTH),
        cronExpr,
        timezone: editCustomTimezone || defaultLocalTimezone,
      });
      upsertWorkflowInState(res.workflow);
      setEditingCustomId(null);
      toast.success(`已更新自定义计划「${res.workflow.name}」`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "更新自定义计划失败"));
    } finally {
      setSavingCustomId(null);
    }
  };

  const handleToggleCustomWorkflow = async (
    workflow: AgentWorkflowItem,
    nextEnabled: boolean,
  ) => {
    if (!guardWrite(`${nextEnabled ? "启用" : "停用"}自定义计划「${workflow.name}」`)) return;
    setBusyCustomId(workflow.id);
    try {
      const res = await toggleAgentWorkflowApi(workflow.id, nextEnabled);
      upsertWorkflowInState(res.workflow);
      toast.success(
        nextEnabled
          ? `已开启「${workflow.name}」定时调度`
          : `已暂停「${workflow.name}」定时调度`,
      );
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "更新定时计划状态失败"));
    } finally {
      setBusyCustomId(null);
    }
  };

  const handleTriggerCustomWorkflow = async (workflow: AgentWorkflowItem) => {
    if (!guardWrite(`立即运行「${workflow.name}」`)) return;
    setTriggeringCustomId(workflow.id);
    try {
      const triggered = await triggerAgentWorkflowApi(workflow.id);
      upsertWorkflowInState(triggered.workflow);
      setRunsByWorkflowId((prev) => ({
        ...prev,
        [workflow.id]: [triggered.workflowRun, ...(prev[workflow.id] ?? []).slice(0, 9)],
      }));
      toast.success(`已触发「${workflow.name}」，执行完成后将更新摘要`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "手动触发自定义计划失败"));
    } finally {
      setTriggeringCustomId(null);
    }
  };

  const handleToggleCustomHistory = async (workflow: AgentWorkflowItem) => {
    if (expandedCustomRunsId === workflow.id) {
      setExpandedCustomRunsId(null);
      return;
    }
    setExpandedCustomRunsId(workflow.id);
    await fetchWorkflowRuns(workflow.id, true);
  };

  const handleConfirmDeleteWorkflow = async () => {
    if (!deleteTarget) return;
    if (!guardWrite(`删除定时计划「${deleteTarget.name}」`)) return;
    const target = deleteTarget;
    setDeletingWorkflowId(target.id);
    try {
      await deleteAgentWorkflowApi(target.id);
      setWorkflows((prev) => prev.filter((item) => item.id !== target.id));
      setRunsByWorkflowId((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      if (expandedCustomRunsId === target.id) {
        setExpandedCustomRunsId(null);
      }
      if (editingCustomId === target.id) {
        setEditingCustomId(null);
      }
      setDeleteTarget(null);
      toast.success(`已删除定时计划「${target.name}」`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "删除定时计划失败"));
    } finally {
      setDeletingWorkflowId(null);
    }
  };

  const handleCancelWorkflowRun = async (workflow: AgentWorkflowItem, runId: string) => {
    if (!guardWrite(`中止「${workflow.name}」当前运行`)) return;
    setCancellingRunId(runId);
    try {
      await cancelAgentRunApi(runId);
      setWorkflows((prev) =>
        prev.map((item) =>
          item.id === workflow.id && item.lastRunId === runId
            ? { ...item, lastRunStatus: "cancelled" }
            : item,
        ),
      );
      setRunsByWorkflowId((prev) => ({
        ...prev,
        [workflow.id]: (prev[workflow.id] ?? []).map((run) =>
          run.runId === runId ? { ...run, status: "cancelled" } : run,
        ),
      }));
      toast.success(`已中止「${workflow.name}」的当前运行`);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(formatWorkflowScheduleError(err, "中止运行失败"));
    } finally {
      setCancellingRunId(null);
    }
  };

  const customWorkflows = useMemo(
    () => workflows.filter((wf) => wf.templateType === "custom_prompt"),
    [workflows],
  );

  const enabledCount = useMemo(
    () =>
      templates.filter((tpl) => {
        const wf = findWorkflowForTemplate(tpl.templateType);
        return Boolean(wf?.enabled);
      }).length + customWorkflows.filter((wf) => wf.enabled).length,
    [customWorkflows, findWorkflowForTemplate, templates],
  );

  const totalPlanCount = templates.length + customWorkflows.length;

  const deleteTargetHasActiveRun = useMemo(() => {
    if (!deleteTarget) return false;
    if (canCancelWorkflowRun(deleteTarget.lastRunStatus)) return true;
    const runs = runsByWorkflowId[deleteTarget.id] ?? [];
    return runs.some((r) => canCancelWorkflowRun(r.status));
  }, [deleteTarget, runsByWorkflowId]);

  return (
    <div className="flex flex-col gap-5" data-testid="teacher-agent-workflows-panel">
      {/* 顶部纸眉与作用班级选择器 */}
      <Paper
        stock="slip"
        edge="cut"
        tilt={false}
        seed="teacher-workflows-header"
        className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CalendarClock className="size-4 text-ink-you" />
            <h3 className="font-hand text-lg font-bold text-ink">教师定时教务自动化</h3>
            <Badge variant="secondary" className="text-xs">
              已启用 {enabledCount}/{totalPlanCount}
            </Badge>
          </div>
          <p className="text-xs text-ink-soft">
            按固定教学节奏自动整理作业催交与班级薄弱点简报，也支持新建自定义自然语言巡检计划；所有外发通知均需您人工确认后才会发出。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={scopeClassId} onValueChange={setScopeClassId}>
            <SelectTrigger className="w-48" aria-label="选择定时任务覆盖班级">
              <SelectValue placeholder="选择覆盖班级" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CLASSES_SCOPE}>全部授课班级</SelectItem>
              {classes.map((cls) => (
                <SelectItem key={cls.id} value={cls.id}>
                  {cls.className}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={isSandbox}
            data-testid="teacher-workflow-new-custom-btn"
            onClick={() => {
              setNewCustomClassId(scopeClassId);
              setCreateFormOpen((prev) => !prev);
            }}
          >
            <Plus className="size-3.5" />
            <span>新建自定义计划</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void loadWorkflows()}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </Button>
        </div>
      </Paper>

      {createFormOpen ? (
        <Paper
          stock="paper"
          seed="teacher-custom-workflow-create"
          data-testid="teacher-workflow-custom-form"
          className="space-y-3 border border-line p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-ink-you" />
              <h4 className="font-hand text-base font-bold text-ink">新建自定义定时计划</h4>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setCreateFormOpen(false)}
            >
              收起
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-ink" htmlFor="teacher-custom-wf-name">
                计划名称
              </label>
              <Input
                id="teacher-custom-wf-name"
                data-testid="teacher-workflow-custom-name-input"
                value={newCustomName}
                maxLength={120}
                placeholder="例如：每周三二次函数错题巡检"
                onChange={(e) => setNewCustomName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <span className="block text-xs font-medium text-ink">覆盖班级范围</span>
              <Select value={newCustomClassId} onValueChange={setNewCustomClassId}>
                <SelectTrigger className="h-9 text-xs" aria-label="选择自定义计划覆盖班级">
                  <SelectValue placeholder="选择覆盖班级" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_CLASSES_SCOPE}>全部授课班级</SelectItem>
                  {classes.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.className}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label className="font-medium text-ink" htmlFor="teacher-custom-wf-prompt">
                自然语言执行指令
              </label>
              <span className="text-ink-muted">
                {newCustomPrompt.length}/{MAX_CUSTOM_PROMPT_LENGTH}
              </span>
            </div>
            <Textarea
              id="teacher-custom-wf-prompt"
              data-testid="teacher-workflow-custom-prompt-input"
              rows={3}
              maxLength={MAX_CUSTOM_PROMPT_LENGTH}
              value={newCustomPrompt}
              placeholder="例如：筛查近一周二次函数错题率超过 40% 的题目并生成讲评提纲；如涉及外发通知请生成待确认草案。"
              onChange={(e) => setNewCustomPrompt(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={newCustomCadence} onValueChange={setNewCustomCadence}>
              <SelectTrigger className="h-8 w-32 text-xs" aria-label="选择自定义计划执行周期">
                <SelectValue placeholder="执行周期" />
              </SelectTrigger>
              <SelectContent>
                {TEACHER_CUSTOM_CADENCE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={newCustomTime} onValueChange={setNewCustomTime}>
              <SelectTrigger className="h-8 w-24 text-xs" aria-label="选择自定义计划触发时刻">
                <SelectValue placeholder="触发时刻" />
              </SelectTrigger>
              <SelectContent>
                {TEACHER_WORKFLOW_TIME_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={newCustomTimezone} onValueChange={setNewCustomTimezone}>
              <SelectTrigger className="h-8 w-44 text-xs" aria-label="选择自定义计划时区">
                <Globe className="size-3 shrink-0 text-ink-muted" />
                <SelectValue placeholder="选择时区" />
              </SelectTrigger>
              <SelectContent>
                {TEACHER_WORKFLOW_TIMEZONE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-xs text-ink-muted">
              涉及数据写入或家校通知时，系统将强制生成待人工确认草案，不会未经确认自动外发。
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={creatingCustom}
                onClick={() => setCreateFormOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={creatingCustom || isSandbox}
                data-testid="teacher-workflow-custom-submit-btn"
                onClick={() => void handleCreateCustomWorkflow()}
              >
                {creatingCustom ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                <span>保存并启用</span>
              </Button>
            </div>
          </div>
        </Paper>
      ) : null}

      <Paper
        stock="slip"
        tilt={false}
        seed="teacher-workflows-guardrail"
        className="p-3.5 text-xs text-ink-soft"
      >
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ink-you" />
          <span>
            定时工作流仅负责自动汇总与起草建议；若连续异常将自动熔断保护，绝不未经确认向家长或学生外发消息。
          </span>
        </div>
      </Paper>

      {loading ? (
        <div className="grid grid-cols-1 gap-4">
          <Paper stock="paper" seed="wf-loading-1" className="space-y-3 p-5">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </Paper>
          <Paper stock="paper" seed="wf-loading-2" className="space-y-3 p-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-1/2" />
          </Paper>
        </div>
      ) : templates.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia doodle="light-bulb" size={56} />
            <EmptyTitle>暂无可用定时工作流模板</EmptyTitle>
            <EmptyDescription>当前角色暂未配置可启用的教学自动化模板。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Reveal effect="soak" threshold={0.01} className="grid grid-cols-1 gap-4">
          {templates.map((tpl) => {
            const workflow = findWorkflowForTemplate(tpl.templateType);
            const isEnabled = Boolean(workflow?.enabled);
            const effectiveSchedule = resolveEffectiveSchedule(tpl, workflow);
            const activeCronForLabel =
              scheduleDrafts[tpl.templateType]
                ? buildTeacherWorkflowCronExpr(
                    tpl.templateType,
                    effectiveSchedule.cadence,
                    effectiveSchedule.time,
                  )
                : workflow?.cronExpr;
            const scheduleLabel = formatTeacherScheduleLabel(tpl.templateType, tpl.scheduleHintZh, {
              cronExpr: activeCronForLabel,
              timezone: effectiveSchedule.timezone,
            });
            const statusMeta = formatWorkflowRunStatusMeta(workflow?.lastRunStatus);
            const scopedClassName = workflow?.classId
              ? classNameMap.get(workflow.classId) ?? "指定授课班级"
              : null;
            const summaryText = buildTeacherWorkflowSummaryText(workflow, scopedClassName);
            const summaryFocusAction = workflow
              ? resolveWorkflowFocusAction(
                  workflow.lastRunStatus,
                  workflow.lastSessionId,
                  workflow.lastRunId,
                )
              : null;
            const canRetrySummary = Boolean(
              workflow && canRetryWorkflowRun(workflow.lastRunStatus),
            );
            const summaryRetryKey = `${tpl.templateType}-summary`;
            const isToggling = busyTemplate === tpl.templateType;
            const isSavingSchedule = savingScheduleTemplate === tpl.templateType;
            const isTriggering = triggeringTemplate === tpl.templateType;
            const isHistoryOpen = expandedRunsType === tpl.templateType;
            const recentRuns = workflow ? runsByWorkflowId[workflow.id] ?? [] : [];
            const cadenceOptions =
              tpl.templateType === "teacher_weekly_weakness_brief"
                ? TEACHER_WEEKLY_CADENCE_OPTIONS
                : TEACHER_DAILY_CADENCE_OPTIONS;
            const timeOptions = TEACHER_WORKFLOW_TIME_OPTIONS.some(
              (item) => item.value === effectiveSchedule.time,
            )
              ? TEACHER_WORKFLOW_TIME_OPTIONS
              : [
                  ...TEACHER_WORKFLOW_TIME_OPTIONS,
                  { value: effectiveSchedule.time, label: effectiveSchedule.time },
                ];
            const timezoneOptions = TEACHER_WORKFLOW_TIMEZONE_OPTIONS.some(
              (item) => item.value === effectiveSchedule.timezone,
            )
              ? TEACHER_WORKFLOW_TIMEZONE_OPTIONS
              : [
                  ...TEACHER_WORKFLOW_TIMEZONE_OPTIONS,
                  {
                    value: effectiveSchedule.timezone,
                    label: formatTimezoneShortLabel(effectiveSchedule.timezone),
                  },
                ];

            return (
              <IndexCard
                key={tpl.templateType}
                seed={`teacher-wf-${tpl.templateType}`}
                data-testid={`teacher-workflow-card-${tpl.templateType}`}
              >
                <IndexCardHeader className="flex flex-row items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Sparkles className="size-4 shrink-0 text-ink-you" />
                    <IndexCardTitle className="truncate text-base">{tpl.titleZh}</IndexCardTitle>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-xs font-medium text-ink-soft">
                      {isEnabled ? "已开启" : "已暂停"}
                    </span>
                    <Switch
                      checked={isEnabled}
                      disabled={isToggling || isTriggering || isSavingSchedule || isSandbox}
                      aria-label={`切换${tpl.titleZh}自动调度`}
                      onCheckedChange={(checked) => void handleToggleTemplate(tpl, checked)}
                    />
                  </div>
                </IndexCardHeader>

                <IndexCardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="gap-1 text-xs">
                      <Clock className="size-3" />
                      <span>{scheduleLabel}</span>
                    </Badge>
                    <Badge variant={statusMeta.variant} className="text-xs">
                      {statusMeta.label}
                    </Badge>
                    {isSavingSchedule ? (
                      <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                        <Loader2 className="size-3 animate-spin" />
                        <span>保存调度中…</span>
                      </span>
                    ) : null}
                  </div>

                  <p className="text-xs leading-relaxed text-ink-soft">{tpl.descriptionZh}</p>

                  {/* K12 本土自然语言频率预设胶囊 + 可折叠高级时间与时区设置 */}
                  <div
                    className="space-y-2 rounded-sm border border-line-soft bg-paper-warm/25 px-3 py-2.5"
                    data-testid={`teacher-workflow-schedule-${tpl.templateType}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink">调度设置（快捷节奏）</span>
                      {effectiveSchedule.isCustomFallback ? (
                        <span className="text-xs text-ink-muted">
                          当前为自定义节奏，点击预设或展开高级设置可调整
                        </span>
                      ) : null}
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      data-testid={`teacher-workflow-presets-${tpl.templateType}`}
                    >
                      {(
                        TEACHER_WORKFLOW_SCHEDULE_PRESETS[
                          tpl.templateType as keyof typeof TEACHER_WORKFLOW_SCHEDULE_PRESETS
                        ] ?? TEACHER_WORKFLOW_SCHEDULE_PRESETS.teacher_daily_missing_homework
                      ).map((preset) => {
                        const isActivePreset =
                          !effectiveSchedule.isCustomFallback &&
                          effectiveSchedule.cadence === preset.cadence &&
                          effectiveSchedule.time === preset.time;
                        return (
                          <Button
                            key={preset.id}
                            type="button"
                            size="xs"
                            variant={isActivePreset ? "default" : "outline"}
                            disabled={isSavingSchedule || isToggling || isTriggering || isSandbox}
                            data-testid={`teacher-workflow-preset-${tpl.templateType}-${preset.id}`}
                            aria-pressed={isActivePreset}
                            className="h-7 rounded-full px-2.5 text-xs"
                            onClick={() =>
                              void handleUpdateSchedule(tpl, {
                                cadence: preset.cadence,
                                time: preset.time,
                                timezone: workflow?.timezone || defaultLocalTimezone,
                              })
                            }
                          >
                            {preset.label}
                          </Button>
                        );
                      })}
                    </div>

                    <Collapsible
                      open={Boolean(advancedOpenByType[tpl.templateType])}
                      onOpenChange={(open) =>
                        setAdvancedOpenByType((prev) => ({
                          ...prev,
                          [tpl.templateType]: open,
                        }))
                      }
                    >
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`teacher-workflow-advanced-schedule-toggle-${tpl.templateType}`}
                          className="h-6 gap-1 px-1 text-xs text-ink-muted hover:text-ink"
                        >
                          <ChevronDown
                            className={`size-3 transition-transform ${
                              advancedOpenByType[tpl.templateType] ? "rotate-180" : ""
                            }`}
                          />
                          <span>高级时间设置</span>
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="pt-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Select
                            value={effectiveSchedule.cadence}
                            disabled={isSavingSchedule || isToggling || isTriggering || isSandbox}
                            onValueChange={(value) =>
                              void handleUpdateSchedule(tpl, { cadence: value })
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-32 text-xs"
                              aria-label={`选择${tpl.titleZh}执行周期`}
                            >
                              <SelectValue placeholder="执行周期" />
                            </SelectTrigger>
                            <SelectContent>
                              {cadenceOptions.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          <Select
                            value={effectiveSchedule.time}
                            disabled={isSavingSchedule || isToggling || isTriggering || isSandbox}
                            onValueChange={(value) =>
                              void handleUpdateSchedule(tpl, { time: value })
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-24 text-xs"
                              aria-label={`选择${tpl.titleZh}触发时刻`}
                            >
                              <SelectValue placeholder="触发时刻" />
                            </SelectTrigger>
                            <SelectContent>
                              {timeOptions.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          <Select
                            value={effectiveSchedule.timezone}
                            disabled={isSavingSchedule || isToggling || isTriggering || isSandbox}
                            onValueChange={(value) =>
                              void handleUpdateSchedule(tpl, { timezone: value })
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-44 text-xs"
                              aria-label={`选择${tpl.titleZh}时区`}
                            >
                              <Globe className="size-3 shrink-0 text-ink-muted" />
                              <SelectValue placeholder="选择时区" />
                            </SelectTrigger>
                            <SelectContent>
                              {timezoneOptions.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>

                  {/* 补充指令（customPrompt）折叠编辑区 */}
                  <Collapsible
                    open={Boolean(promptOpenByType[tpl.templateType])}
                    onOpenChange={(open) => {
                      setPromptOpenByType((prev) => ({
                        ...prev,
                        [tpl.templateType]: open,
                      }));
                      if (open && promptDraftByType[tpl.templateType] === undefined) {
                        setPromptDraftByType((prev) => ({
                          ...prev,
                          [tpl.templateType]: workflow?.customPrompt ?? "",
                        }));
                      }
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`teacher-workflow-prompt-toggle-${tpl.templateType}`}
                          className="h-6 gap-1 px-1 text-xs text-ink-muted hover:text-ink"
                        >
                          <Pencil className="size-3" />
                          <span>
                            {workflow?.customPrompt?.trim()
                              ? "编辑补充要求（已配置）"
                              : "添加补充要求（可选）"}
                          </span>
                        </Button>
                      </CollapsibleTrigger>
                      {workflow?.customPrompt?.trim() && !promptOpenByType[tpl.templateType] ? (
                        <span className="max-w-xs truncate text-xs text-ink-muted">
                          {workflow.customPrompt}
                        </span>
                      ) : null}
                    </div>
                    <CollapsibleContent className="pt-2">
                      <div className="space-y-2 rounded-sm border border-line-soft bg-paper-warm/20 p-2.5">
                        <div className="flex items-center justify-between text-xs text-ink-muted">
                          <span>每次执行时将附加到模板指令之后（留空则仅按默认模板执行）</span>
                          <span>
                            {(promptDraftByType[tpl.templateType] ?? workflow?.customPrompt ?? "").length}/
                            {MAX_CUSTOM_PROMPT_LENGTH}
                          </span>
                        </div>
                        <Textarea
                          rows={2}
                          maxLength={MAX_CUSTOM_PROMPT_LENGTH}
                          data-testid={`teacher-workflow-prompt-input-${tpl.templateType}`}
                          value={promptDraftByType[tpl.templateType] ?? workflow?.customPrompt ?? ""}
                          placeholder="例如：排除已请假学生，并按学习小组分组列出未交名单"
                          disabled={savingPromptType === tpl.templateType || isSandbox}
                          onChange={(e) =>
                            setPromptDraftByType((prev) => ({
                              ...prev,
                              [tpl.templateType]: e.target.value,
                            }))
                          }
                        />
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={savingPromptType === tpl.templateType || isSandbox}
                            data-testid={`teacher-workflow-save-prompt-${tpl.templateType}`}
                            onClick={() => void handleSaveTemplateCustomPrompt(tpl, workflow)}
                          >
                            {savingPromptType === tpl.templateType ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Save className="size-3" />
                            )}
                            <span>保存补充要求</span>
                          </Button>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>

                  <div className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-warm/40 px-3 py-2.5 text-xs">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ink-muted" />
                      <span className="text-ink">{summaryText}</span>
                    </div>
                    {summaryFocusAction ||
                    (canRetrySummary && workflow) ||
                    (workflow &&
                      canCancelWorkflowRun(workflow.lastRunStatus) &&
                      workflow.lastRunId) ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        {summaryFocusAction ? (
                          <Button
                            type="button"
                            size="sm"
                            variant={summaryFocusAction.kind === "approve" ? "default" : "outline"}
                            className="h-7 px-2.5 text-xs"
                            data-testid={`teacher-workflow-summary-focus-${tpl.templateType}`}
                            onClick={() => handleOpenFocusTarget(summaryFocusAction)}
                          >
                            <span>{summaryFocusAction.label}</span>
                            <ArrowUpRight className="size-3.5" />
                          </Button>
                        ) : null}
                        {workflow &&
                        canCancelWorkflowRun(workflow.lastRunStatus) &&
                        workflow.lastRunId ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs text-red hover:text-red"
                            disabled={cancellingRunId === workflow.lastRunId || isSandbox}
                            data-testid={`teacher-workflow-summary-cancel-${tpl.templateType}`}
                            onClick={() =>
                              void handleCancelWorkflowRun(workflow, workflow.lastRunId!)
                            }
                          >
                            {cancellingRunId === workflow.lastRunId ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Square className="size-3" />
                            )}
                            <span>中止运行</span>
                          </Button>
                        ) : null}
                        {canRetrySummary && workflow ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            disabled={
                              retryingRunKey === summaryRetryKey || isTriggering || isToggling
                            }
                            data-testid={`teacher-workflow-summary-retry-${tpl.templateType}`}
                            onClick={() => void handleRetryRun(tpl, workflow, summaryRetryKey)}
                          >
                            {retryingRunKey === summaryRetryKey ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <RotateCcw className="size-3" />
                            )}
                            <span>重试</span>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {workflow?.nextRunAt && isEnabled ? (
                    <p className="text-xs text-ink-muted">
                      下次预计自动运行：{formatShortDate(workflow.nextRunAt)}
                    </p>
                  ) : null}

                  {isHistoryOpen && workflow ? (
                    <div className="space-y-2 pt-1">
                      <Separator />
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                          <span>最近执行记录</span>
                          {loadingRunsId === workflow.id && recentRuns.length > 0 ? (
                            <span
                              className="inline-flex items-center gap-1 font-normal text-ink-muted"
                              data-testid={`teacher-workflow-history-refreshing-${tpl.templateType}`}
                            >
                              <Loader2 className="size-3 animate-spin" />
                              <span>刷新中…</span>
                            </span>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                          disabled={loadingRunsId === workflow.id}
                          data-testid={`teacher-workflow-history-refresh-${tpl.templateType}`}
                          onClick={() => void fetchWorkflowRuns(workflow.id, true)}
                        >
                          <RefreshCw
                            className={`size-3 ${loadingRunsId === workflow.id ? "animate-spin" : ""}`}
                          />
                          <span>刷新记录</span>
                        </Button>
                      </div>
                      {loadingRunsId === workflow.id && recentRuns.length === 0 ? (
                        <div className="space-y-2">
                          <Skeleton className="h-7 w-full" />
                          <Skeleton className="h-7 w-full" />
                        </div>
                      ) : recentRuns.length === 0 ? (
                        <p className="text-xs text-ink-muted">暂无历史执行记录。</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {recentRuns.map((run, idx) => {
                            const runMeta = formatWorkflowRunStatusMeta(run.status);
                            const runFocusAction = resolveWorkflowFocusAction(
                              run.status,
                              run.sessionId,
                              run.runId,
                            );
                            const showRetry = canRetryWorkflowRun(run.status);
                            const retryKey = `${tpl.templateType}-run-${idx}`;
                            const isRetrying = retryingRunKey === retryKey;

                            return (
                              <li
                                key={`${tpl.templateType}-run-${idx}`}
                                data-testid={`teacher-workflow-run-${tpl.templateType}-${idx}`}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft px-3 py-2 text-xs"
                              >
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                  <Badge variant="outline" className="text-xs">
                                    {run.triggerType === "manual" ? "手动触发" : "定时触发"}
                                  </Badge>
                                  <span className="text-ink-soft">
                                    {formatShortDate(run.createdAt || run.scheduledFor)}
                                  </span>
                                  {run.errorMessage ? (
                                    <span className="text-ink-muted">{run.errorMessage}</span>
                                  ) : null}
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <Badge variant={runMeta.variant} className="text-xs">
                                    {runMeta.label}
                                  </Badge>
                                  {runFocusAction ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={
                                        runFocusAction.kind === "approve" ? "default" : "outline"
                                      }
                                      className="h-7 px-2 text-xs"
                                      data-testid={`teacher-workflow-run-focus-${tpl.templateType}-${idx}`}
                                      onClick={() => handleOpenFocusTarget(runFocusAction)}
                                    >
                                      <span>{runFocusAction.label}</span>
                                      <ArrowUpRight className="size-3" />
                                    </Button>
                                  ) : null}
                                  {canCancelWorkflowRun(run.status) && run.runId ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2 text-xs text-red hover:text-red"
                                      disabled={cancellingRunId === run.runId || isSandbox}
                                      data-testid={`teacher-workflow-run-cancel-${tpl.templateType}-${idx}`}
                                      onClick={() =>
                                        void handleCancelWorkflowRun(workflow, run.runId!)
                                      }
                                    >
                                      {cancellingRunId === run.runId ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <Square className="size-3" />
                                      )}
                                      <span>中止运行</span>
                                    </Button>
                                  ) : null}
                                  {showRetry ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2 text-xs"
                                      disabled={isRetrying || isTriggering || isToggling}
                                      data-testid={`teacher-workflow-run-retry-${tpl.templateType}-${idx}`}
                                      onClick={() => void handleRetryRun(tpl, workflow, retryKey)}
                                    >
                                      {isRetrying ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <RotateCcw className="size-3" />
                                      )}
                                      <span>重试</span>
                                    </Button>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </IndexCardContent>

                <IndexCardFooter className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-ink-muted">
                    范围：{scopedClassName ?? "全部授课班级"}
                  </div>
                  <div className="flex items-center gap-2">
                    {workflow ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-red hover:text-red"
                        disabled={deletingWorkflowId === workflow.id || isSandbox}
                        data-testid={`teacher-workflow-delete-${tpl.templateType}`}
                        onClick={() => setDeleteTarget(workflow)}
                      >
                        <Trash2 className="size-3.5" />
                        <span>删除计划</span>
                      </Button>
                    ) : null}
                    {workflow ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleToggleHistory(tpl, workflow)}
                      >
                        <History className="size-3.5" />
                        <span>{isHistoryOpen ? "收起记录" : "执行摘要"}</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isTriggering || isToggling || isSavingSchedule}
                      onClick={() => void handleTriggerNow(tpl)}
                    >
                      {isTriggering ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Play className="size-3.5" />
                      )}
                      <span>立即运行一次</span>
                    </Button>
                  </div>
                </IndexCardFooter>
              </IndexCard>
            );
          })}

          {customWorkflows.length > 0 ? (
            <div className="space-y-3 pt-2" data-testid="teacher-custom-workflows-section">
              <div className="flex items-center gap-2">
                <span className="font-hand text-base font-bold text-ink">我的自定义定时计划</span>
                <Badge variant="outline" className="text-xs">
                  共 {customWorkflows.length} 项
                </Badge>
              </div>
              {customWorkflows.map((wf, wfIdx) => {
                const statusMeta = formatWorkflowRunStatusMeta(wf.lastRunStatus);
                const scopedClassName = wf.classId
                  ? classNameMap.get(wf.classId) ?? "指定授课班级"
                  : null;
                const scheduleLabel = formatTeacherScheduleLabel("custom_prompt", undefined, {
                  cronExpr: wf.cronExpr,
                  timezone: wf.timezone,
                });
                const summaryText = buildTeacherWorkflowSummaryText(wf, scopedClassName);
                const summaryFocusAction = resolveWorkflowFocusAction(
                  wf.lastRunStatus,
                  wf.lastSessionId,
                  wf.lastRunId,
                );
                const isEditing = editingCustomId === wf.id;
                const isHistoryOpen = expandedCustomRunsId === wf.id;
                const recentRuns = runsByWorkflowId[wf.id] ?? [];
                const isBusy = busyCustomId === wf.id;
                const isTriggering = triggeringCustomId === wf.id;

                return (
                  <IndexCard
                    key={wf.id}
                    seed={`teacher-custom-wf-${wfIdx}`}
                    data-testid={`teacher-custom-workflow-card-${wfIdx}`}
                  >
                    <IndexCardHeader className="flex flex-row items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <Sparkles className="size-4 shrink-0 text-ink-you" />
                        <IndexCardTitle className="truncate text-base">{wf.name}</IndexCardTitle>
                        <Badge variant="secondary" className="shrink-0 text-xs">
                          自定义
                        </Badge>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-xs font-medium text-ink-soft">
                          {wf.enabled ? "已开启" : "已暂停"}
                        </span>
                        <Switch
                          checked={wf.enabled}
                          disabled={isBusy || isTriggering || isSandbox}
                          aria-label={`切换${wf.name}自动调度`}
                          onCheckedChange={(checked) => void handleToggleCustomWorkflow(wf, checked)}
                        />
                      </div>
                    </IndexCardHeader>

                    <IndexCardContent className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="gap-1 text-xs">
                          <Clock className="size-3" />
                          <span>{scheduleLabel}</span>
                        </Badge>
                        <Badge variant={statusMeta.variant} className="text-xs">
                          {statusMeta.label}
                        </Badge>
                      </div>

                      {isEditing ? (
                        <div className="space-y-2.5 rounded-sm border border-line-soft bg-paper-warm/20 p-3">
                          <Input
                            value={editCustomName}
                            maxLength={120}
                            placeholder="计划名称"
                            onChange={(e) => setEditCustomName(e.target.value)}
                          />
                          <Textarea
                            rows={3}
                            maxLength={MAX_CUSTOM_PROMPT_LENGTH}
                            value={editCustomPrompt}
                            placeholder="自然语言执行指令"
                            onChange={(e) => setEditCustomPrompt(e.target.value)}
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <Select value={editCustomCadence} onValueChange={setEditCustomCadence}>
                              <SelectTrigger className="h-8 w-32 text-xs">
                                <SelectValue placeholder="执行周期" />
                              </SelectTrigger>
                              <SelectContent>
                                {TEACHER_CUSTOM_CADENCE_OPTIONS.map((opt) => (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select value={editCustomTime} onValueChange={setEditCustomTime}>
                              <SelectTrigger className="h-8 w-24 text-xs">
                                <SelectValue placeholder="触发时刻" />
                              </SelectTrigger>
                              <SelectContent>
                                {TEACHER_WORKFLOW_TIME_OPTIONS.map((opt) => (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select value={editCustomTimezone} onValueChange={setEditCustomTimezone}>
                              <SelectTrigger className="h-8 w-44 text-xs">
                                <Globe className="size-3 shrink-0 text-ink-muted" />
                                <SelectValue placeholder="选择时区" />
                              </SelectTrigger>
                              <SelectContent>
                                {TEACHER_WORKFLOW_TIMEZONE_OPTIONS.map((opt) => (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={savingCustomId === wf.id}
                              onClick={() => setEditingCustomId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              disabled={savingCustomId === wf.id || isSandbox}
                              onClick={() => void handleSaveCustomWorkflowEdit(wf)}
                            >
                              {savingCustomId === wf.id ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Save className="size-3" />
                              )}
                              <span>保存修改</span>
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-warm/20 px-3 py-2 text-xs text-ink-soft">
                          <p className="min-w-0 flex-1 whitespace-pre-wrap leading-relaxed">
                            {wf.customPrompt}
                          </p>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={isSandbox}
                            onClick={() => handleStartEditCustomWorkflow(wf)}
                          >
                            <Pencil className="size-3" />
                            <span>编辑</span>
                          </Button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-warm/40 px-3 py-2.5 text-xs">
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ink-muted" />
                          <span className="text-ink">{summaryText}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {summaryFocusAction ? (
                            <Button
                              type="button"
                              size="sm"
                              variant={summaryFocusAction.kind === "approve" ? "default" : "outline"}
                              className="h-7 px-2.5 text-xs"
                              onClick={() => handleOpenFocusTarget(summaryFocusAction)}
                            >
                              <span>{summaryFocusAction.label}</span>
                              <ArrowUpRight className="size-3.5" />
                            </Button>
                          ) : null}
                          {canCancelWorkflowRun(wf.lastRunStatus) && wf.lastRunId ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-xs text-red hover:text-red"
                              disabled={cancellingRunId === wf.lastRunId || isSandbox}
                              data-testid={`teacher-custom-workflow-cancel-${wfIdx}`}
                              onClick={() => void handleCancelWorkflowRun(wf, wf.lastRunId!)}
                            >
                              {cancellingRunId === wf.lastRunId ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Square className="size-3" />
                              )}
                              <span>中止运行</span>
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {isHistoryOpen ? (
                        <div className="space-y-2 pt-1">
                          <Separator />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-ink">最近执行记录</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                              disabled={loadingRunsId === wf.id}
                              onClick={() => void fetchWorkflowRuns(wf.id, true)}
                            >
                              <RefreshCw
                                className={`size-3 ${loadingRunsId === wf.id ? "animate-spin" : ""}`}
                              />
                              <span>刷新记录</span>
                            </Button>
                          </div>
                          {recentRuns.length === 0 ? (
                            <p className="text-xs text-ink-muted">暂无历史执行记录。</p>
                          ) : (
                            <ul className="space-y-1.5">
                              {recentRuns.map((run, rIdx) => {
                                const runMeta = formatWorkflowRunStatusMeta(run.status);
                                const runFocusAction = resolveWorkflowFocusAction(
                                  run.status,
                                  run.sessionId,
                                  run.runId,
                                );
                                return (
                                  <li
                                    key={`custom-${wfIdx}-run-${rIdx}`}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft px-3 py-2 text-xs"
                                  >
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                      <Badge variant="outline" className="text-xs">
                                        {run.triggerType === "manual" ? "手动触发" : "定时触发"}
                                      </Badge>
                                      <span className="text-ink-soft">
                                        {formatShortDate(run.createdAt || run.scheduledFor)}
                                      </span>
                                      {run.errorMessage ? (
                                        <span className="text-ink-muted">{run.errorMessage}</span>
                                      ) : null}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      <Badge variant={runMeta.variant} className="text-xs">
                                        {runMeta.label}
                                      </Badge>
                                      {runFocusAction ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant={
                                            runFocusAction.kind === "approve"
                                              ? "default"
                                              : "outline"
                                          }
                                          className="h-7 px-2 text-xs"
                                          onClick={() => handleOpenFocusTarget(runFocusAction)}
                                        >
                                          <span>{runFocusAction.label}</span>
                                          <ArrowUpRight className="size-3" />
                                        </Button>
                                      ) : null}
                                      {canCancelWorkflowRun(run.status) && run.runId ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-7 px-2 text-xs text-red hover:text-red"
                                          disabled={cancellingRunId === run.runId || isSandbox}
                                          onClick={() =>
                                            void handleCancelWorkflowRun(wf, run.runId!)
                                          }
                                        >
                                          {cancellingRunId === run.runId ? (
                                            <Loader2 className="size-3 animate-spin" />
                                          ) : (
                                            <Square className="size-3" />
                                          )}
                                          <span>中止运行</span>
                                        </Button>
                                      ) : null}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      ) : null}
                    </IndexCardContent>

                    <IndexCardFooter className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs text-ink-muted">
                        范围：{scopedClassName ?? "全部授课班级"}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-red hover:text-red"
                          disabled={deletingWorkflowId === wf.id || isSandbox}
                          data-testid={`teacher-custom-workflow-delete-${wfIdx}`}
                          onClick={() => setDeleteTarget(wf)}
                        >
                          <Trash2 className="size-3.5" />
                          <span>删除计划</span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleToggleCustomHistory(wf)}
                        >
                          <History className="size-3.5" />
                          <span>{isHistoryOpen ? "收起记录" : "执行摘要"}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isTriggering || isBusy || isSandbox}
                          onClick={() => void handleTriggerCustomWorkflow(wf)}
                        >
                          {isTriggering ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Play className="size-3.5" />
                          )}
                          <span>立即运行一次</span>
                        </Button>
                      </div>
                    </IndexCardFooter>
                  </IndexCard>
                );
              })}
            </div>
          ) : null}
        </Reveal>
      )}

      {/* 删除定时工作流二次确认弹窗 */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent data-testid="teacher-workflow-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除定时计划？</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? `删除「${deleteTarget.name}」后将立即从列表移除，且后续不再按定时周期自动触发。`
                : "删除后将立即停止后续定时触发。"}
              {deleteTargetHasActiveRun
                ? " 当前该计划存在排队中或正在运行的任务，建议先点击「中止运行」或等待本次执行结束后再删除。"
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingWorkflowId)}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingWorkflowId)}
              data-testid="teacher-workflow-delete-confirm-btn"
              onClick={() => void handleConfirmDeleteWorkflow()}
            >
              {deletingWorkflowId ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export interface TeacherAgentWorkflowsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId?: (classId: string) => void;
  onRefreshWorkspace?: () => void;
}

export function TeacherAgentWorkflowsSheet({
  open,
  onOpenChange,
  classes,
  selectedClassId,
  onSelectClassId,
  onRefreshWorkspace,
}: TeacherAgentWorkflowsSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,1040px)] flex-col sm:max-w-[min(94vw,1040px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
        data-testid="teacher-agent-workflows-sheet"
        data-layout-mode="workspace"
      >
        <DialogHeader className="pb-2">
          <DialogTitle className="font-hand text-xl">定时教务自动化工作流</DialogTitle>
          <DialogDescription className="text-xs">
            自定义每日作业催交与每周薄弱点简报的执行节奏，一键查看结果、前往审批或重试异常记录。
          </DialogDescription>
        </DialogHeader>
        <ScrollCueContainer direction="vertical" className="flex-1 min-h-0" viewportClassName="h-full px-4 pb-6">
          <TeacherAgentWorkflowsPanel
            classes={classes}
            selectedClassId={selectedClassId}
            onSelectClassId={onSelectClassId}
            onRefreshWorkspace={onRefreshWorkspace}
            onCloseSheet={() => onOpenChange(false)}
          />
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
