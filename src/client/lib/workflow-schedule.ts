import type { AgentWorkflowRunStatus, AgentWorkflowTemplateType } from "@shared/types";

export const DEFAULT_WORKFLOW_TIMEZONE = "Asia/Shanghai";

export interface WorkflowScheduleOption {
  value: string;
  label: string;
}

export const WORKFLOW_TIMEZONE_OPTIONS: readonly WorkflowScheduleOption[] = [
  { value: "Asia/Shanghai", label: "北京时间（UTC+8）" },
  { value: "Asia/Hong_Kong", label: "香港时间（UTC+8）" },
  { value: "Asia/Taipei", label: "台北时间（UTC+8）" },
  { value: "Asia/Singapore", label: "新加坡时间（UTC+8）" },
  { value: "Asia/Tokyo", label: "东京时间（UTC+9）" },
  { value: "Europe/London", label: "伦敦时间" },
  { value: "America/New_York", label: "美东时间（纽约）" },
  { value: "America/Los_Angeles", label: "美西时间（洛杉矶）" },
  { value: "UTC", label: "协调世界时（UTC）" },
];

export function detectBrowserTimezone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone?.trim();
    if (resolved) return resolved;
  } catch {
    // 非标准 Intl 环境安全回退至北京时间
  }
  return DEFAULT_WORKFLOW_TIMEZONE;
}

export function formatTimezoneShortLabel(timezone: string): string {
  const normalized = timezone.trim();
  const matched = WORKFLOW_TIMEZONE_OPTIONS.find((item) => item.value === normalized);
  if (matched) return matched.label;
  return normalized || DEFAULT_WORKFLOW_TIMEZONE;
}

export function buildWorkflowTimezoneOptions(
  currentTimezone?: string | null,
): readonly WorkflowScheduleOption[] {
  const normalized = (currentTimezone ?? "").trim();
  if (!normalized || WORKFLOW_TIMEZONE_OPTIONS.some((item) => item.value === normalized)) {
    return WORKFLOW_TIMEZONE_OPTIONS;
  }
  return [
    ...WORKFLOW_TIMEZONE_OPTIONS,
    { value: normalized, label: formatTimezoneShortLabel(normalized) },
  ];
}

export type WorkflowScheduleMode = "daily" | "weekly" | "all" | "unsupported";

export interface WorkflowScheduleRule {
  mode: WorkflowScheduleMode;
  defaultCadence: string;
  defaultTime: string;
}

export interface ParsedWorkflowSchedule {
  cadence: string;
  time: string;
  timezone: string;
  isCustomFallback: boolean;
}

export type WorkflowScheduleRole = "teacher" | "student";

export const STUDENT_WORKFLOW_SCHEDULE_RULE: WorkflowScheduleRule = {
  mode: "all",
  defaultCadence: "0",
  defaultTime: "19:00",
};

export function resolveTeacherWorkflowScheduleRule(
  templateType: AgentWorkflowTemplateType,
): WorkflowScheduleRule {
  if (templateType === "teacher_weekly_weakness_brief") {
    return {
      mode: "weekly",
      defaultCadence: "5",
      defaultTime: "18:00",
    };
  }
  if (templateType === "teacher_daily_missing_homework") {
    return {
      mode: "daily",
      defaultCadence: "weekdays",
      defaultTime: "17:00",
    };
  }
  if (templateType === "custom_prompt") {
    return {
      mode: "all",
      defaultCadence: "weekdays",
      defaultTime: "17:00",
    };
  }
  return {
    mode: "unsupported",
    defaultCadence: "weekdays",
    defaultTime: "17:00",
  };
}

const WEEKDAY_CADENCE_LABELS: Readonly<Record<string, string>> = {
  "0": "每周日",
  "1": "每周一",
  "2": "每周二",
  "3": "每周三",
  "4": "每周四",
  "5": "每周五",
  "6": "每周六",
};

export function formatWorkflowCadenceLabel(cadence: string): string {
  if (cadence === "weekdays") return "每个工作日";
  if (cadence === "everyday") return "每天";
  return WEEKDAY_CADENCE_LABELS[cadence] ?? "每个工作日";
}

function isEverydayDowField(dowField: string): boolean {
  return dowField === "*" || dowField === "0-6" || dowField === "1-7";
}

function parseTimePair(value: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return [0, 0];
  return [Number(match[1]), Number(match[2])];
}

function normalizeDowFromCadence(cadence: string, fallbackDow: string): string {
  if (cadence === "everyday") return "*";
  if (cadence === "weekdays") return "1-5";
  if (/^[0-6]$/.test(cadence)) return cadence;
  return fallbackDow;
}

/**
 * 解析 5 段标准 Cron 表达式与时区为结构化调度配置。
 * 一致识别 `*`、`0-6` 与 `1-7` 星期通配符；对非预设复杂 Cron 或越界时分安全标记 isCustomFallback。
 */
export function parseWorkflowSchedule(
  rule: WorkflowScheduleRule,
  cronExpr?: string | null,
  timezone?: string | null,
): ParsedWorkflowSchedule {
  const defaults: ParsedWorkflowSchedule = {
    cadence: rule.defaultCadence,
    time: rule.defaultTime,
    timezone: (timezone ?? "").trim() || DEFAULT_WORKFLOW_TIMEZONE,
    isCustomFallback: false,
  };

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

  if (rule.mode === "daily") {
    if (dowField === "1-5") {
      return { cadence: "weekdays", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (isEverydayDowField(dowField)) {
      return { cadence: "everyday", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    return { ...defaults, isCustomFallback: true };
  }

  if (rule.mode === "weekly") {
    if (/^[0-7]$/.test(dowField)) {
      return {
        cadence: String(Number(dowField) % 7),
        time,
        timezone: defaults.timezone,
        isCustomFallback: false,
      };
    }
    return { ...defaults, isCustomFallback: true };
  }

  if (rule.mode === "all") {
    if (dowField === "1-5") {
      return { cadence: "weekdays", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (isEverydayDowField(dowField)) {
      return { cadence: "everyday", time, timezone: defaults.timezone, isCustomFallback: false };
    }
    if (/^[0-7]$/.test(dowField)) {
      return {
        cadence: String(Number(dowField) % 7),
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
 * 将选择的周期与时刻组装为后端支持的标准 5 段 Cron 表达式。
 * 支持单双位小时输入，时分越界或格式异常时安全回退至规则默认时刻。
 */
export function buildWorkflowCronExpr(
  rule: WorkflowScheduleRule,
  cadence: string,
  time: string,
): string {
  const [defaultHour, defaultMinute] = parseTimePair(rule.defaultTime);
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  const parsedHour = timeMatch ? Number(timeMatch[1]) : defaultHour;
  const parsedMinute = timeMatch ? Number(timeMatch[2]) : defaultMinute;
  const hour = parsedHour >= 0 && parsedHour <= 23 ? parsedHour : defaultHour;
  const minute = parsedMinute >= 0 && parsedMinute <= 59 ? parsedMinute : defaultMinute;

  if (rule.mode === "weekly") {
    const defaultDow = /^[0-6]$/.test(rule.defaultCadence) ? rule.defaultCadence : "0";
    const dow = /^[0-6]$/.test(cadence) ? cadence : defaultDow;
    return `${minute} ${hour} * * ${dow}`;
  }

  if (rule.mode === "all") {
    const fallbackDow = normalizeDowFromCadence(rule.defaultCadence, "1-5");
    const dow = normalizeDowFromCadence(cadence, fallbackDow);
    return `${minute} ${hour} * * ${dow}`;
  }

  const dow = cadence === "everyday" ? "*" : "1-5";
  return `${minute} ${hour} * * ${dow}`;
}

export interface FormatWorkflowScheduleLabelOptions {
  role: WorkflowScheduleRole;
  rule: WorkflowScheduleRule;
  cronExpr?: string | null;
  timezone?: string | null;
  scheduleHintZh?: string | null;
  emptyFallback?: string;
}

/**
 * 将调度配置转换为面向用户的自然语言日程文案，复用统一解析逻辑并校验时分范围，绝不泄露裸 Cron 表达式。
 */
export function formatWorkflowScheduleLabel({
  role,
  rule,
  cronExpr,
  timezone,
  scheduleHintZh,
  emptyFallback,
}: FormatWorkflowScheduleLabelOptions): string {
  const safeTimezone = (timezone ?? "").trim() || DEFAULT_WORKFLOW_TIMEZONE;
  const tzSuffix =
    safeTimezone !== DEFAULT_WORKFLOW_TIMEZONE
      ? `（${formatTimezoneShortLabel(safeTimezone)}）`
      : "";
  const customFallback =
    role === "student" ? "按自定义学习节奏执行" : "按自定义教学节奏自动执行";

  const instanceCron = (cronExpr ?? "").trim();
  if (instanceCron) {
    const parsed = parseWorkflowSchedule(rule, instanceCron, safeTimezone);
    if (!parsed.isCustomFallback) {
      return `${formatWorkflowCadenceLabel(parsed.cadence)} ${parsed.time}${tzSuffix}`;
    }
    return `${customFallback}${tzSuffix}`;
  }

  const trimmedHint = (scheduleHintZh ?? "").trim();
  if (trimmedHint) {
    if (/[*]/.test(trimmedHint)) {
      const parsed = parseWorkflowSchedule(rule, trimmedHint, safeTimezone);
      if (!parsed.isCustomFallback) {
        return `${formatWorkflowCadenceLabel(parsed.cadence)} ${parsed.time}${tzSuffix}`;
      }
      return `${customFallback}${tzSuffix}`;
    }
    return `${trimmedHint}${tzSuffix}`;
  }

  const fallbackText =
    emptyFallback ??
    (role === "student" ? "按自定义学习节奏执行" : "按预设教学节奏自动执行");
  return `${fallbackText}${tzSuffix}`;
}

/**
 * 判断执行记录是否处于排队或运行中，支持主动中止。
 */
export function canCancelWorkflowRun(
  status?: AgentWorkflowRunStatus | string | null,
): boolean {
  return status === "queued" || status === "running";
}

export interface WorkflowRunStatusMeta {
  label: string;
  variant: "default" | "secondary" | "outline" | "destructive";
}

export type WorkflowRunStatusTone = "teacher" | "student";

/**
 * 完整覆盖全部 9 种 AgentWorkflowRunStatus 运行状态枚举，支持按教师端/学生端语气输出状态标签。
 */
export function formatWorkflowRunStatusMeta(
  status?: AgentWorkflowRunStatus | string | null,
  options?: { tone?: WorkflowRunStatusTone },
): WorkflowRunStatusMeta {
  const tone = options?.tone ?? "teacher";

  if (tone === "student") {
    switch (status) {
      case "completed":
        return { label: "已完成", variant: "secondary" };
      case "awaiting_confirmation":
        return { label: "待确认", variant: "secondary" };
      case "running":
        return { label: "生成中", variant: "secondary" };
      case "queued":
        return { label: "排队中", variant: "outline" };
      case "cancelled":
        return { label: "已中止", variant: "outline" };
      case "skipped_quota":
        return { label: "已跳过（今日限额）", variant: "outline" };
      case "skipped_concurrency":
        return { label: "已跳过（已有任务进行中）", variant: "outline" };
      case "failed":
        return { label: "本次未完成", variant: "destructive" };
      case "timed_out":
        return { label: "本次未完成（超时）", variant: "destructive" };
      default:
        return { label: "尚未运行", variant: "outline" };
    }
  }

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
